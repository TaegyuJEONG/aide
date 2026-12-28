// Fills in Greenhouse applications without AI (it does not look at the screen and guess).
//   The Greenhouse public API (boards-api.greenhouse.io ... ?questions=true) gives the questions, field names, types, required flags and options.
//   In the new form (job-boards.greenhouse.io), a box's id is the same as that field name (#first_name, #question_123).
//   → Values go into the set boxes with real keystrokes and real clicks, then are read back to verify. Submit is never pressed.
// Applicant information and reusable answers come from the applicant profile (~/.aide/projects/jobsearch/shared/profile.json, profile.ts):
//   { "profile": { "first_name", "last_name", "email", "phone", "country", "linkedin", "website" },
//     "answers": { "<question text in lowercase>": "<answer>" } }   // answers that are the same at every company, like visa and relocation
// Reference: career-ops modes/apply.md (stop before submitting, check required boxes, watch out for react-select)
import { L } from "./lang.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as mem from "./aide-memory.js";
import * as prof from "./profile.js";
import * as gate from "./memory-gate.js";
import { readResume } from "./judge.js";
import { activate, aidePoint, evaluate, send, setFiles, type Target } from "./cdp.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Field = { name: string; type: string; values?: { label: string; value: number | string }[] };
type Question = { label: string; required: boolean; fields: Field[] };
export type Job = { board: string; id: string; title: string; company: string; url: string; questions: Question[] };
type Applicant = { profile: Record<string, string>; answers: Record<string, string> };

export type Kind = "profile" | "resume" | "consent" | "knockout" | "choice" | "text";
export type Item = { field: string; label: string; required: boolean; kind: Kind; ftype: string; options: string[]; value?: string; source?: "profile" | "saved" | "given" };
export type FillReport = {
  job: Job;
  filled: { label: string; value: string }[];
  failed: { label: string; why: string }[];
  ask: Item[]; // required but there is no answer → ask the user
  consent: Item[]; // consent and terms: the user checks these themselves
  emptyRequired: string[]; // required boxes still empty at the final check
};

export function applicant(): Applicant {
  const d = prof.legacy();
  const a: Applicant = { profile: { ...d.profile }, answers: { ...d.answers } };
  // contact details missing from the profile are pulled once from the resume (the name is not guessed: it is asked)
  if (!a.profile.email || !a.profile.phone || !a.profile.linkedin) {
    const r = readResume();
    if (r.ok) {
      const email = r.text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0];
      const phone = r.text.match(/\+\d[\d\s().-]{7,}\d/)?.[0]?.replace(/\s+/g, " ");
      const linkedin = r.text.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w-]+\/?/i)?.[0];
      const found = { email, phone, linkedin };
      let changed = false;
      for (const [k, v] of Object.entries(found)) if (v && !a.profile[k]) (a.profile[k] = v), (changed = true);
      if (changed) prof.mergeIdentity(found);
    }
  }
  return a;
}
/** Saves an answer received from the user as a stored answer in the profile (reused for the same question). The facts that answer reveals are organized into the profile later. */
export function saveAnswers(answers: Record<string, string>) {
  if (Object.keys(answers).length) void gate.answered(answers);
}
export const key = (label: string) => label.toLowerCase().replace(/\s+/g, " ").trim();

/** Extracts the board name and the job posting number from the posting address. A form embedded in a company site (gh_jid=) needs board given separately. */
export function parseUrl(url: string, board?: string): { board: string; id: string } | null {
  const m = url.match(/(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_app\?for=)?([\w-]+)\/jobs\/(\d+)/);
  if (m) return { board: m[1], id: m[2] };
  const e = url.match(/greenhouse\.io\/embed\/job_app\?.*for=([\w-]+).*token=(\d+)/) ?? url.match(/[?&]for=([\w-]+).*[?&]token=(\d+)/);
  if (e) return { board: e[1], id: e[2] };
  const j = url.match(/[?&]gh_jid=(\d+)/);
  if (j && board) return { board, id: j[1] };
  return null;
}

