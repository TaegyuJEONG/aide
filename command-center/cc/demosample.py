"""The sample walk's example data for Settings, in the shapes the real page reads. Served only when scripts/preview/run.mts set
VS_SAMPLE=1 (cc/server.py); the installed app and `run.mts --real` read the user's own."""
import json, os, time
from datetime import datetime
from pathlib import Path


def _step(by, do, reads="", role="", stop=""):
    return {"by": by, "do_en": do, "do_ko": do, **({"role": role} if role else {}), **({"stop_en": stop, "stop_ko": stop} if stop else {}), **({"reads_en": reads, "reads_ko": reads} if reads else {})}


def _skill(i, say, name, steps, group=None):
    return {"id": i, "kind": "shortcut", "patterns": [], "source": "", "group": group,
            "card": {"order": 1, "say_en": say, "say_ko": say, "name_en": name, "name_ko": name, "steps": steps}}


def skills():
    return {"fast": [
        _skill("open-cc", "Open Command Center", "Open Command Center", [_step("code", "Open the page"), _step("you", "Look at your board")]),
        _skill("music-x", "Play some music", "Play music", [_step("code", "Find the song"), _step("code", "Play it")]),
        # the steps of the real "Let's apply" (aide packs/jobsearch/aide-pack.json), for a startup's application
        _skill("pa-write", "Let's apply this", "Fill in an application. Close words work too: Apply to this for me", [
            _step("code", "Find the open form"),
            _step("code", "Check you haven't applied yet", "Your applications", stop="Already sent? Aide tells you and stops."),
            _step("code", "Open it in a tab of Aide's own", stop="Your own tabs stay as they are."),
            _step("ai", "Call the Applier", role="Aide", stop="A subagent that only does this job."),
            _step("ai", "Match each question to a fact", "Memory: Kilnbook", role="Applier"),
            _step("ai", "Fill in the form", role="Applier", stop="Not in Memory? It stays blank. Nothing is made up."),
            _step("you", "Check it, and press Submit", stop="Only you send it.")]),
    ], "actions": [], "plans": [], "recipes": [], "sites": [], "vocabulary": []}


def connectors():
    row = lambda n: {"name": n, "kind": "connector", "state": "on", "has": [], "on": [], "expired": [], "url": ""}
    return {"list": [row(n) for n in ("Gmail", "Google Calendar", "Google Drive", "Notion")], "at": time.time(), "running": False, "example": True}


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
