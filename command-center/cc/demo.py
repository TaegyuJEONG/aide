"""The first-run example (steps apply to yours): a scripted run, clearly labelled "Example".

Two things live here, both only for the example:

  page(name)        the example application form, static files under cc/demo/ (GET /demo/apply?step=apply|fill|dash|tour)
  board(home, body) POST /api/demo/board {"phase": one of PHASES}: two example cards on the REAL work board.

The board is made by the aide repo's src/cc/workboard.mjs from files in the Aide home (tasks.jsonl, a role's conversation
file, the project's git repository). This module writes exactly those files, so the board, its columns and its card
code are the real ones. A project "Command Center" with a small git repo holds two tasks, Coder "Find the AI signals" and
Designer "Design how they are marked":

  run     both are building ("In progress")
  ask     the Designer waits with its question ("Needs review", with Answer); the Coder goes on
  mark    the answer came: both are building again
  half    the Coder is done and waits for a look; the Designer is still building
  review  both are done: finished, with unsaved lines left, which is the board's own rule for "Needs review"
  clear   everything above is removed again (the tasks, the project, the repo, and what was pressed on the cards)

Any phase works from any other one: each is made from the start. The answer comes back when the new board is ready, and
open pages are told at once (/api/live "board"). Nothing here starts a model or a role. Standard library only.
"""
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

DEMO_DIR = Path(__file__).resolve().parent / "demo"
PAGES = {"apply": ("apply.html", "text/html"), "signals.js": ("signals.js", "text/javascript")}
PROJECT_ID = "demo-command-center"
CODER, DESIGNER = "demo-coder", "demo-designer"
WORDS = "Add a feature to remove the AI signals."  # what the user said in the step before
# role, the card's words, the file that role changes, what the finished card says
TASKS = {
    CODER: {"role": "Coder", "goal": "Find the AI signals", "file": "signals-demo.txt",
            "summary": "Found long dashes, filler words and endings that repeat."},
    DESIGNER: {"role": "Designer", "goal": "Design how they are marked", "file": "marks-demo.css",
               "summary": "A yellow underline, a count and a Fix all button."},
}
# the last line is the marker the board reads the question's context from (src/cc/workboard.mjs askOf); no page shows it
QUESTION = ("How should I mark an AI signal in your answer?\n"
            "\u00a7\ub9e5\ub77d I can color the words, or put a line under them.")
# what each one is doing in a phase: a line of work, "ask" or "done"
PHASES = {
    "run": {CODER: "Looking for long dashes and filler words", DESIGNER: "Drawing two ways to mark a signal"},
    "ask": {CODER: "Looking for long dashes and filler words", DESIGNER: "ask"},
    "mark": {CODER: "Testing Fix all", DESIGNER: "Underlining each signal"},
    "half": {CODER: "done", DESIGNER: "Underlining each signal"},
    "review": {CODER: "done", DESIGNER: "done"},
}
_lock = threading.Lock()


def page(name):
    """(bytes, content type) of one demo file, or None. Only the names in PAGES: nothing else is served from here."""
    hit = PAGES.get(name)
    if not hit:
        return None
    return (DEMO_DIR / hit[0]).read_bytes(), hit[1]


