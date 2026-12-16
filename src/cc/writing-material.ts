// What the Application Writer gets for written answers, put in by code when it starts on a form (D51, 2026-12-07).
// Decision after the essay bench: one Writer, in order,
// and code hands it the appeal index and the answers the user confirmed. Measured there (3 forms x 2): 36 s → 30 s per
// application, cost not up, no wrong sentence. Before, the Writer got the appeal index as a path only (it seldom opened it)
// and rarely read the confirmed answers.
//   - Appeal index: a writing guide only (how to write, which story fits which question). Whether its lines count as grounds
//     for a sentence is not decided by the user yet: essay_basis (grounds.py) is unchanged, P/R facts stay the grounds.
//   - Confirmed answers: only what the user wrote or corrected ("by": "user"; AI drafts never), only the ones not tied to one
//     company, newest first, at most 10 and about 6,000 characters. For angle and tone; the resume and profile win.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as P from "../aide-paths.js";

export const APPEAL_HEAD = "WRITING GUIDE";
export const QA_HEAD = "ANSWERS THE USER CONFIRMED";
const MAX_QA = 10, MAX_QA_CHARS = 6000;

type Qa = { q?: string; a?: string; by?: string; instruction?: string; company?: string; title?: string | null; url?: string; at?: number };

/** Words that name the company the answer was for: the host or slug in its address and its title ("acme-corp" → "acme corp"). */
function companyWords(x: Qa): string[] {
  const out = new Set<string>();
  const skip = /^(www|jobs?|careers?|apply|job-boards|boards|eu|en|fr|com|io|co|org|net|app|hire|recruitee|greenhouse|lever|ashbyhq|workable|bamboohr|welcometothejungle|companies|linkedin|view|application|o)$/i;
  try {
    const u = new URL(String(x.url ?? ""));
    for (const p of [...u.host.split("."), ...u.pathname.split("/")]) {
      const w = decodeURIComponent(p).replace(/[-_]+/g, " ").trim();
      if (w.length >= 3 && !skip.test(w) && !/\d{3,}|^[a-f0-9-]{16,}$/i.test(p) && !/ (jobs?|f h|m f d|apply)\b/i.test(` ${w}`)) out.add(w.toLowerCase());
    }
  } catch {}
  for (const w of [x.company, x.title]) if (w && !/\./.test(String(w)) && !/linkedin/i.test(String(w))) out.add(String(w).toLowerCase());
  return [...out].filter((w) => w.length >= 3);
}

/** A question about this one company (why us, our values, what you bring to X) or an answer that names it. */
export function companyBound(x: Qa): boolean {
  const q = String(x.q ?? ""), a = String(x.a ?? "");
  if (/\bwhy\b[^?]*\b(us|join|here|company|team)\b|\bour (values?|mission|team|company|product)\b|\bresonates?\b|\bjoin us\b|pourquoi[^?]*(rejoindre|nous|chez)|\brejoindre\b|\bapporter à\s|\bnos valeurs\b|\bnotre (équipe|entreprise|mission)\b|\bwarum\b[^?]*\b(uns|bei)\b|\bunser(e|em|en)?\b|por qu[eé][^?]*(nosotros|unirte|unirse)|\bnuestr[oa]s?\b/i.test(q)) return true;
  const text = `${q}\n${a}`.toLowerCase();
  return companyWords(x).some((w) => new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(text));
}

export function confirmedAnswers(file = P.qa()): Qa[] {
  let rows: Qa[] = [];
  try { rows = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
  const seen = new Set<string>(), out: Qa[] = [];
  let chars = 0;
  for (const x of rows.filter((r) => r.by === "user" && r.q && r.a && !companyBound(r)).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))) {
    const key = String(x.q).trim().toLowerCase();
    if (seen.has(key)) continue; // the newest answer to the same question only
    const size = String(x.q).length + String(x.a).length + String(x.instruction ?? "").length;
    if (out.length >= MAX_QA || (out.length && chars + size > MAX_QA_CHARS)) break;
    seen.add(key); out.push(x); chars += size;
  }
  return out;
}

/** The block that goes after APPLICANT FACTS in ats_map's answer. "" when there is nothing to give. */
export function block(o: { appeal?: string; qa?: string } = {}): string {
  let appeal = "";
  try { appeal = readFileSync(o.appeal ?? P.appeal(), "utf8").trim(); } catch {}
  const qa = confirmedAnswers(o.qa);
  const parts: string[] = [];
  if (appeal) parts.push(`${APPEAL_HEAD} (the appeal index, read in code: how to write written answers and which story fits which question. Not grounds: a sentence still rests on APPLICANT FACTS, P… and R…; where this guide and the facts differ, the facts win):\n${appeal}`);
  if (qa.length) parts.push(`${QA_HEAD} (${qa.length}, newest first, none tied to one company: the user wrote or corrected these, with what they asked for. Follow their angle and tone for a written answer; facts come from APPLICANT FACTS, which win where these differ):\n${qa.map((x) => `- Q: ${x.q}${x.instruction ? `\n  The user asked: ${x.instruction}` : ""}\n  Answer: ${x.a}`).join("\n")}`);
  return parts.length ? `\n${parts.join("\n\n")}` : "";
}

/** A field that wants a written answer, by its label as `$AB fields` prints it ("label = value"). The same test is in the hand
 *  (v2/bin/ab, WRITTEN), which also counts any visible text area. */
export const WRITTEN = /\b(why|describe|tell us|explain|cover letter|motivation|lettre|pourquoi|warum|por qu[eé]|anything else|additional information|what (interests|excites|makes|would)|how (would|do|did|have) you)\b/i;
export const hasWritten = (fields: string) => fields.split("\n").some((l) => WRITTEN.test(l.split(" = ")[0] ?? ""));

/** What ats_map adds after APPLICANT FACTS. Only when needed (measured on a form with no written answer: the block costs
 *  about a quarter more per application and saves nothing): the page already shows a written-answer field → the block now;
 *  otherwise it waits in the hand's folder and the hand adds it once to the `fields` output that first shows one. Without a
 *  hand of its own (no hand folder) the block goes in now. */
export function forForm(pageFields: string, handCommand: string): string {
  const dir = dirname(handCommand), file = join(dir, "writing.md"), shown = join(dir, "writing.shown");
  const own = /\/work\/hands\/[^/]+$/.test(dir) && existsSync(dir);
  const text = block();
  if (!text) return "";
  if (!own) return text;
  try { rmSync(shown, { force: true }); } catch {}
  if (hasWritten(pageFields)) { try { writeFileSync(shown, ""); } catch {} return text; }
  try { writeFileSync(file, text.trimStart() + "\n"); } catch { return text; }
  return `\n${APPEAL_HEAD}: none on this page. When the form shows a written answer, \`$AB fields\` adds the writing guide and the answers the user confirmed once: read them before writing.`;
}
