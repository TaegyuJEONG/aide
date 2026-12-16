"""Index and search Claude Code and Codex conversations on this Mac.

Both tools keep one JSONL file per session. We only read them.
"""
import json
import os
import re
import subprocess
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

from cc.projects import project_for_path

HOME = Path.home()
CLAUDE_DIR = HOME / ".claude/projects"
CODEX_DIR = HOME / ".codex/sessions"

# Codex wraps approval-review and context turns as "user" messages; they are not the user's words.
_NOISE_PREFIXES = ("The following is the Codex agent history", "<", "# AGENTS.md", "Caveat:",
                   "This session is being continued")

_index_cache = {"at": 0.0, "items": []}
_file_cache = {}  # path -> ((mtime, size), summary): a file read once is read again only after it changes


def _session_files(days):
    cutoff = time.time() - days * 86400
    for root, tool in ((CLAUDE_DIR, "claude"), (CODEX_DIR, "codex")):
        if not root.exists():
            continue
        for path in root.rglob("*.jsonl"):
            # Subagent transcripts are automated runs, not the user's conversations.
            if "/subagents/" in str(path):
                continue
            try:
                if path.stat().st_mtime >= cutoff:
                    yield tool, path
            except OSError:
                continue


def _user_text(tool, record):
    if tool == "claude":
        if record.get("type") != "user" or record.get("isMeta"):
            return None
        content = (record.get("message") or {}).get("content")
        if isinstance(content, list):
            content = " ".join(c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text")
    else:
        payload = record.get("payload") or {}
        if payload.get("type") != "user_message":
            return None
        content = payload.get("message")
    if not isinstance(content, str):
        return None
    content = content.strip()
    if not content or content.startswith(_NOISE_PREFIXES):
        return None
    return content


def _cwd(tool, record):
    if tool == "claude":
        return record.get("cwd")
    payload = record.get("payload") or {}
    if record.get("type") == "session_meta":
        return payload.get("cwd")
    return None


def _summarise(tool, path):
    """First real user message, cwd, start and end time of one session file."""
    cwd = None
    first = None
    count = 0
    start = end = None
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                record = json.loads(line)
            except ValueError:
                continue
            ts = record.get("timestamp")
            if ts:
                start = start or ts
                end = ts
            cwd = cwd or _cwd(tool, record)
            text = _user_text(tool, record)
            if text:
                count += 1
                first = first or text
    if not first:
        return None
    return {
        "tool": tool,
        "path": str(path),
        "cwd": cwd or "",
        "project": project_for_path(cwd or str(path)),
        "title": _readable_title(first)[:160],
        "messages": count,
        "start": start,
        "end": end,
    }


_URL = re.compile(r"https?://\S+")
_PATH = re.compile(r"@?\"?(?:~|/Users)/\S+")


def _readable_title(text):
    """A session's first message without pasted links and file paths; '<domain> link' if nothing else."""
    rest = " ".join(_PATH.sub(" ", _URL.sub(" ", text)).split())
    if len(rest) >= 4:
        return rest
    url = _URL.search(text)
    if url:
        return f"{urlparse(url.group()).netloc} link"
    path = _PATH.search(text)
    if not path:
        return text
    name = Path(path.group().strip('@"')).name
    return f"File: {name}"


_index_lock = threading.Lock()


def index(days=14, max_age=300):
    """Recent sessions, newest first. Cached for max_age seconds; a second caller waits for a read in progress."""
    if time.time() - _index_cache["at"] < max_age and _index_cache["items"]:
        return _index_cache["items"]
    with _index_lock:
        if time.time() - _index_cache["at"] < max_age and _index_cache["items"]:
            return _index_cache["items"]
        return _index(days)


def _index(days):
    items, seen = [], set()
    for tool, path in _session_files(days):
        try:
            st = path.stat()
            stamp = (st.st_mtime, st.st_size)
            cached = _file_cache.get(str(path))
            summary = cached[1] if cached and cached[0] == stamp else _summarise(tool, path)
            _file_cache[str(path)] = (stamp, summary)
        except OSError:
            summary = None
        seen.add(str(path))
        if summary:
            items.append(summary)
    for gone in set(_file_cache) - seen:  # older than the window now, or deleted
        _file_cache.pop(gone, None)
    items.sort(key=lambda s: s["end"] or "", reverse=True)
    _index_cache.update(at=time.time(), items=items)
    return items


def search(query, days=60, limit=40):
    """Messages (user and assistant) containing every word of query, newest sessions first."""
    words = [w.lower() for w in query.split() if w.strip()]
    if not words:
        return []
    roots = [str(p) for p in (CLAUDE_DIR, CODEX_DIR) if p.exists()]
    # grep narrows the files fast; Python then reads only the matches.
    try:
        listing = subprocess.run(
            ["grep", "-rilF", "--include=*.jsonl", words[0], *roots],
            capture_output=True, text=True, timeout=60,
        ).stdout.splitlines()
    except subprocess.TimeoutExpired:
        listing = []
    cutoff = time.time() - days * 86400
    files = []
    for p in listing:
        if "/subagents/" in p:
            continue
        try:
            mtime = os.path.getmtime(p)
        except OSError:
            continue
        if mtime >= cutoff:
            files.append((mtime, p))
    files.sort(reverse=True)

    hits = []
    for _, p in files[:120]:
        tool = "claude" if p.startswith(str(CLAUDE_DIR)) else "codex"
        cwd = None
        with open(p, encoding="utf-8", errors="replace") as f:
            for line in f:
                low = line.lower()
                if cwd is None and ('"cwd"' in line):
                    try:
                        cwd = _cwd(tool, json.loads(line))
                    except ValueError:
                        pass
                if not all(w in low for w in words):
                    continue
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                text, role = _message_text(tool, record)
                if not text or not all(w in text.lower() for w in words):
                    continue
                at = text.lower().find(words[0])
                snippet = text[max(0, at - 160): at + 320].replace("\n", " ")
                hits.append({
                    "tool": tool,
                    "role": role,
                    "path": p,
                    "project": project_for_path(cwd or p),
                    "timestamp": record.get("timestamp"),
                    "snippet": snippet,
                })
                if len(hits) >= limit * 3:
                    break
        if len(hits) >= limit * 3:
            break
    # Your own words first (they carry the idea), then newest.
    hits.sort(key=lambda h: (h["role"] != "you", -(_epoch(h["timestamp"]))))
    return hits[:limit]


def _epoch(ts):
    try:
        return datetime.fromisoformat((ts or "").replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0


def _message_text(tool, record):
    """(text, role) of a user or assistant message record, else (None, None)."""
    text = _user_text(tool, record)
    if text:
        return text, "you"
    if tool == "claude" and record.get("type") == "assistant":
        content = (record.get("message") or {}).get("content")
        if isinstance(content, list):
            text = " ".join(c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text")
            return (text.strip() or None), "assistant"
    if tool == "codex":
        payload = record.get("payload") or {}
        if payload.get("type") == "agent_message":
            return payload.get("message"), "assistant"
    return None, None


def per_day(days=14):
    """{project: {date: session count}} for sparklines."""
    since = (datetime.now(timezone.utc) - timedelta(days=days)).date().isoformat()
    out = {}
    for s in index(days):
        day = (s["start"] or "")[:10]
        if day >= since and s["project"]:
            out.setdefault(s["project"], {}).setdefault(day, 0)
            out[s["project"]][day] += 1
    return out
