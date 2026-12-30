"""Program Apply: the real programs with the answers kept for each, and an example (programs, shortlist, application
material). Its id is "fundraising". An install does not add this project: the walk reads the example from memory
(sample), and an example an older install added and nobody used is put aside (retire).

The real part (never mixed with the example's rows):
  cc/program-list.json      the checked list that comes with Aide, read only. A deadline is compared with today.
  me/program-answers.json   the answers kept for each program, written only by Aide (src/first-job-apply.ts)
  me/first-job.json         the form Aide is on now, written only by Aide; the page's presses go to me/first-job-act.jsonl
  me/program-profile.json   the user's own things (CV, deck, ...), where each is, the facts read from them, and the rules;
                            written only by Aide (src/first-job-things.ts). Once it is there, Application material shows it
                            and not the example's profile.

Everything lives in the Aide home, in projects/fundraising/shared/ (AIDE_HOME, normally ~/.aide):

  profile.json     {"example": bool, "rows": [{"id", "label", "value", "empty"?}], "rules": ["..."]}   Profile & rules
  answers.jsonl    one {"at", "by": "user", "q", "a", "program"} a line: answers the user confirmed
  programs.jsonl   append-only, one line per change: {"at", "by", "id", "name", "priority", "status", ...};
                   for each program the latest value of each field wins. Only the status dropdown writes it. A line
                   without a name, with an id of the checked list, is the status of that real program.
  shortlist.json   [{"id", "name", "check", "stage", "note"}]   investors the user shortlisted
  seeded.json      written by the seed: the example was put here once, so a later seed does nothing

The project's backlog is the board's backlog (Command Center data/backlog.json, cc/backlog.py), items with
"project": "fundraising".

The example is made up: the founder Lena and her studio-booking startup Kilnbook are not real people or companies, and
the programs and investors are invented. `python3 -m cc.fundraising seed --home <AIDE_HOME>` writes it into a home that
has none. It is safe to run again: a file that already exists is never touched, and once seeded.json exists the seed
does nothing at all, so a row or a backlog item the user deleted does not come back. Standard library only.
"""
import argparse
import calendar
import json
import os
import sys
import time
from datetime import date
from pathlib import Path
from urllib.parse import urlparse

from aide import aidepaths as ap
from cc import firstrun

PROGRAM_LIST = Path(__file__).with_name("program-list.json")
PROJECT = "fundraising"
STATUSES = ("shortlisted", "preparing", "practiced", "submitted", "waiting", "rejected")
FIELDS = ("name", "priority", "fit", "money", "url", "form_url", "deadline", "deadline_note", "status", "note")
BACKLOG_TITLE = "Remove AI signals from answers"


def shared(home):
    return Path(home) / "projects" / PROJECT / "shared"


def _read_json(p, fallback):
    try:
        return json.loads(Path(p).read_text())
    except (OSError, ValueError):
        return fallback


def _lines(path):
    out = []
    try:
        text = Path(path).read_text(errors="replace")
    except OSError:
        return out
    for line in text.splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            out.append(row)
    return out


def _sort_key(p):
    pr = p.get("priority")
    pr = pr if isinstance(pr, (int, float)) and not isinstance(pr, bool) else 999
    return (pr, str(p.get("deadline") or "9999"), str(p.get("name") or p["id"]).lower())


def programs(home):
    """Every program with the latest value of each field, by priority, then deadline."""
    rows = {}
    for row in _lines(shared(home) / "programs.jsonl"):
        pid = str(row.get("id") or "").strip()
        if not pid:
            continue
        p = rows.setdefault(pid, {"id": pid, "status": "shortlisted"})
        for k in FIELDS:
            if k in row:
                p[k] = row[k]
    return sorted(rows.values(), key=_sort_key)


# ---------------------------------------------------------------- the real programs

TEXTS = ("deadline_note", "period", "stage", "industry", "requirements", "eligibility", "terms", "sign_in_note")


def _web(u):
    try:
        p = urlparse(u) if isinstance(u, str) else None
        return u if p and p.scheme in ("http", "https") and p.hostname and not p.username and not p.password else None
    except ValueError:
        return None


def _day(s):
    try:
        return date.fromisoformat(s) if isinstance(s, str) and len(s) == 10 else None
    except ValueError:
        return None


