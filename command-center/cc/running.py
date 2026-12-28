"""Whether what is running is older than what has been built (aide docs/plans/drift-check.md, version 1). Looks only at git and file times, without a model.

Aide (aide src/running.ts) and the command center write {commit, start time, pid} to ~/.aide/work/running.json when they start.
"Old" means that code which needs a restart to take effect changed between that commit and the current HEAD, and that the file was modified after the start
(anything committed after restarting with the edits already in place is already applied). It compares trees, so it works the same in a repository whose history was rewritten.
"""
import json
import os
import re
import subprocess
import time
from pathlib import Path

from cc import aide

CC_REPO = Path(__file__).resolve().parent.parent


def path():
    return Path(os.environ.get("AIDE_RUNNING_FILE") or aide.aide_home()[0] / "work" / "running.json")


# Files that take effect only after a restart. Screen files (html, js, css) are read on every request, so they are left out.
def _needs_restart(name, file):
    if name == "cc":
        return file.startswith("cc/") and file.endswith(".py") and not Path(file).name.startswith("test_")
    return file.startswith(("src/", "helper/Sources/")) and not file.startswith("src/tour/")


def _git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=5, check=True).stdout


def _read():
    try:
        data = json.loads(path().read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def record(name="cc", repo=CC_REPO):
    try:
        data = _read()
        data[name] = {"commit": _git(repo, "rev-parse", "HEAD").strip(), "at": time.time(), "pid": os.getpid()}
        file = path()
        file.parent.mkdir(parents=True, exist_ok=True)
        tmp = file.with_name(f"{file.name}.{os.getpid()}")
        tmp.write_text(json.dumps(data, indent=2))
        tmp.replace(file)
    except (OSError, subprocess.SubprocessError):
        pass  # If it can't be written, the only effect is that the banner doesn't show


def _alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except PermissionError:
        return True
    except (OSError, ValueError, TypeError):
        return False


def _is_stale(name, repo, entry):
    if not _alive(entry.get("pid")):
        return False
    changed = _git(repo, "diff", "--name-only", "--no-renames", entry["commit"], "HEAD", "--").splitlines()
    for file in changed:
        if not _needs_restart(name, file):
            continue
        try:
            if (Path(repo) / file).stat().st_mtime > entry["at"]:
                return True
        except OSError:
            return True  # a deleted file
    return False


def _plain(subject):
    """One line from a commit subject with what the reader does not need removed (branch prefix, file paths, hashes, decision numbers)."""
    s = re.sub(r"^[a-z]+(\([^)]*\))?!?:\s*", "", subject)
    s = re.sub(r"\s*\((?:[^()]*\b)?D\d+\)", "", s)
    s = re.sub(r"\s*\([^()]*(?:[A-Za-z0-9_-]/|\.(?:tsx?|mjs|mts|py|js|html|swift|md|json)\b)[^()]*\)", "", s)
    s = re.sub(r"(?:[\w.-]+/)+[\w.-]+\.\w+|\b[\w-]+\.(?:tsx?|mjs|mts|py|js|html|swift|md|json)\b", "", s)
    s = re.sub(r"\b(?=[a-f]*\d)[0-9a-f]{7,40}\b", "", s)
    s = " ".join(s.split())
    if len(s) > 80:
        s = s[:80].rsplit(" ", 1)[0].rstrip(",:") + "…"
    return s


def _changes(name, repo, entry):
    """Plain one-line descriptions of the commits since the start that need a restart to take effect, newest first."""
    log = _git(repo, "log", "--no-merges", "--no-renames", "--name-only", "--format=%x01%s", f"{entry['commit']}..HEAD", "--")
    out = []
    for block in log.split("\x01")[1:]:
        subject, *files = block.split("\n")
        for file in files:
            if not file or not _needs_restart(name, file):
                continue
            try:
                new = (Path(repo) / file).stat().st_mtime > entry["at"]
            except OSError:
                new = True
            if new:
                line = _plain(subject)
                if line and line not in out:
                    out.append(line)
                break
    return out


def changes(names, repos=None):
    """{name: [one line, …]}. Whatever could not be read is an empty list."""
    data = _read()
    repos = repos or {"aide": aide.AIDE_DIR, "cc": CC_REPO}
    out = {}
    for name in names:
        try:
            out[name] = _changes(name, repos[name], data[name])
        except (OSError, KeyError, TypeError, subprocess.SubprocessError):
            out[name] = []
    return out


def stale(repos=None):
    """List of the names of what is running an old version: "aide", "cc"."""
    data = _read()
    out = []
    for name, repo in (repos or {"aide": aide.AIDE_DIR, "cc": CC_REPO}).items():
        try:
            if name in data and _is_stale(name, repo, data[name]):
                out.append(name)
        except (OSError, KeyError, TypeError, subprocess.SubprocessError):
            pass
    return out
