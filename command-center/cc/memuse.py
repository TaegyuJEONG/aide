"""에이드 › 기억의 '쓰임' (2026-12-08): 어느 순간에 무엇이 어떤 기억을 꺼내고 무엇이 남나, 그리고 '나'의 음악 취향 더하기·지우기.

쓰임의 말은 cc/memuse.json 한 벌이에요. '저장' 보기의 '쓰는 곳'도 같은 줄에서 나와요. 줄마다 그 말이 사실인 코드 자리(src)가
적혀 있고, check()는 그 자리가 사라졌으면 알려 줘요:  python3 -m cc.memuse
"""
import json
import os
import re
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from cc import aide
from cc.lang import L

ap = aide.ap
DATA = Path(__file__).with_name("memuse.json")


def view(a="", b="") -> dict:
    d = json.loads(DATA.read_text())
    d.pop("_about", None)
    return _here(d)


def _here(d: dict) -> dict:
    """Only what this Aide has: a shortcut whose skill file is not installed goes, and so do the lines about the job search
    project when there is no such project."""
    roots = {"aide": Path(aide.AIDE_DIR), "cc": DATA.parent.parent}
    there = lambda s: all((roots[r.partition(":")[0]] / r.partition(":")[2]).is_file() for r, _ in s.get("src") or [])
    for m in d["moments"]:
        if m.get("shortcuts"):
            m["shortcuts"] = [s for s in m["shortcuts"] if there(s)]
    if not any(s["id"] in ("music", "start") for m in d["moments"] for s in m.get("shortcuts") or []):  # no music to play: its list is not used
        for g in d["table"]:
            g["rows"] = [k for k in g["rows"] if k != "me/taste"]
        for m in d["moments"]:
            if m.get("rows"):
                m["rows"] = [r for r in m["rows"] if r.get("mem") != "me/taste"]
    pid = getattr(ap, "JOBSEARCH", "jobsearch")
    if pid in ap.pack_ids(aide.aide_home()[0]):
        return d
    its = f"project/{pid}/"
    gone = lambda k: str(k or "").startswith(its)
    d["table"] = [g for g in d["table"] if not any(gone(k) for k in g["rows"])]
    for m in d["moments"]:
        if m.get("rows"):
            m["rows"] = [r for r in m["rows"] if not gone(r.get("mem")) and "group" not in r and not any(w in r["text"][1] for w in ("job hunt", "judgement"))]
        if m.get("shortcuts"):
            m["shortcuts"] = [s for s in m["shortcuts"] if s["id"] not in ("judge", "apply")]
    return d


# ---------------------------------------------------------------- 코드 자리 확인

def _claims(d: dict):
    for m in d["moments"]:
        for r in m.get("rows") or []:
            if "group" not in r:
                yield f"{m['id']} · {r['text'][0]}", r.get("mem"), r.get("src")
        for s in m.get("shortcuts") or []:
            yield f"{m['id']} · {s['name'][0]}", None, s.get("src")
            for st in s["steps"]:
                for mem in st["mem"] or [None]:
                    yield f"{m['id']} · {s['name'][0]} · {st['text'][0]}", mem, st.get("src")


def check(data: dict = None, roots: dict = None) -> list:
    """-> 틀린 것의 목록 (없으면 빈 목록): 자리 없는 줄, 사라진 코드 자리, 이름이 없는 기억."""
    d = data or json.loads(DATA.read_text())
    roots = roots or {"aide": aide.AIDE_DIR, "cc": DATA.parent.parent}
    out, seen = [], {}
    for what, mem, src in _claims(d):
        if mem and mem not in d["places"]:
            out.append(f"{what}: 이름이 없는 기억 {mem}")
        if not src:
            out.append(f"{what}: 코드 자리가 없어요")
        for ref, text in src or []:
            repo, _, rel = ref.partition(":")
            f = Path(roots[repo]) / rel
            if f not in seen:
                seen[f] = f.read_text(errors="replace") if f.is_file() else None
            if seen[f] is None:
                out.append(f"{what}: 파일이 없어요 {ref}")
            elif text not in seen[f]:
                out.append(f"{what}: {ref}에 '{text}'가 없어요")
    # 표의 줄: 어느 순간에든 나오는 기억은 표에 꼭 한 번 있어야 한다 (빠지면 화면에서 사라진다)
    if "table" in d:
        rows = [k for g in d["table"] for k in g["rows"]]
        used = {mem for _, mem, _ in _claims(d) if mem}
        out += [f"표에 없는 기억 {k}" for k in sorted(used - set(rows))]
        out += [f"표의 줄에 쓰는 곳이 없어요 {k}" for k in rows if k not in used]
        out += [f"표에 두 번 있는 기억 {k}" for k in sorted({k for k in rows if rows.count(k) > 1})]
    return list(dict.fromkeys(out))


# ---------------------------------------------------------------- '나'의 음악 취향 (me.json tastes)
# 에이드의 음악 단축어(aide src/skills/basics.ts)가 이 목록을 읽어요. 이름이나 부르는 말 + "틀어 줘"면 그 주소를 틀어요.
# 재생은 영상 주소만 돼요 (src/skills/live.ts playInUserChrome이 그 페이지의 video를 재생): 검색·목록 주소는 받지 않아요.

_VIDEO = re.compile(r"^[\w-]{6,20}$")
_flat = lambda s: re.sub(r"[^a-z0-9가-힣]+", "", str(s or "").lower())