def _text(s):
    return " ".join(s.split()) or None if isinstance(s, str) else None


def _dicts(x):
    return [i for i in x if isinstance(i, dict)] if isinstance(x, list) else []


def real_programs(home, today=None):
    """The checked list for the page: unknown stays None, a passed deadline says so and goes last, and each program has its
    status, the common questions its form is known to ask, and the answers kept for it (newest first)."""
    today = today or date.today()
    path = Path(os.environ.get("VS_PROGRAM_LIST") or PROGRAM_LIST)
    raw = _read_json(path, None)
    out = {"checked": "", "today": today.isoformat(), "programs": []}
    if not isinstance(raw, dict) or not _dicts(raw.get("programs")):
        return {**out, "problem": "broken" if path.exists() else "missing"}
    lines = _lines(shared(home) / "programs.jsonl")
    kept = _read_json(ap.me_dir(home) / "program-answers.json", {})
    kept = _dicts(kept.get("sets")) if isinstance(kept, dict) else []
    rows, seen = [], set()
    for p in _dicts(raw["programs"]):
        pid, name = str(p.get("id") or ""), _text(p.get("name"))
        if not pid or not name or pid in seen:
            continue
        seen.add(pid)
        day, src = _day(p.get("deadline")), p.get("sources") if isinstance(p.get("sources"), dict) else {}
        sets = [{**s, "answers": _dicts(s.get("answers"))} for s in kept if s.get("program") == pid]
        rows.append({
            "id": pid, "name": name, **{k: _text(p.get(k)) for k in TEXTS},
            "deadline": day.isoformat() if day else None, "days": (day - today).days if day else None,
            "passed": day < today if day else None,
            "url": _web(p.get("url")), "form_url": _web(p.get("form_url")),
            "sign_in": p.get("sign_in") if isinstance(p.get("sign_in"), bool) else None,
            "sources": {k: u for k, u in src.items() if _web(u)},
            "questions": [{"id": q.get("id"), "question": q.get("question"),
                           "url": next((u for u in q.get("source_urls") or [] if _host(u) and _host(u) == _host(p.get("url"))), None)}
                          for q in _dicts(raw.get("questions")) if pid in (q.get("asked_by") or [])],
            "status": _status(pid, lines, sets), "sets": sets,
        })
    return {**out, "checked": raw.get("checked") if _day(raw.get("checked")) else "",
            "programs": [r for r in rows if not r["passed"]] + [r for r in rows if r["passed"]]}


def _host(u):
    return ".".join((urlparse(u).hostname or "").split(".")[-2:]) if _web(u) else ""


def _status(pid, lines, sets):
    """What the user picked last. Answers prepared after that make a shortlisted program "preparing"."""
    picked = [r for r in lines if str(r.get("id") or "").strip() == pid and r.get("status") in STATUSES]
    status, at = (picked[-1]["status"], picked[-1].get("at") or 0) if picked else ("shortlisted", 0)
    if status == "shortlisted" and any(_epoch(s.get("at")) > at for s in sets):
        return "preparing"
    return status


def _epoch(iso):
    try:
        return calendar.timegm(time.strptime(str(iso)[:19], "%Y-%m-%dT%H:%M:%S"))
    except ValueError:
        return 0


def _real_ids():
    raw = _read_json(os.environ.get("VS_PROGRAM_LIST") or PROGRAM_LIST, None)
    return {str(p.get("id") or "") for p in _dicts(raw.get("programs"))} if isinstance(raw, dict) else set()


JOB_KEYS = ("id", "phase", "say", "error", "at", "played", "project", "projects", "products", "program", "ask", "check", "told", "flow", "sources", "things", "kind", "looked")


def job(home):
    """The apply form Aide is on, for the page. None: there is none, or another start is going on."""
    j = _read_json(ap.me_dir(home) / "first-job.json", None)
    if not isinstance(j, dict) or not j.get("phase") or j.get("kind") != "apply":
        # words Aide answered a press with, while there is no form
        return {"phase": "", "say": str(j.get("say") or ""), "at": j.get("at")} if isinstance(j, dict) else None
    form = _dicts(j.get("form"))
    out = {k: j.get(k) for k in JOB_KEYS}
    out["program"] = (j.get("program") or {}).get("id") if isinstance(j.get("program"), dict) else None
    out["real"] = any(x.get("kind") for x in form)  # the boxes are those of the program's own form
    out["form"] = [{k: x.get(k) for k in ("id", "label", "answer", "source", "quote", "state", "check")} for x in form]  # the draft so far: the side panel shows it
    out["checking"] = next(({k: f.get(k) for k in ("id", "label", "answer", "source", "quote", "state")} for f in form if f.get("id") == j.get("check")), None)
    return out


