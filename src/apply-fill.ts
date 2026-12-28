// Fills in an application in one go (on any ATS: Greenhouse, Ashby, Lever, Recruitee, SmartRecruiters, LinkedIn Easy Apply…).
// The engine is command-center/aide/fill/fill.js (reads the page DOM, fills it, then reports the remaining fields).
// Order: open the form → read the job posting text → attach the resume (CDP, including fields inside shadow DOM) → fill by rules
//       → for the remaining questions, answer.py (claude -p) writes answers from the applicant profile, resume and posting → fill again → report only what is left.
//       What the profile cannot answer (facts never heard, such as a driver's license or a criminal record) is not made up; it is returned as words to ask the user.
// All facts about the applicant come from a single applicant profile (profile.ts → command-center/aide/applicant.py).
// Submit is never pressed.
import * as AP from "./aide-paths.js";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { emit } from "./events.js";
import { AUTH_STATE, askLogin, perCompany, signInOrCreate, type AuthState } from "./apply-account.js";
import * as prof from "./profile.js";
import * as gate from "./memory-gate.js";
import * as ae from "./chrome-ae.js";
import { act, ladder, readMemory, tr } from "./act.js";
import * as mem from "./aide-memory.js";
import { hostOf, learn as learnSite, sitesFile, used as usedSite, wayFor } from "./apply-sites.js";
import { findFormWithOpus, RESCUE_MODEL } from "./rescue.js";
import { salaryLookup, salaryText, type Salary } from "./salary.js";
import { activate, evaluate, findUserTarget, openTabSafe, POINTER_INSTALL, send, setFiles, trustedClick, trustedType, userChromeConnected, userChromeReady, waitFor, type Target } from "./cdp.js";
import { userChromeAllowed } from "./v2/ab.js";
import { AIDE_ROOT, CC_AIDE_DIR, CC_DIR, FILL_DIR as FILL_DIR_FN } from "./install-root.js";
import { L } from "./lang.mjs";

const FILL_DIR = FILL_DIR_FN();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** An expression that searches the document and all open shadow roots (SmartRecruiters and LinkedIn have their fields inside shadow DOM). */
const DEEP = `(sel) => { const out = []; (function w(r) { out.push(...r.querySelectorAll(sel)); for (const e of r.querySelectorAll('*')) if (e.shadowRoot) w(e.shadowRoot); })(document); return out; }`;
// An application form: a visible email field whose form (or nearest large container) holds at least 3 visible fields.
// A lone newsletter / job-alert email box in the footer is not one.
const HAS_FORM = `(${DEEP})('input[type=email], input[name*=email i], input[id*=email i], input[autocomplete=email]').some((e) => {
  const vis = (x) => x.offsetWidth || x.getClientRects().length;
  if (!vis(e)) return false;
  let box = e.form || e.closest('form'); if (!box) { box = e; for (let k = 0; k < 8 && box.parentElement; k++) { box = box.parentElement; if ([...box.querySelectorAll('input, textarea, select')].filter(vis).length >= 3) break; } }
  const n = [...box.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select')].filter(vis).length;
  const lbl = (e.labels && e.labels[0] ? e.labels[0].innerText : '') + ' ' + (e.placeholder || '') + ' ' + (e.getAttribute('aria-label') || '');
  if (/without domain|sans domaine|ohne domain|work email|company email/i.test(lbl)) return false;
  return n >= 3 && !/newsletter|job alert|talent (community|network)|subscribe|connect|already work|déjà chez|bereits bei|employee login|sign in|log in/i.test((box.innerText || '').slice(0, 400));
})`;
// Buttons that reveal the form, in the languages we meet. Never a send button ("submit application", "send").
// Workday: "Apply" then "Apply Manually" (data-automation-id adventureButton / applyManually).
const OPEN_FORM = `(() => {
  // Starts with an apply word, at most a few more words ("Postuler à cette offre d'emploi", "Apply for this job").
  const rx = /^(apply|easy apply|i'?m interested|start (your )?application|apply manually|postuler|candidater|je postule|candidature|(jetzt |online )?bewerben|auf diese stelle bewerben|zur bewerbung|solliciteer|aplicar|candidatar|candidatura|inscríbete|sök|ansök|hae|ansøg|søk)\\b[^\\n]{0,40}$/i;
  const NOT = /submit|send|senden|absenden|envoyer|soumettre|linkedin|indeed|google|seek|xing|facebook|with your|avec votre|mit ihrem|later|später|plus tard/i;
  const els = (${DEEP})('[data-automation-id=applyManually], [data-automation-id=adventureButton], button, a, [role=button], input[type=button]');
  const vis = (e) => e.offsetWidth || e.getClientRects().length;
  const txt = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  const b = els.find((e) => vis(e) && /^(applyManually|adventureButton)$/.test(e.getAttribute('data-automation-id') || ''))
    || els.find((e) => vis(e) && rx.test(txt(e)) && !NOT.test(txt(e)));
  if (b) { b.scrollIntoView({ block: 'center' }); b.click(); return txt(b) || 'clicked'; } return ''; })()`;
// The dedicated browser path also clicks with the black cursor
const OPEN_FORM_POINTED = OPEN_FORM.replace("(() => {", "(async () => {").replace("b.click();", "if (window.__aidePoint) await window.__aidePoint(b); b.click();");
// The page's list of iframes (address, size). The inside of a cross-domain iframe cannot be read by page scripts, so if it is an application iframe, open its address separately.
const FRAMES = `JSON.stringify([...document.querySelectorAll('iframe')].map((f) => { const r = f.getBoundingClientRect(); let host = ''; try { host = new URL(f.src, location.href).host; } catch (e) {} return { src: f.src, host, w: Math.round(r.width), h: Math.round(r.height) }; }).filter((f) => /^https?:/.test(f.src)))`;
const ATS_HOST = /greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com|teamtailor\.com|personio\.|jobvite\.com|icims\.com|bamboohr\.com|myworkdayjobs\.com|breezy\.hr|applytojob\.com|join\.com|pinpointhq\.com|successfactors|taleo\.net|workforcenow|jazzhr|homerun\.co|factorialhr|flatchr|welcomekit/i;
/** Is this an iframe holding an application: it is an application site (ATS) address, or its address has application words and it is large enough to be seen on screen. Ads, newsletters and videos are not. */
const isAppFrame = (f: { src: string; host: string; w: number; h: number }) =>
  !/tally\.so|youtube|vimeo|google|doubleclick|hubspot|recaptcha|hcaptcha|cookie|consent|facebook|linkedin\.com\/embed/i.test(f.src) &&
  (ATS_HOST.test(f.host) || (/job_app|apply|application|candidat|bewerb|postul/i.test(f.src) && f.w > 300 && f.h > 200));
