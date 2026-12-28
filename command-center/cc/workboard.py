"""작업 보드 (2026-12-08, aide D56): 커맨드 센터 첫 화면의 데이터.

보드는 에이드 저장소의 src/cc/workboard.mjs 하나가 만든다 (맡긴 일 기록, 역할의 대화, 저장소의 git 상태). 같은 코드를
에이드의 훅도 쓰니, 여기서 따로 셈하지 않고 그 스크립트를 불러 JSON을 받는다. 읽기만 한다: 스크립트가 쓰는 것은
AIDE_HOME/work/board/의 캐시뿐이다.
"""
import json
import os
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

from cc import aide, cardsteps
from cc.lang import L

# the real path: through a macOS link (/var is /private/var) the script once took itself for imported and printed nothing
SCRIPT = (aide.AIDE_DIR / "src" / "cc" / "workboard.mjs").resolve()
_cache = {"at": 0.0, "data": None}
_lock = threading.Lock()


def _node():
    for p in (os.environ.get("CC_NODE"), shutil.which("node"), "/opt/homebrew/bin/node", "/usr/local/bin/node"):
        if p and Path(p).exists():
            return p
    return None


def _error(ko, en):
    """A board that could not be made, in Aide's language setting (and both, for the page's own language switch)."""
    try:
        english = str(json.loads((aide.AIDE_DIR / "config" / "settings.json").read_text()).get("locale") or "").startswith("en")
    except (OSError, ValueError):
        english = False
    return {"error": en if english else ko, "error_ko": ko, "error_en": en, "cards": [], "edges": [], "projects": [], "unknown": []}


def board(max_age=2.0):
    """보드 한 장. 2초 안에 다시 물으면 같은 것 (화면이 3초마다 묻는다). 실패하면 이유를 담아 돌려준다."""
    with _lock:
        if _cache["data"] is not None and time.time() - _cache["at"] < max_age:
            return _cache["data"]
        node = _node()
        if not node or not SCRIPT.exists():
            return _error("작업 보드 스크립트나 node를 찾지 못했어요.", "Couldn't find the work board script or Node.")
        home, _ = aide.aide_home()
        try:
            out = subprocess.run([node, str(SCRIPT), "json"], capture_output=True, text=True, timeout=20,
                                 env={**os.environ, "AIDE_HOME": str(home)})
            data = json.loads(out.stdout)
            try:
                cardsteps.annotate(data, home=home)  # 일 카드의 고침·합침·올림·켜짐 (못 하면 카드에 단계가 안 붙을 뿐)
            except Exception as e:  # noqa: BLE001
                print(f"cardsteps: {type(e).__name__}: {e}", flush=True)
        except (subprocess.TimeoutExpired, ValueError, OSError) as e:
            data = _error(f"보드를 만들지 못했어요: {type(e).__name__}", f"Couldn't make the board: {type(e).__name__}")
        _cache.update(at=time.time(), data=data)
        return data


def _run(*args, timeout=20):
    node = _node()
    if not node or not SCRIPT.exists():
        return None
    home, _ = aide.aide_home()
    try:
        return subprocess.run([node, str(SCRIPT), *args], capture_output=True, text=True, timeout=timeout,
                              env={**os.environ, "AIDE_HOME": str(home)})
    except (subprocess.TimeoutExpired, OSError):
        return None


def turn():
    """확인 필요 수와 목록 (에이드 상자의 '확인 필요 N', aide 10.51). 보드 한 장에서 센다 (2초 캐시 공유)."""
    b = board()
    items = [c for c in b.get("cards", []) if c.get("lane") == "mine"]
    items.sort(key=lambda c: c.get("at", ""))
    return {"n": len(items), "stuck": sum(1 for c in b.get("cards", []) if c.get("lane") == "stuck"),
            "items": [{"id": c["id"], "role": c.get("role", ""), "need": c.get("need", ""),
                       "question": (c.get("ask") or {}).get("question", "")} for c in items]}


ACTS = ("yes", "no", "resume", "drop", "seen")


