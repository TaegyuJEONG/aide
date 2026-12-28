// Basis for a judgment: for a judgment like "should I apply to this?", show only the material actually used.
//   Material = applicant profile items (P) and resume pieces (R: units of experience, project, education). profile.judgePrompt builds the numbered list
//   (judgments and applications read the same profile: profile.ts).
//   The model writes the numbers it used and short titles on the "§근거" (basis) line at the end of its answer. Only those numbers appear as titles in the Aide box,
//   and expanding one lets you view and edit the content (resume pieces are read-only).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as mem from "./aide-memory.js";
import * as profile from "./profile.js";

export type BasisItem = profile.Ground;

const TITLES = () => join(mem.AIDE_HOME(), "basis-titles.json"); // Short title given to each item (so it shows under the same title in the next judgment too)
const readJson = (f: string, d: any) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };

/** Attaches previously given titles to the basis candidates */
export function withTitles(items: BasisItem[]): BasisItem[] {
  const titles = readJson(TITLES(), {});
  return items.map((x) => ({ ...x, title: titles[x.key] }));
}

/** Reads "§근거 P12=title | R2=title" (basis) and returns only the material used. New titles are saved and used next time too. */
export function parseBasis(raw: string, items: BasisItem[]): BasisItem[] {
  const m = raw.match(/§\s*근거[:\s]*([^\n]*)/);
  if (!m) return [];
  const byId = new Map(items.map((x) => [x.id, x]));
  const used: BasisItem[] = [];
  for (const part of m[1].split(/[|,]/)) {
    const mm = part.trim().match(/^([PR]\d+)\s*(?:=\s*(.+))?$/);
    const it = mm && byId.get(mm[1]);
    if (!it || used.some((u) => u.id === it.id)) continue;
    used.push({ ...it, title: it.title || mm![2]?.trim() || it.text.slice(0, 24) });
  }
  saveTitles(used);
  return used;
}

function saveTitles(used: BasisItem[]) {
  const titles = readJson(TITLES(), {});
  let changed = false;
  for (const u of used) if (u.key && !titles[u.key] && u.title) { titles[u.key] = u.title; changed = true; }
  if (changed) writeFileSync(TITLES(), JSON.stringify(titles, null, 1));
}

/** Edit one profile item ("work_preferences.relocation"). Empty text deletes it. */
export function editEntry(key: string, text: string): boolean {
  return profile.setPath(key, text);
}
