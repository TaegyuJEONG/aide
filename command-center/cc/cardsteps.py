"""The commit · push · running values and overlaps on the step line of a task card (mockup docs/aide-look/card-steps.html). Attaches `ship` to the task cards of one board.

Only what can be known as fact from the records is filled in; if unknown, it is None. There is no merge queue, automated test or automated review yet, so none are made here.
  edited files  AIDE_HOME/work/board/scan.json (Edit/Write times from the role conversations, the cache of workboard.mjs) + uncommitted files on the board
  merged        there are no uncommitted lines, and every edited file has a commit made after the edit
  pushed        that commit is at the push destination (upstream)
  on            for files that require a restart, it was restarted after the edit (Aide: running.json; command center: the time this server started)
  overlap       another task also holds a file that has uncommitted lines
  waiting       tasks that are finished and merged but not yet running
  tests         the last result of the pre-push copy check run with that commit included (AIDE_HOME/work/board/checks.jsonl, aide src/cc/autopush.mjs).
                {status: ok|fail|running|skip, ran, line, sec}. None if it was never checked
"""
import json
import os
import subprocess
import time
from datetime import datetime
from pathlib import Path

from cc import aide

CC_REPO = Path(__file__).resolve().parent.parent
STARTED = time.time()  # When the command center server started (workboard reads it together with the server)


def _git(repo, *args):
    """stdout on success, otherwise None."""
    try:
        r = subprocess.run(["git", "-C", str(repo), "-c", "core.quotepath=false", *args], capture_output=True, text=True, timeout=15)
    except (subprocess.TimeoutExpired, OSError):
        return None
    return r.stdout if r.returncode == 0 else None


def _ts(iso):
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _tasks(home):
    out = {}
    try:
        for line in (home / "tasks.jsonl").read_text("utf-8").splitlines():
            try:
                t = json.loads(line)
                out.setdefault(t["id"], {}).update(t)
            except (ValueError, KeyError, TypeError):
                pass
    except OSError:
        pass
    return out


def _check_runs(home):
    """Copy check records, oldest first. A result line follows the 'running' line of the same check."""
    runs = []
    try:
        for line in (home / "work" / "board" / "checks.jsonl").read_text("utf-8").splitlines():
            try:
                r = json.loads(line)
                runs.append({**r, "repo": str(Path(r["repo"]).resolve()), "commits": set(r["commits"])})
            except (ValueError, KeyError, TypeError):
                pass
    except OSError:
        pass
    return runs


def _dead(pid):
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        return True
    except (OSError, ValueError, TypeError):
        pass
    return False


def _tests(runs, commits):
    """Gathers the last check for each of a task's commits [(repository folder, hash)] into one. Failed > running > no record > could not run > passed."""
    last = [next((r for r in reversed(runs) if r["repo"] == repo and h in r["commits"]), None) for repo, h in commits]
    seen = []
    for r in last:
        if r is None:
            seen.append((2, None))
            continue
        status = r.get("status")
        if status == "running" and _dead(r.get("pid")):
            status = "skip"  # The process doing the check ended without leaving a result
        rank = {"fail": 0, "running": 1, "skip": 3, "ok": 4}.get(status, 3)
        seen.append((rank, {"status": status, "ran": r.get("ran") or [], "line": r.get("line") or "", "sec": round((r.get("ms") or 0) / 1000)}))
    return min(seen, key=lambda x: x[0])[1] if seen else None


def _needs_restart(name, rel):
    """Files that only take effect after a restart (screen files are read on every request)."""
    if name == "cc":
        return rel.startswith("cc/") and rel.endswith(".py") and not Path(rel).name.startswith("test_")
    return rel.startswith(("src/", "helper/Sources/")) and not rel.startswith("src/tour/")


def _aide_started(home):
    """The time the currently running Aide was started. None if there is no record or it is off."""
    try:
        e = json.loads(Path(os.environ.get("AIDE_RUNNING_FILE") or home / "work" / "running.json").read_text())["aide"]
        try:
            os.kill(int(e["pid"]), 0)
        except PermissionError:
            pass
        return float(e["at"])
    except (OSError, ValueError, KeyError, TypeError):
        return None


