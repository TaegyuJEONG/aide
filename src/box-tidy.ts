// Cards do not pile up (2026-12-09; rule: finished boxes close, too many stayed open). The rules are code, the
// drawing is the box app's (one card open, the rest one line each) and Command Center keeps what leaves the box.
//  - answered, replaced or passed: the card goes at once (the task record and the history keep it)
//  - a heard question with no answer for PARK_AFTER_MS, or one of an earlier session: out of the box into the archive, which
//    Command Center's "Needs your check" shows (cc/workboard.mjs "park" note). The question stays open: its button there answers it.
//  - once a day, after the user's first words: questions older than CLEAN_AFTER_MS are asked about together, "Shall I close them?"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
// @ts-ignore: plain .mjs shared with the hooks
import { aideHome, decidedIds } from "./cc/workboard.mjs";

/** how long a question waits in the box (set by the PM, 2026-12-09; not a measured number) */
export const PARK_AFTER_MS = 30 * 60_000;
/** how old a parked question is before the morning's "Shall I close them?" takes it */
export const CLEAN_AFTER_MS = 24 * 3600_000;

export type Card = {
  id?: string; state: string; stale?: boolean; unheard?: boolean; listening?: boolean; answer?: string; open?: string;
  /** when the role asked (role_end); since: when this box was first seen without that (kept from before) */
  askedAt?: number; since?: number;
};

/** A question that leaves the box for the archive now. One whose report is not heard yet stays: its card is where it is heard.
 *  One a decision already handled (workboard.mjs decide) leaves at once; the archive then drops it too. */
export function due(c: Card, now = Date.now(), decided: (id: string) => boolean = (id) => decidedIds(aideHome()).has(id)): boolean {
  if (c.state !== "ask" || c.unheard || c.listening || c.answer) return false;
  if (c.id && decided(c.id)) return true;
  const from = c.askedAt ?? c.since;
  return !!c.stale || (from !== undefined && now - from >= PARK_AFTER_MS);
}

/** A card whose question was just answered, skipped or replaced goes, unless something else on it is still the user's. */
export const gone = (c: Card): boolean => c.state !== "run" && !c.unheard && !c.open;

export type Parked = { id: string; who: string; title: string; question: string; at: number };

const day = (t: number) => new Date(t).toDateString();

export class Archive {
  items: Parked[] = [];
  /** the day the morning's question was last due */
  private cleaned = "";
  constructor(private file?: string) {
    if (!file) return;
    try {
      const j = JSON.parse(readFileSync(file, "utf8"));
      this.items = Array.isArray(j.items) ? j.items.filter((x: any) => x && typeof x.id === "string") : [];
      this.cleaned = String(j.cleaned ?? "");
    } catch {}
  }
  private save() {
    if (!this.file) return;
    try { mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, JSON.stringify({ cleaned: this.cleaned, items: this.items })); } catch {}
  }
  has(id: string) { return this.items.some((x) => x.id === id); }
  get(id: string) { return this.items.find((x) => x.id === id); }
  add(p: Parked) { this.items = [...this.items.filter((x) => x.id !== p.id), p]; this.save(); }
  remove(id: string): boolean {
    if (!this.has(id)) return false;
    this.items = this.items.filter((x) => x.id !== id);
    this.save();
    return true;
  }
  /** The first call of a day gives the questions to ask about; later calls that day give none. */
  morning(now = Date.now()): Parked[] {
    if (this.cleaned === day(now)) return [];
    this.cleaned = day(now);
    this.save();
    return this.items.filter((x) => now - x.at >= CLEAN_AFTER_MS);
  }
}
