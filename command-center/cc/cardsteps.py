"""일 카드 단계 줄의 commit · push · 켜짐 값과 겹침 (시안 docs/aide-look/card-steps.html). 보드 한 장의 일 카드에 `ship`을 붙인다.

기록에서 사실로 알 수 있는 것만 채우고, 모르면 None이다. 합치기 대기줄·자동 시험·자동 리뷰는 아직 없어 여기서 만들지 않는다.
  고친 파일  AIDE_HOME/work/board/scan.json (역할 대화의 Edit/Write 시각, workboard.mjs의 캐시) + 보드의 안 담긴 파일
  merged    안 담긴 줄이 없고, 고친 파일마다 고친 뒤의 커밋이 있다
  pushed    그 커밋이 올리는 곳(upstream)에 있다
  on        다시 켜야 하는 파일이면, 고친 뒤에 다시 켰다 (에이드는 running.json, 커맨드 센터는 이 서버가 뜬 시각)
  overlap   안 담긴 줄이 있는 파일을 다른 일도 갖고 있다
  waiting   끝났고 합쳐졌는데 아직 안 켠 일
  tests     그 commit을 담아 돈 올리기 전 사본 검사의 마지막 결과 (AIDE_HOME/work/board/checks.jsonl, aide src/cc/autopush.mjs).
            {status: ok|fail|running|skip, ran, line, sec}. 검사한 적이 없으면 None
"""
import json
import os
import subprocess
import time
from datetime import datetime
from pathlib import Path

from cc import aide

CC_REPO = Path(__file__).resolve().parent.parent
STARTED = time.time()  # 커맨드 센터 서버가 뜬 때 (workboard가 서버와 함께 읽는다)


def _git(repo, *args):
    """성공하면 stdout, 아니면 None."""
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
    """사본 검사 기록, 오래된 것부터. 같은 검사의 '도는 중' 줄 뒤에 결과 줄이 온다."""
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
    """일의 commit [(저장소 폴더, 해시)]마다 마지막 검사를 모아 하나로. 실패 > 도는 중 > 기록 없음 > 못 돌림 > 통과."""
    last = [next((r for r in reversed(runs) if r["repo"] == repo and h in r["commits"]), None) for repo, h in commits]
    seen = []
    for r in last:
        if r is None:
            seen.append((2, None))
            continue
        status = r.get("status")
        if status == "running" and _dead(r.get("pid")):
            status = "skip"  # 검사하던 프로세스가 결과를 못 남기고 끝남
        rank = {"fail": 0, "running": 1, "skip": 3, "ok": 4}.get(status, 3)
        seen.append((rank, {"status": status, "ran": r.get("ran") or [], "line": r.get("line") or "", "sec": round((r.get("ms") or 0) / 1000)}))
    return min(seen, key=lambda x: x[0])[1] if seen else None


def _needs_restart(name, rel):
    """다시 켜야 반영되는 파일 (화면 파일은 요청마다 읽는다)."""
    if name == "cc":
        return rel.startswith("cc/") and rel.endswith(".py") and not Path(rel).name.startswith("test_")
    return rel.startswith(("src/", "helper/Sources/")) and not rel.startswith("src/tour/")


def _aide_started(home):
    """에이드가 지금 켜진 시각. 기록이 없거나 꺼져 있으면 None."""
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
        self.commits = {}  # rel → [(시각, 해시)] 최신순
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
    """끝 보고의 소리 부분 (쉬운 말로 쓰게 되어 있다)."""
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

    edits, dirty = {}, {}  # 카드 → {(repo, rel): 고친 시각}, 카드 → {(repo, rel)}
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
                found.append((repo, after[-1] if after else None))  # 고친 뒤 첫 커밋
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
            # "na" = 다시 켤 것이 없는 저장소 (서비스 등)
            on = "na" if not ours else False if wait else None if unknown else True
        c["ship"] = {"merged": merged, "pushed": pushed, "on": on, "wait": sorted(wait), "overlap": overlap,
                     "summary": _plain(tasks.get(cid, {}).get("summary") or c.get("summary")),
                     "tests": _tests(runs, [(str(roots[r]), h) for r, h in found]) if merged else None,
                     "waiting": bool(merged and on is False and c.get("status") == "done" and c.get("why") != "stopped")}
    return board
