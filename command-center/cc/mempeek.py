"""What shows when you press a cell in the 'Use' table: a few lines of what that cell actually carries or leaves behind, and its place in the storage view.

For each cell it shows which store the content comes from, and lets you press to go straight to that text. Read-only (writes nothing).
What gets loaded follows Aide's code: Aide = aide src/v2/context.ts meCard, role = roleMeCard (no tastes), project list =
packCatalog, a role's rules = packCard, journal = journalDays (7 days), confirmed answers = src/cc/writing-material.ts confirmedAnswers (calls that function as is).
For the applicant profile, résumé and application records, only item names or counts, never the values.

view(mem, moment) -> {"groups": [{"head", "lines", "more", "go"}]}.  go = the place in the storage view {kind, steps: [{a, b, title, tab, role}], find: [that line's text]}
"""
import json
import shutil
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

from cc import aide
from cc.lang import L

ap = aide.ap
SHOW = 3  # Lines shown in one group


def _cut(s, n=90) -> str:
    s = " ".join(str(s or "").split())
    return s[:n] + "…" if len(s) > n else s


def _key(s) -> str:
    return " ".join(str(s or "").split())[:40]


def _go(kind, *steps, find=None) -> dict:
    return {"kind": kind, "steps": list(steps), "find": [f for f in (find or []) if f]}


def _group(lines, go=None, head="", total=None, find=True) -> dict:
    """lines: the whole list or its newest part; only SHOW are sent. find: mark those lines where the link lands."""
    from cc.memview import scrub
    shown = [scrub(_cut(x)) for x in lines[:SHOW]]
    if go and find and not go["find"]:
        go = {**go, "find": [_key(x) for x in lines[:SHOW]]}
    return {"head": head, "lines": shown, "more": max(0, (len(lines) if total is None else total) - len(shown)), "go": go}


def _json(p: Path, fallback):
    try:
        d = json.loads(p.read_text())
    except (OSError, ValueError):
        return fallback
    return d if isinstance(d, type(fallback)) else fallback


def _jsonl(p: Path) -> list:
    out = []
    try:
        text = p.read_text(errors="replace")
    except OSError:
        return out
    for line in text.splitlines():
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if isinstance(r, dict):
            out.append(r)
    return out


def _projects(home) -> list:
    return [(pid, ap.load_pack(pid, home) or {}) for pid in ap.pack_ids(home) if pid != "me"]


def _label(pid, p) -> str:
    return p.get("name_ko") or p.get("name") or pid


# ---------------------------------------------------------------- Per memory

def _me(home, moment):
    me = _json(ap.me_file(home), {})
    kept = (ap.load_pack("me", home) or {}).get("memories") or []
    if moment == "quick":
        vol = me.get("musicVolume")
        return [_group([L(f"음악 소리 크기: {vol if vol is not None else 50}", f"Music volume: {vol if vol is not None else 50}")], _go("me"), find=False)]
    if moment == "end":  # What remains: the most recently left line
        newest = [m.get("text", "") for m in sorted(kept, key=lambda m: str(m.get("at") or ""), reverse=True)]
        return [_group(newest, _go("me"), L("최근에 남긴 것", "Saved most recently") if newest else "")]
    return [_group([*(me.get("notes") or []), *[m.get("text", "") for m in kept]], _go("me"))]


def _taste(home, moment):
    tastes = _json(ap.me_file(home), {}).get("tastes") or []
    lines = [t.get("name", "") + (f" · \"{t['aliases'][0]}\"" if t.get("aliases") else "") for t in tastes]
    return [_group(lines, _go("music"))]  # The music list is in the shortcuts (Skills tab)


def _when(r):
    try:
        return datetime.fromisoformat(str(r.get("at", "")).replace("Z", "+00:00")).astimezone()
    except (ValueError, TypeError):
        return None


