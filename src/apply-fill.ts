// 지원서를 한 번에 채운다 (어느 ATS든: Greenhouse, Ashby, Lever, Recruitee, SmartRecruiters, LinkedIn Easy Apply…).
// 엔진은 command-center/aide/fill/fill.js (페이지 DOM을 읽고 채운 뒤 남은 칸을 보고한다).
// 순서: 폼 열기 → 공고 본문 읽기 → 이력서 넣기(CDP, shadow DOM 안 칸도) → 규칙으로 채우기
//       → 남은 질문은 answer.py(claude -p)가 지원자 프로필·이력서·공고로 답을 쓴다 → 다시 채우기 → 남은 것만 보고.
//       프로필이 답하지 못하는 것(운전면허, 범죄 기록처럼 들은 적 없는 사실)은 지어내지 않고 사용자에게 물을 말로 돌려준다.
// 지원자에 대한 사실은 모두 지원자 프로필 하나에서 온다 (profile.ts → command-center/aide/applicant.py).
// 제출(Submit)은 절대 누르지 않는다.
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

/** 문서와 열린 shadow root 전체에서 찾는 식 (SmartRecruiters·LinkedIn은 칸이 shadow DOM 안에 있다). */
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
// 전용 브라우저 길도 검은 커서로 누른다
const OPEN_FORM_POINTED = OPEN_FORM.replace("(() => {", "(async () => {").replace("b.click();", "if (window.__aidePoint) await window.__aidePoint(b); b.click();");
// 페이지의 iframe 목록 (주소·크기). 다른 도메인 iframe 안은 페이지 스크립트로 못 읽으니, 지원서 iframe이면 그 주소를 따로 연다.
const FRAMES = `JSON.stringify([...document.querySelectorAll('iframe')].map((f) => { const r = f.getBoundingClientRect(); let host = ''; try { host = new URL(f.src, location.href).host; } catch (e) {} return { src: f.src, host, w: Math.round(r.width), h: Math.round(r.height) }; }).filter((f) => /^https?:/.test(f.src)))`;
const ATS_HOST = /greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com|teamtailor\.com|personio\.|jobvite\.com|icims\.com|bamboohr\.com|myworkdayjobs\.com|breezy\.hr|applytojob\.com|join\.com|pinpointhq\.com|successfactors|taleo\.net|workforcenow|jazzhr|homerun\.co|factorialhr|flatchr|welcomekit/i;
/** 지원서를 담은 iframe인가: 지원 사이트(ATS)의 주소이거나, 주소에 지원서 낱말이 있고 화면에 보일 만큼 크다. 광고·뉴스레터·영상은 아니다. */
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
  b.setAttribute('data-aide-hit', '1'); // 흉내 클릭이 무시되면 Aide가 CDP로 같은 버튼을 진짜로 누른다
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

/** 지원자 프로필을 칸 채우기 코드가 쓰는 모양으로 (profile.ts legacy) */
function applicant(): prof.Legacy {
  return prof.legacy();
}

/** 사용자가 이번에 답한 것은 다음 지원서에도 쓰도록 프로필의 저장된 답에 남긴다 (질문 글 → 답). */
// 다시 쓸 수 있는 답인지: 회사·직무에 따라 달라지는 질문(왜 우리, 커버레터, 연봉…)과 긴 서술형은 빼고,
// 사실·선택형 답(근무 자격, 근무 방식, 어디서 알게 됐는지 등)만 남긴다.
const JOB_SPECIFIC = /cover letter|motivation|why (do you|are you|us|this|our|join|should)|interest(ed|s you)? in|excite|this (role|position|job|company|team|opportunity)|our (company|team|mission|product)|about us|what (draws|attracts)|salary|compensation|pay\b|rate\b|notice period|start date|when can you start/i;
const reusableAnswer = (q: string, v: string) => !JOB_SPECIFIC.test(q) && String(v).trim().length > 0 && String(v).length <= 200;

/** 사용자가 고르거나 쓴 지원서 답: 다시 쓸 수 있는 것만 프로필에 넣는다. 같은 질문에는 그 답을 그대로 다시 쓰고,
 *  그 답이 알려 주는 사실(예: 운전면허 있음)은 프로필에 정리돼 다르게 묻는 질문과 지원 판단도 알게 된다. */
