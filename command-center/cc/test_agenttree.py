"""Agent tree (cc/agenttree.py) on made-up records in an empty home. The real ~/.aide and ~/.claude are not touched.

    python3 -m cc.test_agenttree
"""
import json
import os
import shutil
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

T = Path(tempfile.mkdtemp(prefix="cc-tree-"))
os.environ.update(HOME=str(T), AIDE_HOME=str(T / ".aide"))

from cc import agenttree, aide  # noqa: E402

SID = "aaaaaaaa-1111-4111-8111-111111111111"
CHAT = T / ".claude/projects/-x" / f"{SID}.jsonl"
SUBS = CHAT.with_suffix("") / "subagents"
FLOW = T / ".aide/me/sessions" / f"12-20-{SID[:8]}" / "flow.jsonl"
TASKS = T / ".aide/tasks.jsonl"
T0 = 1797757200000  # one fixed moment: every time below is seconds after it
iso = lambda s: datetime.fromtimestamp(T0 / 1000 + s, timezone.utc).isoformat().replace("+00:00", "Z")
A, B, C, Q = (x * 16 for x in "bcde")
A, B, C = "a" + A, "a" + B, "a" + C
mid = iter(range(10_000))
bad = []


def line(f, j):
    f.parent.mkdir(parents=True, exist_ok=True)
    with open(f, "a") as h:
        h.write(json.dumps(j, ensure_ascii=False, separators=(",", ":")) + "\n")


def user(f, s, text, uuid="", **more):
    line(f, {"type": "user", "timestamp": iso(s), "uuid": uuid or f"u{next(mid)}", "message": {"role": "user", "content": text}, **more})


def say(f, s, text="", tools=(), tok=(10, 100, 5), **more):
    c = ([{"type": "text", "text": text}] if text else []) + [{"type": "tool_use", "id": i, "name": n, "input": a} for i, n, a in tools]
    m = {"id": f"m{next(mid)}", "content": c, "usage": {"input_tokens": tok[0], "cache_read_input_tokens": tok[1], "output_tokens": tok[2]}}
    for part in c:  # Claude Code writes one line per part, each with the whole usage
        line(f, {"type": "assistant", "timestamp": iso(s), "message": {**m, "content": [part]}, **more})


def back(f, s, i, text="ok", err=False):
    line(f, {"type": "user", "timestamp": iso(s), "message": {"content": [{"type": "tool_result", "tool_use_id": i, "content": text, "is_error": err}]}})


def heard(s, text, uuid=""):
    line(FLOW, {"type": "heard", "at": iso(s), "text": text})
    if uuid:
        line(FLOW, {"type": "sent", "at": iso(s), "uuid": uuid})
    user(CHAT, s + 1, f"[지금 · 일하는 역할: 없음]\n{text}", uuid)


def task(i, s, status="running", ms=0, **more):
    line(TASKS, {"id": i, "session": SID, "at": iso(s), "status": status, "role": "Coder", "goal": "g", **({"ms": ms} if ms else {}), **more})


def agent(i, call, s, text="job"):
    line(SUBS / f"agent-{i}.jsonl", {"type": "user", "timestamp": iso(s), "agentId": i, "message": {"content": text}})
    (SUBS / f"agent-{i}.meta.json").write_text(json.dumps({"agentType": "aide:coder", "toolUseId": call, "description": "d"}))


def notice(s, i):
    user(CHAT, s, f"<task-notification><task-id>{i}</task-id></task-notification>")


def view(**k):
    end = time.time() + 20
    while (v := agenttree.view(**k)).get("loading") and time.time() < end:
        time.sleep(.05)
    return v


def check(name, ok, got=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"  {got}"))
    if not ok:
        bad.append(name)


def turn(v, words):
    return next(t for x in v["trees"] for t in x["turns"] if t["words"] == words)


CHAT.parent.mkdir(parents=True)
(T / ".aide/work").mkdir(parents=True)
(T / ".aide/work/cc-session.json").write_text(json.dumps({"id": SID}))