DOS = {"program": (), "reach": ("id", "text"), "things": ("id", "text"), "prepare": ("id",), "project": ("cwd",), "none": (), "answer": ("id", "text"), "keep": (), "shorter": ("id",), "stop": (), "fill": ("program", "cwd", "id", "text"), "material": ("id", "text")}
WAIT = "Finish the welcome page first. Then press it again."


def press(home, body):
    """One press on the Programs page, for Aide to do (src/first-job.ts): one line in the file the last page uses too."""
    body = body if isinstance(body, dict) else {}
    do, need = body.get("do"), DOS.get(body.get("do") if isinstance(body.get("do"), str) else "")
    if need is None or any(not isinstance(body.get(k), str) or not body[k].strip() for k in need):
        return {"ok": False, "error": "no such press"}
    if do in ("prepare", "fill") and body.get("id" if do == "prepare" else "program") not in _real_ids():
        return {"ok": False, "error": "no such program"}
    if firstrun.active(home) and firstrun.state(home).get("step") != "start":
        return {"ok": False, "error": WAIT}
    keep = {k: body[k] for k in ("do", "id", "cwd", "text", "program", "product") if isinstance(body.get(k), str)}
    if len(json.dumps(keep)) > 3500:
        return {"ok": False, "error": "That text is too long."}
    f = firstrun.act_file(home)
    f.parent.mkdir(parents=True, exist_ok=True)
    with f.open("a") as fh:
        fh.write(json.dumps({**keep, "at": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())}, ensure_ascii=False) + "\n")
    return {"ok": True}


MATERIALS = (("cv", "CV", "you"), ("portfolio", "Portfolio", "you"), ("linkedin", "LinkedIn", "you"), ("github", "GitHub", "you"),
             ("cofounder", "Co-founders", "company"), ("deck", "Pitch deck", "company"), ("demo", "Demo video", "company"))


def mine(home, project=""):
    """The user's own things and the facts read from them, or None: there is none yet. project: the folder of the form
    Aide is on; without it (or for one with nothing kept) the company part is the one kept last."""
    p = _read_json(ap.me_dir(home) / "program-profile.json", None)
    if not isinstance(p, dict) or not isinstance(p.get("you"), dict) or not isinstance(p.get("company"), dict):
        return None
    company = {k: v for k, v in p["company"].items() if isinstance(v, dict) and isinstance(v.get("items"), dict)}
    cwd = project if project in company else max(company, key=lambda k: str(company[k].get("at") or ""), default="")
    here = company.get(cwd, {})
    rows = []
    for mid, name, of in MATERIALS:
        m = (p["you"] if of == "you" else here.get("items", {})).get(mid)
        m = m if isinstance(m, dict) else {}
        gone = bool(isinstance(m.get("path"), str) and not os.path.exists(m["path"]))
        rows.append({"id": mid, "name": name, "of": of, "value": _text(m.get("value")) or "", "where": _text(m.get("where")) or "",
                     "note": _text(m.get("note")) or "", "found": str(m.get("found") or "")[:10], "url": _web(m.get("url")), "gone": gone})
    facts = [{k: _text(f.get(k)) or "" for k in ("id", "label", "answer", "quote", "from")} for f in _dicts(p.get("facts"))
             if not f.get("cwd") or f.get("cwd") == cwd]
    # the answers the user gave for forms (src/first-job-apply.ts), never the example's
    told = [{k: _text(r.get(k)) or "" for k in ("about", "q", "a", "day")} for r in _lines(shared(home) / "told.jsonl")]
    return {"cwd": cwd, "project": _text(here.get("name")) or "", "materials": rows, "facts": facts,
            "rules": [r for r in p.get("rules") or [] if isinstance(r, str)], "answers": list(reversed(told))}


