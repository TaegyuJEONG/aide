// How work in the user's own projects (src/project-work.ts) is shown: a card like any role's (who works, in which project, each
// tool), a line in tasks.jsonl (Command Center's handed-off list), a journal line at the end, and what is said.
import { act } from "../act.js";
import { emit } from "../events.js";
import * as taskLog from "../tasks.js";
import * as work from "../project-work.js";
import { noteEnd } from "./role-journal.js";
import { execFileSync } from "node:child_process";

type Speak = { say: (text: string, by?: string) => void; report?: (text: string, who: string[], o?: { title?: string; task?: string }) => void; log?: (l: string) => void };
const ICON: Record<string, string> = { Bash: "sf:terminal", Read: "sf:doc.text", Grep: "sf:doc.text", Glob: "sf:doc.text", WebSearch: "sf:globe", WebFetch: "sf:globe", Edit: "sf:pencil", Write: "sf:pencil" };
const DOES: Record<string, string> = { Bash: "Runs a command", Read: "Reads", Grep: "Searches the files", Glob: "Looks for files", Edit: "Changes", Write: "Writes", NotebookEdit: "Changes", WebSearch: "Searches the web", WebFetch: "Reads a web page", TodoWrite: "Plans the steps" };
/** One row of the card, in plain words */
export function row(name: string, a: any): string {
  const file = String(a?.file_path ?? a?.notebook_path ?? "").split("/").pop();
  const more = name === "Bash" ? String(a?.description ?? "") : file || String(a?.query ?? "") || (() => { try { return new URL(String(a?.url)).host; } catch { return ""; } })();
  return name === "Bash" && more ? more : `${DOES[name] ?? name}${more ? ` ${more}` : ""}`;
}

export function host(d: Speak): work.Host {
  const cards = new Map<string, { chip: ReturnType<typeof act>; tools: number; log: taskLog.Task }>();
  const note = (t: taskLog.Task) => { try { taskLog.record(t); } catch (e: any) { d.log?.(`  (project work: no task line: ${e?.message ?? e})`); } };
  return {
    say: (l) => d.say(l),
    report: (l, r) => (d.report ? d.report(l, [`${r.pack} ${r.role}`], { title: r.goal.slice(0, 40), task: r.id }) : d.say(l)),
    log: d.log,
    start: (r) => {
      const log: taskLog.Task = { id: r.id, at: new Date().toISOString(), status: "running", pack: r.pack, role: r.role, model: r.model, goal: r.goal, cwd: r.cwd, session_file: "", resume: "", runner: "project", aide: process.pid, pid: r.pid };
      const had = cards.get(r.id);
      note(log);
      if (had) { had.log = log; return; } // started again in a new chat: the same card goes on
      cards.set(r.id, { chip: act(`${r.role} · ${r.goal.slice(0, 40)}`, { icon: "sf:person.fill", key: `role-${r.id}` }), tools: 0, log });
      emit({ type: "role", text: `${r.pack} · ${r.role}`, pack: r.pack, role: r.role, model: r.model, task: r.id, title: r.goal.slice(0, 60), gather: false } as any);
    },
    chat: (r) => { const c = cards.get(r.id); if (!c) return;
      c.log = { ...c.log, session: r.session, session_file: taskLog.sessionFile(r.cwd, r.session), resume: `cd "${r.cwd}" && claude --resume ${r.session}` }; note(c.log); },
    tool: (r, name, input) => {
      const c = cards.get(r.id); if (c) c.tools++;
      const label = row(name, input);
      emit({ type: "tool", tool: name, args: input, text: `${r.role}: ${label}`, role: r.role, task: r.id, label, icon: ICON[name] ?? "sf:wrench.and.screwdriver.fill",
        detail: String(input?.command ?? JSON.stringify(input ?? {})).slice(0, 200), code: name === "Bash" ? String(input?.command ?? "").slice(0, 20_000) : undefined } as any);
    },
    end: (r, x) => {
      const c = cards.get(r.id);
      cards.delete(r.id);
      if (!c) return; // stopped before it started: no card was shown
      const ms = Date.now() - r.startedAt, sec = Math.round(ms / 1000), took = sec < 60 ? `${sec}s` : `${Math.round(sec / 60)} min`;
      const log: taskLog.Task = { ...c.log, session: r.session || undefined, session_file: r.session ? taskLog.sessionFile(r.cwd, r.session) : "", resume: r.session ? `cd "${r.cwd}" && claude --resume ${r.session}` : "" };
      const said = x.stopped ? "Stopped by the user." : x.ok ? x.text : "Stopped before the end.";
      note({ ...log, status: x.ok ? "done" : "failed", summary: said.slice(0, 4000), ms });
      if (x.ok) c.chip.done(`${r.role} · ${c.tools} steps · ${took}`); else c.chip.fail(`${r.role} · ${x.stopped ? "stopped" : "did not finish"}`);
      emit({ type: "role_end", task: r.id, status: x.ok ? "completed" : x.stopped ? "stopped" : "failed", asks: false } as any);
      try { noteEnd(log, r.session || r.id, said, x.ok, r.startedAt); } catch (e: any) { d.log?.(`  (project work: no journal line: ${e?.message ?? e})`); }
    },
  };
}

/** Runs the last Aide left at work: written down as not finished, ended, and said once. */
export function boot() {
  const left = taskLog.latest().filter((t) => t.runner === "project" && t.status === "running" && t.aide !== process.pid && !alive(t.aide, /coworker/));
  for (const t of left) taskLog.record({ ...t, status: "failed", summary: "Aide was restarted before it ended." });
  // the number may belong to another program by now: only a Claude Code process with this hook in its settings is ended
  if (left.length) work.boot(left as any, (pid) => alive(pid, /project-gate\.mjs/));
  return left.length;
}
function alive(pid: number | undefined, what: RegExp): boolean {
  if (!pid) return false;
  try { return what.test(String(execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }))); } catch { return false; }
}