export async function fetchJob(board: string, id: string): Promise<Job> {
  const r = await fetch(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${id}?questions=true`);
  if (!r.ok) throw new Error(`Couldn't find the job posting on Greenhouse (${r.status}).`);
  const j: any = await r.json();
  return {
    board,
    id,
    title: j.title ?? "",
    company: j.company_name ?? board,
    url: `https://job-boards.greenhouse.io/${board}/jobs/${id}`,
    questions: (j.questions ?? []).map((q: any) => ({ label: String(q.label ?? "").trim(), required: !!q.required, fields: q.fields ?? [] })),
  };
}

export const CONSENT = /true,? (and )?(complete|accurate|correct)|accurate and complete|truthful|information provided in this application|arbitrat|i agree|agreement|acknowledg|consent|certify|terms|privacy (policy|notice)|ai policy|attest/i;
export const KNOCKOUT = /visa|sponsor|authori[sz]ed to work|work authori|relocat|interviewed|previously (applied|worked)|in[- ]person|on[- ]?site|office|hybrid|notice period|salary|compensation|start (date|working)|earliest|clearance|located|based in|time ?zone/i;
const PROFILE: [RegExp, string][] = [
  [/^first_name$/, "first_name"],
  [/^last_name$/, "last_name"],
  [/^email$/, "email"],
  [/^phone$/, "phone"],
];

/** Decides what to fill in for each question. answers (the answers received from the user this time) come before stored answers and the profile. */
export function plan(job: Job, given: Record<string, string> = {}): Item[] {
  const me = applicant();
  const items: Item[] = [];
  for (const q of job.questions) {
    // only one file box for the resume (the paste textarea is skipped). For other questions, the first field.
    const f = q.fields.find((x) => x.type === "input_file") ?? q.fields[0];
    if (!f) continue;
    const options = (f.values ?? []).map((v) => String(v.label));
    const prof = PROFILE.find(([re]) => re.test(f.name))?.[1] ?? (/linkedin/i.test(q.label) ? "linkedin" : /^(website|portfolio|personal (site|website))\b/i.test(q.label) ? "website" : undefined);
    let kind: Kind;
    if (f.type === "input_file") kind = /resume|cv/i.test(q.label + f.name) ? "resume" : "text";
    else if (prof) kind = "profile";
    else if (CONSENT.test(q.label)) kind = "consent";
    else if (KNOCKOUT.test(q.label)) kind = "knockout";
    else if (options.length) kind = "choice";
    else kind = "text";
    const it: Item = { field: f.name, label: q.label, required: q.required, kind, ftype: f.type, options };
    const g = given[f.name] ?? given[q.label];
    if (g != null && g !== "") Object.assign(it, { value: String(g), source: "given" });
    else if (prof && me.profile[prof]) Object.assign(it, { value: me.profile[prof], source: "profile" });
    else if (kind !== "consent" && kind !== "text" && me.answers[key(q.label)]) Object.assign(it, { value: me.answers[key(q.label)], source: "saved" });
    // an option answer is matched to the exact option text (matching only the first letters could select a different item)
    if (it.value && options.length) {
      const exact = options.find((o) => o.toLowerCase() === it.value!.toLowerCase()) ?? options.find((o) => o.toLowerCase().startsWith(it.value!.toLowerCase()));
      if (exact) it.value = exact;
      else delete it.value, delete it.source;
    }
    items.push(it);
  }
  return items;
}

/** Saves those answers from the user that are the same at every company (visa, relocation, etc.) for use in the next application. */
function remember(items: Item[]) {
  const given: Record<string, string> = {};
  for (const it of items) if (it.source === "given" && (it.kind === "knockout" || it.kind === "choice") && it.value) given[key(it.label)] = it.value;
  saveAnswers(given);
}

const BY_ID = (id: string) => `document.getElementById(${JSON.stringify(id)})`;

const key1 = (k: "ArrowDown" | "Enter") => {
  const base = k === "Enter" ? { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 } : { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 };
  return [
    { method: "Input.dispatchKeyEvent", params: { type: "rawKeyDown", ...base, ...(k === "Enter" ? { text: "\r" } : {}) } },
    { method: "Input.dispatchKeyEvent", params: { type: "keyUp", ...base } },
  ];
};

/** Moves the box to the center of the screen (instantly, without smooth scrolling), points at it with the pointer, then focuses it by code.
 *  A coordinate click during scrolling hits the neighboring box (the last name went into the email box). */
export async function focusField(t: Target, el: string): Promise<boolean> {
  const ok = await evaluate<boolean>(t, `(() => { const e = ${el}; if (!e) return false; e.scrollIntoView({ block: "center", behavior: "instant" }); return true; })()`);
  if (!ok) return false;
  await aidePoint(t, el).catch(() => {});
  return evaluate<boolean>(t, `(() => { const e = ${el}; e.focus(); if (e.select) e.select(); return document.activeElement === e; })()`);
}

async function fillText(t: Target, id: string, text: string): Promise<string | null> {
  const el = BY_ID(id);
  if (!(await focusField(t, el))) return "Couldn't find the field";
  // inserted over the selected text with a real input event (React receives it). Typing key by key makes '.'(46) read as the Delete key.
  await send(t, [{ method: "Input.insertText", params: { text } }]);
  await wait(150);
  const got = await evaluate<string>(t, `(() => { const e = ${el}; return e ? String(e.value ?? '') : ''; })()`);
  if (got.trim() !== text.trim()) return `The entered value didn't stick (now: ${JSON.stringify(got.slice(0, 40))})`;
  return null;
}

/** react-select: focus the box, type the option text to narrow the list, then go ↓ to the matching item and press Enter. The chosen value is read back to verify. */
async function fillSelect(t: Target, id: string, label: string): Promise<string | null> {
  const input = BY_ID(id);
  const cur = () => evaluate<string>(t, `(() => { const c = (${input})?.closest('.select-shell, .select__container'); const v = c?.querySelector('[class*="single-value"], [class*="multi-value__label"]'); return v ? v.innerText.trim() : ''; })()`);
  if ((await cur()).toLowerCase() === label.toLowerCase()) return null;
  if (!(await focusField(t, input))) return "Couldn't find the dropdown field";
  await send(t, key1("ArrowDown")); // inserting text alone does not open the list: open it with ↓ first
  await wait(250);
  await send(t, [{ method: "Input.insertText", params: { text: label.length > 40 ? label.slice(0, 40) : label } }]);
  await wait(600);
  // the identical text first, otherwise an item starting with that text (the country box appends a number, as in "Germany +49")
  const L = JSON.stringify(label.toLowerCase());
  const idx = await evaluate<number>(t, `(() => { const os = [...document.querySelectorAll('[id^="react-select-${id}-option"]')].map(o => o.innerText.trim().toLowerCase()); let i = os.indexOf(${L}); if (i < 0) i = os.findIndex(o => o.startsWith(${L})); return i; })()`);
  if (idx < 0) return "No matching option in the list";
  const chosen = await evaluate<string>(t, `(document.querySelectorAll('[id^="react-select-${id}-option"]')[${idx}]?.innerText || '').trim()`);
  // when the list opens, the focus is on the first item
  const calls = [];
  for (let i = 0; i < idx; i++) calls.push(...key1("ArrowDown"));
  calls.push(...key1("Enter"));
  await send(t, calls);
  await wait(300);
  const got = await cur();
  // after selection the country box shows only a number like "+49": it is correct if the chosen item's text contains that value
  if (!got || !(got.toLowerCase().startsWith(label.toLowerCase()) || chosen.replace(/\s+/g, "").endsWith(got.replace(/\s+/g, "")))) return `The option wasn't selected (now: ${JSON.stringify(got)})`;
  return null;
}

/** The ordinary <select> of the old form (boards.greenhouse.io). */
async function fillNativeSelect(t: Target, id: string, label: string): Promise<string | null> {
  const ok = await evaluate<boolean>(
    t,
    `(() => { const s = ${BY_ID(id)}; if (!s || s.tagName !== 'SELECT') return false; const o = [...s.options].find(o => o.text.trim().toLowerCase() === ${JSON.stringify(label.toLowerCase())}); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`,
  );
  return ok ? null : "Couldn't find the option";
}

/** Final check: goes through all required boxes on the screen and returns the empty ones (career-ops 7b). */
export async function emptyRequired(t: Target): Promise<string[]> {
  return evaluate<string[]>(
    t,
    `(() => { const out = []; for (const e of document.querySelectorAll('[aria-required="true"], input[required]:not([tabindex="-1"]), textarea[required], select[required]')) {
        if (e.type === 'hidden') continue;
        let filled;
        if (e.getAttribute('role') === 'combobox') { const c = e.closest('.select-shell, .select__container'); filled = !!c?.querySelector('[class*="single-value"], [class*="multi-value__label"]'); }
        else if (e.getAttribute('role') === 'group') filled = !e.querySelector('input[type=file]') || /\\.(pdf|docx?|txt|rtf)\\b/i.test(e.innerText || '');
        else if (e.type === 'checkbox' || e.type === 'radio') filled = !!document.querySelector('input[name="' + e.name + '"]:checked');
        else filled = String(e.value ?? '').trim() !== '';
        if (!filled) { const lab = (e.getAttribute('aria-labelledby') && document.getElementById(e.getAttribute('aria-labelledby'))?.innerText) || e.getAttribute('aria-label') || e.id; out.push(String(lab).trim().slice(0, 80)); }
      }
      return [...new Set(out)]; })()`,
  );
}

/** Box order from top to bottom on the screen (the API order differs from the screen order). The resume box is located by the upload-label-<field> group. */
async function screenOrder(t: Target): Promise<string[]> {
  return evaluate<string[]>(
    t,
    `(() => { const out = []; for (const e of document.querySelectorAll('input[id], textarea[id], select[id], [role=group][aria-labelledby^="upload-label-"]')) {
        const id = e.getAttribute('role') === 'group' ? e.getAttribute('aria-labelledby').replace('upload-label-', '') : e.id;
        if (id && !out.includes(id)) out.push(id); }
      return out; })()`,
  );
}

/** Box state: whether it is filled, and whether it has a red error (aria-invalid or the #<id>-error text). */
async function fieldState(t: Target, id: string): Promise<{ filled: boolean; error: string }> {
  return evaluate(
    t,
    `(() => { const id = ${JSON.stringify(id)}; const e = document.getElementById(id);
      const grp = document.querySelector('[aria-labelledby="upload-label-' + id + '"]');
      let filled = false;
      if (grp && (!e || e.type === 'file')) filled = !grp.querySelector('input[type=file]') || /\\.(pdf|docx?|txt|rtf)\\b/i.test(grp.innerText || '');
      else if (e && e.getAttribute('role') === 'combobox') { const c = e.closest('.select-shell, .select__container'); filled = !!c?.querySelector('[class*="single-value"], [class*="multi-value__label"]'); }
      else if (e && e.tagName === 'SELECT') filled = !!e.value;
      else if (e) filled = String(e.value ?? '').trim() !== '';
      const errEl = document.getElementById(id + '-error');
      const error = ((errEl && errEl.innerText) || (e && e.getAttribute('aria-invalid') === 'true' ? 'invalid' : '')).trim();
      return { filled, error }; })()`,
  );
}

export type Step = {
  job: Job;
  filled: { label: string; value: string }[]; // boxes filled this time (screen order)
  next?: { field: string; label: string; kind: Kind | "error"; options: string[]; why: string }; // the one box where it stopped
  done: boolean; // reached the end and all required boxes are filled
  emptyRequired: string[];
};

/** Fills one box at a time from the top of the screen. On meeting a required box with an unknown answer, a consent box or a box with a red error, it stops there and returns only that one.
 *  When the user answers, put it in answers and call again (already filled boxes are skipped). Submit is not pressed. */
export async function fill(t: Target, job: Job, given: Record<string, string>, resume?: string): Promise<Step> {
  const step: Step = { job, filled: [], done: false, emptyRequired: [] };
  let ready = false;
  for (let i = 0; i < 40 && !ready; i++) {
    ready = await evaluate<boolean>(t, `!!document.getElementById('first_name') || !!document.getElementById('email')`).catch(() => false);
    if (!ready) await wait(250);
  }
  if (!ready) {
    step.next = { field: "", label: L("지원서", "Application"), kind: "error", options: [], why: L("지원서 칸이 안 보여요 (Apply 버튼을 먼저 누르거나 페이지가 다 열리길 기다려야 해요)", "No application fields are showing (press Apply first, or wait for the page to finish loading)") };
    return step;
  }
  await activate(t).catch(() => {}); // fill in where it can be seen (a tab in the background cannot receive keystrokes)
  await wait(400);
  const native = await evaluate<boolean>(t, `!document.querySelector('.select__control') && !!document.querySelector('select')`).catch(() => false);
  const me = applicant();
  const items = plan(job, given);
  const byField = new Map(items.map((i) => [i.field, i]));
  // the country box next to the phone number: not among the API questions
  const countryValue = given.country ?? me.profile.country;
  byField.set("country", { field: "country", label: "Country (phone)", required: true, kind: "profile", ftype: "select", options: [], value: countryValue, source: countryValue ? "profile" : undefined });

  const stop = (it: Item, kind: Step["next"] extends infer N ? (N extends { kind: infer K } ? K : never) : never, why: string) => {
    step.next = { field: it.field, label: it.label, kind, options: it.options, why };
    remember(items);
    return step;
  };

  for (const id of await screenOrder(t)) {
    const it = byField.get(id);
    if (!it) continue; // boxes that are not API questions, such as EEOC
    const st = await fieldState(t, id);
    if (st.filled && !st.error) continue; // already filled: do not type again (values a person corrected are also left as they are)

    if (it.kind === "resume") {
      if (st.filled) continue;
      if (!resume || !existsSync(resume)) return stop(it, "resume", "이력서 파일 위치를 몰라요");
      const ok = await setFiles(t, `document.getElementById(${JSON.stringify(it.field)})`, [resume]);
      await wait(1500);
      if (!ok || !(await fieldState(t, id)).filled) return stop(it, "error", "이력서를 못 올렸어요");
      step.filled.push({ label: it.label, value: resume.split("/").pop()! });
      continue;
    }
    if (it.kind === "consent" && it.source !== "given") {
      if (!it.required) continue;
      return stop(it, "consent", "동의·약관 칸이에요. 사용자가 직접 읽고 고르거나, 고를 답을 말해 줘야 해요");
    }
    if (!it.value) {
      if (!it.required) continue; // unknown optional items are skipped
      return stop(it, it.kind, it.kind === "text" ? "I don't know the answer (draft one from the resume and your judgment, show it, and get confirmation)" : "I don't know the answer");
    }
    let why: string | null;
    if (id === "country" || it.options.length) why = native ? await fillNativeSelect(t, id, it.value) : await fillSelect(t, id, it.value);
    else why = await fillText(t, id, it.value);
    await wait(200);
    const after = await fieldState(t, id);
    if (why) return stop(it, "error", `${it.value} → ${why}`);
    if (after.error) return stop(it, "error", `넣었는데 빨간 오류가 났어요: ${after.error}`);
    step.filled.push({ label: it.label, value: it.value });
  }

  remember(items);
  step.emptyRequired = await emptyRequired(t);
  step.done = step.emptyRequired.length === 0;
  return step;
}

/** A summary that is easy for Aide to say aloud. Only one question at a time. Company and question text stay as in the original. */
export function summary(r: Step): string {
  const lines = [`${r.job.company} — ${r.job.title}`];
  if (r.filled.length) lines.push(`Fields filled this time (in screen order): ${r.filled.map((f) => `${f.label}=${f.value.length > 30 ? f.value.slice(0, 30) + "…" : f.value}`).join(", ")}`);
  if (r.next) {
    lines.push(`One field it stopped at: ${r.next.field ? `${r.next.field} ` : ""}"${r.next.label}" [${r.next.kind}] — ${r.next.why}${r.next.options.length ? `\nOptions: ${r.next.options.map((o) => JSON.stringify(o)).join(", ")}` : ""}`);
    lines.push("Ask the user about only this one field, put the answer into answers as {field: answer}, and call greenhouse_fill again (it continues filling from the next field). Don't ask about several at once.");
  } else if (r.done) lines.push("All the required fields are filled. The user checks and presses Submit themselves.");
  else if (r.emptyRequired.length) lines.push(`Reached the end, but some required fields are still empty: ${r.emptyRequired.map((x) => JSON.stringify(x)).join(", ")}`);
  lines.push("Submit was not pressed.");
  return lines.join("\n");
}