def material(home, project=""):
    """The application material (me/application-material.json, written only by src/first-job-questions.ts): that of the
    project Aide is on, else the one changed last. None: there is none yet."""
    m = _read_json(ap.me_dir(home) / "application-material.json", {})
    m = m.get("projects") if isinstance(m, dict) else None
    entries = _dicts(list(m.values())) if isinstance(m, dict) else []
    mine_ = [e for e in entries if e.get("cwd") == project]
    best = max(mine_ or entries, key=lambda e: str(e.get("at") or ""), default=None)
    if not best:
        return None
    keys = ("id", "label", "question", "help", "answer", "source", "quote", "state", "common", "check", "skipped")
    return {**{k: str(best.get(k) or "") for k in ("cwd", "name", "product")}, "items": [{k: x.get(k) for k in keys} for x in _dicts(best.get("items"))]}


def answers(home):
    rows = [r for r in _lines(shared(home) / "answers.jsonl") if r.get("by") == "user" and r.get("q") and r.get("a")]
    return list(reversed(rows))  # newest first


def kept_answers(home):
    """The answers Aide prepared and keeps for the next form (me/program-answers.json), newest first."""
    k = _read_json(ap.me_dir(home) / "program-answers.json", {})
    sets = sorted(_dicts(k.get("sets")) if isinstance(k, dict) else [], key=lambda s: str(s.get("at") or ""), reverse=True)
    return [{"q": _text(a.get("label")) or "", "a": _text(a.get("answer")), "source": _text(a.get("source")) or "", "state": str(a.get("state") or ""), "check": bool(a.get("check"))}
            for s in sets for a in _dicts(s.get("answers")) if _text(a.get("answer"))]


def state(home, backlog=()):
    """What the page and the demo form read (GET /api/fundraising/state)."""
    prof = _read_json(shared(home) / "profile.json", {})
    prof = prof if isinstance(prof, dict) else {}
    short = _read_json(shared(home) / "shortlist.json", [])
    now = job(home)
    at = (now or {}).get("project")
    return {
        "mine": mine(home, at.get("cwd", "") if isinstance(at, dict) else ""),
        "material": material(home, at.get("cwd", "") if isinstance(at, dict) else ""),
        "kept": kept_answers(home),
        "example": bool(prof.get("example")),
        "profile": prof.get("rows") if isinstance(prof.get("rows"), list) else [],
        "rules": prof.get("rules") if isinstance(prof.get("rules"), list) else [],
        "answers": answers(home),
        "programs": [p for p in programs(home) if p.get("name") or p["id"] not in _real_ids()],
        "real": real_programs(home),
        "job": now,
        "statuses": list(STATUSES),
        "shortlist": short if isinstance(short, list) else [],
        "backlog": [i for i in backlog if i.get("project") == PROJECT],
    }


def set_status(home, pid, status, by="user"):
    """The status dropdown: one more line, only for a program already in the file and a known status."""
    pid, status = str(pid or "").strip(), str(status or "").strip()
    if status not in STATUSES:
        return {"ok": False, "error": f"unknown status: {status}"}
    path = shared(home) / "programs.jsonl"
    if pid not in _real_ids() and not any(str(r.get("id") or "").strip() == pid for r in _lines(path)):
        return {"ok": False, "error": f"no such program: {pid}"}
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as f:
        f.write(json.dumps({"at": int(time.time()), "by": by, "id": pid, "status": status}, ensure_ascii=False) + "\n")
    return {"ok": True, "id": pid, "status": status}


# ---------------------------------------------------------------- the example (all made up)

EXAMPLE_PROFILE = {
    "example": True,
    "rows": [
        {"id": "company", "label": "Company", "value": "Kilnbook: booking for pottery studios"},
        {"id": "url", "label": "Web address", "value": "kilnbook.example"},
        {"id": "country", "label": "Country", "value": "Portugal"},
        {"id": "founder", "label": "Founder", "value": "Lena Ortiz, ran a pottery studio for 4 years"},
        {"id": "problem", "label": "Problem", "value": "Lena lost 5 hours every Sunday matching bookings to kiln firings"},
        {"id": "research", "label": "Research", "value": "22 of the 30 studio owners she called did the same by hand"},
        {"id": "product", "label": "Product", "value": "Classes, open studio time, memberships and kiln firings in one calendar"},
        {"id": "progress", "label": "Progress", "value": "Live since June 2026"},
        {"id": "traction", "label": "Traction", "value": "46 paying studios, $3,630 a month"},
        {"id": "competitors", "label": "Competitors", "value": "Booking tools for gyms and salons. None of them track kilns."},
        {"id": "deck", "label": "Pitch deck", "value": "kilnbook-deck.pdf"},
        {"id": "video", "label": "Video", "value": "Empty: only Lena can record it", "empty": True},
    ],
    "rules": ["Never make things up. You press Submit."],
}

