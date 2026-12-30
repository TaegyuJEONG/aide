"""The user's own projects, for their tabs in Command Center (cc/project-tab.js): Agents, Memory, Skills.

Two kinds, both read from <aide home>/projects/<id>/project.json:
  "claude-code"  a folder the user works on with Claude Code (aide src/user-projects.ts). Its agents are the workers saved
                 there, its memory is Claude Code's own memory files of that folder (read only) and what Aide keeps.
  "aide-tab"     something made on top of Aide (aide src/first-job-build.ts): a tab of its own, agents, memory, skills.

Read only. A folder switched off is not listed and not read. Nothing here runs anything.
"""
import json
import re
from pathlib import Path

from .aide import ap
from . import firstrun

CAN_CHANGE = "Can change files in this project. Nothing is sent or published without your yes."
ONLY_READS = "Only reads. Changes nothing."
# the three every project starts with, when an entry has only their names (aide src/first-job-agents.ts KIT)
KIT = {"Coder": "change", "Designer": "change", "QA": "read"}
KINDS = ("claude-code", "aide-tab")
KOREAN = "Its description is written in Korean."
FROM = "From this project's own folder, made for Claude Code"


def _read(p: Path, fallback):
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return fallback


def _text(p: Path, limit=20000) -> str:
    try:
        return p.read_text(errors="replace")[:limit]
    except OSError:
        return ""


def _short(s, n=220) -> str:
    s = re.sub(r"\s+", " ", str(s or "")).strip()
    return s if len(s) <= n else s[:n].rsplit(" ", 1)[0] + "..."


def _front(text: str):
    """(frontmatter fields, the rest)"""
    m = re.match(r"---\n(.*?)\n---\n?", text, re.S)
    meta = {}
    # a long value written on the lines under its key ("description: >") is joined into one
    head = re.sub(r"(?m)^(\w[\w-]*:)[ \t]*[>|][+-]?[ \t]*\n((?:[ \t]+.*(?:\n|$)|[ \t]*\n)+)", lambda x: x[1] + " " + " ".join(x[2].split()) + "\n", m.group(1)) if m else ""
    for line in head.splitlines():
        k, _, v = line.partition(":")
        if v.strip():
            meta.setdefault(k.strip(), v.strip().strip("\"'"))
    return meta, text[m.end():] if m else text


def _off(h: Path, cwd: str) -> bool:
    d = _read(firstrun.choices_file(h), {})
    for p in (d.get("projects") or []) if isinstance(d, dict) else []:
        if p.get("on", True) is False and p.get("cwd") and (cwd == p["cwd"] or cwd.startswith(p["cwd"].rstrip("/") + "/")):
            return True
    return False


def _inside(f: Path, root: Path) -> bool:
    try:
        return root.resolve() in f.resolve().parents
    except OSError:
        return False


def claude_memory(cwd: str) -> list:
    """Claude Code's memory files of one folder, titles and short text. Its index (MEMORY.md) is not a memory."""
    d = Path.home() / ".claude" / "projects" / re.sub(r"[^A-Za-z0-9]", "-", cwd) / "memory"
    out = []
    for f in sorted(d.glob("*.md")) if d.is_dir() else []:
        if f.name == "MEMORY.md" or not _inside(f, d):
            continue
        meta, body = _front(_text(f))
        lines = [x.strip() for x in body.splitlines() if x.strip()]
        head = lines[0].lstrip("# ").strip() if lines and lines[0].startswith("#") else ""
        title = head or str(meta.get("name") or f.stem).replace("-", " ").replace("_", " ").strip()
        text = meta.get("description") or next((x for x in lines if not x.startswith("#")), "")
        out.append({"title": _short(title[:1].upper() + title[1:], 90), "text": _short(text)})
    return out[:40]


def skills_of(cwd: str) -> list:
    """The skills saved in the project itself (.claude/skills/<name>/SKILL.md). Its description is written for Claude (when to use
    it, the words that start it), so a person gets a plain name and the first sentence. does_en: the line on an English page, which
    says so when the description is in Korean; the user's own words are never translated here."""
    root, out = Path(cwd) / ".claude" / "skills", []
    for d in sorted(root.iterdir()) if root.is_dir() else []:
        f = d / "SKILL.md"
        if not f.is_file() or not _inside(f, Path(cwd)):
            continue
        meta, _ = _front(_text(f, 4000))
        name = re.sub(r"[-_]+", " ", str(meta.get("name") or d.name)).strip()
        does = _short(re.split(r"(?<=[.!?])\s", str(meta.get("description") or "").strip())[0], 180)
        out.append({"name": _short(name[:1].upper() + name[1:], 60), "does": does, "does_en": KOREAN if re.search(r"[가-힣]", does) else does, "from": FROM})
    return out[:40]


def card_skills(h: Path, service: str) -> list:
    """The skills Aide saved for one project's tabs (<aide home>/skills/<name>/card.json)."""
    root, out = h / "skills", []
    for d in sorted(root.iterdir()) if root.is_dir() else []:
        s = _read(d / "card.json", None)
        if isinstance(s, dict) and s.get("service") == service and s.get("name"):
            out.append({"name": _short(s["name"], 60), "does": "Say it, then your words: a new card goes on the tab.", "from": "Saved by Aide"})
    return out


def agents_of(meta: dict) -> list:
    workers = meta.get("workers") if isinstance(meta.get("workers"), dict) else {}
    if meta.get("made_from") == "aide-tab":
        cards = meta.get("role_cards") or {}
        return [{"name": n, "does": _short(cards.get(n)), "may": ONLY_READS if KIT.get(n) == "read" else CAN_CHANGE, "why": ""} for n in meta.get("roles") or []]
    rows = [(n, w) for n, w in workers.items() if n not in ("Builder", "Reader")]  # the two every folder has are not the user's agents
    return [{"name": n, "does": _short(w.get("job")), "may": CAN_CHANGE if w.get("access") == "change" else ONLY_READS, "why": _short(w.get("why"))}
            for n, w in rows if isinstance(w, dict)]


def _did(h: Path, cwd: str) -> list:
    """What was done in this folder with Aide, newest first (me/journal.jsonl)."""
    out = []
    for line in reversed(_text(ap.journal(h), 2_000_000).splitlines()):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if isinstance(r, dict) and r.get("cwd") == cwd and r.get("did"):
            out.append({"title": _short(r.get("asked") or r.get("title") or "A request", 90), "text": _short(r["did"])})
            if len(out) == 8:
                break
    return out


def projects(h: Path) -> list:
    out = []
    for pid in ap.pack_ids(h):
        meta = _read(ap.project_file(pid, h), None)
        if not isinstance(meta, dict) or meta.get("made_from") not in KINDS:
            continue
        kept = (ap.load_pack(pid, h) or {}).get("memories") or []
        learned = [{"title": "Remembered", "text": _short(m.get("text"))} for m in kept if isinstance(m, dict) and m.get("text")]
        row = {"id": pid, "name": str(meta.get("name") or pid), "agents": agents_of(meta)}
        if meta["made_from"] == "claude-code":
            cwd = next((r for r in meta.get("repos") or [] if isinstance(r, str)), "")
            if not cwd or _off(h, cwd) or not Path(cwd).is_dir():
                continue
            row.update(kind="folder", cwd=cwd, claude=claude_memory(cwd), learned=learned + _did(h, cwd), skills=skills_of(cwd))
        else:
            if not (h / "services" / pid / "service.json").is_file():
                continue
            row.update(kind="tab", claude=[], learned=learned, skills=card_skills(h, pid))
        out.append(row)
    return out
