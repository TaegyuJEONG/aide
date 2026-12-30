"""First run (first downloadable version, aide docs/first-version-spec.md 3 and 8.5-8.6): the welcome page's state.

Everything is kept in the Aide home (~/.aide or AIDE_HOME), so it shows only once:

  me/first-run.json       {"started_at", "step", "view", "name", "opened_at", "screen_at", "path", "done_at",
                          "restart_asked_at", "back_at", ...}: where the welcome is. step is one of STEPS (nine steps, then "done"), view the place
                          inside it ("" = the step's first line, else a key of that step's "views" in firstrun-steps.json,
                          which holds Aide's lines). Two sides write it, each reading it again first: the page (change()
                          below) and Aide (src/first-run-card.ts). Neither moves it backwards. The installer may write
                          {"step": "voice"} to start it; a home with no journal, no project and no first-run file is
                          treated as a first run too. Ids of earlier first runs mean the step that took their place.
  me/first-run-page.json  what the page tells Aide about its own screen, written only here (page_note() below): {"shown": "step/view"
                          that is drawn and stands still, "asks": what the example form asks for, "fill": how far it is filled}. Aide's line waits for "shown".
  me/first-job.json       the job of the last step ("start"), written only by Aide (src/first-job.ts); the page shows it.
  me/first-job-act.jsonl  what the last page pressed ({"at", "do", ...} lines), appended here, read by src/first-job.ts.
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
import threading
import json
import os
import re
import time
import shutil
import subprocess
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from aide import aidepaths as ap

STEPS = ("voice", "name", "see", "project", "apply", "change", "build", "yours", "start", "done")
# the places inside each step, in the order they come ("" first; the words are in firstrun-steps.json)
VIEWS = {"voice": ("mic", "speech", "micno"), "name": ("hi",), "see": ("ax", "scr", "reopen", "fish", "sodo", "esc", "back", "ready"),
         "project": ("sources", "mem", "own", "kit", "ask", "built", "programs", "memory", "skills", "tree"), "apply": ("asks", "go", "fill", "filled", "own", "facts", "skill"), "change": ("two",),
         "build": ("ask", "chose", "half", "both"), "yours": ("ready", "t1", "t2", "t3", "t4", "gone", "center"), "start": ("pick", "job", "end")}
# places an older file may still name, and places with no line of their own: where they land (src/first-run-card.ts PLACES, the same)
PLACES = {("yours", "folders"): ("start", "pick"), ("yours", "go"): ("start", "pick"),
          ("yours", ""): ("yours", "ready"), ("yours", "why2"): ("yours", "ready"), ("yours", "t0"): ("yours", "ready"), ("start", ""): ("start", "pick")}
# inside the last step the picks may be gone back to: start again, try another
FREE = ("pick", "job", "end")
JOB_DOS = ("start", "reach", "program", "project", "say", "answer", "keep", "shorter", "undo", "stop", "again", "back", "finish", "open", "pick")
EXAMPLES = ("fundraising", "demo-command-center")
# earlier first runs: their ids still found in a home's first-run.json mean the step that took their place ("apply" is a step
# of its own again)
OLD_STEPS = {"welcome": "voice", "projects": "voice", "ask": "see", "key": "see", "guide": "project",
             **{s: "project" for s in ("fundraising", "answers", "fill", "coach", "dash", "roles", "review", "tour")}}
STEP_FILE = Path(__file__).with_name("firstrun-steps.json")
STOPS_FILE = Path(__file__).with_name("firstrun-stops.json")
# Folders macOS guards with its own "access your … folder" dialog (spec 8.5): named before Aide reads them
GUARDED = ("Documents", "Desktop", "Downloads", "Library/Mobile Documents")
STT_MODEL = os.environ.get("VS_STT_MODEL", "mlx-community/whisper-large-v3-turbo")


def _gone():
    """Seconds the preview was stopped (scripts/preview/run.mts): both of its servers go by the same clock."""
    try:
        return float((Path(os.environ["CC_DATA"]) / "stopped-for").read_text())
    except (KeyError, OSError, ValueError):
        return 0.0


def _now():
    return datetime.fromtimestamp(time.time() - _gone(), timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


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
    """The nine steps with Aide's lines (cc/firstrun-steps.json): the one place the words live."""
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
    if s["step"] != was:
        s.pop("view", None)
    s["step"], view = PLACES.get((s["step"], s.get("view") or ""), (s["step"], s.get("view") or ""))
    if view in VIEWS.get(s["step"], ()):
        s["view"] = view
    else:
        s.pop("view", None)
    return s


