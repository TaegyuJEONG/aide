"""First run (first downloadable version, aide docs/first-version-spec.md 3 and 8.5-8.6): the welcome page's state.

Everything is kept in the Aide home (~/.aide or AIDE_HOME), so it shows only once:

  me/first-run.json       {"started_at", "step", "view", "path", "done_at", "restart_asked_at", "back_at", "key_held"}:
                          where the welcome is. step is one of STEPS (four steps, then "done"; firstrun-steps.json holds
                          Aide's line for each). The installer may write {"step": "voice"} to start it; a home with no
                          journal, no project and no first-run file is treated as a first run too. Old ids (welcome,
                          projects, ask, and the steps cut from the 13) are moved to the step that took their place.
  me/claude-projects.json {"projects": [{"slug", "slugs", "cwd", "name", "on"}]}: the user's switch per Claude Code
                          folder. A folder that is not listed is on (spec 8.5: every folder Claude Code worked in is on
                          by default). Off means Aide never reads it and never links memory to it (aide
                          src/claude-projects.ts is the reader on Aide's side; cc/aide.py leaves it out of the memory view).
  me/permissions.json     written by Aide's helper app (aide helper/Sources/fnhelper/Perms.swift): what macOS allowed.
  voice-status.json       written by the installer while the speech model downloads (hook for the install job):
                          {"state": "downloading"|"ready"|"failed", "done_mb", "total_mb"}.

Nothing here is pretend: the project list is read from ~/.claude/projects, the permissions from the helper, the journal
lines from me/journal.jsonl.
"""
import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path

from aide import aidepaths as ap

STEPS = ("voice", "see", "key", "yours", "done")
# earlier first runs: their ids still found in a home's first-run.json mean the step that took their place
EXAMPLES = ("fundraising", "demo-command-center")
OLD_STEPS = {"welcome": "voice", "projects": "voice", "ask": "key",
             **{s: "yours" for s in ("fundraising", "answers", "apply", "fill", "coach", "dash", "roles", "review", "tour")}}
STEP_FILE = Path(__file__).with_name("firstrun-steps.json")
# Folders macOS guards with its own "access your … folder" dialog (spec 8.5): named before Aide reads them
GUARDED = ("Documents", "Desktop", "Downloads", "Library/Mobile Documents")
STT_MODEL = os.environ.get("VS_STT_MODEL", "mlx-community/whisper-large-v3-turbo")


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _read(p: Path, fallback):
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return fallback


def state_file(h: Path) -> Path: return ap.me_dir(h) / "first-run.json"
def choices_file(h: Path) -> Path: return ap.me_dir(h) / "claude-projects.json"
def perms_file(h: Path) -> Path: return ap.me_dir(h) / "permissions.json"
def voice_file(h: Path) -> Path: return h / "voice-status.json"


def step_table() -> list:
    """The four steps with Aide's lines (cc/firstrun-steps.json): the one place the words live."""
    d = _read(STEP_FILE, {})
    return d.get("steps") or [] if isinstance(d, dict) else []


def _fresh(h: Path) -> bool:
    """A home Aide has never worked in: no journal line, no project."""
    j = ap.journal(h)
    if j.is_file() and j.stat().st_size > 0:
        return False
    # the built-in Fundraising example and the demo project are Aide's own, not the user's work
    return not [i for i in ap.pack_ids(h) if i not in EXAMPLES]


def state(h: Path) -> dict:
    s = _read(state_file(h), None)
    if not isinstance(s, dict):
        s = {"step": "voice"} if _fresh(h) else {"step": "done"}
    s["step"] = OLD_STEPS.get(s.get("step"), s.get("step"))
    if s.get("step") not in STEPS:
        s["step"] = "voice"
    return s


def active(h: Path) -> bool:
    return state(h).get("step") != "done"


def save_state(h: Path, s: dict):
    ap._write(state_file(h), s)


# ---------------------------------------------------------------- Claude Code projects

def _claude_root() -> Path:
    return Path.home() / ".claude" / "projects"


def _cwd(d: Path) -> str:
    """The real folder of a ~/.claude/projects/<slug>: the cwd a session in it records (the slug loses "/", "." and "_")."""
    for f in sorted(d.glob("*.jsonl"), key=lambda f: f.stat().st_mtime, reverse=True)[:3]:
        try:
            with f.open(errors="replace") as fh:
                for _, line in zip(range(60), fh):
                    if '"cwd"' not in line:
                        continue
                    try:
                        cwd = json.loads(line).get("cwd") or ""
                    except (ValueError, AttributeError):
                        continue
                    if cwd:
                        return cwd
        except OSError:
            continue
    return ""


def _when(ts: float) -> str:
    days = (time.time() - ts) / 86400
    if days < 1:
        return "today"
    if days < 2:
        return "yesterday"
    if days < 7:
        return f"{int(days)} days ago"
    if days < 14:
        return "last week"
    if days < 60:
        return f"{int(days // 7)} weeks ago"
    return f"{int(days // 30)} months ago"


