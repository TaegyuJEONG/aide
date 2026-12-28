// Rehearsal undo ledger: writes down what Aide left in the real world during a rehearsal, and undoes it in reverse order on reset.
//   Turning it on: only when the drawer (AIDE_HOME) has rehearsal.json {"enabled": true} (demo drawer ~/.aide-demo). It is off in the real drawer.
//   What is recorded: file (content before the first change, null if it did not exist) · task (id of the task created) · mail (thread address and opening of the text, to find the reply that was sent)
//   Ledger: <AIDE_HOME>/rehearsal/ledger.json
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";

export type Entry =
  | { type: "file"; path: string; before: string | null }
  | { type: "task"; id: string }
  | { type: "mail"; thread: string; marker: string };

const ledgerFile = () => join(AIDE_HOME(), "rehearsal", "ledger.json");

export function rehearsalOn(): boolean {
  try {
    return !!JSON.parse(readFileSync(join(AIDE_HOME(), "rehearsal.json"), "utf8")).enabled;
  } catch {
    return false;
  }
}

/** Whether a rehearsal reply may be permanently deleted from the trash (allowed by the user: rehearsal.json "purgeMail": true) */
export function purgeMailOn(): boolean {
  try {
    return !!JSON.parse(readFileSync(join(AIDE_HOME(), "rehearsal.json"), "utf8")).purgeMail;
  } catch {
    return false;
  }
}

function read(): Entry[] {
  try {
    return JSON.parse(readFileSync(ledgerFile(), "utf8"));
  } catch {
    return [];
  }
}
function write(entries: Entry[]) {
  mkdirSync(dirname(ledgerFile()), { recursive: true });
  writeFileSync(ledgerFile(), JSON.stringify(entries, null, 1));
}

/** Called right before changing this file. The same file is written down only the first time (because it must return to its pre-rehearsal state). */
export function noteFile(path: string) {
  if (!rehearsalOn()) return;
  const entries = read();
  if (entries.some((e) => e.type === "file" && e.path === path)) return;
  entries.push({ type: "file", path, before: existsSync(path) ? readFileSync(path, "utf8") : null });
  write(entries);
}
export function noteTask(id: string) {
  if (!rehearsalOn()) return;
  write([...read(), { type: "task", id }]);
}
export function noteMail(thread: string, marker: string) {
  if (!rehearsalOn()) return;
  const entries = read();
  if (!entries.some((e) => e.type === "mail" && e.thread === thread && e.marker === marker)) write([...entries, { type: "mail", thread, marker }]);
}

/** Text fragment for recognizing the sent reply in the thread: the start of the longest single line (leaving out line breaks, since they differ from screen to screen) */
export const markerOf = (text: string) => text.split("\n").map((l) => l.trim()).sort((a, b) => b.length - a.length)[0]?.slice(0, 40) ?? "";

export type Undo = { deleteTask(id: string): Promise<void>; trashSentReplies(thread: string, marker: string): Promise<number> };

/** Undoes the ledger in reverse order and empties it. Failed entries stay in the ledger and are tried again on the next reset. */
export async function rollback(undo: Undo, log: (s: string) => void): Promise<string[]> {
  const done: string[] = [];
  const left: Entry[] = [];
  for (const e of read().reverse()) {
    try {
      if (e.type === "file") {
        if (e.before === null) rmSync(e.path, { force: true });
        else writeFileSync(e.path, e.before);
        done.push(`File restored: ${e.path}`);
      } else if (e.type === "task") {
        await undo.deleteTask(e.id);
        done.push(`Task deleted: ${e.id}`);
      } else if (e.type === "mail") {
        const n = await undo.trashSentReplies(e.thread, e.marker);
        done.push(`Sent replies moved to Trash: ${n}`);
      }
    } catch (err: any) {
      log(`  (undo failed, will retry at the next reset: ${e.type} ${err.message})`);
      left.push(e);
    }
  }
  write(left.reverse());
  return done;
}
