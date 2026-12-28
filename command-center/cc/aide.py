"""Aide (the aide repo) inside Command Center.

Aide runs its own small server on 127.0.0.1:8820. Command Center relays to it
when it is up, and reads its files directly when it is down, so history,
screenshots and settings stay visible either way.
"""
import json
import mmap
import sys
import time
import subprocess
import shlex
import os
import re
import urllib.error
import urllib.request
from pathlib import Path

HOME = Path.home()
CC_ROOT = Path(os.environ.get("CC_DIR") or Path(__file__).resolve().parent.parent)  # this copy of Command Center
# The Aide code folder: AIDE_DIR, else the folder named aide next to this one, else the folder that holds this
# Command Center (the repo layout: command-center/ sits inside the Aide root).
AIDE_DIR = Path(os.environ["AIDE_DIR"]).expanduser() if os.environ.get("AIDE_DIR") else (
    CC_ROOT.parent / "aide" if (CC_ROOT.parent / "aide").is_dir() else CC_ROOT.parent)
AIDE_URL = os.environ.get("AIDE_URL", "http://127.0.0.1:8820")

HISTORY = AIDE_DIR / "data/history.jsonl"
SHOTS = AIDE_DIR / "data/shots"
SETTINGS = AIDE_DIR / "config/settings.json"
MEMORY = AIDE_DIR / "data/memory.json"
ACTIONS = AIDE_DIR / "data/actions.json"
PLANS = AIDE_DIR / "data/plans.json"
VOCAB = AIDE_DIR / "config/vocabulary.json"

# Same as the aide repo's src/settings.ts, used only when Aide is off.
DEFAULTS = {"keepRecordings": 10, "keepScreenshots": 20, "keepHistory": 100, "journalDays": 7, "showHistory": 0, "repeatCut": 0}
PATHS = {
    "keepRecordings": str(HOME / "Library/Caches/aide"),
    "keepScreenshots": str(SHOTS),
    "keepHistory": str(HISTORY),
}

_SHOT_ID = re.compile(r"^\d+-\d+$")


def _read_json(path, fallback):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return fallback