# request 1: one hand-off refused, one that starts A; A calls B. Request 2 comes while A works and starts C.
heard(0, "first thing")
say(CHAT, 3, tools=[("t0", "Agent", {"description": "refused job"})], tok=(1, 2, 3))
back(CHAT, 4, "t0", "Aide: this call is turned down", True)
say(CHAT, 5, tools=[("tA", "Agent", {"description": "job A"})], tok=(10, 100, 5))
back(CHAT, 6, "tA", f"agentId: {A}")
say(CHAT, 7, "I gave it to the coder.", tok=(20, 200, 7))
task(A, 6, by="tA")
agent(A, "tA", 6)
say(SUBS / f"agent-{A}.jsonl", 8, tools=[("tB", "Agent", {"description": "job B"}), ("r1", "Read", {"file_path": "/x/a.png"})], tok=(1000, 0, 50))
task(B, 9)
agent(B, "tB", 9)
say(SUBS / f"agent-{B}.jsonl", 10, "done B", tok=(300, 0, 30))
task(B, 9, "done", 5000)
heard(20, "second thing")
say(CHAT, 22, tools=[("tC", "Agent", {"description": "job C"})], tok=(40, 400, 9))
back(CHAT, 23, "tC", f"agentId: {C}")
say(CHAT, 24, "Started the second.", tok=(50, 500, 11))
task(C, 23)
agent(C, "tC", 23)
say(SUBS / f"agent-{C}.jsonl", 25, "done C", tok=(7, 0, 1))
task(C, 23, "done", 4000)
# A ends; the main reads its report and, by itself, sends A on: that run belongs to request 1, not to request 2
task(A, 6, "done", 30000, summary="A is done.\n§자세히\nfiles")
notice(37, A)
say(CHAT, 38, "A finished; I sent it on.", [("s1", "SendMessage", {"to": A, "summary": "more for A"})], tok=(60, 600, 13))
back(CHAT, 39, "s1", '{"success":true}')
task(A, 40, by="s1")
say(SUBS / f"agent-{A}.jsonl", 41, "second round", tok=(500, 0, 20))
task(A, 40, "done", 3000)
# its check: a session of its own, which only the record ties to A
qa = T / ".aide/work/qa/q.jsonl"
user(qa, 45, "check it")
say(qa, 46, "passed", tok=(90, 0, 9))
line(TASKS, {"id": Q, "at": iso(45), "status": "done", "ms": 2000, "role": "QA", "goal": "QA · A", "runner": "qa", "follows": A, "session_file": str(qa)})
# a request answered by code: only in Aide's own record
line(FLOW, {"type": "heard", "at": iso(60), "text": "Yes"})
line(FLOW, {"type": "done", "at": iso(60), "text": "code"})
line(FLOW, {"type": "spoken", "at": iso(61), "text": "Okay."})
# the same words twice: the id recorded for each message tells them apart
heard(70, "same words", "id-1")
say(CHAT, 72, "answer one")
heard(80, "same words", "id-2")
say(CHAT, 82, "answer two")
# written by Aide's code, not by the user
line(FLOW, {"type": "heard", "at": iso(90), "text": "[자동] go on"})
user(CHAT, 91, "[지금 · 일하는 역할: 없음]\n[자동] go on")
say(CHAT, 92, "going on", tok=(1, 1, 1))

