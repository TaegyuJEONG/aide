"""What the memory map's side panel reads (2026-12-07): the places behind each card, read-only.

Only these places, and only by names this module listed itself: nothing from the request is ever joined into a path.

    automem   ~/.claude/projects/<folder>/memory/*.md        Claude Code's auto memory
    session   ~/.claude/projects/<main folder>/<id>.jsonl    Claude Code's records of Aide's sessions still on disk
    past      <aide home>/me/sessions/<day-id>/*.jsonl       the copies of closed work
    agents    <aide home>/plugins/<pack>/agents/<role>.md    the subagent files Aide writes
    docs      ~/.claude/CLAUDE.md, project repos' CLAUDE.md and AGENTS.md
    settings  ~/.claude/settings.json                        secret values masked
    project   <aide home>/projects/<id>/…, and the files its list names outside it (D54): a project's own files

view("use"): the words of the Usage view (cc/memuse.py). view("peek", memory, moment): what one cell of it holds (cc/mempeek.py).
view(kind, a, b): no a → the list; a (and b) → one item of that list. An id that is not on the list raises KeyError.
Aide's own shelves (me, shared, role, journal) come from /api/aide/memory, which can edit them.
"""
import json
import os
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from cc import agents, aide, instr, memmap, mempeek, memuse

ap = aide.ap
HIDDEN = "•••"
SHOWN = 200  # entries of a conversation, the newest

_SECRET_KEY = re.compile(r"key|token|secret|passw|passwd|auth|cookie|credential|bearer|li_at", re.I)
_SECRET_TEXT = re.compile(
    r"(sk-ant-[\w-]{8,}|\bsk-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{16,}|\bgithub_pat_\w{20,}|\bAIza[\w-]{30,}"
    r"|\bxox[baprs]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}|\bAQED[\w-]{30,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}"
    r"|(?<=Bearer )[\w.~+/=-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z))")
_ASSIGNED = re.compile(r"((?:api[_-]?key|token|secret|password|passwd|li_at|credential)\w*[\"']?\s*[=:]\s*[\"']?)([^\s\"',;&]{6,})", re.I)


def scrub(text: str) -> str:
    """Anything that looks like a key, a token or a password becomes •••."""
    return _ASSIGNED.sub(lambda m: m.group(1) + HIDDEN, _SECRET_TEXT.sub(HIDDEN, str(text)))


def mask(value, key="", inside=False):
    """A settings file with its secret values hidden: any value under a secret-sounding key, everything under env and
    headers, and token-shaped text anywhere."""
    inside = inside or key in ("env", "headers") or bool(_SECRET_KEY.search(key))
    if isinstance(value, dict):
        return {k: mask(v, k, inside) for k, v in value.items()}
    if isinstance(value, list):
        return [mask(v, key, inside) for v in value]
    if isinstance(value, str):
        return HIDDEN if inside else scrub(value)
    return HIDDEN if inside and isinstance(value, (int, float)) and not isinstance(value, bool) else value


def _short(p) -> str:
    return str(p).replace(str(Path.home()), "~", 1)


def _at(p) -> str:
    try:
        return datetime.fromtimestamp(p.stat().st_mtime, timezone.utc).isoformat()
    except OSError:
        return ""


def _inside(f: Path, folder: Path) -> bool:
    """A file that really sits in this folder: a link that points elsewhere is not read."""
    try:
        return f.is_file() and f.resolve().is_relative_to(folder.resolve())
    except OSError:
        return False


def _read(f: Path, cap=200_000) -> str:
    with open(f, encoding="utf-8", errors="replace") as fh:
        return scrub(fh.read(cap))


def _pick(rows, a):
    row = next((r for r in rows if r["id"] == a), None)
    if not row:
        raise KeyError(a)
    return row


def _projects_dir() -> Path:
    return Path.home() / ".claude" / "projects"


def _talk(f: Path):
    """A conversation file as lines to read: who said what, one line per tool. Pictures and tool results are left out."""
    t = aide.entries(f, SHOWN)
    return {"entries": [dict(e, text=scrub(e["text"])) for e in t["entries"]], "total": t.get("total", 0)}


# ------------------------------------------------------------------------------------------------ Claude Code's auto memory