def call(method, path, body=None, timeout=2.0):
    """Relay one request to Aide. Returns (status, data), or None when Aide is off."""
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(AIDE_URL + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, {"error": f"Aide answered {e.code}"}
    except (OSError, ValueError):
        return None


def open_events():
    """Open Aide's live event stream (Server-Sent Events). None when Aide is off."""
    try:
        # Aide pings every 15s, so the read timeout must be longer or the stream drops between pings.
        return urllib.request.urlopen(AIDE_URL + "/events", timeout=60)
    except OSError:
        return None


def status():
    r = call("GET", "/api/info", timeout=0.6)
    if r and r[0] == 200:
        return {"up": True, **r[1]}
    return {"up": False}


def history(limit=5000):
    """Recent events from Aide's history file, oldest first."""
    try:
        lines = HISTORY.read_text().strip().splitlines()[-limit:]
    except OSError:
        return []
    events = []
    for line in lines:
        try:
            events.append(json.loads(line))
        except ValueError:
            continue
    return events


def shot_path(shot_id):
    """Path of one screenshot, or None. Ids are timestamps only, so no other file can be read."""
    if not _SHOT_ID.match(shot_id or ""):
        return None
    p = SHOTS / f"{shot_id}.png"
    return p if p.is_file() else None


def settings():
    r = call("GET", "/api/settings")
    if r and r[0] == 200:
        return {**r[1], "live": True, "workMode": work_mode(), "tourReport": tour_report()}
    values = {**DEFAULTS, **{k: v for k, v in _read_json(SETTINGS, {}).items() if k in DEFAULTS}}
    return {"values": values, "defaults": DEFAULTS, "paths": PATHS, "live": False, "workMode": work_mode(), "tourReport": tour_report()}


WORK_MODES = ("trust", "normal", "plan")  # 맡김 · 보통 · 계획 (hand it over · normal · plan) (the aide repo's src/settings.ts workMode)


def work_mode():
    m = _read_json(SETTINGS, {}).get("workMode")
    return m if m in WORK_MODES else "normal"


def set_work_mode(body):
    """Written straight to Aide's settings file, so it works with Aide off too. Aide reads it when a session opens,
    and tells a session already open on its next turn (src/cc/main.ts)."""
    m = (body or {}).get("mode")
    if m not in WORK_MODES:
        raise ValueError("unknown mode")
    cfg = _read_json(SETTINGS, None)
    if not isinstance(cfg, dict):
        raise ValueError("Aide settings file unreadable")
    cfg["workMode"] = m
    tmp = SETTINGS.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
    tmp.replace(SETTINGS)
    return {"ok": True, "mode": m}


TOUR_REPORTS = ("ask", "show", "tell")  # 물어보기 · 바로 둘러보기 · 말로만 (ask first · look around right away · voice only) (the aide repo's src/settings.ts tourReport)


def tour_report():
    m = _read_json(SETTINGS, {}).get("tourReport")
    return m if m in TOUR_REPORTS else "ask"


def set_tour_report(body):
    """Report on work that changed the screen: written straight to Aide's settings file like the mode. Aide reads it each time a role ends."""
    m = (body or {}).get("how")
    if m not in TOUR_REPORTS:
        raise ValueError("unknown choice")
    cfg = _read_json(SETTINGS, None)
    if not isinstance(cfg, dict):
        raise ValueError("Aide settings file unreadable")
    cfg["tourReport"] = m
    tmp = SETTINGS.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
    tmp.replace(SETTINGS)
    return {"ok": True, "how": m}


# ---------- Blocking sends: whether the guard inside the application tab is on right now ----------
# The in-tab guard lives in Aide's one Chrome connection (aide src/v2/cdpmux.mjs), a process that outlives Aide restarts.
MUX_URL = os.environ.get("AIDE_MUX_URL", f"http://127.0.0.1:{os.environ.get('AIDE_MUX_PORT', '9560')}")


def guard():
    """tab: "on" the running connection has the guard, "off" it was started without it, "idle" none runs (the next one has it)."""
    try:
        with urllib.request.urlopen(MUX_URL + "/mux/status", timeout=1.0) as r:
            return {"tab": "on" if json.loads(r.read() or b"{}").get("guard") else "off"}
    except (OSError, ValueError):
        return {"tab": "idle"}


# ---------- Connected services: the claude.ai connectors Claude Code uses (the ones Aide's main session uses through ToolSearch) ----------
_CONN = {"at": 0.0, "list": None, "running": False}


def _connectors_read(force=False):
    from . import connections
    try:
        rows = connections.read(aide_home()[0] / "connections.json", force, early=lambda some: _CONN.update(list=_CONN["list"] or some))
        _CONN["failed"] = rows is None
        if rows is not None:
            _CONN["list"], _CONN["at"] = rows, time.time()
    except Exception:  # no Claude Code, no answer, or an answer it cannot read: said on the page, asked again on a press. Never "Checking" forever
        _CONN["failed"] = True
    finally:
        _CONN["tried"] = time.time()
        _CONN["running"] = False


def connectors(refresh=False):
    """The list takes ~15 s and the real reads (cc/connections.py: every 6 h, or on refresh) ~10 s more, so it runs in the
    background and the page asks again while running."""
    stale = time.time() - _CONN["at"] > 1800
    waits = _CONN.get("failed") and time.time() - _CONN.get("tried", 0) < 300  # the page asks every few seconds: not a new try each time
    if (refresh or ((stale or _CONN["list"] is None) and not waits)) and not _CONN["running"]:
        _CONN["running"] = True
        __import__("threading").Thread(target=_connectors_read, args=(refresh,), daemon=True).start()
    return {"list": [{**c, "perm": _permission(c["name"])} if c["kind"] == "connector" else c for c in (_CONN["list"] or [])], "at": _CONN["at"], "running": _CONN["running"], "failed": bool(_CONN.get("failed"))}


# ---------- Permissions: how far Aide and Claude Code can each go with every connector (read from the actual rules files) ----------
_AIDE_MAIN = Path(os.environ.get("VS_AIDE_SRC", str(AIDE_DIR / "src"))) / "cc/main.ts"
_CC_SETTINGS = [HOME / ".claude/settings.json", HOME / ".claude/settings.local.json",
                CC_ROOT / ".claude/settings.json", CC_ROOT / ".claude/settings.local.json"]
# a mail connector's send-type tools (names as the connectors list them), run through Aide's own refusal pattern
_SEND_TOOLS = ("send_message", "send_draft", "reply", "reply_all", "forward")


def _aide_send_pattern():
    """Aide's permit() refusal pattern, read from its source (SENDS_MAIL in cc/main.ts), so this page cannot drift from it."""
    try:
        m = re.search(r"const SENDS_MAIL = /(.+)/(\w*);", _AIDE_MAIN.read_text())
        return re.compile(m.group(1), re.I if "i" in m.group(2) else 0) if m else None
    except (OSError, re.error):
        return None


def _cc_rules():
    """allow/ask/deny lists from Claude Code's settings files that mention a claude.ai connector."""
    out = {"allow": [], "ask": [], "deny": []}
    for f in _CC_SETTINGS:
        perm = _read_json(f, {}).get("permissions") or {}
        for k in out:
            out[k] += [(r, f.name if f.parent.name == ".claude" and f.parent.parent == HOME else f"{f.parent.parent.name}/.claude/{f.name}")
                       for r in perm.get(k, []) if isinstance(r, str) and r.startswith("mcp__")]
    return out


def _permission(name):
    base = re.sub(r"\s*\(\d+\)$", "", name)
    srv = "mcp__claude_ai_" + re.sub(r"[^A-Za-z0-9]+", "_", base).strip("_")
    pat = _aide_send_pattern()
    if pat is None:
        aide = {"short": "에이드: 규칙을 못 읽음", "detail": "에이드 허가 규칙 파일을 읽지 못했어요",
                "short_en": "Aide: rules unreadable", "detail_en": "Aide's permission rule file could not be read"}
    else:
        blocked = [t for t in _SEND_TOOLS if pat.match(f"{srv}__{t}")]
        aide = ({"short": "에이드: 보내기 막힘, 나머지 허용", "detail": "에이드는 메일 보내기·답장·전달을 거절하고 초안까지만 만들어요. 나머지 도구는 묻지 않고 허용해요. (에이드 permit 규칙)",
                 "short_en": "Aide: sending blocked, rest allowed", "detail_en": "Aide refuses to send, reply to or forward mail and only makes drafts. Other tools are allowed without asking. (Aide permit rules)"}
                if blocked else
                {"short": "에이드: 모두 허용", "detail": "에이드는 이 앱의 도구를 묻지 않고 허용해요. 막은 도구가 없어요. (에이드 permit 규칙)",
                 "short_en": "Aide: all allowed", "detail_en": "Aide allows this app's tools without asking. No tool is blocked. (Aide permit rules)"})
    rules, mine = _cc_rules(), {"allow": [], "ask": [], "deny": []}
    for k, lst in rules.items():
        mine[k] = [(r, f) for r, f in lst if r == srv or r.startswith(srv + "__") or (r == "mcp__claude_ai" )]
    if not any(mine.values()):
        cc = {"short": "Claude Code: 매번 물음", "detail": "Claude Code는 이 앱에 허용·막음 규칙이 없어서 도구를 쓸 때마다 물어요. (설정 파일에 규칙 없음)",
              "short_en": "Claude Code: asks each time", "detail_en": "Claude Code has no allow or deny rule for this app, so it asks every time it uses a tool. (no rule in the settings files)"}
    else:
        bits = [f"{lab} {len(mine[k])}" for k, lab in (("allow", "허용"), ("ask", "물음"), ("deny", "막음")) if mine[k]]
        bits_en = [f"{lab} {len(mine[k])}" for k, lab in (("allow", "allow"), ("ask", "ask"), ("deny", "deny")) if mine[k]]
        cc = {"short": "Claude Code: " + ", ".join(bits), "short_en": "Claude Code: " + ", ".join(bits_en),
              "detail_en": "Claude Code settings rules: " + "; ".join(f"{k}={r.replace('mcp__claude_ai_', '')} ({f})" for k in ("allow", "ask", "deny") for r, f in mine[k]),
              "detail": "Claude Code 설정 규칙: " + "; ".join(f"{k}={r.replace('mcp__claude_ai_', '')} ({f})" for k in ("allow", "ask", "deny") for r, f in mine[k])}
    return {"aide": aide, "cc": cc}


def memory():
    r = call("GET", "/api/memory")
    if r and r[0] == 200:
        return {**r[1], "live": True}
    return {"projects": _read_json(MEMORY, {}).get("projects", []), "file": str(MEMORY), "live": False}


def _skill_md(path):
    """name, intents {name: regex} from a SKILL.md front matter (the same file Aide's skill router reads)."""
    try:
        text = path.read_text(errors="replace")
    except OSError:
        return None
    m = re.match(r"---\n(.*?)\n---", text, re.S)
    if not m:
        return None
    name, intents, inside = "", {}, False
    for line in m.group(1).splitlines():
        if line.startswith("name:"):
            name = line.split(":", 1)[1].strip()
        inside = line.startswith("intents:") or (inside and line.startswith("  "))
        if inside and line.startswith("  ") and ":" in line:
            k, _, v = line.strip().partition(":")
            intents[k.strip()] = v.strip()
    return {"name": name or path.parent.name, "intents": intents}


# words that do not say which skill (Aide's src/replay.ts GENERIC: keep the two lists the same). A recorded skill's phrase made
# only of these never starts it, so the page does not list it.
_GENERIC = set(("이거 이것 저거 그거 여기 이걸 저걸 그걸 지원 지원해 지원해줘 지원할까 지원하자 지원하기 지원해보자 지원해볼까 지원해봐 지원할게 "
                "열어 열어줘 해줘 해 줘 눌러 눌러줘 좀 다시 계속 apply to this that it job the should can open please").split())


def _names_something(phrase):
    ws = [w for w in re.sub(r"[^a-z0-9가-힣]+", " ", phrase.lower()).split() if len(w) > 1]
    return any(w not in _GENERIC for w in ws)


def _card(c):
    """What the Skills page shows of a skill: its words and its steps (aide skills-real/<id>/card.json, or a project
    manifest's shortcuts[].card). "does" is for aide scripts/test-skill-steps.mts, which holds the card to the code."""
    if not isinstance(c, dict) or not c.get("steps"):
        return None
    return {**c, "steps": [{k: v for k, v in s.items() if k != "does"} for s in c["steps"]]}


def _fast_groups():
    """Fast-path id -> the project it belongs to, read from the project manifests (<aide repo>/packs/*/aide-pack.json,
    "shortcuts"[].id), and its card there. An id no manifest claims is general: usable any time."""
    from .packs import PACKS  # packs.py imports this module
    out = {}
    for f in sorted(PACKS.glob("*/aide-pack.json")):
        m = _read_json(f, {})
        mine = {s["id"]: s for s in m.get("shortcuts") or [] if s.get("id")}
        if not mine:
            continue
        # the name of the project's own screen ("Job Apply") where it has one, else the project's name
        screen = next((s.get("manifest") for s in m.get("screens") or [] if s.get("manifest")), None)
        n = (_read_json(f.parent / screen, {}) if screen else {}) or m
        for i, s in mine.items():
            out[i] = ({"id": m.get("id") or f.parent.name, "name_ko": n.get("name_ko") or f.parent.name,
                       "name_en": n.get("name_en") or f.parent.name}, _card(s.get("card")))
    return out


def fast_words():
    """What goes straight to code with no model deciding (2026-12-04): the shortcuts in aide/applicant.py SKILL_MEMORY and the
    skills the live Aide loads (skills-real, whole-sentence patterns, in every mode since aide D98; the old film set skills/
    only with AIDE_DEMO_SKILLS=1). The box marks these with "Not this"."""
    out = []
    try:
        import applicant
        for sid, v in applicant.SKILL_MEMORY.items():
            if v.get("triggers"):
                out.append({"id": sid, "kind": "shortcut", "patterns": list(v["triggers"]) + ([v["yes"]] if v.get("yes") else []),
                            "source": "aide/applicant.py SKILL_MEMORY"})
    except Exception:
        pass
    d = AIDE_DIR / ("skills" if os.environ.get("AIDE_DEMO_SKILLS") == "1" else "skills-real")
    for f in sorted(d.glob("*/SKILL.md")):
        sk = _skill_md(f)
        if sk:
            row = {"id": sk["name"], "kind": "skill", "patterns": list(sk["intents"].values()), "source": str(f.relative_to(AIDE_DIR)),
                   "card": _card(_read_json(f.parent / "card.json", {}))}
            if sk["name"] == "replay":  # the skills the user recorded and saved: their own words start them
                home, _ = aide_home()
                row["saved"] = [{"name": j.get("name") or g.parent.name, "triggers": [str(t) for t in (j.get("triggers") or []) if _names_something(str(t))][:6]}
                                for g in sorted((home / "skills").glob("*/steps.json")) for j in [_read_json(g, {})]]
            out.append(row)
    groups = _fast_groups()
    for row in out:
        if row["id"] in groups:
            row["group"], row["card"] = groups[row["id"]]
    return out


def skills():
    actions = []
    for key, v in _read_json(ACTIONS, {}).items():
        site, _, what = key.partition("|")
        act = v.get("action") or {}
        actions.append({
            "site": site, "what": what, "hits": v.get("hits", 0), "learnedAt": v.get("learnedAt"),
            "description": act.get("description", ""),
        })
    actions.sort(key=lambda a: a["hits"], reverse=True)
    plans = [{"said": said, "steps": steps if isinstance(steps, list) else []}
             for said, steps in _read_json(PLANS, {}).items()]
    home, _ = aide_home()
    recipes = _name_packs(sorted(_read_json(home / "recipes.json", []), key=lambda r: r.get("lastUsed", ""), reverse=True), home)
    sites = [{"host": h, **w} for h, w in _read_json(home / "apply-sites.json", {}).items() if isinstance(w, dict)]
    sites.sort(key=lambda w: w.get("at", ""), reverse=True)
    return {"fast": fast_words(), "actions": actions, "plans": plans, "recipes": recipes, "sites": sites, "vocabulary": vocabulary()}


def vocabulary():
    """The repo's default words, then yours (~/.aide/config/vocabulary.json)."""
    return list(dict.fromkeys([*_read_json(VOCAB, []), *_read_json(aide_home()[0] / "config/vocabulary.json", [])]))


# ---------- Memory drawer (v0.6): two layers ----------
# Top: Aide's memory (~/.aide or demo ~/.aide-demo) — editable
# Base: the brain's memory (CLAUDE.md, Claude Code auto memory) — read-only, source only
PROFILES = {"demo": "~/.aide-demo", "real": "~/.aide"}


sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "aide"))
import aidepaths as ap  # noqa: E402  where every Aide file lives (me/, projects/<id>/…)