def _rank(step: str, view: str) -> tuple:
    """How far along a place is, so that nobody moves the first run backwards."""
    v = VIEWS.get(step, ())
    return STEPS.index(step), v.index(view) + 1 if view in v else 0


def active(h: Path) -> bool:
    """The welcome comes first: not when it is over, nor when the user pressed Finish later."""
    s = state(h)
    return s.get("step") != "done" and not s.get("left_at")


def example(h: Path) -> bool:
    """The walk is showing its made-up story, so the pages it opens are filled with sample data."""
    s = state(h)
    return s.get("step") in ("see", "project", "apply", "change", "build", "yours") and not s.get("left_at")   # "see": the page loads them ahead, hidden


# ---------------------------------------------------------------- the guide bar: where, how long, back and forward

def stop_table() -> dict:
    return _read(STOPS_FILE, {"parts": [], "stops": []})


def stop_of(step: str, view: str) -> int:
    """The index of the stop a place belongs to (src/first-run-card.ts stopOf, the same)."""
    stops = stop_table()["stops"]
    at = f"{step}/{view}"
    for want in (at, step):
        for i, x in enumerate(stops):
            if want in x["has"]:
                return i
    return 0


def _switches(h: Path) -> tuple:
    p = perms(h)
    return (p.get("accessibility") is not False, p.get("screen") is not False)


def _left_out(h: Path, s: dict, i: int) -> bool:
    """Would leaving the stop now leave something of it out?"""
    far, sid = int(s.get("far") or 0), stop_table()["stops"][i]["id"]
    if i < far:
        return False
    if sid == "name":
        return not s.get("name")
    if sid == "screen":
        p = perms(h)
        return not (p.get("accessibility") and p.get("screen"))
    return not (sid == "keys" and s.get("view") == "ready")


def enter(h: Path, s: dict, to: tuple, how: str) -> bool:
    """Keeps the furthest stop reached and what was left out when the run goes from s to the place `to` (before it is
    written there). False: an automatic step must wait, because the user went back and is looking at an earlier stop.
    how: "auto", "user" (their own press or words) or "skip". src/first-run-card.ts enter(), the same."""
    stops = stop_table()["stops"]
    i, j = stop_of(s["step"], s.get("view") or ""), stop_of(*to)
    far, out = max(int(s.get("far") or 0), i), list(s.get("skipped") or [])
    if how == "auto" and i < j and i < far:
        return False
    if j > i:
        for k in range(i, j):
            sid = stops[k]["id"]
            done = k == i and (how != "skip" or not _left_out(h, {**s, "far": far}, k))
            off = (sid == "screen" and not all(_switches(h))) or (sid == "eyes" and not _switches(h)[1])
            if done and not off and how != "skip":
                out = [x for x in out if x != sid]
            elif (k >= far or (k == i and i == far)) and (not done or off) and sid not in out:
                out.append(sid)
    s["far"], s["skipped"] = max(far, j), out
    return True


def time_file(h: Path) -> Path: return ap.me_dir(h) / "first-run-time.json"


def tick(h: Path, s: dict) -> dict:
    """How long each stop has really taken: added as the page asks, never while paused, left or closed (over 10 s apart)."""
    t = _read(time_file(h), {})
    t = t if isinstance(t, dict) else {}
    spent, now = dict(t.get("spent") or {}), time.time() - _gone()
    if s.get("step") == "done" or s.get("paused_at") or s.get("left_at") or not s.get("opened_at"):
        if t.get("at"):
            ap._write(time_file(h), {"spent": spent, "at": 0})
        return spent
    gap = now - float(t.get("at") or 0)
    if 0 <= gap < 1:
        return spent
    if gap <= 10:
        sid = stop_table()["stops"][stop_of(s["step"], s.get("view") or "")]["id"]
        spent[sid] = round(float(spent.get(sid) or 0) + gap, 2)
    ap._write(time_file(h), {"spent": spent, "at": now})
    return spent


