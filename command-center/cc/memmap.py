"""Memory map (2026-12-07): how Aide's memory (~/.aide) wraps Claude Code's memory (~/.claude/projects/*/memory,
CLAUDE.md, AGENTS.md), and who reads which part, how and when. Shown in Command Center › Aide › Memory › Map and, in
short, in Aide › Structure.

Every number is read, none is assumed:

  main    Aide's open Claude Code session (cwd = mainCwd, aide src/cc/main.ts Cc.mainCwd)
          - its first message "[New session] … [Me] … [Pack list] … [Journal]" as kept in the session file (what it got at open)
          - Aide's instructions to it (aide src/cc/prompts.ts MAIN + MODE), measured by importing that file
          - the files Claude Code itself attached: the transcript's "instructions" attachment lists them (path, type)
  roles   "pack:role" subagents: the agent files Aide writes whenever a session opens (~/.aide/plugins/<pack>/agents/<role>.md,
          aide src/cc/packs.ts buildPlugins): instructions, pack card, shared and role memories, role card, the pack repos'
          MEMORY.md (first 6000 characters); plus what Claude Code attached to the subagent (its transcript says)
  direct  Claude Code opened in a project's repo by the user or a script: what its transcripts say was attached
  code    JobSearch's fast paths read the applicant profile with no model (aide/applicant.py)

How often each wire was used in the last DAYS days comes from the session transcripts (~/.claude/projects/**.jsonl and the
closed sessions in ~/.aide/me/sessions): attachments, Read / Write / Edit of memory files, Aide's memory tools (remember,
recall, read_entry, read_session, read_posting, ats_map), session opens, plus role starts from ~/.aide/tasks.jsonl.
It is scanned in a background thread and kept per file, so a later look reads only what was appended.

    python3 -m cc.memmap [project]   the map of one project, as JSON
    python3 -m cc.memmap access      scan the transcripts now and print the counts
"""
import json
import os
import re
import shutil
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from cc import aide

ap = aide.ap  # aide/aidepaths.py: where every Aide file lives
HOME = Path.home()
CLAUDE_PROJECTS = HOME / ".claude" / "projects"
USER_CLAUDE_MD = HOME / ".claude" / "CLAUDE.md"
INDEX_CAP = 6000  # aide src/cc/packs.ts ccMemory(): index.slice(0, 6000)
CC_INDEX_LINES, CC_INDEX_BYTES = 200, 25 * 1024  # Claude Code docs: the first 200 lines or 25KB of MEMORY.md load at start
DAYS = 7
DOCS = "code.claude.com/docs/en/memory"


def slug(path) -> str:
    """Claude Code's folder name for a working directory: every character but A-Z, a-z, 0-9 becomes "-"."""
    return re.sub(r"[^A-Za-z0-9]", "-", str(path))


def plugin_id(name) -> str:
    """The id Aide gives a project's plugin and a role's agent file (aide src/cc/packs.ts slug())."""
    return re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", str(name).lower())) or "x"


def _read_json(p, fallback):
    try:
        return json.loads(Path(p).read_text())
    except (OSError, ValueError):
        return fallback


def _mtime(p):
    try:
        return datetime.fromtimestamp(Path(p).stat().st_mtime, timezone.utc).isoformat()
    except OSError:
        return ""


def _short(p) -> str:
    return str(p).replace(str(HOME), "~", 1)


def main_cwd() -> Path:
    """Where Aide's main session opens (aide src/cc/main.ts Cc.mainCwd): VS_MAIN_CWD, else the settings' mainCwd (the active
    profile's first), else Aide's scratch folder."""
    cfg = _read_json(aide.SETTINGS, {})
    prof = (cfg.get("profiles") or {}).get(cfg.get("mode", "")) or {}
    want = os.environ.get("VS_MAIN_CWD") or prof.get("mainCwd") or cfg.get("mainCwd") or ""
    want = os.path.expanduser(str(want)) if want else ""
    if want and Path(want).is_dir():
        return Path(want)
    home, _ = aide.aide_home()
    return home / "work" / "cc"


def journal_days() -> int:
    try:
        return max(1, min(30, int(_read_json(aide.SETTINGS, {}).get("journalDays") or 7)))
    except (TypeError, ValueError):
        return 7


# ------------------------------------------------------------------------------------------------ Aide's instructions to the main

_PROMPTS = {"mtime": None, "val": None}
_PROMPTS_JS = ('import("./src/cc/prompts.ts").then((p) => { const m = process.argv[1] || "normal"; '
               'console.log(JSON.stringify({ main: p.MAIN.length, mode: Object.fromEntries(Object.keys(p.MODE_NAME).map((k) => [k, p.MODE(k).length])), '
               'text: process.env.MM_TEXT ? p.MAIN + "\\n\\n" + p.MODE(m) : "", '
               'rules: process.env.MM_TEXT && p.ROLE_RULES ? p.ROLE_RULES({ repos: true }) : "" })); })')


def _prompts_ts():
    return aide.AIDE_DIR / "src" / "cc" / "prompts.ts"


def _run_prompts(text=False):
    npx = shutil.which("npx") or "/opt/homebrew/bin/npx"
    env = {**os.environ, **({"MM_TEXT": "1"} if text else {})}
    mode = getattr(aide, "work_mode", lambda: "normal")()
    r = subprocess.run([npx, "--no-install", "tsx", "-e", _PROMPTS_JS, mode], cwd=str(aide.AIDE_DIR), capture_output=True,
                       text=True, timeout=30, stdin=subprocess.DEVNULL, env=env)
    return json.loads((r.stdout or "").strip().splitlines()[-1])


def prompt_sizes():
    """How long Aide's instructions to the main are (aide src/cc/prompts.ts MAIN and MODE), measured by importing the file
    (0.8 s) once per change of it. None when node cannot run it."""
    try:
        mt = _prompts_ts().stat().st_mtime
    except OSError:
        return None
    if _PROMPTS["mtime"] != mt:
        try:
            val = _run_prompts()
        except (OSError, subprocess.TimeoutExpired, ValueError, IndexError):
            val = None
        _PROMPTS.update(mtime=mt, val=val)
    return _PROMPTS["val"]


# ------------------------------------------------------------------------------------------------ Claude Code's side

def _front(text):
    m = re.match(r"---\n(.*?)\n---\n?", text, re.S)
    meta = {}
    for line in (m.group(1).splitlines() if m else []):
        k, _, v = line.partition(":")
        if k.strip() in ("name", "description") and v.strip():
            meta[k.strip()] = v.strip().strip('"')
    return meta


def cc_index(repo) -> dict:
    """One folder's Claude Code auto memory: MEMORY.md (its index) and the topic files next to it."""
    d = CLAUDE_PROJECTS / slug(repo) / "memory"
    idx = d / "MEMORY.md"
    text = idx.read_text(errors="replace") if idx.is_file() else ""
    files = []
    for f in sorted(d.glob("*.md")) if d.is_dir() else []:
        if f.name == "MEMORY.md":
            continue
        t = f.read_text(errors="replace")
        meta = _front(t)
        files.append({"path": str(f), "file": f.name, "name": meta.get("name") or f.stem, "desc": meta.get("description", ""),
                      "chars": len(t), "at": _mtime(f), "listed": f"({f.name})" in text})
    stripped = text.strip()
    lines = stripped.splitlines()
    return {"dir": str(d), "index": str(idx), "exists": idx.is_file(), "chars": len(stripped), "bytes": len(text.encode()),
            "lines": len(lines), "files": files, "at": _mtime(idx),
            # Claude Code loads the first 200 lines or 25KB of MEMORY.md (docs); Aide copies the first 6000 characters (packs.ts)
            "ccFull": len(lines) <= CC_INDEX_LINES and len(text.encode()) <= CC_INDEX_BYTES,
            "aideCut": len(stripped) > INDEX_CAP,
            "aideLines": stripped[:INDEX_CAP].count("\n") + (0 if len(stripped) > INDEX_CAP else 1),
            "lastLine": lines[-1] if lines else ""}


def cc_docs(repo) -> list:
    """The instruction files Claude Code reads at the top of a repo: CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md, AGENTS.md."""
    r = Path(os.path.expanduser(str(repo)))
    out = []
    for name in ("CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"):
        p = r / name
        if p.is_file():
            t = p.read_text(errors="replace")
            out.append({"name": name, "path": str(p), "chars": len(t), "lines": len(t.splitlines()), "at": _mtime(p),
                        "head": next((l.strip() for l in t.splitlines() if l.strip()), "")})
    return out


