// One journal line when a role ends (design: even a small action goes in the journal). Before, only the work
// session's closing wrote a line, and only JobSearch's own steps (judge, fill, sent) wrote theirs; a Coder's or Designer's
// finished work left nothing, and an open session left no record at all.
//   pack · role · title (what it was asked) · did (the front of its end report, before "§") · result (끝남/실패, done/failed)
//   session = the work session's own file while it is open (read_session reads a file under ~/.claude/projects);
//             when the session closes, the line is relinked to the kept folder (aide-memory.relinkSession)
//   record  = the role's own conversation file (gone when the session is tidied; the kept folder has a copy then)
//   work    = the work session's id, so the relink finds the lines; task = the role's id, so one end is one line
import { L } from "../lang.mjs";
import { existsSync } from "node:fs";
import * as mem from "../aide-memory.js";
import * as sessions from "../v2/sessions.js";
import type { Task } from "../tasks.js";
import { endsAsking } from "../settled.js";

const one = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** JobSearch's own steps write their line without a role's end (judge, fill, sent). A role of that pack that ran in the same
 *  time and wrote such a line for its kind of work is not written twice. */
export function alreadyLogged(rows: { at: string; pack?: string; role?: string; source?: string; kind?: string; task?: string }[], t: { id: string; pack?: string; role: string }, from: number, to: number): boolean {
  return rows.some((r) => r.task === t.id && r.kind === "role-end"
    || (!!t.pack && r.pack === t.pack && r.role === t.role && r.kind !== "role-end" && r.kind !== "session" && /^aide:(judge|v2|cc)$/.test(r.source ?? "")
      && Date.parse(r.at) >= from && Date.parse(r.at) <= to));
}

export function endLine(t: { id: string; pack?: string; role: string; goal: string; session_file?: string; requests?: string[] }, work: string, head: string, ok: boolean) {
  const title = one(t.goal, 80) || L("(제목 없음)", "(no title)"), did = one(head, 400) || (ok ? "" : L("끝 보고 없이 멈춤", "stopped without an end report"));
  const result = ok ? L("끝남", "done") : L("실패", "failed");
  const main = sessions.sessionPath(work);
  return { pack: t.pack, role: t.role, title, did, result, kind: "role-end", source: "aide:cc", task: t.id, work,
    text: `${ok ? "" : L("[실패] ", "[failed] ")}${title}${did ? L(` · 한 일: ${did}`, ` · Did: ${did}`) : ""}`,
    // the user's requests this work did (request-journal.ts). A report that ends asking ("…shall I hand it over?") only proposed: the
    // request stays listed until a work started from the yes ends (D85)
    ...(ok && t.requests?.length && !endsAsking(head) ? { requests: t.requests } : {}),
    ...(main ? { session: main } : {}), ...(t.session_file && existsSync(t.session_file) ? { record: t.session_file } : {}) };
}

/** Write the role's line unless the same work already has one. Returns it, or null. */
export function noteEnd(t: Task & { id: string }, work: string, head: string, ok: boolean, startedAt: number, now = Date.now()) {
  if (alreadyLogged(mem.readLog({ limit: 2000 }) as any, t, startedAt, now)) {
    if (ok && t.requests?.length && !endsAsking(head)) mem.addRequests(t.id, t.requests);
    return null;
  }
  return mem.log(endLine(t, work, head, ok) as any);
}