def _skip(cwd: str, h: Path) -> bool:
    """Aide's own work folders, throwaway folders and folders no longer on the Mac are not the user's projects."""
    try:
        p = Path(cwd).resolve()
    except OSError:
        return True
    for own in (h, Path.home() / ".aide"):
        try:
            o = own.resolve()
            if p == o or o in p.parents:
                return True
        except OSError:
            pass
    if not p.is_dir():
        return True
    if Path.home().resolve() in p.parents:
        return False
    return str(p).startswith(("/private/var/", "/private/tmp/", "/tmp/", "/var/folders/"))


def _found(h: Path) -> list:
    """One row per folder Claude Code has worked in on this Mac, most recently used first."""
    root = _claude_root()
    by = {}
    for d in root.iterdir() if root.is_dir() else []:
        sessions = list(d.glob("*.jsonl")) if d.is_dir() else []
        if not sessions:
            continue
        cwd = _cwd(d)
        if not cwd or _skip(cwd, h):
            continue
        row = by.setdefault(cwd, {"slugs": [], "sessions": 0, "last": 0})
        row["slugs"].append(d.name)
        row["sessions"] += len(sessions)
        row["last"] = max(row["last"], max(f.stat().st_mtime for f in sessions))
    home = str(Path.home())
    out = []
    for cwd, r in by.items():
        rel = cwd[len(home) + 1:] if cwd.startswith(home + "/") else ""
        out.append({
            "slug": sorted(r["slugs"])[0], "slugs": sorted(r["slugs"]), "cwd": cwd,
            "name": "Home folder" if cwd == home else Path(cwd).name,
            "detail": f"{r['sessions']} Claude Code chat{'s' if r['sessions'] != 1 else ''} · last used {_when(r['last'])}",
            "guarded": next((g.split("/")[-1] if "/" not in g else "iCloud Drive" for g in GUARDED if rel == g or rel.startswith(g + "/")), ""),
            "last": r["last"],
        })
    out.sort(key=lambda x: -x["last"])
    return out


def choices(h: Path) -> dict:
    """slug -> on/off as the user set it (unset = on)."""
    d = _read(choices_file(h), {})
    out = {}
    for p in (d.get("projects") or []) if isinstance(d, dict) else []:
        for s in p.get("slugs") or [p.get("slug")]:
            if s:
                out[s] = bool(p.get("on", True))
    return out


def projects(h: Path) -> list:
    ch = choices(h)
    rows = _found(h)
    for r in rows:
        r["on"] = all(ch.get(s, True) for s in r["slugs"])
    return rows


def set_project(h: Path, cwd: str, on: bool) -> list:
    """Turn one folder on or off. The whole list is written, so Aide's side reads one file with every folder in it."""
    rows = projects(h)
    if not any(r["cwd"] == cwd for r in rows):
        raise KeyError("no such project")
    for r in rows:
        if r["cwd"] == cwd:
            r["on"] = bool(on)
    ap._write(choices_file(h), {"updated_at": _now(), "projects": [
        {"slug": r["slug"], "slugs": r["slugs"], "cwd": r["cwd"], "name": r["name"], "on": r["on"]} for r in rows]})
    return rows


def off_slugs(h: Path) -> set:
    """~/.claude/projects folder names the user switched off (cc/aide.py leaves them out of what it shows and reads)."""
    return {s for s, on in choices(h).items() if not on}


# ---------------------------------------------------------------- voice, permissions, journal

def _model_cached() -> bool:
    d = Path.home() / ".cache" / "huggingface" / "hub" / ("models--" + STT_MODEL.replace("/", "--")) / "snapshots"
    try:
        return d.is_dir() and any(d.iterdir())
    except OSError:
        return False


def voice(h: Path) -> dict:
    """How far the speech model is. The installer writes ~/.aide/voice-status.json; with no file, a model already on disk
    counts as ready, and otherwise nothing is shown (no pretend progress)."""
    v = _read(voice_file(h), None)
    if isinstance(v, dict) and v.get("state") in ("downloading", "ready", "failed"):
        out = {"state": v["state"]}
        try:
            done, total = float(v.get("done_mb") or 0), float(v.get("total_mb") or 0)
            if total > 0:
                out["pct"] = max(0, min(100, round(done * 100 / total)))
                out["total_mb"] = round(total)
        except (TypeError, ValueError):
            pass
        return out
    return {"state": "ready"} if _model_cached() else {"state": "unknown"}


def perms(h: Path) -> dict:
    """What Aide's helper app last saw macOS allow. "seen" is False until the helper has written the file once."""
    p = _read(perms_file(h), None)
    if not isinstance(p, dict):
        return {"seen": False}
    return {"seen": True, "accessibility": bool(p.get("accessibility")), "screen": bool(p.get("screen")),
            "microphone": str(p.get("microphone") or ""), "speech": str(p.get("speech") or ""), "at": p.get("at")}