def _doc_store(path):
    """The map's id for a repo instruction file."""
    p = Path(path)
    if p.parent.name == ".claude":
        return f"cc:doc:{slug(p.parent.parent)}:.claude/{p.name}"
    return f"cc:doc:{slug(p.parent)}:{p.name}"


def _doc_repo(path):
    """The repo folder name of an instruction file (.claude/CLAUDE.md counts as its repo's)."""
    p = Path(path)
    return (p.parent.parent if p.parent.name == ".claude" else p.parent).name


# ------------------------------------------------------------------------------------------------ what each reader got

MARKS = (("[나] ", "me"), ("[팩 카드]", "pack"), ("[팩 공통 기억]", "shared"), ("[역할 기억]", "role"), ("[역할 카드]", "card"), ("[이 팩의 저장소]", "repos"))


def _agent_parts(text):
    """A role's agent file (packs.ts) cut into what it carries: Aide's instructions, the pack card, the shared and role
    memories, the role card, the repos line, and the Claude Code block (one index per repo)."""
    m = re.match(r"---\n(.*?)\n---\n", text, re.S)
    front, body = (m.group(1), text[m.end():]) if m else ("", text)
    model = (re.search(r"^model:\s*(\S+)", front, re.M) or [None, ""])[1]
    tools = [t.strip() for t in ((re.search(r"^tools:\s*(.+)$", front, re.M) or [None, ""])[1]).split(",") if t.strip()]
    cut = body.find("[이 프로젝트의 Claude Code 기억]")
    head, ccblock = (body[:cut], body[cut:]) if cut >= 0 else (body, "")
    # a role that edits code also carries its repos' CLAUDE.md · AGENTS.md as they are (aide src/instr-sources.ts rawBlock)
    ia = head.find("[이 저장소의 Claude Code 지침]")
    head, instr = (head[:ia], head[ia:]) if ia >= 0 else (head, "")
    seg = {k: [] for _, k in MARKS}
    cur = None
    for line in head.split("\n"):
        hit = next((k for mark, k in MARKS if line.startswith(mark)), None)
        if hit:
            cur = hit
        elif cur in ("pack", "repos"):
            cur = None  # one line each
        elif cur in ("me", "shared", "role") and not line.startswith("- "):
            cur = None
        elif cur == "card" and not line.strip():
            cur = None
        if cur:
            seg[cur].append(line)
    texts = {k: "\n".join(v) for k, v in seg.items()}
    used = sum(len(v) + 1 for v in texts.values() if v)
    return {"model": model, "tools": tools, "front": len(m.group(0)) if m else 0, "head": head, "ccblock": ccblock,
            "texts": texts, "rules": max(0, len(head) - used), "instr": _instr_parts(instr)}


def _instr_parts(block):
    """The instruction files inside a role's raw block: {file path: (the text as the role got it, cut to the start?)}."""
    out, hits = {}, list(re.finditer(r"^(/\S*\.md)( \(앞 [\d,]+자\))?$", block, re.M))
    for i, h in enumerate(hits):
        end = hits[i + 1].start() if i + 1 < len(hits) else len(block)
        out[h.group(1)] = (block[h.end():end].strip("\n"), bool(h.group(2)))
    return out


def _cc_block_parts(ccblock, repos):
    """The per-repo indexes inside a role's Claude Code block: {repo: the text as the role got it}."""
    out = {}
    for repo in repos:
        i = ccblock.find("\n" + repo + " (")
        if i < 0:
            continue
        start = ccblock.find("\n", i + 1) + 1
        nxt = [j for j in (ccblock.find("\n\n" + r + " (", start) for r in repos if r != repo) if j >= 0]
        out[repo] = ccblock[start:min(nxt or [len(ccblock)])].strip("\n")
    return out


def _bullets(text):
    return sum(1 for l in text.splitlines() if l.startswith("- ") and l.strip() != "- (없음)")


def _session_first(path):
    """The first message of an Aide main session ("[새 세션] …"): its text and time. None when the file has none."""
    try:
        with open(path, "rb") as fh:
            for i, raw in enumerate(fh):
                if i > 150:
                    break
                if "[새 세션]".encode() not in raw:
                    continue
                try:
                    d = json.loads(raw)
                except ValueError:
                    continue
                c = (d.get("message") or {}).get("content")
                for b in ([{"type": "text", "text": c}] if isinstance(c, str) else c or []):
                    if isinstance(b, dict) and b.get("type") == "text" and str(b.get("text", "")).startswith("[새 세션]"):
                        return {"text": b["text"], "at": d.get("timestamp", "")}
    except OSError:
        return None
    return None


def _split_first(text):
    """[나] / [팩 목록] / [일지] blocks of the first message, as the main got them."""
    parts = {"me": "", "packs": "", "journal": ""}
    for block in re.split(r"\n\n(?=\[)", text):
        for mark, key in (("[나]", "me"), ("[팩 목록]", "packs"), ("[일지]", "journal")):
            if block.startswith(mark):
                parts[key] = block
    return parts


