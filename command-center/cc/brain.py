"""The brain: Claude Code (`claude -p`) turns free speech into task cards and source signals into suggestions.

Nothing here writes to the board. It only returns drafts; the user saves them.
"""
import json
import re
import shutil
import subprocess

from .projects import BY_ID, PROJECTS
from .tasks import STATUSES

CLAUDE = shutil.which("claude") or str(__import__("pathlib").Path.home() / ".local/bin/claude")
GH = shutil.which("gh") or "/opt/homebrew/bin/gh"
AREAS = ["Aide", "Job Search", "Admin"]
ROLES = ["PM", "Coder", "Designer", "Marketer", "Researcher", "Ops", "Me"]

CARD_SCHEMA = """{
 "title_ko": "...", "title_en": "...",
 "problem_ko": "...", "problem_en": "...",
 "solution_ko": "...", "solution_en": "...",
 "action_ko": "...", "action_en": "...",
 "area": one of %s,
 "owner": one of %s,
 "status": one of %s,
 "priority": "P1" | "P2" | "P3",
 "due": "YYYY-MM-DD" or null,
 "frequency": "One-off" | "Daily" | "2x / week" | "Weekly",
 "depends_on": [ids of existing tasks this one must wait for]
}""" % (AREAS, ROLES, [s for s in STATUSES if s != "Done"])


GMAIL_TOOLS = "mcp__claude_ai_Gmail__search_threads,mcp__claude_ai_Gmail__get_thread"  # read-only
CALENDAR_TOOLS = "mcp__claude_ai_Google_Calendar__list_events"  # read-only


# What a run that only reads mail must not reach. Named one by one on purpose: `--tools ""` also removes
# tool search, and then every connector on the account loads in full (measured 2026-11-25: 880K tokens a call, not 85K).
NO_LOCAL_TOOLS = "Bash,Edit,Write,Read,Glob,Grep,WebFetch,WebSearch,Agent,Task,NotebookEdit,Skill,Monitor,PowerShell,SendMessage"


def _ask(prompt, timeout=150, tools=None, cwd=None, model=None):
    """One Claude Code run over text from outside (mail, issues, what was said). That text can carry instructions, so the run
    can do nothing with them: without `tools` it has none at all, no connectors and none of the user's settings. With `tools`
    (read-only connector tools, by name) only those are allowed; every built-in tool is denied."""
    cmd = [CLAUDE, "-p", "--output-format", "json", "--setting-sources", "", "--no-session-persistence"]
    cmd += ["--model", model] if model else []  # e.g. "haiku" for cheap reading; else the account's default
    if tools:
        cmd += ["--allowedTools", tools, "--disallowedTools", NO_LOCAL_TOOLS]
    else:
        cmd += ["--strict-mcp-config", "--tools", ""]
    out = subprocess.run(cmd, input=prompt, capture_output=True,
                         text=True, timeout=timeout, cwd=cwd)
    if out.returncode != 0:
        raise RuntimeError((out.stderr or out.stdout or "claude failed").strip()[:400])
    text = json.loads(out.stdout).get("result", "")
    m = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    raw = (m.group(1) if m else text).strip()
    starts = [i for i in (raw.find("{"), raw.find("[")) if i >= 0]
    return json.loads(raw[min(starts):] if starts else raw)


def _task_lines(tasks):
    return "\n".join(f"- {t['id']}: {t.get('title_en') or t.get('title_ko') or t.get('title')} [{t.get('area')}, {t.get('status')}]"
                     for t in tasks if not t.get("archived") and t.get("status") != "Done") or "(none)"


def draft(text, lang, area, tasks, today):
    """Free speech -> one task card in both languages."""
    prompt = f"""You turn a person's spoken thought into ONE to-do card for their task board. Today is {today}.
They spoke in {"Korean" if lang == "ko" else "English"}. Selected project area: {area or "unknown — pick the best"}.

What they said:
<<<
{text}
>>>

Existing open tasks (id: title [area, status]) — use their ids for depends_on only if the new task clearly waits on one:
{_task_lines(tasks)}

Write: title = short imperative; problem = why this matters / what is wrong now; solution = the approach;
action = the very next concrete step. Give every text field in natural Korean (_ko) and English (_en).
Do not invent facts they did not say; leave a field "" if there is nothing for it. Default priority P2, status "To Do".
Reply with ONLY this JSON:
{CARD_SCHEMA}"""
    card = _ask(prompt)
    ids = {t["id"] for t in tasks}
    card["depends_on"] = [d for d in card.get("depends_on") or [] if d in ids]
    return card


def translate(fields, to):
    """Fill the other language for the given text fields. fields: {name_xx: text}."""
    prompt = f"""Translate each value into natural {"English" if to == "en" else "Korean"} for a personal task board.
Keep it concise; do not add content. Reply with ONLY a JSON object with the same keys but suffix _{to}
in place of the original suffix.
{json.dumps(fields, ensure_ascii=False)}"""
    return _ask(prompt, timeout=90)