def aide_home():
    cfg = _read_json(SETTINGS, {})
    home = os.environ.get("AIDE_HOME") or (cfg.get("profiles", {}).get(cfg.get("mode", ""), {}) or {}).get("aideHome") \
        or PROFILES.get(cfg.get("mode", "")) or cfg.get("aideHome") or "~/.aide"
    return Path(os.path.expanduser(home)), cfg.get("mode", "demo")


def _slug(path):
    return re.sub(r"[^A-Za-z0-9]", "-", str(path))


def _front(text):
    """name and description from a memory file's frontmatter."""
    m = re.match(r"---\n(.*?)\n---\n?", text, re.S)
    meta = {}
    for line in (m.group(1).splitlines() if m else []):
        k, _, v = line.partition(":")
        if k.strip() in ("name", "description") and v.strip():
            meta[k.strip()] = v.strip().strip('"')
    return meta


def _auto_memory(mdir: Path):
    """Claude Code's auto memory in one folder: MEMORY.md (its index) and one file per memory."""
    out = []
    for f in sorted(mdir.glob("*.md")) if mdir.is_dir() else []:
        text = f.read_text(errors="replace")
        meta = _front(text)
        out.append({"kind": "auto" if f.name != "MEMORY.md" else "index", "path": str(f), "lines": len(text.splitlines()),
                    "name": meta.get("name") or f.stem, "desc": meta.get("description", "")})
    return out


