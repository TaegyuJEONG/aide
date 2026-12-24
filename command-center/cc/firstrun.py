"""First run (first downloadable version, aide docs/first-version-spec.md 3 and 8.5-8.6): the welcome page's state.

Everything is kept in the Aide home (~/.aide or AIDE_HOME), so it shows only once:

  me/first-run.json       {"started_at", "step", "view", "name", "opened_at", "screen_at", "path", "done_at",
                          "restart_asked_at", "back_at", ...}: where the welcome is. step is one of STEPS (eight steps, then "done"), view the place
                          inside it ("" = the step's first line, else a key of that step's "views" in firstrun-steps.json,
                          which holds Aide's lines). Two sides write it, each reading it again first: the page (change()
                          below) and Aide (src/first-run-card.ts). Neither moves it backwards. The installer may write
                          {"step": "voice"} to start it; a home with no journal, no project and no first-run file is
                          treated as a first run too. Ids of earlier first runs mean the step that took their place.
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

STEPS = ("voice", "name", "see", "project", "apply", "change", "build", "yours", "done")
# the places inside each step, in the order they come ("" first; the words are in firstrun-steps.json)
VIEWS = {"voice": ("mic", "speech", "micno"), "name": ("hi",), "see": ("ax", "scr", "fish", "sodo"), "project": ("memory", "skills"),
         "apply": ("fill", "filled"), "change": ("two",), "build": ("ask", "chose", "both"),
         "yours": ("t1", "t2", "t3", "t4", "gone", "folders", "go")}
EXAMPLES = ("fundraising", "demo-command-center")
# earlier first runs: their ids still found in a home's first-run.json mean the step that took their place ("apply" is a step
# of its own again)
OLD_STEPS = {"welcome": "voice", "projects": "voice", "ask": "see", "key": "see",
             **{s: "project" for s in ("fundraising", "answers", "fill", "coach", "dash", "roles", "review", "tour")}}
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
    """The eight steps with Aide's lines (cc/firstrun-steps.json): the one place the words live."""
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
    was = s.get("step")
    s["step"] = OLD_STEPS.get(was, was)
    if s.get("step") not in STEPS:
        s["step"] = "voice"
    if s["step"] != was or s.get("view") not in VIEWS.get(s["step"], ()):
        s.pop("view", None)
    return s


