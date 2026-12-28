// Applicant profile (~/.aide/projects/jobsearch/shared/profile.json): the one and only source of what Aide knows about the applicant.
//   Application judgment (Career Coach), applications (Application Writer), and the front end all read the same text in full. Newly heard words, whichever role
//   heard them, go through one place (the filing step) into fields by meaning, and changed values are replaced, not appended.
//   The only code that reads and writes it is command-center/aide/applicant.py (the application engine's answer.py and fill.js use the same code). This is its front window.
//   The structure was decided by testing: command-center/aide/memeval/RESULTS.md
import { L } from "./lang.mjs";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as mem from "./aide-memory.js";
import { AIDE_ROOT, CC_AIDE_DIR, CC_DIR, FILL_DIR as FILL_DIR_FN } from "./install-root.js";

const SCRIPT = join(CC_AIDE_DIR(), "applicant.py");
const env = () => ({ ...process.env, AIDE_HOME: mem.AIDE_HOME() });
/** The applicant profile belongs to the job-search project, which is not part of the public Aide. Without its code every
 *  read here is empty and every write says so, with no process started and nothing in the log. */
const HERE = existsSync(SCRIPT);
const NOT_HERE = "no applicant profile in this Aide";

/** The shape used by the code that fills fields mechanically (fill.js, greenhouse.ts). Built from the profile every time (not stored). */
export type Legacy = {
  profile: Record<string, any>;
  facts: Record<string, any>;
  salary_policy: Record<string, any>;
  answers: Record<string, string>;
  education: any[];
  sources: Record<string, string>;
  experience_skills: Record<string, string>;
  switches: Record<string, string | null>; // Yes/No read by the fill.js rules (if the profile value changes, the rule steps back and the model answers)
};
/** Candidate grounds for a judgment: profile entries (P…) and resume fragments (R…) */
export type Ground = { id: string; source: "profile" | "resume"; key: string; text: string; title?: string };
export type Filed = { durable?: boolean; filed?: boolean; summary?: string; changed?: string[]; procedure?: { text: string; role?: string | null } | null; error?: string | null; saved?: number };

const EMPTY: Legacy = { profile: {}, facts: {}, salary_policy: {}, answers: {}, education: [], sources: {}, experience_skills: {}, switches: {} };

