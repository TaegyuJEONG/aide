"""The Later column: a queue of jobs to run later (Command Center board, aide docs/spec chapter 10).

A single file, data/later.json. Only reversible jobs go in the queue: Now tells Aide 'do just this one job now', and
'Run all' asks it to do all of them in order. The message always carries a line saying not to push, send, delete, pay or log in.
"""
import json
import secrets
import threading
import time
from pathlib import Path

from cc.lang import L

GUARD = L("되돌릴 수 있는 일만 하고, push·보내기·지우기·결제·로그인은 하지 마.", "Only do what can be undone. Do not push, send, delete, pay or sign in.")
_lock = threading.Lock()


class LaterStore:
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

    def add(self, title, role="", est="", source="", project=""):
        title = str(title or "").strip()
        if not title:
            raise ValueError(L("할 일 이름이 필요해요", "It needs a name"))
        item = {"id": "l" + secrets.token_hex(4), "title": title[:200], "role": str(role or "")[:30], "est": str(est or "")[:40],
                "source": str(source or "")[:60], "project": str(project or "")[:40], "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
        with _lock:
            items = self._read()
            items.append(item)
            self._write(items)
        return item

    def remove(self, ids):
        ids = set(ids)
        with _lock:
            items = self._read()
            keep = [i for i in items if i["id"] not in ids]
            self._write(keep)
            return [i for i in items if i["id"] in ids]

    def say_one(self, item):
        return L(f"나중에 둔 일을 지금 해 줘: {item['title']}. {GUARD}", f"Do this job from my Later list now: {item['title']}. {GUARD}")

    def say_all(self, items):
        names = " / ".join(f"{n + 1}. {i['title']}" for n, i in enumerate(items))
        return L(f"나중에 둔 일을 차례로 전부 돌려 줘: {names}. {GUARD}", f"Do all the jobs from my Later list, one after another: {names}. {GUARD}")[:480]

    def now(self, body, send):
        """Just one with {id}, those listed with {ids: [...]}, or all in order with {all: true}. send(text) → whether Aide received it. Remove from the queue only once received."""
        items = self.list()
        ids = body.get("ids") or [body.get("id")]
        pick = items if body.get("all") else [i for i in items if i["id"] in ids]
        if not pick:
            raise ValueError(L("그 일이 줄에 없어요", "That job is no longer on the list"))
        text = self.say_all(pick) if body.get("all") or body.get("ids") else self.say_one(pick[0])
        r = send(text)
        if r is None:
            return {"ok": False, "error": L("에이드가 꺼져 있어요. 에이드를 열고 다시 눌러 주세요", "Aide is off, so nothing started. Open Aide, then press this again.")}
        if not r:
            return {"ok": False, "error": L("에이드가 지금은 말을 못 받아요. 조금 뒤에 다시 눌러 주세요", "Aide can't take it right now. Press this again in a moment.")}
        self.remove(i["id"] for i in pick)
        return {"ok": True, "n": len(pick)}