def _mem_folders():
    root = _projects_dir()
    out = []
    for d in sorted(root.iterdir()) if root.is_dir() else []:
        m = d / "memory"
        files = [f for f in sorted(m.glob("*.md")) if _inside(f, m)] if m.is_dir() else []
        if not files:
            continue
        cwd = aide._claude_cwd(d)
        scratch = re.search(r"scratch-workspaces.*scratch-(\d{4}-\d{2}-\d{2})", cwd or d.name)
        out.append({"id": d.name, "name": (cwd.rstrip("/").split("/")[-1] if cwd else d.name), "scratch": scratch.group(1) if scratch else "",
                    "main": d.name == memmap.slug(memmap.main_cwd()), "path": _short(m),
                    "count": sum(f.name != "MEMORY.md" for f in files), "_files": files})
    out.sort(key=lambda x: (not x["main"], bool(x["scratch"]), -x["count"]))
    return out


def _automem(a, b):
    folders = _mem_folders()
    if not a:
        return {"items": [{k: v for k, v in x.items() if k != "_files"} for x in folders], "path": _short(_projects_dir()) + "/<…>/memory"}
    folder = _pick(folders, a)
    files = []
    for f in folder["_files"]:
        meta = aide._front(_read(f, 4000))
        files.append({"id": f.name, "title": "MEMORY.md" if f.name == "MEMORY.md" else meta.get("name") or f.stem,
                      "desc": meta.get("description", ""), "index": f.name == "MEMORY.md", "_file": f})
    files.sort(key=lambda x: (not x["index"], x["title"].lower()))
    if not b:
        return {"name": folder["name"], "path": folder["path"], "items": [{k: v for k, v in x.items() if k != "_file"} for x in files]}
    row = _pick(files, b)
    return {"title": row["title"], "path": _short(row["_file"]), "text": _read(row["_file"])}


# ------------------------------------------------------------------------------------------------ session records still on disk

def _by_aide(f: Path) -> bool:
    """Written by Claude Code under Aide (aide src/cc/photos.ts isAide): the user's own sessions are not listed."""
    try:
        with open(f, "rb") as fh:
            m = re.search(rb'"entrypoint":"([^"]*)"', fh.read(2_000_000))
        return bool(m and m.group(1) == b"aide")
    except OSError:
        return False


def _sessions():
    home, _ = aide.aide_home()
    folder = _projects_dir() / memmap.slug(memmap.main_cwd())
    state = aide._read_json(home / "work" / "cc-session.json", {})
    out = []
    for f in folder.glob("*.jsonl") if folder.is_dir() else []:
        if not aide._UUID.match(f.stem) or not _inside(f, folder) or not _by_aide(f):
            continue
        subs = folder / f.stem / "subagents"
        out.append({"id": f.stem, "open": f.stem == state.get("id"), "at": _at(f), "kb": round(f.stat().st_size / 1024),
                    "roles": len(list(subs.glob("agent-*.jsonl"))) if subs.is_dir() else 0, "_file": f})
    out.sort(key=lambda x: (not x["open"], x["at"] and -datetime.fromisoformat(x["at"]).timestamp()))
    return folder, out


def _session(a, b):
    folder, rows = _sessions()
    if not a:
        return {"items": [{k: v for k, v in x.items() if k != "_file"} for x in rows], "path": _short(folder)}
    row = _pick(rows, a)
    return {"path": _short(row["_file"]), **_talk(row["_file"])}


# ------------------------------------------------------------------------------------------------ the copies of closed work

def _past(a, b):
    home, _ = aide.aide_home()
    root = ap.sessions_dir(home)
    dirs = [d for d in (root.iterdir() if root.is_dir() else []) if d.is_dir() and not d.is_symlink() and _inside(d / "main.jsonl", d)]
    dirs.sort(key=lambda d: (d / "main.jsonl").stat().st_mtime, reverse=True)
    if not a:
        titles = {}
        jf = ap.journal(home)
        for line in jf.read_text(errors="replace").splitlines() if jf.is_file() else []:
            try:
                e = json.loads(line)
            except ValueError:
                continue
            s = str(e.get("session") or "").rstrip("/").split("/")[-1]
            if s:
                titles[s] = str(e.get("text") or "")
        return {"items": [{"id": d.name, "title": scrub(titles.get(d.name, ""))[:200], "at": _at(d / "main.jsonl")} for d in dirs],
                "path": _short(root)}
    d = next((x for x in dirs if x.name == a), None)
    if not d:
        raise KeyError(a)
    roles = sorted((f for f in (d / "roles").glob("*.jsonl") if _inside(f, d)), key=lambda f: int((re.match(r"\d+", f.name) or [0])[0])) if (d / "roles").is_dir() else []
    if not b:
        return {"path": _short(d), "roles": [{"id": f.name, "title": re.sub(r"^\d+-", "", f.stem)} for f in roles], **_talk(d / "main.jsonl")}
    f = next((x for x in roles if x.name == b), None)
    if not f:
        raise KeyError(b)
    return {"path": _short(f), **_talk(f)}


