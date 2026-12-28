"""Which claude.ai connectors Claude Code (and so Aide) can really use right now.

`claude mcp list` is not enough (2026-12-27): it only shakes hands with the server. Gmail said "Connected" while every
real call came back "needs you to sign in again", and Supabase worked while the list left it out. So each connector is
also given one small real read, by the cheapest model in a throwaway run (about 10 s, about one cent), and what counts
is the service's own reply in the run's stream, never the model's words.

The page shows the same picture as claude.ai's "Your plugins" (the user, 2026-12-27), so every row gets one of its states:
  on       Signed in
  expired  Sign-in expired: it needs a sign-in now, and Claude Code has had it connected before
  new      Not connected: it needs a sign-in and was never connected
and two honest leftovers: "unsure" (it answers, no real read proved it) and "off" (it does not answer).
A plugin (Design, Marketing...) has no sign-in of its own: it uses the account's connectors, so its state is theirs.
"""
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

PROVE_EVERY = 6 * 3600   # a real read this often; the page's check-again button does one at once
PROOF_LASTS = 24 * 3600  # an older reply says nothing about now

# One read-only tool per connector. BY_ID needs an id: a made-up one, so nothing of the user's is opened, and
# "not found" is a good answer (the service looked, so the sign-in works). A connector not here is shown as not tested.
READS = {
    "Gmail": "list_labels", "Google Calendar": "list_calendars", "Google Drive": "list_recent_files",
    "Google Docs": "read_doc", "Google Sheets": "get_spreadsheet", "Google Slides": "read_presentation",
    "GitHub": "get_me", "Notion": "notion-get-self", "Figma": "whoami", "Supabase": "list_organizations",
    "ElevenLabs": "creative_list_voices", "Linear": "list_teams", "Claude Docs": "guide", "Jobs and Careers": "job-search",
}
BY_ID = {"Google Docs", "Google Sheets", "Google Slides"}
NO_LOCAL_TOOLS = "Bash,Edit,Write,Read,Glob,Grep,WebFetch,WebSearch,Agent,NotebookEdit,Skill"

_LINE = re.compile(r"^claude\.ai (.+?): (\S+) - (.+)$")
_SIGN_IN = re.compile(r"sign in again|needs? (?:to be )?(?:re-?)?auth|re-?authenticat|requires? auth|unauthori[sz]ed|unauthenticated"
                      r"|invalid[_ ](?:token|grant)|token (?:has )?expired|insufficient (?:authentication )?scope|\b401\b", re.I)
_NOT_FOUND = re.compile(r"not found|unavailable|\b404\b|invalid (?:document|spreadsheet|presentation|argument|id)", re.I)


def parse_list(out):
    """`claude mcp list` -> [{name, url, state}], the account's connectors only."""
    rows = []
    for line in out.splitlines():
        m = _LINE.match(line.strip())
        if m:
            st = m.group(3)
            rows.append({"name": m.group(1), "url": m.group(2),
                         "state": "on" if "Connected" in st else "auth" if "auth" in st.lower() else "off"})
    return rows


def tool(name):
    return "mcp__claude_ai_" + re.sub(r"[^A-Za-z0-9]+", "_", name).strip("_") + "__" + READS[name]


def verdict(name, text, is_error):
    """One reply -> "ok" | "auth" | None (the reply proves neither: a timeout, a server error)."""
    if not is_error:
        return "ok"
    if _SIGN_IN.search(text):
        return "auth"
    return "ok" if name in BY_ID and _NOT_FOUND.search(text) else None


def parse_run(out):
    """A stream-json run -> (every connector the session had: {name: status}, {name: verdict})."""
    seen, asked, proofs, by_tool = {}, {}, {}, {tool(n): n for n in READS}
    for line in out.splitlines():
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if d.get("type") == "system" and d.get("subtype") == "init":
            seen = {s["name"][len("claude.ai "):]: s.get("status") for s in d.get("mcp_servers") or []
                    if s.get("name", "").startswith("claude.ai ")}
        content = (d.get("message") or {}).get("content") if d.get("type") in ("assistant", "user") else None
        for b in content if isinstance(content, list) else []:
            if b.get("type") == "tool_use" and b.get("name") in by_tool:
                asked[b["id"]] = by_tool[b["name"]]
            elif b.get("type") == "tool_result" and b.get("tool_use_id") in asked:
                c, name = b.get("content"), asked[b["tool_use_id"]]
                v = verdict(name, c if isinstance(c, str) else json.dumps(c, ensure_ascii=False), bool(b.get("is_error")))
                if v:
                    proofs[name] = v
    return seen, proofs


def _prompt(tools):
    return ("Connection test. First load these tools with one ToolSearch call: select:" + ",".join(tools) + "\n"
            "Skip any that do not exist. Then, in one single message, call each loaded tool exactly once, with the fewest "
            "arguments it accepts: {} if it can, a page size of 1 if it has one, and the id \"connection-test\" where an id is "
            "required. Errors are expected: never retry, never call another tool. Then reply with the one word: done")


def _claude():
    return os.environ.get("VS_CLAUDE") or shutil.which("claude") or str(Path.home() / ".local/bin/claude")


def _run(args, timeout, text=None):
    with tempfile.TemporaryDirectory() as empty:
        return subprocess.run([_claude(), *args], input=text, stdin=None if text else subprocess.DEVNULL,
                              capture_output=True, text=True, timeout=timeout, cwd=empty)