def _brain_files(repo):
    """What Claude Code itself reads for this repo: its CLAUDE.md / AGENTS.md and its auto memory (one file per memory)."""
    repo = Path(os.path.expanduser(repo))
    out = []
    for kind, p in (("CLAUDE.md", repo / "CLAUDE.md"), ("AGENTS.md", repo / "AGENTS.md")):
        if p.is_file():
            lines = p.read_text(errors="replace").splitlines()
            out.append({"kind": kind, "path": str(p), "lines": len(lines), "head": [l for l in lines if l.strip()][:6]})
    return out + _auto_memory(HOME / ".claude/projects" / _slug(repo) / "memory")


_CWD = {}  # ~/.claude/projects/<slug> -> the folder it belongs to, read once per server run


def _claude_cwd(d: Path):
    """The folder a ~/.claude/projects/<slug> belongs to. The slug turns every "/", "_", "." and non-Latin letter into "-",
    so the real path comes from the "cwd" that a session transcript in it records. "" when none says."""
    if d.name not in _CWD:
        cwd = ""
        for f in sorted(d.glob("*.jsonl"), key=lambda f: f.stat().st_mtime, reverse=True)[:3]:
            try:
                with f.open(errors="replace") as fh:
                    for _, line in zip(range(40), fh):
                        if '"cwd"' in line:
                            try:
                                cwd = json.loads(line).get("cwd") or ""
                            except (ValueError, AttributeError):
                                continue
                            if cwd:
                                break
            except OSError:
                continue
            if cwd:
                break
        _CWD[d.name] = cwd
    return _CWD[d.name]


