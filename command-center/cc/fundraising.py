"""Fundraising: the built-in example project (programs, shortlist, application material).

Everything lives in the Aide home, in projects/fundraising/shared/ (AIDE_HOME, normally ~/.aide):

  profile.json     {"example": bool, "rows": [{"id", "label", "value", "empty"?}], "rules": ["..."]}   Profile & rules
  answers.jsonl    one {"at", "by": "user", "q", "a", "program"} a line: answers the user confirmed
  programs.jsonl   append-only, one line per change: {"at", "by", "id", "name", "priority", "status", ...};
                   for each program the latest value of each field wins. Only the status dropdown writes it.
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
import json
import os
import sys
import time
from pathlib import Path

PROJECT = "fundraising"
STATUSES = ("shortlisted", "preparing", "submitted", "waiting", "rejected")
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


def answers(home):
    rows = [r for r in _lines(shared(home) / "answers.jsonl") if r.get("by") == "user" and r.get("q") and r.get("a")]
    return list(reversed(rows))  # newest first


def state(home, backlog=()):
    """What the page and the demo form read (GET /api/fundraising/state)."""
    prof = _read_json(shared(home) / "profile.json", {})
    prof = prof if isinstance(prof, dict) else {}
    short = _read_json(shared(home) / "shortlist.json", [])
    return {
        "example": bool(prof.get("example")),
        "profile": prof.get("rows") if isinstance(prof.get("rows"), list) else [],
        "rules": prof.get("rules") if isinstance(prof.get("rules"), list) else [],
        "answers": answers(home),
        "programs": programs(home),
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
    if not any(str(r.get("id") or "").strip() == pid for r in _lines(path)):
        return {"ok": False, "error": f"no such program: {pid}"}
    with path.open("a") as f:
        f.write(json.dumps({"at": int(time.time()), "by": by, "id": pid, "status": status}, ensure_ascii=False) + "\n")
    return {"ok": True, "id": pid, "status": status}


# ---------------------------------------------------------------- the example (all made up)

EXAMPLE_PROFILE = {
    "example": True,
    "rows": [
        {"id": "company", "label": "Company", "value": "Kilnbook: booking for pottery studios"},
        {"id": "url", "label": "Web address", "value": "kilnbook.example"},
        {"id": "founder", "label": "Founder", "value": "Lena Ortiz, ran a pottery studio for 4 years"},
        {"id": "problem", "label": "Problem", "value": "Lena lost 5 hours every Sunday matching bookings to kiln firings"},
        {"id": "research", "label": "Research", "value": "22 of the 30 studio owners she called did the same by hand"},
        {"id": "product", "label": "Product", "value": "Classes, open studio time, memberships and kiln firings in one calendar"},
        {"id": "progress", "label": "Progress", "value": "Live since June 2026"},
        {"id": "traction", "label": "Traction", "value": "46 paying studios, $3,630 a month"},
        {"id": "competitors", "label": "Competitors", "value": "Booking tools for gyms and salons. None of them track kilns."},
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
    {"id": "founder-program", "name": "Founder Program (example)", "priority": 1, "status": "preparing", "fit": "eligible",
     "money": "$125K for 7% (made up)", "url": "https://founder-program.example",
     "form_url": "/demo/apply?step=apply", "deadline": "2027-02-10", "note": "Example program with a YC-style form. Not a real program."},
    {"id": "northwind", "name": "Northwind Accelerator (example)", "priority": 2, "status": "shortlisted", "fit": "maybe",
     "money": "EUR 80K for 6% (made up)", "url": "https://northwind.example", "deadline_note": "Rolling",
     "note": "Example program. Not a real program."},
]

EXAMPLE_SHORTLIST = [
    {"id": "example-ventures", "name": "Example Ventures", "check": "$100K-$500K", "stage": "Pre-seed", "note": "Made-up investor"},
    {"id": "demo-angels", "name": "Demo Angels", "check": "$25K-$100K", "stage": "Pre-seed", "note": "Made-up investor"},
]

PROJECT_JSON = {"name": "Fundraising", "name_en": "Fundraising", "aliases": ["fundraising", "funding"], "roles": ["Coach"],
                "repos": [], "summary": "Built-in example: apply for funding. Lena and her startup are made up.",
                "summary_en": "Built-in example: apply for funding. Lena and her startup are made up.", "example": True}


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
    _put(marker, j({"at": now, "note": "The Fundraising example was seeded once; seeding again does nothing."}))
    return wrote


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python3 -m cc.fundraising")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("seed", help="put the example Fundraising project into an Aide home that has none")
    s.add_argument("--home", default=os.environ.get("AIDE_HOME") or "~/.aide")
    s.add_argument("--data", default=None, help="Command Center data folder with backlog.json (default: <home>/command-center)")
    a = ap.parse_args(argv)
    wrote = seed(a.home, a.data)
    print("seeded: " + ", ".join(wrote) if wrote else "nothing to do: Fundraising is already in this home")
    return 0


if __name__ == "__main__":
    sys.exit(main())