const profileLines = () => { try { return prof.memory().split("\n").filter((l) => l.trim() && !/^\s*(\[|#)/.test(l)).length; } catch { return 0; } };
// A posting that is gone: say so instead of "no form".
const CLOSED = `(() => { const t = (document.body ? document.body.innerText : '').slice(0, 20000);
  return /not_found=true|[?&]error=true/.test(location.href) || /(position|job|posting|vacancy|ad|role|offer)( you('re| are) looking for)? (is|has been)? ?(no longer (active|available|open|accepting)|closed|expired|filled)|no longer accepting applications|this job (is )?(no longer|not) available|diese stelle ist (leider )?nicht mehr|cette offre n.est plus|offre (expirée|pourvue)/i.test(t); })()`;
/** The one place that moves a multi-step form forward. It clicks only a Next / Continue / Save-and-Continue button and
 *  refuses anything that sends the application (Submit, Send, Apply, Review-page buttons), whatever its automation id. */
const NEXT_STEP = `(async () => {
  const NEXT = /^(next|next step|continue|save (and|&) continue|save & next|weiter|nächster schritt|suivant|continuer|siguiente|continuar|volgende|avanti)\\s*(›|>|→)?$/i;
  const SEND = /submit|send|apply|review and submit|finish|complete|envoyer|soumettre|postuler|absenden|senden|bewerben|enviar|inviare|verzenden|confirm/i;
  const vis = (e) => e.offsetWidth || e.getClientRects().length;
  // Web-component buttons too (SmartRecruiters spl-button / oc-button): click the native button inside them.
  const all = (${DEEP})('button, [role=button], input[type=button], input[type=submit], a[role=button], spl-button, oc-button');
  const txt = (e) => (e.innerText || e.textContent || e.value || e.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  // Workday: the same automation id is "Submit" on the Review step; the text decides.
  if (/\\breview\\b/i.test((document.querySelector('[data-automation-id=progressBarActiveStep]') || {}).innerText || '')) return '';
  const b = all.find((e) => vis(e) && !e.disabled && NEXT.test(txt(e)) && !SEND.test(txt(e)));
  if (!b) return '';
  document.querySelectorAll('[data-aide-hit]').forEach((x) => x.removeAttribute('data-aide-hit'));
  b.setAttribute('data-aide-hit', '1'); // if the simulated click is ignored, Aide really presses the same button over CDP
  const target = b.shadowRoot?.querySelector('button') || b;
  if (window.__aidePoint) await window.__aidePoint(target); else b.scrollIntoView({ block: 'center' });
  target.click(); return txt(b);
})()`;

/** Every file input with what it is for, read from its own nearest text: 'autofill' (parse-my-resume boxes),
 *  'resume' (the resume/CV field), or '' (cover letter, photo, other). Images-only inputs are never a resume. */
export const FILE_SLOTS = `(() => (${DEEP})('input[type=file]').map((e, i) => {
  let n = e, near = '';
  const KEY = /resume|résumé|\\bcv\\b|curriculum|lebenslauf|cover|motivation|anschreiben|lettre|photo|avatar|portfolio|transcript|autofill|parse/i;
  // Climb until the text names what this input is for (the first level that does is this input's own label).
  for (let k = 0; k < 7 && n && !KEY.test(near); k++) { n = n.parentElement || (n.getRootNode() instanceof ShadowRoot ? n.getRootNode().host : null); near = (n?.innerText || '').trim(); }
  near = (near.slice(0, 160) + ' ' + (e.getAttribute('aria-label') || '') + ' ' + e.name + ' ' + e.id).toLowerCase();
  const acc = (e.getAttribute('accept') || '').toLowerCase();
  const imagesOnly = acc && /image/.test(acc) && !/pdf|doc/.test(acc);
  const cover = !imagesOnly && /cover|motivation|anschreiben|lettre/.test(near.split(/resume|résumé|\\bcv\\b|curriculum|lebenslauf/)[0]);
  const kind = cover ? 'cover' : imagesOnly || /cover|motivation|anschreiben|lettre|photo|avatar|portfolio|transcript/.test(near.replace(/autofill from resume|upload your resume/g, '') .split(/resume|résumé|\\bcv\\b|curriculum|lebenslauf/)[0] + ' ' + e.id) ? ''
    : /autofill|auto-fill|parse|import|quick apply/.test(near) ? 'autofill'
    : /resume|résumé|\\bcv\\b|curriculum|lebenslauf/.test(near) ? 'resume' : '';
  return { i, kind, has: e.files && e.files.length ? e.files[0].name : '', req: e.required || e.getAttribute('aria-required') === 'true' || /[*✱]/.test(near.slice(0, 40)) };
}))()`;
const FILE_AT = (i: number) => `(${DEEP})('input[type=file]')[${i}]`;
const RESUME_INPUT = `(() => { const f = (${DEEP})('input[type=file]');
  const ctx = (e) => { let n = e, s = ''; for (let k = 0; k < 5 && n; k++) { s += ' ' + (n.getAttribute?.('data-test') || '') + ' ' + (n.innerText || ''); n = n.parentElement || (n.getRootNode() instanceof ShadowRoot ? n.getRootNode().host : null); } return (s + ' ' + e.name + ' ' + e.id).toLowerCase(); };
  const ok = (e) => !/cover|photo|avatar|image|profile picture/.test(ctx(e)) && !/image/.test(e.getAttribute('accept') || '');
  return f.find((e) => ok(e) && /resume|cv\\b|curriculum/.test(ctx(e))) || f.find(ok) || null; })()`;

/** The applicant profile in the shape the field-filling code uses (profile.ts legacy) */
function applicant(): prof.Legacy {
  return prof.legacy();
}

/** What the user answered this time is kept in the profile's saved answers so it can be used on the next application too (question text → answer). */
// Whether an answer can be reused: leave out questions that vary by company or role (why us, cover letter, salary…) and long free-text ones,
// and keep only factual or choice answers (work eligibility, work arrangement, where you heard about it, etc.).
const JOB_SPECIFIC = /cover letter|motivation|why (do you|are you|us|this|our|join|should)|interest(ed|s you)? in|excite|this (role|position|job|company|team|opportunity)|our (company|team|mission|product)|about us|what (draws|attracts)|salary|compensation|pay\b|rate\b|notice period|start date|when can you start/i;
const reusableAnswer = (q: string, v: string) => !JOB_SPECIFIC.test(q) && String(v).trim().length > 0 && String(v).length <= 200;

/** Application answers the user chose or wrote: only reusable ones go into the profile. The same question gets that answer again as is,
 *  and the facts the answer reveals (e.g. has a driver's license) are organized in the profile, so differently worded questions and application decisions know them too. */
function remember(answers: Record<string, string>) {
  if (process.env.AIDE_BENCH) return; // benchmark runs never write the applicant's facts
  const keep = Object.entries(answers).filter(([q, v]) => q.trim() && reusableAnswer(q, String(v)));
  if (!keep.length) return;
  void gate.answered(Object.fromEntries(keep.map(([q, v]) => [q.trim(), String(v)]))).then((r) => {
    if (r.error) console.log(`  (Couldn't save the application answers to the profile: ${r.error})`);
    else if (r.changed?.length) emit({ type: "memory", text: `${L("지원자 프로필", "Applicant profile")}: ${r.summary || r.changed.join(", ")}` } as any);
  });
}

const home = (p: string) => p.replace(/^~(?=\/)/, homedir()).split(" (")[0];
const MON: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
/** "Jul 2024–Present · Remote" -> { start: "07/2024", end: null, current: true } */
function dates(d: string) {
  const [a, b] = String(d).split("·")[0].split(/[–-]/).map((x) => x.trim());
  const mmYYYY = (x = "") => { const m = x.match(/([A-Za-z]{3})[a-z]*\s+(\d{4})/); return m ? `${MON[m[1].toLowerCase()] ?? "01"}/${m[2]}` : null; };
  return { start: mmYYYY(a), end: /present/i.test(b ?? "") ? null : mmYYYY(b), current: /present/i.test(b ?? "") };
}
/** Work history from resume-content.json, newest first: for empty experience blocks on a form. */
function experience() {
  try {
    const src = applicant().sources ?? {};
    if (!src.resume_json) return [];
    const r = JSON.parse(readFileSync(home(src.resume_json), "utf8"));
    return (r.experience ?? []).map((e: any) => {
      const [title, company] = String(e.title).split("·").map((x) => x.trim());
      const bullets = [...(e.bullets ?? []), ...(e.projects ?? []).flatMap((p: any) => p.bullets ?? [])];
      // description_full: the resume's own text for this job, every line (projects with their name and descriptor).
      const full = [...(e.bullets ?? []).map((b: string) => "• " + b), ...(e.projects ?? []).flatMap((p: any) => [`${p.name}${p.descriptor ? ` (${p.descriptor})` : ""}`, ...(p.bullets ?? []).map((b: string) => "• " + b)])].join("\n");
      return { title, company, location: String(e.date).split("·")[1]?.trim() ?? "", ...dates(e.date), description: bullets.slice(0, 4).map((b: string) => "• " + b).join("\n"), description_full: full };
    });
  } catch { return []; }
}
/** French posting -> the French CV, otherwise the English one (applicant.json sources). */
export function chooseResume(jd: string, fallback?: string): string | undefined {
  const src = applicant().sources ?? {};
  const words = (jd.toLowerCase().match(/\b(le|la|les|des|du|vous|nous|pour|avec|une|est|sur|dans|poste|vos|votre)\b/g) ?? []).length;
  const en = (jd.toLowerCase().match(/\b(the|and|you|with|for|our|your|role|team|will)\b/g) ?? []).length;
  const pick = words > en && src.resume_pdf_fr ? home(src.resume_pdf_fr) : src.resume_pdf ? home(src.resume_pdf) : fallback;
  return pick && existsSync(pick) ? pick : fallback;
}

export function profile(extra: Record<string, string>): Record<string, any> {
  const a = applicant();
  const edu = (a.education ?? [])[0] ?? {};
  return { ...(a.profile ?? {}), facts: a.facts ?? {}, answers: { ...(a.answers ?? {}), ...extra }, sw: a.switches ?? {}, school: edu.school ?? "", education: a.education ?? [], experience: experience(),
    languages: (() => { try { return JSON.parse(readFileSync(AP.profile(), "utf8")).languages ?? {}; } catch { return {}; } })() };
}

function engine(): string {
  return readFileSync(join(FILL_DIR, "fill.js"), "utf8").replace("export async function run", "async function run");
}

/** Filling takes tens of seconds when there are many fields: evaluate once with a long time limit. */
export async function runFill(t: Target, P: any): Promise<any> {
  const expression = `(async () => { ${POINTER_INSTALL}\n${engine()}\n return await run(${JSON.stringify(P)}); })()`;
  const [r] = await send(t, [{ method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }], 180_000);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] ?? L("페이지 오류", "Page error"));
  return r.result?.value;
}

function pendingOf(R: any) {
  // Every question goes with its options, so the model answers with one of them exactly.
  const find = (l: string) => [...R.unknown, ...R.failed, ...R.essays].find((x: any) => x.label === l || l.startsWith(x.label)) ?? {};
  const optsOf = (l: string) => find(l).options ?? [];
  // Length limits read from the field (maxlength, "0/255", "max 100 words") go with the question.
  const lim = (x: any) => ({ max_chars: x.max_chars, max_words: x.max_words, one_line: x.one_line });
  const out: any[] = R.emptyRequired.map((l: string) => ({ label: l, kind: "empty-required", options: optsOf(l), ...lim(find(l)) }));
  const seen = new Set(out.map((x) => x.label));
  for (const x of [...R.essays, ...R.unknown]) if (!seen.has(x.label) && !String(x.label).startsWith("work history:"))
    out.push({ label: x.label, kind: R.essays.includes(x) ? "essay" : "unknown", required: x.required, options: x.options ?? [], ...lim(x) });
  // A choice question our rules answered with a value that is none of its options (e.g. "Which best describes your
  // current role?" got the job title): the model picks one of the options instead of leaving it empty.
  for (const x of R.failed ?? []) if (!seen.has(x.label) && Array.isArray(x.options) && x.options.length >= 2 && x.label !== "resume upload")
    out.push({ label: x.label, kind: "unknown", required: x.required, options: x.options, ...lim(x) });
  return out;
}

/** Attaching a file: send the file bytes to the page, create a File, attach it to the field with DataTransfer, then fire change only once.
 *  (With DOM.setFileInputFiles, the field ended up empty on sites like Recruiterflow. Same as Playwright's buffer approach.) */
export async function putFile(t: Target, el: string, file: string): Promise<boolean> {
  const b64 = readFileSync(file).toString("base64");
  const name = file.split("/").pop() ?? "resume.pdf";
  const type = /\.docx$/i.test(name) ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/pdf";
  const expression = `(() => { const e = ${el}; if (!e) return false;
    const bin = atob(${JSON.stringify(b64)}); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const dt = new DataTransfer(); dt.items.add(new File([u8], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
    e.files = dt.files; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
  const [r] = await send(t, [{ method: "Runtime.evaluate", params: { expression, returnByValue: true } }], 30_000);
  return r?.result?.value === true;
}

/** A fingerprint of all values in the form (including shadow DOM). Used to see whether autofill is in progress. */
const FORM_SNAPSHOT = `(() => (${DEEP})('input:not([type=hidden]):not([type=file]), textarea, select').map((e) => e.type === 'checkbox' || e.type === 'radio' ? (e.checked ? 1 : 0) : (e.value || '')).join('\u0001') + '#' + (${DEEP})('input, textarea, select').length)()`;

/** When a resume is uploaded, many sites (Ashby, Lever, SmartRecruiters, Recruiterflow…) read it and fill in fields.
 *  Wait until the values stay unchanged for 2 seconds (20 seconds at most). Returns the number of fields that changed. */
export async function waitForAutofill(t: Target, maxMs = 20_000, quietMs = 2_000): Promise<{ changed: boolean; ms: number }> {
  const start = Date.now();
  const first = await evaluate<string>(t, FORM_SNAPSHOT).catch(() => "");
  let last = first, lastChange = Date.now();
  await wait(800); // Time for the site to receive the upload and start reading it
  while (Date.now() - start < maxMs) {
    const now = await evaluate<string>(t, FORM_SNAPSHOT).catch(() => last);
    if (now !== last) { last = now; lastChange = Date.now(); }
    else if (Date.now() - lastChange >= quietMs && (last !== first || Date.now() - start > 6_000)) break;
    await wait(400);
  }
  return { changed: last !== first, ms: Date.now() - start };
}

/** Find the resume field and attach the file (leave it if it is already the same file). true if attached. */
export async function uploadResume(t: Target, file: string): Promise<boolean | "same" | "no input"> {
  const name = file.split("/").pop() ?? "";
  const has = await evaluate<string | null>(t, `(() => { const e = ${RESUME_INPUT}; if (!e) return null; return e.files && e.files.length ? e.files[0].name : ''; })()`).catch(() => null);
  if (has === null) return "no input";
  if (has === name) return "same";
  return putFile(t, RESUME_INPUT, file);
}

/** Answer the remaining questions with answer.py (claude -p). On failure, an empty answer. */
let lastMeta: any = null;
function llmAnswers(key: string, pending: any): Record<string, string> {
  lastMeta = null;
  const dir = join(FILL_DIR, "pending");
  mkdirSync(dir, { recursive: true });
  const src = join(dir, `${key}.json`);
  writeFileSync(src, JSON.stringify(pending, null, 1));
  const r = spawnSync("python3", [join(FILL_DIR, "answer.py"), src], { cwd: FILL_DIR, encoding: "utf8", timeout: 480_000 });
  const out = join(FILL_DIR, "answers", `${key}.json`);
  try { lastMeta = JSON.parse(readFileSync(join(FILL_DIR, "answers", `${key}.meta.json`), "utf8")); } catch {}
  if (r.status !== 0) lastMeta = { ...(lastMeta ?? {}), error: String(r.stderr || r.error || "").slice(0, 300) };
  if (r.status !== 0 || !existsSync(out)) return {};
  try { return JSON.parse(readFileSync(out, "utf8")); } catch { return {}; }
}

/** Re-read the form without filling (fill.js P.check): what is still empty after the page settled. */
export async function checkFill(t: Target): Promise<any> {
  return runFill(t, { ...profile({}), check: true });
}

/** A cover letter as a PDF: the model's text, printed by the automation Chrome itself (no extra tools). */
async function coverLetterPdf(text: string, file: string): Promise<boolean> {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const html = `<html><body style="font:11.5pt/1.5 Georgia,serif;margin:56px;white-space:pre-wrap">${esc}</body></html>`;
  const PORT = Number(process.env.VS_CDP_PORT ?? 9444);
  const tab: any = await openTabSafe("about:blank");
  try {
    const [, , pdf] = await send(tab, [
      { method: "Page.enable" },
      { method: "Runtime.evaluate", params: { expression: `document.open(); document.write(${JSON.stringify(html)}); document.close(); true` } },
      { method: "Page.printToPDF", params: { printBackground: false, paperWidth: 8.27, paperHeight: 11.69 } },
    ], 30_000);
    if (!pdf?.data) return false;
    writeFileSync(file, Buffer.from(pdf.data, "base64"));
    return true;
  } finally {
    await fetch(`http://127.0.0.1:${PORT}/json/close/${tab.id}`).catch(() => {});
  }
}

export type ApplyResult = { text: string; report: any; open: { label: string; options?: string[]; suggest?: string; ask?: string }[] };

const LOG_DIR = process.env.AIDE_LOG_DIR ?? join(mem.AIDE_HOME(), "logs");
const RUN_LOG = join(LOG_DIR, "apply-fill.jsonl");
/** One line per fill: which resume was attached, how many fields were filled by rules/LLM/previous answers, and what is left. */
function logRun(row: any) {
  try { mkdirSync(LOG_DIR, { recursive: true }); appendFileSync(RUN_LOG, JSON.stringify(row) + "\n"); } catch {}
}

export async function applyFill(t: Target, opts: { answers?: Record<string, string>; resume?: string; llm?: boolean; title?: string; via?: string; startUrl?: string; quiet?: boolean } = {}): Promise<ApplyResult> {
  const t0 = Date.now();
  const given = opts.answers ?? {};
  if (Object.keys(given).length) remember(given);
  await prof.settled(); // Fill after what was just said has gone into the profile

  // Show the current step in the Aide box (so it is not just "Thinking")
  const step = (ko: string, en: string) => emit({ type: "tool", tool: "skill", text: (process.env.VS_LOCALE ?? "ko").startsWith("en") ? en : ko } as any);
  step("지원서 여는 중", "Opening the application");
  // 1. If the form is not visible, press the Apply button to open it
  // Cookie banners can cover the Apply button: take the most private choice (decline / reject / necessary only).
  await evaluate(t, `(async () => { ${POINTER_INSTALL} const b = (${DEEP})('button, a[role=button], [role=button]').find((e) => (e.offsetWidth || e.getClientRects().length) && /^(decline all|reject all|decline|reject|refuser( tout)?|tout refuser|alle ablehnen|ablehnen|only (necessary|essential)|necessary only|nur notwendige|decline all non-necessary cookies|use necessary cookies only)$/i.test((e.innerText || '').trim()));
    if (b) { await window.__aidePoint(b); b.click(); } return !!b; })()`).catch(() => false);
  // Some sites render the form only when it scrolls into view ("Loading application form"): scroll down once.
  if (!(await evaluate<boolean>(t, HAS_FORM).catch(() => false))) {
    // Lazy parts (Teamtailor's turbo-frame, lazy iframes) load on scroll, which a background tab never reports: load them now.
    await evaluate(t, `(() => { for (const f of document.querySelectorAll('turbo-frame[loading=lazy], iframe[loading=lazy], [data-loading=lazy]')) { f.setAttribute('loading', 'eager'); if (f.reload && f.src) try { f.reload(); } catch {} } window.scrollTo(0, document.body.scrollHeight); })()`).catch(() => {});
    await waitFor(t, HAS_FORM, 4_000);
  }
  // Up to three clicks: "Apply" can lead to a choice page ("Apply Manually") before the form.
  for (let k = 0; k < 3 && !(await evaluate<boolean>(t, HAS_FORM).catch(() => false)); k++) {
    if (await evaluate<boolean>(t, CLOSED).catch(() => false)) break;
    const hit = await evaluate<string>(t, `(async () => { ${POINTER_INSTALL} return await ${OPEN_FORM_POINTED}; })()`).catch(() => "");
    if (!hit) break;
    await waitFor(t, HAS_FORM, 8_000);
  }
  // A login / sign-up screen instead of the form (a visible password box). Workday-style sites (one account per
  // employer): sign in with the application account, or create it. Everywhere else the user logs in themself.
  let accountNote = "";
  const auth = await evaluate<AuthState>(t, AUTH_STATE).catch(() => "none" as AuthState);
  if (auth !== "none") {
    const at = await evaluate<string>(t, "location.href").catch(() => t.url);
    if (!opts.quiet) await activate(t).catch(() => {}); // quiet: a prefill out of the user's way (prefill.ts)
    if (!perCompany(at)) {
      logRun({ at: new Date().toISOString(), via: opts.via ?? "voice", url: at, login: "ask-user" });
      return { text: askLogin(at), report: { login: true, filled: [], failed: [], emptyRequired: [] }, open: [] };
    }
    const email = String(profile({}).email ?? "");
    const acc = await signInOrCreate({ ...t, url: at }, email, step, !!opts.quiet).catch((e: any) => ({ ok: false, text: `${L("로그인 중 오류", "Error while signing in")}: ${String(e?.message ?? e).slice(0, 120)}`, created: false }));
    logRun({ at: new Date().toISOString(), via: opts.via ?? "voice", url: at, login: acc.ok ? (acc.created ? "created" : "signed-in") : "failed" });
    if (!acc.ok) return { text: acc.text, report: { login: true, filled: [], failed: [], emptyRequired: [] }, open: [] };
    accountNote = acc.text;
    await wait(2500);   // the application's first step loads after sign-in
  }
  // Redirected up to the board's index (e.g. /careers/957 -> /careers) with no form: the posting is gone.
  const nowUrl = await evaluate<string>(t, "location.href").catch(() => "");
  const wentUp = (() => { try { const a = new URL(opts.startUrl ?? t.url), b = new URL(nowUrl); return a.host === b.host && b.pathname.replace(/\/$/, "").length < a.pathname.replace(/\/$/, "").length && a.pathname.startsWith(b.pathname.replace(/\/$/, "")); } catch { return false; } })();
  if (!(await evaluate<boolean>(t, HAS_FORM).catch(() => false)) && (wentUp || (await evaluate<boolean>(t, CLOSED).catch(() => false)))) {
    logRun({ at: new Date().toISOString(), via: opts.via ?? "voice", url: await evaluate<string>(t, "location.href").catch(() => ""), closed: true });
    return { text: L("이 공고는 닫혔어요 (지원 받지 않음).", "This posting is closed (no applications)."), report: { closed: true, filled: [], failed: [], emptyRequired: [] }, open: [] };
  }
  // The form may still be rendering (a modal, a lazy step): wait until the number of visible fields stops changing.
  {
    const COUNT = `(${DEEP})('input:not([type=hidden]), textarea, select').filter((e) => e.offsetWidth || e.getClientRects().length).length`;
    let last = -1, same = 0;
    for (let k = 0; k < 20 && same < 3; k++) { const n = await evaluate<number>(t, COUNT).catch(() => 0); same = n === last && n > 0 ? same + 1 : 0; last = n; await wait(500); }
  }
  const url = await evaluate<string>(t, "location.href").catch(() => "");
  const jd = await evaluate<string>(t, "document.body.innerText.slice(0, 8000)").catch(() => "");

  step(L("이력서 올리는 중", "Uploading your resume"), "Uploading the resume");
  // 2. Resume: the file matching the posting's language (French posting -> French CV). Attach it if the field is empty or holds a different file.
  //    After attaching, wait for the site to read the resume (autofill).
  const resume = chooseResume(jd, opts.resume);
  let autofill: { changed: boolean; ms: number } | null = null;
  if (resume) {
    const name = resume.split("/").pop() ?? "";
    // Parse-my-resume boxes first (the site fills fields from it), then every resume field that does not hold it yet.
    // If no input says what it is for, fall back to the first plausible file input.
    const slots = await evaluate<{ i: number; kind: string; has: string }[]>(t, FILE_SLOTS).catch(() => []);
    const order = [...slots.filter((x) => x.kind === "autofill"), ...slots.filter((x) => x.kind === "resume")];
    if (!order.length) {
      const has = await evaluate<string | null>(t, `(() => { const e = ${RESUME_INPUT}; if (!e) return null; return e.files && e.files.length ? e.files[0].name : ''; })()`).catch(() => null);
      if (has !== null && has !== name && (await putFile(t, RESUME_INPUT, resume))) autofill = await waitForAutofill(t);
    }
    for (const x of order) {
      const now = await evaluate<{ has: string }[]>(t, FILE_SLOTS).then((a) => a[x.i]).catch(() => null);
      if (!now || now.has === name) continue;
      if (await putFile(t, FILE_AT(x.i), resume)) {
        const w = await waitForAutofill(t, x.kind === "autofill" ? 20_000 : 6_000);
        if (!autofill || w.changed) autofill = w;
      }
    }
  }

  // 3. Fill by rules
  step(L("프로필로 칸 채우는 중", "Filling fields from your profile"), "Filling fields from your profile");
  const P = profile(given);
  let R = await runFill(t, P);
  // "Only US/Canada" seen on any pass sticks: a later pass with a model answer must not hide it.
  const usOnlySeen = new Set<string>();
  const noteUs = () => { for (const l of R?.usOnly ?? []) usOnlySeen.add(l); };
  noteUs();
  // Some upload boxes stay disabled until other fields (or a consent box) are filled: try the resume again.
  if (resume) {
    const name = resume.split("/").pop() ?? "";
    const left = (await evaluate<{ i: number; kind: string; has: string }[]>(t, FILE_SLOTS).catch(() => [])).filter((x) => x.kind === "resume" && x.has !== name);
    const stillEmpty = R.emptyRequired.some((l: string) => /resume|\bcv\b|curriculum|lebenslauf/i.test(l));
    for (const x of stillEmpty ? left : []) {
      if ((await putFile(t, FILE_AT(x.i), resume)) || (await setFiles(t, FILE_AT(x.i), [resume]).catch(() => false))) await waitForAutofill(t, 8_000);
    }
    if (stillEmpty && left.length) R = await runFill(t, P);
  }
  const ruleFilled = R.filled.length;

  // 4. For the remaining questions, the LLM writes answers as soon as it sees the posting, and fill again
  const key = url.replace(/^https?:\/\//, "").replace(/\W+/g, "-").slice(0, 80);
  let pend = pendingOf(R);
  let llm = 0;
  let llmGot: Record<string, string> = {};
  if (pend.length && opts.llm !== false) {
    step(L(`남은 질문 ${pend.length}개 답 쓰는 중`, `Writing answers for ${pend.length} more questions`), `Writing answers for ${pend.length} questions`);
    const got = llmAnswers(key, { title: opts.title ?? "", company: new URL(url || "http://x").host, url, jd, pending: pend });
    llm = Object.keys(got).length;
    llmGot = got;
    if (llm) {
      const firstFixes = R.filled.filter((f: any) => f.corrected);
      R = await runFill(t, { ...P, answers: { ...P.answers, ...got } });
      R.filled = [...firstFixes, ...R.filled.filter((f: any) => !firstFixes.some((x: any) => x.label === f.label))];
    }
    pend = pendingOf(R);
  }

  // 3b. A site that imports the resume (Workable, Ashby, SmartRecruiters…) can finish after our pass and overwrite fields
  //     with its own guesses (a 343-character headline, a wrong city). Wait for it to settle and correct once more.
  if (autofill) {
    await waitForAutofill(t, 12_000, 2_500);
    R = await runFill(t, { ...P, answers: { ...P.answers, ...llmGot } });
  }

  // 4a. Masked date fields ("JJ/MM/AAAA") ignore values set from script: type them with real keystrokes.
  {
    const masked = await evaluate<{ i: number; ph: string; near: string }[]>(t, `(${DEEP})('input[type=text], input:not([type])').map((e, i) => ({ i, e })).filter(({ e }) => (e.offsetWidth || e.getClientRects().length) && !e.value && /^\\s*(dd|jj|tt|mm|yyyy|aaaa|jjjj)[\\/.-](dd|jj|tt|mm)[\\/.-](dd|jj|tt|mm|yyyy|aaaa|jjjj)\\s*$/i.test(e.placeholder || '')).map(({ i, e }) => { let n = e, near = ((e.labels && e.labels[0]) ? e.labels[0].innerText : '') + ' ' + (e.getAttribute('aria-label') || ''); for (let k = 0; k < 8 && n && near.trim().length < 10; k++) { n = n.parentElement; near = (n?.innerText || '').trim(); } return { i, ph: e.placeholder, near: near.slice(0, 200) }; })`).catch(() => []);
    for (const m of masked) {
      const ph = m.ph.trim().toUpperCase().replace(/JJJJ|AAAA/, "YYYY").replace(/TT|JJ/, "DD");
      // Birth date from the profile; any other masked date (start / availability) is today. Unknown purpose: leave it.
      const iso = /birth|naissance|geburt|nacimiento/i.test(m.near) ? P.birth_date : /start|begin|commenc|début|disponib|availab|verfügbar|eintritt|earliest|au plus tôt/i.test(m.near) ? new Date().toISOString().slice(0, 10) : "";
      if (!iso) continue;
      const [y, mo, d] = iso.split("-");
      const text = ph.replace("YYYY", y).replace("MM", mo).replace("DD", d);
      const el = `(${DEEP})('input[type=text], input:not([type])')[${m.i}]`;
      await evaluate(t, `(() => { const e = ${el}; e.scrollIntoView({ block: 'center' }); e.focus(); })()`).catch(() => {});
      await trustedType(t, text, { clear: true }).catch(() => {});
      await evaluate(t, `(${el}).blur()`).catch(() => {});
    }
    if (masked.length) R = await runFill(t, { ...P, answers: { ...P.answers, ...llmGot } });
  }

  // 4b. A required cover-letter FILE that is still empty: the model writes the letter, Chrome prints it to PDF, upload it.
  {
    const slot = (await evaluate<{ i: number; kind: string; has: string; req: boolean }[]>(t, FILE_SLOTS).catch(() => []))
      .find((x) => x.kind === "cover" && !x.has && (x.req || R.emptyRequired.some((l: string) => /cover|motivation|anschreiben|lettre/i.test(l))));
    if (slot) {
      step(L("커버레터 쓰는 중", "Writing the cover letter"), "Writing the cover letter");
      const got = llmAnswers(key + "-cover", { title: opts.title ?? "", company: new URL(url || "http://x").host, url, jd,
        pending: [{ label: "Cover letter (a full letter, 200-300 words, addressed to this company's hiring team)", kind: "essay" }] });
      const text = Object.values(got)[0];
      const dir = AP.filesDir();
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `Cover_Letter_${(P.first_name || "")}_${(P.last_name || "")}.pdf`.replace(/\s+/g, "_"));
      if (typeof text === "string" && text.length > 100 && (await coverLetterPdf(text, file)) && (await putFile(t, FILE_AT(slot.i), file))) {
        await waitForAutofill(t, 5_000);
        R = await runFill(t, { ...P, answers: { ...P.answers, ...llmGot } });
        llm += 1;
      }
    }
  }

  // 5. Multi-step forms: while this step has nothing required left, press Next and fill the next step.
  //    Stops at the review step or when no Next button is left. Never sends.
  let steps = 1;
  const earlier: any[] = [];
  for (; steps < 10 && !R.emptyRequired.length && !(R.failed ?? []).length; steps++) {
    const before = await evaluate<string>(t, "location.href + '#' + (document.body ? document.body.innerText.length : 0)").catch(() => "");
    const clicked = await evaluate<string>(t, `(async () => { ${POINTER_INSTALL} return await ${NEXT_STEP}; })()`).catch(() => "");
    if (!clicked) break;
    await waitFor(t, `(location.href + '#' + (document.body ? document.body.innerText.length : 0)) !== ${JSON.stringify(before)}`, 10_000);
    await wait(2500);
    earlier.push(...R.filled);
    R = await runFill(t, P);
    let pend2 = pendingOf(R);
    if (pend2.length && opts.llm !== false) {
      const got = llmAnswers(key + "-s" + steps, { title: opts.title ?? "", company: new URL(url || "http://x").host, url, jd, pending: pend2 });
      llm += Object.keys(got).length;
      if (Object.keys(got).length) R = await runFill(t, { ...P, answers: { ...P.answers, ...got } });
    }
  }
  R.filled = [...earlier, ...R.filled];
  R.steps = steps;
  const fixed = R.filled.filter((f: any) => f.corrected);
  const written = R.filled.filter((f: any) => !String(f.value).startsWith("(kept"));
  // Attach the options and a suggestion (the answer the model wrote) to each empty required field. Field names may differ by being cut off or having a *, so match on the leading part.
  const labelKey = (x: string) => String(x ?? "").replace(/[*✱]/g, "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 60);
  const open = R.emptyRequired.map((l: string) => {
    const u: any = [...R.unknown, ...R.failed].find((x: any) => labelKey(x.label) === labelKey(l) || labelKey(x.label).startsWith(labelKey(l).slice(0, 40)) || labelKey(l).startsWith(labelKey(x.label).slice(0, 40)));
    const want = u?.want != null ? [].concat(u.want)[0] : undefined;
    // Questions the profile could not answer and the model returned as "need to ask": pass along what to ask too
    const ask = (lastMeta?.model?.ask ?? []).find((x: any) => labelKey(x.question) === labelKey(l) || labelKey(x.question).startsWith(labelKey(l).slice(0, 40)) || labelKey(l).startsWith(labelKey(x.question).slice(0, 40)))?.ask;
    return { label: l, options: u?.options, suggest: typeof want === "string" ? want : undefined, ask: typeof ask === "string" ? ask : undefined };
  });
  const reused = lastMeta?.reused?.length ?? 0;
  logRun({
    at: new Date().toISOString(), via: opts.via ?? "voice", url, seconds: Math.round((Date.now() - t0) / 1000),
    resume: resume ?? null, site_autofill: autofill, user_answers: Object.keys(given).length,
    rule_filled: ruleFilled, filled: written.length, kept: R.filled.length - written.length, corrected: fixed.length,
    sent_to_answerer: lastMeta?.questions ?? 0, answered: llm, reused_past: reused,
    answerer: lastMeta, review: R.review?.length ?? 0, failed: R.failed?.length ?? 0, failed_labels: (R.failed ?? []).map((f: any) => f.label), empty_required: open.map((o: any) => o.label),
  });
  // Knockout questions: a truthful answer (e.g. "No" to "eligible to work in Canada?") closes the form.
  const knockout = await evaluate<string>(t, `(() => { const m = (document.body ? document.body.innerText : '').match(/(you (have|need) to meet these requirements[^.\\n]*|unfortunately,? (you|we) (are|do) not (eligible|meet)[^.\\n]*|you are not eligible[^.\\n]*|cannot proceed with (your|this) application[^.\\n]*)/i); return m ? m[0].slice(0, 120) : ''; })()`).catch(() => "");
  if (knockout) {
    return { text: L(`이 공고는 자격 조건에서 막혀요: "${knockout}". 지원 대상이 아니에요.`, `This posting stops at a requirement: "${knockout}". You are not eligible.`), report: { ...R, notEligible: "knockout" }, open: [] };
  }
  noteUs();
  if (usOnlySeen.size) R.usOnly = [...usOnlySeen];
  if (R.usOnly?.length) {
    return { text: L(`북미(미국·캐나다) 거주자만 받는 공고예요 (선택지가 북미뿐이에요: ${R.usOnly[0].slice(0, 60)}). 지원 대상이 아니에요.`, `This posting takes only people in North America (the only choices are: ${R.usOnly[0].slice(0, 60)}). You are not eligible.`), report: { ...R, notEligible: "us-only" }, open: [] };
  }
  const lines = [
    autofill?.changed ? L(`사이트가 이력서를 읽어 채운 칸을 검토했어요 (${Math.round(autofill.ms / 1000)}초 기다림).`, `I checked the fields the site filled from your resume (waited ${Math.round(autofill.ms / 1000)}s).`) : "",
    L(`지원서 채움: ${written.length}칸 (그대로 둔 칸 ${R.filled.length - written.length})`, `Application filled: ${written.length} fields (${R.filled.length - written.length} left as they were)`) + (llm ? L(`, 답을 쓴 질문 ${llm}개`, `, ${llm} questions answered`) + (reused ? L(` (이전 답 그대로 ${reused}개, 마음에 안 들면 고쳐 쓰기)`, ` (${reused} reused from before; rewrite any you don't like)`) : "") : ""),
    fixed.length ? `${L("고친 칸", "Corrected")}: ${fixed.map((f: any) => `${f.label} ${f.corrected}→${f.value}`).join("; ")}` : "",
    R.review?.length ? `${L("확인할 값", "Please check")}: ${R.review.map((x: any) => `${x.label.slice(0, 40)} = ${x.value}`).join("; ")}` : "",
    open.length ? `${L(`아직 빈 필수 칸 ${open.length}개 (사용자에게 하나씩 물어 answers로 다시 부를 것)`, `Required fields still empty: ${open.length} (ask the user one at a time, then call again with answers)`)}: ${open.map((o: any) => o.label.slice(0, 80) + (o.options?.length ? ` [${o.options.slice(0, 8).join(" / ")}]` : "") + (o.ask ? ` (${L("물어볼 것", "to ask")}: ${String(o.ask).slice(0, 120)})` : "")).join(" | ")}`
      : L("빈 필수 칸 없음. 제출은 사용자가 직접.", "No required field is empty. You submit it yourself."),
  ].filter(Boolean);
  if (accountNote) lines.unshift(accountNote);
  return { text: lines.join("\n"), report: R, open };
}

/** Run answer.py without waiting for it: meanwhile, fill the fields on the page by rules. */
function llmAnswersAsync(key: string, pending: any): Promise<{ got: Record<string, string>; meta: any }> {
  const dir = join(FILL_DIR, "pending");
  mkdirSync(dir, { recursive: true });
  const src = join(dir, `${key}.json`);
  writeFileSync(src, JSON.stringify(pending, null, 1));
  return new Promise((resolve) => {
    const p = spawn("python3", [join(FILL_DIR, "answer.py"), src], { cwd: FILL_DIR, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr!.on("data", (d) => (err += d));
    const timer = setTimeout(() => p.kill(), 480_000); // Writing answers + looking things up on the internet
    const done = (code: number | null) => {
      clearTimeout(timer);
      let meta: any = null, got: Record<string, string> = {};
      try { meta = JSON.parse(readFileSync(join(FILL_DIR, "answers", `${key}.meta.json`), "utf8")); } catch {}
      if (code !== 0) meta = { ...(meta ?? {}), error: err.slice(0, 300) };
      else try { got = JSON.parse(readFileSync(join(FILL_DIR, "answers", `${key}.json`), "utf8")); } catch {}
      resolve({ got, meta });
    };
    p.on("error", () => done(1));
    p.on("close", done);
  });
}

const SALARY_Q = /salary|compensation|pay expectation|expected (pay|ctc)|desired pay|financial expectation|rémunération|prétentions|gehalt|연봉|급여/i;
const stepNote = (ko: string, en: string) => emit({ type: "tool", tool: "skill", text: (process.env.VS_LOCALE ?? "ko").startsWith("en") ? en : ko } as any);

/** Read the company, role, location and clues for identifying the company (site address, logo) from the job posting screen. */
const POSTING_FACTS = `JSON.stringify((() => {
  const meta = (n) => (document.querySelector('meta[property="' + n + '"], meta[name="' + n + '"]') || {}).content || '';
  const logo = [...document.querySelectorAll('header img, nav img, img[alt*=logo i], img[class*=logo i]')].map((i) => (i.alt ? i.alt + ' ' : '') + i.src).slice(0, 2);
  const out = [...new Set([...document.querySelectorAll('a[href^=http]')].map((a) => { try { return new URL(a.href).host; } catch { return ''; } }).filter((h) => h && h !== location.host && !/linkedin|twitter|x\\.com|facebook|instagram|youtube|google|glassdoor|ashbyhq|greenhouse|lever\\.co|workable/i.test(h)))].slice(0, 6);
  let ld = {}; for (const s of document.querySelectorAll('script[type="application/ld+json"]')) { try { const j = JSON.parse(s.textContent); if (j['@type'] === 'JobPosting') ld = j; } catch {} }
  const org = ld.hiringOrganization || {};
  const loc = [].concat(ld.jobLocation || [])[0] || {};
  return { title: ld.title || (document.querySelector('h1') || {}).innerText || document.title, company: org.name || meta('og:site_name') || document.title.split(/[@|\\-–]/).pop().trim(),
    location: [((loc.address || {}).addressLocality), ((loc.address || {}).addressCountry && ((loc.address || {}).addressCountry.name || (loc.address || {}).addressCountry))].filter(Boolean).join(', '),
    hints: [org.sameAs || org.url || '', 'page ' + location.host + location.pathname.split('/').slice(0, 2).join('/'), 'logo ' + (org.logo || logo.join(' ; ')), 'links ' + out.join(' ')].filter(Boolean).join(' | ') };
})())`;

/** Find the salary and show the sources on screen (activity list): they can be clicked and viewed. */
export async function findSalary(url: string, question?: { label: string; options?: string[] }): Promise<{ s: Salary | null; text: string }> {
  let facts: any = {};
  try { facts = JSON.parse(await ae.evalIn(url, POSTING_FACTS)); } catch {}
  const jd = await ae.evalIn(url, "document.body.innerText.slice(0, 8000)");
  const s = await salaryLookup({ company: String(facts.company ?? ""), title: String(facts.title ?? ""), location: String(facts.location ?? ""), url, jd, hints: String(facts.hints ?? ""),
    question: question?.label, options: question?.options, compensation: (() => { try { return JSON.parse(readFileSync(AP.profile(), "utf8")).compensation; } catch { return applicant().salary_policy; } })() });
  for (const x of s?.sources ?? []) emit({ type: "tool", tool: "source", args: { url: x.url, title: x.title }, text: `${L("출처", "Source")}: ${x.title}` } as any);
  return { s, text: salaryText(s) };
}

/** Fill in the tab of the Chrome the user normally uses (Apple Events, chrome-ae.ts). Does not touch the mouse or keyboard.
 *  Order: first read only the questions → start writing free-text answers (answer.py) and finding the salary outside the page → meanwhile, fill from the top with the resume and rules
 *        → insert the answers when they arrive → repeat if there is a next step. Submit is not pressed. */
/** For screens that ignore imitation clicks (el.click() from an in-page script): attach to the user's Chrome over CDP and press the
 *  marked (data-aide-hit) button with a real click. The mouse does not move. On the first attach, Chrome asks to "Allow": once allowed,
 *  that connection keeps being used while Aide is running (architecture: hybrid, normally Apple Events, CDP when blocked). */
let cdpRefusedAt = 0; // When permission was not given: do not ask again for 5 minutes (it has happened that it asked several times during one fill)
async function cdpClickMarked(url: string): Promise<boolean> {
  if (process.env.AIDE_CHROME_PIN || !userChromeAllowed()) return false; // no connection to the user's Chrome unless chosen; night runs: no debugging connection (it would show Chrome's Allow prompt)
  // Only when there is a marked button and nothing else is covering it (if covered, the click lands outside the covering window and closes it)
  const free = await ae.evalIn(url, `(() => { const e = document.querySelector('[data-aide-hit]'); if (!e) return 'none';
    const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, top = document.elementFromPoint(x, y);
    return top && (e.contains(top) || top.contains(e)) ? 'free' : 'covered'; })()`);
  if (free !== "free") return false;
  if (!userChromeConnected()) {
    if (Date.now() - cdpRefusedAt < 5 * 60_000) return false;
    act(tr("Chrome에서 '허용'을 눌러 주세요 (진짜 클릭용, Aide가 켜져 있는 동안 한 번)", "Press Allow in Chrome (for real clicks, once while Aide runs)"), { icon: "sf:hand.raised", state: "done" });
  }
  if (!(await userChromeReady())) { cdpRefusedAt = Date.now(); return false; }
  const base = (u: string) => u.split(/[?#]/)[0];
  const t = (await findUserTarget((u) => u === url)) ?? (await findUserTarget((u) => base(u) === base(url)));
  if (!t) return false;
  await ae.runAsync(url, `${POINTER_INSTALL}\nawait window.__aidePoint(document.querySelector('[data-aide-hit]')); return true;`, undefined, "point", 5_000); // The black cursor goes first
  const ok = await trustedClick(t, "document.querySelector('[data-aide-hit]')").catch(() => false);
  await ae.evalIn(url, "document.querySelectorAll('[data-aide-hit]').forEach((x) => x.removeAttribute('data-aide-hit')); 1");
  return ok;
}

/** The time the resume was uploaded to this application tab (address with /application and the query removed). When called again with answers, the resume is not handed over again
 *  (if the site cleared the file field, it looked like an "empty field" and got uploaded again, and the autofill box could reread it and overwrite answers). */
const uploadedIn = new Map<string, { at: number; file: string; field: string; kind?: string }>();
const appKey = (u: string) => String(u ?? "").split(/[?#]/)[0].replace(/\/(apply|application)\/?$/, "").replace(/\/$/, "");

export async function applyFillChrome(urls: string[], opts: { answers?: Record<string, string>; resume?: string; llm?: boolean; say?: (t: string) => void; shot?: () => Promise<void>; signal?: AbortSignal } = {}): Promise<ApplyResult & { tab?: string }> {
  const t0 = Date.now();
  const none = (text: string) => ({ text, report: { filled: [], failed: [], emptyRequired: [] }, open: [] });
  const given = opts.answers ?? {};
  if (Object.keys(given).length) remember(given);
  await prof.settled();
  const tabChip = act(tr("Chrome 탭 잡기", "Pick the Chrome tab"), { icon: "sf:safari" });
  const tab = await ae.pickTab(urls);
  if (!tab.ok) { tabChip.fail(tr("Chrome 탭을 못 잡음", "Could not pick a Chrome tab"), [tab.why]); return none(`Error: ${tab.why}`); }
  let url = tab.url; // If the apply button sends you to another site, switch to that tab
  const startUrl = url;
  tabChip.done(`${tr("탭", "Tab")}: ${hostOf(url)}`, [url]);
  const off = await ae.ready(url);
  if (off) return none(`${L("오류", "Error")}: ${off}`);
  await wait(600); // Pages that draw the form later

  const P = profile(given);
  // Memory actually read: the applicant profile (how many items were read, and from where)
  readMemory(tr(`지원자 프로필 · ${profileLines()}줄`, `Applicant profile · ${profileLines()} lines`), [AP.profile()], AP.profile());
  // Fills several times: later passes see fields filled earlier as "left as is". The fields actually written are collected here.
  const wrote = new Map<string, any>();
  const fill = async (p: any, resume?: string, key = "fill") => {
    const r = await ae.runAsync(url, `${ae.SEND_GUARD}\n${POINTER_INSTALL}\n${engine()}\nconst __P = ${JSON.stringify(p)};\nif (typeof __resume !== 'undefined' && __resume) __P.resume_file = __resume;\nreturn await run(__P);`, resume, key);
    if (!r.ok) throw new Error(r.why);
    for (const f of r.result?.filled ?? []) if (!String(f.value).startsWith("(kept")) wrote.set(f.label, f);
    return r.result;
  };
  try {
    // 1. Is there an application on this page: a person has to scroll to see it, but Aide reads the whole loaded page (including the iframe list) at once.
    const readChip = act(tr("페이지 읽기: 칸·iframe·버튼", "Read the page: fields, iframes, buttons"), { icon: "sf:doc.text.magnifyingglass" });
    let scan = await fill({ ...P, scan: true }, undefined, "scan");
    const isSalary = (l: string) => SALARY_Q.test(l) && !/current|actuel|aktuell/i.test(l);
    // A salary given by the user ("50000 USD") is also entered as just the number if the field has no options (otherwise Invalid input)
    for (const [k, v] of Object.entries(P.answers ?? {})) {
      if (!isSalary(k)) continue;
      const f: any = [...(scan?.unknown ?? []), ...(scan?.essays ?? [])].find((x: any) => isSalary(x.label));
      const d = String(v).match(/\d[\d,.\s]*/)?.[0].replace(/[^\d]/g, "") ?? "";
      if (f && !f.options?.length && d.length >= 3) P.answers[k] = d;
    }
    let opened = "";
    // Is it an application: a form with an email field (HAS_FORM), or a visible text box, file field or required mark. A search field on a posting or search screen is not an application
    // (it once said it had "filled" the search field on a posting screen).
    // Sites sometimes hide file fields on purpose (behind a styled button): even so, the form containing that field must be rendered on screen.
    // A file field in a display:none form (a form that opens only when a button is pressed) does not mean there "is" an application (it once put a resume into a hidden form).
    const FORMISH = `(() => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }; const shown = (e) => { const box = e.form || e.closest('form') || e.parentElement; return !!box && box.getClientRects().length > 0; }; return [...document.querySelectorAll('textarea, input[type=file], [class*=asterisk], input[required], [aria-required=true]')].some((e) => e.type === 'file' ? shown(e) : vis(e)); })()`;
    const isForm = async () => (await ae.evalIn(url, HAS_FORM)) === "true" || (await ae.evalIn(url, FORMISH)) === "true";
    const frames = async (): Promise<{ src: string; host: string; w: number; h: number }[]> => {
      try { return JSON.parse((await ae.evalIn(url, FRAMES)) || "[]"); } catch { return []; }
    };
    const tried: string[] = [];
    // An application inside a cross-domain iframe cannot be filled by page scripts: open that iframe's address in a new tab and fill it there (leave the posting tab as is)
    const openFrame = async (f: { src: string; host: string }, why: string) => {
      const c = act(`${tr("iframe 안 지원서", "Form inside an iframe")}: ${f.host} → ${tr("그 주소를 새 탭으로", "open it in a new tab")}`, { icon: "sf:rectangle.on.rectangle", details: [why, f.src] });
      if (!(await ae.openTab(f.src))) { c.fail(); return false; }
      url = f.src;
      await ae.ready(url);
      for (let k = 0; k < 16 && !(await isForm()); k++) await wait(500);
      const ok = await isForm();
      ok ? c.done() : c.fail(`${tr("iframe 주소에도 폼이 없음", "No form at the iframe address")}: ${f.host}`);
      await opts.shot?.(); // The screen changed: capture it again
      tried.push(`iframe ${f.host}: ${ok ? "form" : "no form"}`);
      return ok;
    };
    const formFirst = await isForm();
    let fr = await frames();
    // An application iframe attaches a little late (the Greenhouse embed is attached to grnhse_app by a script): if there is neither a form nor an iframe, wait briefly and check
    for (let k = 0; k < 6 && !formFirst && !fr.some(isAppFrame); k++) { await wait(500); fr = await frames(); }
    const appFrames = fr.filter(isAppFrame);
    readChip.done(
      formFirst ? tr(`이 페이지에 지원서 있음 · 칸 ${scan.fields ?? 0}개`, `Form on this page · ${scan.fields ?? 0} fields`)
        : appFrames.length ? tr(`지원서 iframe ${appFrames.length}개 · 이 페이지엔 폼 없음`, `${appFrames.length} application iframe(s) · no form on this page`)
        : tr(`이 페이지엔 폼 없음 · iframe ${fr.length}개`, `No form on this page · ${fr.length} iframe(s)`),
      [...fr.map((f) => `iframe ${f.host} ${f.w}×${f.h}${isAppFrame(f) ? " ✓" : ""}`)],
    );

    // 2. If there is a method learned on this site, use it first (the method Opus worked out last time)
    const way = wayFor(startUrl);
    let usedWay = false;
    if (!formFirst && way) {
      readMemory(`${tr("사이트 기억", "Site memory")} · ${hostOf(startUrl)}: ${way.kind}`, [way.how, `${tr("배운 모델", "Learned by")}: ${way.by} · ${way.at.slice(0, 10)}`, sitesFile()], sitesFile());
      usedWay = true;
      if (way.kind === "iframe") {
        const f = fr.find((x) => x.host === way.value || x.host.endsWith(way.value));
        if (f) await openFrame(f, way.how);
      } else if (way.kind === "url") {
        if (await ae.openTab(way.value)) { url = way.value; await ae.ready(url); for (let k = 0; k < 16 && !(await isForm()); k++) await wait(500); }
      }
    }
    // 3. If it is not on this page and an application iframe is visible, go to that iframe
    if (!(await isForm()) && appFrames.length && !(usedWay && way?.kind === "iframe")) await openFrame(appFrames.sort((x, y) => y.w * y.h - x.w * x.h)[0], tr("지원서를 받는 사이트의 iframe", "an iframe from an application site"));

    // 4. If no form is visible, find the apply button and click it (pick by score, and if there is no clear button, don't click).
    //    If the button is a link to another site, open that address in a new tab and continue there. Job posting site → careers site → form, at most three times.
    //    Even if the form is already on this page, if it is off screen, click Apply to take the user to the form (so they see the application open).
    let reread = url !== startUrl;
    const prefer = usedWay && way?.kind === "click" ? way.value : "";
    for (let hop = 0; hop < 3; hop++) {
      const formNow = await isForm();
      const btn = formNow ? null : act(tr("지원 버튼 찾기", "Find the apply button"), { icon: "sf:hand.tap" });
      // If the form is already there, don't search for a button at all: only scroll (on some sites, an Apply outside the form means submit right away)
      if (formNow) { await ae.openForm(url, prefer); break; }
      const hit = await ae.openForm(url, prefer);
      if (!hit.text) {
        btn?.fail(hit.covered ? tr("버튼이 다른 창에 덮여 있어 안 누름", "Button covered by another window: not pressed") : tr("확실한 지원 버튼 없음: 안 누름", "No confident apply button: not pressed"),
          [`${tr("후보", "Candidates")}: ${(hit.considered ?? []).join(" · ") || tr("없음", "none")}`]);
        if (!formNow) tried.push(`apply button: none (${(hit.considered ?? []).join(", ") || "no candidates"})`);
        break;
      }
      const whyTxt = hit.why === "learned" ? tr("사이트에서 배운 버튼", "learned for this site") : hit.why === "text" ? tr("글자가 지원 낱말", "text says apply") : tr("버튼 속성이 지원", "attributes say apply");
      btn?.done(`${tr("누름", "Pressed")}: "${hit.text}" (${whyTxt})`, [`${tr("후보", "Candidates")}: ${(hit.considered ?? []).join(" · ")}`, hit.href ?? ""]);
      opened = opened ? `${opened} → ${hit.text}` : hit.text;
      tried.push(`pressed "${hit.text}" (${hit.why})`);
      if (hit.shown || formNow) break;
      reread = true;
      if (hit.href) {
        const go = act(`${tr("지원 페이지 열기", "Open the application page")}: ${hostOf(hit.href)}`, { icon: "sf:arrow.up.forward.square" });
        if (!(await ae.openTab(hit.href))) { go.fail(); break; }
        url = hit.href;
        go.done();
        await wait(1500);
        await opts.shot?.();
      }
      await ae.ready(url);
      for (let k = 0; k < 6 && !(await isForm()); k++) await wait(500);
      // Screens that ignore simulated clicks (e.g. the new Easy Apply): really click the same button through CDP
      if (!hit.href && !(await isForm())) {
        const real = act(tr("진짜 클릭으로 다시 누르기 (CDP)", "Press again with a real click (CDP)"), { icon: "sf:cursorarrow.click" });
        (await cdpClickMarked(url)) ? real.done() : real.fail();
      }
      for (let k = 0; k < 16 && !(await isForm()); k++) await wait(500); // Sites where the form appears late or that move to a new screen
      await wait(600);
      if (!hit.href) await opts.shot?.(); // Clicking the button changed the screen
      if (await isForm()) { await ae.openForm(url); break; } // On the new page too, show the form if it is off screen
      // If the application on the new page is in an iframe, go there
      const nf = (await frames()).filter(isAppFrame);
      if (nf.length && (await openFrame(nf[0], tr("눌러서 간 페이지의 지원서 iframe", "application iframe on the page the button opened")))) break;
    }

    // 5. If code couldn't find it, climb the ladder: Opus + computer use. Write how it was solved into the site memory.
    if (!(await isForm()) && process.env.AIDE_CHROME_PIN) return none(tr("이 탭에 지원서 폼이 없어요 (밤샘 시험: 화면 조작 단계는 건너뜀).", "No application form in this tab (night run: the screen-control step is skipped)."));
    if (!(await isForm())) {
      if (usedWay) usedSite(startUrl, false);
      // Say the thinking out loud: what the problem is and how to solve it (chips only show actions)
      opts.say?.(tr("지원서 양식이 안 보여요. Opus로 컴퓨터 유즈를 써서 찾아볼게요.", "I can't see the application form. I'll use computer use with Opus to find it."));
      const r = await findFormWithOpus(url, tried, opts.signal);
      if (r.found) opts.say?.(r.how ? tr(`찾았어요. ${r.how} 다음엔 바로 이렇게 할게요.`, `Found it. ${r.how} I'll do it this way next time.`) : tr("찾았어요. 다음엔 바로 이렇게 할게요.", "Found it. Next time I'll go straight there."));
      if (r.found && r.form_url) {
        // If the found form is an already open tab, use that tab; otherwise (iframe address or a different address) open it in a new tab. pickTab returns the job posting tab if it finds nothing.
        // If the form was opened on the same page, stay on this tab (don't move to another tab with the same address)
        const base = (u: string) => u.split(/[?#]/)[0];
        if (base(r.form_url) !== base(url)) {
          const tab2 = await ae.pickTab([r.form_url]);
          if (tab2.ok && base(tab2.url) === base(r.form_url)) url = tab2.url;
          else if (await ae.openTab(r.form_url)) url = r.form_url;
        }
        await ae.ready(url);
        for (let k = 0; k < 16 && !(await isForm()); k++) await wait(500);
        await opts.shot?.();
      }
      // Come back down the ladder: code fills the fields again (so the badge doesn't stay on Opus)
      ladder({ model: process.env.VS_FRONT_MODEL ?? "haiku", computerUse: false, why: tr("다시 코드로: 칸 채우기", "Back to code: filling the fields") });
      if (await isForm()) {
        reread = true;
        if (r.kind && r.value) {
          learnSite(startUrl, { kind: r.kind, value: r.value, how: r.how ?? "", by: RESCUE_MODEL, from: r.kind === "url" ? startUrl : undefined });
          readMemory(`${tr("사이트 기억에 적음", "Saved to site memory")} · ${hostOf(startUrl)}: ${r.kind}`, [r.how ?? "", sitesFile()], sitesFile());
        }
      } else {
        const here = (await ae.evalIn(url, "location.href")) || url;
        return { ...none(L(`이 화면에서 지원서를 찾지 못했어요. 코드가 해 본 것: ${tried.join(" / ") || "없음"}. Opus도 못 찾음: ${r.why ?? r.how ?? ""}. 아무것도 채우지 않았어요. 탭: ${here}`, `I found no application form on this screen. Code tried: ${tried.join(" / ") || "nothing"}. Opus found none either: ${r.why ?? r.how ?? ""}. Nothing was filled. Tab: ${here}`)), tab: here };
      }
    } else if (usedWay) usedSite(startUrl, true);
    if (reread) scan = await fill({ ...P, scan: true }, undefined, "scan");
    if (!(await isForm())) {
      const here = (await ae.evalIn(url, "location.href")) || url;
      return { ...none(L(`이 화면에는 지원서가 없어요. 아무것도 채우지 않았어요. 탭: ${here}`, `There is no application form on this screen. Nothing was filled. Tab: ${here}`)), tab: here };
    }
    const auth = await ae.evalIn(url, AUTH_STATE);
    const at = (await ae.evalIn(url, "location.href")) || url;
    if (auth && auth !== "none") { act(tr("로그인이 필요한 화면", "This page needs a sign-in"), { icon: "sf:person.badge.key", state: "fail" }); return { ...none(askLogin(at)), tab: at }; }
    if ((scan.fields ?? 0) === 0) return { ...none(`There is no application form on this screen (no fields to fill). Tab: ${at}`), tab: at };
    const jd = await ae.evalIn(url, "document.body.innerText.slice(0, 8000)");
    const key = at.replace(/^https?:\/\//, "").replace(/\W+/g, "-").slice(0, 80);
    const company = (() => { try { return new URL(at).host; } catch { return ""; } })();

    // 2. At the same time, outside the page: write answers to essay and choice questions, look up the salary
    const asked = new Set<string>();
    let lastMetaHere: any = null;
    const researched: any[] = [];
    const write = (R: any, tag: string) => {
      const pend = pendingOf(R).filter((x) => !isSalary(x.label) && !asked.has(x.label));
      if (!pend.length || opts.llm === false) return null;
      for (const x of pend) asked.add(x.label);
      const c = act(tr(`질문 ${pend.length}개 답 쓰는 중`, `Writing ${pend.length} answers`), { icon: "sf:text.bubble", details: pend.map((x: any) => x.label.slice(0, 80)) });
      return llmAnswersAsync(key + tag, { title: "", company, url: at, jd, pending: pend }).then((r) => {
        lastMetaHere = r.meta;
        const n = Object.keys(r.got).length;
        const m = r.meta?.model;
        (n ? c.done : c.fail)(tr(`답 ${n}/${pend.length}개 씀${m?.name ? ` (${m.name})` : ""}`, `${n}/${pend.length} answers written${m?.name ? ` (${m.name})` : ""}`),
          Object.entries(r.got).map(([q, v]) => `${q.slice(0, 50)} → ${String(v).replace(/\s+/g, " ").slice(0, 80)}`));
        // Material actually read while writing the answers (the record answer.py left, as is)
        const mat = m?.material;
        if (mat) {
          if (mat.writing_guide?.source) readMemory(`${tr("쓰는 법", "Writing guide")} · ${mat.writing_guide.source}`, [AP.appeal()], AP.appeal());
          if (mat.resume?.found) readMemory(`${tr("이력서 내용", "Resume content")} · ${tr(`경력 ${mat.resume.experience_entries}개`, `${mat.resume.experience_entries} roles`)}`, [String(mat.resume.file ?? "")], String(mat.resume.file ?? ""));
          if (mat.saved_answers) readMemory(`${tr("저장된 답", "Saved answers")} · ${mat.saved_answers}${tr("개", "")}`, [AP.qa()]);
          if (mat.job_description) readMemory(`${tr("공고 본문", "Job description")} · ${mat.job_description.chars}${tr("자", " chars")}`, [String(mat.job_description.source ?? "")]);
        }
        // Questions the user would have had to search the internet for were looked up by Aide first: show what was found and the sources as chips (click to see)
        for (const f of m?.research ?? []) {
          researched.push(f);
          const ok = f.confident && f.sources?.length && f.answer && !/^\s*ASK\b/i.test(String(f.answer));
          act(`${tr("인터넷에서 찾아봄", "Looked it up")}: ${String(f.question).slice(0, 60)}${ok ? ` → ${f.answer}` : ""}`,
            { icon: "sf:globe", state: ok ? "done" : "fail", details: [tr(f.finding_ko ?? "", f.finding_en ?? ""), ...(f.sources ?? []), f.error ?? ""] });
        }
        if (r.meta?.reused?.length) readMemory(`${tr("예전 답 다시 씀", "Reused past answers")} · ${r.meta.reused.length}`, r.meta.reused.map((x: any) => String(x?.question ?? x).slice(0, 80)));
        return r.got;
      });
    };
    const essaysP = write(scan, "");
    const salQ = [...(scan.unknown ?? []), ...(scan.essays ?? [])].find((x: any) => isSalary(x.label) && !Object.keys(given).some((g) => isSalary(g)));
    const salaryP = salQ && opts.llm !== false ? findSalary(at, { label: salQ.label, options: salQ.options }) : null;

    // 3. Meanwhile: attach the resume and fill from the top using rules
    const fillChip = act(tr("프로필 JSON으로 칸 한 번에 채우기", "Fill fields at once from the profile JSON"), { icon: "sf:list.bullet.rectangle" });
    const chosen = chooseResume(jd, opts.resume);
    const before = uploadedIn.get(appKey(at));
    // The screen is the source of truth: if the resume field has a file or the file name is visible, fill.js leaves it alone (R.resume.action "kept").
    // If the field is empty, upload again (once, trusting only the record and not uploading caused "Resume/CV is required").
    // The only exception is an autofill field that reads the resume and then empties itself (Ashby "Autofill from resume"): uploading again makes the site read it again and overwrite the answers.
    const already = before && before.kind === "autofill" && Date.now() - before.at < 3 * 3600_000;
    const resume = already ? undefined : chosen;
    let R = await fill(P, resume);
    const ruleFilled = R.filled.length;
    const uploaded = (R.files ?? []).some((f: string) => f !== "kept");
    const shown = (f: any) => `${String(f.label).slice(0, 45)} → ${String(f.value).slice(0, 60)}${f.corrected ? ` (${tr("고침", "fixed")}: ${String(f.corrected).slice(0, 30)})` : ""}`;
    const newly = R.filled.filter((f: any) => !String(f.value).startsWith("(kept"));
    fillChip.done(tr(`칸 ${newly.length}개 채움 · 이미 찬 칸 ${R.filled.length - newly.length}`, `${newly.length} fields filled · ${R.filled.length - newly.length} already filled`),
      [...newly.map(shown), ...(R.failed ?? []).map((f: any) => `✕ ${String(f.label).slice(0, 45)}: ${String(f.why ?? "").slice(0, 60)}`)]);
    // Resume: which field, and why it was or wasn't uploaded (fill.js leaves this in R.resume)
    const rs = R.resume ?? {};
    const field = `${rs.field ?? ""}${rs.kind && rs.kind !== "resume" ? ` (${rs.kind})` : ""}`;
    if (resume && uploaded) {
      uploadedIn.set(appKey(at), { at: Date.now(), file: resume.split("/").pop() ?? "", field, kind: rs.kind });
      act(`${tr("이력서 넣음", "Resume attached")}: ${resume.split("/").pop()} → ${field}`, { icon: "sf:doc.badge.arrow.up", state: "done", details: [resume] });
    } else if (rs.action === "kept") {
      if (!before) uploadedIn.set(appKey(at), { at: Date.now(), file: "", field, kind: rs.kind });
      act(`${tr("이력서: 이미 올라가 있어 그대로 둠", "Resume: already attached, kept")} (${field})`, { icon: "sf:doc", state: "done", details: [rs.why ?? ""] });
    } else if (already) act(`${tr("이력서: 이 지원서에 이미 올림, 다시 안 올림", "Resume: already uploaded to this application, not again")} (${before!.field})`, { icon: "sf:doc", state: "done", details: [before!.file, new Date(before!.at).toLocaleTimeString()] });
    const fixes = R.filled.filter((f: any) => f.corrected);
    let llmGot: Record<string, string> = {};
    const quiet = async (maxMs: number) => {
      // When a resume is uploaded the site reads it and fills fields: wait until the values stay the same for 2 seconds
      let last = await ae.evalIn(url, FORM_SNAPSHOT), changeAt = Date.now();
      for (const start = Date.now(); Date.now() - start < maxMs; ) {
        await wait(500);
        const now = await ae.evalIn(url, FORM_SNAPSHOT);
        if (now !== last) { last = now; changeAt = Date.now(); } else if (Date.now() - changeAt >= 2000) break;
      }
    };
    if (uploaded) await quiet(10_000);

    // 4. When the answers arrive, enter them (fields overwritten by the site's resume autofill are also fixed again now)
    if (essaysP) llmGot = await essaysP;
    if (Object.keys(llmGot).length || uploaded) {
      const put = Object.keys(llmGot).length ? act(tr(`쓴 답 ${Object.keys(llmGot).length}개 칸에 넣기`, `Put ${Object.keys(llmGot).length} answers into the form`), { icon: "sf:square.and.pencil" }) : null;
      R = await fill({ ...P, answers: { ...P.answers, ...llmGot } });
      const choice = new Set((scan.unknown ?? []).map((x: any) => x.label));
      const inForm = Object.keys(llmGot).filter((q) => wrote.has(q) || R.filled.some((f: any) => f.label === q && !String(f.value).startsWith("(kept")));
      put?.done(tr(`선택 ${inForm.filter((q) => choice.has(q)).length}개 고름 · 서술형 ${inForm.filter((q) => !choice.has(q)).length}개 넣음`, `${inForm.filter((q) => choice.has(q)).length} choices picked · ${inForm.filter((q) => !choice.has(q)).length} essays put in`),
        inForm.map((q) => `${choice.has(q) ? "▾" : "✎"} ${q.slice(0, 50)} → ${String(llmGot[q]).replace(/\s+/g, " ").slice(0, 70)}`));
    }
    // Questions that weren't visible at first (fields that appeared depending on earlier answers) get one more round of writing
    const more = write(R, "-b");
    if (more) { const got = await more; if (Object.keys(got).length) { llmGot = { ...llmGot, ...got }; R = await fill({ ...P, answers: { ...P.answers, ...llmGot } }); } }

    // 5. Salary: put the found value only into that field
    let salary: { s: Salary | null; text: string } | null = null;
    if (salaryP && salQ) {
      const sc = act(`${tr("연봉 찾기", "Look up the salary")}: ${String(salQ.label).slice(0, 50)}`, { icon: "sf:eurosign.circle" });
      salary = await salaryP;
      salary.s?.answer ? sc.done(`${tr("연봉", "Salary")}: ${salary.s.answer}`, [salary.text]) : sc.fail(tr("연봉 출처 못 찾음: 비워 둠", "No salary source: left blank"), [salary.text]);
      if (salary.s?.answer) {
        // Fields without options take numbers only ("50000 USD" gives Invalid input)
        const n = !salQ.options?.length ? String(salary.s.answer).match(/\d[\d,.\s]*/)?.[0].replace(/[^\d]/g, "") : "";
        llmGot = { ...llmGot, [salQ.label]: n && n.length >= 3 ? n : salary.s.answer };
        R = await fill({ ...P, answers: { ...P.answers, ...llmGot } });
      }
    }
    R.filled = [...fixes, ...R.filled.filter((f: any) => !fixes.some((x: any) => x.label === f.label))];

    // 6. Multi-step forms: if this step has no empty required fields, click Next and fill the next step. Never click submit.
    let steps = 1;
    const earlier: any[] = [];
    for (; steps < 8 && !R.emptyRequired.length && !(R.failed ?? []).length; steps++) {
      const sig = "location.href + '#' + (document.body ? document.body.innerText.length : 0)";
      const before = await ae.evalIn(url, sig);
      const nx = await ae.runAsync(url, `${POINTER_INSTALL}\nreturn await ${NEXT_STEP};`, undefined, "next", 20_000);
      const clicked = nx.ok ? String(nx.result ?? "") : "";
      if (!clicked) break;
      act(`${tr("다음 단계", "Next step")} ${steps + 1}: "${clicked}"`, { icon: "sf:arrow.right.circle", state: "done" });
      for (let k = 0; k < 6 && (await ae.evalIn(url, sig)) === before; k++) await wait(500);
      if ((await ae.evalIn(url, sig)) === before) await cdpClickMarked(url); // If the simulated click was ignored, do a real click
      for (let k = 0; k < 14 && (await ae.evalIn(url, sig)) === before; k++) await wait(500);
      await wait(2000);
      earlier.push(...R.filled);
      R = await fill({ ...P, answers: { ...P.answers, ...llmGot } });
      const next = write(R, "-s" + steps);
      if (next) { const got = await next; if (Object.keys(got).length) { llmGot = { ...llmGot, ...got }; R = await fill({ ...P, answers: { ...P.answers, ...llmGot } }); } }
    }
    R.filled = [...earlier, ...R.filled];

    // 7. After filling everything, read the form again (this also catches fields the site overwrote or cleared late). What is read here is the basis for "empty required fields".
    const checkChip = act(tr("필수 칸 다시 읽어 확인", "Re-read required fields"), { icon: "sf:checklist" });
    await wait(900);
    const check = await fill({ ...P, check: true }, undefined, "check").catch(() => null);
    if (check) { R.emptyRequired = check.emptyRequired ?? []; R.requiredCount = check.requiredCount; }
    R.emptyRequired.length
      ? checkChip.fail(tr(`빈 필수 칸 ${R.emptyRequired.length}개`, `${R.emptyRequired.length} required field(s) empty`), R.emptyRequired.map((l: string) => l.slice(0, 80)))
      : checkChip.done(tr(`필수 칸 ${R.requiredCount ?? "?"}개 모두 참 · 제출은 직접`, `All ${R.requiredCount ?? "?"} required fields filled · you submit`));
    const written = [...wrote.values()];
    const kept = R.filled.filter((f: any) => !wrote.has(f.label)).length;
    const labelKey = (x: string) => String(x ?? "").replace(/[*✱]/g, "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 60);
    const same = (a: string, b: string) => !!labelKey(a) && !!labelKey(b) && (labelKey(a) === labelKey(b) || labelKey(a).startsWith(labelKey(b).slice(0, 40)) || labelKey(b).startsWith(labelKey(a).slice(0, 40)));
    const open = R.emptyRequired.map((l: string) => {
      const u: any = [...R.unknown, ...R.failed].find((x: any) => same(x.label, l));
      const want = u?.want != null ? [].concat(u.want)[0] : undefined;
      const ask = (lastMetaHere?.model?.ask ?? []).find((x: any) => same(String(x.question), l))?.ask;
      return { label: l, options: u?.options, suggest: typeof want === "string" ? want : undefined, ask: typeof ask === "string" ? ask : undefined };
    });
    // Count only what actually went into fields. Even if an answer was received, don't say it was entered if it couldn't be put into the field
    // (once it failed to enter it and still said "I entered No").
    const landed = (q: string) => [...wrote.keys()].some((l) => same(l, q));
    const answered = Object.keys(llmGot).filter((q) => !(salQ && q === salQ.label) && landed(q)).length;
    const missed = Object.keys(given).filter((q) => !landed(q) && !R.filled.some((f: any) => same(String(f.label), q)));
    logRun({ at: new Date().toISOString(), via: "chrome", url: at, seconds: Math.round((Date.now() - t0) / 1000), resume: resume ?? null, user_answers: Object.keys(given).length,
      resume_action: R.resume?.action ?? (already ? "skipped (uploaded earlier in this application)" : "none"), resume_field: R.resume ? `${R.resume.field} (${R.resume.kind})` : null,
      rule_filled: ruleFilled, filled: written.length, kept, corrected: fixes.length, answered, steps, salary: salary?.s ?? null,
      answerer: lastMetaHere, failed: R.failed?.length ?? 0, failed_labels: (R.failed ?? []).map((f: any) => f.label), empty_required: open.map((o: any) => o.label) });
    if (R.usOnly?.length) return { text: tr(`북미(미국·캐나다) 거주자만 받는 공고예요 (선택지가 북미뿐이에요: ${String(R.usOnly[0]).slice(0, 60)}). 지원 대상이 아니에요.`, `This posting only takes people living in North America (the only choices are there: ${String(R.usOnly[0]).slice(0, 60)}). You are not eligible.`), report: { ...R, notEligible: "us-only" }, open: [], tab: at };
    const salaryField = salQ ? String(salQ.label).slice(0, 60) : "";
    // What was done (number of fields, tabs opened, buttons clicked) is already visible in the box's chips. Don't give the front layer numbers: so that speech doesn't repeat the chips.
    // Give only what remains (empty fields, answers that couldn't be entered, salary basis, values to check) as things to say.
    const looked = researched.filter((f) => f.finding_ko || f.finding_en);
    const clean = !open.length && !missed.length && !salary && !R.review?.length && !fixes.length && !looked.length;
    const lines = [
      clean
        ? `Application filling done: all required fields are filled (what was done shows in the box chips: don't mention field counts, tabs or buttons). There is only one thing to tell the user: check it and submit it yourself.`
        : `Filled in the application (tab: ${at.slice(0, 90)}): essay and choice answers actually entered: ${answered}. Don't say you wrote more than this number. What was done is visible in the box chips, so don't repeat it; only tell what remains, listed below.`,
      missed.length ? `Answers that could not be entered (the question wasn't found in the form, or the answer isn't among the choices): ${missed.map((q) => q.slice(0, 60)).join(" | ")}. Don't say they were entered: say they couldn't be entered, and have the user choose them directly.` : "",
      fixes.length ? `Fixed fields: ${fixes.map((f: any) => `${f.label} ${f.corrected}→${f.value}`).join("; ")}` : "",
      salary ? `${salary.text}${salary.s?.answer ? ` I put ${salary.s.answer} in the "${salaryField}" field: tell the user the value entered and its basis (source or guess), and ask them to tell you if they want to change it.` : ` I left the "${salaryField}" field empty.`}` : "",
      looked.length ? `Questions Aide looked up on the internet (so the user doesn't have to look them up separately: say what was found in a sentence or two, and if an answer was entered, say what was entered and ask them to tell you if it's different. The sources are in the box chips): ${looked.map((f) => `"${String(f.question).slice(0, 80)}" → ${f.confident && f.sources?.length && !/^\s*ASK\b/i.test(String(f.answer)) ? `answer entered: ${f.answer}` : "answer left empty"}. Found: ${tr(f.finding_ko ?? "", f.finding_en ?? "")}`).join(" | ")}` : "",
      R.review?.length ? `Values to check: ${R.review.map((x: any) => `${String(x.label).slice(0, 40)} = ${x.value}`).join("; ")}` : "",
      open.length ? `Required fields still empty: ${open.length} (ask the user about them one at a time, then call again with answers): ${open.map((o: any) => o.label.slice(0, 80) + (o.options?.length ? ` [${o.options.slice(0, 8).join(" / ")}]` : "") + (o.ask ? ` (to ask: ${String(o.ask).slice(0, 120)})` : "")).join(" | ")}`
        : clean ? "" : `All required fields are filled. The user submits it themselves.`,
    ].filter(Boolean);
    return { text: lines.join("\n"), report: R, open, tab: at };
  } catch (e: any) {
    return none(`${L("오류", "Error")}: ${String(e?.message ?? e).slice(0, 300)}`);
  }
}

/** Code that finds the text field matching a question (a partial mention is enough) (body of an async function). Used by both CDP and the user's Chrome (Apple Events). */
const findQuestionBody = (question: string) => `${engine()}
    ROOT = pickRoot();
    const words = (s) => new Set(String(s).toLowerCase().match(/[a-z0-9가-힣]{3,}/g) || []);
    const want = words(${JSON.stringify(question)});
    let best = null;
    for (const el of qa('textarea, input[type=text], input:not([type])')) {
      if (!visible(el)) continue;
      const label = labelOf(el); const have = words(label);
      const hit = [...want].filter((w) => have.has(w)).length / Math.max(1, want.size);
      if (!best || hit > best.hit) best = { hit, label, value: el.value || '' };
    }
    return best && best.hit >= 0.3 ? { label: best.label, value: best.value } : null;`;

/** Finds the text field in the application that matches a question (a partial mention is enough) and returns the current answer and the full question. */
async function findQuestion(t: Target, question: string): Promise<{ label: string; value: string } | null> {
  const expr = `(async () => { ${findQuestionBody(question)} })()`;
  const [r] = await send(t, [{ method: "Runtime.evaluate", params: { expression: expr, returnByValue: true, awaitPromise: true } }], 30_000);
  return r.result?.value ?? null;
}

/** answer.py --rewrite: rewrites using the current answer + instruction + job posting + portfolio. The revised answer is kept in Q&A as the user's version. */
function rewriteText(f: { label: string; value: string }, instruction: string, url: string): string {
  const dir = join(FILL_DIR, "pending");
  mkdirSync(dir, { recursive: true });
  const req = join(dir, "rewrite.json");
  writeFileSync(req, JSON.stringify({ question: f.label, current: f.value, instruction, url, company: url ? (() => { try { return new URL(url).host; } catch { return ""; } })() : "" }));
  const r = spawnSync("python3", [join(FILL_DIR, "answer.py"), "--rewrite", req], { cwd: FILL_DIR, encoding: "utf8", timeout: 300_000 });
  try { return JSON.parse(r.stdout).answer ?? ""; } catch { return ""; }
}

/** Rewrites just that one field in the user's Chrome tab (Apple Events): used by the button row above essay fields (essay-bar). */
export async function rewriteAnswerChrome(url: string, question: string, instruction: string): Promise<string> {
  const c = act(`${tr("서술형 고쳐 쓰기", "Rewrite answer")}: ${question.slice(0, 50)}`, { icon: "sf:pencil.line", details: [instruction] });
  const found = await ae.runAsync(url, findQuestionBody(question), undefined, "findq", 30_000);
  const f = found.ok ? (found.result as { label: string; value: string } | null) : null;
  if (!f) { c.fail(tr("그 질문 칸을 못 찾음", "Field not found")); return L(`그 질문 칸을 못 찾았어요: "${question.slice(0, 60)}"`, `I couldn't find that question: "${question.slice(0, 60)}"`); }
  const next = rewriteText(f, instruction, url);
  if (!next) { c.fail(tr("다시 쓰지 못함", "Could not rewrite")); return L("다시 쓰지 못했어요. 잠시 뒤 다시 해 주세요.", "I couldn't rewrite it. Please try again in a moment."); }
  const put = await ae.runAsync(url, `${POINTER_INSTALL}\n${engine()}\nreturn await run(${JSON.stringify({ ...profile({ [f.label]: next }), only: [f.label] })});`, undefined, "rewrite", 60_000);
  if (!put.ok) { c.fail(tr("칸에 넣지 못함", "Could not put it in"), [put.why]); return "Couldn't put the rewritten answer into the field."; }
  // Read the field again to confirm it actually changed (so it never says "I fixed it" while it stayed the same)
  const after = await ae.runAsync(url, findQuestionBody(f.label), undefined, "findq", 30_000);
  const nowVal = String((after.ok && (after.result as any)?.value) || "");
  const key = (x: string) => x.replace(/\s+/g, " ").trim().slice(0, 60);
  if (key(nowVal) !== key(next)) { c.fail(tr("칸이 바뀌지 않음", "The field did not change")); return "Rewrote it, but the field didn't change."; }
  c.done(`${tr("고쳐 씀", "Rewritten")}: ${f.label.slice(0, 50)}`, [next.replace(/\s+/g, " ").slice(0, 200)]);
  return `${L("고쳐 썼어요", "Rewritten")} (${f.label.slice(0, 50)}):\n${next}`;
}

/** "Rewrite the answer to this question like this": rewrites using the current answer + instruction + job posting + portfolio and changes only that field. The revised answer is kept in Q&A as the user's version. */
export async function rewriteAnswer(t: Target, question: string, instruction: string): Promise<string> {
  const f = await findQuestion(t, question);
  if (!f) return L(`그 질문 칸을 못 찾았어요: "${question.slice(0, 60)}"`, `I couldn't find that question: "${question.slice(0, 60)}"`);
  const url = await evaluate<string>(t, "location.href").catch(() => "");
  const next = rewriteText(f, instruction, url);
  if (!next) return L("다시 쓰지 못했어요. 잠시 뒤 다시 해 주세요.", "I couldn't rewrite it. Please try again in a moment.");
  await runFill(t, { ...profile({ [f.label]: next }), only: [f.label] });
  return `${L("고쳐 썼어요", "Rewritten")} (${f.label.slice(0, 50)}):\n${next}`;
}