def _off_slugs(home) -> set:
    """~/.claude/projects folders switched off on the welcome page: Aide never reads them (cc/firstrun.py)."""
    from cc import firstrun  # noqa: E402
    try:
        return firstrun.off_slugs(home)
    except Exception:  # noqa: BLE001 — a broken switch file hides nothing more, but never breaks the memory view
        return set()


def _claude_folders(skip):
    """Every folder Claude Code keeps auto memory for on this Mac (~/.claude/projects/<slug>/memory with at least one file),
    except the slugs in skip: a project's repos, whose memory is shown with that project. Most memories first."""
    root = HOME / ".claude/projects"
    out = []
    for d in sorted(root.iterdir()) if root.is_dir() else []:
        files = [] if d.name in skip else _auto_memory(d / "memory")
        if files:
            out.append({"slug": d.name, "cwd": _claude_cwd(d), "files": files})
    out.sort(key=lambda x: -sum(f["kind"] == "auto" for f in x["files"]))
    return out


def _pack_index(home):
    """Every name a project goes by (id, name, aliases; lower case) -> {id, name, name_ko, name_en}. Journal, task and
    recipe lines keep the name they were written with (a project may have been renamed since), so they are shown under the
    project's name today. An id or a name wins over another project's alias."""
    names, aliases = {}, {}
    for pid in ap.pack_ids(home):
        if pid == "me":
            continue
        p = ap.load_pack(pid, home) or {}
        row = {"id": pid, "name": p.get("name", pid), "name_ko": p.get("name_ko"), "name_en": p.get("name_en")}
        names[pid] = names[str(row["name"]).lower()] = row
        for a in p.get("aliases") or []:
            aliases.setdefault(str(a).lower(), row)
    return {**aliases, **names}


def _name_packs(rows, home, idx=None):
    """Each row's pack under the project's current name, plus its Korean and English labels when the project has them."""
    idx = _pack_index(home) if idx is None else idx
    for r in rows:
        p = idx.get(str(r.get("pack") or "").lower()) if isinstance(r, dict) and r.get("pack") else None
        if p:
            r["pack"] = p["name"]
            for lang in ("ko", "en"):
                if p.get(f"name_{lang}"):
                    r[f"pack_{lang}"] = p[f"name_{lang}"]
    return rows


def _layout(d: Path, depth=3):
    """The files of one Aide memory folder, as paths relative to it (closed sessions are counted, not listed)."""
    out = []
    if not d.is_dir():
        return out
    for p in sorted(d.rglob("*")):
        rel = p.relative_to(d)
        if len(rel.parts) > depth or p.name.startswith(".") or p.suffix in (".lock", ".tmp"):
            continue
        if rel.parts[0] == "sessions":
            continue
        if p.is_file():
            out.append({"path": str(rel), "kb": round(p.stat().st_size / 1024, 1)})
    if (d / "sessions").is_dir():
        out.append({"path": "sessions/", "count": sum(1 for _ in (d / "sessions").iterdir())})
    return out