# ------------------------------------------------------------------------------------------------ roles, instructions, settings

# The headings aide src/cc/prompts.ts ROLE_RULES and src/cc/packs.ts ccMemoryBlock write
_RULES = ("\n\n아래는 에이드의 모든 역할이 같이 받는 규칙이야.", "\n\nAide's rules for every role follow, in Korean.")
_INDEX = "\n\n[이 프로젝트의 Claude Code 기억] "


def _parts(text: str):
    """A role file cut where the code that writes it joins it: its own (with its project card and 'Me'), Aide's common rules
    (put after every role's file since 2026-12-07, D47), and the auto memory index. Nothing is rewritten."""
    front, body = "", text
    m = re.match(r"---\n[\s\S]*?\n---\n", text)
    if m:
        front, body = m.group(0), text[m.end():]
    index, rules = "", ""
    i = body.rfind(_INDEX)
    if i >= 0:
        body, index = body[:i], body[i:]
    j = max(body.rfind(h) for h in _RULES)
    if j >= 0:
        body, rules = body[:j], body[j:]
    parts = [("own", front + "\n" + body.strip()), ("rules", rules), ("index", index)]
    return [{"id": k, "text": v.strip()} for k, v in parts if v.strip()]


# The headings inside the common rules, by how each begins. One not listed here is shown as it is written.
_RULE_HEADS = [
    {"head": "[Aide common rules]", "ko": "언제나", "en": "Always"},
    {"head": "Looking at the screen", "ko": "화면 보기", "en": "Looking at the screen"},
    {"head": "Ladder", "ko": "웹과 앱에서 일하기", "en": "Working on websites and apps"},
    {"head": "How you work", "ko": "일하는 법", "en": "How they work"},
    {"head": "Final report", "ko": "끝 보고", "en": "The report at the end"},
]


def _agent_texts(home):
    """Every agent's file as Aide last built it, by the name to show (the role, with its project when two projects share the role),
    and the projects whose agents are given rules of their own (aide src/project-work.ts workerCard)."""
    rows = [(a["project"], a["role"], agents._file(home, key)) for key, a in agents.known(home).items()]
    rows = [(p, r, _read(f, 2_000_000)) for p, r, f in rows if f.is_file()]
    apart = sorted({p for p, _, t in rows if _RULE_HEADS[0]["head"] not in t})
    rows = [x for x in rows if _RULE_HEADS[0]["head"] in x[2]]
    names = [r for _, r, _ in rows]
    return {(r if names.count(r) == 1 else f"{p} {r}"): t for p, r, t in rows}, apart


def _rule_groups(text, given):
    """The common rules by heading, one rule a line. not: the agents whose file leaves that rule out. A rule in nobody's file was
    changed after Aide built them, so nothing is said about it."""
    out = []
    for line in text.split("\n"):
        if line.startswith("- "):
            if not out:
                out.append({"title_ko": _RULE_HEADS[0]["ko"], "title_en": _RULE_HEADS[0]["en"], "items": []})
            without = [n for n, t in given.items() if scrub(line) not in t]
            out[-1]["items"].append({"text": line[2:], "not": without if len(without) < len(given) else []})
        elif line.strip():
            known = next((h for h in _RULE_HEADS if line.startswith(h["head"])), {"ko": line, "en": line})
            out.append({"title_ko": known["ko"], "title_en": known["en"], "items": []})
    return [g for g in out if g["items"]]


def _rules(a, b):
    """Aide's common rules, as every role gets them (aide src/cc/prompts.ts COMMON and the rest of ROLE_RULES), read by
    importing that file: the same text the main and every role are given. Read only: they change in code."""
    out = {"path": _short(memmap._prompts_ts()), "text": ""}
    try:
        t = memmap._run_prompts(text=True).get("rules", "")
        out["text"] = t.split("\n\n", 1)[1] if "\n\n" in t else t  # without the line that tells a role its own wins
        given, out["apart"] = _agent_texts(aide.aide_home()[0])
        out["groups"] = _rule_groups(out["text"], given)
    except (OSError, subprocess.TimeoutExpired, ValueError, IndexError):
        out["error"] = "unreadable"
    return out