def journal(h: Path, since: str = "", limit: int = 30) -> list:
    """Journal lines written since the first run started, newest last (the side panel beside Aide's card)."""
    out = []
    try:
        lines = ap.journal(h).read_text(errors="replace").splitlines()[-400:]
    except OSError:
        return out
    for line in lines:
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if not isinstance(r, dict) or (since and str(r.get("at") or "") < since):
            continue
        title = str(r.get("title") or "").strip()
        did = str(r.get("did") or r.get("text") or "").strip()
        if title or did:
            out.append({"at": r.get("at"), "title": title[:140], "did": did[:280], "project": r.get("pack") or ""})
    return out[-limit:]


def ask_file(h: Path) -> Path: return ap.me_dir(h) / "permissions-ask.json"


def ask_mac(h: Path, what: str):
    """"Show me the switch": Aide's helper reads this file and asks macOS once (Accessibility or Screen Recording), which
    puts Aide in that Settings list. "microphone" (the voice step): the Mac's own Allow box for the microphone, then the one
    for turning speech into words. Only the helper can ask: the permission belongs to Aide.app, not to this server."""
    if what not in ("accessibility", "screen", "microphone"):
        raise KeyError("unknown permission")
    ap._write(ask_file(h), {"ask": what, "at": _now()})


# ---------------------------------------------------------------- what the page reads and changes

def view(h: Path) -> dict:
    s = state(h)
    if s.get("step") != "done" and not s.get("started_at"):
        s = {**s, "started_at": _now()}
        save_state(h, s)
    rows = projects(h)
    return {
        "active": s["step"] != "done", "step": s["step"], "path": s.get("path"), "view": s.get("view") or "", "say": s.get("say") or "",
        "steps": step_table(), "back": bool(s.get("back_at")), "restarting": bool(s.get("restart_asked_at")) and not s.get("back_at"),
        "listening": key_held(h),
        "key_at": str((_read(key_file(h), None) or {}).get("at") or ""),
        "projects": [{k: r[k] for k in ("cwd", "name", "detail", "guarded", "on")} for r in rows],
        "voice": voice(h), "perms": perms(h),
        "journal": journal(h, s.get("started_at", "")),
    }


def key_file(h: Path) -> Path: return ap.me_dir(h) / "first-run-key.json"


def key_held(h: Path) -> bool:
    """Is the right Command key down right now? This file is written at the press and at the release: by Aide's Mac app on the
    voice step (helper Perms.talkKey), by Aide (src/first-run-card.ts keyHeld) on the key step. A mark older than a minute
    is a press that never ended."""
    k = _read(key_file(h), None)
    if not isinstance(k, dict) or not k.get("held"):
        return False
    try:
        return time.time() - datetime.fromisoformat(str(k.get("at")).replace("Z", "+00:00")).timestamp() < 60
    except ValueError:
        return False


def _next_step(step: str) -> str:
    i = STEPS.index(step)
    return STEPS[min(i + 1, len(STEPS) - 1)]


def change(h: Path, body: dict) -> dict:
    """{"project": cwd, "on": bool} flips a switch; {"step": name} moves the welcome on (the last one, "done", ends it).
    Leaving the project list fixes the path: any project on = "continue" (path B), all off = "scratch" (path A)."""
    if "project" in body:
        set_project(h, str(body["project"]), bool(body.get("on")))
    if body.get("next"):  # the one Next button: the step after the one the page is on ("next" names it: Aide may have moved on)
        cur = state(h)["step"]
        if body["next"] is not True and body["next"] != cur:
            return view(h)
        body = {**body, "step": _next_step(cur)}
    if body.get("restart"):  # "Restart Aide": noted here, so Aide says "I'm back." when it is up again and the page moves on
        s = state(h)
        s["restart_asked_at"] = _now()
        s.pop("back_at", None)
        s.setdefault("started_at", _now())
        save_state(h, s)
    if "say" in body and "step" not in body:  # inside the tour step: the stop Aide is on (card shows and says it)
        s = state(h)
        s["say"] = str(body["say"])[:300]
        s["view"] = str(body.get("key") or "tour")[:40]
        save_state(h, s)
    elif "view" in body and "step" not in body:  # the page followed the user inside a step (Programs, Shortlist, Answers)
        s = state(h)
        s["view"] = str(body["view"])[:40]
        save_state(h, s)
    if "step" in body:
        step = str(body["step"])
        if step not in STEPS:
            raise KeyError("no such step")
        s = state(h)
        s["step"] = step
        s.pop("view", None)
        s.pop("say", None)
        s.setdefault("started_at", _now())
        if step in ("yours", "done") and not s.get("path"):
            s["path"] = "continue" if any(r["on"] for r in projects(h)) else "scratch"
        if step == "done":
            s["done_at"] = _now()
        save_state(h, s)
    return view(h)