def _brain_ok(path: Path, home) -> bool:
    """Only Claude Code memory files may be read or written from here: auto memory, a pack repo's CLAUDE.md / AGENTS.md,
    and the user's ~/.claude/CLAUDE.md."""
    path = path.resolve()
    if path.suffix != ".md":
        return False
    mem = (HOME / ".claude/projects").resolve()
    if path.parent.name == "memory" and path.parent.parent.parent == mem:
        return True
    if path == (HOME / ".claude/CLAUDE.md").resolve():
        return True
    repos = {Path(os.path.expanduser(r)).resolve() for pid in ap.pack_ids(home) for r in (ap.load_pack(pid, home) or {}).get("repos", [])}
    return path.name in ("CLAUDE.md", "AGENTS.md") and path.parent in repos


def brain_file(body):
    """{path} -> {path, text}; {path, text} writes it (Claude Code reads it as it is on its next session)."""
    home, _ = aide_home()
    p = Path(os.path.expanduser(str(body.get("path") or "")))
    if not _brain_ok(p, home):
        raise KeyError("not a Claude Code memory file")
    if "text" in body and body["text"] is not None:
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(str(body["text"]))
    return {"path": str(p), "text": p.read_text(errors="replace") if p.is_file() else ""}


def _profile_view(home):
    """The applicant's profile (~/.aide/projects/jobsearch/shared/profile.json, written only by aide/applicant.py) as sections of entries, the way
    every Aide role reads it, plus the latest changes so what the filing step did can be checked."""
    p = _read_json(ap.profile(home), {})
    sections = []
    try:
        import sys
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "aide"))
        import applicant
        rows = applicant.entries(p)
    except Exception:
        rows = []
    for e in rows:
        if not sections or sections[-1]["id"] != e["section"]:
            sections.append({"id": e["section"], "entries": []})
        key, _, value = e["text"].partition(": ")
        if e["text"].startswith("- "):  # an item of a plain list ("avoid")
            key, value = e["path"].split(".")[-1], e["text"][2:]
        if value.startswith('"') and "\\n" in value:  # a text with line breaks is stored escaped for the model: show it as written
            try:
                value = json.loads(value)
            except ValueError:
                pass
        sections[-1]["entries"].append({"path": e["path"], "key": key, "value": value})
    files = p.get("files") or {}
    if files:
        sections.append({"id": "files", "entries": [{"path": f"files.{k}", "key": k, "value": str(v)} for k, v in files.items()]})
    history = [{"at": h.get("at", ""), "said": h.get("said", ""), "op": h.get("op", "set"), "path": ".".join(map(str, h.get("path") or []))}
               for h in (p.get("history") or [])[-15:]]
    return {"profilePath": str(ap.profile(home)), "sections": sections, "history": list(reversed(history)), "unfiled": p.get("unfiled") or []}


def application_material(home):
    """Job-application material Aide writes from: appeal index, the applicant's profile, saved Q&A."""
    appeal = ap.appeal(home)
    qa = []
    qf = ap.qa(home)
    if qf.is_file():
        for line in qf.read_text(errors="replace").splitlines():
            try:
                qa.append(json.loads(line))
            except ValueError:
                pass
    return {
        "appeal": appeal.read_text(errors="replace") if appeal.is_file() else "",
        "appealPath": str(appeal),
        "qaPath": str(qf),
        **_profile_view(home),
        "qa": list(reversed(qa)),
        "qaTotal": len(qa),
    }


def program_material(home):
    """Program-application material: its own document and confirmed answers (shared/program-answers.jsonl, one
    {at, q, a, by: "user", company} a line, apart from the job answers) plus Job Apply's appeal index and profile."""
    shared = Path(ap.profile(home)).parent
    doc, answers = shared / "program.md", shared / "program-answers.jsonl"
    rows = []
    if answers.is_file():
        for line in answers.read_text(errors="replace").splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if isinstance(row, dict) and row.get("by") == "user" and row.get("q") and row.get("a"):
                rows.append(row)
    return {
        **application_material(home),
        "path": str(doc),
        "text": doc.read_text(errors="replace") if doc.is_file() else "",
        "qaPath": str(answers),
        "qa": list(reversed(rows)),
        "qaTotal": len(rows),
    }


def program_shared(home):
    """The folder program.md, program-answers.jsonl and programs.jsonl (Program Apply › Applications, cc/programs.py) share."""
    return Path(ap.profile(home)).parent


