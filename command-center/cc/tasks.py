"""Task store: one JSON file, edited by the app and by the daily Claude run.

A task: {id, title, area, status, priority, frequency, due, source, next, owner, created, updated, done_log,
problem_ko/en, solution_ko/en, action_ko/en, depends_on, archived, archived_at, history}
owner is the role that should do it (e.g. "Coder", "PM"), set when Aide files a to-do for a role.
status is one of STATUSES; recurring tasks stay in "Recurring" and log each day they were done.
"""
import json
import threading
import uuid
from datetime import date, datetime, timezone
from pathlib import Path

STATUSES = ["Recurring", "Inbox", "To Do", "Doing", "Waiting", "Done"]
PRIORITY_WEIGHT = {"P1": 30, "P2": 15, "P3": 5}
# How many days may pass before a recurring task is due again.
FREQUENCY_DAYS = {"Daily": 1, "2x / week": 3, "Weekly": 7}

_lock = threading.Lock()

EDITABLE = ("title", "title_ko", "title_en", "next_ko", "next_en", "area", "status", "priority", "frequency", "due",
            "source", "next", "owner", "problem_ko", "problem_en", "solution_ko", "solution_en", "action_ko", "action_en",
            "depends_on", "archived")
DEFAULTS = {"problem_ko": "", "problem_en": "", "solution_ko": "", "solution_en": "", "action_ko": "", "action_en": "",
            "depends_on": [], "archived": False, "archived_at": None, "history": []}


def _has_cycle(tasks, task_id, deps):
    """True if making task_id depend on deps would close a loop."""
    graph = {t["id"]: list(t.get("depends_on") or []) for t in tasks}
    graph[task_id] = list(deps)
    seen, stack = set(), list(deps)
    while stack:
        n = stack.pop()
        if n == task_id:
            return True
        if n in seen:
            continue
        seen.add(n)
        stack.extend(graph.get(n, []))
    return False


class TaskStore:
    def __init__(self, path: Path, seed: Path = None):
        self.path = path
        self.seed_translations = {t["title"]: t for t in json.loads(seed.read_text())} if seed and seed.exists() else {}
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            tasks = json.loads(seed.read_text()) if seed and seed.exists() else []
            now = _now()
            for t in tasks:
                t.setdefault("id", uuid.uuid4().hex[:10])
                t.setdefault("created", now)
                t.setdefault("updated", now)
                t.setdefault("done_log", [])
                t.setdefault("frequency", "One-off")
                t.setdefault("due", None)
                t.setdefault("next", "")
            self._write(tasks)

    def _read(self):
        try:
            return json.loads(self.path.read_text())
        except FileNotFoundError:  # the data folder was removed under a running server: no tasks, not a dropped connection
            return []

    def _write(self, tasks):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(tasks, ensure_ascii=False, indent=1))
        tmp.replace(self.path)

    def all(self):
        with _lock:
            tasks = self._read()
        today = date.today().isoformat()
        for t in tasks:
            for k, v in DEFAULTS.items():
                t.setdefault(k, list(v) if isinstance(v, list) else v)
            if not t.get("action_ko") and t.get("next_ko"):
                t["action_ko"] = t["next_ko"]
            if not t.get("action_en") and t.get("next_en"):
                t["action_en"] = t["next_en"]
            translated = self.seed_translations.get(t.get("title"), {})
            for field in ("title_ko", "title_en", "next_ko", "next_en"):
                if translated.get(field) and not t.get(field):
                    t[field] = translated[field]
            t["due_today"] = _recurring_due(t, today) if t["status"] == "Recurring" else None
            t["done_today"] = today in t.get("done_log", [])
            t["score"] = _score(t, today)
        return tasks

    def create(self, fields):
        task = {
            "id": uuid.uuid4().hex[:10], "title": "", "title_ko": "", "title_en": "", "next_ko": "", "next_en": "", "area": "Admin", "status": "Inbox", "priority": "P2",
            "frequency": "One-off", "due": None, "source": "Command Center", "next": "", "owner": "",
            "created": _now(), "updated": _now(), "done_log": [],
            **{k: (list(v) if isinstance(v, list) else v) for k, v in DEFAULTS.items()},
        }
        task.update({k: v for k, v in fields.items() if k in EDITABLE})
        task["history"] = [{"at": task["created"], "change": "created"}]
        with _lock:
            tasks = self._read()
            if task["depends_on"] and _has_cycle(tasks, task["id"], task["depends_on"]):
                raise ValueError("dependency cycle")
            tasks.append(task)
            self._write(tasks)
        return task

    def update(self, task_id, fields):
        with _lock:
            tasks = self._read()
            for t in tasks:
                if t["id"] == task_id:
                    if "depends_on" in fields and _has_cycle(tasks, task_id, fields["depends_on"] or []):
                        raise ValueError("dependency cycle")
                    changed = []
                    for k, v in fields.items():
                        if k in EDITABLE and t.get(k) != v:
                            t[k] = v
                            changed.append(k)
                    t["updated"] = _now()
                    if "archived" in changed:
                        t["archived_at"] = t["updated"] if t["archived"] else None
                    if changed:
                        t.setdefault("history", []).append({"at": t["updated"], "change": ",".join(changed)})
                        t["history"] = t["history"][-50:]
                    self._write(tasks)
                    return t
        raise KeyError(task_id)

    def archive(self, task_id, archived=True):
        return self.update(task_id, {"archived": archived})

    def archive_all(self):
        """One-time reset: every current task goes to the archive for review."""
        now = _now()
        with _lock:
            tasks = self._read()
            n = 0
            for t in tasks:
                if not t.get("archived"):
                    t["archived"], t["archived_at"] = True, now
                    t.setdefault("history", []).append({"at": now, "change": "archived (board reset)"})
                    n += 1
            self._write(tasks)
        return {"archived": n}

    def delete(self, task_id):
        """Remove one task for good (e.g. Aide undoing a rehearsal)."""
        with _lock:
            tasks = self._read()
            kept = [t for t in tasks if t["id"] != task_id]
            if len(kept) == len(tasks):
                raise KeyError(task_id)
            self._write(kept)
        return {"deleted": task_id}

    def check(self, task_id, done=True):
        """Tick or untick a recurring task for today."""
        today = date.today().isoformat()
        with _lock:
            tasks = self._read()
            for t in tasks:
                if t["id"] == task_id:
                    log = set(t.get("done_log", []))
                    log.add(today) if done else log.discard(today)
                    t["done_log"] = sorted(log)[-60:]
                    t["updated"] = _now()
                    self._write(tasks)
                    return t
        raise KeyError(task_id)


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _recurring_due(task, today):
    log = task.get("done_log", [])
    if not log:
        return True
    gap = FREQUENCY_DAYS.get(task.get("frequency"), 1)
    last = date.fromisoformat(log[-1])
    return (date.fromisoformat(today) - last).days >= gap


def _score(task, today):
    """Higher = do sooner. Only open, non-recurring tasks are ranked."""
    if task["status"] in ("Done", "Recurring", "Waiting"):
        return 0
    score = PRIORITY_WEIGHT.get(task.get("priority"), 5)
    if task["status"] == "Doing":
        score += 10
    if task.get("due"):
        days_left = (date.fromisoformat(task["due"][:10]) - date.fromisoformat(today)).days
        score += 25 if days_left < 0 else 15 if days_left <= 1 else 5 if days_left <= 3 else 0
    try:
        idle = (date.fromisoformat(today) - date.fromisoformat(task["updated"][:10])).days
        score += min(idle, 10)
    except (KeyError, ValueError):
        pass
    return score
