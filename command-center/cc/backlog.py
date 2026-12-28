"""Backlog column: the list of things we decided not to do now (e.g. to do after the MVP is finished) (command center board).

A single file, data/backlog.json. Unlike 'Later', it never tells Aide to run these: it only views, adds, marks done and deletes.
"""
import json
import secrets
import threading
import time
from pathlib import Path

_lock = threading.Lock()


class BacklogStore:
    def __init__(self, path):
        self.path = Path(path)

    def _read(self):
        try:
            d = json.loads(self.path.read_text())
            return d if isinstance(d, list) else []
        except (OSError, ValueError):
            return []

    def _write(self, items):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(items, ensure_ascii=False, indent=1))
        tmp.replace(self.path)

    def list(self):
        with _lock:
            return self._read()

    def add(self, title, source="", project=""):
        title = str(title or "").strip()
        if not title:
            raise ValueError("A backlog item needs a name")
        item = {"id": "b" + secrets.token_hex(4), "title": title[:600], "done": False,
                "source": str(source or "")[:60], "project": str(project or "")[:40], "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
        with _lock:
            items = self._read()
            items.append(item)
            self._write(items)
        return item

    def toggle(self, id_, done=None):
        with _lock:
            items = self._read()
            for i in items:
                if i["id"] == id_:
                    i["done"] = (not i.get("done")) if done is None else bool(done)
                    self._write(items)
                    return i
        raise ValueError("That item is not in the backlog")

    def remove(self, id_):
        with _lock:
            items = self._read()
            keep = [i for i in items if i["id"] != id_]
            self._write(keep)
            return len(items) - len(keep)