def _agents(a, b):
    home, _ = aide.aide_home()
    root = home / "plugins"
    rows = [{"id": f"{f.parent.parent.name}:{f.stem}", "pack": f.parent.parent.name, "role": f.stem, "_file": f}
            for f in sorted(root.glob("*/agents/*.md")) if _inside(f, root)] if root.is_dir() else []
    if not a:
        return {"items": [{k: v for k, v in x.items() if k != "_file"} for x in rows], "path": _short(root)}
    row = _pick(rows, a)
    return {"title": row["id"], "path": _short(row["_file"]), "parts": _parts(_read(row["_file"]))}


def _doc_rows():
    home, _ = aide.aide_home()
    rows = []
    user = Path.home() / ".claude" / "CLAUDE.md"
    # the every-repo file is listed even before it exists: the map is where it is made (it was the old "All work" tab)
    if _inside(user, user.parent) or not user.exists():
        rows.append({"id": "user", "title": "CLAUDE.md", "where": "~/.claude", "_file": user, "missing": not user.exists()})
    repos = [Path(os.path.expanduser(r)) for pid in ap.pack_ids(home) for r in (ap.load_pack(pid, home) or {}).get("repos", [])]
    for repo in dict.fromkeys(repos):
        for name in ("CLAUDE.md", "AGENTS.md"):
            f = repo / name
            if _inside(f, repo):
                rows.append({"id": f"{memmap.slug(repo)}:{name}", "title": name, "where": repo.name, "_file": f})
    return rows


def _docs(a, b):
    rows = _doc_rows()
    if not a:
        # At the very top: suggestions from the Claude Code instructions (accept · discard, cc/instr.py)
        return {"items": [{**{k: v for k, v in x.items() if k != "_file"}, "path": _short(x["_file"])} for x in rows], "proposals": instr.view()}
    row = _pick(rows, a)
    return {"title": f"{row['where']} · {row['title']}", "path": _short(row["_file"]), "missing": bool(row.get("missing")),
            "text": "" if row.get("missing") else _read(row["_file"])}


def _settings(a, b):
    f = Path.home() / ".claude" / "settings.json"
    out = {"path": _short(f), "text": ""}
    if _inside(f, f.parent):
        try:
            out["text"] = json.dumps(mask(json.loads(f.read_text())), ensure_ascii=False, indent=2)
        except ValueError:
            out["error"] = "unreadable"  # a file that cannot be parsed cannot be masked: not shown
    return out


# ------------------------------------------------------------------------------------------------ a project's own files (D54)
# The 'project' card mirrors the real folder and file paths, which reads most intuitively: each project
# shows its real folder, common / per role, each with rules (its memory lines: /api/aide/memory) and materials (the files listed here).
# The list is the project's own: its pack's aide-pack.json memory.files, then project.json memory_files. Files kept outside the
# drawer (site maps in the pack folder, the resume where the user keeps it, Command Center's records) are listed with their
# real place and marked as outside; nothing is moved. Opening one shows its content, read only, in the side panel even
# when it lives outside the drawer, with the original text and its path a step further. cc/memcheck.py fails when a file in a drawer is
# on no list, or a listed file is missing.

# 'Me': files Aide keeps about the user, apart from the memory lines (the core's list, not a project's)
ME_FILES = [
    {"id": "vocab", "base": "aide_home", "path": "config/replacements.json", "where": "me", "view": "json",
     "name_ko": "받아쓰기 단어장", "name_en": "Dictation fixes", "outside_ko": "에이드 설정", "outside_en": "Aide settings",
     "who_ko": "받아쓰기", "when_ko": "받아 적을 때마다 (고치면 바로 적용)", "who_en": "Dictation", "when_en": "Every time words are written down"},
]
_SECRET_NAME = re.compile(r"cookie|token|secret|credential|passw|^\.env|li_at|apply-accounts|\.answers|keychain|\.(pem|key|p12)$", re.I)
_BINARY = re.compile(r"\.(pdf|png|jpe?g|gif|webp|docx?|xlsx?|pptx?|zip|lock)$", re.I)
TABLE_ROWS = 300


