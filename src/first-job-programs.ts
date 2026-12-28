// The programs of "Apply to a program": a checked list that comes with Aide (command-center/cc/program-list.json). Read only
// from the Mac, never from the web. What the list does not know stays null (the page says "Not published"), and a deadline is
// compared with today, so a passed one is never shown as open.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type Program = { id: string; name: string; deadline: string | null; deadline_note: string | null; period: string | null; stage: string | null; industry: string | null;
  requirements: string | null; eligibility: string | null; terms: string | null; url: string | null; form_url: string | null; sign_in: boolean | null; sign_in_note: string | null;
  sources: Record<string, string>; /** the deadline is before today; null: no date is known */ passed: boolean | null };
export type Question = { id: string; question: string; asked_by: string[] };
export type ProgramList = { checked: string; programs: Program[]; questions: Question[]; problem?: "missing" | "broken" };

const file = () => process.env.VS_PROGRAM_LIST ?? fileURLToPath(new URL("../command-center/cc/program-list.json", import.meta.url));
const text = (x: unknown, max = 600): string | null => (typeof x === "string" && x.trim() ? x.replace(/\s+/g, " ").trim().slice(0, max) : null);
const web = (x: unknown): string | null => { try { const u = new URL(String(x)); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : null; } catch { return null; } };
/** A real day written YYYY-MM-DD, or null */
const day = (x: unknown): string | null => {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(x ?? ""));
  return m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) === m[0] ? m[0] : null;
};
/** Today on this Mac's own calendar */
export const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const dayWords = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

export function programList(now = new Date()): ProgramList {
  const none = (problem: "missing" | "broken"): ProgramList => ({ checked: "", programs: [], questions: [], problem });
  let raw = "", j: any;
  try { raw = readFileSync(file(), "utf8"); } catch { return none("missing"); }
  try { j = JSON.parse(raw); } catch { return none("broken"); }
  if (!Array.isArray(j?.programs)) return none("broken");
  const seen = new Set<string>(), programs: Program[] = [];
  for (const p of j.programs) {
    const id = String(p?.id ?? ""), name = text(p?.name, 80);
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id) || !name || seen.has(id)) continue;
    seen.add(id);
    const deadline = day(p.deadline);
    programs.push({ id, name, deadline, deadline_note: text(p.deadline_note), period: text(p.period), stage: text(p.stage), industry: text(p.industry), requirements: text(p.requirements),
      eligibility: text(p.eligibility), terms: text(p.terms), url: web(p.url), form_url: web(p.form_url), sign_in: typeof p.sign_in === "boolean" ? p.sign_in : null, sign_in_note: text(p.sign_in_note),
      sources: Object.fromEntries(Object.entries(p.sources && typeof p.sources === "object" ? p.sources : {}).flatMap(([k, u]) => { const w = web(u); return w ? [[k, w]] : []; })),
      passed: deadline ? deadline < today(now) : null });
  }
  if (!programs.length) return none("broken");
  const questions = (Array.isArray(j.questions) ? j.questions : []).flatMap((q: any) => {
    const id = text(q?.id, 40), question = text(q?.question, 300);
    return id && question ? [{ id, question, asked_by: Array.isArray(q.asked_by) ? q.asked_by.map(String) : [] }] : [];
  });
  // the ones still open first, in the list's own order (the page shows the same order, so "the first one" is the same one)
  return { checked: day(j.checked) ?? "", programs: [...programs.filter((p) => !p.passed), ...programs.filter((p) => p.passed)], questions };
}

const plain = (s: string) => s.replace(/\([^)]*\)/g, " ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const has = (t: string, w: string) => !!w && ` ${t} `.includes(` ${w} `);
const COMMON = new Set("a an the one to for of in and or with my program programs programme accelerator startup startups global first south park inc apply application let us please fund grant".split(" "));
/** The program these words name by its whole name or its short id ("YC"), or null. */
export function fullyNamed(said: string, list: Program[]): Program | null {
  const t = plain(said), hit = list.filter((p) => has(t, plain(p.name)) || has(t, plain(p.id)));
  return hit.length === 1 ? hit[0] : null;
}
/** The answer to "Which program?": also by one word of its name that no other one has, or by its place in the list. */
export function programIn(said: string, list: Program[]): Program | null {
  const whole = fullyNamed(said, list);
  if (whole) return whole;
  const t = plain(said).split(" ");
  const hit = list.filter((p) => plain(p.name).split(" ").some((w) => w.length > 2 && !COMMON.has(w) && t.includes(w) && list.filter((x) => has(plain(x.name), w)).length === 1));
  if (hit.length === 1) return hit[0];
  const nth = /^(?:the )?(first|second|third|fourth|fifth|last)(?: one| program)?$/.exec(plain(said))?.[1];
  return nth ? (nth === "last" ? list.at(-1) : list[["first", "second", "third", "fourth", "fifth"].indexOf(nth)]) ?? null : null;
}