def _journal(home, moment):
    rows = _jsonl(ap.journal(home))
    newest = rows[::-1]
    total = len(rows)
    if moment == "quick":  # The line the apply shortcut reports and leaves
        newest = [r for r in newest if str(r.get("source", "")).startswith(("aide:judge", "aide:apply", "jobapply")) or "지원" in str(r.get("text", ""))]
        head, total = L("지원에 관한 최근 줄", "Newest lines about applying"), len(newest)
    elif moment == "talk":
        since = (datetime.now().astimezone() - timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
        total = sum(1 for r in rows if (_when(r) or since - timedelta(days=1)) >= since)
        head = L(f"최근 7일 {total}줄 (전체 {len(rows)}줄)", f"The last 7 days: {total} of {len(rows)} lines")
    else:
        head = L("최근에 남은 줄", "Newest lines") if newest else ""
    lines = [f"{_when(r).strftime('%m/%d') if _when(r) else ''} {r.get('text') or r.get('title') or ''}".strip() for r in newest[:SHOW]]
    return [_group(lines, _go("journal", find=[_key(r.get("text")) for r in newest[:SHOW]]), head, total)]


def _past(home, moment):
    from cc.memview import view
    items = view("past").get("items", [])
    return [_group([x["title"] for x in items if x.get("title")], _go("past"), L(f"보관한 대화 {len(items)}개", f"Conversations kept: {len(items)}"), len(items))]


def _session(home, moment):
    from cc.memview import view
    return [_group([], _go("session"), L(f"지금 남아 있는 원본 {len(view('session').get('items', []))}개", f"Open now: {len(view('session').get('items', []))}"), 0)]


def _rules(home, moment):
    from cc.memview import view
    lines = [l.strip().lstrip("-").strip() for l in view("rules").get("text", "").splitlines() if l.strip().startswith("-")]
    return [_group(lines, _go("rules"), find=False)]


def _catalog(home, moment):
    rows = [(pid, p) for pid, p in _projects(home) if p.get("roles")]
    lines = [f"{_label(pid, p)}: {', '.join(p.get('roles') or [])}" for pid, p in rows]
    return [_group(lines, _go("project", find=[_label(pid, p) for pid, p in rows[:SHOW]]))]


def _project_rules(home, moment):
    out = []
    for pid, p in _projects(home):
        mems = p.get("memories") or []
        if not mems:
            continue
        if moment == "end":
            mems = sorted(mems, key=lambda m: str(m.get("at") or ""), reverse=True)
        shared = [m.get("text", "") for m in mems if not m.get("role")]
        g = _group(shared[:1], _go("project", {"a": pid, "b": "", "title": _label(pid, p)}),
                   L(f"{_label(pid, p)} · 공통 {len(shared)}줄, 역할별 {len(mems) - len(shared)}줄", f"{_label(pid, p)}: {len(shared)} rules for every role, {len(mems) - len(shared)} for one role"), len(shared))
        out.append(g)
    return out


def _agents(home, moment):
    from cc.memview import view
    rows = view("agents").get("items", [])
    return [_group([f"{r['role']} ({r['pack']})" for r in rows], _go("agents"), L(f"역할 {len(rows)}개", f"Roles: {len(rows)}"), find=False)]


def _automem(home, moment):
    from cc.memview import view
    folders = view("automem").get("items", [])
    main = next((f for f in folders if f.get("main")), None)
    out = []
    if moment == "role":
        repos = {Path(r).expanduser().name for _, p in _projects(home) for r in p.get("repos") or []}
        out.append(_group([f["name"] for f in folders if f["name"] in repos], _go("automem"), L("맡은 프로젝트의 코드 폴더 것", "About the project's own folders"), find=False))
    if main:
        items = [x for x in view("automem", main["id"]).get("items", []) if not x.get("index")]
        go = _go("automem", {"a": main["id"], "b": "", "title": main["name"]}, find=[x.get("title", "") for x in items[:SHOW]])
        out.append(_group([x.get("desc") or x.get("title") for x in items], go, L(f"{main['name']} 폴더의 것 {len(items)}개", f"About the folder {main['name']}: {len(items)}")))
    return out


def _recorded(home, moment):
    names = [_json(f, {}).get("name") or f.parent.name for f in sorted((home / "skills").glob("*/steps.json"))]
    return [_group(names, None, L(f"저장해 둔 녹화 {len(names)}개", f"Recordings kept: {len(names)}"))]


def _item(home, item, title) -> dict:
    """The link to one listed file of the job search project."""
    p = ap.load_pack(ap.JOBSEARCH, home) or {}
    return _go("project", {"a": ap.JOBSEARCH, "b": "", "title": _label(ap.JOBSEARCH, p)}, {"a": ap.JOBSEARCH, "b": item, "title": title})


_PROFILE = {"identity": "이름·연락처", "work_authorization": "일할 수 있는 나라", "languages": "언어", "availability": "일할 수 있는 때",
            "work_preferences": "원하는 근무 방식", "compensation": "연봉", "experience": "경력", "education": "학력",
            "application_policies": "지원할 때의 기준", "self_identification": "설문 답", "writing": "글 쓰는 법", "avoid": "피할 것",
            "saved_answers": "저장해 둔 답"}


def _profile(home, moment):
    d = _json(ap.profile(home), {})
    names = [ko for k, ko in _PROFILE.items() if d.get(k)]
    return [_group([", ".join(names)] if names else [], _item(home, "profile", "지원자 프로필"), "Items included (see contents where they're kept)", find=False)]


def _spec(home, item):
    from cc import memview
    return next((x for x in memview.project_files(ap.JOBSEARCH, home) if x.get("id") == item), None)


def _files_of(home, item, title, head, show):
    from cc import memview
    spec = _spec(home, item)
    path = memview.resolve(spec, ap.JOBSEARCH, home) if spec else None
    names = sorted(f.name for f in path.iterdir() if f.is_file() and not f.name.startswith(".")) if path and path.is_dir() else []
    return [_group(names if show else [], _item(home, item, title), f"{head}: {len(names)}", None if show else 0, find=False)]


def _resume(home, moment):
    return _files_of(home, "resume_source", "이력서 원본", "Files in the resume folder", False)


def _maps(home, moment):
    return _files_of(home, "site_maps", "사이트 요령", "Learned files", True)


def _applications(home, moment):
    return _files_of(home, "applications", "지원서 기록", "Application records", False)


def _appeal(home, moment):
    try:
        text = ap.appeal(home).read_text(errors="replace")
    except OSError:
        text = ""
    return [_group([l.lstrip("#").strip() for l in text.splitlines() if l.startswith("#")], _item(home, "appeal", "어필 색인"), "Headings it holds")]


def _confirmed(home):
    """The questions code really hands the Writer: aide src/cc/writing-material.ts confirmedAnswers, called as it is."""
    npx = shutil.which("npx") or "/opt/homebrew/bin/npx"
    js = 'import("./src/cc/writing-material.ts").then(m => console.log(JSON.stringify(m.confirmedAnswers(process.argv[1]).map(x => x.q))))'
    try:
        r = subprocess.run([npx, "--no-install", "tsx", "-e", js, str(ap.qa(home))], cwd=str(aide.AIDE_DIR), capture_output=True,
                           text=True, timeout=30, stdin=subprocess.DEVNULL)
        return json.loads(r.stdout.strip().splitlines()[-1])
    except (OSError, subprocess.TimeoutExpired, ValueError, IndexError):
        return None


def _qa(home, moment):
    go = _item(home, "qa", "쓴 답")
    if moment == "end":
        rows = _jsonl(ap.qa(home))
        return [_group([r.get("q", "") for r in rows[::-1]], go, f"Saved answers: {len(rows)}, recent questions", find=False)]
    got = _confirmed(home)
    if got is None:
        return [_group([], go, "Couldn't read the list", 0)]
    return [_group(got, go, f"Questions for the answers passed along now: {len(got)}", find=False)]


def _records(home, moment):
    from cc import memview
    go = _item(home, "records", "지원 현황 기록")
    try:
        spec = _spec(home, "records")
        t = memview._merged_table(spec, spec.get("columns") or [])
        cols = [c[0] for c in t["columns"]]
        lines = [" · ".join(x for x in (r[cols.index("org")], r[cols.index("title")]) if x) for r in t["rows"][:SHOW]]
    except Exception:  # the service could not be read
        return [_group([], go, "Couldn't read the list", 0)]
    return [_group(lines, go, f"Applications: {t['total']}, most recent", t["total"], find=False)]


_PLACES = {"me": _me, "me/taste": _taste, "journal": _journal, "past": _past, "session": _session, "rules": _rules, "project": _catalog,
           "project/rules": _project_rules, "agents": _agents, "automem": _automem, "-recorded": _recorded,
           "project/jobsearch/profile": _profile, "project/jobsearch/resume_source": _resume, "project/jobsearch/site_maps": _maps,
           "project/jobsearch/appeal": _appeal, "project/jobsearch/qa": _qa, "project/jobsearch/applications": _applications,
           "project/jobsearch/records": _records}


def view(mem="", moment="") -> dict:
    """What the cell (memory x moment) holds now. Things Aide does not keep (the screen, a brief) have no groups."""
    from cc import memuse
    known = memuse.view()
    if mem not in known["places"] or moment not in [m["id"] for m in known["moments"]]:
        raise KeyError(mem)
    home, _ = aide.aide_home()
    return {"groups": _PLACES[mem](home, moment) if mem in _PLACES else []}