def _gh(args):
    try:
        out = subprocess.run([GH, *args], capture_output=True, text=True, timeout=30)
        return json.loads(out.stdout) if out.returncode == 0 and out.stdout.strip() else []
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return []


# Snapshot sections that are not keyed by project: which project they describe.
SHARED = {}


def _mail_terms(p):
    terms = [p.get("name", "")]
    if p.get("site"):
        terms.append(p["site"].split("//")[-1].strip("/"))
    if p.get("github"):
        terms.append(p["github"].split("/")[-1])
    return [t for t in terms if t]


def gather(project_id, snapshot):
    """Raw signals from connected sources for one project. Quoted as-is; never translated."""
    p = BY_ID.get(project_id)
    if not p:
        return []
    signals = []
    repo = p.get("github")
    if repo:
        for i in _gh(["issue", "list", "-R", repo, "--state", "open", "--limit", "15", "--json", "number,title,url,updatedAt"]):
            signals.append({"source": "GitHub issue", "text": f"#{i['number']} {i['title']}", "url": i["url"], "at": i["updatedAt"]})
        for i in _gh(["pr", "list", "-R", repo, "--state", "open", "--limit", "10", "--json", "number,title,url,updatedAt,isDraft"]):
            signals.append({"source": "GitHub PR", "text": f"#{i['number']} {i['title']}" + (" (draft)" if i.get("isDraft") else ""), "url": i["url"], "at": i["updatedAt"]})
        for r in _gh(["run", "list", "-R", repo, "--status", "failure", "--limit", "5", "--json", "displayTitle,workflowName,url,createdAt"]):
            signals.append({"source": "GitHub CI failed", "text": f"{r['workflowName']}: {r['displayTitle']}", "url": r["url"], "at": r["createdAt"]})
    snap = snapshot or {}
    # Collectors keyed by project id.
    for key, label in (("vercel", "Vercel"), ("search_console", "Search Console"), ("github", "GitHub stats"), ("repos", "Repo")):
        v = (snap.get(key) or {}).get(project_id)
        if v:
            signals.append({"source": label, "text": json.dumps(v, ensure_ascii=False)[:1500], "url": None, "at": None})
    # Collectors that belong to one project as a whole.
    for key, label in SHARED.get(project_id, []):
        v = snap.get(key)
        if v:
            signals.append({"source": label, "text": json.dumps(v, ensure_ascii=False)[:1500], "url": None, "at": None})
    return signals


def radar(project_id, snapshot, tasks, today):
    """Signals (+ Gmail, searched by Claude) -> up to 5 suggested cards, each with the source quote."""
    signals = gather(project_id, snapshot)
    p = BY_ID.get(project_id) or {}
    prompt = f"""You watch connected sources for the project "{p.get('name')}" (area {p.get('area')}) and suggest
to-dos the owner might miss. Today is {today}. Suggest at most 5, only things worth doing; skip anything already
covered by an existing task. Suggesting nothing is fine.

Existing open tasks:
{_task_lines(tasks)}

Signals (numbered):
{chr(10).join(f"[{n}] {s['source']}: {s['text']}" for n, s in enumerate(signals)) or "(none)"}

Also check Gmail: use the Gmail search tool (read only; never send, draft or label) for threads from the last
14 days that mention any of {_mail_terms(p)} and need a reply or action from the owner. Ignore newsletters,
receipts and automated notifications unless they report a real problem.

Reply with ONLY a JSON array; each item is a card in this shape plus "why_ko"/"why_en" (one line on why it
matters) and EITHER "signal": the number it came from plus "evidence": the exact short part of that signal
(copied verbatim, e.g. the key and numbers that matter), OR for email "email": {{"subject": exact subject,
"from": sender, "snippet": a short exact excerpt, "thread_id": id}}:
{CARD_SCHEMA}"""
    items = _ask(prompt, timeout=300, tools=GMAIL_TOOLS)
    out = []
    for it in items if isinstance(items, list) else []:
        n, mail = it.pop("signal", None), it.pop("email", None)
        src = signals[n] if isinstance(n, int) and 0 <= n < len(signals) else None
        if not src and isinstance(mail, dict):
            tid = mail.get("thread_id")
            src = {"source": "Gmail", "text": f"{mail.get('from', '')} · {mail.get('subject', '')} — {mail.get('snippet', '')}",
                   "url": f"https://mail.google.com/mail/u/0/#all/{tid}" if tid else None, "at": None}
        it["area"] = p.get("area", it.get("area"))
        it["depends_on"] = []
        it["source"] = src["source"] if src else "Radar"
        ev = it.pop("evidence", None)
        if src and ev and src["source"] != "Gmail":
            src = {**src, "text": str(ev)[:300]}
        it["quote"] = src
        out.append(it)
    return {"signals": len(signals), "suggestions": out}


__all__ = ["draft", "translate", "radar", "gather", "PROJECTS"]