EXAMPLE_ANSWERS = [
    {"q": "Company name", "a": "Kilnbook", "program": "Northwind Accelerator (example)"},
    {"q": "What does your company do, in 50 characters?", "a": "Booking and kiln scheduling for pottery studios",
     "program": "Northwind Accelerator (example)"},
]

EXAMPLE_PROGRAMS = [
    {"id": "founder-program", "name": "Y Combinator (example)", "priority": 1, "status": "preparing", "fit": "eligible",
     "money": "Example terms", "url": "", "form_url": "", "deadline": "2027-02-10", "note": "A made-up application, not the real site."},
    {"id": "northwind", "name": "Northwind Accelerator (example)", "priority": 2, "status": "shortlisted", "fit": "maybe",
     "money": "EUR 80K for 6% (made up)", "url": "https://northwind.example", "deadline_note": "Rolling",
     "note": "Example program. Not a real program."},
]

EXAMPLE_SHORTLIST = [
    {"id": "example-ventures", "name": "Example Ventures", "check": "$100K-$500K", "stage": "Pre-seed", "note": "Made-up investor"},
    {"id": "demo-angels", "name": "Demo Angels", "check": "$25K-$100K", "stage": "Pre-seed", "note": "Made-up investor"},
]

PROJECT_JSON = {"name": "Program Apply", "name_en": "Program Apply", "aliases": ["program apply", "fundraising", "funding"], "roles": ["Applier", "Startup Coach"],
                "repos": [], "summary": "Example: apply for funding. Lena and her startup are made up.",
                "summary_en": "Example: apply for funding. Lena and her startup are made up.", "example": True,
                # what Memory lists under this project (cc/memview.py). What the user tells Aide for a form comes on top (src/first-job-apply.ts)
                "memory_files": [{"id": i, "path": f"shared/{p}", "where": "shared", "name_ko": n, "name_en": n, "who_ko": w, "who_en": w, "when_ko": t, "when_en": t, **more} for i, p, n, w, t, more in (
                    ("profile", "profile.json", "Example: profile and rules", "Program Apply", "Shown on its page", {}),
                    ("answers", "answers.jsonl", "Example: confirmed answers", "Program Apply", "Shown on its page", {"columns": [["q", "Question", "Question"], ["a", "Answer", "Answer"], ["program", "Program", "Program"]]}),
                    ("programs", "programs.jsonl", "Example: your list of programs", "Program Apply", "Shown on its page", {"columns": [["name", "Program", "Program"], ["status", "Status", "Status"], ["deadline", "Deadline", "Deadline"]]}),
                    ("shortlist", "shortlist.json", "Example: investors", "Program Apply", "Shown on its page", {}))]}


def _put(path, text):
    """Write a file only if it is not there. True when written."""
    path = Path(path)
    if path.exists():
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text)
    tmp.replace(path)
    return True