def drawers():
    home, mode = aide_home()
    packs = []
    for pid in ap.pack_ids(home):
        p = ap.load_pack(pid, home) or {}
        packs.append({"id": pid, "name": p.get("name", pid), "name_ko": p.get("name_ko"), "name_en": p.get("name_en"),
                      "aliases": p.get("aliases", []), "roles": p.get("roles", []),
                      "summary": p.get("summary", ""), "summary_en": p.get("summary_en", ""), "repos": p.get("repos", []),
                      "memories": p.get("memories", []), "places": p.get("places", {}),
                      "dir": str(ap.me_dir(home) if pid == "me" else ap.project_dir(pid, home)),
                      "layout": _layout(ap.me_dir(home) if pid == "me" else ap.project_dir(pid, home)),
                      "brain": [dict(b, repo=r) for r in p.get("repos", []) for b in _brain_files(r)]})
    log = []
    lf = ap.journal(home)
    if lf.is_file():
        for line in lf.read_text().splitlines()[-40:]:
            try:
                log.append(json.loads(line))
            except ValueError:
                pass
    user = HOME / ".claude/CLAUDE.md"
    attached = {_slug(Path(os.path.expanduser(r))) for p in packs for r in p["repos"]}
    from cc import memmap, instr, memuse  # noqa: E402  (they import this module)
    return {"home": str(home), "mode": mode, "me": _read_json(ap.me_file(home), {}), "packs": packs,
            "replacements": memuse.words(),
            "apply": application_material(home),
            "log": _name_packs(list(reversed(log)), home),
            # Claude Code memory of folders no project lists in its repos (shown in Aide › Memory, nowhere else)
            # and never of a folder the user switched off on the welcome page (cc/firstrun.py, first-version spec 8.6)
            "brainOther": _claude_folders(attached | _off_slugs(home)),
            "brainUser": [{"kind": "CLAUDE.md (나)", "path": str(user), "lines": len(user.read_text().splitlines())}] if user.is_file() else [],
            "brainUserPath": str(user), "meDir": str(ap.me_dir(home)), "moved": ap.moved(home),
            # What of it Aide reads (since 2026-12-04, measured in the transcripts' attachments, see cc/memmap.py): the main
            # opens in mainCwd, so Claude Code attaches that folder's MEMORY.md to it and to every role; each role's card also
            # carries its project repos' MEMORY.md (the first ccIndexCap characters); topic files are opened on demand.
            # CLAUDE.md / AGENTS.md are not attached (--setting-sources ""): a role that edits code gets its repos' files as they
            # are, and lines Aide also needs come as proposals the user takes (cc/instr.py, aide docs/spec/15).
            "mainCwd": str(memmap.main_cwd()), "ccIndexCap": memmap.INDEX_CAP, "instrOpen": instr.open_count(home)}


def qa_edit(body):
    """Confirm or delete one written answer: {at, q, act: "confirm"|"delete"}. Only confirmed answers (by=user) are reused in the next application."""
    home, _ = aide_home()
    qf = ap.qa(home)
    rows = [json.loads(l) for l in qf.read_text(errors="replace").splitlines() if l.strip()] if qf.is_file() else []
    hit = next((r for r in rows if r.get("at") == body.get("at") and r.get("q") == body.get("q")), None)
    if hit is None:
        raise KeyError("no such answer")
    if body.get("act") == "delete":
        rows.remove(hit)
    else:
        hit["by"] = "user"
    qf.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
    return drawers()


def drawer_edit(body):
    """Edit, delete, or move one line of Aide's memory.
    {pack, index, text}            edit
    {pack, index, text: null}      delete
    {pack, index, toPack, role}    move to another slot (toPack="me" means shared by all packs, role=null means shared within the pack)"""
    home, _ = aide_home()
    clean = lambda v: re.sub(r'[^a-z0-9가-힣-]', '', str(v or '').lower())
    pid = clean(body.get('pack'))
    p = ap.load_pack(pid, home)
    i = body.get("index")
    if p is None or not isinstance(i, int) or not (0 <= i < len(p.get("memories", []))):
        raise KeyError("no such memory")
    if "toPack" in body or "role" in body:
        m = p["memories"].pop(i)
        role = body.get("role")
        if role:
            m["role"] = str(role)
        else:
            m.pop("role", None)
        tid = clean(body.get('toPack') or body.get('pack'))
        if tid == pid:
            p["memories"].insert(i, m)
        else:
            t = ap.load_pack(tid, home)
            if t is None:
                raise KeyError("no such pack")
            if role and role not in t.get("roles", []):
                m.pop("role", None)
            t.setdefault("memories", []).append(m)
            ap.save_pack(tid, t, home)
    elif body.get("text"):
        p["memories"][i]["text"] = str(body["text"])
        p["memories"][i].pop("text_en", None)  # the English line was of the old text
        # A line edited by hand belongs to Aide: remove the source noting it was brought over from Claude Code instructions, so it isn't overwritten even if the original changes (cc/instr.py)
        p["memories"][i].pop("from", None)
    else:
        p["memories"].pop(i)
    ap.save_pack(pid, p, home)
    return drawers()


# ---------- Work sessions (architecture section 18) ----------
# Work Aide handed off to Claude Code work sessions. Aide (src/tasks.ts) writes it to ~/.aide/tasks.jsonl, and here it is only read.
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


_TITLES = {}  # session file -> (size already searched, title)


def _session_title(session_file):
    """Claude Code's own title for a session (the last "ai-title" line of its file). Searched from the end, and after the
    first time only in what was added since: the open session's file is hundreds of MB and grows all the time (2026-12-27)."""
    key = str(session_file)
    done, title = _TITLES.get(key, (0, ""))
    try:
        with open(session_file, "rb") as fh:
            size = os.fstat(fh.fileno()).st_size
            if size == done:
                return title
            if size < done:  # written again from the start
                done, title = 0, ""
            with mmap.mmap(fh.fileno(), size, access=mmap.ACCESS_READ) as m:
                end = m.rfind(b"\n") + 1  # a line still being written is searched next time
                at = m.rfind(b'"ai-title"', done, end)
                while at >= 0:
                    start = m.rfind(b"\n", 0, at) + 1
                    try:
                        found = json.loads(m[start:m.find(b"\n", at)]).get("aiTitle")
                    except (ValueError, AttributeError):
                        found = None
                    if found:
                        title = found
                        break
                    at = m.rfind(b'"ai-title"', done, start)
    except (OSError, ValueError):  # gone, or empty
        return title
    _TITLES[key] = (max(end, done), title)
    return title


