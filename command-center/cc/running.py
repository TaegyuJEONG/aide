"""켜진 것이 만든 것보다 옛것인지 (aide docs/plans/drift-check.md 1판). 모델 없이 git과 파일 시각만 본다.

에이드(aide src/running.ts)와 커맨드 센터가 켤 때 ~/.aide/work/running.json에 {커밋, 켠 시각, pid}를 적는다.
"옛것"은 그때 커밋과 지금 HEAD 사이에 다시 켜야 반영되는 코드가 바뀌었고, 그 파일이 켠 뒤에 고쳐진 때다
(고친 채로 다시 켠 뒤 커밋한 것은 이미 반영돼 있다). 트리를 견주므로 기록을 다시 쓴 저장소에서도 같다.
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


# 다시 켜야 반영되는 파일. 화면 파일(html, js, css)은 요청마다 읽으니 빠진다.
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
        pass  # 적지 못하면 띠가 안 뜰 뿐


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
            return True  # 지워진 파일
    return False


def _plain(subject):
    """커밋 제목에서 읽는 사람에게 필요 없는 것(갈래 머리말, 파일 경로, 해시, 결정 번호)을 뺀 한 줄."""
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
    """켠 뒤의 커밋 가운데 다시 켜야 반영되는 것의 쉬운 한 줄, 새것이 앞."""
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
    """{이름: [한 줄, …]}. 읽지 못한 것은 빈 목록."""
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
    """옛 버전으로 켜진 것의 이름 목록: "aide", "cc"."""
    data = _read()
    out = []
    for name, repo in (repos or {"aide": aide.AIDE_DIR, "cc": CC_REPO}).items():
        try:
            if name in data and _is_stale(name, repo, data[name]):
                out.append(name)
        except (OSError, KeyError, TypeError, subprocess.SubprocessError):
            pass
    return out
