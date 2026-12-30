"""Settings › Agents and a project's Agents tab (aide D132, D138): each agent's job, folders and tools, with a switch for each tool.
What it remembers comes from /api/aide/memory. The whole text it reads stays in the memory page's "Subagents" panel and in text().

Nothing here is written for show. The text is the agent's own file as Aide last built it (AIDE_HOME/plugins/<project>/agents/
<agent>.md, aide src/cc/packs.ts), cut at its own headings; the tools are from AIDE_HOME/work/agents.json, written with it, or from that file itself.

This version of Aide has no switches (no src/cc/agentswitch.mjs): the page shows the tools by name, and the server opens no way
to save one. The rest is kept as in the version that has them.

The page writes one thing: AIDE_HOME/agent-tools.json, the tools switched off for an agent. A switch can only take away a tool
the agent has. Aide reads the file when it builds an agent and again at every call (aide src/cc/agentswitch.mjs); its safety
rules (sending, paying, restarting) are not here and no switch reaches them."""
import json
import os
import re
import threading
from pathlib import Path

from cc import aide, memmap

GROUPS_FILE = aide.AIDE_DIR / "src" / "cc" / "agent-tools.json"
SWITCHES = aide.AIDE_DIR / "src" / "cc" / "agentswitch.mjs"  # an Aide without it cannot take a tool away: no switches shown
HATS = aide.AIDE_DIR / "helper" / "assets" / "gat"
HAT = re.compile(r"^/hat/(pm|coder|designer|bd|career-coach|applier|other)\.png$")
_lock = threading.Lock()

# The parts of an agent's file: the headings that begin each one, its title and one plain line. Text under a heading not listed here
# stays with the part before it.
PARTS = [
    {"id": "start", "heads": [], "en": "Where it starts", "ko": "맨 처음 읽는 말",
     "does_en": "The first words it reads", "does_ko": "에이드가 이 에이전트를 이렇게 시작시켜요"},
    {"id": "job", "heads": ["[Role card]"], "en": "Its job", "ko": "맡은 일",
     "does_en": "What this agent is for", "does_ko": "이 에이전트가 하는 일"},
    {"id": "project", "heads": ["[Pack card]"], "en": "The project", "ko": "프로젝트",
     "does_en": "What the project is about", "does_ko": "무엇을 위한 프로젝트인지"},
    {"id": "shared", "heads": ["[Shared pack memory]", "[What Aide remembers about this project]"], "en": "What this project remembers", "ko": "프로젝트의 기억",
     "does_en": "Every agent in this project reads it", "does_ko": "이 프로젝트의 에이전트가 모두 읽어요"},
    {"id": "own", "heads": ["[Role memory]"], "en": "What only this agent remembers", "ko": "이 에이전트만의 기억",
     "does_en": "No other agent reads it", "does_ko": "다른 에이전트는 읽지 않아요"},
    {"id": "places", "heads": ["[This pack's repositories]", "[This pack's drawer]", "[This project's repositories]"], "en": "Folders it works in", "ko": "일하는 폴더",
     "does_en": "Where on this Mac", "does_ko": "이 맥의 어느 폴더인지"},
    {"id": "me", "heads": ["[Me]"], "en": "About you", "ko": "나에 대해",
     "does_en": "What you asked Aide to remember", "does_ko": "기억해 달라고 한 것 가운데 일할 때 필요한 것"},
    {"id": "rules", "heads": ["[Aide common rules]"], "en": "Rules every agent follows", "ko": "모두가 따르는 규칙",
     "does_en": "Stop and ask before sending, publishing or deleting", "does_ko": "보내기, 올리기, 지우기 전에는 멈추고 물어요"},
    {"id": "code", "heads": ["[Claude Code instructions for this repository]", "[Instructions the user wrote for Claude Code]"], "en": "Your instructions for this code", "ko": "코드 폴더의 지침",
     "does_en": "As you wrote them for Claude Code", "does_ko": "Claude Code에게 적어 둔 그대로"},
    {"id": "claude", "heads": ["[Claude Code memory for this project]", "[Claude Code's memory of this project]"], "en": "What Claude Code remembers here", "ko": "Claude Code의 기억",
     "does_en": "Notes from your work with Claude Code", "does_ko": "이 프로젝트에서 Claude Code와 일하며 쌓인 것"},
    {"id": "main", "heads": ["[Same memory as the main]"], "en": "What main Aide knows too", "ko": "메인 에이드가 아는 것",
     "does_en": "Your projects and the recent journal", "does_ko": "프로젝트 목록과 최근 일지"},
]


