"""Where Aide keeps its memory: every path in one place (Python side; the aide repo's src/aide-paths.ts is the twin).

Under ~/.aide (or AIDE_HOME), laid out 2026-12-03 by project:

  me/                         about the user, for every project
    me.json                   name, tastes, notes ("speaks Korean, briefly")
    memories.json             the "me" drawer: memories for every project
    journal.jsonl             what was done, one line each (was log.jsonl)
    sessions/                 closed work sessions (the journal's session lines point here)
  projects/<id>/              one project (= pack); its memories never mix with another project's
    project.json              name, aliases, summary, repos, roles, places
    shared/memories.json      memories every role of the project reads
    roles/<role>/memories.json  memories of one role (role folder = role name in lower-case-dashes)
  me/memory-ids.json          memory line numbers: the last one given per prefix (me, a project id, a role)
  projects/jobsearch/         the job search keeps its own material too
    shared/profile.json       the applicant's profile (aide/applicant.py is its only writer)
    roles/application-writer/qa.jsonl   answers written on applications
    roles/application-writer/appeal.md  appeal points and how to write
    files/  applications/

A home that has not been moved yet (the flat layout: profile.json, packs/*.json, log.jsonl at the top, e.g. a night
or test home) still works: legacy() decides once for the whole home, and then every path is the old one.

A pack is read back as one dict ({name, aliases, roles, memories: [...]} with each role memory carrying "role"), the
shape the code used when a pack was one file, so callers do not change.
"""
import json
import os
import threading
import re
import time
from contextlib import contextmanager
from pathlib import Path

JOBSEARCH = "jobsearch"
WRITER = "Application Writer"


def cc_root() -> Path:
    """This copy of Command Center (the folder above aide/)."""
    return Path(os.environ.get("CC_DIR") or Path(__file__).resolve().parent.parent)


def aide_repo() -> Path:
    """The Aide code folder: AIDE_DIR, else the folder named aide next to Command Center, else the folder that holds Command Center (the repo layout)."""
    if os.environ.get("AIDE_DIR"):
        return Path(os.environ["AIDE_DIR"]).expanduser()
    sib = cc_root().parent / "aide"
    return sib if sib.is_dir() else cc_root().parent


def home() -> Path:
    return Path(os.path.expanduser(os.environ.get("AIDE_HOME") or "~/.aide"))


def _h(h=None) -> Path:
    return Path(h) if h else home()


def role_slug(name: str) -> str:
    return re.sub(r"[^a-z0-9가-힣]+", "-", str(name or "").lower()).strip("-") or "role"


def moved(h=None) -> bool:
    return projects_dir(h).is_dir() or me_dir(h).is_dir()


def legacy(h=None) -> bool:
    """A home still in the flat layout (decided once for the whole home, never file by file): not moved, and
    something of the old layout is at its top. A new, empty home uses the project layout."""
    r = _h(h)
    return not moved(h) and any((r / n).exists() for n in ("profile.json", "log.jsonl", "packs", "me.json", "qa.jsonl"))


def _or_old(new: Path, old: Path, h=None) -> Path:
    return old if legacy(h) else new


# ---------------------------------------------------------------- me

def me_dir(h=None) -> Path: return _h(h) / "me"
def me_file(h=None) -> Path: return _or_old(me_dir(h) / "me.json", _h(h) / "me.json", h)
def me_memories(h=None) -> Path: return _or_old(me_dir(h) / "memories.json", _h(h) / "packs" / "me.json", h)
def journal(h=None) -> Path: return _or_old(me_dir(h) / "journal.jsonl", _h(h) / "log.jsonl", h)
def sessions_dir(h=None) -> Path: return _or_old(me_dir(h) / "sessions", _h(h) / "sessions", h)


# ---------------------------------------------------------------- projects

def projects_dir(h=None) -> Path: return _h(h) / "projects"
def project_dir(pid: str, h=None) -> Path: return projects_dir(h) / str(pid).lower()
def project_file(pid: str, h=None) -> Path: return project_dir(pid, h) / "project.json"
def shared_dir(pid: str, h=None) -> Path: return project_dir(pid, h) / "shared"
def role_dir(pid: str, role: str, h=None) -> Path: return project_dir(pid, h) / "roles" / role_slug(role)


# JobSearch material
def profile(h=None) -> Path: return _or_old(shared_dir(JOBSEARCH, h) / "profile.json", _h(h) / "profile.json", h)
def qa(h=None) -> Path: return _or_old(role_dir(JOBSEARCH, WRITER, h) / "qa.jsonl", _h(h) / "qa.jsonl", h)
def appeal(h=None) -> Path: return _or_old(role_dir(JOBSEARCH, WRITER, h) / "appeal.md", _h(h) / "appeal.md", h)
def files_dir(h=None) -> Path: return _or_old(project_dir(JOBSEARCH, h) / "files", _h(h) / "files", h)
def applications_dir(h=None) -> Path: return _or_old(project_dir(JOBSEARCH, h) / "applications", _h(h) / "applications", h)


def setup_answers(pid: str, h=None) -> dict:
    """A pack's setup answers (projects/<id>/setup.json, pack split step 2, 2026-12-07): the user's own Mac paths."""
    if legacy(h):
        return {}
    try:
        a = json.loads((project_dir(pid, h) / "setup.json").read_text()).get("answers") or {}
    except (OSError, ValueError, AttributeError):
        return {}
    return a if isinstance(a, dict) else {}


def _read(p: Path, fallback):
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return fallback