function remember(answers: Record<string, string>) {
  if (process.env.AIDE_BENCH) return; // benchmark runs never write the applicant's facts
  const keep = Object.entries(answers).filter(([q, v]) => q.trim() && reusableAnswer(q, String(v)));
  if (!keep.length) return;
  void gate.answered(Object.fromEntries(keep.map(([q, v]) => [q.trim(), String(v)]))).then((r) => {
    if (r.error) console.log(`  (지원서 답을 프로필에 정리하지 못했어요: ${r.error})`);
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

/** 채우기는 칸이 많으면 수십 초 걸린다: 긴 제한 시간으로 한 번 계산한다. */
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

/** 파일 넣기: 파일 바이트를 페이지로 보내 File을 만들고 DataTransfer로 칸에 붙인 뒤 change를 한 번만 보낸다.
 *  (DOM.setFileInputFiles는 Recruiterflow 같은 사이트에서 칸이 비어 버렸다. Playwright의 버퍼 방식과 같다.) */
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

/** 폼 전체 값의 지문 (shadow DOM 포함). 자동 채우기가 진행 중인지 보는 데 쓴다. */
const FORM_SNAPSHOT = `(() => (${DEEP})('input:not([type=hidden]):not([type=file]), textarea, select').map((e) => e.type === 'checkbox' || e.type === 'radio' ? (e.checked ? 1 : 0) : (e.value || '')).join('\u0001') + '#' + (${DEEP})('input, textarea, select').length)()`;

/** 이력서를 올리면 많은 사이트(Ashby, Lever, SmartRecruiters, Recruiterflow…)가 이력서를 읽어 칸을 채운다.
 *  값이 2초 동안 그대로일 때까지(최대 20초) 기다린다. 바뀐 칸 수를 돌려준다. */
export async function waitForAutofill(t: Target, maxMs = 20_000, quietMs = 2_000): Promise<{ changed: boolean; ms: number }> {
  const start = Date.now();
  const first = await evaluate<string>(t, FORM_SNAPSHOT).catch(() => "");
  let last = first, lastChange = Date.now();
  await wait(800); // 사이트가 업로드를 받아 읽기 시작할 틈
  while (Date.now() - start < maxMs) {
    const now = await evaluate<string>(t, FORM_SNAPSHOT).catch(() => last);
    if (now !== last) { last = now; lastChange = Date.now(); }
    else if (Date.now() - lastChange >= quietMs && (last !== first || Date.now() - start > 6_000)) break;
    await wait(400);
  }
  return { changed: last !== first, ms: Date.now() - start };
}

/** 이력서 칸을 찾아 파일을 넣는다 (이미 같은 파일이면 그대로). 넣었으면 true. */
export async function uploadResume(t: Target, file: string): Promise<boolean | "same" | "no input"> {
  const name = file.split("/").pop() ?? "";
  const has = await evaluate<string | null>(t, `(() => { const e = ${RESUME_INPUT}; if (!e) return null; return e.files && e.files.length ? e.files[0].name : ''; })()`).catch(() => null);
  if (has === null) return "no input";
  if (has === name) return "same";
  return putFile(t, RESUME_INPUT, file);
}

/** 남은 질문을 answer.py(claude -p)로 답한다. 실패하면 빈 답. */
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
/** 한 번 채울 때마다 한 줄: 어떤 이력서를 넣었는지, 규칙/LLM/이전 답으로 몇 칸을 채웠는지, 무엇이 남았는지. */
function logRun(row: any) {
  try { mkdirSync(LOG_DIR, { recursive: true }); appendFileSync(RUN_LOG, JSON.stringify(row) + "\n"); } catch {}
}

export async function applyFill(t: Target, opts: { answers?: Record<string, string>; resume?: string; llm?: boolean; title?: string; via?: string; startUrl?: string; quiet?: boolean } = {}): Promise<ApplyResult> {
  const t0 = Date.now();
  const given = opts.answers ?? {};
  if (Object.keys(given).length) remember(given);
  await prof.settled(); // 방금 한 말이 프로필에 들어간 다음에 채운다

  // 지금 하고 있는 단계를 에이드 상자에 보여 준다 ("생각 중"만 보이지 않게)
  const step = (ko: string, en: string) => emit({ type: "tool", tool: "skill", text: (process.env.VS_LOCALE ?? "ko").startsWith("en") ? en : ko } as any);
  step("지원서 여는 중", "Opening the application");
  // 1. 폼이 안 보이면 Apply 버튼을 눌러 연다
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
  // 2. 이력서: 공고 언어에 맞는 파일(프랑스어 공고 -> 프랑스어 CV). 비었거나 다른 파일이 들어 있으면 넣는다.
  //    넣은 뒤 사이트의 이력서 읽기(자동 채우기)를 기다린다.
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

  // 3. 규칙으로 채우기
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

  // 4. 남은 질문은 공고를 보자마자 LLM이 답을 쓰고, 다시 채운다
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
  // 빈 필수 칸마다 선택지와 제안(모델이 쓴 답)을 붙인다. 칸 이름은 잘리거나 *가 붙어 다를 수 있어 앞부분으로 맞춘다.
  const labelKey = (x: string) => String(x ?? "").replace(/[*✱]/g, "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 60);
  const open = R.emptyRequired.map((l: string) => {
    const u: any = [...R.unknown, ...R.failed].find((x: any) => labelKey(x.label) === labelKey(l) || labelKey(x.label).startsWith(labelKey(l).slice(0, 40)) || labelKey(l).startsWith(labelKey(x.label).slice(0, 40)));
    const want = u?.want != null ? [].concat(u.want)[0] : undefined;
    // 프로필이 답하지 못해 모델이 "물어봐야 한다"고 돌려준 질문: 무엇을 물을지 함께 넘긴다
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

/** answer.py를 기다리지 않고 돌린다: 그동안 페이지에서는 규칙으로 칸을 채운다. */
function llmAnswersAsync(key: string, pending: any): Promise<{ got: Record<string, string>; meta: any }> {
  const dir = join(FILL_DIR, "pending");
  mkdirSync(dir, { recursive: true });
  const src = join(dir, `${key}.json`);
  writeFileSync(src, JSON.stringify(pending, null, 1));
  return new Promise((resolve) => {
    const p = spawn("python3", [join(FILL_DIR, "answer.py"), src], { cwd: FILL_DIR, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr!.on("data", (d) => (err += d));
    const timer = setTimeout(() => p.kill(), 480_000); // 답 쓰기 + 인터넷 찾아보기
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

/** 공고 화면에서 회사·직무·위치와 회사 확인 단서(사이트 주소, 로고)를 읽는다. */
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

/** 연봉을 찾아 출처를 화면(활동 목록)에 띄운다: 눌러서 볼 수 있다. */
export async function findSalary(url: string, question?: { label: string; options?: string[] }): Promise<{ s: Salary | null; text: string }> {
  let facts: any = {};
  try { facts = JSON.parse(await ae.evalIn(url, POSTING_FACTS)); } catch {}
  const jd = await ae.evalIn(url, "document.body.innerText.slice(0, 8000)");
  const s = await salaryLookup({ company: String(facts.company ?? ""), title: String(facts.title ?? ""), location: String(facts.location ?? ""), url, jd, hints: String(facts.hints ?? ""),
    question: question?.label, options: question?.options, compensation: (() => { try { return JSON.parse(readFileSync(AP.profile(), "utf8")).compensation; } catch { return applicant().salary_policy; } })() });
  for (const x of s?.sources ?? []) emit({ type: "tool", tool: "source", args: { url: x.url, title: x.title }, text: `${L("출처", "Source")}: ${x.title}` } as any);
  return { s, text: salaryText(s) };
}

/** 사용자가 평소 쓰는 Chrome 탭에서 채운다 (Apple Events, chrome-ae.ts). 마우스와 키보드는 건드리지 않는다.
 *  순서: 질문만 먼저 읽기 → 서술형 답 쓰기(answer.py)와 연봉 찾기를 페이지 밖에서 시작 → 그동안 이력서와 규칙으로 위에서부터 채우기
 *        → 답이 오면 넣기 → 다음 단계가 있으면 반복. 제출은 누르지 않는다. */
/** 흉내 클릭(페이지 안 스크립트의 el.click())을 무시하는 화면용: 사용자 Chrome에 CDP로 붙어, 표시(data-aide-hit)해 둔
 *  버튼을 진짜 클릭으로 누른다. 마우스는 움직이지 않는다. 처음 붙을 때 Chrome이 "허용"을 묻는다: 한 번 허용하면
 *  Aide가 켜져 있는 동안 그 연결을 계속 쓴다 (아키텍처: 하이브리드, 평소엔 Apple Events, 막히면 CDP). */
let cdpRefusedAt = 0; // 허용을 못 받은 때: 5분 동안은 다시 묻지 않는다 (한 번 채우는 동안 여러 번 물은 적이 있다)
async function cdpClickMarked(url: string): Promise<boolean> {
  if (process.env.AIDE_CHROME_PIN || !userChromeAllowed()) return false; // no connection to the user's Chrome unless chosen; night runs: no debugging connection (it would show Chrome's Allow prompt)
  // 표시한 버튼이 있고, 그 위에 다른 것이 덮여 있지 않을 때만 (덮여 있으면 덮은 창의 바깥을 눌러 창이 닫힌다)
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
  await ae.runAsync(url, `${POINTER_INSTALL}\nawait window.__aidePoint(document.querySelector('[data-aide-hit]')); return true;`, undefined, "point", 5_000); // 검은 커서가 먼저 간다
  const ok = await trustedClick(t, "document.querySelector('[data-aide-hit]')").catch(() => false);
  await ae.evalIn(url, "document.querySelectorAll('[data-aide-hit]').forEach((x) => x.removeAttribute('data-aide-hit')); 1");
  return ok;
}

/** 이 지원서 탭에 이력서를 올린 시각 (주소에서 /application·쿼리를 뗀 것). answers로 다시 부를 때는 이력서를 다시 넘기지 않는다
 *  (사이트가 파일 칸을 비우면 "빈 칸"으로 보여 또 올렸고, 자동 채우기 상자는 다시 읽으며 답을 덮어쓸 수 있었다). */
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
  if (!tab.ok) { tabChip.fail(tr("Chrome 탭을 못 잡음", "Could not pick a Chrome tab"), [tab.why]); return none(`오류: ${tab.why}`); }
  let url = tab.url; // 지원 버튼이 다른 사이트로 보내면 그 탭으로 바뀐다
  const startUrl = url;
  tabChip.done(`${tr("탭", "Tab")}: ${hostOf(url)}`, [url]);
  const off = await ae.ready(url);
  if (off) return none(`${L("오류", "Error")}: ${off}`);
  await wait(600); // 폼을 나중에 그리는 페이지

  const P = profile(given);
  // 실제로 읽은 기억: 지원자 프로필 (몇 항목을 읽었는지, 어디서)
  readMemory(tr(`지원자 프로필 · ${profileLines()}줄`, `Applicant profile · ${profileLines()} lines`), [AP.profile()], AP.profile());
  // 여러 번 채운다: 뒤 차례는 앞에서 넣은 칸을 "그대로 둠"으로 본다. 실제로 써 넣은 칸은 여기 모은다.
  const wrote = new Map<string, any>();
  const fill = async (p: any, resume?: string, key = "fill") => {
    const r = await ae.runAsync(url, `${ae.SEND_GUARD}\n${POINTER_INSTALL}\n${engine()}\nconst __P = ${JSON.stringify(p)};\nif (typeof __resume !== 'undefined' && __resume) __P.resume_file = __resume;\nreturn await run(__P);`, resume, key);
    if (!r.ok) throw new Error(r.why);
    for (const f of r.result?.filled ?? []) if (!String(f.value).startsWith("(kept")) wrote.set(f.label, f);
    return r.result;
  };
  try {
    // 1. 이 페이지에 지원서가 있나: 사람은 스크롤해야 보지만 에이드는 불러온 페이지 전체(iframe 목록 포함)를 한 번에 읽는다.
    const readChip = act(tr("페이지 읽기: 칸·iframe·버튼", "Read the page: fields, iframes, buttons"), { icon: "sf:doc.text.magnifyingglass" });
    let scan = await fill({ ...P, scan: true }, undefined, "scan");
    const isSalary = (l: string) => SALARY_Q.test(l) && !/current|actuel|aktuell/i.test(l);
    // 사용자가 준 연봉("50000 USD")도 선택지 없는 칸이면 숫자만 넣는다 (아니면 Invalid input)
    for (const [k, v] of Object.entries(P.answers ?? {})) {
      if (!isSalary(k)) continue;
      const f: any = [...(scan?.unknown ?? []), ...(scan?.essays ?? [])].find((x: any) => isSalary(x.label));
      const d = String(v).match(/\d[\d,.\s]*/)?.[0].replace(/[^\d]/g, "") ?? "";
      if (f && !f.options?.length && d.length >= 3) P.answers[k] = d;
    }
    let opened = "";
    // 지원서인가: 이메일 칸이 있는 폼(HAS_FORM)이거나, 글 상자·파일 칸·필수 표시가 보인다. 공고나 검색 화면의 검색 칸은 지원서가 아니다
    // (공고 화면의 검색 칸을 "채웠다"고 한 적이 있다).
    // 파일 칸은 사이트가 일부러 숨겨 두기도 한다 (꾸민 버튼 뒤): 그래도 그 칸이 든 폼은 화면에 그려져 있어야 한다.
    // display:none인 폼(버튼을 눌러야 열리는 폼)의 파일 칸은 지원서가 "있다"는 뜻이 아니다 (숨은 폼에 이력서를 넣은 적이 있다).
    const FORMISH = `(() => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }; const shown = (e) => { const box = e.form || e.closest('form') || e.parentElement; return !!box && box.getClientRects().length > 0; }; return [...document.querySelectorAll('textarea, input[type=file], [class*=asterisk], input[required], [aria-required=true]')].some((e) => e.type === 'file' ? shown(e) : vis(e)); })()`;
    const isForm = async () => (await ae.evalIn(url, HAS_FORM)) === "true" || (await ae.evalIn(url, FORMISH)) === "true";
    const frames = async (): Promise<{ src: string; host: string; w: number; h: number }[]> => {
      try { return JSON.parse((await ae.evalIn(url, FRAMES)) || "[]"); } catch { return []; }
    };
    const tried: string[] = [];
    // 다른 도메인 iframe 안의 지원서는 페이지 스크립트로 못 채운다: 그 iframe 주소를 새 탭으로 열고 거기서 채운다 (공고 탭은 그대로 둔다)
    const openFrame = async (f: { src: string; host: string }, why: string) => {
      const c = act(`${tr("iframe 안 지원서", "Form inside an iframe")}: ${f.host} → ${tr("그 주소를 새 탭으로", "open it in a new tab")}`, { icon: "sf:rectangle.on.rectangle", details: [why, f.src] });
      if (!(await ae.openTab(f.src))) { c.fail(); return false; }
      url = f.src;
      await ae.ready(url);
      for (let k = 0; k < 16 && !(await isForm()); k++) await wait(500);
      const ok = await isForm();
      ok ? c.done() : c.fail(`${tr("iframe 주소에도 폼이 없음", "No form at the iframe address")}: ${f.host}`);
      await opts.shot?.(); // 화면이 바뀌었다: 다시 찍는다
      tried.push(`iframe ${f.host}: ${ok ? "form" : "no form"}`);
      return ok;
    };
    const formFirst = await isForm();
    let fr = await frames();
    // 지원서 iframe은 조금 늦게 붙는다 (Greenhouse 임베드는 스크립트가 grnhse_app에 붙인다): 폼도 iframe도 없으면 잠깐 기다려 본다
    for (let k = 0; k < 6 && !formFirst && !fr.some(isAppFrame); k++) { await wait(500); fr = await frames(); }
    const appFrames = fr.filter(isAppFrame);
    readChip.done(
      formFirst ? tr(`이 페이지에 지원서 있음 · 칸 ${scan.fields ?? 0}개`, `Form on this page · ${scan.fields ?? 0} fields`)
        : appFrames.length ? tr(`지원서 iframe ${appFrames.length}개 · 이 페이지엔 폼 없음`, `${appFrames.length} application iframe(s) · no form on this page`)
        : tr(`이 페이지엔 폼 없음 · iframe ${fr.length}개`, `No form on this page · ${fr.length} iframe(s)`),
      [...fr.map((f) => `iframe ${f.host} ${f.w}×${f.h}${isAppFrame(f) ? " ✓" : ""}`)],
    );

    // 2. 사이트에서 배운 방법이 있으면 먼저 (지난번에 Opus가 푼 방법)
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
    // 3. 이 페이지에 없고 지원서 iframe이 보이면 그 iframe으로
    if (!(await isForm()) && appFrames.length && !(usedWay && way?.kind === "iframe")) await openFrame(appFrames.sort((x, y) => y.w * y.h - x.w * x.h)[0], tr("지원서를 받는 사이트의 iframe", "an iframe from an application site"));

    // 4. 폼이 안 보이면 지원 버튼을 찾아 누른다 (점수로 고르고, 확실한 버튼이 없으면 누르지 않는다).
    //    버튼이 다른 사이트로 가는 링크면 그 주소를 새 탭으로 열고 거기서 이어 간다. 공고 사이트 → 채용 사이트 → 폼까지 최대 세 번.
    //    폼이 이미 이 페이지에 있어도 화면 밖이면 Apply를 눌러 폼으로 데려간다 (사용자가 지원서가 열리는 걸 보게).
    let reread = url !== startUrl;
    const prefer = usedWay && way?.kind === "click" ? way.value : "";
    for (let hop = 0; hop < 3; hop++) {
      const formNow = await isForm();
      const btn = formNow ? null : act(tr("지원 버튼 찾기", "Find the apply button"), { icon: "sf:hand.tap" });
      // 폼이 이미 있으면 버튼 찾기 자체를 하지 않는다: 스크롤만 (어떤 사이트는 폼 밖 Apply가 곧 제출이다)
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
      // 흉내 클릭을 무시하는 화면(예: 새 Easy Apply): 같은 버튼을 CDP로 진짜로 누른다
      if (!hit.href && !(await isForm())) {
        const real = act(tr("진짜 클릭으로 다시 누르기 (CDP)", "Press again with a real click (CDP)"), { icon: "sf:cursorarrow.click" });
        (await cdpClickMarked(url)) ? real.done() : real.fail();
      }
      for (let k = 0; k < 16 && !(await isForm()); k++) await wait(500); // 폼이 늦게 뜨거나 새 화면으로 넘어가는 사이트
      await wait(600);
      if (!hit.href) await opts.shot?.(); // 버튼을 눌러 화면이 바뀌었다
      if (await isForm()) { await ae.openForm(url); break; } // 새 페이지에서도 폼이 화면 밖이면 보여 준다
      // 새 페이지의 지원서가 iframe에 있으면 그리로
      const nf = (await frames()).filter(isAppFrame);
      if (nf.length && (await openFrame(nf[0], tr("눌러서 간 페이지의 지원서 iframe", "application iframe on the page the button opened")))) break;
    }

    // 5. 코드로 못 찾았으면 사다리를 오른다: Opus + 컴퓨터 유즈. 푼 방법은 사이트 기억에 적는다.
    if (!(await isForm()) && process.env.AIDE_CHROME_PIN) return none(tr("이 탭에 지원서 폼이 없어요 (밤샘 시험: 화면 조작 단계는 건너뜀).", "No application form in this tab (night run: the screen-control step is skipped)."));
    if (!(await isForm())) {
      if (usedWay) usedSite(startUrl, false);
      // 생각은 말로: 무엇이 문제인지, 어떻게 풀지 (칩은 행동만 보여 준다)
      opts.say?.(tr("지원서 양식이 안 보여요. Opus로 컴퓨터 유즈를 써서 찾아볼게요.", "I can't see the application form. I'll use computer use with Opus to find it."));
      const r = await findFormWithOpus(url, tried, opts.signal);
      if (r.found) opts.say?.(r.how ? tr(`찾았어요. ${r.how} 다음엔 바로 이렇게 할게요.`, `Found it. ${r.how} I'll do it this way next time.`) : tr("찾았어요. 다음엔 바로 이렇게 할게요.", "Found it. Next time I'll go straight there."));
      if (r.found && r.form_url) {
        // 찾은 폼이 이미 열린 탭이면 그 탭, 아니면(iframe 주소·다른 주소) 새 탭으로 연다. pickTab은 못 찾으면 공고 탭을 돌려준다.
        // 같은 페이지에서 폼을 열었으면 이 탭 그대로 (같은 주소의 다른 탭으로 옮겨 가지 않는다)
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
      // 사다리를 내려온다: 칸 채우기는 다시 코드가 한다 (배지가 계속 Opus로 남지 않게)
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
    if ((scan.fields ?? 0) === 0) return { ...none(`이 화면에 지원서가 없어요 (채울 칸이 없음). 탭: ${at}`), tab: at };
    const jd = await ae.evalIn(url, "document.body.innerText.slice(0, 8000)");
    const key = at.replace(/^https?:\/\//, "").replace(/\W+/g, "-").slice(0, 80);
    const company = (() => { try { return new URL(at).host; } catch { return ""; } })();

    // 2. 페이지 밖에서 동시에: 서술형·선택 질문의 답 쓰기, 연봉 찾기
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
        // 답을 쓰며 실제로 읽은 자료 (answer.py가 남긴 기록 그대로)
        const mat = m?.material;
        if (mat) {
          if (mat.writing_guide?.source) readMemory(`${tr("쓰는 법", "Writing guide")} · ${mat.writing_guide.source}`, [AP.appeal()], AP.appeal());
          if (mat.resume?.found) readMemory(`${tr("이력서 내용", "Resume content")} · ${tr(`경력 ${mat.resume.experience_entries}개`, `${mat.resume.experience_entries} roles`)}`, [String(mat.resume.file ?? "")], String(mat.resume.file ?? ""));
          if (mat.saved_answers) readMemory(`${tr("저장된 답", "Saved answers")} · ${mat.saved_answers}${tr("개", "")}`, [AP.qa()]);
          if (mat.job_description) readMemory(`${tr("공고 본문", "Job description")} · ${mat.job_description.chars}${tr("자", " chars")}`, [String(mat.job_description.source ?? "")]);
        }
        // 사용자가 인터넷에 물어봐야 할 질문은 에이드가 먼저 찾았다: 찾은 것과 출처를 칩으로 (눌러서 본다)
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

    // 3. 그동안: 이력서 넣고 규칙으로 위에서부터 채우기
    const fillChip = act(tr("프로필 JSON으로 칸 한 번에 채우기", "Fill fields at once from the profile JSON"), { icon: "sf:list.bullet.rectangle" });
    const chosen = chooseResume(jd, opts.resume);
    const before = uploadedIn.get(appKey(at));
    // 화면이 기준: 이력서 칸에 파일이 있거나 파일 이름이 보이면 fill.js가 그대로 둔다(R.resume.action "kept").
    // 칸이 비어 있으면 다시 올린다 (기록만 믿고 안 올려 "Resume/CV is required"가 난 적이 있다).
    // 예외는 이력서를 읽고 비워지는 자동 입력 칸(Ashby "Autofill from resume")뿐: 다시 올리면 사이트가 다시 읽어 답을 덮는다.
    const already = before && before.kind === "autofill" && Date.now() - before.at < 3 * 3600_000;
    const resume = already ? undefined : chosen;
    let R = await fill(P, resume);
    const ruleFilled = R.filled.length;
    const uploaded = (R.files ?? []).some((f: string) => f !== "kept");
    const shown = (f: any) => `${String(f.label).slice(0, 45)} → ${String(f.value).slice(0, 60)}${f.corrected ? ` (${tr("고침", "fixed")}: ${String(f.corrected).slice(0, 30)})` : ""}`;
    const newly = R.filled.filter((f: any) => !String(f.value).startsWith("(kept"));
    fillChip.done(tr(`칸 ${newly.length}개 채움 · 이미 찬 칸 ${R.filled.length - newly.length}`, `${newly.length} fields filled · ${R.filled.length - newly.length} already filled`),
      [...newly.map(shown), ...(R.failed ?? []).map((f: any) => `✕ ${String(f.label).slice(0, 45)}: ${String(f.why ?? "").slice(0, 60)}`)]);
    // 이력서: 어느 칸에, 왜 올렸거나 안 올렸는지 (fill.js가 R.resume에 남긴다)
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
      // 이력서를 올리면 사이트가 읽어서 칸을 채운다: 값이 2초 동안 그대로일 때까지
      let last = await ae.evalIn(url, FORM_SNAPSHOT), changeAt = Date.now();
      for (const start = Date.now(); Date.now() - start < maxMs; ) {
        await wait(500);
        const now = await ae.evalIn(url, FORM_SNAPSHOT);
        if (now !== last) { last = now; changeAt = Date.now(); } else if (Date.now() - changeAt >= 2000) break;
      }
    };
    if (uploaded) await quiet(10_000);

    // 4. 답이 오면 넣는다 (사이트의 이력서 자동 채우기가 덮어쓴 칸도 이때 다시 고친다)
    if (essaysP) llmGot = await essaysP;
    if (Object.keys(llmGot).length || uploaded) {
      const put = Object.keys(llmGot).length ? act(tr(`쓴 답 ${Object.keys(llmGot).length}개 칸에 넣기`, `Put ${Object.keys(llmGot).length} answers into the form`), { icon: "sf:square.and.pencil" }) : null;
      R = await fill({ ...P, answers: { ...P.answers, ...llmGot } });
      const choice = new Set((scan.unknown ?? []).map((x: any) => x.label));
      const inForm = Object.keys(llmGot).filter((q) => wrote.has(q) || R.filled.some((f: any) => f.label === q && !String(f.value).startsWith("(kept")));
      put?.done(tr(`선택 ${inForm.filter((q) => choice.has(q)).length}개 고름 · 서술형 ${inForm.filter((q) => !choice.has(q)).length}개 넣음`, `${inForm.filter((q) => choice.has(q)).length} choices picked · ${inForm.filter((q) => !choice.has(q)).length} essays put in`),
        inForm.map((q) => `${choice.has(q) ? "▾" : "✎"} ${q.slice(0, 50)} → ${String(llmGot[q]).replace(/\s+/g, " ").slice(0, 70)}`));
    }
    // 처음엔 안 보이던 질문(앞 답에 따라 나타난 칸)은 한 번 더 쓴다
    const more = write(R, "-b");
    if (more) { const got = await more; if (Object.keys(got).length) { llmGot = { ...llmGot, ...got }; R = await fill({ ...P, answers: { ...P.answers, ...llmGot } }); } }

    // 5. 연봉: 찾은 값을 그 칸에만 넣는다
    let salary: { s: Salary | null; text: string } | null = null;
    if (salaryP && salQ) {
      const sc = act(`${tr("연봉 찾기", "Look up the salary")}: ${String(salQ.label).slice(0, 50)}`, { icon: "sf:eurosign.circle" });
      salary = await salaryP;
      salary.s?.answer ? sc.done(`${tr("연봉", "Salary")}: ${salary.s.answer}`, [salary.text]) : sc.fail(tr("연봉 출처 못 찾음: 비워 둠", "No salary source: left blank"), [salary.text]);
      if (salary.s?.answer) {
        // 선택지가 없는 칸은 숫자만 ("50000 USD"는 Invalid input)
        const n = !salQ.options?.length ? String(salary.s.answer).match(/\d[\d,.\s]*/)?.[0].replace(/[^\d]/g, "") : "";
        llmGot = { ...llmGot, [salQ.label]: n && n.length >= 3 ? n : salary.s.answer };
        R = await fill({ ...P, answers: { ...P.answers, ...llmGot } });
      }
    }
    R.filled = [...fixes, ...R.filled.filter((f: any) => !fixes.some((x: any) => x.label === f.label))];

    // 6. 여러 단계 폼: 이 단계에 빈 필수 칸이 없으면 Next를 누르고 다음 단계를 채운다. 제출은 누르지 않는다.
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
      if ((await ae.evalIn(url, sig)) === before) await cdpClickMarked(url); // 흉내 클릭이 무시됐으면 진짜 클릭
      for (let k = 0; k < 14 && (await ae.evalIn(url, sig)) === before; k++) await wait(500);
      await wait(2000);
      earlier.push(...R.filled);
      R = await fill({ ...P, answers: { ...P.answers, ...llmGot } });
      const next = write(R, "-s" + steps);
      if (next) { const got = await next; if (Object.keys(got).length) { llmGot = { ...llmGot, ...got }; R = await fill({ ...P, answers: { ...P.answers, ...llmGot } }); } }
    }
    R.filled = [...earlier, ...R.filled];

    // 7. 다 채운 뒤 폼을 다시 읽는다 (사이트가 늦게 덮어쓰거나 지운 칸도 잡는다). 이때 읽은 것이 "빈 필수 칸"의 기준이다.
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
    // 실제로 칸에 들어간 것만 센다. 답을 받았어도 칸에 못 넣었으면 넣었다고 말하면 안 된다
    // (못 넣고도 "No로 넣었어요"라고 한 적이 있다).
    const landed = (q: string) => [...wrote.keys()].some((l) => same(l, q));
    const answered = Object.keys(llmGot).filter((q) => !(salQ && q === salQ.label) && landed(q)).length;
    const missed = Object.keys(given).filter((q) => !landed(q) && !R.filled.some((f: any) => same(String(f.label), q)));
    logRun({ at: new Date().toISOString(), via: "chrome", url: at, seconds: Math.round((Date.now() - t0) / 1000), resume: resume ?? null, user_answers: Object.keys(given).length,
      resume_action: R.resume?.action ?? (already ? "skipped (uploaded earlier in this application)" : "none"), resume_field: R.resume ? `${R.resume.field} (${R.resume.kind})` : null,
      rule_filled: ruleFilled, filled: written.length, kept, corrected: fixes.length, answered, steps, salary: salary?.s ?? null,
      answerer: lastMetaHere, failed: R.failed?.length ?? 0, failed_labels: (R.failed ?? []).map((f: any) => f.label), empty_required: open.map((o: any) => o.label) });
    if (R.usOnly?.length) return { text: tr(`북미(미국·캐나다) 거주자만 받는 공고예요 (선택지가 북미뿐이에요: ${String(R.usOnly[0]).slice(0, 60)}). 지원 대상이 아니에요.`, `This posting only takes people living in North America (the only choices are there: ${String(R.usOnly[0]).slice(0, 60)}). You are not eligible.`), report: { ...R, notEligible: "us-only" }, open: [], tab: at };
    const salaryField = salQ ? String(salQ.label).slice(0, 60) : "";
    // 한 일(칸 수, 연 탭, 누른 버튼)은 상자의 칩에 이미 보인다. 앞단에는 숫자를 주지 않는다: 말이 칩을 되풀이하지 않게.
    // 남은 일(빈 칸, 못 넣은 답, 연봉 근거, 확인할 값)만 말할 거리로 준다.
    const looked = researched.filter((f) => f.finding_ko || f.finding_en);
    const clean = !open.length && !missed.length && !salary && !R.review?.length && !fixes.length && !looked.length;
    const lines = [
      clean
        ? `지원서 채우기 끝: 필수 칸이 모두 찼다 (한 일은 상자 칩에 보인다: 칸 수·탭·버튼을 말하지 마). 사용자에게 할 말은 하나: 확인하고 제출은 직접.`
        : `지원서 채움 (탭: ${at.slice(0, 90)}): 실제로 써 넣은 서술형·선택 답 ${answered}개. 이 숫자보다 많이 썼다고 말하지 마. 한 일은 상자 칩에 보이니 되풀이하지 말고 아래 남은 일만 말해.`,
      missed.length ? `넣지 못한 답 (그 질문을 폼에서 못 찾았거나 선택지에 없음): ${missed.map((q) => q.slice(0, 60)).join(" | ")}. 넣었다고 말하지 마: 못 넣었다고 말하고, 사용자가 직접 고르게 해.` : "",
      fixes.length ? `고친 칸: ${fixes.map((f: any) => `${f.label} ${f.corrected}→${f.value}`).join("; ")}` : "",
      salary ? `${salary.text}${salary.s?.answer ? ` "${salaryField}" 칸에 ${salary.s.answer}를 넣었어: 넣은 값과 근거(출처 또는 짐작)를 사용자에게 말하고, 바꾸고 싶으면 말해 달라고 해.` : ` "${salaryField}" 칸은 비워 뒀어.`}` : "",
      looked.length ? `에이드가 인터넷에서 찾아본 질문 (사용자가 따로 찾아볼 필요 없게: 찾은 것을 한두 문장으로 말하고, 넣은 답이 있으면 무엇을 넣었는지와 다르면 말해 달라고 해. 출처는 상자 칩에 있다): ${looked.map((f) => `"${String(f.question).slice(0, 80)}" → ${f.confident && f.sources?.length && !/^\s*ASK\b/i.test(String(f.answer)) ? `넣은 답 ${f.answer}` : "답은 비워 둠"}. 찾은 것: ${tr(f.finding_ko ?? "", f.finding_en ?? "")}`).join(" | ")}` : "",
      R.review?.length ? `확인할 값: ${R.review.map((x: any) => `${String(x.label).slice(0, 40)} = ${x.value}`).join("; ")}` : "",
      open.length ? `아직 빈 필수 칸 ${open.length}개 (사용자에게 하나씩 물어 answers로 다시 부를 것): ${open.map((o: any) => o.label.slice(0, 80) + (o.options?.length ? ` [${o.options.slice(0, 8).join(" / ")}]` : "") + (o.ask ? ` (물어볼 것: ${String(o.ask).slice(0, 120)})` : "")).join(" | ")}`
        : clean ? "" : `필수 칸은 모두 차 있음. 제출은 사용자가 직접.`,
    ].filter(Boolean);
    return { text: lines.join("\n"), report: R, open, tab: at };
  } catch (e: any) {
    return none(`${L("오류", "Error")}: ${String(e?.message ?? e).slice(0, 300)}`);
  }
}

/** 질문(일부만 말해도 됨)에 해당하는 글 칸을 찾는 코드 (async 함수의 몸통). CDP와 사용자 Chrome(Apple Events)이 함께 쓴다. */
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

/** 지원서에서 질문(일부만 말해도 됨)에 해당하는 글 칸을 찾아 지금 답과 질문 전체를 돌려준다. */
async function findQuestion(t: Target, question: string): Promise<{ label: string; value: string } | null> {
  const expr = `(async () => { ${findQuestionBody(question)} })()`;
  const [r] = await send(t, [{ method: "Runtime.evaluate", params: { expression: expr, returnByValue: true, awaitPromise: true } }], 30_000);
  return r.result?.value ?? null;
}

/** answer.py --rewrite: 지금 답 + 지시 + 공고 + 포트폴리오로 다시 쓴다. 고친 답은 Q&A에 사용자 버전으로 남는다. */
function rewriteText(f: { label: string; value: string }, instruction: string, url: string): string {
  const dir = join(FILL_DIR, "pending");
  mkdirSync(dir, { recursive: true });
  const req = join(dir, "rewrite.json");
  writeFileSync(req, JSON.stringify({ question: f.label, current: f.value, instruction, url, company: url ? (() => { try { return new URL(url).host; } catch { return ""; } })() : "" }));
  const r = spawnSync("python3", [join(FILL_DIR, "answer.py"), "--rewrite", req], { cwd: FILL_DIR, encoding: "utf8", timeout: 300_000 });
  try { return JSON.parse(r.stdout).answer ?? ""; } catch { return ""; }
}

/** 사용자 Chrome 탭(Apple Events)에서 그 칸 하나만 고쳐 쓴다: 서술형 칸 위 버튼 줄(essay-bar)이 쓴다. */
export async function rewriteAnswerChrome(url: string, question: string, instruction: string): Promise<string> {
  const c = act(`${tr("서술형 고쳐 쓰기", "Rewrite answer")}: ${question.slice(0, 50)}`, { icon: "sf:pencil.line", details: [instruction] });
  const found = await ae.runAsync(url, findQuestionBody(question), undefined, "findq", 30_000);
  const f = found.ok ? (found.result as { label: string; value: string } | null) : null;
  if (!f) { c.fail(tr("그 질문 칸을 못 찾음", "Field not found")); return L(`그 질문 칸을 못 찾았어요: "${question.slice(0, 60)}"`, `I couldn't find that question: "${question.slice(0, 60)}"`); }
  const next = rewriteText(f, instruction, url);
  if (!next) { c.fail(tr("다시 쓰지 못함", "Could not rewrite")); return L("다시 쓰지 못했어요. 잠시 뒤 다시 해 주세요.", "I couldn't rewrite it. Please try again in a moment."); }
  const put = await ae.runAsync(url, `${POINTER_INSTALL}\n${engine()}\nreturn await run(${JSON.stringify({ ...profile({ [f.label]: next }), only: [f.label] })});`, undefined, "rewrite", 60_000);
  if (!put.ok) { c.fail(tr("칸에 넣지 못함", "Could not put it in"), [put.why]); return "다시 쓴 답을 칸에 넣지 못했어요."; }
  // 실제로 칸이 바뀌었는지 다시 읽어 확인한다 ("고쳤어요"라고 하고 그대로인 일이 없게)
  const after = await ae.runAsync(url, findQuestionBody(f.label), undefined, "findq", 30_000);
  const nowVal = String((after.ok && (after.result as any)?.value) || "");
  const key = (x: string) => x.replace(/\s+/g, " ").trim().slice(0, 60);
  if (key(nowVal) !== key(next)) { c.fail(tr("칸이 바뀌지 않음", "The field did not change")); return "다시 썼지만 칸이 바뀌지 않았어요."; }
  c.done(`${tr("고쳐 씀", "Rewritten")}: ${f.label.slice(0, 50)}`, [next.replace(/\s+/g, " ").slice(0, 200)]);
  return `${L("고쳐 썼어요", "Rewritten")} (${f.label.slice(0, 50)}):\n${next}`;
}

/** "이 질문 답을 이렇게 고쳐 써 줘": 지금 답 + 지시 + 공고 + 포트폴리오로 다시 쓰고 그 칸만 바꾼다. 고친 답은 Q&A에 사용자 버전으로 남는다. */
export async function rewriteAnswer(t: Target, question: string, instruction: string): Promise<string> {
  const f = await findQuestion(t, question);
  if (!f) return L(`그 질문 칸을 못 찾았어요: "${question.slice(0, 60)}"`, `I couldn't find that question: "${question.slice(0, 60)}"`);
  const url = await evaluate<string>(t, "location.href").catch(() => "");
  const next = rewriteText(f, instruction, url);
  if (!next) return L("다시 쓰지 못했어요. 잠시 뒤 다시 해 주세요.", "I couldn't rewrite it. Please try again in a moment.");
  await runFill(t, { ...profile({ [f.label]: next }), only: [f.label] });
  return `${L("고쳐 썼어요", "Rewritten")} (${f.label.slice(0, 50)}):\n${next}`;
}