def act(body, send=None):
    """작업 보드의 버튼 (aide 10.43, 10.47). {task, what: yes|no|resume|drop|seen}.
    seen(넘기기·확인했어요)은 보드 기록에만 적는다. 나머지는 켜져 있는 에이드에게 상자의 버튼과 같은 길로 보낸다
    (/api/role/open?task=board:<what>:<id> → aide src/cc/main.ts boardPress). 답·그만두기도 보드에서는 seen으로 적어
    에이드가 기록을 적기 전에 화면이 다시 그려져도 그 카드가 남지 않게 한다."""
    task, what = str(body.get("task", "")).strip(), str(body.get("what", "")).strip()
    if not task or what not in ACTS or not all(ch.isalnum() or ch in "-_" for ch in task):
        raise ValueError(L("task와 what(yes|no|resume|drop|seen)이 필요해요", "task and what (yes|no|resume|drop|seen) are required"))
    if what != "seen":
        r = (send or aide.call)("POST", f"/api/role/open?task=board:{what}:{task}", {}, 10.0)
        if r is None:
            return {"ok": False, "error": L("에이드가 꺼져 있어요", "Aide is off. Open Aide, then press this again.")}
        if not (r[1] or {}).get("ok"):
            return {"ok": False, "error": L("에이드가 이 일을 찾지 못했어요", "Aide no longer has this job.")}
    if what in ("seen", "yes", "no", "drop"):
        out = _run("seen", "--task", task, "--how", what)
        if out is None or out.returncode != 0:
            return {"ok": False, "error": L("보드 기록에 적지 못했어요", "Couldn't save it on the board. Press this again.")}
    with _lock:
        _cache["at"] = 0.0
    return {"ok": True}


# ---------- 빠진 것 줄 (Docs · Commit · Push) ----------
# Commit·Docs는 보드의 '확인해 주세요' 카드(끝났는데 안 담긴 줄이 남은 일)에서 센다. Push는 각 저장소가 올리는 곳보다 앞선 커밋 수.
# Push는 사용자가 이 화면에서 누를 때만 한다 (push()): 에이드와 역할은 하지 않는다.
_ahead_cache = {"at": 0.0, "data": None}


def _git(repo, *args, timeout=20):
    try:
        return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=timeout)
    except (subprocess.TimeoutExpired, OSError):
        return None


def _ahead(repo):
    """올리는 곳(upstream)보다 앞선 커밋 수. 올리는 곳이 없으면 None."""
    r = _git(repo, "rev-list", "--count", "@{u}..HEAD")
    if r is None or r.returncode != 0:
        return None
    try:
        return int(r.stdout.strip())
    except ValueError:
        return None


# ---------- push 화면의 신호 (aide D62): 저장소마다 한 줄과 네 꼬리표 Public·Guard·Secret·Old ----------
OLD_DAYS = 7  # 정한 값 (잰 값 아님)
_RISK_FILE = aide.AIDE_DIR / "src" / "cc" / "riskzones.json"  # 위험 구역 목록 한 곳 (스펙 03)
_SECRET = re.compile(
    r"sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}"
    r"|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?i:(?:api[_-]?key|secret|token|password)[\w\"']{0,6}\s*[:=]\s*[\"'][A-Za-z0-9_\-/+=]{24,}[\"'])")
_sig_cache = {}   # repo -> (head, upstream, 신호)
_pub_cache = {}   # repo -> (시각, True/False/None)


def risk_patterns():
    try:
        zones = json.loads(_RISK_FILE.read_text("utf-8")).get("zones", [])
        return [re.compile(p) for z in zones for p in z.get("paths", [])]
    except (OSError, ValueError, re.error):
        return []


def is_public(repo, max_age=600.0):
    """gh로 확인한 공개 저장소인지. 알 수 없으면 None. max_age=0이면 지금 다시 확인 (올리기 직전)."""
    hit = _pub_cache.get(repo)
    if hit and max_age and time.time() - hit[0] < max_age:
        return hit[1]
    gh = shutil.which("gh") or "/opt/homebrew/bin/gh"
    val = None
    try:
        r = subprocess.run([gh, "repo", "view", "--json", "visibility", "-q", ".visibility"], cwd=str(repo), capture_output=True, text=True, timeout=15)
        if r.returncode == 0 and r.stdout.strip():
            val = r.stdout.strip().upper() == "PUBLIC"
    except (subprocess.TimeoutExpired, OSError):
        pass
    if val is None:  # gh가 답하지 못함: 올리는 곳이 GitHub가 아니면 공개 저장소가 아니다, GitHub인데 모르면 모른다(None)
        u = _git(repo, "remote", "get-url", "origin")
        if u is not None and u.returncode == 0 and "github.com" not in u.stdout:
            val = False
    _pub_cache[repo] = (time.time(), val)
    return val


