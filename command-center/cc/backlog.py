"""백로그 칸: 지금 하지 않기로 한 일(예: MVP 완성 뒤에 할 일)의 목록 (커맨드 센터 보드).

data/backlog.json 한 파일. '나중에'(Later)와 달리 에이드에게 돌리라고 말하지 않는다: 보기, 더하기, 완료 표시, 지우기만 한다.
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
            raise ValueError("백로그 항목 이름이 필요해요")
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
        raise ValueError("그 항목이 백로그에 없어요")

    def remove(self, id_):
        with _lock:
            items = self._read()
            keep = [i for i in items if i["id"] != id_]
            self._write(keep)
            return len(items) - len(keep)
