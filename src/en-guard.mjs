// English mode lock (2026-12-18): when the language setting is English, no Hangul reaches what the user sees or hears.
// Enforced here in code, not by the prompt. Three layers use this one file:
//   1. the role-start hook (cc/background.mjs): an Agent call whose description (the job's title on cards, boxes and in the
//      "… finished" line) has Hangul is turned down with "write the description in English";
//   2. the role title at its source (cc/main.ts task_started): if one still slips through, the card says "<Role> task";
//   3. the last line before the screen and the voice (coworker.ts ui() and say()): what is still Hangul after translation is
//      taken out, so a missing or failed translation shows English leftovers, never Korean.
// The one opening: the turn where the user's own words were in Korean (they asked what a word means, in Korean).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// syllables, jamo, compatibility jamo, extended jamo A/B
export const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uAC00-\uD7AF\uD7B0-\uD7FF]/;
const HANGUL_G = new RegExp(HANGUL.source, "g");
export const hasHangul = (t) => typeof t === "string" && HANGUL.test(t);

const HERE = dirname(fileURLToPath(import.meta.url));
let fileLocale;
/** The language setting: VS_LOCALE (coworker.ts sets it from config/settings.json for itself and every child, hooks too), else the file. */
export function englishMode(env = process.env) {
  const v = env.VS_LOCALE;
  if (v) return String(v).toLowerCase().startsWith("en");
  // tests (scripts/test-*) do not follow the user's language, like src/settings.ts: their expected text is Korean
  if (/\/scripts\/test-/.test(process.argv[1] ?? "")) return false;
  if (fileLocale === undefined) {
    try { fileLocale = String(JSON.parse(readFileSync(resolve(HERE, "../config/settings.json"), "utf8")).locale ?? "en-US"); } catch { fileLocale = "en-US"; } // no setting: English
  }
  return fileLocale.toLowerCase().startsWith("en");
}

/** The text with every Hangul part taken out: a bracket or quote holding Hangul goes whole, then any word with Hangul in it,
 *  then the separators and spaces left hanging. Nothing readable left: `fallback`. */
export function stripHangul(text, fallback = "") {
  if (!hasHangul(text)) return text;
  let s = String(text)
    .replace(/\([^()]*\)|\[[^\[\]]*\]|「[^」]*」|『[^』]*』|'[^'\n]*'|"[^"\n]*"|‘[^’\n]*’|“[^”\n]*”/g, (m) => (HANGUL.test(m) ? "" : m))
    .replace(new RegExp(`[^\\s()\\[\\]]*${HANGUL.source}[^\\s()\\[\\]]*`, "g"), "")
    .replace(HANGUL_G, "");
  s = s.split("\n").map((l) => l
    .replace(/[ \t]+/g, " ")
    .replace(/\s*([·•|/→])(?:\s*[·•|/→])+/g, " $1")     // two separators in a row
    .replace(/(?:\s*[·•|,:/→-])+\s*$/g, "")            // a separator left at the end
    .replace(/^\s*(?:[·•|,:/→]\s*)+/g, "")              // or at the start
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/\s+([.,!?;:)])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return /[A-Za-z0-9]/.test(s) ? s : fallback;
}

/** In English mode, text without Hangul (stripped, or `fallback`); in Korean mode the text as it is. */
export function enOnly(text, fallback = "", env = process.env) {
  if (typeof text !== "string" || !englishMode(env) || !hasHangul(text)) return text;
  return stripHangul(text, fallback);
}

/** A copy of a value (the box state) with every string stripped of Hangul in English mode, except under the keys in `keep`
 *  (ids, paths, the user's own words). Korean mode: the value as it is. */
export function enOnlyDeep(value, keep = [], env = process.env) {
  if (!englishMode(env)) return value;
  const skip = new Set(keep);
  const walk = (v, k) => {
    if (typeof v === "string") return skip.has(k) ? v : stripHangul(v, "");
    if (Array.isArray(v)) return v.map((x) => walk(x, k));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([kk, x]) => [kk, walk(x, kk)]));
    return v;
  };
  return walk(value, "");
}

/** A role job's title (the Agent description) for cards, boxes, the work list and the "finished" line. English mode with
 *  Hangul: "<Role> task", so a Korean title never shows even when the hook did not run (a call continued from before). */
export function enTitle(desc, role = "Aide", env = process.env) {
  const d = String(desc ?? "");
  if (!englishMode(env) || !hasHangul(d)) return d;
  return `${role || "Aide"} task`;
}

// what a tour shows and says (src/tour/player.js): its title, its last line, each step's title, words and "change" (before → now)
const TOUR_TEXT = ["title", "say", "bye"];
const stepKo = (st) => TOUR_TEXT.some((k) => hasHangul(st[k])) || hasHangul(st.change?.before) || hasHangul(st.change?.after);
/** The tour's parts that have Hangul ("step 3 'title'", "title"), for the code's check of a role's script. English mode only. */
export function tourKorean(script, env = process.env) {
  if (!englishMode(env) || !script || typeof script !== "object") return [];
  const out = TOUR_TEXT.filter((k) => hasHangul(script[k])).map((k) => `tour ${k}`);
  (Array.isArray(script.steps) ? script.steps : []).forEach((st, i) => {
    if (st && typeof st === "object" && stepKo(st)) out.push(`step ${i + 1}${st.title && !hasHangul(st.title) ? ` '${st.title}'` : ""}`);
  });
  return out;
}
/** The tour with its Korean taken out before it plays (the last line, after the check). Korean mode: as it is. */
export function tourEnglish(script, env = process.env) {
  if (!englishMode(env) || !script || typeof script !== "object") return script;
  const fix = (o) => {
    const c = { ...o };
    for (const k of TOUR_TEXT) if (typeof c[k] === "string") c[k] = stripHangul(c[k], "");
    if (c.change && typeof c.change === "object") c.change = Object.fromEntries(Object.entries(c.change).map(([k, v]) => [k, typeof v === "string" ? stripHangul(v, "") : v]));
    return c;
  };
  return { ...fix(script), steps: (Array.isArray(script.steps) ? script.steps : []).map((st) => (st && typeof st === "object" ? fix(st) : st)) };
}

/** The role-start hook's answer (PreToolUse on Agent): English mode and Hangul in the description → deny. Or null. */
export function agentTitleCheck(input, env = process.env) {
  if (!input || input.tool_name !== "Agent" || !englishMode(env)) return null;
  const d = String(input.tool_input?.description ?? "");
  if (!hasHangul(d)) return null;
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
    permissionDecisionReason: `Aide is in English mode: the description "${d}" is shown to the user as the job's title on cards and in speech, and it has Korean letters. Write the description in plain English (for example "Review tour of the onboarding mockup") and send the same call again. The prompt may stay as it is.` } };
}