def _secret_hashes(repo):
    r = _git(repo, "log", "@{u}..HEAD", "-p", "-U0", "--no-color", "--format=%x01%H", timeout=60)
    out = set()
    if r is None or r.returncode != 0:
        return out
    for block in r.stdout.split("\x01")[1:]:
        h, _, body = block.partition("\n")
        if any(l.startswith("+") and not l.startswith("+++") and _SECRET.search(l) for l in body.splitlines()):
            out.add(h.strip())
    return out


def repo_signals(repo, n=None):
    """저장소의 안 올린 커밋에서 센 것: {since, commits:[{h,d,s,tags}], guard, secret, old}. 같은 커밋 상태면 다시 안 읽는다."""
    head = _git(repo, "rev-parse", "HEAD", "@{u}")
    key = tuple(head.stdout.split()) if head is not None and head.returncode == 0 else None
    hit = _sig_cache.get(repo)
    if key and hit and hit[0] == key:
        return hit[1]
    r = _git(repo, "log", "@{u}..HEAD", "--format=%x01%h\t%at\t%s", "--name-only", timeout=30)
    risk = risk_patterns()
    secrets = _secret_hashes(repo)
    full = {}
    if r is not None and r.returncode == 0:
        hs = _git(repo, "log", "@{u}..HEAD", "--format=%h %H")
        full = dict(x.split() for x in (hs.stdout.splitlines() if hs is not None else []) if x.count(" ") == 1)
    commits, cutoff = [], time.time() - OLD_DAYS * 86400
    for block in (r.stdout.split("\x01")[1:] if r is not None and r.returncode == 0 else []):
        head_line, *files = block.split("\n")
        h, at, subj = (head_line.split("\t", 2) + ["", ""])[:3]
        try:
            at = int(at)
        except ValueError:
            at = 0
        tags = []
        if any(rx.search(f.strip()) for f in files if f.strip() for rx in risk):
            tags.append("Guard")
        if full.get(h) in secrets:
            tags.append("Secret")
        if at and at < cutoff:
            tags.append("Old")
        commits.append({"h": h, "d": time.strftime("%Y-%m-%d", time.localtime(at)) if at else "", "s": subj[:120], "tags": tags})
    sig = {"since": min((c["d"] for c in commits if c["d"]), default=""),
           "commits": commits,
           "guard": sum("Guard" in c["tags"] for c in commits),
           "secret": sum("Secret" in c["tags"] for c in commits),
           "old": sum("Old" in c["tags"] for c in commits)}
    if key:
        _sig_cache[repo] = (key, sig)
    return sig


def repos_ahead(max_age=10.0):
    with _lock:
        if _ahead_cache["data"] is not None and time.time() - _ahead_cache["at"] < max_age:
            return _ahead_cache["data"]
    out = []
    for r in board().get("repos", []):
        n = _ahead(r["repo"])
        if n:
            sig = repo_signals(r["repo"], n)
            pub = is_public(r["repo"])
            tags = (["Public"] if pub else []) + [t for t, k in (("Guard", "guard"), ("Secret", "secret"), ("Old", "old")) if sig[k]]
            # 커밋 줄: Guard·Secret이 붙은 것이 맨 위, 그다음 최신순 (git log가 이미 최신순)
            commits = sorted(sig["commits"], key=lambda c: not ({"Guard", "Secret"} & set(c["tags"])))
            out.append({"repo": r["repo"], "name": r.get("name") or Path(r["repo"]).name, "ahead": n, "since": sig["since"], "public": pub,
                        "guard": sig["guard"], "secret": sig["secret"], "old": sig["old"], "tags": tags, "commits": commits})
    with _lock:
        _ahead_cache.update(at=time.time(), data=out)
    return out