def _pack_manifest(pid: str) -> dict:
    f = aide.AIDE_DIR / "packs" / pid / "aide-pack.json"
    m = aide._read_json(f, {}) if _inside(f, aide.AIDE_DIR / "packs") else {}
    return m if isinstance(m, dict) and m.get("id") == pid else {}


def project_files(pid: str, home=None) -> list:
    """The project's listed files, as written (its pack's list first, then its card's)."""
    home = home or aide.aide_home()[0]
    if pid == "me":
        return [dict(x) for x in ME_FILES]
    out = [dict(x) for x in (_pack_manifest(pid).get("memory") or {}).get("files") or [] if isinstance(x, dict) and x.get("id")]
    card = aide._read_json(ap.project_file(pid, home), {})
    out += [dict(x) for x in card.get("memory_files") or [] if isinstance(x, dict) and x.get("id")]
    return out


def _base(item: dict, pid: str, home: Path):
    """The folder an item's path is under, and whether that is outside the drawer."""
    b = item.get("base") or "drawer"
    if b == "drawer":
        return ap.project_dir(pid, home), False
    if b == "pack":
        return aide.AIDE_DIR / "packs" / pid, True
    if b == "aide_home":
        return home, True
    if b == "aide_repo":
        return aide.AIDE_DIR, True
    return None, True


def resolve(item: dict, pid: str, home=None):
    """-> the real path of a listed item (or None: a rules entry, or a setup answer not given). Never outside its base."""
    home = home or aide.aide_home()[0]
    if item.get("kind") == "rules":
        return None
    if item.get("base") == "setup":
        key = str(item.get("key") or "")
        v = {**((aide._read_json(ap.profile(home), {}) or {}).get("files") or {}), **ap.setup_answers(pid, home)}.get(key) if pid == ap.JOBSEARCH \
            else ap.setup_answers(pid, home).get(key)
        if not isinstance(v, str) or not v.strip():
            return None
        p = Path(os.path.expanduser(v.split(" (")[0].strip()))
        return p.parent if item.get("parent") else p
    root, _ = _base(item, pid, home)
    rel = str(item.get("path") or "")
    if not root or not rel or ".." in Path(rel).parts or rel.startswith("/") or "*" in rel:
        return None
    p = root / rel
    try:
        return p if p.resolve().is_relative_to(root.resolve()) else None
    except OSError:
        return None


def _role_of(where: str, roles: list):
    """'role:application-writer' -> 'Application Writer' (a role of this project), else None."""
    if not str(where).startswith("role:"):
        return None
    slug = where.split(":", 1)[1]
    return next((r for r in roles if ap.role_slug(r) == slug or memmap.plugin_id(r) == slug), slug)


def _count(p: Path, item: dict):
    try:
        if p.is_dir():
            return len(_dir_files(p, item.get("deep"))), ("개", "")
        if item.get("view") == "profile":
            d = json.loads(p.read_text())
            return sum(1 for k, v in d.items() if v and k not in ("history", "unfiled", "files")), ("칸", "fields")
        if p.suffix == ".json":
            return None, ("", "")
        if item.get("merge"):  # counted as its table shows it: one per application
            from cc import services
            sid, _, vid = str(item["merge"]).partition("/")
            return len(services.pipeline(sid, vid).get("items", [])), ("건", "items")
        return sum(1 for l in p.read_text(errors="replace").splitlines() if l.strip()), ("줄", "lines")
    except Exception:  # unreadable file or service: no count
        return None, ("", "")


def _row(item: dict, pid: str, home: Path, roles: list) -> dict:
    p = resolve(item, pid, home)
    _, outside = _base(item, pid, home)
    outside = outside or item.get("base") == "setup"
    n, unit = _count(p, item) if p and p.exists() else (None, ("", ""))
    pick = lambda k: str(item.get(k) or "")
    return {"id": item["id"], "name_ko": pick("name_ko") or pick("ko"), "name_en": pick("name_en") or pick("name_ko") or pick("ko"),
            "where": "role" if str(item.get("where")).startswith("role:") else pick("where") or "shared", "role": _role_of(pick("where"), roles),
            "outside": outside, "outside_ko": pick("outside_ko"), "outside_en": pick("outside_en"),
            "who_ko": pick("who_ko"), "when_ko": pick("when_ko"), "who_en": pick("who_en"), "when_en": pick("when_en"),
            "edit": pick("edit"), "view": pick("view") or ("dir" if item.get("dir") else "text"),
            "path": _short(p) if p else "", "exists": bool(p and p.exists()), "count": n, "unit_ko": unit[0], "unit_en": unit[1]}