def prove(names):
    tools = [tool(n) for n in names]
    out = _run(["-p", "--model", "haiku", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
                "--allowedTools", ",".join(tools), "--disallowedTools", NO_LOCAL_TOOLS], 120, _prompt(tools)).stdout
    return parse_run(out)


def ever_connected():
    """Connectors that worked at least once: Claude Code's own record. claude.ai's expired / not connected split matched it."""
    names = _load(Path.home() / ".claude.json").get("claudeAiMcpEverConnected") or []
    return {n[len("claude.ai "):] for n in names if isinstance(n, str) and n.startswith("claude.ai ")}


def _host_path(url):
    return re.sub(r"^https?://", "", url or "").rstrip("/").lower()


def _servers(root):
    """{server: url} a plugin brings. No url: a program on this Mac, or a slot the plugin left empty."""
    man = _load(root / ".claude-plugin/plugin.json").get("mcpServers")
    src = man if isinstance(man, dict) else _load(root / (man if isinstance(man, str) else ".mcp.json"))
    src = src.get("mcpServers", src)
    return {k: v.get("url") or "" for k, v in src.items() if isinstance(v, dict)}


def plugins():
    """The plugins synced from the claude.ai account, with what each brings."""
    try:
        found = json.loads(_run(["plugin", "list", "--json"], 60).stdout)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return []
    out = []
    for p in found if isinstance(found, list) else []:
        if p.get("scope") != "synced" or not p.get("enabled") or not p.get("installPath"):
            continue
        root = Path(p["installPath"])
        name = p["id"].split("@")[0]
        out.append({"name": _load(root / ".claude-plugin/plugin.json").get("displayName") or name.replace("-", " ").title().replace("Pdf", "PDF"),
                    "servers": _servers(root), "has": [k for k in ("commands", "skills") if (root / k).is_dir()]})
    return out


def plugin_rows(found, rows):
    """A plugin's state from the account connectors it uses: one expired sign-in is what needs attention first."""
    out = []
    for p in found:
        urls = {_host_path(u): n for n, u in p["servers"].items() if u}
        names = {n.lower() for n in urls.values()}
        uses = [r for r in rows if _host_path(r["url"]) in urls or (not r["url"] and r["name"].lower() in names)]
        state = next((s for s in ("expired", "on", "unsure", "off", "new") if any(r["state"] == s for r in uses)), "new" if urls else "none")
        out.append({"name": p["name"], "url": "", "kind": "plugin", "state": state, "has": p["has"] + (["connectors"] if p["servers"] else []),
                    "expired": sorted(r["name"] for r in uses if r["state"] == "expired"), "on": sorted(r["name"] for r in uses if r["state"] == "on")})
    return out


def _load(path):
    try:
        d = json.loads(Path(path).read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def merge(rows, saved, now, ever=frozenset()):
    """The list plus the last real replies -> the state of each connector (see the top of this file)."""
    names, out = {r["name"] for r in rows}, []
    for name, status in (saved.get("seen") or {}).items():  # the session had it, the list left it out
        if name not in names:
            rows = rows + [{"name": name, "url": "", "state": {"connected": "on", "needs-auth": "auth", "pending": "on"}.get(status, "off")}]
    for r in rows:
        p, state = (saved.get("proofs") or {}).get(r["name"]) or {}, r["state"]
        fresh = p.get("state") if now - p.get("at", 0) < PROOF_LASTS else None
        if state == "on" and fresh != "ok":
            state = "expired" if fresh == "auth" else "unsure"
        elif state == "auth":
            state = "expired" if r["name"] in ever else "new"
        out.append({**r, "state": state, "kind": "connector"})
    return out


def signed_out():
    out = _run(["auth", "status"], 30).stdout
    try:
        return json.loads(out).get("loggedIn") is False
    except (ValueError, AttributeError):
        return "not logged in" in out.lower()


def read(path, force=False, early=None):
    """The connectors and plugins with their real state, or None when Claude Code could not be asked (the caller keeps what it had)."""
    res = _run(["mcp", "list"], 90)
    if res.returncode != 0:
        return None
    rows, saved, now = parse_list(res.stdout), _load(path), time.time()
    if not rows and signed_out():  # signed out, the list is empty and looks like "nothing connected"
        return None
    if rows and early:  # the list is shown while the real reads are still going
        early(merge(rows, saved, now, ever_connected()))
    if rows and (force or now - saved.get("at", 0) > PROVE_EVERY):
        down = {r["name"] for r in rows if r["state"] != "on"}
        try:
            seen, proofs = prove([n for n in READS if n not in down])
        except (OSError, subprocess.TimeoutExpired):
            seen, proofs = {}, {}
        if seen:
            saved = {"at": now, "seen": seen, "proofs": {**(saved.get("proofs") or {}), **{n: {"state": v, "at": now} for n, v in proofs.items()}}}
            tmp = Path(f"{path}.{os.getpid()}.tmp")
            try:
                tmp.parent.mkdir(parents=True, exist_ok=True)
                tmp.write_text(json.dumps(saved, indent=1))
                tmp.replace(path)
            except OSError:
                pass
    rows = merge(rows, saved, now, ever_connected())
    return rows + plugin_rows(plugins(), rows)