class _Repo:
    def __init__(self, path, since):
        self.tracked = set((_git(path, "ls-files") or "").splitlines())
        self.commits = {}  # rel → [(time, hash)] newest first
        log = _git(path, "log", f"--since=@{int(since)}", "--format=%x01%H %ct", "--name-only") or ""
        for block in log.split("\x01")[1:]:
            head, *files = block.split("\n")
            h, ct = head.split()
            for f in files:
                if f:
                    self.commits.setdefault(f, []).append((int(ct), h))
        ahead = _git(path, "rev-list", "@{u}..HEAD")
        self.unpushed = None if ahead is None else set(ahead.split())


def _plain(summary):
    """The spoken part of the finish report (it is meant to be written in plain words)."""
    head = str(summary or "").split("§")[0]
    lines = [l.strip().lstrip("-").strip().replace("**", "").replace("`", "") for l in head.splitlines()]
    text = " ".join(l for l in lines if l and not l.startswith("걸린 시간"))
    return text if len(text) <= 220 else text[:219].rstrip() + "…"


def annotate(board, home=None, aide_dir=None, cc_dir=None, cc_started=None):
    home = Path(home or aide.aide_home()[0])
    aide_dir, cc_dir = Path(aide_dir or aide.AIDE_DIR).resolve(), Path(cc_dir or CC_REPO).resolve()
    cc_started = STARTED if cc_started is None else cc_started
    cards = [c for c in board.get("cards", []) if c.get("kind") == "task"]
    roots = {r["repo"]: Path(r["repo"]).resolve() for r in board.get("repos", [])}
    if not cards or not roots:
        return board
    tasks = _tasks(home)
    try:
        scan = json.loads((home / "work" / "board" / "scan.json").read_text("utf-8"))
    except (OSError, ValueError):
        scan = {}

    edits, dirty = {}, {}  # card → {(repo, rel): time edited}, card → {(repo, rel)}
    for c in cards:
        session = tasks.get(c["id"], {}).get("session_file") or ""
        found = {}
        for path, at in ((scan.get(session) or {}).get("acc", {}).get("edits") or {}).items():
            p = Path(os.path.expanduser(path)).resolve()
            for repo, root in roots.items():
                if p.is_relative_to(root):
                    found[(repo, str(p.relative_to(root)))] = _ts(at)
        edits[c["id"]] = found
        dirty[c["id"]] = {(f["repo"], f["rel"]) for f in c.get("files", []) if f.get("dirty")}

    since = min((at for e in edits.values() for at in e.values() if at), default=time.time()) - 60
    repos = {r: _Repo(r, since) for r in {repo for e in edits.values() for repo, _ in e}}
    aide_at = _aide_started(home)
    runs = _check_runs(home)

    for c in cards:
        cid = c["id"]
        mine = {k: at for k, at in edits[cid].items() if k in dirty[cid] or k[1] in repos[k[0]].tracked}
        if not mine and not dirty[cid]:
            continue
        overlap = None
        if dirty[cid]:
            overlap = any(dirty[cid] & other for oid, other in dirty.items() if oid != cid)
        merged, found = None, []
        if dirty[cid]:
            merged = False
        else:
            for (repo, rel), at in mine.items():
                after = [h for ct, h in repos[repo].commits.get(rel, []) if ct >= int(at)]
                found.append((repo, after[-1] if after else None))  # First commit after the edit
            if found and all(h for _, h in found):
                merged = True
        pushed = on = False
        wait = set()
        if merged is None:
            pushed = on = None
        elif merged:
            pushed = None if any(repos[r].unpushed is None for r, _ in found) else not any(h in repos[r].unpushed for r, h in found)
            ours, unknown = False, False
            for (repo, rel), at in mine.items():
                name = "aide" if roots[repo] == aide_dir else "cc" if roots[repo] == cc_dir else None
                if not name:
                    continue
                ours = True
                if not _needs_restart(name, rel):
                    continue
                started = aide_at if name == "aide" else cc_started
                if started is None:
                    unknown = True
                elif started < at:
                    wait.add(name)
            # "na" = a repository with nothing to restart (services etc.)
            on = "na" if not ours else False if wait else None if unknown else True
        c["ship"] = {"merged": merged, "pushed": pushed, "on": on, "wait": sorted(wait), "overlap": overlap,
                     "summary": _plain(tasks.get(cid, {}).get("summary") or c.get("summary")),
                     "tests": _tests(runs, [(str(roots[r]), h) for r, h in found]) if merged else None,
                     "waiting": bool(merged and on is False and c.get("status") == "done" and c.get("why") != "stopped")}
    return board
