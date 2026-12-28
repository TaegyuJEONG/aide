"""Packs, read only (step 1 of the pack split).

A pack is a folder: a real Claude Code plugin (.claude-plugin/plugin.json, agents/, skills/) plus aide-pack.json, the
manifest only Aide reads (roles, tools, screens, setup questions, memory format, hands, confirmations, voice shortcuts).
Pack folders live in the Aide repo, <aide repo>/packs/<id>/ (not ~/.aide/plugins: that is rebuilt every session).

Nothing here runs pack code. It writes one thing: a setup answer the user picked on the pack card (set_answer, the pack
drawer's setup.json). For the Aide › Packs view it adds what it can check by itself:
  - every file the manifest points to exists inside the pack folder
  - no personal trace in the folder (a Mac home path or the user's account name): the user's data belongs in ~/.aide
"""
import getpass
import json
import os
import re
from pathlib import Path

from .aide import AIDE_DIR, aide_home

PACKS = Path(os.environ.get("AIDE_PACKS_DIR", AIDE_DIR / "packs"))
_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
_TEXT = {".json", ".md", ".txt", ".py", ".ts", ".js", ".mjs"}


def _refs(m):
    """Every "./..." path the manifest names."""
    out = []

    def walk(x):
        if isinstance(x, str) and x.startswith("./"):
            out.append(x)
        elif isinstance(x, dict):
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(m)
    return out


def _traces(folder):
    user = getpass.getuser()
    pat = re.compile(r"/Users/[^/\s\"']+|" + re.escape(user), re.I) if len(user) >= 4 else re.compile(r"/Users/[^/\s\"']+")
    found = []
    for f in sorted(folder.rglob("*")):
        if not f.is_file() or f.suffix not in _TEXT:
            continue
        try:
            text = f.read_text(errors="replace")
        except OSError:
            continue
        hits = {m.group(0) for m in pat.finditer(text)}
        if hits:
            found.append({"file": str(f.relative_to(folder)), "count": sum(1 for _ in pat.finditer(text))})
    return found


def _one(folder):
    try:
        m = json.loads((folder / "aide-pack.json").read_text())
    except (OSError, ValueError) as e:
        return {"id": folder.name, "error": f"aide-pack.json: {type(e).__name__}"}
    if not isinstance(m, dict) or m.get("id") != folder.name or not _ID.match(folder.name):
        return {"id": folder.name, "error": "aide-pack.json: id must be the folder name"}
    try:
        plugin = json.loads((folder / ".claude-plugin" / "plugin.json").read_text())
    except (OSError, ValueError):
        plugin = None
    root = folder.resolve()
    missing = []
    for ref in dict.fromkeys(_refs(m)):
        p = (folder / ref).resolve()
        if root not in p.parents and p != root or not p.exists():
            missing.append(ref)
    files = sum(1 for f in folder.rglob("*") if f.is_file())
    checks = {"missing": missing, "traces": _traces(folder), "files": files}
    checks["ok"] = bool(plugin) and not missing and not checks["traces"]
    ans = answers(m)
    setup = [{**s, **({"value": _short(ans[s["id"]])} if s.get("id") in ans and s.get("type") in ("file", "directory") else {}),
              "filled": (s.get("id") in ans) if "default_from" in s else _filled(m, s), "answered": s.get("id") in _saved(m)}
             for s in m.get("setup", []) if isinstance(s, dict)]
    return {**m, "setup": setup, "plugin": plugin, "checks": checks, "folder": f"packs/{folder.name}"}


def _drawer(m):
    """The pack's drawer in Aide's memory ("~/.aide/…" in the manifest means Aide's home, wherever it is)."""
    d = str((m.get("memory") or {}).get("drawer") or "")
    if not d.startswith("~/.aide/"):
        return None
    home = aide_home()[0]
    p = (home / d[len("~/.aide/"):]).resolve()
    return p if home.resolve() in p.parents else None