function call(args: string[], input?: unknown, timeout = 20_000): { ok: boolean; out: string; err: string } {
  if (!HERE) return { ok: false, out: "", err: NOT_HERE };
  const r = spawnSync("python3", [SCRIPT, ...args], { input: input === undefined ? undefined : JSON.stringify(input), encoding: "utf8", timeout, env: env(), maxBuffer: 32 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? "", err: String(r.stderr || r.error || "").trim().slice(-300) };
}
function json<T>(args: string[], input: unknown, fallback: T): T {
  const r = call(args, input);
  if (!r.ok) {
    if (HERE) console.log(`  (applicant profile ${args[0]} failed: ${r.err})`);
    return fallback;
  }
  try { return JSON.parse(r.out) as T; } catch { return fallback; }
}

export const legacy = (): Legacy => ({ ...EMPTY, ...json<Partial<Legacy>>(["legacy"], undefined, {}) });

/** Text that every role reads. With judge=true, contact and survey fields are left out (they are not grounds for judging whether to apply). */
export function memory(judge = false): string {
  const r = call(judge ? ["memory", "--judge"] : ["memory"]);
  return r.ok ? r.out.trim() : "";
}

/** The text to send for "Should I apply to this?", and the list of grounds the answer will point to by number. null if the profile cannot be read. */
export function judgePrompt(posting: string, ask: string, lang: string, resume?: string): { prompt: string; items: Ground[] } | null {
  const r = json<{ prompt?: string; items?: Ground[] } | null>(["judge-prompt"], { posting, ask, lang, resume }, null);
  return r?.prompt ? { prompt: r.prompt, items: r.items ?? [] } : null;
}

/** What the 'should I apply?' skill reads: part of the memory used for judging + resume + job posting body (measurements: command-center/aide/judgeeval/RESULTS.md, 2026-11-26) */
export function judgeInput(tab: string, ask: string, lang: string): string | null {
  return json<{ prompt?: string } | null>(["judge-input"], { posting: tab, ask, lang }, null)?.prompt ?? null;
}

/** Fast path for 'should I apply?' (2026-11-27): code looks first (application history in the command center, languages the user doesn't speak). If say, it ends with those words without a model,
 *  otherwise it calls the model once with system+prompt. If not_posting, it sends it back to the main session. */
export type JudgeFast = { not_posting?: boolean; why?: string; say?: string; verdict?: string; lead?: string | null; system?: string; prompt?: string; checks?: any };
export function judgeFast(tab: string, ask: string, lang: string): JudgeFast | null {
  return json<JudgeFast | null>(["judge-fast"], { posting: tab, ask, lang }, null);
}

/** "let's apply" (2026-11-27): checks in the command center whether the posting was already sent, and if not, starts pre-filling in the dedicated Chrome.
 *  start=false: only check and start nothing (2026-12-02: when filling in the user's Chrome, only the check is done here). */
export type ApplyFast = { not_posting?: boolean; why?: string; say?: string; verdict?: string; started?: boolean; url?: string; title?: string };
export function applyFast(tab: string, note = "", start = true): ApplyFast | null {
  return json<ApplyFast | null>(["apply-fast"], { posting: tab, note, dry: !start || process.env.VS_APPLY_DRY === "1" }, null); // dry: nothing starts
}

/** What the skill reads and on which words it moves straight on (applicant.py SKILL_MEMORY): read once at startup. */
let skillMem: Record<string, { triggers?: string[]; yes?: string }> | null = null;
const rx = (p: string) => { try { return [new RegExp(p, "i")]; } catch { return []; } };
export function skillTriggers(skill: string): RegExp[] {
  if (!skillMem) skillMem = json<Record<string, any>>(["skill-memory"], undefined, {});
  return (skillMem?.[skill]?.triggers ?? []).flatMap(rx);
}

/** The user edits one entry directly (grounds for judgment in the Aide box, command center). Empty text deletes it. */
export function setPath(path: string, text: string): boolean {
  return json<{ ok?: boolean }>(["set", path, text], undefined, {}).ok === true;
}

/** Contact details learned from an application form (name, etc.): fills only the empty fields. */
export function mergeIdentity(fields: Record<string, string | undefined>) {
  json(["identity"], fields, {});
}

// ── Writing: one at a time, in the background (the filing step calls the model once and takes a few seconds)
let inflight: Promise<unknown> = Promise.resolve();
let before: Promise<unknown> = Promise.resolve(); // What is still being checked ahead of filing (memory-gate.ts)
export const until = (p: Promise<unknown>) => { before = Promise.all([before, p.catch(() => {})]); };
/** Waits until everything being filed has gone in: so that judgments and applications do not miss what was just said. */
export const settled = (): Promise<unknown> => before.then(() => inflight.catch(() => {}));

function runAsync(args: string[], input: unknown, timeout = 900_000): Promise<Filed> {
  if (!HERE) return Promise.resolve({ error: NOT_HERE });
  return new Promise((resolve) => {
    const p = spawn("python3", [SCRIPT, ...args], { env: env(), stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill(), timeout);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(timer); resolve({ error: String(e.message) }); });
    p.on("close", (code) => {
      clearTimeout(timer);
      try { resolve(code === 0 ? (JSON.parse(out) as Filed) : { error: err.trim().slice(-300) || `exit ${code}` }); } catch { resolve({ error: L("정리 결과를 읽지 못했어요", "Could not read the sorted result") }); }
    });
    p.stdin.end(JSON.stringify(input));
  });
}
function queue(args: string[], input: unknown): Promise<Filed> {
  const job = inflight.then(() => runAsync(args, input));
  inflight = job.catch(() => {});
  return job;
}

// The writes below (remember, fileAnswers) are called only by memory-gate.ts: memory goes through Opus before it is written.
/** Files what the user said into the profile. If there is an error and no filed, the filing step could not run: the caller must keep it somewhere else. */
export const remember = (text: string): Promise<Filed> => queue(["remember"], { text });

/** Answers the user gave for blank fields in an application: only saved right away so they can be reused for the same question (no model). */
export function saveAnswers(answers: Record<string, string>) {
  call(["answered"], { answers, file: false });
}
/** Files the facts that answer reveals into the profile */
export const fileAnswers = (answers: Record<string, string>): Promise<Filed> => queue(["answered"], { answers });
