// The box as it was, after Aide is on again (D59, 2026-12-09, the user asked for this).
//
// The inbox of reports was kept on disk (src/inbox.ts). The role boxes (coworker.ts roles) and the questions they wait on
// (cc/main.ts asks) were only in memory: after a restart a box whose question was heard was gone, and one whose report was
// still waiting came back as a bare "report waiting" without its question and buttons. Now both are kept here too:
//  - role boxes: every change (coworker pushRoles) and at exit. At the next start, within RESTORE_MS of the last write, the
//    boxes come back in the same order, but not the ones at work (resume.ts picks those up and shows "continuing") nor the
//    ones that ended for the restart (also picked up), nor prefills (their own processes write their state).
//  - open questions: a Map that writes itself; loaded back the same way, so the box's buttons and a spoken "yes" still reach them.
// Only Aide itself keeps them (coworker turns it on): tests and benches that make a session never touch the live files.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** a box saved longer ago than this is not brought back (Aide was off: the work board keeps the questions) */
export const RESTORE_MS = 10 * 60_000;

function write(file: string, data: unknown) {
  try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(data)); } catch {}
}
function read(file: string, now: number): any[] | null {
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    if (!j || !Array.isArray(j.items) || now - Number(j.at) > RESTORE_MS) return null;
    return j.items;
  } catch { return null; }
}

export type SavedBox = { id: string; state: string; listening?: boolean; [k: string]: unknown };

export function saveBoxes(file: string, boxes: SavedBox[], now = Date.now()) { write(file, { at: now, items: boxes }); }

/** The boxes to show again, in their order. skip: roles ended for the restart (they are picked up as new work). */
export function loadBoxes(file: string, o: { now?: number; skip?: Iterable<string> } = {}): SavedBox[] {
  const l = read(file, o.now ?? Date.now());
  if (!l) return [];
  const skip = new Set(o.skip ?? []);
  return l.filter((b) => b && typeof b.id === "string" && b.state !== "run" && !b.id.startsWith("prefill:") && !skip.has(b.id))
    .map((b) => ({ ...b, listening: false })); // nobody is listening to a question after a restart (src/floor.ts starts empty)
}

let askFile: string | undefined;
/** Aide (coworker) keeps the open questions in this file. Call before the session is made. */
export function keepAsks(file: string) { askFile = file; }
/** cc/main.ts: the open questions, kept on disk when Aide turned it on (else a plain Map) */
export function keptAsks<V>(): Map<string, V> { return askFile ? new SavedMap<V>(askFile) : new Map<string, V>(); }

/** A Map that writes itself to a file on every change and at exit, and starts from that file (within RESTORE_MS). */
export class SavedMap<V> extends Map<string, V> {
  private file?: string;
  constructor(file: string, now = Date.now()) {
    super();
    for (const [k, v] of read(file, now) ?? []) if (typeof k === "string") super.set(k, v);
    this.file = file;
    process.on("exit", () => this.save());
  }
  save() { if (this.file) write(this.file, { at: Date.now(), items: [...this.entries()] }); }
  override set(k: string, v: V) { super.set(k, v); this.save(); return this; }
  override delete(k: string) { const r = super.delete(k); if (r) this.save(); return r; }
  override clear() { super.clear(); this.save(); }
}
