// Whose tool is this (2026-12-10: the user asked why Aide's box kept showing it was thinking). After a restart Aide continued five research roles with
// SendMessage. A continued role's tools name the call that first started it as their parent (measured 2026-12-04), a call
// this Aide never saw; with five such roles cc/main.ts roleOf() could not guess, so their tools went out as the main's own
// and every one of them turned Aide's box back to "thinking" while the main was idle.
// Now the role's record (tasks.jsonl, kept through the restart with its pack and role) carries that first call, and a tool
// of a role whose owner is still not found does not move Aide's box.

/** The first call of a role, for its record: a role this Aide saw start keeps what it had (or this call when it is new); a
 *  role recorded by an earlier Aide keeps that record's call (this call is the SendMessage that continued it, not its parent). */
export function firstCall(had: { call?: string } | undefined, prev: { call?: string } | undefined, call: string): string | undefined {
  if (had) return had.call;
  return prev ? prev.call : call;
}

/** Does this tool line move Aide's own box to "thinking"? Only the main's own tools: not a role's (task), not a role's whose
 *  role was not found (sub), not a line brought back already done. */
export function movesAide(e: { task?: unknown; sub?: unknown; done?: unknown }): boolean {
  return !e.task && !e.sub && !e.done;
}
