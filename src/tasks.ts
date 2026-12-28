// Work session records (architecture section 18): work that Aide handed to a Claude Code work session.
// One line of ~/.aide/tasks.jsonl = one event (start, end, failure). The last line with the same id is the current state. The command center reads it.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";

export type TaskStatus = "running" | "done" | "failed";
export type Task = {
  id: string; // = Claude Code session id (claude --resume <id>), or for a role (subagent) that role's id
  session?: string; // the id of the Claude Code session the role was running in (claude --resume <session>)
  at: string;
  status: TaskStatus;
  pack?: string;
  role: string;
  model: string;
  goal: string;
  words?: string; // exactly what the user said
  cwd: string;
  session_file: string;
  resume: string; // the command the user uses to continue viewing
  summary?: string;
  ms?: number;
  /** the role's own guess at the start of this run ("예상 N분" (expected N minutes), src/cc/durations.mjs estimateIn): kept to compare with ms */
  estimate_ms?: number;
  /** ended without finishing its own work (src/resume.ts): Aide restarted under it, Claude Code's usage limit, its session
   *  process died, or it was stopped by something other than the user (an interrupt, 2026-12-06). A user's stop is not a cut. */
  cut?: Cut;
  /** registered screen files this run changed (src/visual.ts), kept so a run cut by a restart and continued still owes its tour script (2026-12-09) */
  screens?: string[];
  /** the call that started this run (an Agent or SendMessage tool_use id): which request it belongs to (Command Center's Agent
   *  tree). "call" is always the first one. */
  by?: string;
  /** ids of the user's requests this work took (src/cc/request-journal.ts): its journal line carries them when it ends well */
  requests?: string[];
  /** the task whose question or report this work was started from (inbox.ts followOf): kept so a restart still knows that
   *  question was answered by this work (src/settled.ts) */
  follows?: string;
  /** the user's answer to "이어서 할까요?" (shall I continue?) about this cut (asked once, at Aide's next start) */
  answered?: "continued" | "dropped";
  /** continued by Aide itself at its start, without asking (src/resume.ts auto, 2026-12-06) */
  auto?: boolean;
  /** the Application Writer's hand (its own background tab, src/v2/ab.ts): a Writer continued after a restart refills it */
  hand?: string;
  /** the call that first started it (task_started tool_use_id = the Agent call). Its tools name this call as their parent for
   *  good, also when continued with SendMessage after a restart: the next Aide finds their role by it (src/cc/role-owner.ts) */
  call?: string;
  /** the pid of the Aide that ran it (a role lives in that Aide's main): src/resume.ts finds it cut when that Aide is gone */
  aide?: number;
  /** how the question its report ended on was answered (src/asks.ts): same = this role went on, handed = others took it
   *  (by), skipped = the user said no or later. The summary has the same as one line. */
  reply?: { question: string; answer: string; how: "same" | "handed" | "skipped"; by: string[]; at: string };
  /** started by code outside the main: "qa" (src/cc/qa-run.mjs, D104) and "project" (src/project-work.ts). Not a cut for
   *  src/resume.ts: its own boot takes it up */
  runner?: "qa" | "project";
  /** Aide saved the result as a version by itself (a new project's first one): it waits for the user's look on the board */
  look?: boolean;
  /** it has a page to look at: its card has an Open button (src/first-job-own.ts open) */
  page?: boolean;
  /** the user took the change back: the board says Undone, not Finished */
  undone?: boolean;
  /** the process of a "project" run: the next Aide ends it when this one went away under it */
  pid?: number;
};
export type Cut = "restart" | "limit" | "crash";

/** Claude Code's words when the plan's usage runs out ("Claude AI usage limit reached", "You've hit your limit · resets 3pm",
 *  "5-hour limit reached") or the API is out of room (rate_limit_error, overloaded_error). */
export const LIMIT_RX = /usage limit|limit reached|hit your (usage )?limit|rate[_\s-]?limit|overloaded|credit balance|사용\s*한도|토큰.{0,6}(한도|다\s*써|소진)/i;

const FILE = () => join(AIDE_HOME(), "tasks.jsonl");

/** The file where Claude Code records a session. The folder name is the working folder path with everything that is not a letter or digit replaced by -. */
export function sessionFile(cwd: string, id: string): string {
  return join(homedir(), ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${id}.jsonl`);
}

export function record(t: Task) {
  mkdirSync(dirname(FILE()), { recursive: true });
  appendFileSync(FILE(), JSON.stringify(t) + "\n");
}

/** The last line of each task as it is (not merged with earlier lines: so an interruption already answered does not stick to a new interruption after it was resumed). Oldest first. */
export function latest(): Task[] {
  if (!existsSync(FILE())) return [];
  const last = new Map<string, Task>();
  for (const l of readFileSync(FILE(), "utf8").split("\n")) {
    if (!l.trim()) continue;
    try { const t = JSON.parse(l) as Task; if (t?.id) { last.delete(t.id); last.set(t.id, t); } } catch {}
  }
  return [...last.values()];
}

/** The last state of each task. Most recent first. */
export function tasks(limit = 20): Task[] {
  if (!existsSync(FILE())) return [];
  const last = new Map<string, Task>();
  for (const l of readFileSync(FILE(), "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      const t = JSON.parse(l) as Task;
      last.set(t.id, { ...last.get(t.id), ...t });
    } catch {}
  }
  return [...last.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
