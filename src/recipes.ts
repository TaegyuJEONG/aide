// Recipe: something the brain did once while watching the screen (computer use), kept as a sequence that code repeats from then on without AI (execution ladder L4 → L1).
//   When it is created: if a front-stage turn ended with browser actions (open, navigate, click) and had no errors, blocks or hard-to-undo actions, it is saved automatically.
//   When it is used:    the next time the same (similar) thing is said, code repeats it as is before the brain is called.
//   When it breaks:     if even one step fails (a button name changed, etc.), it is handed to the brain, and once the brain does it again, it is overwritten with the new sequence.
//   Cleanup:            recipes unused for 90 days are deleted.
// Clicks are saved by button name (text, tooltip), not by screen position or number. So it still works if the list order changes.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";

export type RecipeStep = { tool: "open"; url: string; new_tab?: boolean } | { tool: "go"; query: string; new_tab?: boolean } | { tool: "click"; label: string };
export type Recipe = { said: string; words: string[]; pack?: string; steps: RecipeStep[]; reply: string; created: string; lastUsed: string; uses: number; fails: number };

const FILE = () => join(AIDE_HOME(), "recipes.json");
const KEEP_DAYS = 90;
const STOP = new Set(["좀", "줘", "해줘", "해", "주세요", "please", "the", "a", "저", "그", "이"]);

export const words = (s: string) =>
  s.toLowerCase().replace(/[.,!?。]/g, " ").split(/\s+/).map((w) => w.replace(/(해\s*줘|해줘|줘|요)$/, "")).filter((w) => w && !STOP.has(w));

export function load(): Recipe[] {
  if (!existsSync(FILE())) return [];
  try {
    const all = JSON.parse(readFileSync(FILE(), "utf8")) as Recipe[];
    const cut = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString();
    const kept = all.filter((r) => r.lastUsed >= cut);
    if (kept.length !== all.length) save(kept);
    return kept;
  } catch {
    return [];
  }
}

function save(all: Recipe[]) {
  mkdirSync(AIDE_HOME(), { recursive: true });
  writeFileSync(FILE(), JSON.stringify(all, null, 2) + "\n");
}

/** Treated as the same task if the words are the same, or if they overlap almost entirely (80% or more) */
export function match(said: string): Recipe | null {
  const w = new Set(words(said));
  if (!w.size) return null;
  let best: Recipe | null = null;
  let score = 0;
  for (const r of load()) {
    const rw = new Set(r.words);
    const inter = [...w].filter((x) => rw.has(x)).length;
    const s = inter / Math.max(w.size, rw.size);
    if (s > score) (score = s), (best = r);
  }
  return score >= 0.8 ? best : null;
}

export function record(said: string, steps: RecipeStep[], reply: string, pack?: string) {
  const all = load();
  const key = words(said).join(" ");
  const now = new Date().toISOString();
  const old = all.find((r) => r.words.join(" ") === key);
  if (old) Object.assign(old, { steps, reply, pack: pack ?? old.pack, lastUsed: now, fails: 0 });
  else all.push({ said, words: words(said), pack, steps, reply, created: now, lastUsed: now, uses: 0, fails: 0 });
  save(all);
}

export function used(r: Recipe, ok: boolean) {
  const all = load();
  const x = all.find((y) => y.words.join(" ") === r.words.join(" "));
  if (!x) return;
  if (ok) (x.uses += 1), (x.lastUsed = new Date().toISOString());
  else x.fails += 1;
  save(all);
}

/** Replaces it with the sequence fixed by the skill author (Opus) */
export function update(index: number, d: { said?: string; steps: RecipeStep[]; reply?: string }): boolean {
  const all = load();
  const x = all[index];
  if (!x || !d.steps.length) return false;
  if (d.said) (x.said = d.said), (x.words = words(d.said));
  Object.assign(x, { steps: d.steps, reply: d.reply ?? x.reply, lastUsed: new Date().toISOString(), fails: 0 });
  save(all);
  return true;
}

/** Cleanup: keep only the chosen numbers. The file from before deletion is kept in backups/recipes-<시각>.json. */
export function keepOnly(keep: Set<number>, rename: Record<string, string> = {}): { kept: number; removed: string[] } {
  const all = load();
  const dir = join(AIDE_HOME(), "backups");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `recipes-${new Date().toISOString().replace(/[:.]/g, "-")}.json`), JSON.stringify(all, null, 2) + "\n");
  const removed = all.filter((_, i) => !keep.has(i)).map((r) => r.said);
  const kept = all.filter((_, i) => keep.has(i)).map((r, _j, arr) => r);
  for (const [i, said] of Object.entries(rename)) {
    const r = all[Number(i)];
    if (r && keep.has(Number(i)) && said) (r.said = said), (r.words = words(said));
  }
  save(kept);
  return { kept: kept.length, removed };
}