def time_left(spent: dict, cur: int, skipped: list, far: int) -> int:
    """Minutes left: the usual length of what is still ahead, at the pace this user has gone so far."""
    stops = stop_table()["stops"]
    done = [x for k, x in enumerate(stops) if k < max(cur, far) and x["id"] not in skipped and x["id"] != "voice" and spent.get(x["id"], 0) > 10]
    usual = sum(x["sec"] for x in done)
    pace = max(0.75, min(2.5, sum(spent[x["id"]] for x in done) / usual)) if usual else 1.0
    ahead = sum(x["sec"] for k, x in enumerate(stops) if k > cur) * pace
    here = max(stops[cur]["sec"] * pace - float(spent.get(stops[cur]["id"]) or 0), min(15, stops[cur]["sec"]))
    return max(1, int((ahead + here + 30) // 60))


# the bar's Next inside an application: what it says, and the press Aide gets (src/first-job-questions.ts)
MATERIAL_NEXT = {"material": ("Skip", {"do": "answer", "text": "skip the rest"}),  # id: the open question
                 "material-ready": ("Next", {"do": "answer", "id": "ready", "text": "choose"})}


def guide(h: Path, s: dict) -> dict:
    """What the bar shows (cc/first-nav.js)."""
    table = stop_table()
    stops = table["stops"]
    cur = stop_of(s["step"], s.get("view") or "")
    far, out = max(int(s.get("far") or 0), cur), list(s.get("skipped") or [])
    here = stops[cur]["part"]
    parts = []
    for n, name in enumerate(table["parts"]):
        mine = [(k, x) for k, x in enumerate(stops) if x["part"] == n]
        parts.append({"name": name, "here": n == here, "open": mine[0][0] <= far,
                      "done": n != here and all(k < far and x["id"] not in out for k, x in mine)})
    # the smaller steps of the part in progress; one that was skipped gets no check
    mine, at = (table.get("subs") or [])[here:here + 1], f'{s["step"]}/{s.get("view") or ""}'
    mine = mine[0] if mine else []
    now = next((k for want in (at, s["step"]) for k, x in enumerate(mine) if want in x["has"]), 0)
    subs = [{"name": x["name"], "here": k == now,
             "done": k < now and stops[stop_of(*(x["has"][0].split("/") + [""])[:2])]["id"] not in out} for k, x in enumerate(mine)]
    spent = tick(h, s)
    if here == len(table["parts"]) - 1:
        left = "Last part, no rush"
    else:
        left = f"About {time_left(spent, cur, out, far)} min {'in all' if far == 0 else 'left'}"
    job_back = s["step"] == "start" and bool(job(h)) and (s.get("view") or "") != "pick"
    nxt = None if stops[cur]["id"] == "start" else "Skip" if _left_out(h, {**s, "far": far}, cur) else "Next"
    # inside the last part: the questions of the application material can be left, and "ready" leads on to the programs
    phase = (job(h) or {}).get("phase") if job_back else None
    if phase in MATERIAL_NEXT:
        nxt = MATERIAL_NEXT[phase][0]
    return {"parts": parts, "subs": subs, "n": here + 1, "left": left, "paused": bool(s.get("paused_at")), "gone": bool(s.get("left_at")),
            "visit": int(s.get("visit") or 0), "back": job_back or _back_to(h, s) is not None,
            "next": nxt,
            "again": cur < far}


def _back_to(h: Path, s: dict):
    stops = stop_table()["stops"]
    k = stop_of(s["step"], s.get("view") or "") - 1
    if k >= 0 and stops[k]["id"] == "eyes" and not _switches(h)[1]:
        k -= 1
    return k if k >= 0 and stops[k]["id"] != "voice" else None


def nav(h: Path, what: str, part=None) -> None:
    """A press on the bar. Back and Next bump "visit": Aide then drops what it was saying and says the new place's line,
    and the page loads that place afresh. What was done stays: permissions, the name, the job, the answers."""
    if what not in ("back", "next", "part", "pause", "resume", "leave"):
        raise KeyError("no such act")
    table = stop_table()
    stops = table["stops"]
    with locked(h):
        s = state(h)
        if s["step"] == "done":
            return
        if what in ("pause", "leave"):
            s["paused_at" if what == "pause" else "left_at"] = _now()
            return save_state(h, s)
        if what == "resume" and not (s.get("paused_at") or s.get("left_at")):
            return
        cur = stop_of(s["step"], s.get("view") or "")
        far = max(int(s.get("far") or 0), cur)
        for k in ("paused_at", "left_at"):
            s.pop(k, None)
        s["visit"] = int(s.get("visit") or 0) + 1
        to, how = None, "user"
        if what == "back":
            if s["step"] == "start" and job(h) and (s.get("view") or "") != "pick":
                s["visit"] -= 1
                save_state(h, s)
                return press(h, {"do": "back"})
            to = _back_to(h, s)
        elif what == "next" and s["step"] == "start" and (s.get("view") or "") != "pick" and (job(h) or {}).get("phase") in MATERIAL_NEXT:
            s["visit"] -= 1
            save_state(h, s)
            j = job(h)
            act = MATERIAL_NEXT[j["phase"]][1]
            return press(h, {"id": str((j.get("ask") or {}).get("id") or ""), **act})
        elif what == "next" and stops[cur]["id"] != "start":
            to, how = cur + 1, "skip" if _left_out(h, {**s, "far": far}, cur) else "user"
            # one switch at a time, as Skip has always done it
            if s["step"] == "see" and (s.get("view") or "") in ("", "ax") and not _switches(h)[1]:
                to = None
                enter(h, s, ("see", "scr"), "skip")
                s["view"], s["screen_at"] = "scr", _now()
            elif stops[to]["id"] == "eyes" and not _switches(h)[1]:
                to += 1
        elif what == "part":
            first = next((k for k, x in enumerate(stops) if x["part"] == part), None)
            if first is not None and first <= far and first != cur:
                to, how = first, "skip" if first > cur and _left_out(h, {**s, "far": far}, cur) else "user"
        if to is not None:
            step, view = stops[to]["at"].split("/")
            if stops[to]["id"] == "name" and s.get("name"):
                view = "hi"
            enter(h, s, (step, view), how)
            s["step"] = step
            for k in ("view", "say", "say_for", "missed", "restart_asked_at", "pick"):
                s.pop(k, None)
            if view:
                s["view"] = view
        save_state(h, s)
        if page_file(h).exists():  # what the page said about the place that is left
            ap._write(page_file(h), {k: v for k, v in (_read(page_file(h), {}) or {}).items() if k == "asks"})


@contextmanager
def locked(h: Path):
    """Aide writes this file too (src/first-run-card.ts, the same lock file): one side at a time reads, changes and writes,
    else a write made in between is lost. A lock left by a process that died is taken over, nobody waits over 2 seconds."""
    lock = Path(str(state_file(h)) + ".lock")
    lock.parent.mkdir(parents=True, exist_ok=True)
    until, held = time.monotonic() + 2, False
    while not held and time.monotonic() < until:
        try:
            os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
            held = True
        except FileExistsError:
            try:
                if time.time() - lock.stat().st_mtime > 5:
                    lock.unlink()
            except OSError:
                pass
            time.sleep(0.005)
    try:
        yield
    finally:
        if held:
            lock.unlink(missing_ok=True)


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
    if "/Claude/scratch-workspaces/" in str(p):  # a Claude app session with "No folder"
        return True
    home = Path.home().resolve()
    if home in p.parents:  # a hidden folder (a tool's own work folder) is not a project
        return any(part.startswith(".") for part in p.relative_to(home).parts)
    return f"{p}/".startswith(("/private/var/", "/private/tmp/", "/tmp/", "/var/folders/"))


def _project(cwd: str) -> str:
    """The project a chat's folder belongs to: its Git repository (a worktree counts as the repository it came from), so
    subfolders and worktrees are not rows of their own. Outside a repository, and when the home folder is one: the folder."""
    p, home = Path(cwd), Path.home()
    for d in (p, *p.parents):
        if d == home:
            break
        g = d / ".git"
        try:
            if g.is_file():
                to = g.read_text(errors="replace").partition("gitdir:")[2].strip()
                return to.split("/.git/worktrees/")[0] if "/.git/worktrees/" in to else str(d)
            if g.is_dir():
                return str(d)
        except OSError:
            break
    return cwd


def _found(h: Path, skip=()) -> list:
    """One row per folder Claude Code has worked in on this Mac, most recently used first. skip: chat folders not opened."""
    root = _claude_root()
    by = {}
    for d in root.iterdir() if root.is_dir() else []:
        sessions = list(d.glob("*.jsonl")) if d.is_dir() and d.name not in skip else []
        if not sessions:
            continue
        cwd = _cwd(d)
        if not cwd:
            continue
        cwd = _project(cwd)
        if _skip(cwd, h):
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


def _gh() -> str:
    """The gh tool, also when the app's PATH does not have it ("" none). VS_GH: tests (empty: none)."""
    if "VS_GH" in os.environ:
        return os.environ["VS_GH"]
    return shutil.which("gh") or next((p for p in ("/opt/homebrew/bin/gh", "/usr/local/bin/gh") if os.path.exists(p)), "")


def _github() -> list:
    """The user's GitHub projects, only when gh is there and signed in; else nothing, and nothing is said about it."""
    gh = _gh()
    if not gh:
        return []
    try:
        r = subprocess.run([gh, "repo", "list", "--limit", "200", "--json", "name,nameWithOwner,isPrivate,updatedAt"], capture_output=True,
                           text=True, timeout=20, env={**os.environ, "GH_PROMPT_DISABLED": "1"})
        rows = json.loads(r.stdout) if r.returncode == 0 else []
        return [{"name": str(x["name"]), "repo": str(x["nameWithOwner"]), "tag": "Private" if x.get("isPrivate") else "Public",
                 "last": datetime.fromisoformat(str(x["updatedAt"]).replace("Z", "+00:00")).timestamp()} for x in rows]
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        return []


def _origin(cwd: str) -> str:
    """"owner/name" of the folder's GitHub origin, in small letters ("" none)."""
    try:
        r = subprocess.run(["git", "-C", cwd, "config", "--get", "remote.origin.url"], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return ""
    m = re.search(r"github\.com[:/]([^/]+/[^/]+?)(?:\.git)?/?$", r.stdout.strip(), re.I)
    return m.group(1).lower() if m else ""


def picker(h: Path, github: bool = False) -> dict:
    """The last page's list: names only. Claude Code projects that are switched on (not the home folder, which holds all the
    others), then with github=True the GitHub ones merged in: one row for a name that is in both places."""
    off, home = off_slugs(h), str(Path.home())
    rows = [{"name": r["name"], "cwd": r["cwd"], "claude": True, "tag": "", "repo": "", "last": r["last"]}
            for r in _found(h, off) if r["cwd"] != home]
    theirs = _github() if github else []
    by = {r["name"].lower(): r for r in reversed(rows)}
    cloned = {}  # one row per GitHub repository: of two folders of it, the one used last
    for r in list(rows) if theirs else []:
        o = _origin(r["cwd"])
        if o and o in cloned:
            rows.remove(r)
        elif o:
            cloned[o] = r
    offed = {r["name"].lower() for r in projects(h) if not r["on"]} if theirs else set()
    for g in theirs:
        mine = cloned.get(g["repo"].lower()) or by.get(g["name"].lower())
        if mine and not mine["repo"]:
            mine.update(tag=g["tag"], repo=g["repo"])
        elif g["name"].lower() not in offed:
            rows.append({"name": g["name"], "cwd": "", "claude": False, "tag": g["tag"], "repo": g["repo"], "last": g["last"]})
    rows.sort(key=lambda r: -r["last"])
    return {"github": bool(theirs), "projects": [{**{k: r[k] for k in ("name", "cwd", "claude", "tag", "repo")}, "when": _when(r["last"])} for r in rows]}


# ---------- the list is read ahead: reading every chat takes seconds, and nobody waits for it on the last page ----------
_LIST = {"key": None, "at": 0.0, "value": None}
_LIST_LOCK = threading.Lock()


def _list_key(h: Path) -> tuple:
    try:
        return str(h), choices_file(h).stat().st_mtime_ns  # a project switched on or off: read again
    except OSError:
        return str(h), 0


def _keep_list(h: Path, older: float):
    with _LIST_LOCK:
        key = _list_key(h)
        if _LIST["key"] != key or time.time() - _LIST["at"] > older:
            value = picker(h, github=True)
            _LIST.update(key=key, value=value, at=time.time())
        return _LIST["value"]


def read_ahead(h: Path, older: float = 120):
    """Called on the page's every look. From the moment the two switches are on (or the permission step is behind) the list
    is read in the background, and again when it is older than `older` seconds."""
    if _LIST_LOCK.locked() or (_LIST["key"] == _list_key(h) and time.time() - _LIST["at"] <= older):
        return
    s = state(h)
    if not s or s.get("step") == "done" or not (s.get("step") in STEPS[STEPS.index("project"):] or all(_switches(h)) and perms(h)["seen"]):
        return
    threading.Thread(target=_keep_list, args=(h, older), daemon=True).start()


def listed(h: Path, github: bool = False) -> dict:
    """picker() for the page: what was read ahead, at once; a fresh read follows when it is a minute old."""
    if _LIST["key"] == _list_key(h):
        read_ahead(h, 60)
        return _LIST["value"]
    if not github and not _LIST_LOCK.locked():
        return picker(h)  # nothing is read yet: the Claude Code ones first, as before
    return _keep_list(h, 60)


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
            "screen_waits": bool(p.get("screen_waits")), "reopen_box": bool(p.get("reopen_box")), "reopened": bool(p.get("reopened")),
            "microphone": str(p.get("microphone") or ""), "speech": str(p.get("speech") or ""), "at": p.get("at"),
            "typed": bool(p.get("typed"))}  # no microphone here (the real beta in a browser): every line asks to type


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


def ask_mac(h: Path, what: str, pressed: bool = False):
    """Aide's helper reads this file and asks macOS once. "accessibility" and "screen" (step 3) put Aide in that Settings list.
    "microphone" and "speech" (step 1) bring up the Mac's own Allow boxes. pressed: the user pressed the page's button, so the list
    opens at once. "reopen": quit and reopen Aide for Screen Recording (the helper does it only if the switch is on). Only the helper can ask: the permission belongs to
    Aide.app, not to this server."""
    if what not in ("accessibility", "screen", "microphone", "speech", "reopen"):
        raise KeyError("unknown permission")
    ap._write(ask_file(h), {"ask": what, "at": _now(), **({"open": True} if pressed else {})})


# ---------------------------------------------------------------- what the page reads and changes

def job_file(h: Path) -> Path: return ap.me_dir(h) / "first-job.json"
def act_file(h: Path) -> Path: return ap.me_dir(h) / "first-job-act.jsonl"


def job(h: Path):
    """The last step's job as Aide wrote it, or None."""
    j = _read(job_file(h), None)
    return j if isinstance(j, dict) else None


def press(h: Path, body) -> None:
    """One thing the last page pressed, for Aide (src/first-job.ts) to do: one JSON line, appended."""
    if not isinstance(body, dict) or body.get("do") not in JOB_DOS:
        raise KeyError("no such act")
    line = json.dumps({**body, "at": _now()}, ensure_ascii=False)
    if len(line) > 4000:
        raise KeyError("too long")
    f = act_file(h)
    f.parent.mkdir(parents=True, exist_ok=True)
    with f.open("a") as fh:
        fh.write(line + "\n")


def talk_file(h: Path) -> Path: return ap.me_dir(h) / "first-run-talk.json"


def page_file(h: Path) -> Path: return ap.me_dir(h) / "first-run-page.json"


def page_note(h: Path, body: dict):
    """What the page says about its own screen, for Aide (src/first-run-card.ts page()): one small file, only written here."""
    new = {}
    if "shown" in body:
        step, _, view = str(body["shown"]).partition("/")
        if step not in STEPS or (view and view not in VIEWS.get(step, ())):
            raise KeyError("no such place")
        new["shown"] = f"{step}/{view}"
    for key, names in (("asks", ("total", "text", "dropdown", "yesno", "file")), ("fill", ("n", "total"))):
        if key in body:
            try:
                new[key] = {k: max(0, min(99, int(body[key].get(k) or 0))) for k in names}
            except (AttributeError, TypeError, ValueError):
                raise KeyError(f"not a count: {key}")
    if "place" in body:  # where on the screen Aide's own browser window goes, beside Aide's card and above the guide bar
        try:
            new["place"] = {k: max(-20000, min(20000, int(body["place"][k]))) for k in ("x", "y", "w", "h")}
        except (KeyError, TypeError, ValueError):
            raise KeyError("not a place on the screen")
    if "fill" in new:
        new["fill"]["label"] = str(body["fill"].get("label") or "")[:80]
    if new:
        with locked(h):
            cur = _read(page_file(h), None)
            ap._write(page_file(h), {**(cur if isinstance(cur, dict) else {}), **new})


def _line(h: Path, s: dict) -> dict:
    """Aide's line at this place: told (it has begun), over (it has ended), line_ms (how long it lasts) and cues (when each thing
    it names is named, in ms from its start). Aide keeps them in its talk file (src/first-run-talk.ts Voice)."""
    t = _read(talk_file(h), None)
    t = t if isinstance(t, dict) else {}
    at, v = f"{s['step']}/{s.get('view') or ''}", t.get("voice")
    if isinstance(v, dict) and v.get("at") == at:
        if int(v.get("visit") or 0) == int(s.get("visit") or 0):
            return {"told": v.get("state") in ("now", "over"), "over": v.get("state") == "over", "line_ms": v.get("ms") or 0, "cues": v.get("cues") or []}
    if s.get("visit") and int((v or {}).get("visit") or 0) != int(s["visit"]):  # Aide has not said this place again yet
        return {"told": False, "over": False, "line_ms": 0, "cues": []}
    return {"told": at in (t.get("told") or []), "over": False, "line_ms": 0, "cues": []}


def _say(s: dict) -> str:
    """A line of Aide's own for this place (instead of the table's), or "" for the table's."""
    at = f"{s['step']}/{s.get('view') or ''}"
    if s.get("say_for") == at:
        return str(s.get("say") or "")
    if at == "yours/t2" and s.get("mark") == "color":
        return "The Designer colored each one, the way you chose."
    return ""


def beat(h: Path) -> dict:
    """The quick part of view(), asked for several times a second: no project list, no journal, no words."""
    s = state(h)
    return {"active": s["step"] != "done", "step": s["step"], "view": s.get("view") or "", "name": s.get("name") or "",
            "opened": bool(s.get("opened_at")), "missed": bool(s.get("missed")), "say": _say(s), "job": job(h), "mark": s.get("mark") or "",
            "listening": key_held(h), "key_at": str((_read(key_file(h), None) or {}).get("at") or ""), "perms": perms(h), **_line(h, s),
            "pick": s.get("pick"), "picked": s.get("picked") or "",
            "guide": guide(h, s)}


def meet(h: Path) -> dict:
    """After the pick: which part of the project Aide is naming now (src/first-pick.ts heard): {id, at}."""
    m = _read(ap.me_dir(h) / "first-run-meet.json", None)
    return {"id": str(m.get("id") or ""), "at": str(m.get("at") or "")} if isinstance(m, dict) else {"id": "", "at": ""}


def view(h: Path) -> dict:
    s = state(h)
    if s.get("step") != "done" and not s.get("started_at"):
        with locked(h):
            s = state(h)
            s.setdefault("started_at", _now())
            save_state(h, s)
    p = perms(h)  # no project list here: the page asks every 180 ms, and reading every Claude Code chat for it took seconds (picker() reads it, once)
    return {
        "active": s["step"] != "done", "step": s["step"], "view": s.get("view") or "", "name": s.get("name") or "", "path": s.get("path"),
        "steps": step_table(), "opened": bool(s.get("opened_at")), "back": bool(s.get("back_at")),
        "restarting": bool(s.get("restart_asked_at")) and not s.get("back_at"), 
        # Aide restarted after the page asked for Screen Recording, and macOS still says no
        "still_off": bool(s.get("screen_at") and p.get("seen") and not p.get("screen") and str(s.get("back_at") or "") > str(s["screen_at"])),
        **_line(h, s), "missed": bool(s.get("missed")),
        "say": _say(s), "job": job(h), "mark": s.get("mark") or "",
        "listening": key_held(h),
        "key_at": str((_read(key_file(h), None) or {}).get("at") or ""),
        "voice": voice(h), "perms": p,
        "journal": journal(h, s.get("started_at", "")),
        "pick": s.get("pick"), "picked": s.get("picked") or "",
        "guide": guide(h, s),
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
        return time.time() - _gone() - datetime.fromisoformat(str(k.get("at")).replace("Z", "+00:00")).timestamp() < 60
    except ValueError:
        return False


def _move(h: Path, step: str, view: str, how: str = "user"):
    with locked(h):
        _move_now(h, step, view, how)


def _move_now(h: Path, step: str, view: str, how: str = "user"):
    """Go to a place, only forwards: Aide may have moved on since the page last looked, and then this does nothing."""
    step, view = PLACES.get((step, view), (step, view))
    if step not in STEPS or (view and view not in VIEWS.get(step, ())):
        raise KeyError("no such step")
    s = state(h)
    again = s["step"] == step == "start" and view in FREE and view != (s.get("view") or "")
    if not again and _rank(step, view) <= _rank(s["step"], s.get("view") or ""):
        return
    if how == "auto" and (s.get("paused_at") or s.get("left_at")):
        return
    if step != "done" and not enter(h, s, (step, view), how):
        return
    s["step"] = step
    for k in ("view", "say", "say_for", "missed"):  # they belong to the place that is left
        s.pop(k, None)
    if view:
        s["view"] = view
    s.setdefault("started_at", _now())
    if view == "scr":
        s["screen_at"] = _now()
    if step in ("start", "done") and not s.get("path"):
        s["path"] = "continue" if any(r["on"] for r in projects(h)) else "scratch"
    if step == "done":
        s["done_at"] = _now()
    save_state(h, s)


def change(h: Path, body: dict) -> dict:
    """What the page may change: {"project": cwd, "on": bool} flips a switch; {"step": id} and {"view": id} (or both) move on,
    never back ("done" ends the welcome); {"opened": true} the black opening is over; {"asked": "screen"} the page asked macOS
    for Screen Recording again; {"restart": true} Restart Aide was pressed; {"job": {"do": ...}} the last page pressed
    something (kept for Aide, see press()); "shown", "asks" and "fill" are the page's notes about its screen (page_note());
    {"nav": "back"|"next"|"part"|"pause"|"resume"|"leave"} a press on the guide bar (nav()); "how" with a move:
    "auto" (the page's own timers) or "skip".
    The last step fixes the path: any project on = "continue" (path B), all off = "scratch" (path A)."""
    if "nav" in body:
        nav(h, str(body["nav"]), body.get("part"))
    if "job" in body:
        if isinstance(body["job"], dict) and body["job"].get("do") == "pick":
            with locked(h):  # the last pick's "it did not work" is over
                s = state(h)
                if s.pop("pick", None):
                    save_state(h, s)
        press(h, body["job"])
    page_note(h, body)
    if body.get("esc") and state(h)["step"] == "see":  # Escape typed in the page: Aide's Mac app closes its card
        ap._write(ap.me_dir(h) / "first-run-esc.json", {"at": _now()})
    if "project" in body:
        set_project(h, str(body["project"]), bool(body.get("on")))
    if body.get("opened") or body.get("restart") or body.get("asked") == "screen":
        with locked(h):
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
        _move(h, str(body["step"]), str(body.get("view") or ""), str(body.get("how") or "user"))
    elif "view" in body:  # inside the step it belongs to; a view of a step that is over does nothing
        v = str(body["view"] or "")
        here = state(h)["step"]  # "memory" is a view of two steps: the step the run is in decides
        step = here if v in VIEWS.get(here, ()) else next((k for k, vs in VIEWS.items() if v in vs), "")
        if not step:
            raise KeyError("no such view")
        if step == state(h)["step"]:
            _move(h, step, v, str(body.get("how") or "user"))
    return beat(h) if not set(body) - {"shown", "asks", "fill", "place"} else view(h)  # its notes come often: the quick answer is enough
