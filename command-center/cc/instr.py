"""Suggestions from Claude Code instructions: accept · discard (2026-12-09, aide docs/spec/15-instr-import.md).

Aide (aide src/instr-sources.ts) has Opus pick lines from the changed paragraphs of CLAUDE.md and AGENTS.md and piles them up
as suggestions in ~/.aide/me/instr-proposals.json. This module shows that list, and when the user presses 'Accept', writes the
line into that drawer (aidepaths.save_pack assigns the number).
Since the user is the one accepting it, it does not pass through the memory gate again (same as editing by hand).
A line brought over carries its source (from: file, paragraph fingerprint). A line the user has edited by hand on the Aide side
has its source removed (cc/aide.py drawer_edit), so an edit or delete suggestion arising from a change in the original does not
touch that line and is closed as 'left as is'.
"""
from datetime import date, datetime, timezone
from pathlib import Path

from cc import aide
from cc.lang import L

ap = aide.ap
KIND = {"add": ("더하기", "Add"), "update": ("고치기", "Change"), "delete": ("지우기", "Delete")}


def _home(home=None) -> Path:
    return home or aide.aide_home()[0]


def load(home=None) -> list:
    rows = ap._read(ap.instr_proposals(_home(home)), [])
    return rows if isinstance(rows, list) else []


def _short(path: str) -> str:
    return str(path).replace(str(Path.home()), "~", 1)


def _where(path: str) -> str:
    """Which repository's instructions these are (empty string for the global ~/.claude/CLAUDE.md)."""
    f = Path(str(path))
    if f == Path.home() / ".claude" / "CLAUDE.md":
        return ""
    return (f.parent.parent if f.parent.name == ".claude" else f.parent).name


def view(home=None) -> dict:
    """Open suggestions (oldest first) and a few recently decided ones."""
    keys = ("id", "kind", "pack", "packName", "line", "before", "why", "unitText", "status", "at", "decidedAt")
    shown = lambda r: {**{k: r.get(k) for k in keys}, "file": _short(r.get("file", "")), "fileName": Path(str(r.get("file", ""))).name,
                       "repo": _where(r.get("file", ""))}
    rows = load(home)
    done = [shown(r) for r in rows if r.get("status") in ("taken", "dropped", "kept")][-5:]
    return {"open": [shown(r) for r in rows if r.get("status") == "open"], "recent": list(reversed(done))}


def open_count(home=None) -> int:
    return sum(1 for r in load(home) if r.get("status") == "open")


def _find_line(target: str, home):
    """Find a line by its number (id): (pack id, pack, the line's position) or None. Also finds lines that have been moved."""
    for pid in ap.pack_ids(home):
        p = ap.load_pack(pid, home) or {}
        for i, m in enumerate(p.get("memories") or []):
            if m.get("id") == target:
                return pid, p, i
    return None


def decide(body: dict, home=None) -> dict:
    """{id, take: true|false} → if accepted, write it into the drawer; if discarded, close it. Returns the resulting status."""
    home = _home(home)
    rows = load(home)
    hit = next((r for r in rows if r.get("id") == body.get("id")), None)
    if hit is None:
        raise KeyError("no such proposal")
    if hit.get("status") != "open":
        return {"status": hit.get("status"), "view": view(home)}
    status = "dropped"
    if body.get("take"):
        status = _take(hit, home)
    hit["status"], hit["decidedAt"] = status, datetime.now(timezone.utc).isoformat()
    ap._write(ap.instr_proposals(home), rows)
    return {"status": status, "view": view(home)}


def _take(r: dict, home) -> str:
    src = {"file": r.get("file", ""), "h": r.get("h", "")}
    if r.get("kind") == "add":
        pid = str(r.get("pack") or "me").lower()
        p = ap.load_pack(pid, home) or ({"name": "me", "memories": []} if pid == "me" else None)
        if p is None:
            return "gone"
        if not any(m.get("text") == r.get("line") for m in p.get("memories") or []):
            p.setdefault("memories", []).append({"text": r["line"], "at": date.today().isoformat(), "source": L("Claude Code 지침", "Your rules for Claude Code"), "from": src})
            ap.save_pack(pid, p, home)
        return "taken"
    found = _find_line(str(r.get("target") or ""), home)
    if found is None:
        return "gone"
    pid, p, i = found
    m = p["memories"][i]
    if not m.get("from"):
        return "kept"  # A hand-edited line: it belongs to Aide, so it does not follow the original
    if r.get("kind") == "update":
        m.update({"text": r["line"], "at": date.today().isoformat(), "from": src})
    else:
        p["memories"].pop(i)
    ap.save_pack(pid, p, home)
    return "taken"