def gaps(cards=None, ahead=None):
    """{docs, commit, push, repos}. commit = 끝났는데 안 담긴 줄이 남은 일. docs = 그 가운데 문서(스펙·시안)를 안 고친 일."""
    cards = board().get("cards", []) if cards is None else cards
    check = [c for c in cards if c.get("lane") == "mine" and c.get("need") == "check"]
    docs = 0
    for c in check:
        dirty = [f for f in c.get("files", []) if f.get("dirty")]
        if any(not f.get("doc") for f in dirty) and not any(f.get("doc") for f in dirty):
            docs += 1
    repos = repos_ahead() if ahead is None else ahead
    return {"docs": docs, "commit": len(check), "push": sum(r["ahead"] for r in repos), "repos": repos}


def prepush_checks(repo):
    """올리기 직전에 에이드 저장소는 타입 검사와 스펙 일치 검사를 다시 돈다 (시험 전체는 커밋 때 돌았다). 실패 이유 한 줄, 통과면 ""."""
    if Path(repo).resolve() != Path(aide.AIDE_DIR).resolve():
        return ""
    npx = shutil.which("npx") or "/opt/homebrew/bin/npx"
    for label, cmd in ((L("타입 검사", "The type check"), [npx, "tsc", "--noEmit"]), (L("스펙 일치 검사", "The spec check"), [npx, "tsx", "scripts/spec.mts", "--check"])):
        try:
            r = subprocess.run(cmd, cwd=str(repo), capture_output=True, text=True, timeout=120)
        except (subprocess.TimeoutExpired, OSError):
            return L(f"{label}가 끝나지 않았어요", f"{label} did not finish, so nothing was uploaded")
        if r.returncode != 0:
            last = ((r.stdout + r.stderr).strip().splitlines() or [""])[0][:140]
            return L(f"{label} 실패: {last}", f"{label} failed, so nothing was uploaded: {last}")
    return ""


def push(body, headers=None):
    """사용자가 '올리기'를 누르고 한 번 더 확인한 뒤에만 (aide D·Push). {repos: "all" | [경로...], confirm: true}.
    보드가 아는 저장소만, 올릴 커밋이 있는 것만, 현재 브랜치를 올리는 곳으로 그대로 (강제 아님)."""
    if body.get("confirm") is not True:
        raise ValueError(L("한 번 더 확인이 필요해요", "Press Upload once more to confirm"))
    known = {r["repo"]: r for r in repos_ahead(0)}
    want = list(known) if body.get("repos") == "all" else [str(x) for x in (body.get("repos") or [])]
    if not want:
        raise ValueError(L("push할 저장소가 없어요", "There is nothing to upload"))
    out = []
    for repo in want:
        if repo not in known:
            out.append({"repo": repo, "ok": False, "error": L("push할 commit이 없거나 모르는 저장소예요", "There is nothing to upload")})
            continue
        pub = is_public(repo, 0)  # 올리기 직전에 한 번 더 확인
        if pub is None:
            out.append({"repo": repo, "name": known[repo]["name"], "ok": False, "n": 0, "error": L("공개 저장소인지 확인하지 못했어요", "Couldn't check whether this project is public, so nothing was uploaded")})
            continue
        if pub and repo not in [str(x) for x in (body.get("public_ok") or [])]:
            out.append({"repo": repo, "name": known[repo]["name"], "ok": False, "n": 0, "error": L("공개 저장소예요: 카드에서 확인하고 push해요", "This project is public. Press Upload on its card to confirm")})
            continue
        why = prepush_checks(repo)
        if why:
            out.append({"repo": repo, "name": known[repo]["name"], "ok": False, "n": 0, "error": why})
            continue
        r = _git(repo, "push", timeout=120)
        ok = r is not None and r.returncode == 0
        out.append({"repo": repo, "name": known[repo]["name"], "ok": ok, "n": known[repo]["ahead"] if ok else 0,
                    "error": "" if ok else ((r.stderr if r else L("시간이 지났어요", "It took too long")).strip().splitlines() or [L("안 됐어요", "Didn't work")])[-1][:200]})
    with _lock:
        _ahead_cache["at"] = 0.0
    return {"ok": all(x["ok"] for x in out), "results": out}
