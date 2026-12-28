// Salary in the cc architecture. 2026-12-07, the user changed the rule (docs/spec D32): don't ask about salary; record the grounds, then enter it. Before, Aide proposed a number and waited for a yes (D31's gate).
//   1. the Writer calls the `salary` hand → Aide researches (v2/eyes.researchSalary: posted pay → this company on
//      Glassdoor and Levels.fyi → similar roles → an estimate)
//   2. the grounds are written and checked FIRST (command-center/aide/fill/grounds.py `salary`: sources, range, what the
//      posting asks, what the resume holds, why this number), shown when the user clicks the salary field (essay-bar.ts)
//   3. only then the number is let through: the hand (v2/bin/ab) fills a salary field only with the number written here
//   4. the Writer's report says what it put in. Sending stays the user's.
// The number is Aide's research or an amount the user said (saidByUser): never one a model made up on its own.
// The user's floors (profile compensation) are kept in code for a researched number.
// One file holds what the hand may enter, <AIDE_HOME>/pending-salary.json (the file v2 uses):
// { [posting key]: { value, ok, unit, by, at, session, task? } }.
import { isEn } from "../lang.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as mem from "../aide-memory.js";
import * as P from "../aide-paths.js";

export type Entry = { value: string; ok: string; unit?: string; by: "research" | "user"; at: string; session: string; task?: string };
const FILE = () => join(mem.AIDE_HOME(), "pending-salary.json");
const load = (): Record<string, any> => { try { return JSON.parse(readFileSync(FILE(), "utf8")); } catch { return {}; } };

/** One posting = host + the first path parts (the same key v2 and bin/ab use). */
export const postKey = (u: string) => { try { const x = new URL(u); return x.host + x.pathname.split("/").slice(0, 4).join("/"); } catch { return u; } };

/** What was put in for this posting in this work session. */
export const entered = (url: string, session: string): Entry | null => { const e = load()[postKey(url)]; return e && e.session === session && e.ok ? e : null; };

/** The hand may now enter this number in this posting's salary field, and no other. */
export function allow(url: string, session: string, r: { value: string; unit?: string; by: Entry["by"] }, task?: string): Entry {
  const all = load();
  const e: Entry = { value: r.value, ok: r.value, unit: r.unit, by: r.by, at: new Date().toISOString(), session, ...(task ? { task } : {}) };
  all[postKey(url)] = e;
  writeFileSync(FILE(), JSON.stringify(all, null, 1));
  return e;
}

/** Nothing may be entered for this posting any more (a new judgment is running). */
export function withdraw(url: string) {
  const all = load();
  delete all[postKey(url)];
  writeFileSync(FILE(), JSON.stringify(all, null, 1));
}

/** Every amount the user said: "50000", "50,000", "50 000", "50k", "5만 5천" (55,000), "5.5만" (55,000), "6만" (60,000). Small numbers ("2번째", 2nd) are not amounts. */
export function numbersIn(said: string): string[] {
  const out: string[] = [];
  for (const m of String(said ?? "").matchAll(AMOUNT)) {
    const n = m[1] ? Math.round(Number(m[1].replace(",", ".")) * 10000 + Number(m[2] ?? 0) * 1000)
      : m[3] ? Math.round(Number(m[3].replace(",", ".")) * 1000) : Number(m[0].replace(/[ ,.]/g, ""));
    if (n >= 100) out.push(String(n));
  }
  return out;
}
const AMOUNT = /(\d+(?:[.,]\d+)?)\s*만\s*(?:(\d+)\s*천)?|(\d+(?:[.,]\d+)?)\s*k\b|\d{1,3}(?:[ ,.]\d{3})+|\d+/gi;

/** Is this amount one the user said (itself, or its monthly or yearly form)? */
export function saidByUser(n: string, said: string[]): boolean {
  const v = Number(n);
  return said.some((s) => { const x = Number(s); return x === v || Math.round(x / 12) === v || x * 12 === v; });
}

/** The user's floor for a case the research named (profile compensation.floors_eur_per_year); the lowest floor when the
 *  case has no number of its own. null: no floors written. */
export function floorFor(rule?: string): number | null {
  try {
    const f = JSON.parse(readFileSync(P.profile(), "utf8")).compensation?.floors_eur_per_year ?? {};
    if (rule && typeof f[rule] === "number") return f[rule];
    const all = Object.values(f).filter((x): x is number => typeof x === "number");
    return all.length ? Math.min(...all) : null;
  } catch { return null; }
}

/** The floor this number is under, or null. Read in EUR per year: from the number itself when it is in EUR, else from the
 *  research's own conversion. */
export function underFloor(r: { value: string; unit?: string; eur_per_year?: number; floor_rule?: string }): number | null {
  const floor = floorFor(r.floor_rule);
  if (floor === null) return null;
  const unit = String(r.unit ?? ""), own = /^[\d\s.,]+$/.test(r.value) ? Number(r.value.replace(/[\s,]|\.(?=\d{3}\b)/g, "")) : NaN;
  const eur = /EUR|€/i.test(unit) && own ? own * (/month|mois|monat/i.test(unit) ? 12 : 1) : Number(r.eur_per_year) || NaN;
  return eur < floor ? floor : null;
}

/** "세전 연 50,000 EUR" (50,000 EUR a year before tax): the number as the Writer's report says it. */
export function amount(value: string, unit?: string): string {
  const u = String(unit ?? "");
  const per = /month|mois|monat|월/i.test(u) ? "월 " : /year|annum|annual|yearly|연/i.test(u) ? "연 " : /day|일/i.test(u) ? "일 " : /hour|시간/i.test(u) ? "hourly " : "";
  const tax = /gross|brut|세전/i.test(u) ? "세전 " : /\bnet\b|세후/i.test(u) ? "net " : "";
  const cur = (u.match(/\b(EUR|USD|GBP|PLN|CHF|KRW|CZK|SEK|NOK|DKK|HUF|RON|CAD|AUD|SGD|JPY)\b|[€$£]/i) ?? [])[0] ?? "";
  const n = /^\d{4,}$/.test(value) ? Number(value).toLocaleString("en-US") : value;
  if (isEn()) { // "63,000 EUR a year before tax"
    const perEn = ({ "월 ": " a month", "연 ": " a year", "일 ": " a day", "시간당 ": " an hour" } as Record<string, string>)[per] ?? "", taxEn = tax === "세전 " ? " before tax" : tax ? " after tax" : "";
    return `${n}${cur ? ` ${cur.toUpperCase()}` : ""}${perEn}${taxEn}`;
  }
  return `${tax}${per}${n}${cur ? ` ${cur.toUpperCase()}` : ""}`;
}