def video_url(url: str) -> str:
    """유튜브 영상 주소 -> https://www.youtube.com/watch?v=… (아니면 "")."""
    try:
        u = urlparse(str(url or "").strip())
    except ValueError:
        return ""
    host = (u.hostname or "").lower()
    if u.scheme not in ("http", "https"):
        return ""
    q = parse_qs(u.query)
    if host == "youtu.be":
        v = u.path.strip("/")
    elif host in ("youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com") and u.path == "/watch":
        v = (q.get("v") or [""])[0]
    else:
        return ""
    if not _VIDEO.match(v):
        return ""
    more = "".join(f"&{k}={q[k][0]}" for k in ("list", "t") if k in q and re.match(r"^[\w-]+$", q[k][0]))
    return f"https://www.youtube.com/watch?v={v}{more}"


def taste(body: dict, home=None) -> None:
    """{act: "add", name, url, call?} 더하기 · {act: "remove", name} 지우기. 틀린 값은 ValueError (사람이 읽는 말)."""
    home = home or aide.aide_home()[0]
    f = ap.me_file(home)
    if f.is_file():
        me = json.loads(f.read_text())  # 깨진 파일은 여기서 멈춘다: 덮어쓰지 않는다
    else:
        me = {}
    tastes = list(me.get("tastes") or [])
    name = " ".join(str(body.get("name") or "").split())[:60]
    if body.get("act") == "remove":
        left = [t for t in tastes if t.get("name") != name]
        if len(left) == len(tastes):
            raise ValueError(L("그 취향이 없어요", "That favorite is not there"))
        tastes = left
    elif body.get("act") == "add":
        calls = [c for c in (" ".join(x.split())[:40] for x in re.split(r"[,，]", str(body.get("call") or ""))) if c]
        if len(_flat(name)) < 2:
            raise ValueError(L("이름을 두 글자 이상 적어 주세요", "Write a name with at least two characters"))
        url = video_url(body.get("url"))
        if not url:
            raise ValueError(L("유튜브 영상 주소를 넣어 주세요", "Add a YouTube video address"))
        taken = {_flat(x) for t in tastes for x in [t.get("name"), *(t.get("aliases") or [])]}
        if any(_flat(x) in taken for x in [name, *calls]):
            raise ValueError(L("같은 이름이 이미 있어요", "That name is already there"))
        tastes.append({"name": name, "url": url, "aliases": [c for c in calls if len(_flat(c)) >= 2]})
    else:
        raise ValueError(L("모르는 동작이에요", "Unknown action"))
    me["tastes"] = tastes
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(me, ensure_ascii=False, indent=2) + "\n")
    if f.is_file():
        os.chmod(tmp, f.stat().st_mode & 0o777)
    os.replace(tmp, f)


# ---------------------------------------------------------------- 받아쓰기 교정 (~/.aide/config/replacements.json)
# 에이드가 받아 적은 글을 쓰기 전에 from을 to로 바꾼다 (aide src/replacements.ts, 말마다 다시 읽어 바로 적용).
# 파일의 꼴(설명 한 줄, 규칙 한 줄씩)을 그대로 지켜 다시 쓴다.

def words_file() -> Path:
    return aide.aide_home()[0] / "config" / "replacements.json"  # yours; the repo's file holds only defaults


def words(path=None) -> list:
    try:
        rules = json.loads((path or words_file()).read_text())["rules"]
    except (OSError, ValueError, KeyError, TypeError):
        return []
    return [r for r in rules if isinstance(r, dict) and r.get("from") and isinstance(r.get("to"), str)]


def replacement(body: dict, path=None) -> None:
    """{act: "add", from, to} 한 줄 더하기 · {act: "edit", old, from, to} 고치기 (git, not은 그대로) · {act: "remove", from} 지우기. 틀린 값은 ValueError (사람이 읽는 말)."""
    path = path or words_file()
    data = json.loads(path.read_text()) if path.is_file() else {}  # 깨진 파일은 여기서 멈춘다: 덮어쓰지 않는다
    rules = list(data.get("rules") or [])
    old, new = (" ".join(str(body.get(k) or "").split()) for k in ("from", "to"))
    if body.get("act") == "remove":
        left = [r for r in rules if r.get("from") != old]
        if len(left) == len(rules):
            raise ValueError(L("그 줄이 없어요", "That line is not there"))
        rules = left
    elif body.get("act") in ("add", "edit"):
        at = None  # the line being edited
        if body["act"] == "edit":
            prev = " ".join(str(body.get("old") or "").split())
            at = next((i for i, r in enumerate(rules) if r.get("from") == prev), None)
            if at is None:
                raise ValueError(L("그 줄이 없어요", "That line is not there"))
        if not 2 <= len(old) <= 40:
            raise ValueError(L("틀린 말은 두 글자에서 마흔 글자까지 적어 주세요", "Write the wrong word with 2 to 40 characters"))
        if not 1 <= len(new) <= 40 or new == old:
            raise ValueError(L("바른 말을 다르게 적어 주세요", "Write a different correct word"))
        if any(str(r.get("from", "")).lower() == old.lower() for i, r in enumerate(rules) if i != at):
            raise ValueError(L("그 말은 이미 있어요", "That word is already there"))
        if at is None:
            rules.append({"from": old, "to": new})
        else:
            rules[at] = {**rules[at], "from": old, "to": new}
    else:
        raise ValueError(L("모르는 동작이에요", "Unknown action"))
    one = lambda v: json.dumps(v, ensure_ascii=False)
    rule = lambda r: "{ " + ", ".join(f"{one(k)}: {one(v)}" for k, v in r.items()) + " }"
    head = [f"  {one(k)}: {one(v)}," for k, v in data.items() if k != "rules"]
    text = "\n".join(["{", *head, '  "rules": [', ",\n".join(f"    {rule(r)}" for r in rules), "  ]", "}"]) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(text)
    os.replace(tmp, path)


if __name__ == "__main__":
    bad = check()
    print("\n".join(bad) if bad else "쓰임 줄의 코드 자리 확인: 모두 있어요")
    raise SystemExit(1 if bad else 0)
