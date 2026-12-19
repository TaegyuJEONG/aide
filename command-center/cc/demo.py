"""The first-run example (onboarding steps 6-12): a scripted run, clearly labelled "Example".

Two things live here, both only for the example:

  page(name)        the demo application form, static files under cc/demo/ (GET /demo/apply?step=apply|fill|coach|dash|tour)
  board(home, body) POST /api/demo/board {"phase": "run" | "review" | "clear"}: two example cards on the REAL work board.

The board is made by the aide repo's src/cc/workboard.mjs from files in the Aide home (tasks.jsonl, a role's conversation
file, the project's git repository). This module writes exactly those files, so the board, its columns and its card
code are the real ones and nothing in app.html is special-cased:

  run     a project "Command Center (example)" with a small git repo, and two running tasks (Coder "Find the AI signals",
          Designer "Design how they are marked") -> both cards are in "In progress".
  review  both tasks finish and each has changed a file of that repo that is not saved yet -> both cards are in
          "Needs review" (that is the board's own rule: finished, with unsaved lines left).
  clear   everything above is removed again (the two task lines, the project, the repo).

Nothing here starts a model or a role. Standard library only.
"""
import json
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

DEMO_DIR = Path(__file__).resolve().parent / "demo"
PAGES = {"apply": ("apply.html", "text/html"), "signals.js": ("signals.js", "text/javascript")}
PROJECT_ID = "demo-command-center"
# role, task id, the card's words, the file that role changes, what the finished card says
TASKS = [
    {"id": "demo-coder", "role": "Coder", "goal": "Find the AI signals (example)", "file": "signals-demo.txt",
     "summary": "Found long dashes, filler words and endings that repeat. Example run.",
     "steps": [("Read", "Reading the answers"), ("Grep", ""), ("Bash", "Looking for long dashes and filler words")]},
    {"id": "demo-designer", "role": "Designer", "goal": "Design how they are marked (example)", "file": "marks-demo.css",
     "summary": "A yellow underline, a count and a Fix all button. Example run.",
     "steps": [("Read", "Reading the form"), ("Grep", ""), ("Bash", "Sketching the underline and the count")]},
]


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
        import os
        env = {**os.environ, "GIT_AUTHOR_DATE": f"{when} +0000", "GIT_COMMITTER_DATE": f"{when} +0000"}
    return subprocess.run(["git", "-C", str(repo), "-c", "user.name=Example", "-c", "user.email=example@example.invalid",
                           "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args],
                          capture_output=True, text=True, timeout=20, env=env)


def _line(o):
    """One line of a role's conversation file, compact: the board finds its lines by the text \"type\":\"user\" (no spaces)."""
    return json.dumps(o, separators=(",", ":"))


def _tool_line(name, inp, at):
    return _line({"type": "assistant", "timestamp": at, "message": {"content": [{"type": "tool_use", "name": name, "input": inp}]}})


def _append_tasks(home, rows):
    f = Path(home) / "tasks.jsonl"
    f.parent.mkdir(parents=True, exist_ok=True)
    with f.open("a") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")


def _drop_tasks(home):
    f = Path(home) / "tasks.jsonl"
    if not f.is_file():
        return
    ids = {t["id"] for t in TASKS}
    keep = []
    for line in f.read_text().splitlines():
        try:
            if json.loads(line).get("id") in ids:
                continue
        except ValueError:
            pass
        keep.append(line)
    f.write_text("".join(l + "\n" for l in keep))


def _refresh():
    try:
        from cc import workboard
        workboard._cache.update(at=0.0)  # the board is cached for 2 s: show the change at once
    except Exception:  # noqa: BLE001
        pass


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


def clear(home):
    import shutil
    work, _, proj = _paths(home)
    _drop_tasks(home)
    _drop_scan(home, work)
    shutil.rmtree(work, ignore_errors=True)
    shutil.rmtree(proj, ignore_errors=True)
    _refresh()
    return {"ok": True, "phase": "clear"}


def run(home):
    clear(home)
    work, repo, proj = _paths(home)
    repo.mkdir(parents=True, exist_ok=True)
    _git(repo, "init", "-q")
    for t in TASKS:
        (repo / t["file"]).write_text(f"{t['role']} example file\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "Example start", when=int(time.time()) - 600)  # an old save, so the later edits are newer
    proj.mkdir(parents=True, exist_ok=True)
    (proj / "project.json").write_text(json.dumps({
        "name": "Command Center", "name_en": "Command Center", "roles": ["Coder", "Designer"], "repos": [str(repo)],
        "summary": "Example run: Coder and Designer on a made-up job.", "example": True}, indent=2))
    rows = []
    for k, t in enumerate(TASKS):
        sf = work / f"{t['id']}.jsonl"
        lines = [_line({"type": "user", "timestamp": _now(-30), "message": {"content": f"{t['goal']}. Example run, nothing is real."}})]
        for n, (tool, desc) in enumerate(t["steps"]):
            inp = {"file_path": str(repo / t["file"])} if tool == "Read" else {"pattern": "signals"} if tool == "Grep" else {"command": "echo example", "description": desc}
            lines.append(_tool_line(tool, inp, _now(-20 + n)))
        sf.write_text("\n".join(lines) + "\n")
        rows.append({"id": t["id"], "session": "demo-session", "at": _now(-40 + k), "status": "running", "pack": PROJECT_ID,
                     "role": t["role"], "model": "example", "goal": t["goal"], "cwd": str(repo), "session_file": str(sf)})
    _append_tasks(home, rows)
    _refresh()
    return {"ok": True, "phase": "run", "tab": PROJECT_ID, "cards": [t["id"] for t in TASKS]}


def review(home):
    work, repo, _ = _paths(home)
    if not (repo / ".git").exists():
        run(home)
    rows = []
    for t in TASKS:
        path = repo / t["file"]
        path.write_text(path.read_text() + "".join(f"{t['role']} example line {i}\n" for i in range(1, 7)))
        with (work / f"{t['id']}.jsonl").open("a") as fh:
            fh.write(_tool_line("Edit", {"file_path": str(path)}, _now()) + "\n")
        rows.append({"id": t["id"], "status": "done", "summary": t["summary"], "ms": 20000})
    _append_tasks(home, rows)
    _refresh()
    return {"ok": True, "phase": "review", "tab": PROJECT_ID, "cards": [t["id"] for t in TASKS]}


def board(home, body):
    phase = str((body or {}).get("phase") or "")
    if phase == "run":
        return run(home)
    if phase == "review":
        return review(home)
    if phase == "clear":
        return clear(home)
    raise ValueError("phase must be run, review or clear")