def _write(p: Path, data):
    p.parent.mkdir(parents=True, exist_ok=True)
    # one of its own for each writer: the server answers several requests at once, and two sharing one name lost an answer
    tmp = p.with_name(f"{p.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(p)


# ---------------------------------------------------------------- memory line numbers (D39; twin of aide src/aide-paths.ts)
# Every line has an id "<prefix>-<n>": me, the project id (shared), or the role folder name. One count per prefix; the
# last number given is written to me/memory-ids.json before the line, so a deleted number never comes back. A line keeps
# its id when edited or moved. Same file and same lock as Aide's side.

def memory_ids(h=None) -> Path: return me_dir(h) / "memory-ids.json"


# Claude Code instructions carried into Aide (twin of aide src/aide-paths.ts; aide src/instr-sources.ts, cc/instr.py):
# the paragraph fingerprints Aide last saw, and the proposals the user takes or drops
def instr_sources(h=None) -> Path: return me_dir(h) / "instr-sources.json"
def instr_proposals(h=None) -> Path: return me_dir(h) / "instr-proposals.json"


@contextmanager
def _ids_lock(h=None):
    lock = me_dir(h) / "memory-ids.lock"
    lock.parent.mkdir(parents=True, exist_ok=True)
    for i in range(201):
        try:
            os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
            break
        except FileExistsError:
            if i == 200:
                raise
            try:
                if time.time() - lock.stat().st_mtime > 10:  # left by a process that died
                    lock.unlink(missing_ok=True)
            except OSError:
                pass
            time.sleep(0.01)
    try:
        yield
    finally:
        lock.unlink(missing_ok=True)


def _all_lines(h=None) -> list:
    out = []
    files = [me_dir(h) / "memories.json", *projects_dir(h).glob("*/shared/memories.json"), *projects_dir(h).glob("*/roles/*/memories.json")]
    for f in files:
        d = _read(f, [])
        out += d.get("memories") or [] if isinstance(d, dict) else d
    return out


def _number(pid: str, mems: list, h=None):
    """Give the lines without a number one (in place). If that fails the lines stay as they are: a memory write never
    fails because of its number, and the next write numbers them."""
    need = [m for m in mems if not m.get("id")]
    if not need:
        return
    try:
        with _ids_lock(h):
            f = memory_ids(h)
            last = json.loads(f.read_text()) if f.is_file() else {}
            seen = mems if f.is_file() else mems + _all_lines(h)  # no record yet: count what every drawer holds
            given = []
            for m in need:
                prefix = "me" if pid == "me" else role_slug(m["role"]) if m.get("role") else pid
                used = [int(x.group(1)) for x in (re.fullmatch(re.escape(prefix) + r"-(\d+)", str(s.get("id") or "")) for s in seen) if x]
                last[prefix] = max([int(last.get(prefix) or 0), *used]) + 1
                given.append(f"{prefix}-{last[prefix]}")
            _write(f, last)
            for m, i in zip(need, given):
                m["id"] = i
    except (OSError, ValueError, TypeError, AttributeError) as e:
        print(f"memory line not numbered: {str(e)[:120]}")


def pack_ids(h=None) -> list:
    """Every project id, then "me" (the drawer every project shares)."""
    if legacy(h):
        d = _h(h) / "packs"
        return sorted(f.stem for f in d.glob("*.json")) if d.is_dir() else []
    d = projects_dir(h)
    ids = sorted(p.name for p in d.iterdir() if (p / "project.json").is_file()) if d.is_dir() else []
    return ids + (["me"] if me_memories(h).is_file() else [])


def load_pack(pid: str, h=None):
    """One pack in its old one-file shape, or None."""
    pid = str(pid).lower()
    if legacy(h):
        p = _read(_h(h) / "packs" / f"{pid}.json", None)
        return None if p is None else {"name": pid, "aliases": [], **p, "memories": p.get("memories") or []}
    if pid == "me":
        m = _read(me_memories(h), None)
        return None if m is None else {"name": "me", "aliases": [], **m, "memories": m.get("memories") or []}
    meta = _read(project_file(pid, h), None)
    if meta is None:
        return None
    mems = list(_read(shared_dir(pid, h) / "memories.json", []))
    names = {role_slug(r): r for r in meta.get("roles") or []}
    rd = project_dir(pid, h) / "roles"
    slugs = [role_slug(r) for r in meta.get("roles") or []]
    if rd.is_dir():
        slugs += sorted(p.name for p in rd.iterdir() if p.is_dir() and p.name not in slugs)
    for s in slugs:
        for m in _read(rd / s / "memories.json", []):
            mems.append({**m, "role": m.get("role") or names.get(s, s)})
    return {"name": pid, "aliases": [], **meta, "memories": mems}


def save_pack(pid: str, pack: dict, h=None):
    """Write a pack back: meta to project.json, memories split into shared/ and roles/<role>/."""
    pid = str(pid).lower()
    pack = dict(pack)
    mems = pack.pop("memories", []) or []
    pack.pop("id", None)
    if legacy(h):
        _write(_h(h) / "packs" / f"{pid}.json", {**pack, "memories": mems})
        return
    _number(pid, mems, h)
    if pid == "me":
        _write(me_memories(h), {**pack, "memories": mems})
        return
    _write(project_file(pid, h), pack)
    _write(shared_dir(pid, h) / "memories.json", [m for m in mems if not m.get("role")])
    by = {}
    for m in mems:
        if m.get("role"):
            by.setdefault(role_slug(m["role"]), []).append(m)
    rd = project_dir(pid, h) / "roles"
    for s in set(by) | ({p.name for p in rd.iterdir() if (p / "memories.json").is_file()} if rd.is_dir() else set()):
        _write(rd / s / "memories.json", by.get(s, []))
