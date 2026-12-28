"""The sample walk's example data for Settings, in the shapes the real page reads. Served only when scripts/preview/run.mts set
VS_SAMPLE=1 (cc/server.py); the installed app and `run.mts --real` read the user's own."""
import json, os, time
from datetime import datetime
from pathlib import Path

GROUP = {"id": "fundraising", "name_ko": "Program Apply", "name_en": "Program Apply"}


def _step(by, do, reads=""):
    return {"by": by, "do_en": do, "do_ko": do, **({"reads_en": reads, "reads_ko": reads} if reads else {})}


def _skill(i, say, name, steps, group=None):
    return {"id": i, "kind": "shortcut", "patterns": [], "source": "", "group": group,
            "card": {"order": 1, "say_en": say, "say_ko": say, "name_en": name, "name_ko": name, "steps": steps}}


def skills():
    return {"fast": [
        _skill("open-cc", "Open Command Center", "Open Command Center", [_step("code", "Open the page"), _step("you", "Look at your board")]),
        _skill("music-x", "Play some music", "Play music", [_step("code", "Find the song"), _step("code", "Play it")]),
        _skill("pa-write", "Let's apply this", "Fill in the application", [
            _step("code", "See which form is open"), _step("ai", "Write the answers", "The project's memory"),
            _step("code", "Fill the form"), _step("you", "Check it, and submit it yourself")], GROUP),
    ], "actions": [], "plans": [], "recipes": [], "sites": [], "vocabulary": []}


def connectors():
    row = lambda n: {"name": n, "kind": "connector", "state": "new" if n == "Notion" else "on", "has": [], "on": [], "expired": [], "url": ""}
    return {"list": [row(n) for n in ("Gmail", "Google Calendar", "Google Drive", "Notion")], "at": time.time(), "running": False}


_t0 = int(time.time() * 1000)


def tree(home, seen=""):
    try:
        name = json.loads((Path(home) / "me" / "first-run.json").read_text()).get("name") or "Sam"
    except (OSError, ValueError):
        name = "Sam"
    day = datetime.now().strftime("%Y-%m-%d")

    def turn(at, words, answer, pics):
        return {"at": at, "words": words, "button": False, "code": False, "cut": False, "answer": answer,
                "saw": {"pics": pics, "page": "", "win": ""}, "shot": "", "tok": [0, 0, 0], "later": [0, 0, 0], "told": [], "jobs": []}
    a, b = _t0 - 90_000, _t0 - 30_000
    try:
        fish = json.loads((Path(os.environ["CC_DATA"]) / "said.json").read_text())["fish"][:120]
    except (KeyError, OSError, ValueError, TypeError):
        fish = "A black fish."
    turns = [turn(a, f"I'm {name}.", f"Hi {name}, I heard you well. I'll remember your name.", 0),
             turn(b, fish, "So do I. A black ink fish, swimming in loops.", 1)]
    v = f"x-{name}-{fish}"
    if seen == v:
        return {"v": v, "same": True}
    return {"id": "walk", "open": True, "start": a, "last": b, "msgs": 2, "tok": [0, 0, 0], "days": [{"day": day, "trees": 0, "quick": 2, "loose": 0}], "shown": [day],
            "trees": [{"id": t["at"], "day": day, "live": False, "turns": [t]} for t in turns], "loose": [], "others": [], "gone": [], "v": v}