def _rank(step: str, view: str) -> tuple:
    """How far along a place is, so that nobody moves the first run backwards."""
    v = VIEWS.get(step, ())
    return STEPS.index(step), v.index(view) + 1 if view in v else 0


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
            "detail": f"{'~/' + rel if rel else '~' if cwd == home else cwd} · {r['sessions']} chat{'s' if r['sessions'] != 1 else ''} · {_when(r['last'])}",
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
    """What Aide's helper app last saw macOS allow. "seen" is False until the helper has written the file once.
    "..._refused": the switch in Settings is on for an older copy of Aide, so macOS still says no (helper PermCheck.swift)."""
    p = _read(perms_file(h), None)
    if not isinstance(p, dict):
        return {"seen": False}
    return {"seen": True, "accessibility": bool(p.get("accessibility")), "screen": bool(p.get("screen")),
            "accessibility_refused": bool(p.get("accessibility_refused")), "screen_refused": bool(p.get("screen_refused")),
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
    """Aide's helper reads this file and asks macOS once. "accessibility" and "screen" (step 3) put Aide in that Settings list.
    "microphone" and "speech" (step 1) bring up the Mac's own Allow boxes. Only the helper can ask: the permission belongs to
    Aide.app, not to this server."""
    if what not in ("accessibility", "screen", "microphone", "speech"):
        raise KeyError("unknown permission")
    ap._write(ask_file(h), {"ask": what, "at": _now()})


# ---------------------------------------------------------------- what the page reads and changes

def talk_file(h: Path) -> Path: return ap.me_dir(h) / "first-run-talk.json"


def _told(h: Path, s: dict) -> bool:
    """Has Aide begun to say its line for this place? It notes each one it says (src/first-run-talk.ts "told")."""
    t = _read(talk_file(h), None)
    return isinstance(t, dict) and f"{s['step']}/{s.get('view') or ''}" in (t.get("told") or [])


def view(h: Path) -> dict:
    s = state(h)
    if s.get("step") != "done" and not s.get("started_at"):
        s = {**s, "started_at": _now()}
        save_state(h, s)
    rows, p = projects(h), perms(h)
    return {
        "active": s["step"] != "done", "step": s["step"], "view": s.get("view") or "", "name": s.get("name") or "", "path": s.get("path"),
        "steps": step_table(), "opened": bool(s.get("opened_at")), "back": bool(s.get("back_at")),
        "restarting": bool(s.get("restart_asked_at")) and not s.get("back_at"), 
        # Aide restarted after the page asked for Screen Recording, and macOS still says no
        "still_off": bool(s.get("screen_at") and p.get("seen") and not p.get("screen") and str(s.get("back_at") or "") > str(s["screen_at"])),
        "told": _told(h, s), "missed": bool(s.get("missed")),
        "say": str(s.get("say") or "") if s.get("say_for") == f"{s['step']}/{s.get('view') or ''}" else "",
        "listening": key_held(h),
        "key_at": str((_read(key_file(h), None) or {}).get("at") or ""),
        "projects": [{k: r[k] for k in ("cwd", "name", "detail", "guarded", "on")} for r in rows],
        "voice": voice(h), "perms": p,
        "journal": journal(h, s.get("started_at", "")),
    }


def key_file(h: Path) -> Path: return ap.me_dir(h) / "first-run-key.json"


def key_held(h: Path) -> bool:
    """Is the right Command key down right now? This file is written at the press and at the release: by Aide's Mac app on the
    voice step (helper Perms.talkKey), by Aide (src/first-run-card.ts keyHeld) after it. A mark older than a minute is a
    press that never ended."""
    k = _read(key_file(h), None)
    if not isinstance(k, dict) or not k.get("held"):
        return False
    try:
        return time.time() - datetime.fromisoformat(str(k.get("at")).replace("Z", "+00:00")).timestamp() < 60
    except ValueError:
        return False


def _move(h: Path, step: str, view: str):
    """Go to a place, only forwards: Aide may have moved on since the page last looked, and then this does nothing."""
    if step not in STEPS or (view and view not in VIEWS.get(step, ())):
        raise KeyError("no such step")
    s = state(h)
    if _rank(step, view) <= _rank(s["step"], s.get("view") or ""):
        return
    s["step"] = step
    for k in ("view", "say", "say_for", "missed"):  # they belong to the place that is left
        s.pop(k, None)
    if view:
        s["view"] = view
    s.setdefault("started_at", _now())
    if view == "scr":
        s["screen_at"] = _now()
    if step in ("yours", "done") and not s.get("path"):
        s["path"] = "continue" if any(r["on"] for r in projects(h)) else "scratch"
    if step == "done":
        s["done_at"] = _now()
    save_state(h, s)


def change(h: Path, body: dict) -> dict:
    """What the page may change: {"project": cwd, "on": bool} flips a switch; {"step": id} and {"view": id} (or both) move on,
    never back ("done" ends the welcome); {"opened": true} the black opening is over; {"asked": "screen"} the page asked macOS
    for Screen Recording again; {"restart": true} Restart Aide was pressed.
    The last step fixes the path: any project on = "continue" (path B), all off = "scratch" (path A)."""
    if "project" in body:
        set_project(h, str(body["project"]), bool(body.get("on")))
    if body.get("opened") or body.get("restart") or body.get("asked") == "screen":
        s = state(h)
        s.setdefault("started_at", _now())
        if body.get("opened"):
            s.setdefault("opened_at", _now())
            # opened with a click: Aide goes by the talk key's record (first-run-card.ts opened)
            if str((_read(key_file(h), None) or {}).get("at") or "") < str(s["started_at"]):
                ap._write(key_file(h), {"held": False, "at": _now()})
        if body.get("asked") == "screen":
            s["screen_at"] = _now()
        if body.get("restart"):  # noted, so Aide knows why it was started again and the page moves on
            s["restart_asked_at"] = _now()
            s.pop("back_at", None)
        save_state(h, s)
    if "step" in body:
        _move(h, str(body["step"]), str(body.get("view") or ""))
    elif "view" in body:  # inside the step it belongs to; a view of a step that is over does nothing
        v = str(body["view"] or "")
        step = next((k for k, vs in VIEWS.items() if v in vs), "")
        if not step:
            raise KeyError("no such view")
        if step == state(h)["step"]:
            _move(h, step, v)
    return view(h)
