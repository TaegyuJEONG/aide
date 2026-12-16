"""The projects Command Center tracks, and how to recognise each one's files and sessions."""
from pathlib import Path

HOME = Path.home()

PROJECTS = [
    {"id": "misc", "name": "Misc & Admin", "area": "Admin", "icon": "🧾", "paths": []},
]

BY_ID = {p["id"]: p for p in PROJECTS}
BY_AREA = {p["area"]: p for p in PROJECTS}

# Matching order: most specific first, so a nested folder is not taken for its parent.
_MATCH_ORDER = [p["id"] for p in PROJECTS]


def project_for_path(path: str):
    """Project id a working directory belongs to, or None."""
    if not path:
        return None
    for pid in _MATCH_ORDER:
        if any(fragment in path for fragment in BY_ID[pid]["paths"]):
            return pid
    return None
