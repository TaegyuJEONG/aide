// Which words went to which model (2026-12-07, the user approved: keep it, adjust the rules from it later).
// <AIDE_HOME>/logs/routing.jsonl, one line each:
//   turn: the words the main heard (null: a turn started by a role's report) and the calls it made in that turn.
//         A turn with no calls was answered by the main itself (Sonnet). "되물음 · …" (asked again) as a call's description is the main
//         saying the user asked again (prompts.ts MAIN); the next turn's words are there to check it.
//   end:  one handed piece of work, with its model, time and what Claude Code counted for it. Joined to a turn by `call`.
// No score, no threshold: only what happened. Cost is Claude Code's own running total for the session process.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import * as mem from "../aide-memory.js";

export type Call = { call: string; tool: "Agent" | "SendMessage"; to: string; model?: string; about: string };

export function note(line: Record<string, unknown>) {
  try {
    const dir = join(mem.AIDE_HOME(), "logs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "routing.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...line }) + "\n");
  } catch {} // a log must never stop a turn
}

export function callOf(id: string, tool: "Agent" | "SendMessage", input: any): Call {
  return { call: id, tool, to: String((tool === "Agent" ? input?.subagent_type : input?.to) ?? ""),
    ...(input?.model ? { model: String(input.model) } : {}), about: String(input?.description ?? input?.summary ?? "").slice(0, 120) };
}