_SESSION_FILES = {}  # session id -> its file


def _find_session_file(session):
    if not _UUID.match(session):
        return None
    f = _SESSION_FILES.get(session)  # a session's file never moves; over a thousand folders to look through otherwise
    if f and f.is_file():
        return f
    for d in (Path.home() / ".claude" / "projects").glob("*"):
        f = d / f"{session}.jsonl"
        if f.is_file():
            _SESSION_FILES[session] = f
            return f
    return None


def tasks(limit=1000):
    """Each handed-off task's latest state, newest first. A running task whose session file has not moved
    for 15 minutes is marked stale (Aide restarted or the session hung). Each row also carries its session's
    title and whether that session's conversation moved in the last 3 minutes (session_live)."""
    home, _ = aide_home()
    f = home / "tasks.jsonl"
    last = {}
    try:
        lines = f.read_text().splitlines()
    except OSError:
        return []
    for line in lines:
        try:
            t = json.loads(line)
        except ValueError:
            continue
        if isinstance(t, dict) and t.get("id"):
            last[t["id"]] = {**last.get(t["id"], {}), **t}
    out = sorted(last.values(), key=lambda t: t.get("at", ""), reverse=True)[:limit]
    now = time.time()
    sess = {}
    for t in out:
        try:
            idle = (now - Path(t.get("session_file", "")).stat().st_mtime) / 60
        except OSError:
            idle = None
        t["idle_min"] = None if idle is None else round(idle)
        t["stale"] = t.get("status") == "running" and (idle is None or idle > 15)
        t["has_log"] = idle is not None
        sid = str(t.get("session") or t.get("id"))
        if sid not in sess:
            f = _find_session_file(sid)
            sess[sid] = {"title": _session_title(f) if f else "",
                         "live": bool(f and now - f.stat().st_mtime < 180), "has_log": bool(f)}
        t["session_title"] = sess[sid]["title"]
        t["session_live"] = sess[sid]["live"]
        t["session_has_log"] = sess[sid]["has_log"]
    return _name_packs(out, home)


def _tool_line(c):
    inp = c.get("input") or {}
    arg = ""
    for k in ("command", "file_path", "path", "pattern", "url", "query", "description", "prompt", "subject"):
        if inp.get(k):
            arg = str(inp[k]).replace("\n", " ")
            break
    return f"{c.get('name', 'tool')} {arg}"[:140]


def transcript(session, agent="", limit=400):
    """A session's (or one subagent's) local conversation, read-only: user and assistant text, one folded line per tool use."""
    if not _UUID.match(session or "") or (agent and not re.match(r"^[0-9a-f]{8,32}$", agent)):
        raise ValueError("bad id")
    main = _find_session_file(session)
    f = main
    if agent:
        f = next(iter(main.parent.glob(f"{session}/subagents/agent-{agent}.jsonl")), None) if main else None
    if not f:
        return {"entries": [], "missing": True}
    return entries(f, limit)


def entries(f, limit=400):
    """One conversation file as lines to read (also the memory map's side panel, cc/memview.py)."""
    out = []
    try:
        with open(f, encoding="utf-8", errors="replace") as fh:
            for raw in fh:
                if '"type": "user"' not in raw and '"type":"user"' not in raw and '"type": "assistant"' not in raw and '"type":"assistant"' not in raw:
                    continue
                try:
                    d = json.loads(raw)
                except ValueError:
                    continue
                if d.get("type") not in ("user", "assistant"):
                    continue
                m = d.get("message") or {}
                cont = m.get("content")
                if isinstance(cont, str):
                    cont = [{"type": "text", "text": cont}]
                for c in cont or []:
                    ty = c.get("type")
                    if ty == "text" and c.get("text", "").strip():
                        txt = c["text"].strip()
                        if txt.startswith("<system-reminder>") or txt.startswith("<tools-used"):
                            continue
                        note = txt.startswith("<task-notification>")
                        out.append({"who": "note" if note else d["type"], "text": txt[:6000], "at": d.get("timestamp", "")})
                    elif ty == "tool_use":
                        out.append({"who": "tool", "text": _tool_line(c), "at": d.get("timestamp", "")})
    except OSError:
        return {"entries": [], "missing": True}
    return {"entries": out[-limit:], "total": len(out), "idle_sec": round(time.time() - f.stat().st_mtime)}


def task_open(body):
    """The task's session transcript (read-only, for the side panel). No Terminal is opened."""
    tid = str(body.get("id", ""))
    t = next((x for x in tasks() if x.get("id") == tid), None) if tid else None
    if not t:
        raise KeyError(tid)
    sid = str(t.get("session") or tid)
    return transcript(sid, tid if t.get("session") else "")