def seed(home, data=None):
    """Put the example project into a home that has none. Returns what it wrote (empty when it did nothing).
    data: the Command Center data folder that holds backlog.json (default: <home>/command-center, the installer's)."""
    home = Path(home).expanduser()
    sh = shared(home)
    marker = sh / "seeded.json"
    if marker.exists():
        return []
    wrote = []
    now = int(time.time())

    def j(o):
        return json.dumps(o, ensure_ascii=False, indent=2) + "\n"

    def jl(rows):
        return "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)

    files = [
        (home / "projects" / PROJECT / "project.json", j(PROJECT_JSON)),
        (sh / "profile.json", j(EXAMPLE_PROFILE)),
        (sh / "answers.jsonl", jl({"at": now, "by": "user", **a} for a in EXAMPLE_ANSWERS)),
        (sh / "programs.jsonl", jl({"at": now, "by": "seed", **p} for p in EXAMPLE_PROGRAMS)),
        (sh / "shortlist.json", j(EXAMPLE_SHORTLIST)),
    ]
    for path, text in files:
        if _put(path, text):
            wrote.append(str(path.relative_to(home)))
    # the project's backlog: the board's own store, added once
    from cc.backlog import BacklogStore
    folder = Path(data).expanduser() if data else home / "command-center"
    store = BacklogStore(folder / "backlog.json")
    if not any(i.get("project") == PROJECT and i.get("title") == BACKLOG_TITLE for i in store.list()):
        store.add(BACKLOG_TITLE, "user", PROJECT)
        wrote.append("backlog: " + BACKLOG_TITLE)
    _put(marker, j({"at": now, "note": "The Program Apply example was seeded once; seeding again does nothing."}))
    return wrote


def sample():
    """What the walk's form and Memory page are filled from: the made-up startup, from this file. Nothing is read or written."""
    return {"example": True, "profile": EXAMPLE_PROFILE["rows"], "rules": EXAMPLE_PROFILE["rules"],
            "answers": [{"by": "user", **a} for a in EXAMPLE_ANSWERS]}


SEEDED = {"project.json", "shared/profile.json", "shared/answers.jsonl", "shared/programs.jsonl", "shared/shortlist.json", "shared/seeded.json"}


def _untouched(home, store):
    """True only when nothing shows the user ever put something of their own in the seeded example."""
    proj, sh = home / "projects" / PROJECT, shared(home)
    at = _read_json(sh / "seeded.json", {}).get("at")
    if not isinstance(at, int):
        return False
    for f in proj.rglob("*"):
        if not f.is_file() or f.name == ".DS_Store":
            continue
        # a file of its own, or one changed after the seed wrote it
        if f.relative_to(proj).as_posix() not in SEEDED or f.stat().st_mtime > at + 60:
            return False
    if any(r.get("by") != "seed" for r in _lines(sh / "programs.jsonl")):
        return False
    if any((ap.me_dir(home) / n).exists() for n in ("program-profile.json", "program-answers.json", "application-material.json")):
        return False
    if any(r.get("pack") == PROJECT for p in (ap.journal(home), home / "tasks.jsonl") for r in _lines(p)):
        return False
    return all(i.get("title") == BACKLOG_TITLE and not i.get("done") for i in store.list() if i.get("project") == PROJECT)


def retire(home, data=None):
    """An older install added the example project. Never used: move it (and its one backlog line) to <home>/hidden, so no
    page lists it. Nothing is deleted. True when it was moved."""
    from cc.backlog import BacklogStore
    home = Path(home).expanduser()
    store = BacklogStore((Path(data).expanduser() if data else home / "command-center") / "backlog.json")
    proj, away = home / "projects" / PROJECT, home / "hidden" / PROJECT
    if away.exists() or not _untouched(home, store):
        return False
    away.parent.mkdir(parents=True, exist_ok=True)
    proj.rename(away)
    lines = [i for i in store.list() if i.get("project") == PROJECT]
    if lines:
        (away / "backlog.json").write_text(json.dumps(lines, ensure_ascii=False, indent=2) + "\n")
        for i in lines:
            store.remove(i["id"])
    return True


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python3 -m cc.fundraising")
    sub = parser.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("seed", help="put the example project (Program Apply) into an Aide home that has none")
    s.add_argument("--home", default=os.environ.get("AIDE_HOME") or "~/.aide")
    s.add_argument("--data", default=None, help="Command Center data folder with backlog.json (default: <home>/command-center)")
    r = sub.add_parser("retire", help="put aside the example project an older install added, if nobody used it")
    r.add_argument("--home", default=os.environ.get("AIDE_HOME") or "~/.aide")
    r.add_argument("--data", default=None)
    a = parser.parse_args(argv)
    if a.cmd == "retire":
        if retire(a.home, a.data):
            print("The unused example project of an earlier Aide was put aside (nothing was deleted).")
        return 0
    wrote = seed(a.home, a.data)
    print("seeded: " + ", ".join(wrote) if wrote else "nothing to do: Program Apply is already in this home")
    return 0


if __name__ == "__main__":
    sys.exit(main())