def _json(path):
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return None


def groups():
    return (_json(GROUPS_FILE) or {}).get("groups") or []


def _built(home):
    """The agents as Aide last built them, by key ("aide:coder"). None: this Aide was started before the switches existed."""
    d = _json(home / "work" / "agents.json")
    return {a["key"]: a for a in d["agents"]} if isinstance(d, dict) and isinstance(d.get("agents"), list) else None


def _older(home):
    """Before that first restart: the agents' files themselves. Shown without switches."""
    out = {}
    for f in sorted((home / "plugins").glob("*/agents/*.md")):
        if f.parent.parent.name == "aide-self":  # Aide itself, no project's agent
            continue
        head = f.read_text("utf-8", errors="replace").split("\n---\n", 1)[0]
        val = lambda k: (re.search(rf"^{k}: (.*)$", head, re.M) or [None, ""])[1].strip()
        said = val("description").removesuffix(" Started with the project_work tool.")
        m = re.match(r"(?P<r>.+?) of the (?P<p>.+?) pack\. (?P<d>.*)", said) or re.match(r"(?P<p>.+?) project, (?P<r>.+?)\. (?P<d>.*)", said)
        key = f"{f.parent.parent.name}:{f.stem}"
        names = lambda k: [t for t in val(k).split(", ") if t]
        out[key] = {"key": key, "project": m["p"] if m else f.parent.parent.name, "role": m["r"] if m else f.stem, "does": m["d"] if m else "",
                    "tools": names("tools") or None, "never": names("disallowedTools")}
    return out


def known(home):
    built = _built(home)
    return _older(home) if built is None else built


def _off(home):
    """key -> groups switched off. ValueError: the file is there and cannot be read."""
    f = home / "agent-tools.json"
    if not f.exists():
        return {}
    d = _json(f)
    if not isinstance(d, dict) or not isinstance(d.get("off"), dict):
        raise ValueError("agent-tools.json")
    return {k: v for k, v in d["off"].items() if isinstance(v, list) and v}


def _has(agent, group):
    """Does this agent have a tool of the group, switches aside? tools None: all the main's tools, less `never`."""
    if agent.get("tools") is None:
        return any(t not in (agent.get("never") or []) for t in group["tools"])
    return any(t in group["tools"] for t in agent["tools"])


def _first(text, n=170):
    s = re.split(r"(?<=[.!?])\s", re.sub(r"\s+", " ", str(text or "")).strip())
    out = s[0]
    for x in s[1:]:
        if len(out) + len(x) + 1 > n:
            break
        out += " " + x
    return out[:n]


def hat(role):
    """The same hats as on Aide's cards (aide helper Look.swift)."""
    r = role.lower()
    return {"application writer": "applier", "career coach": "career-coach"}.get(r, r if r in ("pm", "coder", "designer", "bd") else "other")


def _file(home, key):
    pack, _, rid = key.partition(":")
    return home / "plugins" / pack / "agents" / f"{rid}.md"


def parts(text):
    """The agent's file, cut at its own headings, in its own order. Joined again they are the whole text."""
    body = text.split("\n---\n", 1)[1] if text.startswith("---\n") and "\n---\n" in text else text
    out, cur = [], ["start", []]
    for line in body.split("\n"):
        pid = next((p["id"] for p in PARTS if any(line.startswith(h) for h in p["heads"])), None)
        if pid and pid != cur[0] and cur[0] != "main":  # what main Aide knows holds lists with headings of their own
            out.append(cur)
            cur = [pid, []]
        cur[1].append(line)
    out.append(cur)
    return [(pid, "\n".join(lines).strip()) for pid, lines in out if "\n".join(lines).strip()]


def _folders(places, home):
    """The folders named in an agent's own 'places' part. One inside Aide's own home is named after its project."""
    out = []
    for line in places.split("\n"):
        m = re.match(r"\[[^\]]*\]\s*(.*)", line)
        for p in re.split(r",\s*(?=[/~])", m[1]) if m else []:
            p = re.sub(r"\s+\(.*$", "", p).strip()
            if not p.startswith(("/", "~")):
                continue
            path = Path(os.path.expanduser(p))
            name = {"ko": path.name, "en": path.name}
            if path.is_relative_to(home):
                own = path.parent == home / "projects" and ((aide.ap.load_pack(path.name, home) or {}).get("name") or path.name)
                name = {"ko": f"에이드 안의 {own} 폴더", "en": f"Aide's {own} folder"} if own else {"ko": "에이드 안의 폴더", "en": "Aide's own folder"}
            out.append({"name_ko": name["ko"], "name_en": name["en"], "path": memmap._short(path)})
    return out


