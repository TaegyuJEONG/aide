"""Claude Code 지침에서 온 제안: 받기 · 버리기 (2026-12-09, aide docs/spec/15-instr-import.md).

에이드(aide src/instr-sources.ts)가 CLAUDE.md·AGENTS.md의 바뀐 문단에서 Opus로 고른 줄을 ~/.aide/me/instr-proposals.json에
제안으로 쌓는다. 여기는 그 목록을 보여 주고, 사용자가 '받기'를 누르면 그 서랍에 적는다 (번호는 aidepaths.save_pack이 붙인다).
사용자가 받는 것이라 기억의 문을 다시 지나지 않는다 (손으로 고치기와 같다).
옮겨 온 줄에는 출처(from: 파일, 문단 지문)가 달린다. 사용자가 에이드 쪽에서 손으로 고친 줄은 출처를 떼므로(cc/aide.py
drawer_edit), 원본이 바뀌어 온 고침·지움 제안은 그 줄을 건드리지 않고 '그대로 둠'으로 닫는다.
"""
from datetime import date, datetime, timezone
from pathlib import Path

from cc import aide
from cc.lang import L

ap = aide.ap
KIND = {"add": ("더하기", "Add"), "update": ("고치기", "Change"), "delete": ("지우기", "Delete")}


def _home(home=None) -> Path:
    return home or aide.aide_home()[0]


def load(home=None) -> list:
    rows = ap._read(ap.instr_proposals(_home(home)), [])
    return rows if isinstance(rows, list) else []


def _short(path: str) -> str:
    return str(path).replace(str(Path.home()), "~", 1)


def _where(path: str) -> str:
    """어느 저장소의 지침인지 (전역 ~/.claude/CLAUDE.md면 빈 글)."""
    f = Path(str(path))
    if f == Path.home() / ".claude" / "CLAUDE.md":
        return ""
    return (f.parent.parent if f.parent.name == ".claude" else f.parent).name


def view(home=None) -> dict:
    """열린 제안(오래된 것부터)과 최근에 정한 것 몇 줄."""
    keys = ("id", "kind", "pack", "packName", "line", "before", "why", "unitText", "status", "at", "decidedAt")
    shown = lambda r: {**{k: r.get(k) for k in keys}, "file": _short(r.get("file", "")), "fileName": Path(str(r.get("file", ""))).name,
                       "repo": _where(r.get("file", ""))}
    rows = load(home)
    done = [shown(r) for r in rows if r.get("status") in ("taken", "dropped", "kept")][-5:]
    return {"open": [shown(r) for r in rows if r.get("status") == "open"], "recent": list(reversed(done))}


def open_count(home=None) -> int:
    return sum(1 for r in load(home) if r.get("status") == "open")


def _find_line(target: str, home):
    """번호(id)로 줄 찾기: (pack id, pack, 그 줄의 자리) 또는 None. 옮긴 줄도 찾는다."""
    for pid in ap.pack_ids(home):
        p = ap.load_pack(pid, home) or {}
        for i, m in enumerate(p.get("memories") or []):
            if m.get("id") == target:
                return pid, p, i
    return None


def decide(body: dict, home=None) -> dict:
    """{id, take: true|false} → 받기면 서랍에 적고, 버리기면 닫는다. 결과 상태를 돌려준다."""
    home = _home(home)
    rows = load(home)
    hit = next((r for r in rows if r.get("id") == body.get("id")), None)
    if hit is None:
        raise KeyError("no such proposal")
    if hit.get("status") != "open":
        return {"status": hit.get("status"), "view": view(home)}
    status = "dropped"
    if body.get("take"):
        status = _take(hit, home)
    hit["status"], hit["decidedAt"] = status, datetime.now(timezone.utc).isoformat()
    ap._write(ap.instr_proposals(home), rows)
    return {"status": status, "view": view(home)}


def _take(r: dict, home) -> str:
    src = {"file": r.get("file", ""), "h": r.get("h", "")}
    if r.get("kind") == "add":
        pid = str(r.get("pack") or "me").lower()
        p = ap.load_pack(pid, home) or ({"name": "me", "memories": []} if pid == "me" else None)
        if p is None:
            return "gone"
        if not any(m.get("text") == r.get("line") for m in p.get("memories") or []):
            p.setdefault("memories", []).append({"text": r["line"], "at": date.today().isoformat(), "source": L("Claude Code 지침", "Your rules for Claude Code"), "from": src})
            ap.save_pack(pid, p, home)
        return "taken"
    found = _find_line(str(r.get("target") or ""), home)
    if found is None:
        return "gone"
    pid, p, i = found
    m = p["memories"][i]
    if not m.get("from"):
        return "kept"  # 손으로 고친 줄: 에이드 것이라 원본을 따라가지 않는다
    if r.get("kind") == "update":
        m.update({"text": r["line"], "at": date.today().isoformat(), "from": src})
    else:
        p["memories"].pop(i)
    ap.save_pack(pid, p, home)
    return "taken"