def main_session():
    """Aide's main session now (~/.aide/work/cc-session.json), or the last closed one, with what it got when it opened."""
    home, _ = aide.aide_home()
    st = _read_json(home / "work" / "cc-session.json", {})
    sid, cwd = st.get("id") or "", st.get("cwd") or str(main_cwd())
    f = CLAUDE_PROJECTS / slug(cwd) / f"{sid}.jsonl" if sid else None
    first, kept = (_session_first(f) if f and f.is_file() else None), ""
    if not first:  # no open session: the last closed one (~/.aide/me/sessions/<day-id>/main.jsonl)
        sd = ap.sessions_dir(home)
        mains = sorted(sd.glob("*/main.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True) if sd.is_dir() else []
        for m in mains[:5]:
            first = _session_first(m)
            if first:
                f, kept, sid = m, m.parent.name, ""
                break
    if not first:
        return None
    parts = _split_first(first["text"])
    return {"id": sid, "kept": kept, "opened": st.get("opened", "") if sid else "", "cwd": cwd, "file": str(f) if f else "",
            "firstAt": first["at"], "chars": {k: len(v) for k, v in parts.items()},
            "journalHead": (parts["journal"].splitlines() or [""])[0], "texts": parts}


def _projects(home):
    out = []
    for pid in ap.pack_ids(home):
        if pid == "me":
            continue
        p = ap.load_pack(pid, home) or {}
        out.append({"id": pid, "name": p.get("name", pid), "name_ko": p.get("name_ko"), "name_en": p.get("name_en"),
                    "aliases": p.get("aliases") or [], "plugin": plugin_id(p.get("name", pid)), "roles": p.get("roles") or [],
                    "repos": [os.path.expanduser(r) for r in p.get("repos") or []], "summary": p.get("summary", ""),
                    "memories": p.get("memories") or []})
    return out


def _label(p, lang="ko"):
    return (p.get("name_ko") if lang == "ko" else p.get("name_en")) or p.get("name") or p.get("id")


def _josa(word, a, b):
    """Topic (eun/neun) or subject (i/ga) particle after a name: by its last syllable, or the Korean reading of a short acronym (PM → i)."""
    t = str(word).strip()
    if not t:
        return b
    c = ord(t[-1])
    if 0xAC00 <= c <= 0xD7A3:
        return a if (c - 0xAC00) % 28 else b
    return a if re.fullmatch(r"[A-Z]{1,4}", t.split()[-1]) and t[-1] in "LMNR" else b


# ------------------------------------------------------------------------------------------------ the map

def _usage(projects):
    """Counts from the access log, by (reader, store, op): what the map's wires were used for in the last DAYS days."""
    out = {}
    with _ACC_LOCK:
        evs = list(_ACC["events"])
    for e in evs:
        r = e.get("reader") or ("direct" if e.get("kind") == "direct" else "")
        if not r:
            continue
        keys = [(r, e.get("s"), e.get("op"))]
        if e.get("kind") == "direct":
            keys = [(f"direct:{x['id']}", e.get("s"), e.get("op")) for x in projects
                    if any(str(e.get("cwd") or "") == rp or str(e.get("cwd") or "").startswith(rp + "/") for rp in x["repos"])]
        for k in keys:
            c = out.setdefault(k, {"n": 0, "last": ""})
            c["n"] += 1
            c["last"] = max(c["last"], e.get("at") or "")
    return out


def build(project=None):
    """The map of one project: stores (Aide's and Claude Code's), readers (the main, the project's roles, code, Claude Code
    opened directly) and the wires between them, each wire with how the reader gets it, the evidence, and how often it
    was used in the last DAYS days."""
    access()  # start or refresh the background scan; the counts below use what it has so far
    home, _ = aide.aide_home()
    projects = _projects(home)
    p = next((x for x in projects if x["id"] == project), None) or (projects[0] if projects else None)
    mcwd = main_cwd()
    mslug = slug(mcwd)
    sess = main_session()
    days = journal_days()
    use = _usage(projects)
    stores, readers, wires, checks = {}, [], [], []

    def store(sid, **kw):
        stores[sid] = {"id": sid, **kw}
        return stores[sid]

    def wire(s, r, how, by, ev, note_ko, note_en, src="", count=None):
        """count: the access-log keys (reader, store, op) that say how often this wire was used (store None for a session
        open or a role start)."""
        if s not in stores:
            return
        w = {"s": s, "r": r, "how": how, "by": by, "ev": ev, "note_ko": note_ko, "note_en": note_en, "src": src, "n": None, "last": ""}
        if count:
            hits = [use.get(k) for k in count if use.get(k)]
            w["n"] = sum(h["n"] for h in hits)
            w["last"] = max([h["last"] for h in hits] or [""])
        wires.append(w)

    # ---------------- Aide's stores every project shares
    me_json = _read_json(ap.me_file(home), {})
    me_pack = ap.load_pack("me", home) or {"memories": []}
    store("aide:me", layer="aide", kind="me", label_ko="취향·메모", label_en="Taste · notes", path=str(ap.me_file(home)),
          count=len(me_json.get("notes") or []), unit_ko="줄", unit_en="lines", at=_mtime(ap.me_file(home)),
          notes=me_json.get("notes") or [], tastes=[t.get("name") for t in me_json.get("tastes") or [] if isinstance(t, dict)])
    store("aide:mem:me", layer="aide", kind="drawer", pack="me", role=None, label_ko="모든 일", label_en="Everywhere",
          path=str(ap.me_memories(home)), count=len(me_pack.get("memories") or []), unit_ko="개", unit_en="", at=_mtime(ap.me_memories(home)))
    jf = ap.journal(home)
    try:
        jlines = sum(1 for _ in jf.open(errors="replace")) if jf.is_file() else 0
    except OSError:
        jlines = 0
    sdir = ap.sessions_dir(home)
    store("aide:journal", layer="aide", kind="journal", label_ko="일지", label_en="Journal", path=str(jf), count=jlines,
          unit_ko="줄", unit_en="lines", at=_mtime(jf), days=days)
    store("aide:sessions", layer="aide", kind="sessions", label_ko="지난 일의 대화", label_en="Past work conversations", path=str(sdir),
          count=sum(1 for d in sdir.iterdir() if d.is_dir()) if sdir.is_dir() else 0, unit_ko="개", unit_en="", at=_mtime(sdir))

    # ---------------- Claude Code's: the one file for every repo, then per repo
    ucm = USER_CLAUDE_MD.is_file()
    store("cc:user", layer="cc", kind="ccuser", label_ko="모든 저장소 공통 CLAUDE.md", label_en="CLAUDE.md for every repo",
          path=str(USER_CLAUDE_MD), exists=ucm, empty=not ucm, at=_mtime(USER_CLAUDE_MD),
          count=len(USER_CLAUDE_MD.read_text(errors="replace").splitlines()) if ucm else 0, unit_ko="줄", unit_en="lines")

    def repo_stores(repo):
        """Claude Code's memory of one repo: its auto memory (index + topic files) and its instruction files."""
        repo = str(repo)
        idx = cc_index(repo)
        name, s, ids = Path(repo).name, slug(repo), []
        if idx["exists"] or idx["files"]:
            if f"cc:index:{s}" not in stores:
                store(f"cc:index:{s}", layer="cc", kind="ccindex", repo=repo, label_ko=f"{name} · 기억 목차", label_en=f"{name} · memory index",
                      path=idx["index"], count=idx["lines"], unit_ko="줄", unit_en="lines", chars=idx["chars"], bytes=idx["bytes"],
                      at=idx["at"], ccFull=idx["ccFull"], aideCut=idx["aideCut"], aideLines=idx["aideLines"])
                store(f"cc:files:{s}", layer="cc", kind="ccfiles", repo=repo, label_ko=f"{name} · 기억 파일", label_en=f"{name} · memory files",
                      path=idx["dir"], count=len(idx["files"]), unit_ko="개", unit_en="", files=idx["files"],
                      at=max([f["at"] for f in idx["files"]] or [""]))
            ids += [f"cc:index:{s}", f"cc:files:{s}"]
        else:
            store(f"cc:none:{s}", layer="cc", kind="ccnone", repo=repo, label_ko=f"{name} · Claude Code 기억 없음",
                  label_en=f"{name} · no Claude Code memory", path=idx["dir"], count=0, empty=True)
            ids.append(f"cc:none:{s}")
        for d in cc_docs(repo):
            sid = _doc_store(d["path"])
            store(sid, layer="cc", kind="ccdoc", repo=repo, label_ko=f"{name} · {d['name']}", label_en=f"{name} · {d['name']}",
                  path=d["path"], count=d["lines"], unit_ko="줄", unit_en="lines", chars=d["chars"], at=d["at"], head=d["head"])
            ids.append(sid)
        return ids

    main_ids = repo_stores(mcwd)
    m_index = f"cc:index:{mslug}" if f"cc:index:{mslug}" in stores else None
    # what Claude Code attached to Aide's sessions in the last days (their transcripts' "instructions" attachments)
    aide_attached = {k[1] for k, v in use.items() if k[2] == "attach" and (k[0] == "main" or k[0].startswith("role:"))}
    roles_attached = {k[1] for k, v in use.items() if k[2] == "attach" and k[0].startswith("role:")}

    # ---------------- the main
    parts = []
    ps = prompt_sizes()
    mode = getattr(aide, "work_mode", lambda: "normal")()
    if ps:
        parts.append({"key": "rules", "label_ko": "일하는 법 (에이드가 준 지시문)", "label_en": "How to work (Aide's instructions)",
                      "chars": ps["main"] + 2 + int((ps.get("mode") or {}).get(mode, 0)), "layer": "rules", "stores": []})
    if sess:
        parts += [
            {"key": "me", "label_ko": "[나] 사용자에 대한 기억", "label_en": "Me: memories about the user", "chars": sess["chars"]["me"],
             "layer": "aide", "stores": ["aide:me", "aide:mem:me"]},
            {"key": "packs", "label_ko": "[프로젝트 목록] 프로젝트마다 요약과 역할 카드", "label_en": "Project list: each project's summary and role cards",
             "chars": sess["chars"]["packs"], "layer": "aide", "stores": [f"aide:project:{x['id']}" for x in projects]},
            {"key": "journal", "label_ko": f"[일지] 최근 {days}일", "label_en": f"Journal, the last {days} days", "chars": sess["chars"]["journal"],
             "layer": "aide", "stores": ["aide:journal"]},
        ]
    if m_index:
        parts.append({"key": "ccindex", "label_ko": f"Claude Code 기억 목차 · {mcwd.name} (Claude Code가 붙임)",
                      "label_en": f"Claude Code memory index · {mcwd.name} (attached by Claude Code)",
                      "chars": stores[m_index]["chars"], "layer": "cc", "by": "cc", "stores": [m_index]})
    readers.append({"id": "main", "kind": "main", "label_ko": "메인", "label_en": "Main", "model": "sonnet", "cwd": str(mcwd),
                    "session": {k: v for k, v in (sess or {}).items() if k != "texts"} if sess else None,
                    "parts": parts, "total": sum(x["chars"] for x in parts), "mode": mode,
                    "tools": ["remember", "recall", "read_entry", "read_session", "Read"]})
    opened = [("main", None, "open")]
    wire("aide:me", "main", "start", "aide", "code", "세션을 열 때 [나]로", "At session open, in the me block", "aide/src/v2/context.ts meCard", opened)
    wire("aide:mem:me", "main", "start", "aide", "code", "세션을 열 때 [나]로", "At session open, in the me block", "aide/src/v2/context.ts meCard", opened)
    wire("aide:mem:me", "main", "write", "aide", "code", "remember로 적음", "Written by remember", "aide/src/cc/main.ts remember()",
         [("main", "aide:mem:me", "remember")])
    wire("aide:journal", "main", "start", "aide", "code", f"세션을 열 때 최근 {days}일 전부", f"At session open, all of the last {days} days",
         "aide/src/v2/context.ts journalDays", opened)
    wire("aide:journal", "main", "tool", "aide", "code", "그 전 것은 recall · read_entry로", "Older days by recall · read_entry",
         "aide/src/cc/prompts.ts MAIN_TOOLS", [("main", "aide:journal", "recall"), ("main", "aide:journal", "read")])
    wire("aide:sessions", "main", "tool", "aide", "code", "일지 줄의 경로를 read_session으로", "By read_session, from a journal line's path",
         "aide/src/cc/prompts.ts MAIN_TOOLS", [("main", "aide:sessions", "read")])
    for sid in main_ids:
        k = stores[sid]["kind"]
        if k == "ccindex":
            wire(sid, "main", "start", "cc", "seen" if sid in aide_attached else "docs",
                 f"Claude Code가 붙임: 메인이 {mcwd.name}에서 열려서", f"Attached by Claude Code: the main opens in {mcwd.name}",
                 "aide/config/settings.json mainCwd", [("main", sid, "attach")])
        elif k == "ccfiles":
            wire(sid, "main", "tool", "cc", "code", "목차 한 줄이 일과 닿으면 Read로", "With Read when an index line fits the work",
                 "aide/src/cc/prompts.ts MAIN", [("main", sid, "read"), ("main", sid, "write")])
        elif k == "ccdoc" and sid in aide_attached:
            wire(sid, "main", "start", "cc", "seen", "Claude Code가 붙임", "Attached by Claude Code", "", [("main", sid, "attach")])

    if p:
        # ---------------- the project's own stores
        pj = ap.project_file(p["id"], home)
        store(f"aide:project:{p['id']}", layer="aide", kind="project", pack=p["id"], label_ko="프로젝트 카드", label_en="Project card",
              path=str(pj), at=_mtime(pj), count=len(p["roles"]), unit_ko="역할", unit_en="roles", summary=p["summary"], roles=p["roles"],
              repos=p["repos"])
        wire(f"aide:project:{p['id']}", "main", "start", "aide", "code", "세션을 열 때 프로젝트 목록에 요약과 역할 카드",
             "At session open, its summary and role cards in the project list", "aide/src/v2/context.ts packCatalog", opened)
        shared = [m for m in p["memories"] if not m.get("role")]
        sh_path = ap.shared_dir(p["id"], home) / "memories.json"
        store(f"aide:mem:{p['id']}", layer="aide", kind="drawer", pack=p["id"], role=None, label_ko="공통", label_en="Shared",
              path=str(sh_path), count=len(shared), unit_ko="개", unit_en="", at=_mtime(sh_path))
        wire(f"aide:mem:{p['id']}", "main", "write", "aide", "code", "remember로 적음", "Written by remember", "aide/src/cc/main.ts remember()",
             [("main", f"aide:mem:{p['id']}", "remember")])
        role_mem = {}
        for r in p["roles"]:
            rp = ap.role_dir(p["id"], r, home) / "memories.json"
            role_mem[r] = [m for m in p["memories"] if str(m.get("role") or "").lower() == r.lower()]
            sid = f"aide:mem:{p['id']}:{ap.role_slug(r)}"
            store(sid, layer="aide", kind="drawer", pack=p["id"], role=r, label_ko=r, label_en=r, path=str(rp), count=len(role_mem[r]),
                  unit_ko="개", unit_en="", at=_mtime(rp))
            wire(sid, "main", "write", "aide", "code", "remember로 적음", "Written by remember", "aide/src/cc/main.ts remember()",
                 [("main", sid, "remember")])
        jobsearch = p["id"] == ap.JOBSEARCH
        if jobsearch:
            for sid, path, ko, en, unit in (("aide:profile", ap.profile(home), "지원자 프로필", "Applicant profile", ("칸", "fields")),
                                            ("aide:appeal", ap.appeal(home), "어필 색인", "Appeal index", ("줄", "lines")),
                                            ("aide:qa", ap.qa(home), "쓴 답", "Written answers", ("개", ""))):
                n = 0
                if sid == "aide:profile":
                    n = len([k for k, v in _read_json(path, {}).items() if v and k not in ("history", "unfiled", "files")])
                elif path.is_file():
                    n = sum(1 for l in path.read_text(errors="replace").splitlines() if l.strip())
                store(sid, layer="aide", kind="file", pack=p["id"], label_ko=ko, label_en=en, path=str(path), at=_mtime(path), count=n,
                      unit_ko=unit[0], unit_en=unit[1])
            wire("aide:profile", "main", "write", "aide", "code", "remember로 적으면 applicant.py가 칸에 정리", "remember files it through applicant.py",
                 "aide/src/cc/main.ts remember()", [("main", "aide:profile", "remember")])

        repo_ids = {repo: (main_ids if slug(repo) == mslug else repo_stores(repo)) for repo in p["repos"]}

        # ---------------- the project's roles: what their agent files carry
        plug = home / "plugins" / p["plugin"] / "agents"
        for r in p["roles"]:
            rs = ap.role_slug(r)
            f = plug / f"{plugin_id(r)}.md"
            rid = f"role:{p['plugin']}:{plugin_id(r)}"
            text = f.read_text(errors="replace") if f.is_file() else ""
            parts, missing, tools, model = [], [], [], ""
            started = [(rid, None, "start")]
            if text:
                a = _agent_parts(text)
                tools, model = a["tools"], a["model"]
                t = a["texts"]
                blocks = _cc_block_parts(a["ccblock"], p["repos"])
                parts.append({"key": "rules", "label_ko": "일하는 법 (에이드가 준 지시문)", "label_en": "How to work (Aide's instructions)",
                              "chars": a["rules"] + a["front"] + max(0, len(a["ccblock"]) - sum(len(v) for v in blocks.values())),
                              "layer": "rules", "stores": []})
                if t["me"]:  # 'Me', small: its notes and lines, no tastes (aide src/v2/context.ts roleMeCard, D47)
                    parts.append({"key": "me", "label_ko": f"[나] 사용자에 대한 기억 {_bullets(t['me'])}개", "label_en": f"Me: {_bullets(t['me'])}",
                                  "chars": len(t["me"]), "layer": "aide", "stores": ["aide:me", "aide:mem:me"]})
                    wire("aide:mem:me", rid, "start", "aide", "code", "역할이 시작할 때 작은 [나]로", "At role start, a small me block",
                         "aide/src/v2/context.ts roleMeCard", started)
                parts.append({"key": "pack", "label_ko": "[프로젝트 카드]", "label_en": "Project card", "chars": len(t["pack"]), "layer": "aide",
                              "stores": [f"aide:project:{p['id']}"]})
                parts.append({"key": "shared", "label_ko": f"[프로젝트 공통 기억] {_bullets(t['shared'])}개", "label_en": f"Shared memories: {_bullets(t['shared'])}",
                              "chars": len(t["shared"]), "layer": "aide", "stores": [f"aide:mem:{p['id']}"]})
                parts.append({"key": "role", "label_ko": f"[역할 기억] {_bullets(t['role'])}개", "label_en": f"Role memories: {_bullets(t['role'])}",
                              "chars": len(t["role"]), "layer": "aide", "stores": [f"aide:mem:{p['id']}:{rs}"]})
                if t["card"] or t["repos"]:
                    parts.append({"key": "card", "label_ko": "[역할 카드]·[저장소]", "label_en": "Role card · repos",
                                  "chars": len(t["card"]) + len(t["repos"]), "layer": "aide", "stores": [f"aide:project:{p['id']}"]})
                for repo, got in blocks.items():
                    sid = f"cc:index:{slug(repo)}"
                    full = stores.get(sid, {}).get("chars", len(got))
                    cut = len(got) < full
                    parts.append({"key": f"cc:{slug(repo)}", "label_ko": f"Claude Code 기억 목차 · {Path(repo).name} (에이드가 옮겨 실음{', 앞부분만' if cut else ''})",
                                  "label_en": f"Claude Code memory index · {Path(repo).name} (copied in by Aide{', the start only' if cut else ''})",
                                  "chars": len(got), "of": full, "cut": cut, "layer": "cc", "by": "aide", "stores": [sid]})
                    wire(sid, rid, "copy", "aide", "code",
                         "에이드가 역할 카드에 옮겨 실음" + (f": 앞 {INDEX_CAP:,}자만" if cut else ""),
                         "Aide copies it into the role card" + (f": first {INDEX_CAP:,} characters only" if cut else ""),
                         "aide/src/cc/packs.ts ccMemory", started)
                for path, (got, cut) in a["instr"].items():
                    sid = _doc_store(path)
                    full = stores.get(sid, {}).get("chars", len(got))
                    parts.append({"key": f"doc:{sid}", "label_ko": f"{Path(path).name} · {_doc_repo(path)} (에이드가 원본 그대로 실음{', 앞부분만' if cut else ''})",
                                  "label_en": f"{Path(path).name} · {_doc_repo(path)} (copied in as it is by Aide{', the start only' if cut else ''})",
                                  "chars": len(got), "of": full, "cut": cut, "layer": "cc", "by": "aide", "stores": [sid]})
                    wire(sid, rid, "copy", "aide", "code", "코드 고치는 역할이라 에이드가 원본 그대로 실음", "A role that edits code: Aide copies it in as it is",
                         "aide/src/instr-sources.ts rawBlock", started)
                # a memory Aide holds for this role that the card (built when the session opened) does not carry yet
                for m in shared + role_mem.get(r, []):
                    if m.get("text") and str(m["text"]) not in text:
                        missing.append({"text": str(m["text"])[:200], "role": m.get("role"), "at": m.get("at", "")})
            if m_index:
                seen = m_index in roles_attached
                parts.append({"key": "ccmain", "label_ko": f"Claude Code 기억 목차 · {mcwd.name} (Claude Code가 붙임)",
                              "label_en": f"Claude Code memory index · {mcwd.name} (attached by Claude Code)",
                              "chars": stores[m_index]["chars"], "layer": "cc", "by": "cc", "stores": [m_index], "seen": seen})
                wire(m_index, rid, "start", "cc", "seen" if seen else "docs",
                     f"Claude Code가 붙임: 메인이 연 {mcwd.name}의 목차라서", f"Attached by Claude Code: the index of {mcwd.name}, where the main opened",
                     "", [(rid, m_index, "attach")])
            readers.append({"id": rid, "kind": "role", "pack": p["id"], "role": r, "label_ko": r, "label_en": r, "model": model,
                            "file": str(f), "builtAt": _mtime(f), "parts": parts, "total": sum(x["chars"] for x in parts),
                            "tools": [x.replace("mcp__aide__", "") for x in tools], "missing": missing,
                            "starts": (use.get((rid, None, "start")) or {}).get("n", 0)})
            wire(f"aide:project:{p['id']}", rid, "start", "aide", "code", "역할을 부를 때 프로젝트 카드·역할 카드로", "When the role starts: project card and role card",
                 "aide/src/cc/packs.ts buildPlugins", started)
            wire(f"aide:mem:{p['id']}", rid, "start", "aide", "code", "역할을 부를 때 프로젝트 공통 기억으로", "When the role starts, as its shared memories",
                 "aide/src/v2/context.ts packCard", started)
            wire(f"aide:mem:{p['id']}:{rs}", rid, "start", "aide", "code", "역할을 부를 때 [역할 기억]으로", "When the role starts, as its role memories",
                 "aide/src/v2/context.ts packCard", started)
            if "mcp__aide__read_session" in tools:
                wire("aide:sessions", rid, "tool", "aide", "code", "지시에 경로가 있으면 read_session으로", "By read_session when the instruction names one",
                     "aide/src/cc/packs.ts", [(rid, "aide:sessions", "read")])
            if "Read" in tools:
                for repo in dict.fromkeys([*p["repos"], str(mcwd)]):
                    fs = f"cc:files:{slug(repo)}"
                    if fs in stores:
                        wire(fs, rid, "tool", "cc", "code", "목차 한 줄이 일과 닿으면 Read로", "With Read when an index line fits the work",
                             "aide/src/cc/packs.ts MEMORY_RULE", [(rid, fs, "read"), (rid, fs, "write")])
            if jobsearch and "mcp__aide__read_posting" in tools:
                wire("aide:profile", rid, "tool", "aide", "code", "read_posting이 공고와 함께 줌", "read_posting gives it with the posting",
                     "aide/src/cc/prompts.ts ROLE_TOOLS", [(rid, "aide:profile", "read")])
            if jobsearch and "mcp__aide__ats_map" in tools:
                wire("aide:profile", rid, "tool", "aide", "code", "ats_map이 '지원자 사실'로 줌", "ats_map gives it as applicant facts",
                     "aide/src/cc/main.ts application()", [(rid, "aide:profile", "read")])
                # D51: code puts the writing guide and the confirmed answers into the form task when a written answer is there
                wire("aide:appeal", rid, "code", "aide", "code", "서술형 칸이 보이면 코드가 넣음 (글쓰기 안내)", "Put in by code when a written-answer field shows (writing guide)",
                     "aide/src/cc/writing-material.ts forForm", [(rid, "aide:appeal", "read")])
                wire("aide:qa", rid, "code", "aide", "code", "서술형 칸이 보이면 회사 전용이 아닌 확인한 답을 코드가 넣음 (각도·말투 참고)",
                     "Put in by code when a written-answer field shows: confirmed answers not tied to one company (angle and tone)",
                     "aide/src/cc/writing-material.ts forForm", [(rid, "aide:qa", "read")])
            if missing:
                checks.append({"level": "warn", "kind": "stale", "readers": [rid], "stores": [f"aide:mem:{p['id']}", f"aide:mem:{p['id']}:{rs}"],
                               "ko": f"{r}: 역할 카드를 만든 뒤 생긴 기억 {len(missing)}개는 아직 이 역할에게 안 가요. 역할 카드는 새 세션이 열리거나 에이드가 다시 켜질 때 다시 만들어요.",
                               "en": f"{r}: {len(missing)} memories written after its card was built have not reached it yet. Cards are rebuilt when a new session opens or Aide restarts."})

        if jobsearch:
            readers.append({"id": "code:jobsearch", "kind": "code", "pack": p["id"], "label_ko": "단축어", "label_en": "Shortcuts",
                            "sub_ko": "'지원할까?' 빠른 판단 · 지원서 엔진 (모델 없이)", "sub_en": "'Apply?' fast judge · form engine (no model)",
                            "parts": [], "total": 0, "tools": []})
            wire("aide:profile", "code:jobsearch", "code", "aide", "code", "빠른 판단과 지원서 엔진이 매번 읽음", "The fast judge and the form engine read it every time",
                 "aide/applicant.py · aide/fill/answer.py")
            wire("aide:qa", "code:jobsearch", "code", "aide", "code", "옛 미리 채우기 길만: 같은 질문에 확인한 답을 다시 씀", "Old prefill path only: a confirmed answer is reused for the same question",
                 "aide/fill/answer.py")

        # ---------------- Claude Code opened directly in the project's repos (by the user, or a script)
        did = f"direct:{p['id']}"
        readers.append({"id": did, "kind": "direct", "pack": p["id"], "label_ko": "Claude Code 직접", "label_en": "Claude Code directly",
                        "sub_ko": "이 저장소에서 앱·터미널로 열 때", "sub_en": "Opened in these repos (app or terminal)", "repos": p["repos"],
                        "parts": [], "total": 0, "tools": []})
        for repo, ids in repo_ids.items():
            for sid in ids:
                k = stores[sid]["kind"]
                if k == "ccindex":
                    wire(sid, did, "start", "cc", "seen" if use.get((did, sid, "attach")) else "docs", "세션을 열 때 (앞 200줄 · 25KB까지)",
                         "At session open (up to 200 lines · 25KB)", DOCS, [(did, sid, "attach")])
                elif k == "ccfiles":
                    wire(sid, did, "tool", "cc", "docs", "필요할 때 Read로 · Claude Code가 여기에 새 기억을 적음", "Read when needed · Claude Code writes new memories here",
                         DOCS, [(did, sid, "read"), (did, sid, "write")])
                elif k == "ccdoc":
                    wire(sid, did, "start", "cc", "seen" if use.get((did, sid, "attach")) else "docs", "세션을 열 때 (저장소 지시)",
                         "At session open (project instructions)", DOCS, [(did, sid, "attach")])
        if ucm:
            wire("cc:user", did, "start", "cc", "docs", "어느 저장소에서든 세션을 열 때", "At every session open", DOCS, [(did, "cc:user", "attach")])

        # ---------------- overlaps and gaps
        if m_index and str(mcwd) not in p["repos"]:  # the main folder's index reaches this project's roles too, unrelated
            share = [round(100 * next(x["chars"] for x in r["parts"] if x["key"] == "ccmain") / r["total"]) for r in readers
                     if r["kind"] == "role" and r["total"] and any(x["key"] == "ccmain" for x in r["parts"])]
            if share:
                pct = f"{min(share)}" if min(share) == max(share) else f"{min(share)}~{max(share)}"
                checks.append({"level": "warn", "kind": "foreign", "stores": [m_index], "readers": [r["id"] for r in readers if r["kind"] == "role"],
                               "ko": f"이 프로젝트 역할들도 {mcwd.name} 목차({stores[m_index]['chars']:,}자)를 받아요. 메인이 그 폴더에서 열려서 Claude Code가 모든 역할에게 붙이는데, {_label(p)} 일과 상관없는 그 글이 역할이 받는 글의 {pct}%예요.",
                               "en": f"This project's roles get the {mcwd.name} index too ({stores[m_index]['chars']:,} characters): the main opens in that folder, so Claude Code attaches it to every role. Unrelated to {_label(p, 'en')}, it is {pct}% of what a role gets."})
        for repo in p["repos"]:
            s = stores.get(f"cc:index:{slug(repo)}")
            if not s or not s["aideCut"]:
                continue
            dup = slug(repo) == mslug and bool(m_index)
            checks.append({"level": "info" if dup else "warn", "kind": "cut", "stores": [s["id"]], "readers": [x["id"] for x in readers if x["kind"] == "role"],
                           "ko": f"{Path(repo).name} 목차는 {s['count']}줄 {s['chars']:,}자인데, 에이드는 역할 카드에 앞 {INDEX_CAP:,}자({s['aideLines']}줄)만 옮겨요."
                                 + (f" 다만 {Path(repo).name}{_josa(Path(repo).name, '은', '는')} 메인이 여는 폴더라 Claude Code가 목차 전체를 역할마다 또 붙여서, 역할은 같은 목차를 두 번 받아요 (앞 {s['aideLines']}줄이 겹침)." if dup else " 나머지 줄은 역할에게 안 가요."),
                           "en": f"The {Path(repo).name} index is {s['count']} lines, {s['chars']:,} characters; Aide copies only the first {INDEX_CAP:,} ({s['aideLines']} lines) into role cards."
                                 + (f" But {Path(repo).name} is where the main opens, so Claude Code attaches the whole index to every role as well: roles get it twice (the first {s['aideLines']} lines overlap)." if dup else " The rest never reaches the roles.")})
        for repo, ids in repo_ids.items():
            for sid in ids:
                s = stores[sid]
                if s["kind"] == "ccdoc" and sid not in aide_attached:
                    n = (use.get((did, sid, "attach")) or {}).get("n", 0)
                    checks.append({"level": "warn", "kind": "notread", "stores": [sid], "readers": ["main"] + [x["id"] for x in readers if x["kind"] == "role"],
                                   "ko": f"{Path(repo).name}의 {Path(s['path']).name}는 에이드 메인과 역할이 안 읽어요: 에이드는 Claude Code를 설정 출처 없이(--setting-sources \"\") 열어요."
                                         + (f" 지난 {DAYS}일 이 저장소에서 직접 연 Claude Code에는 {n}번 붙었어요." if n else " Claude Code를 이 저장소에서 직접 열 때만 읽혀요."),
                                   "en": f"{Path(repo).name}'s {Path(s['path']).name} is not read by Aide's main or roles: Aide opens Claude Code with no setting sources."
                                         + (f" In the last {DAYS} days it was attached {n} times to Claude Code opened directly in this repo." if n else " Only Claude Code opened directly in this repo reads it.")})
                if s["kind"] == "ccnone":
                    checks.append({"level": "info", "kind": "none", "stores": [sid], "readers": [],
                                   "ko": f"{Path(repo).name} 저장소에는 Claude Code 기억이 없어요.",
                                   "en": f"The {Path(repo).name} repo has no Claude Code memory."})
                if s["kind"] == "ccfiles":
                    unl = [f for f in s["files"] if not f["listed"]]
                    if unl:
                        checks.append({"level": "info", "kind": "unlisted", "stores": [sid], "readers": [],
                                       "ko": f"{Path(repo).name} 기억 파일 {len(unl)}개는 목차에 줄이 없어서, 목차만 받는 메인과 역할은 있는 줄 몰라요: " + ", ".join(f["file"] for f in unl[:4]) + ("…" if len(unl) > 4 else ""),
                                       "en": f"{len(unl)} {Path(repo).name} memory files have no index line, so the main and roles, who get the index only, do not know them: " + ", ".join(f["file"] for f in unl[:4]) + ("…" if len(unl) > 4 else "")})
    # the 'everywhere' shelf and the tone notes reach the main only
    checks.append({"level": "info", "kind": "meonly", "stores": ["aide:mem:me", "aide:me"], "readers": ["main"],
                   "ko": "'모든 일'과 말투는 메인만 세션을 열 때 읽어요. 역할 카드에는 안 들어가서, 역할은 메인이 지시에 적어 줄 때만 알아요.",
                   "en": "'Everywhere' and the tone notes are read by the main only, at session open. Role cards do not carry them: a role knows them only if the main puts them in its instruction."})
    if sess and sess["texts"]["me"]:  # remembered after the open session started: the main reads it from the next session
        late = [m for m in me_pack.get("memories") or [] if str(m.get("text", ""))[:120] not in sess["texts"]["me"]]
        if late:
            checks.append({"level": "warn", "kind": "stale", "stores": ["aide:mem:me"], "readers": ["main"],
                           "ko": f"'모든 일' 기억 {len(late)}개는 지금 메인 세션이 열린 뒤에 생겨서, [나]에는 아직 없어요. 다음 세션부터 들어가요 (그 전엔 이 세션의 대화로만 알아요).",
                           "en": f"{len(late)} 'Everywhere' memories were written after the open main session started, so its me block lacks them. They go in from the next session."})
    # Claude Code memory of folders no project lists: nothing in Aide reads it
    listed = {slug(r) for x in projects for r in x["repos"]} | {mslug}
    lone = []
    for d in sorted(CLAUDE_PROJECTS.iterdir()) if CLAUDE_PROJECTS.is_dir() else []:
        idx = d / "memory" / "MEMORY.md"
        if d.name in listed or not idx.is_file() or "scratch-workspaces" in d.name or d.name.startswith("-private-"):
            continue
        n = len(idx.read_text(errors="replace").strip().splitlines())
        if n:
            lone.append({"slug": d.name, "cwd": aide._claude_cwd(d) or "", "lines": n, "path": str(idx)})
    if lone:
        names = ", ".join(f"{_short(x['cwd'] or x['slug'])} {x['lines']}" for x in lone)
        checks.append({"level": "info", "kind": "lone", "stores": [], "readers": [], "lone": lone,
                       "ko": f"어느 프로젝트에도 안 묶인 Claude Code 기억 (줄 수): {names}. 에이드는 안 읽어요. 필요하면 그 파일을 에이드 칸에 걸거나, 그 폴더를 프로젝트 저장소에 넣으세요.",
                       "en": f"Claude Code memory no project lists (lines): {names}. Aide does not read it. Link a file into an Aide shelf, or add the folder to a project's repos."})

    with _ACC_LOCK:
        acc = {"at": _ACC["at"], "running": _ACC["running"]}
    return {"at": datetime.now(timezone.utc).isoformat(), "home": _short(home), "mainCwd": str(mcwd), "days": days, "window": DAYS,
            "projects": [{k: x[k] for k in ("id", "name", "name_ko", "name_en", "plugin", "roles", "repos")} for x in projects],
            "project": p["id"] if p else None, "stores": stores, "readers": readers, "wires": wires, "checks": checks,
            "session": {k: v for k, v in (sess or {}).items() if k != "texts"} if sess else None,
            "pluginsAt": _mtime(home / "plugins"), "indexCap": INDEX_CAP, "access": acc}


def text_of(reader, key):
    """The text one reader got for one part, as it got it: the main session's first message, the main's instructions, a role's
    agent file, or the Claude Code index Claude Code attached."""
    home, _ = aide.aide_home()
    idx = CLAUDE_PROJECTS / slug(main_cwd()) / "memory" / "MEMORY.md"
    if key in ("ccindex", "ccmain"):
        return {"text": idx.read_text(errors="replace") if idx.is_file() else "", "path": str(idx)}
    if reader == "main":
        if key == "rules":
            try:
                return {"text": _run_prompts(text=True).get("text", ""), "path": str(_prompts_ts())}
            except (OSError, subprocess.TimeoutExpired, ValueError, IndexError):
                return {"text": "", "path": str(_prompts_ts())}
        sess = main_session()
        if not sess or key not in sess["texts"]:
            return {"text": "", "path": ""}
        return {"text": sess["texts"][key], "path": sess["file"]}
    m = re.match(r"^role:([a-z0-9-]+):([a-z0-9-]+)$", str(reader or ""))
    if not m:
        raise ValueError("unknown reader")
    f = home / "plugins" / m.group(1) / "agents" / f"{m.group(2)}.md"
    text = f.read_text(errors="replace") if f.is_file() else ""
    if not text:
        return {"text": "", "path": str(f)}
    a = _agent_parts(text)
    if key in ("me", "pack", "shared", "role"):
        return {"text": a["texts"][key], "path": str(f)}
    if key == "card":
        return {"text": "\n".join(x for x in (a["texts"]["card"], a["texts"]["repos"]) if x), "path": str(f)}
    if key == "rules":
        t = a["head"]
        for v in a["texts"].values():
            if v:
                t = t.replace(v, "")
        return {"text": re.sub(r"\n{3,}", "\n\n", t).strip(), "path": str(f)}
    if key.startswith("doc:"):
        got = next((v[0] for path, v in a["instr"].items() if _doc_store(path) == key[4:]), "")
        return {"text": got, "path": str(f)}
    if key.startswith("cc:"):
        proj = next((x for x in _projects(home) if x["plugin"] == m.group(1)), None)
        got = next((v for r, v in _cc_block_parts(a["ccblock"], (proj or {}).get("repos") or []).items() if slug(r) == key[3:]), "")
        return {"text": got, "path": str(f)}
    raise ValueError("unknown part")


# ------------------------------------------------------------------------------------------------ linking a Claude Code memory into an Aide shelf

def link(body):
    """One line in an Aide shelf that points at a Claude Code memory file, which stays as it is: its description and path, so
    whoever reads that shelf (a role, or the main for 'Everywhere') can open it. {path, pack: "me" or a project id, role}."""
    home, _ = aide.aide_home()
    path = Path(os.path.expanduser(str(body.get("path") or ""))).resolve()
    if path.suffix != ".md" or path.parent.name != "memory" or path.parent.parent.parent != CLAUDE_PROJECTS.resolve() or not path.is_file():
        raise KeyError("not a Claude Code memory file")
    meta = _front(path.read_text(errors="replace"))
    pid = str(body.get("pack") or "")
    if pid not in ap.pack_ids(home):
        raise KeyError("no such shelf")
    pk = ap.load_pack(pid, home) or {}
    role = body.get("role") or None
    if role and role not in (pk.get("roles") or []):
        raise KeyError("no such role")
    text = f"{meta.get('description') or meta.get('name') or path.stem} (Claude Code 기억 {_short(path)})"
    if any(m.get("text") == text and (m.get("role") or None) == role for m in pk.get("memories") or []):
        raise ValueError("already there")
    m = {"text": text, "at": datetime.now().strftime("%Y-%m-%d"), "source": "Command Center 기억 지도: Claude Code 기억 걸기"}
    if role:
        m["role"] = role
    pk.setdefault("memories", []).append(m)
    ap.save_pack(pid, pk, home)
    return {"ok": True, "text": text}


# ------------------------------------------------------------------------------------------------ the access log

_ACC = {"files": {}, "events": [], "running": False, "at": 0.0, "error": "", "ms": 0}
_ACC_LOCK = threading.Lock()
_NEED = (b"/memory/", b"/.aide/me/", b"/.aide/projects/", b"mcp__aide__re", b"CLAUDE.md", b"AGENTS.md", b"mcp__aide__ats_map",
         b"mcp__aide__read_posting")
_NEW = "[새 세션]".encode()
_TOP = {}


def _classify(path, home):
    """A file path → (store id, short name) in the map's ids, or None for a file that is not memory."""
    s = str(path)
    if not s:
        return None
    hp, cp = str(home), str(CLAUDE_PROJECTS)
    if s.startswith(cp + "/") and "/memory/" in s and s.endswith(".md"):
        folder, name = s[len(cp) + 1:].split("/", 1)[0], Path(s).name
        return (f"cc:index:{folder}" if name == "MEMORY.md" else f"cc:files:{folder}", name)
    if s == str(USER_CLAUDE_MD):
        return ("cc:user", "CLAUDE.md")
    if s.endswith(("/CLAUDE.md", "/AGENTS.md", "/CLAUDE.local.md")):
        return (_doc_store(s), Path(s).name)
    if s.startswith(hp + "/me/"):
        rest = s[len(hp) + 4:]
        if rest == "me.json":
            return ("aide:me", rest)
        if rest == "memories.json":
            return ("aide:mem:me", rest)
        if rest.startswith("journal"):
            return ("aide:journal", rest)
        if rest.startswith("sessions/"):
            return ("aide:sessions", rest.split("/")[1])
        return None
    if s.startswith(hp + "/projects/"):
        parts = s[len(hp) + 10:].split("/")
        pid = parts[0]
        if parts[1:] == ["project.json"]:
            return (f"aide:project:{pid}", "project.json")
        if len(parts) == 3 and parts[1] == "shared":
            return {"memories.json": (f"aide:mem:{pid}", "shared/memories.json"), "profile.json": ("aide:profile", "profile.json")}.get(parts[2])
        if len(parts) == 4 and parts[1] == "roles":
            return {"memories.json": (f"aide:mem:{pid}:{parts[2]}", f"roles/{parts[2]}/memories.json"), "qa.jsonl": ("aide:qa", "qa.jsonl"),
                    "appeal.md": ("aide:appeal", "appeal.md")}.get(parts[3])
    return None


def _drawer_store(drawer, projects):
    """remember's drawer words ('나', 'Aide', 'Aide·Coder', 'JobSearch') → the store it wrote to (aide src/cc/main.ts remember())."""
    bits = [x.strip() for x in re.split(r"[·/>›]", str(drawer or "")) if x.strip()]
    pack, role = (bits[0] if bits else ""), (bits[1] if len(bits) > 1 else "")
    if not pack or re.match(r"^(나|me)$", pack, re.I):
        return "aide:mem:me"
    if re.search(r"job\s*search|잡\s*서치|구직", pack, re.I):
        return "aide:profile"
    low = pack.lower()
    for x in projects:
        if low in {x["id"], str(x["name"]).lower(), str(x.get("name_ko") or "").lower(), str(x.get("name_en") or "").lower(),
                   *[str(a).lower() for a in x.get("aliases") or []]}:
            return f"aide:mem:{x['id']}" + (f":{ap.role_slug(role)}" if role else "")
    return None


def _top_who(p, real):
    """A top-level transcript: Aide's main, a one-off call by Aide's code, a test run, or Claude Code used directly.
    Aide's main = entrypoint "aide", opened in the live main folder (real), first message "[새 세션]". Runs of Aide in a
    temporary folder (benches) are tests and count nowhere."""
    key = str(p)
    if key in _TOP:
        return _TOP[key]
    entry, cwd, first = "", "", None
    try:
        with open(p, "rb") as fh:
            for i, raw in enumerate(fh):
                if i > 120 or (entry and cwd and first is not None):
                    break
                if not entry:
                    m = re.search(rb'"entrypoint":"([^"]+)"', raw)
                    entry = m.group(1).decode() if m else ""
                if not cwd:
                    m = re.search(rb'"cwd":"([^"]+)"', raw)
                    cwd = m.group(1).decode() if m else ""
                if first is None and b'"type":"user"' in raw and b'"isSidechain":false' in raw:
                    first = _NEW in raw
    except OSError:
        pass
    if re.match(r"^(/private)?/tmp/", cwd):
        who = {"kind": "test"}
    elif entry == "aide":
        who = {"kind": "main", "reader": "main"} if cwd in real and first else {"kind": "aidecall", "cwd": cwd}
    else:
        who = {"kind": "direct", "cwd": cwd, "entry": entry}
    if entry and first is not None:
        _TOP[key] = who
    return who


def _file_who(p, roles_by_slug, real):
    p = Path(p)
    if p.parent.name == "subagents":  # <session>/subagents/agent-<id>.jsonl, its type in agent-<id>.meta.json
        sess = p.parent.parent
        parent = sess.parent / f"{sess.name}.jsonl"
        top = _top_who(parent, real) if parent.is_file() else {"kind": "test"}
        at = str(_read_json(p.with_suffix(".meta.json"), {}).get("agentType") or "")
        if top["kind"] == "main" and re.match(r"^[a-z0-9-]+:[a-z0-9-]+$", at):
            return {"kind": "role", "reader": f"role:{at}"}
        if top["kind"] == "main":
            return {"kind": "helper", "agent": at}  # a built-in agent of the main (web-fetch, ladder…): not a pack role
        return {**top, "agent": at}
    if p.parent.name == "roles":  # a closed session: ~/.aide/me/sessions/<day-id>/roles/<n>-<pack>-<role>.jsonl
        m = re.match(r"^\d+-(.+)\.jsonl$", p.name)
        r = roles_by_slug.get(m.group(1) if m else "")
        return {"kind": "role", "reader": r} if r else {"kind": "helper", "agent": m.group(1) if m else p.stem}
    if p.name == "main.jsonl" and p.parent.parent.name == "sessions":
        return {"kind": "main", "reader": "main"}
    return _top_who(p, real)


def _events_in(raw, who, home, projects):
    """Memory reads, writes and attachments in one transcript line."""
    new = who.get("kind") == "main" and _NEW in raw and b'"type":"user"' in raw
    att = b'"type":"instructions"' in raw
    if not (new or att or (b'"tool_use"' in raw and any(k in raw for k in _NEED))):
        return []
    try:
        d = json.loads(raw)
    except ValueError:
        return []
    at, out = d.get("timestamp") or "", []
    a = d.get("attachment") if isinstance(d.get("attachment"), dict) else None
    if a and a.get("type") == "instructions":
        for f in a.get("files") or []:
            hit = _classify(f.get("path") or "", home)
            if hit:
                out.append({"at": at, "op": "attach", "s": hit[0], "f": hit[1], "d": str(f.get("type") or "")})
    c = (d.get("message") or {}).get("content")
    for b in ([{"type": "text", "text": c}] if isinstance(c, str) else c or []):
        if not isinstance(b, dict):
            continue
        if new and b.get("type") == "text" and str(b.get("text", "")).startswith("[새 세션]"):
            out.append({"at": at, "op": "open", "s": None, "f": "", "d": ""})
            continue
        if b.get("type") != "tool_use":
            continue
        n, inp = str(b.get("name") or ""), b.get("input") or {}
        if n in ("Read", "Write", "Edit", "MultiEdit"):
            hit = _classify(inp.get("file_path") or "", home)
            if hit:
                out.append({"at": at, "op": "read" if n == "Read" else "write", "s": hit[0], "f": hit[1], "d": ""})
        elif n == "mcp__aide__recall":
            out.append({"at": at, "op": "recall", "s": "aide:journal", "f": "", "d": " ".join(str(inp.get(k) or "") for k in ("query", "day")).strip()[:80]})
        elif n == "mcp__aide__read_entry":
            out.append({"at": at, "op": "read", "s": "aide:journal", "f": f"#{inp.get('id', '')}", "d": ""})
        elif n == "mcp__aide__read_session":
            out.append({"at": at, "op": "read", "s": "aide:sessions", "f": Path(str(inp.get("path") or "")).parent.name, "d": ""})
        elif n == "mcp__aide__remember":
            out.append({"at": at, "op": "remember", "s": _drawer_store(inp.get("drawer"), projects), "f": str(inp.get("drawer") or ""),
                        "d": str(inp.get("text") or "")[:160]})
        elif n in ("mcp__aide__read_posting", "mcp__aide__ats_map"):
            out.append({"at": at, "op": "read", "s": "aide:profile", "f": n.split("__")[-1], "d": ""})
    for e in out:
        e.update({k: v for k, v in who.items() if k in ("kind", "reader", "cwd", "agent")})
    return out


def _scan():
    t0 = time.time()
    try:
        home, _ = aide.aide_home()
        projects = _projects(home)
        roles_by_slug = {f"{x['plugin']}-{plugin_id(r)}": f"role:{x['plugin']}:{plugin_id(r)}" for x in projects for r in x["roles"]}
        real = {str(main_cwd()), str(home / "work" / "cc")}  # where the live Aide's main opens, now and in older versions
        cutoff = time.time() - DAYS * 86400
        since = datetime.fromtimestamp(cutoff, timezone.utc).isoformat()
        cands = []
        if CLAUDE_PROJECTS.is_dir():
            for d in CLAUDE_PROJECTS.iterdir():
                if d.is_dir():
                    cands += list(d.glob("*.jsonl")) + list(d.glob("*/subagents/*.jsonl"))
        sd = ap.sessions_dir(home)
        if sd.is_dir():
            cands += list(sd.glob("*/main.jsonl")) + list(sd.glob("*/roles/*.jsonl"))
        files, seen = _ACC["files"], set()
        for f in cands:
            try:
                st = f.stat()
            except OSError:
                continue
            if st.st_mtime < cutoff:
                continue
            key = str(f)
            seen.add(key)
            c = files.get(key)
            if c and c["size"] == st.st_size:
                continue
            if not c or st.st_size < c["size"]:
                c = {"size": 0, "off": 0, "events": [], "who": None}
            who = c["who"] or _file_who(f, roles_by_slug, real)
            events, off = list(c["events"]), c["off"]
            with open(f, "rb") as fh:
                fh.seek(off)
                for raw in fh:
                    if not raw.endswith(b"\n"):
                        break  # a line still being written: read it next time
                    off += len(raw)
                    events += _events_in(raw, who, home, projects)
            files[key] = {"size": st.st_size, "off": off, "events": events, "who": who}
        for key in [k for k in files if k not in seen]:
            del files[key]
        # role starts (~/.aide/tasks.jsonl): each start hands the role its card, with the shared and role memories in it
        plug = {}
        for x in projects:
            for nm in [x["name"], x["id"], *(x.get("aliases") or [])]:
                plug[str(nm).lower()] = x["plugin"]
        starts = []
        tf = home / "tasks.jsonl"
        if tf.is_file():
            for line in tf.read_text(errors="replace").splitlines():
                try:
                    t = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(t, dict) or t.get("status") != "running" or str(t.get("at", "")) < since:
                    continue
                pid = plug.get(str(t.get("pack") or "").lower())
                if pid and t.get("role"):
                    starts.append({"at": t["at"], "op": "start", "kind": "role", "reader": f"role:{pid}:{plugin_id(t['role'])}",
                                   "s": None, "f": "", "d": str(t.get("goal") or "")[:120], "model": t.get("model") or ""})
        evs = [e for c in files.values() for e in c["events"] if str(e.get("at", "")) >= since] + starts
        evs.sort(key=lambda e: e.get("at", ""))
        with _ACC_LOCK:
            _ACC["events"] = evs
            _ACC["at"] = time.time()
            _ACC["error"] = ""
    except Exception as e:  # keep the page working; say what broke
        _ACC["error"] = f"{type(e).__name__}: {e}"
    finally:
        _ACC["ms"] = int((time.time() - t0) * 1000)
        _ACC["running"] = False


def access(refresh=False, wait=False):
    """The memory reads and writes of the last DAYS days, newest last. Scanned in a background thread (the first scan reads
    every transcript of the window, later ones only what was appended); while it runs, the page asks again."""
    stale = time.time() - _ACC["at"] > 60
    th = None
    with _ACC_LOCK:
        if (refresh or stale) and not _ACC["running"]:
            _ACC["running"] = True
            th = threading.Thread(target=_scan, daemon=True)
            th.start()
    if th and wait:
        th.join()
    with _ACC_LOCK:
        return {"running": _ACC["running"], "at": _ACC["at"], "days": DAYS, "ms": _ACC["ms"], "error": _ACC["error"],
                "files": len(_ACC["files"]), "events": list(_ACC["events"])}


if __name__ == "__main__":
    import sys
    from collections import Counter
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "access":
        r = access(refresh=True, wait=True)
        print(f"{len(r['events'])} events from {r['files']} files in {r['ms']} ms {r['error']}")
        for k, n in Counter((e.get("reader") or e.get("kind"), e.get("op"), e.get("s")) for e in r["events"]).most_common(60):
            print(n, k)
    else:
        access(refresh=True, wait=True)
        print(json.dumps(build(cmd or None), ensure_ascii=False, indent=1))
