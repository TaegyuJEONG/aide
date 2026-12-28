"""Aide › 'Usage' in Memory (2026-12-08): which memory gets pulled out by what at which moment and what is left behind, plus adding and removing music tastes under 'Me'.

The words for usage are a single set in cc/memuse.json. 'Where it's used' in the 'Saved' view also comes from the same lines. Each line records the place in the code (src)
that makes its statement true, and check() reports when that place has disappeared:  python3 -m cc.memuse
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


# ---------------------------------------------------------------- checking the code locations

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
    """-> A list of what is wrong (empty if nothing): lines with no code location, code locations that have disappeared, memories with no name."""
    d = data or json.loads(DATA.read_text())
    roots = roots or {"aide": aide.AIDE_DIR, "cc": DATA.parent.parent}
    out, seen = [], {}
    for what, mem, src in _claims(d):
        if mem and mem not in d["places"]:
            out.append(f"{what}: memory with no name {mem}")
        if not src:
            out.append(f"{what}: no code location")
        for ref, text in src or []:
            repo, _, rel = ref.partition(":")
            f = Path(roots[repo]) / rel
            if f not in seen:
                seen[f] = f.read_text(errors="replace") if f.is_file() else None
            if seen[f] is None:
                out.append(f"{what}: file not found {ref}")
            elif text not in seen[f]:
                out.append(f"{what}: '{text}' is not in {ref}")
    # The table's rows: memory that comes out at any moment must be in the table exactly once (if left out, it disappears from the screen)
    if "table" in d:
        rows = [k for g in d["table"] for k in g["rows"]]
        used = {mem for _, mem, _ in _claims(d) if mem}
        out += [f"memory missing from the table {k}" for k in sorted(used - set(rows))]
        out += [f"table row has nowhere that uses it {k}" for k in rows if k not in used]
        out += [f"memory listed twice in the table {k}" for k in sorted({k for k in rows if rows.count(k) > 1})]
    return list(dict.fromkeys(out))


# ---------------------------------------------------------------- the music taste of 'Me' (me.json tastes)
# Aide's music shortcut (aide src/skills/basics.ts) reads this list. A name or phrase + "play it" plays that address.
# Only video addresses can be played (playInUserChrome in src/skills/live.ts plays the video on that page): search and playlist addresses are not accepted.

_VIDEO = re.compile(r"^[\w-]{6,20}$")
_flat = lambda s: re.sub(r"[^a-z0-9가-힣]+", "", str(s or "").lower())


def video_url(url: str) -> str:
    """YouTube video address -> https://www.youtube.com/watch?v=… ("" if it is not one)."""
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
    """{act: "add", name, url, call?} adds · {act: "remove", name} removes. A wrong value raises ValueError (with a human-readable message)."""
    home = home or aide.aide_home()[0]
    f = ap.me_file(home)
    if f.is_file():
        me = json.loads(f.read_text())  # A broken file stops here: it is not overwritten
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


# ---------------------------------------------------------------- dictation corrections (~/.aide/config/replacements.json)
# Aide changes from to to in the dictated text before using it (aide src/replacements.ts, reread for every utterance so it applies right away).
# The file is rewritten keeping its layout exactly (one line of description, then one rule per line).

def words_file() -> Path:
    return aide.aide_home()[0] / "config" / "replacements.json"  # yours; the repo's file holds only defaults


def words(path=None) -> list:
    try:
        rules = json.loads((path or words_file()).read_text())["rules"]
    except (OSError, ValueError, KeyError, TypeError):
        return []
    return [r for r in rules if isinstance(r, dict) and r.get("from") and isinstance(r.get("to"), str)]


def replacement(body: dict, path=None) -> None:
    """{act: "add", from, to} adds one line · {act: "edit", old, from, to} edits it (git and not stay as they are) · {act: "remove", from} removes it. A wrong value raises ValueError (with a human-readable message)."""
    path = path or words_file()
    data = json.loads(path.read_text()) if path.is_file() else {}  # A broken file stops here: it is not overwritten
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
    print("\n".join(bad) if bad else "Checked the code locations of the usage lines: all present")
    raise SystemExit(1 if bad else 0)