try:
    assert aide.aide_home()[0] == T / ".aide"
    v = view()
    one, two = turn(v, "first thing"), turn(v, "second thing")
    check("the refused hand-off is not a box", [b["k"] for b in one["jobs"]] == [A, A, Q], [b["k"] for b in one["jobs"]])
    check("a subagent's own subagent is under it", [b["k"] for b in one["jobs"][0]["kids"]] == [B])
    check("the second request holds only its own job", [b["k"] for b in two["jobs"]] == [C])
    check("a hand-off made after a report stays with that report's request", one["jobs"][1].get("after") and one["jobs"][1]["title"] == "more for A")
    check("the check that Aide's code started follows the job it checks", one["jobs"][2]["qa"] and one["jobs"][2]["pre"] == one["jobs"][1]["id"])
    check("a request's tokens: its own model calls, each once", one["tok"] == [31, 302, 15] and two["tok"] == [90, 900, 20], (one["tok"], two["tok"]))
    check("the tokens for reading the report are apart", one["later"] == [60, 600, 13], one["later"])
    check("a run's tokens: from its start to its next start", [b["tok"] for b in one["jobs"]] == [[1000, 0, 50], [500, 0, 20], [90, 0, 9]], [b["tok"] for b in one["jobs"]])
    check("a session's tokens are the sum of its chat", v["tok"] == [sum(x) for x in zip(*[[1, 2, 3], [10, 100, 5], [20, 200, 7], [40, 400, 9], [50, 500, 11], [60, 600, 13], [10, 100, 5], [10, 100, 5], [1, 1, 1]])], v["tok"])
    check("the report's first part only", one["jobs"][0]["said"] == "A is done.", one["jobs"][0].get("said"))
    check("answered by code: what was said aloud", (turn(v, "Yes")["code"], turn(v, "Yes")["answer"]) == (True, "Okay."))
    same = sorted((t["at"], t["answer"]) for x in v["trees"] for t in x["turns"] if t["words"] == "same words")
    check("the same words twice keep their own answers", [a for _, a in same] == ["answer one", "answer two"], same)
    check("what Aide's code wrote is not a request", v["msgs"] == 5, v["msgs"])
    check("nothing changed: only that is said", view(seen=v["v"]) == {"v": v["v"], "same": True})

    c = agenttree.chat(SID, at=str(two["at"]))
    here = c["entries"][c["here"] - c["from"]]
    check("the main session opens at the request", here["who"] == "you" and here["text"] == "second thing")
    call = next(e for e in agenttree.chat(SID)["entries"] if e["who"] == "call" and e["to"] == C)
    check("a hand-off in it names the run it started", call["run"] == two["jobs"][0]["id"])
    check("a refused one is marked", [e["ok"] for e in agenttree.chat(SID)["entries"] if e["text"] == "refused job"] == [False])
    a = agenttree.chat(SID, A, one["jobs"][1]["id"])
    check("a subagent's session opens at the run", a["entries"][a["here"] - a["from"]]["text"] == "more for A" and a["runs"] == 2)
    check("the check's session opens too", any(e["text"] == "passed" for e in agenttree.chat(SID, Q)["entries"]))
    for i, args in {"no such session": ("nope",), "no such agent": (SID, "../../etc")}.items():
        try:
            agenttree.chat(*args)
            check(i, False)
        except KeyError:
            check(i + " is refused", True)

    # what an end-to-end check found on real records (2026-12-27)
    E = "a" + "9" * 16
    heard(200, "fourth thing")
    say(CHAT, 201, tools=[("tE", "Agent", {"description": "job E"})])
    agent(E, "tE", 202)
    say(SUBS / f"agent-{E}.jsonl", 203, "before", tok=(5, 0, 1))
    heard(400, "fifth thing")
    say(CHAT, 401, tools=[("s2", "SendMessage", {"to": E, "summary": "again"})])
    task(E, 402, by="s2")
    user(SUBS / f"agent-{E}.jsonl", 402, "The coordinator sent a message while you were working:\nPlease go on.", isMeta=True)
    say(SUBS / f"agent-{E}.jsonl", 403, "after", tok=(6, 0, 2))
    task(E, 402, "done", 3000)
    line(FLOW, {"type": "heard", "at": iso(410), "text": "[answer] PM: Publish now"})
    user(CHAT, 411, "[지금 · 일하는 역할: 없음]\n[answer] PM: Publish now")
    line(CHAT, {"type": "assistant", "timestamp": iso(412), "message": {"id": "syn", "model": "<synthetic>", "content": [{"type": "text", "text": "No response requested."}]}})
    heard(420, "sixth thing")
    user(CHAT, 422, "[Request interrupted by user]")
    w = view()
    four, five = turn(w, "fourth thing"), turn(w, "fifth thing")
    check("work before Aide's record of a subagent stays with the request that started it", ([b["tok"] for b in four["jobs"]], [b["tok"] for b in five["jobs"]]) == ([[5, 0, 1]], [[6, 0, 2]]), (four["jobs"], five["jobs"]))
    check("a message sent on to a subagent is in its session", any(e["who"] == "job" and e["text"] == "Please go on." for e in agenttree.chat(SID, E)["entries"]))
    check("an answer button on a subagent's box is the user's", turn(w, "Publish now")["button"])
    check("Claude Code's filler is nobody's answer", turn(w, "Publish now")["answer"] == "")
    check("a request that was cut off says so", turn(w, "sixth thing")["cut"] and not five["cut"])

    # a check cut off and run again: two session files, one job
    Q2, files = "a" + "8" * 16, [T / ".aide/work/qa" / f"r{n}.jsonl" for n in (1, 2)]
    for n, (f, s, st) in enumerate(((files[0], 430, "failed"), (files[1], 460, "done"))):
        user(f, s, "check it")
        say(f, s + 1, f"round {n + 1}", tok=(100 + n, 0, 1))
        line(TASKS, {"id": Q2, "session": f"s{n}", "at": iso(s), "status": st, "ms": 9000, "role": "QA", "goal": "QA", "runner": "qa", "follows": C, "session_file": str(f)})
    rounds = [b["tok"] for b in turn(view(), "second thing")["jobs"] if b.get("qa")]
    check("a check that ran twice keeps both rounds", rounds == [[100, 0, 1], [101, 0, 1]], rounds)
    log = agenttree.chat(SID, Q2)
    check("both rounds are in its session", [e["text"] for e in log["entries"] if e["who"] == "aide"] == ["round 1", "round 2"] and log["files"] == 2)
    line(SUBS / f"agent-{E}.jsonl", {"type": "attachment", "timestamp": iso(404), "attachment": {"type": "queued_command", "prompt": "One more item.", "origin": {"kind": "coordinator"}}})
    line(CHAT, {"type": "attachment", "timestamp": iso(425), "attachment": {"type": "queued_command", "prompt": f"<task-notification><task-id>{E}</task-id></task-notification>"}})
    before = view()["msgs"]
    check("words added while it works are in its session", any(e["who"] == "job" and e["text"] == "One more item." for e in agenttree.chat(SID, E)["entries"]))
    check("a report in the middle of a turn is a line, not a request", agenttree.chat(SID)["entries"][-1]["who"] == "notice" and before == w["msgs"])

    # a new subagent, while the page is open
    D = "a" + "f" * 16
    v = view()
    heard(500, "third thing")
    say(CHAT, 502, tools=[("tD", "Agent", {"description": "job D"})])
    line(TASKS, {"id": D, "session": SID, "at": iso(503), "status": "running", "role": "PM", "goal": "job D", "aide": os.getpid(), "by": "tD"})
    agent(D, "tD", 503)
    say(SUBS / f"agent-{D}.jsonl", 504, tools=[("x1", "Bash", {"command": "ls", "description": "List files"})])
    n = view(seen=v["v"])
    t = turn(n, "third thing")
    check("a new subagent is there at the next look, at work", [(b["k"], b["status"], b["role"], b["doing"]) for b in t["jobs"]] == [(D, "running", "PM", ["Bash", "List files"])] and any(x["live"] for x in n["trees"]))
    line(TASKS, {"id": D, "session": SID, "at": iso(503), "status": "running", "role": "PM", "goal": "job D", "aide": 2 ** 22 + 1, "by": "tD"})
    check("its Aide is gone: cut, not at work for ever", turn(view(), "third thing")["jobs"][0]["status"] == "cut")
    with open(CHAT, "a") as f:
        f.write('{"type":"user","timestamp":"' + iso(520) + '","message":{"content":"half a li')
    check("a line still being written is left for the next look", view()["msgs"] == n["msgs"])
finally:
    shutil.rmtree(T)
print(f"{len(bad)} failed" if bad else "all passed")
sys.exit(bool(bad))
