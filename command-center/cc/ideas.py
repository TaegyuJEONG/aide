"""Idea bank: things that could become a project one day but have not started.

One JSON file (data/ideas.json, git-ignored like tasks.json), written by the page, by Aide over
`POST /api/ideas`, and by `python3 -m cc.cli idea ...`.

An idea: {id, title_ko, title_en, pitch_ko, pitch_en, said, tags, stage, source, notes,
created, updated, archived, archived_at, task_id, started_at}
- said: what the user said, word for word. Quoted source: never translated or rewritten.
- pitch: one or two sentences on what it is, in each language.
- stage: one of STAGES. "Started" is set by promote(), which also files a task on the board.
- notes: [{at, text, by}] thoughts added later, oldest first.
"""
import json
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

STAGES = ["Spark", "Shaping", "Ready", "Started"]
EDITABLE = ("title_ko", "title_en", "pitch_ko", "pitch_en", "said", "tags", "stage", "source", "archived")

_lock = threading.Lock()


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _clean(fields):
    out = {k: v for k, v in fields.items() if k in EDITABLE}
    for k in ("title_ko", "title_en", "pitch_ko", "pitch_en", "said", "source"):
        if k in out:
            out[k] = str(out[k] or "").strip()
    if "tags" in out:
        tags = out["tags"]
        if isinstance(tags, str):
            tags = tags.replace("，", ",").split(",")
        out["tags"] = [t.strip().lstrip("#") for t in tags or [] if str(t).strip()][:12]
    if "stage" in out and out["stage"] not in STAGES:
        raise ValueError(f"stage must be one of {STAGES}")
    if "archived" in out:
        out["archived"] = bool(out["archived"])
    return out


class IdeaStore:
    def __init__(self, path: Path):
        self.path = path

    def _read(self):
        if not self.path.exists():
            return []
        return json.loads(self.path.read_text())

    def _write(self, ideas):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(ideas, ensure_ascii=False, indent=1))
        tmp.replace(self.path)

    def all(self):
        with _lock:
            return self._read()

    def get(self, idea_id):
        for i in self.all():
            if i["id"] == idea_id:
                return i
        raise KeyError(idea_id)

    def create(self, fields):
        f = _clean(fields)
        if not (f.get("title_ko") or f.get("title_en")):
            raise ValueError("an idea needs title_ko or title_en")
        now = _now()
        idea = {"id": uuid.uuid4().hex[:10], "title_ko": "", "title_en": "", "pitch_ko": "", "pitch_en": "",
                "said": "", "tags": [], "stage": "Spark", "source": "Command Center", "notes": [],
                "created": now, "updated": now, "archived": False, "archived_at": None,
                "task_id": None, "started_at": None}
        idea.update(f)
        note = str(fields.get("note") or "").strip()
        if note:
            idea["notes"].append({"at": now, "text": note, "by": idea["source"]})
        with _lock:
            ideas = self._read()
            ideas.append(idea)
            self._write(ideas)
        return idea

    def _edit(self, idea_id, fn):
        with _lock:
            ideas = self._read()
            for i in ideas:
                if i["id"] == idea_id:
                    fn(i)
                    i["updated"] = _now()
                    self._write(ideas)
                    return i
        raise KeyError(idea_id)

    def update(self, idea_id, fields):
        f = _clean(fields)

        def apply(i):
            if "archived" in f and f["archived"] != i.get("archived"):
                i["archived_at"] = _now() if f["archived"] else None
            i.update(f)
        return self._edit(idea_id, apply)

    def note(self, idea_id, text, by="Command Center"):
        text = str(text or "").strip()
        if not text:
            raise ValueError("empty note")
        return self._edit(idea_id, lambda i: i.setdefault("notes", []).append({"at": _now(), "text": text, "by": by}))

    def started(self, idea_id, task_id):
        def apply(i):
            i["stage"], i["task_id"], i["started_at"] = "Started", task_id, _now()
        return self._edit(idea_id, apply)

    def delete(self, idea_id):
        """Only an archived idea can be removed for good."""
        with _lock:
            ideas = self._read()
            hit = next((i for i in ideas if i["id"] == idea_id), None)
            if not hit:
                raise KeyError(idea_id)
            if not hit.get("archived"):
                raise ValueError("archive the idea before deleting it")
            self._write([i for i in ideas if i["id"] != idea_id])
        return {"deleted": idea_id}


def task_from(idea, area="Admin"):
    """The first board card for an idea that is starting: one step to begin, in both languages."""
    tk, te = idea.get("title_ko") or idea.get("title_en"), idea.get("title_en") or idea.get("title_ko")
    return {
        "title": te, "title_ko": f"시작: {tk}", "title_en": f"Start: {te}",
        "problem_ko": idea.get("pitch_ko") or "", "problem_en": idea.get("pitch_en") or "",
        "action_ko": "범위를 한 쪽으로 정리하고 첫 실험을 정한다", "action_en": "Write a one-page scope and pick the first experiment",
        "next_ko": "범위를 한 쪽으로 정리하고 첫 실험을 정한다", "next_en": "Write a one-page scope and pick the first experiment",
        "area": area, "status": "Inbox", "priority": "P2", "source": f"idea:{idea['id']}",
    }