def _filled(m, s):
    """Is this setup answer there yet? Read only: a file in the drawer, or a non-empty value in one of its JSON files.
    None when the manifest does not say how to tell."""
    how, drawer = s.get("filled_by"), _drawer(m)
    if not isinstance(how, dict) or drawer is None:
        return None
    try:
        if how.get("file"):
            f = (drawer / how["file"]).resolve()
            return drawer in f.parents and f.is_file() and f.stat().st_size > 0
        if how.get("json") and how.get("key"):
            f = (drawer / how["json"]).resolve()
            if drawer not in f.parents:
                return None
            v = json.loads(f.read_text())
            for k in str(how["key"]).split("."):
                v = v.get(k) if isinstance(v, dict) else None
            return v not in (None, "", [], {})
    except (OSError, ValueError):
        return False
    return None


# ---------------------------------------------------------------- setup answers (step 2: the user's own Mac paths)
# Saved in the pack's drawer, setup.json {"answers": {id: value}}; until the user answers, read where the answer lived before
# (the setup item's default_from). The Aide side reads the same (aide src/cc/packfolder.ts answers, aide-paths profileFiles).

def _saved(m):
    d = _drawer(m)
    try:
        a = json.loads((d / "setup.json").read_text()).get("answers") if d else None
    except (OSError, ValueError, AttributeError):
        a = None
    return a if isinstance(a, dict) else {}


def _dig(v, key):
    for k in str(key).split("."):
        v = v.get(k) if isinstance(v, dict) else None
    return v


def answers(m):
    """id -> answer (paths made whole: ~ and drawer-relative)."""
    d, saved, out = _drawer(m), _saved(m), {}
    for s in m.get("setup", []):
        if not isinstance(s, dict) or not s.get("id"):
            continue
        v, src = saved.get(s["id"]), s.get("default_from") or {}
        if (v in (None, "")) and d and src.get("json") and src.get("key"):
            try:
                v = _dig(json.loads((d / src["json"]).read_text()), src["key"])
            except (OSError, ValueError):
                v = None
        if isinstance(v, str) and v.strip():
            v = v.strip().split(" (")[0].strip()
            if s.get("type") in ("file", "directory"):
                v = str(Path(v).expanduser()) if v.startswith(("~", "/")) else str(d / v)
            out[s["id"]] = v
    return out


def _short(path):
    """A path as the card shows it: under the home folder with ~."""
    h = str(Path.home())
    return "~" + path[len(h):] if path == h or path.startswith(h + "/") else path


def set_answer(pid, sid, value):
    """The user picked a path on the pack card. Only file and folder questions; the path must exist. Empty value: back to
    where it was read before. Writes only the pack drawer's setup.json (a new file the first time)."""
    folder = PACKS / str(pid)
    if not _ID.match(str(pid)) or not folder.is_dir():
        return {"ok": False, "why": "no such pack"}
    m = json.loads((folder / "aide-pack.json").read_text())
    s = next((x for x in m.get("setup", []) if isinstance(x, dict) and x.get("id") == sid), None)
    if not s or s.get("type") not in ("file", "directory"):
        return {"ok": False, "why": "not a path question"}
    d = _drawer(m)
    if d is None:
        return {"ok": False, "why": "no drawer"}
    value = str(value or "").strip().strip("'\"")
    if value:
        p = Path(value).expanduser()
        if not p.is_absolute() or not (p.is_file() if s["type"] == "file" else p.is_dir()):
            return {"ok": False, "why": "파일이 없어요" if s["type"] == "file" else "Folder not found"}
        value = _short(str(p.resolve()))
    f = d / "setup.json"
    try:
        data = json.loads(f.read_text())
    except (OSError, ValueError):
        data = {}
    a = data.get("answers") if isinstance(data.get("answers"), dict) else {}
    if value:
        a[sid] = value
    else:
        a.pop(sid, None)
    data["answers"] = a
    d.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")
    os.replace(tmp, f)
    return {"ok": True, "value": value}


def all_packs():
    if not PACKS.is_dir():
        return {"dir": str(PACKS), "packs": []}
    return {"dir": str(PACKS), "packs": [_one(f) for f in sorted(PACKS.iterdir()) if f.is_dir() and not f.name.startswith(".")]}