def _now(delta=0.0):
    return datetime.fromtimestamp(time.time() + delta, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _paths(home):
    work = Path(home) / "work" / "demo-board"
    return work, work / "repo", Path(home) / "projects" / PROJECT_ID


def _git(repo, *args, when=None):
    env = None
    if when:
        env = {**os.environ, "GIT_AUTHOR_DATE": f"{when} +0000", "GIT_COMMITTER_DATE": f"{when} +0000"}
    return subprocess.run(["git", "-C", str(repo), "-c", "user.name=Example", "-c", "user.email=example@example.invalid",
                           "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args],
                          capture_output=True, text=True, timeout=20, env=env)


def _line(o):
    """One line of a role's conversation file, compact: the board finds its lines by the text \"type\":\"user\" (no spaces)."""
    return json.dumps(o, separators=(",", ":"))


def _tool_line(name, inp, at):
    return _line({"type": "assistant", "timestamp": at, "message": {"content": [{"type": "tool_use", "name": name, "input": inp}]}})


def _add_tasks(home, rows):
    f = Path(home) / "tasks.jsonl"
    f.parent.mkdir(parents=True, exist_ok=True)
    with f.open("a") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")


def _drop_lines(path, key):
    """Take the example's own lines out of a JSON-lines file; every other line stays as it is, also one added meanwhile."""
    try:
        data = path.read_bytes()
    except OSError:
        return

    def ours(line):
        try:
            return json.loads(line).get(key) in TASKS
        except (ValueError, AttributeError, TypeError):
            return False

    lines = data.split(b"\n")
    keep = [l for l in lines if not ours(l)]
    if len(keep) == len(lines):
        return
    tmp = path.with_suffix(".demo-tmp")
    tmp.write_bytes(b"\n".join(keep) + path.read_bytes()[len(data):])
    tmp.replace(path)


def _drop_scan(home, work):
    """The board remembers how far it read each conversation file: forget ours, so a second run is read from the start."""
    f = Path(home) / "work" / "board" / "scan.json"
    try:
        cache = json.loads(f.read_text())
        for k in [k for k in cache if str(k).startswith(str(work))]:
            del cache[k]
        f.write_text(json.dumps(cache))
    except (OSError, ValueError):
        pass


def _drop_moved(folder):
    """Later and Backlog on an example card make a real item: it leaves with the example."""
    from cc.backlog import BacklogStore
    from cc.later import LaterStore
    later, backlog = LaterStore(folder / "later.json"), BacklogStore(folder / "backlog.json")
    ids = [i["id"] for i in later.list() if i.get("source") in TASKS]
    if ids:
        later.remove(ids)
    for i in backlog.list():
        if i.get("source") in TASKS:
            backlog.remove(i["id"])


def _show():
    """Make the new board now (never one that was being read while the files changed) and tell the open pages."""
    from cc import workboard
    workboard.board(max_age=-1)
    server = next((m for m in map(sys.modules.get, ("__main__", "cc.server")) if hasattr(m, "_live_cond")), None)
    if server:
        with server._live_cond:
            server._live["version"] += 1
            server._live["changed"]["board"] = server._live["version"]
            server._live_cond.notify_all()


def _data_dir():
    """Where the server keeps later.json and backlog.json (cc/server.py DATA)."""
    return Path(os.environ["CC_DATA"]).expanduser() if os.environ.get("CC_DATA") else DEMO_DIR.parent.parent / "data"


def _wipe(home):
    """The example's own folders, and what was pressed on its cards."""
    work, _, proj = _paths(home)
    _drop_lines(Path(home) / "work" / "board" / "notes.jsonl", "task")
    _drop_moved(_data_dir())
    _drop_scan(home, work)
    shutil.rmtree(work, ignore_errors=True)
    shutil.rmtree(proj, ignore_errors=True)


def clear(home):
    _drop_lines(Path(home) / "tasks.jsonl", "id")
    _wipe(home)


def _make(home, phase):
    """The example from the start, as it stands in one phase. Its task lines are only added (the last one counts), like Aide's
    own: tasks.jsonl is written anew only by clear."""
    _wipe(home)
    work, repo, proj = _paths(home)
    repo.mkdir(parents=True, exist_ok=True)
    _git(repo, "init", "-q")
    for t in TASKS.values():
        (repo / t["file"]).write_text(f"{t['role']} example file\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "Example start", when=int(time.time()) - 600)  # an old save, so the edits are newer
    proj.mkdir(parents=True, exist_ok=True)
    (proj / "project.json").write_text(json.dumps({
        "name": "Command Center", "name_en": "Command Center", "roles": ["Coder", "Designer"], "repos": [str(repo)],
        "summary": "Example run: Coder and Designer on a made-up job.", "example": True}, indent=2))
    rows = []
    for k, (tid, t) in enumerate(TASKS.items()):
        doing, path, log = PHASES[phase][tid], repo / t["file"], work / f"{tid}.jsonl"
        tools = [("Read", {"file_path": str(path)}), ("Grep", {"pattern": "signals"}), ("Read", {"file_path": str(path)})]
        if doing != "ask":  # it asks before it changes anything
            path.write_text(path.read_text() + "".join(f"{t['role']} example line {i}\n" for i in range(1, 7)))
            tools.append(("Edit", {"file_path": str(path)}))
        if doing not in ("ask", "done"):
            tools.append(("Bash", {"command": "echo example", "description": doing}))
        first = {"type": "user", "timestamp": _now(-9), "message": {"content": f"{t['goal']}. Example run, nothing is real."}}
        log.write_text("\n".join([_line(first)] + [_tool_line(name, inp, _now(n - 8)) for n, (name, inp) in enumerate(tools)]) + "\n")
        os.utime(log, (time.time() + 86400,) * 2)  # a user who takes a long break must not find the card "Quiet for 12 min"
        row = {"id": tid, "at": _now(-k), "status": "running", "summary": "", "pack": PROJECT_ID, "role": t["role"],
               "model": "Opus", "goal": t["goal"], "words": WORDS, "cwd": str(repo), "session_file": str(log)}
        if doing in ("ask", "done"):
            row.update(status="done", ms=0, summary=QUESTION if doing == "ask" else t["summary"])
        rows.append(row)
    _add_tasks(home, rows)


def board(home, body):
    phase = str((body or {}).get("phase") or "")
    if phase != "clear" and phase not in PHASES:
        raise ValueError(f"phase must be one of: {', '.join(PHASES)}, clear")
    with _lock:
        if phase == "clear":
            clear(home)
        else:
            _make(home, phase)
        _show()
    return {"ok": True, "phase": phase, **({} if phase == "clear" else {"tab": PROJECT_ID, "cards": list(TASKS)})}