def _rows(pid: str, home: Path, roles: list) -> list:
    return [_row(x, pid, home, roles) for x in project_files(pid, home) if x.get("kind") != "rules"]


def _table(lines: list, columns: list):
    rows = []
    for l in lines:
        try:
            r = json.loads(l)
        except ValueError:
            continue
        if isinstance(r, dict):
            rows.append(r)
    total = len(rows)
    rows = rows[::-1][:TABLE_ROWS]  # newest first
    if not columns:
        keys = list(dict.fromkeys(k for r in rows[:20] for k in r if not isinstance(r[k], (dict, list))))[:6]
        columns = [[k, k, k] for k in keys]

    def cell(v, k):
        if k == "at" and isinstance(v, (int, float)) and v > 1e9:
            v = datetime.fromtimestamp(v / 1000 if v > 1e11 else v, timezone.utc).isoformat()
        if k == "at" and isinstance(v, str):  # this Mac's time, to the minute ("2026-11-13 05:12")
            try:
                v = datetime.fromisoformat(v.replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d %H:%M")
            except ValueError:
                pass
        s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False) if v is not None else ""
        return scrub(s)[:600]
    return {"columns": columns, "rows": [[cell(r.get(c[0]), c[0]) for c in columns] for r in rows], "total": total}


def _merged_table(item: dict, columns: list) -> dict:
    """An event log shown one row per item, as its service screen shows it: the same joining code (cc/services.py
    pipeline: an item's events by key, same_as joins, the furthest stage, open to-dos). item["merge"] = "<service>/<view>"."""
    from cc import services  # here, not at the top: services is only needed for this view
    sid, _, vid = str(item["merge"]).partition("/")
    d = services.pipeline(sid, vid)
    stages = {x["id"]: [x.get("ko") or x["id"], x.get("en") or x["id"]] for x in d.get("stages", [])}

    def host(u):
        m = re.match(r"https?://(?:www\.)?([^/]+)", str(u or ""))
        return m.group(1) if m else ""

    def cell(it, k):
        if k == "at":
            v = it.get("at") or ""
            try:
                v = datetime.fromisoformat(v.replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d %H:%M")
            except ValueError:
                pass
        elif k == "org":  # as the "job application" card does: the company, else the site when there is a title
            v = it.get("org") or (host(it.get("url")) if it.get("title") else "")
        elif k == "title":  # as the card does: the title, else the address, else the key
            v = it.get("title") or re.sub(r"^https?://(?:www\.)?", "", str(it.get("url") or "")).rstrip("/") or it.get("key") or ""
        elif k == "note":
            notes = [h["note"] for h in it.get("history", []) if h.get("note")]
            v = notes[-1] if notes else it.get("note") or ""
        elif k == "todo":
            v = " · ".join(str(t.get("ko") or t.get("en") or "") for t in it.get("todos", []))
        else:
            v = it.get(k) or ""
        return scrub(str(v))[:600]
    items = d.get("items", [])
    return {"columns": columns, "rows": [[cell(it, c[0]) for c in columns] for it in items[:TABLE_ROWS]], "total": len(items),
            "labels": {"stage": stages}, "merged": True}


def _content(p: Path, item: dict) -> dict:
    """What one file shows: by its kind, read only, secrets hidden. 'raw' is the original text for the deeper look."""
    out = {"path": _short(p), "at": _at(p), "kb": round(p.stat().st_size / 1024, 1)}
    if _SECRET_NAME.search(p.name):
        return {**out, "hidden": True}
    if _BINARY.search(p.name):
        return {**out, "binary": True}
    size = p.stat().st_size
    raw = scrub(_read(p))  # the first 200 KB: what the original-text view shows (token-shaped text hidden here too)
    if size > len(raw.encode()):
        out["cut"] = True
    view = item.get("view") if item.get("view") not in (None, "dir") else {".md": "markdown", ".jsonl": "table", ".json": "json"}.get(p.suffix, "text")
    if view == "markdown":
        return {**out, "md": raw, "raw": raw}
    if view == "table":
        if item.get("merge"):
            try:
                return {**out, **_merged_table(item, item.get("columns") or []), "raw": raw}
            except Exception:  # the service could not be read: fall back to the lines as they are
                pass
        whole = _read(p, 8_000_000) if out.get("cut") else raw  # a table reads the whole file: its newest rows are at the end
        return {**out, **_table(whole.splitlines(), item.get("columns") or []), "raw": raw}
    if view in ("json", "profile"):
        try:
            d = json.loads(raw)
            # a profile is the user's own facts ('work_authorization' is not a secret): token-shaped text is still hidden
            text = json.dumps(d if view == "profile" else mask(d), ensure_ascii=False, indent=2)
            return {**out, "json": scrub(text), "raw": raw if view == "profile" else scrub(text)}
        except ValueError:
            return {**out, "text": raw, "raw": raw}
    return {**out, "text": raw, "raw": raw}


def _dir_files(p: Path, deep=False) -> list:
    """The files a folder item shows: its own, or with "deep" its subfolders' too (hidden ones left out)."""
    return [f for f in sorted(p.rglob("*") if deep else p.iterdir())
            if not any(x.startswith(".") for x in f.relative_to(p).parts) and _inside(f, p)]


def _dir_list(p: Path, deep=False):
    try:
        files = _dir_files(p, deep)
    except OSError:
        return []
    return [{"id": f.relative_to(p).as_posix(), "at": _at(f), "kb": round(f.stat().st_size / 1024, 1), "hidden": bool(_SECRET_NAME.search(f.name)),
             "binary": bool(_BINARY.search(f.name)), "_file": f} for f in files]


def _project(a, b):
    home, _ = aide.aide_home()
    ids = [x for x in ap.pack_ids(home) if x != "me"]
    if not a:
        out = []
        for pid in ids:
            p = ap.load_pack(pid, home) or {}
            out.append({"id": pid, "name": p.get("name", pid), "name_ko": p.get("name_ko"), "name_en": p.get("name_en"),
                        "summary": p.get("summary", ""), "summary_en": p.get("summary_en", ""),
                        "roles": p.get("roles") or [], "files": len(_rows(pid, home, p.get("roles") or []))})
        return {"items": out, "path": _short(ap.projects_dir(home))}
    if a != "me" and a not in ids:
        raise KeyError(a)
    p = (ap.load_pack(a, home) or {}) if a != "me" else {}
    roles = p.get("roles") or []
    rows = _rows(a, home, roles)
    if not b:
        if a == "me":
            return {"path": _short(ap.me_dir(home)), "items": rows}
        man = {r.get("name"): r for r in _pack_manifest(a).get("roles") or []}
        cards = p.get("role_cards") or {}
        rd = ap.project_dir(a, home) / "roles"
        folders = {x["id"]: x for x in _mem_folders()}
        repos = [{"name": Path(os.path.expanduser(r)).name, "path": _short(Path(os.path.expanduser(r))),
                  "mem": memmap.slug(Path(os.path.expanduser(r))) if memmap.slug(Path(os.path.expanduser(r))) in folders else "",
                  "count": (folders.get(memmap.slug(Path(os.path.expanduser(r)))) or {}).get("count", 0)} for r in p.get("repos") or []]
        return {"path": _short(ap.project_dir(a, home)), "shared": _short(ap.shared_dir(a, home)), "card": _short(ap.project_file(a, home)),
                "summary": p.get("summary", ""), "summary_en": p.get("summary_en", ""), "items": rows, "repos": repos,
                "roles": [{"name": r, "slug": ap.role_slug(r), "path": _short(rd / ap.role_slug(r)), "folder": (rd / ap.role_slug(r)).is_dir(),
                           "card": cards.get(r) or (man.get(r) or {}).get("does_ko", ""), "card_en": (p.get("role_cards_en") or {}).get(r) or (man.get(r) or {}).get("does_en", ""), "cardOwn": r in cards} for r in roles]}
    item_id, _, sub = b.partition(":")
    item = next((x for x in project_files(a, home) if x.get("id") == item_id and x.get("kind") != "rules"), None)
    if not item:
        raise KeyError(b)
    path = resolve(item, a, home)
    # said once, at the top of the opened file: where it is edited, and that it is kept outside the project's folder
    about = {"edit": str(item.get("edit") or ""), "outside": _base(item, a, home)[1] or item.get("base") == "setup",
             "outside_ko": str(item.get("outside_ko") or ""), "outside_en": str(item.get("outside_en") or "")}
    if not path or not path.exists():
        return {**about, "missing": True, "path": _short(path) if path else ""}
    if path.is_dir():
        files = _dir_list(path, item.get("deep"))
        if not sub:
            return {**about, "dir": True, "path": _short(path), "items": [{k: v for k, v in x.items() if k != "_file"} for x in files]}
        f = _pick(files, sub)["_file"]
        return {**about, **_content(f, {"columns": item.get("columns") if f.suffix == ".jsonl" else None})}
    return {**about, **_content(path, item)}


def _reveal_path(body: dict, home: Path):
    """Which path a click on the map's gray path means. Only what the map lists: a listed item (and a file inside a listed
    folder), the project's folder, its shared rules, a role's folder. Nothing from the request becomes part of a path."""
    pid, item_id, sub = str(body.get("pack") or ""), str(body.get("item") or ""), str(body.get("sub") or "")
    place, role = str(body.get("place") or ""), str(body.get("role") or "")
    ids = [x for x in ap.pack_ids(home) if x != "me"]
    if place == "projects" and not pid and not item_id and not role:
        return ap.projects_dir(home)  # the folder that holds every project (Memory > Projects > Show in Finder)
    if pid != "me" and pid not in ids:
        raise KeyError("no such project")
    if item_id:
        item = next((x for x in project_files(pid, home) if x.get("id") == item_id and x.get("kind") != "rules"), None)
        if not item:
            raise KeyError("not on the map")
        path = resolve(item, pid, home)
        if path and sub and path.is_dir():
            path = _pick(_dir_list(path, item.get("deep")), sub)["_file"]
        return path
    if pid == "me":
        return ap.me_dir(home)
    if place == "project":
        return ap.project_dir(pid, home)
    if place == "shared":
        f = ap.shared_dir(pid, home) / "memories.json"
        return f if f.exists() else ap.shared_dir(pid, home)
    if role:
        roles = (ap.load_pack(pid, home) or {}).get("roles") or []
        if role not in roles:
            raise KeyError("no such role")
        return ap.project_dir(pid, home) / "roles" / ap.role_slug(role)
    raise KeyError("not on the map")


def reveal(body: dict) -> dict:
    """The map's gray path, clicked: Finder shows it. A file is selected in its folder (open -R: never run or opened in an
    editor), a folder is opened. Not there yet: said, nothing opened."""
    home, _ = aide.aide_home()
    path = _reveal_path(body, home)
    if not path or not path.exists():
        return {"missing": True, "path": _short(path) if path else ""}
    subprocess.run(["open", str(path)] if path.is_dir() else ["open", "-R", str(path)], check=False, timeout=10)
    return {"ok": True, "path": _short(path), "dir": path.is_dir()}


ROLE_CARD_MAX = 4000  # the same in the page's box (cc/app.html vmRcEdit)


def set_role_card(body: dict) -> dict:
    """A role's job, edited beside the agent: written into the project's card (project.json role_cards). Only a role the project
    lists. Empty text takes it out (the role then has none). Too long is refused, never cut: a cut lost the end of the Tutor's."""
    home, _ = aide.aide_home()
    pid, role, text = str(body.get("pack") or ""), str(body.get("role") or ""), str(body.get("text") or "").strip()
    if pid not in ap.pack_ids(home) or pid == "me":
        raise KeyError("no such project")
    if len(text) > ROLE_CARD_MAX:
        raise ValueError(f"longer than {ROLE_CARD_MAX} characters")
    f = ap.project_file(pid, home)
    card = json.loads(f.read_text())
    if role not in (card.get("roles") or []):
        raise KeyError("no such role")
    cards = card.setdefault("role_cards", {})
    if text:
        cards[role] = text
    else:
        cards.pop(role, None)
    tmp = f.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(card, ensure_ascii=False, indent=2) + "\n")
    os.replace(tmp, f)
    return {"ok": True}


KINDS = {"automem": _automem, "session": _session, "past": _past, "agents": _agents, "docs": _docs, "settings": _settings, "rules": _rules,
         "project": _project, "use": memuse.view, "peek": mempeek.view}


def view(kind, a="", b=""):
    if kind not in KINDS:
        raise KeyError(kind)
    return KINDS[kind](a, b)