def _docs(code):
    """The instruction files an agent is given word for word (aide src/instr-sources.ts rawBlock puts each path on its own line),
    as the ids the memory panel opens (cc/memview.py _doc_rows)."""
    return [{"id": f"{memmap.slug(m[1])}:{m[2]}", "name": f"{Path(m[1]).name} · {m[2]}"}
            for m in re.finditer(r"^(/.+)/(CLAUDE\.md|AGENTS\.md)(?: \(.*\))?$", code, re.M) if not m[1].endswith("/.claude")]


def view(home=None):
    home = home or aide.aide_home()[0]
    built, all_groups = _built(home), groups()
    ready = built is not None and bool(all_groups)
    try:
        off, broken = _off(home), False
    except ValueError:
        off, broken = {}, True
    projects, packs = {}, {}
    for pid in aide.ap.pack_ids(home):  # an agent's key begins with its project's name as a slug, not with the project's id
        p = aide.ap.load_pack(pid, home) or {}
        packs[memmap.plugin_id(p.get("name") or pid)] = (pid, p)
    for key, a in known(home).items():
        try:
            text = _file(home, key).read_text("utf-8", errors="replace")
        except OSError:
            continue
        mine = [g for g in all_groups if _has(a, g)]
        titles = {p["id"]: {k: p[k] for k in ("id", "en", "ko", "does_en", "does_ko")} for p in PARTS}
        cut = parts(text)
        said = dict(cut)
        pid, pack = packs.get(key.partition(":")[0], (None, {}))
        # a worker of a project made from the user's own folder: its job is not in role_cards, so it is not edited here
        worker = pack.get("made_from") == "claude-code" or a["role"] in (pack.get("workers") or {})
        card = a["does"] if worker else (pack.get("role_cards") or {}).get(a["role"]) or a["does"]
        places = "[] " + ", ".join(pack.get("repos") or []) if worker else said.get("places", "")
        project = projects.setdefault(a["project"], {"name": a["project"], "pid": pid, "agents": []})
        project["agents"].append({
            "key": key, "role": a["role"], "hat": hat(a["role"]), "card": card, "does": _first(card), "edit": not worker,
            "does_en": _first((pack.get("role_cards_en") or {}).get(a["role"])),
            "folders": _folders(places, home), "docs": _docs(said.get("code", "")), "claude": "claude" in said,
            "tools": [{**{k: g.get(k) for k in ("id", "en", "ko", "does_en", "does_ko", "without_en", "without_ko")},
                       "via": [v for v in g.get("via") or [] if any(x["id"] == v for x in mine)],
                       "on": g["id"] not in off.get(key, [])} for g in mine],
            "lacks": [{"en": g["en"], "ko": g["ko"]} for g in all_groups[:12] if g not in mine],
            "parts": [titles[pid] for pid, _ in cut],
        })
    switches = "on" if ready else "restart" if SWITCHES.exists() else "none"
    return {"ready": ready, "broken": broken, "switches": switches, "projects": list(projects.values())}


def text(key, index, home=None):
    """One part of an agent's file, word for word. KeyError: no such agent or part."""
    home = home or aide.aide_home()[0]
    if key not in known(home):
        raise KeyError("no such agent")
    l = parts(_file(home, key).read_text("utf-8", errors="replace"))
    if not 0 <= index < len(l):
        raise KeyError("no such part")
    return {"text": l[index][1]}


def switch(body, home=None):
    """The user pressed a switch. Only a tool the agent has; "on" takes the line out again, it never adds a tool."""
    home = home or aide.aide_home()[0]
    key, gid, on = str(body.get("key") or ""), str(body.get("tool") or ""), body.get("on")
    if not isinstance(on, bool):
        raise ValueError("on must be true or false")
    agent = (_built(home) or {}).get(key)
    group = next((g for g in groups() if g["id"] == gid), None)
    if not agent or not group or not _has(agent, group):
        raise KeyError("no such agent or tool")
    f = home / "agent-tools.json"
    with _lock:
        off = _off(home)
        mine = [g for g in off.get(key, []) if g != gid] + ([] if on else [gid])
        off = {**{k: v for k, v in off.items() if k != key}, **({key: mine} if mine else {})}
        if off:
            tmp = f.with_suffix(".json.tmp")
            tmp.write_text(json.dumps({"off": off}, ensure_ascii=False, indent=1) + "\n", "utf-8")
            os.replace(tmp, f)
        else:
            f.unlink(missing_ok=True)
    return view(home)
