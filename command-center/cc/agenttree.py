"""Settings › Agent tree: what the user asked, what Aide did with it, and what each subagent did. Read only.

One main session holds many requests. Everything here is read from records that are already kept:
  the main chat       Claude Code's file of Aide's open session: each message, each hand-off call and its result, tokens
  subagents/          each subagent's own chat, and who called it (agent-<id>.meta.json toolUseId)
  flow.jsonl          the words as they were heard, requests that code answered with no model, answers to a subagent's question
  tasks.jsonl         each run of a subagent: start, end, title, report. QA runs are sessions of their own ("follows")

Which request a run belongs to is never guessed from the clock alone. A run belongs to the call that started it, and that
call sits in the chat under one message. That message is
    the user's                  → that request
    a finished job's report     → the request of the job that reported (one and the same, else "not tied to a request")
    written by Aide's own code  → the request the job had before, or of the job it names (a restart, a check)
A call Aide's guard turned down started nothing and is left out.

The files are big (the open chat is close to 1 GB, almost all of it pictures), so each is read once and after that only
what was added. Pictures are not kept here; the ones Aide still has are served by /api/aide/shot/."""
import bisect
import datetime as dt
import hashlib
import json
import os
import re
import threading
import time
from pathlib import Path

from cc import aide

PICTURE = re.compile(rb'"data":"[A-Za-z0-9+/=\\]{2000,}"')
SCREEN_TEXT = re.compile(r"접근성 트리|\[ref=|@e\d")
AGENT_ID = re.compile(r"\ba[0-9a-f]{16}\b")
UUID = re.compile(r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
MEMORY_TOOLS = {"recall", "read_entry", "read_session", "remember"}
SENT_ON = re.compile(r"(?s)(?:The coordinator|Another Claude session) sent a message while you were working:\n(?:<agent-message[^>]*>\n?)?(.*?)(?:</agent-message>.*)?$")
PRESSED = re.compile(r"\[(?:button|버튼)\]\s*|\[(?:answer|답)\]\s*[^:]{1,30}:\s*")  # an answer button on the main's or a subagent's box
PLUMBING = {"Agent", "SendMessage", "ToolSearch", "TaskStop"}  # shown as lines and boxes, not as tools
TEXT_MAX = 6000
SLACK = 1500  # ms: a call and the start it causes are written by two programs


def _ms(at):
    try:
        return int(dt.datetime.fromisoformat(str(at).replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return 0


def _day(t):
    return dt.datetime.fromtimestamp(t / 1000).strftime("%Y-%m-%d")


class Tail:
    """A JSON-lines file read once, then only what was added to it."""
    want = None  # bytes one of which a line must have

    def __init__(self, path):
        self.path, self.at = Path(path), 0

    def size(self):
        try:
            return self.path.stat().st_size
        except OSError:
            return -1

    def reset(self):
        self.at = 0

    def update(self):
        size = self.size()
        if size < 0 or size == self.at:
            return
        if size < self.at:  # written again from the start
            self.reset()
        with open(self.path, "rb") as f:
            f.seek(self.at)
            for raw in f:
                if not raw.endswith(b"\n"):  # still being written: next time
                    break
                self.at += len(raw)
                if self.want and not any(w in raw for w in self.want):
                    continue
                try:
                    j = json.loads(PICTURE.sub(b'"data":""', raw) if len(raw) > 20000 else raw)
                except ValueError:
                    continue
                if isinstance(j, dict):
                    self.take(j)


def _tool_text(i):
    if i.get("description"):
        return str(i["description"])[:160]
    if i.get("file_path"):
        return os.path.basename(str(i["file_path"]))
    for k in ("url", "query", "pattern", "do", "path", "skill", "name", "command", "what", "why"):
        if i.get(k):
            return str(i[k]).replace("\n", " ")[:160]
    return ""


def _seen(text, pics):
    """What came with the user's words: the window in front, how many pictures, whether the page's text was read."""
    s = {"pics": pics}
    m = re.search(r"\[사용자가 말을 시작한 순간의 크롬 탭\]\s*(.+?) · (\S+)", text)
    if m:
        s["win"] = "Chrome · " + m[1][:70]
    else:
        m = re.search(r"\[사용자가 말을 시작한 순간의 맨 앞 앱[^\]]*\]\s*([^\n]+)", text)
        if m:
            s["win"] = m[1][:70]
    if "win" in s:
        s["win"] = re.sub(r"\S+@\S+", "", s["win"]).replace(" -  - ", " - ")
    if "[탭 내용: 지난 말 때와 같아" in text:
        s["page"] = "same"
    elif "[탭 내용 · 접근성 트리" in text:
        s["page"] = "read"
    return s


class Chat(Tail):
    """One conversation file as short entries, and the tokens of its model calls.
    entry: {t, who, text, seg}. who: in (a message to the agent) · notice (a job reported) · aide (its words) · tool · call
    (it gave a job to a subagent) · stop. seg: the message it answers (how many in/notice entries came before, from 0)."""
    want = (b'"type":"user"', b'"type":"assistant"', b'"queued_command"')

    def __init__(self, path):
        super().__init__(path)
        self.reset()

    def reset(self):
        self.at = 0
        self.entries, self.calls, self.use, self.seg, self.last, self.agent = [], {}, {}, -1, 0, ""

    def add(self, t, who, text="", **more):
        e = {"t": t, "who": who, "text": text, "seg": self.seg, **more}
        self.entries.append(e)
        return e

    def take(self, j):
        t, m = _ms(j.get("timestamp")), j.get("message") or {}
        a = j.get("attachment")
        if t and isinstance(a, dict) and a.get("type") == "queued_command":
            return self._mid_turn(t, a.get("prompt"))
        if not t or j.get("type") not in ("user", "assistant"):
            return
        self.last = max(self.last, t)
        self.agent = self.agent or j.get("agentId") or ""
        c = m.get("content")
        c = [{"type": "text", "text": c}] if isinstance(c, str) else [x for x in c or [] if isinstance(x, dict)]
        if j["type"] == "assistant":
            self._spoke(t, j, m, c)
        elif any(x.get("type") == "tool_result" for x in c):
            for x in c:
                if x.get("tool_use_id") in self.calls:
                    self._came_back(t, self.calls[x["tool_use_id"]], x)
        elif not j.get("isMeta"):
            self._told(t, j, c)
        else:  # to a subagent: "The coordinator sent a message while you were working:" and the words
            m = SENT_ON.match(next((x["text"] for x in c if x.get("text")), ""))
            if m:
                self.seg += 1
                self.add(t, "in", m[1].strip())

    def _mid_turn(self, t, p):
        """Handed over while it was at work: a report, or more words for it. The message it is answering stays the same."""
        text = p if isinstance(p, str) else "\n".join(x.get("text", "") for x in p or [] if isinstance(x, dict))
        if text.lstrip().startswith("<task-notification>"):
            self.add(t, "notice", tasks=re.findall(r"<task-id>([^<]+)</task-id>", text), calls=[], mid=True)
        elif text.strip():
            self.add(t, "in", re.sub(r"</?agent-message[^>]*>", "", text).strip(), mid=True)

    def _spoke(self, t, j, m, c):
        u = m.get("usage")
        if u:  # one model call is written on several lines with the same id: counted once
            k = self.use.setdefault(m.get("id") or j.get("uuid"), [t, 0, 0, 0, self.seg])
            for n, v in enumerate(((u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0),
                                   u.get("cache_read_input_tokens") or 0, u.get("output_tokens") or 0)):
                k[n + 1] = max(k[n + 1], v)
        for x in c:
            if m.get("model") == "<synthetic>" and x.get("text") == "No response requested.":
                continue  # Claude Code's own filler, said by no one
            if x.get("type") == "text" and x.get("text", "").strip():
                self.add(t, "aide", x["text"].strip()[:TEXT_MAX])
            elif x.get("type") == "tool_use" and x.get("id") not in self.calls:
                i, name = x.get("input") if isinstance(x.get("input"), dict) else {}, str(x.get("name"))
                if name in ("Agent", "Task", "SendMessage"):
                    e = self.add(t, "call", str(i.get("description") or i.get("summary") or "")[:160], to=str(i.get("to") or ""))
                else:
                    e = self.add(t, "tool", _tool_text(i), name=name.split("__")[-1])
                    svc, path = re.match(r"mcp__claude_ai_(.+?)__", name), str(i.get("file_path") or "")
                    if svc:
                        e["svc"] = svc[1].replace("_", " ")
                    if name in ("skill", "Skill") or name.endswith("__skill"):
                        e["skill"] = str(i.get("skill") or i.get("name") or "")
                    if name == "Read" and path.lower().endswith((".png", ".jpg", ".jpeg", ".webp", ".gif")):
                        e["img"] = path
                    if name == "Bash" and re.search(r"(\$AB|/ab) snapshot", str(i.get("command"))):
                        e["snap"] = True
                e["id"] = x["id"]
                self.calls[x["id"]] = e

    def _came_back(self, t, e, x):
        e["back"] = t
        y = x.get("content")
        y = y if isinstance(y, str) else " ".join(str(z.get("text", "")) for z in y or [] if isinstance(z, dict))
        if e["who"] == "call":  # a hand-off that was turned down started nothing
            e["ok"] = not (x.get("is_error") or y.startswith("Aide:") or "doesn't want to proceed" in y[:80] or '"success":false' in y[:200])
        elif (e.get("snap") or e["name"] in ("look", "browse")) and SCREEN_TEXT.search(y):
            e["read"] = True

    def _told(self, t, j, c):
        text = "\n".join(x.get("text", "") for x in c if x.get("type") == "text")
        if text.startswith("[Request interrupted"):
            self.add(t, "stop")
            return
        if text.startswith("This session is being continued") or not text.strip():
            return
        self.seg += 1
        if text.lstrip().startswith("<task-notification>"):
            self.add(t, "notice", tasks=re.findall(r"<task-id>([^<]+)</task-id>", text), calls=re.findall(r"<tool-use-id>([^<]+)</tool-use-id>", text))
            return
        pics = sum(x.get("type") == "image" or str(x.get("text", "")).startswith("[화면 사진:") for x in c)
        self.add(t, "in", text, uuid=j.get("uuid"), seen=_seen(text, pics))

    def tokens(self, a=0, b=1 << 60):
        """[new text read, read again from cache, written] of the model calls in this time"""
        v = [k for k in self.use.values() if a <= k[0] < b]
        return [sum(k[n] for k in v) for n in (1, 2, 3)]

    def between(self, a, b):
        t = [e["t"] for e in self.entries]
        return self.entries[bisect.bisect_left(t, a):bisect.bisect_left(t, b)]


class Joined(Chat):
    """A check that ran again: each time is a session file of its own, read here as one chat."""

    def __init__(self, paths):
        self.tails = []
        super().__init__(paths[0])
        self.more(paths)

    def more(self, paths):
        for p in paths[len(self.tails):]:
            t = Tail(p)
            t.want, t.take = self.want, self.take
            self.tails.append(t)

    def update(self):
        for t in self.tails:
            t.update()
        self.entries.sort(key=lambda e: e["t"])
        self.at = sum(t.at for t in self.tails)


def _own_words(text):
    """The user's words at the end of a message to Aide: what follows its "[Now · …]" line, or "" with no such line."""
    at = max(text.rfind("\n[지금 · "), text.rfind("\n[Now · "), 0 if text.startswith(("[지금 · ", "[Now · ")) else -1)
    end = text.find("]\n", at) if at >= 0 else -1
    return text[end + 2:].strip() if end >= 0 else ""


class Flow(Tail):
    """The words heard, and what came of them, from Aide's own record of the session."""
    want = tuple(f'"type":"{k}"'.encode() for k in ("heard", "say", "spoken", "done", "ask_state", "sent")) + (b'"tool":"skill"', b'"tool":"memory_loaded"')

    def __init__(self, path):
        super().__init__(path)
        self.reset()

    def reset(self):
        self.at, self.heard, self.memory = 0, [], {}

    def take(self, j):
        t, k, text = _ms(j.get("at")), j.get("type"), str(j.get("text") or "")
        if k == "heard":
            self.heard.append({"t": t, "text": text, "say": [], "spoken": "", "skills": [], "answers": [], "done": 0, "uuid": ""})
            return
        if k == "tool" and j.get("tool") == "memory_loaded":
            self.memory[j.get("task")] = str(j.get("label") or "")
            return
        if not self.heard:
            return
        h = self.heard[-1]
        if k == "sent":
            h["uuid"] = str(j.get("uuid") or "")
        elif k == "ask_state":
            said = str(j.get("answer") or "")[:40]
            if said and j.get("task") and (not h["done"] or t <= h["done"] + 2000) and h["text"].startswith(said) and j["task"] not in h["answers"]:
                h["answers"].append(j["task"])
        elif k == "spoken":  # a "Yes" that code handled is answered only aloud, a moment later
            h["spoken"] = h["spoken"] or (text if t - h["t"] < 5000 else "")
        elif h["done"]:
            return
        elif k == "say" and len(text) > 14:
            h["say"].append((t, text))
        elif k == "tool" and j.get("tool") == "skill":
            name = re.sub(r"^Skill:? ", "", text).split(":")[0]
            if name not in h["skills"]:
                h["skills"].append(name)
        elif k == "done" and not re.match(r"Role |Notice |cc 역할|cc 알림|QA ", text):
            h["done"] = t


def _spoken(text):
    """The first part of a report: what is said aloud, before its details."""
    lines = [l.strip(" -•*") for l in re.split(r"\n§|^§", str(text))[0].split("\n")]
    return " ".join(l for l in lines if l)[:400]


def _clean(text):
    """A message as a person reads it: without Aide's own marker lines."""
    out = [l for l in str(text).split("\n") if not re.match(r"\s*§(맥락|답|대본|버튼|보고|일끝|사다리)", l)]
    return re.sub(r"(?m)^\s*§\s*자세히\s*:?\s*", "", "\n".join(out)).replace("(전달됨)", "").strip()


class Tasks(Tail):
    """Each subagent's runs, from Aide's hand-off record (a line at a start and a line at its end, with the same "at")."""

    def __init__(self, path):
        super().__init__(path)
        self.reset()

    def reset(self):
        self.at, self.info, self.runs = 0, {}, {}

    def take(self, j):
        i, s = j.get("id"), _ms(j.get("at"))
        if not i or not s:
            return
        self.info[i] = {**self.info.get(i, {}), **j}
        r = self.runs.setdefault(i, {}).setdefault(s, {"start": s})
        r.update(title=str(j.get("goal") or ""), by=j.get("by") or r.get("by"), pid=j.get("aide") or r.get("pid"), qa=j.get("runner") == "qa", follows=j.get("follows"), file=j.get("session_file") or r.get("file"))
        if j.get("status") != "running":
            r.update(end=s + j["ms"] if j.get("ms") else r.get("end") or 0, status="paused" if j.get("paused") else "cut" if j.get("cut") else j.get("status"))
            if j.get("summary"):
                r["said"] = _spoken(j["summary"])


def _alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except PermissionError:
        return True
    except (OSError, ValueError, TypeError):
        return False


def _used(entries):
    """How many times each tool and each connected service was used, and what was looked at, in these entries."""
    out = {"tools": {}, "conn": {}, "reads": 0, "looked": 0, "imgs": 0, "eyes": False, "skills": []}
    for e in entries:
        if e["who"] != "tool" or e["name"] in PLUMBING:
            continue
        if e.get("skill"):
            if e["skill"] not in out["skills"]:
                out["skills"].append(e["skill"])
        elif e["name"] in MEMORY_TOOLS:
            out["looked"] += 1
        else:
            box, key = (out["conn"], e["svc"]) if e.get("svc") else (out["tools"], e["name"])
            box[key] = box.get(key, 0) + 1
        out["reads"] += bool(e.get("read"))
        out["imgs"] += bool(e.get("img"))
        out["eyes"] = out["eyes"] or e["name"] == "look" or "/data/shots/" in e.get("img", "")
    for k in ("tools", "conn"):
        out[k] = dict(sorted(out[k].items(), key=lambda x: -x[1]))
    return out


class Session:
    """One main session: its requests, the runs each one started, and the chats behind them."""

    def __init__(self, sid, tasks, flow, main, subs):
        self.sid, self.tasks, self.flow, self.main = sid, tasks, Flow(flow), Chat(main)
        self.subs, self.kept = Path(subs), Path(subs).name == "roles"
        self.chats, self.meta, self.known = {}, {}, set()
        self.counted = {}  # a run's counts, kept while its part of the chat does not change
        self.stamp, self.made = None, None

    # ----- reading -----
    def _find_chats(self):
        """agent id → its chat. A closed session keeps them as roles/<n>-<who>.jsonl; the id is in their lines."""
        try:
            names = [n for n in os.listdir(self.subs) if n.endswith(".jsonl") and n not in self.known]
        except OSError:
            return
        for n in names:
            chat, m = Chat(self.subs / n), re.match(r"agent-(\w+)\.jsonl$", n)
            if m:
                i = m[1]
                try:
                    self.meta[i] = json.loads((self.subs / f"agent-{i}.meta.json").read_text())
                    self.known.add(n)
                except (OSError, ValueError):
                    pass  # it may be written a moment later than the chat: looked for again next time
            else:
                chat.update()
                i = chat.agent
                self.known.add(n)
            if i:
                self.chats.setdefault(i, chat)

    def _mine(self, i, seen=()):
        t = self.tasks.info.get(i) or {}
        return i in self.chats or t.get("session") == self.sid or bool(t.get("follows")) and i not in seen and self._mine(t["follows"], (*seen, i))

    def update(self):
        for f in (self.tasks, self.flow, self.main):
            f.update()
        self._find_chats()
        for i, t in self.tasks.info.items():
            if t.get("runner") == "qa" and self._mine(t.get("follows")):  # a session of its own: the record names its file
                runs = self.tasks.runs[i]
                files = list(dict.fromkeys(runs[s]["file"] for s in sorted(runs) if runs[s].get("file")))
                if files and i not in self.chats:
                    self.chats[i] = Joined(files)
                elif files and isinstance(self.chats[i], Joined):
                    self.chats[i].more(files)
            elif i not in self.chats and t.get("session_file") and t.get("session") == self.sid:
                self.chats[i] = Chat(t["session_file"])
        for c in self.chats.values():
            c.update()

    # ----- requests -----
    def _requests(self):
        """The user's requests in time order, and message number → its request (None: code wrote it)."""
        reqs, seg_req, heard = [], {}, self.flow.heard
        ins, T, taken = [e for e in self.main.entries if e["who"] == "in" and not e.get("mid")], [h["t"] for h in heard], {}
        have = {e.get("uuid") for e in ins}
        by_uuid = {h["uuid"]: n for n, h in enumerate(heard) if h["uuid"] in have}
        for e in ins:
            n = by_uuid.get(e.get("uuid"))
            if n is None:  # before Aide recorded the message's id: the latest words heard before it that it contains
                words = _own_words(e["text"])
                for k in range(bisect.bisect_right(T, e["t"] + SLACK) - 1, -1, -1):
                    if e["t"] - T[k] > 900_000:
                        break
                    h = heard[k]["text"].strip()
                    if k not in taken and heard[k]["uuid"] not in by_uuid and h and h[:80] in (words or e["text"][-len(h) - 400:]):
                        n = k
                        break
            if n is not None:
                taken[n] = e
            e["heard"] = n
        rows = [(h["t"], n, taken.get(n)) for n, h in enumerate(heard)]
        rows += [(e["t"], None, e) for e in ins if e["heard"] is None]  # said before Aide kept its own record
        for t, n, e in sorted(rows, key=lambda r: r[0]):
            h = heard[n] if n is not None else None
            words = (h["text"] if h else _own_words(e["text"])).strip()
            pressed = PRESSED.match(words)
            if not words or words.startswith("[") and not pressed:  # Aide's own code wrote it, not the user
                if e:
                    seg_req[e["seg"]] = None
                continue
            r = {"at": t, "words": words[pressed.end():] if pressed else words, "button": bool(pressed), "seg": e["seg"] if e else None, "h": h, "e": e, "jobs": [], "told": [], "later": []}
            r["words"] = r["words"][:TEXT_MAX]
            reqs.append(r)
            if e:
                seg_req[e["seg"]] = r
        return reqs, seg_req

    # ----- runs -----
    def _runs(self):
        """Every run of every agent, oldest first. A run's part of its chat goes on up to the next run's start."""
        out, now = [], int(time.time() * 1000)
        for i, chat in self.chats.items():
            runs = self.tasks.runs.get(i)
            if not runs:
                if not chat.entries:
                    continue
                s = chat.entries[0]["t"]
                runs = {s: {"start": s, "title": (self.meta.get(i) or {}).get("description", ""), "end": chat.last, "status": "done"}}
            first = chat.entries[0]["t"] if chat.entries else 0
            if first and first < min(runs) - 60_000:  # it had worked before Aide's record of it begins: a run of its own
                last = [e["t"] for e in chat.between(first, min(runs) - 5000)][-1]
                runs = {**runs, first: {"start": first, "title": (self.meta.get(i) or {}).get("description", ""), "end": last, "status": "cut", "guess": True}}
            starts = sorted(runs)
            for n, s in enumerate(starts):
                r = runs[s]
                b = starts[n + 1] - 5000 if n + 1 < len(starts) else 1 << 60
                end, status, guess = r.get("end"), r.get("status"), r.get("guess", False)
                if not status:
                    live = n + 1 == len(starts) and (_alive(r["pid"]) if r.get("pid") else now - max(chat.last, s) < 900_000)
                    status = "running" if live else "cut"
                if status != "running" and not end:  # its end was not written: the last line in its own chat
                    end, guess = max([e["t"] for e in chat.between(s, b)], default=s), True
                out.append({"k": i, "id": f"{i}{s}", "start": s, "end": end if status != "running" else 0, "guess": guess, "status": status, "title": r.get("title", ""),
                            "said": r.get("said", ""), "by": r.get("by"), "qa": bool(r.get("qa")), "follows": r.get("follows"), "n": n, "of": len(starts),
                            "a": s - 5000 if n else 0, "b": b, "kids": [], "root": None, "loose": True, "up": None})
        return sorted(out, key=lambda r: r["start"])

    def _link(self, seg_req, runs):
        """Put each run under the call that started it (see the top of this file)."""
        chats = [(None, self.main), *self.chats.items()]
        whose = {e["id"]: (who, e) for who, chat in chats for e in chat.entries if e["who"] in ("call", "tool")}
        for i in self.chats:  # the first call names no agent id; the agent's own file names the call
            c = whose.get((self.meta.get(i) or {}).get("toolUseId") or (self.tasks.info.get(i) or {}).get("call"))
            if c:
                c[1]["to"] = i
        calls = {}  # agent → [(time, the call, who called: None = the main)]
        for who, chat in chats:
            for e in chat.entries:
                if e["who"] == "call" and e["to"] and e.get("ok", True):
                    calls.setdefault(e["to"], []).append((e["t"], e, who))
        for v in calls.values():
            v.sort(key=lambda x: x[0])
        segs = {e["seg"]: e for e in self.main.entries if e["who"] in ("in", "notice") and not e.get("mid")}
        by_agent, used = {}, set()

        def run_at(i, t):
            return next((r for r in reversed(by_agent.get(i, [])) if r["start"] <= t + SLACK), None)

        def about(seg):
            """the one request a message is about; None when it names none, or more than one"""
            if seg_req.get(seg):
                return seg_req[seg]
            e, roots = segs.get(seg), []
            if not e:
                return None
            if e["who"] == "notice":
                roots = [(run_at(i, e["t"]) or {}).get("root") for i in e["tasks"]]
                # a command Aide left running in the background: the message it was started for
                roots += [about(whose[c][1]["seg"]) for c in e["calls"] if c in whose and whose[c][0] is None and whose[c][1]["seg"] < seg]
            else:
                roots = [(run_at(i, e["t"]) or {}).get("root") for i in AGENT_ID.findall(e["text"][-3000:])]
            one = {id(q): q for q in roots if q is not None}
            return next(iter(one.values())) if len(one) == 1 else None

        for r in runs:
            i, prev = r["k"], (by_agent.get(r["k"]) or [None])[-1]
            same = prev and {"root": prev["root"], "loose": prev["loose"], "up": prev["up"]}
            if r["qa"]:
                # the run it checks had ended: a job that was sent on in the meantime is not the one
                p = next((x for x in reversed(by_agent.get(r["follows"], [])) if x["end"] and x["end"] <= r["start"] + 10_000), None) or run_at(r["follows"], r["start"])
                if p:
                    r.update(root=p["root"], loose=p["loose"], up=p["up"], pre=p["id"])
            else:
                c = next((x for x in reversed(calls.get(i, [])) if (x[1]["id"] == r["by"] if r["by"] else x[0] <= r["start"] + SLACK)), None)
                if c and prev and c[0] < prev["start"] - SLACK:
                    c = None  # no new call since its last start: it went on by itself
                if c:
                    t, e, who = c
                    used.add(e["id"])
                    r.update(asked=t, call=e["id"], title=e["text"] or r["title"])
                    if who is not None:
                        p = run_at(who, t)
                        if p:
                            r.update(root=p["root"], loose=p["loose"], up=p["id"])
                    elif seg_req.get(e["seg"]):
                        r.update(root=seg_req[e["seg"]], loose=False)
                    elif prev:
                        r.update(same, after=True)
                    else:
                        q = about(e["seg"])
                        r.update(root=q, loose=q is None, after=True)  # Aide gave it later, not in its answer to the user
                elif prev:
                    r.update(same)
            by_agent.setdefault(i, []).append(r)
        by_id = {r["id"]: r for r in runs}
        for r in runs:
            if r["up"]:
                by_id[r["up"]]["kids"].append(r)
            elif r["root"] is not None:
                r["root"]["jobs"].append(r)
        for v in calls.values():  # a message to a job that was already at work started no new run
            for t, e, who in v:
                q = seg_req.get(e["seg"]) if who is None else None
                if q and e["id"] not in used and e["to"] not in q["told"]:
                    q["told"].append(e["to"])
        for s in segs:
            q = None if seg_req.get(s) else about(s)
            if q:
                q["later"].append(s)
        return by_agent

    @staticmethod
    def _threads(reqs, runs):
        """A request joins an older tree only when a record says so: it was sent to a job of that tree, or it answered that
        job's question. Everything else starts its own tree."""
        trees, of, under = [], {}, {}
        for r in runs:
            if r["root"] is not None:
                under.setdefault(id(r["root"]), []).append(r["k"])
        for q in reqs:
            named = [r["k"] for r in q["jobs"] if r["n"]] + q["told"] + (q["h"]["answers"] if q["h"] else [])
            tree = next((of[k] for k in named if k in of), None)
            if tree is None:
                tree = []
                trees.append(tree)
            tree.append(q)
            for k in under.get(id(q), []) + q["told"]:
                of.setdefault(k, tree)
        return trees

    # ----- what the page gets -----
    def _role(self, i):
        info, kind = self.tasks.info.get(i) or {}, str((self.meta.get(i) or {}).get("agentType") or "")
        if info.get("role") in (None, "", "Aide") or kind and ":" not in kind:
            return "Helper"
        return str(info["role"])

    def _box(self, r):
        chat, live = self.chats[r["k"]], r["status"] == "running"
        key = (r["end"], r["b"], chat.at if live or r["b"] == 1 << 60 else 0)
        kept = self.counted.get(r["id"])
        if not kept or kept[0] != key:
            part = chat.between(r["a"], r["b"])
            u = {**_used(part), "tok": chat.tokens(r["a"], r["b"])}
            if live:
                own = [e for e in part if e["who"] == "tool" and e["name"] not in PLUMBING]
                u["doing"] = [own[-1]["name"], own[-1]["text"]] if own else []
                u["waits"] = [e["to"] for e in part if e["who"] == "call" and "back" not in e and e["to"]]
                u["pic"] = next((e["img"] for e in reversed(part) if e.get("img", "").endswith(".png") and os.path.exists(e["img"])), "")
            kept = self.counted[r["id"]] = (key, u)
        u, info = kept[1], self.tasks.info.get(r["k"]) or {}
        out = {k: r[k] for k in ("guess", "said", "qa", "asked", "after", "pre") if r.get(k)}
        out.update({k: v for k, v in u.items() if v})
        out.update({k: r[k] for k in ("k", "id", "start", "end", "status", "title", "n", "of")}, role=self._role(r["k"]), project=info.get("pack") or "",
                   model=info.get("model") or "", tok=u["tok"], all=chat.tokens(), mem=self.flow.memory.get(r["k"], "") if r["n"] == 0 else "", kids=[self._box(k) for k in r["kids"]])
        if "pic" in out:
            out["pic"] = True  # never the path: /api/aide/tree-pic gives that one file
        return out

    def build(self, shots):
        """Every tree of the session. Made again only when a file it is read from has changed."""
        stamp = (self.tasks.at, self.flow.at, self.main.at, len(self.chats), sum(c.at for c in self.chats.values()), len(shots) and shots[-1])
        if self.made and stamp == self.stamp and not self.made["live"]:
            return self.made
        reqs, seg_req = self._requests()
        runs = self._runs()
        self.by_agent, self.reqs, self.seg_req, self.stamp = self._link(seg_req, runs), reqs, seg_req, stamp
        by_seg, tok, zero = {}, {}, [0, 0, 0]
        for e in self.main.entries:
            by_seg.setdefault(e["seg"], []).append(e)
        for k in self.main.use.values():
            tok[k[4]] = [x + y for x, y in zip(tok.get(k[4], zero), k[1:4])]
        before = {id(b): a["at"] for a, b in zip(reqs, reqs[1:])}

        told = {x[:40] for x in (_clean(e["text"]) for e in self.main.entries if e["who"] == "aide")}
        for q in reqs:  # said with these words and not in the chat: code's own answer, or words Aide only spoke
            q["aloud"] = [x for x in (q["h"]["say"] if q["h"] else []) if x[1][:40] not in told] or \
                ([(q["at"] + 1, q["h"]["spoken"])] if q["h"] and q["h"]["spoken"] and not q["e"] else [])

        def view(q):
            e, h = q["e"], q["h"]
            mine = by_seg.get(e["seg"], []) if e else []
            used = _used(mine)
            used["skills"] += [s for s in (h["skills"] if h else []) if s not in used["skills"]]
            said = [x for x in (_clean(x["text"]) for x in mine if x["who"] == "aide") if x] or [x for _, x in q["aloud"]]
            q["silent"] = not any(x["who"] == "aide" and _clean(x["text"]) for x in mine)
            pics = [m for m in shots if before.get(id(q), 0) < int(m.split("-")[0]) <= q["at"] + 3000] if e and e["seen"]["pics"] else []
            return {**{k: v for k, v in used.items() if v}, "at": q["at"], "words": q["words"], "button": q["button"], "code": e is None, "cut": not said and any(x["who"] == "stop" for x in mine), "answer": said[-1] if said else "",
                    "saw": e["seen"] if e else None, "shot": pics[0] if pics else "", "tok": tok.get(q["seg"], zero),
                    "later": [sum(tok.get(s, zero)[n] for s in q["later"]) for n in range(3)], "told": q["told"], "jobs": [self._box(r) for r in q["jobs"]]}

        def busy(bs):
            return any(b["status"] == "running" or busy(b["kids"]) for b in bs)
        trees = []
        for t in self._threads(reqs, runs):
            v = [view(q) for q in t]
            trees.append({"id": v[0]["at"], "day": _day(v[-1]["at"]), "live": any(busy(x["jobs"]) for x in v), "turns": v})
        first = [e["t"] for e in self.main.entries[:1]] + [h["t"] for h in self.flow.heard[:1]]
        self.made = {"trees": trees, "loose": [{**self._box(r), "day": _day(r["start"])} for r in runs if r["loose"] and not r["up"]
                                             and not (r["status"] == "running" and time.time() * 1000 - r["start"] < 15_000)],  # its call may be written a moment later
                     "live": any(r["status"] == "running" for r in runs), "msgs": len(reqs), "tok": self.main.tokens(), "start": min(first, default=0),
                     "last": max([self.main.last] + [q["at"] for q in reqs[-1:]])}
        return self.made

    # ----- a session's words, for the side panel -----
    def _main_log(self):
        out, run_of = [], {r["call"]: r["id"] for rs in self.by_agent.values() for r in rs if r.get("call")}
        for e in self.main.entries:
            who, q = e["who"], self.seg_req.get(e["seg"]) if e["who"] == "in" and not e.get("mid") else None
            if q:
                out.append({"t": q["at"], "who": "you", "text": q["words"], "req": q["at"]})
            elif who == "in":
                out.append({"t": e["t"], "who": "code", "text": ""})
            elif who == "notice":
                out.append({"t": e["t"], "who": "notice", "text": ", ".join(dict.fromkeys(self._role(i) for i in e["tasks"] if i in self.chats))})
            elif who == "call":
                out.append({"t": e["t"], "who": "call", "text": e["text"], "role": self._role(e["to"]), "ok": e.get("ok", True), "run": run_of.get(e["id"], ""), "to": e["to"]})
            elif who == "tool":
                out.append({"t": e["t"], "who": "tool", "text": e["text"], "name": e["name"]})
            elif who == "stop" or _clean(e["text"]):
                out.append({"t": e["t"], "who": who, "text": _clean(e["text"]), "of": (self.seg_req.get(e["seg"]) or {}).get("at")})
        for q in self.reqs:  # answered by code with no model: not in Claude Code's chat, only in Aide's own record
            if q["e"] is None:
                out.append({"t": q["at"], "who": "you", "text": q["words"], "req": q["at"]})
            if q["silent"]:
                out += [{"t": t, "who": "aide", "text": x, "of": q["at"]} for t, x in q["aloud"]]
        return sorted(out, key=lambda x: x["t"])

    def _agent_log(self, i):
        out, chat = [], self.chats[i]
        for r in self.by_agent.get(i, []):
            # its first message can be written a moment before the start is recorded
            t = min([e["t"] for e in chat.between(r["a"], r["start"]) if e["who"] == "in"], default=r["start"])
            out.append({"t": t, "who": "start", "text": r["title"], "run": r["id"]})
            if r["end"]:
                out.append({"t": r["end"], "who": "end", "text": r["status"], "guess": r["guess"]})
        for e in chat.entries:
            x = {"t": e["t"], "who": {"in": "job"}.get(e["who"], e["who"]), "text": e["text"][:TEXT_MAX]}
            if e["who"] == "aide":
                x["text"] = _clean(x["text"])
                if not x["text"]:
                    continue
            elif e["who"] == "in":
                x["mid"] = bool(e.get("mid"))
            elif e["who"] == "tool":
                x["name"] = e["name"]
            elif e["who"] == "call":
                x.update(role=self._role(e["to"]), ok=e.get("ok", True), run=next((r["id"] for r in self.by_agent.get(e["to"], []) if r.get("call") == e["id"]), ""), to=e["to"])
            elif e["who"] == "notice":
                x["text"] = ", ".join(dict.fromkeys(self._role(k) for k in e["tasks"] if k in self.chats))
            out.append(x)
        order = {"start": 0, "end": 2}
        return sorted(out, key=lambda x: (x["t"], order.get(x["who"], 1)))

    def chat(self, agent="", at="", start=None, count=60):
        """Part of a session's chat: around a request (at = its time) or a run (at = its id), or from entry number `start`."""
        if agent and agent not in self.chats:
            raise KeyError(agent)
        log = self._agent_log(agent) if agent else self._main_log()
        here = next((n for n, x in enumerate(log) if at and x["who"] == ("start" if agent else "you") and str(x["run" if agent else "req"]) == str(at)), None)
        if start is None:
            start = len(log) - count if here is None else here - 6
        start = max(0, min(start, len(log)))
        return {"entries": [{**x, "i": start + n} for n, x in enumerate(log[start:start + count])], "from": start, "total": len(log), "here": here,
                "tok": (self.chats[agent] if agent else self.main).tokens(), "role": self._role(agent) if agent else "", "runs": len(self.by_agent.get(agent, [])), "files": len(getattr(self.chats.get(agent), "tails", [0]))}


# ----- all sessions -----
_lock = threading.RLock()
_all = {"home": None, "tasks": None, "sessions": {}, "ready": False, "warming": None}


def _open_id(home):
    try:
        return str(json.loads((home / "work" / "cc-session.json").read_text()).get("id") or "")
    except (OSError, ValueError, AttributeError):
        return ""


def _kept_id(f):
    try:
        with open(f, "rb") as fh:
            return str(json.loads(fh.readline()).get("sessionId") or "")
    except (OSError, ValueError, AttributeError):
        return ""


def _find(home):
    """Every main session whose chat is on this Mac ({id: Session}), and the id of the open one."""
    if _all["home"] != home:
        _all.update(home=home, tasks=Tasks(home / "tasks.jsonl"), sessions={}, ready=False)
    folder, now = home / "me" / "sessions", _open_id(home)
    try:
        dirs = {d.name[-8:]: d for d in folder.iterdir() if re.search(r"-[0-9a-f]{8}$", d.name)}
    except OSError:
        dirs = {}
    if UUID.match(now):
        dirs.setdefault(now[:8], folder / f"00-00-{now[:8]}")  # open, and nothing recorded yet
    have = {s[:8]: s for s in _all["sessions"]}
    for id8, d in dirs.items():
        old = _all["sessions"].get(have.get(id8, ""))
        if old and old.main.size() >= 0:
            continue
        live, copy = next(iter(aide.HOME.glob(f".claude/projects/*/{id8}-*.jsonl")), None), d / "main.jsonl"
        if live:
            sid, main, subs = live.stem, live, live.with_suffix("") / "subagents"
        elif copy.is_file():  # closed: Aide's own copy, without pictures
            sid, main, subs = have.get(id8) or _kept_id(copy) or id8, copy, d / "roles"
        else:
            continue
        _all["sessions"][sid] = Session(sid, _all["tasks"], d / "flow.jsonl", main, subs)
    return _all["sessions"], now


def _shots():
    """The screen pictures Aide still keeps, oldest first. One moment has one per monitor: the front one is <time>-<n>."""
    try:
        return sorted(p[:-4] for p in os.listdir(aide.SHOTS) if re.match(r"^\d+-\d+\.png$", p))
    except OSError:
        return []


def _closed(home, sessions):
    """Main sessions the journal says were closed and whose chat is not on this Mac any more."""
    out, have = [], {s[:8] for s in sessions}
    try:
        lines = (home / "me" / "journal.jsonl").read_text().splitlines()
    except OSError:
        return out
    for l in lines:
        try:
            j = json.loads(l) if '"session"' in l and '"kind"' in l else {}
        except ValueError:
            continue
        path = str(j.get("session") or "")
        if j.get("kind") == "session" and path[-8:] not in have and not os.path.exists(path):
            out.append({"end": _ms(j.get("at")), "title": str(j.get("title") or "")})
    return sorted(out, key=lambda x: -x["end"])


def warm():
    """Read everything once, in the background: a look at the tab does not wait for it."""
    with _lock:
        if _all["ready"] and _all["home"] == aide.aide_home()[0]:
            return
        sessions, now = _find(aide.aide_home()[0])
        for s in sorted(sessions.values(), key=lambda s: s.sid != now):
            s.update()
            s.build(_shots())
        _all["ready"] = True


def _ready():
    if _all["ready"] and _all["home"] == aide.aide_home()[0]:
        return True
    if not (_all["warming"] and _all["warming"].is_alive()):
        _all["warming"] = threading.Thread(target=warm, daemon=True)
        _all["warming"].start()
    return False


def _yours(s):
    """Jobs the user started on a project (runner "project"): a Claude Code of their own, so no tree of the main session holds them."""
    out = []
    for i, t in s.tasks.info.items():
        if t.get("runner") != "project" or i in s.chats:
            continue
        start = _ms(t.get("at"))
        if not start:
            continue
        status = "undone" if t.get("undone") else str(t.get("status") or "")
        if status == "running" and t.get("aide") and not _alive(t["aide"]):
            status = "cut"
        out.append({"id": i, "start": start, "role": str(t.get("role") or "Helper"), "project": str(t.get("pack") or ""), "title": str(t.get("goal") or ""), "status": status})
    return sorted(out, key=lambda x: -x["start"])[:12]


def view(session="", days=(), seen=""):
    """The page's data: the session, its days, and the trees of its newest day, of the days asked for and of anything at
    work. seen: the version the page has; when nothing changed the answer says only that."""
    if not _ready():
        return {"loading": True}
    with _lock:
        home = aide.aide_home()[0]
        sessions, now = _find(home)
        if not sessions:
            return {"none": True, "v": "none"}
        s = sessions.get(session) if session else sessions.get(now) or max(sessions.values(), key=lambda x: x.main.last)
        if not s:
            raise KeyError(session)
        s.update()
        m, rows = s.build(_shots()), {}
        row = lambda d: rows.setdefault(d, {"day": d, "trees": 0, "quick": 0, "loose": 0})
        for t in m["trees"]:
            if any(x["jobs"] for x in t["turns"]):
                row(t["day"])["trees"] += 1
            else:
                row(t["day"])["quick"] += len(t["turns"])
        for r in m["loose"]:
            row(r["day"])["loose"] += 1
        order = sorted(rows, reverse=True)
        want = {*days, *([] if session else order[:1])}
        out = {"id": s.sid, "open": s.sid == now, "start": m["start"], "last": m["last"], "msgs": m["msgs"], "tok": m["tok"], "days": [rows[d] for d in order], "shown": sorted(want),
               "trees": [t for t in m["trees"] if t["day"] in want or t["live"]], "loose": [r for r in m["loose"] if r["day"] in want or r["status"] == "running"]}
        if not session:
            made = [(x, x.made or x.build([])) for x in sessions.values() if x is not s]
            out["others"] = [{"id": x.sid, **{k: b[k] for k in ("start", "last", "msgs", "tok")}} for x, b in sorted(made, key=lambda y: -y[1]["start"]) if b["msgs"]]
            out["gone"] = _closed(home, sessions)
        if not session:
            yours = _yours(s)
            if yours:
                out["yours"] = yours
        v = hashlib.sha1(json.dumps(out, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:16]
        return {"v": v, "same": True} if v == seen else {**out, "v": v}


def chat(session, agent="", at="", start=None, count=60):
    if not _ready():
        return {"loading": True}
    with _lock:
        s = _find(aide.aide_home()[0])[0].get(session)
        if not s:
            raise KeyError(session)
        s.update()
        s.build(_shots())
        return s.chat(agent, at, start, max(1, min(count, 200)))


def picture(session, agent):
    """The last picture a subagent at work opened, or None. Only that one file: no path can be asked for."""
    with _lock:
        s = _all["sessions"].get(session)
        r = (s.by_agent.get(agent) or [None])[-1] if s and s.made else None
        path = s.counted.get(r["id"], (0, {}))[1].get("pic") if r and r["status"] == "running" else None
        return Path(path) if path and os.path.isfile(path) else None
