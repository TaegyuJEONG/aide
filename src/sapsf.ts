// SAP SuccessFactors application (career*.sapsf.com): fill one field at a time from the top of the screen, and stop at an unknown required field to ask only about that one.
//   - Fields: ids are "53:_txtFld" (text), "107:_input" (list selection), "213:_txtArea" (long text). Labels are aria-label/label[for], required is aria-required.
//   - A list field only narrows its list when the characters are typed as keystrokes (pasting is ignored) → click the matching one among the candidates that appear.
//   - Resume: the "Upload a CV" field. Automatic upload fails with an error on the SAP side, so it is left for the user to upload directly.
//   - Sources of answers: what the user just answered (only for the field it stopped at) → saved answers → resume. If it is in neither the resume nor the saved answers, ask. Don't make things up.
//   - The final "Apply" button (submit) is not pressed.
import { L } from "./lang.mjs";
import { readResume } from "./judge.js";
import { POINTER_INSTALL, activate, evaluate, send, trustedClick, trustedType, type Target } from "./cdp.js";
import { applicant, saveAnswers, key, CONSENT, KNOCKOUT, focusField } from "./greenhouse.js";
import * as prof from "./profile.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BY_ID = (id: string) => `document.getElementById(${JSON.stringify(id)})`;

export const isSapsf = (url: string) => /\.sapsf\.(com|eu|cn)\//.test(url) || /successfactors\.(com|eu)\//.test(url);

type Field = { id: string; label: string; required: boolean; kind: "text" | "pick" | "area"; value: string; error: string };
export type Ask = { field: string; label: string; why: string; options?: string[] };
export type Step = { title: string; filled: { label: string; value: string; source: string }[]; skipped: string[]; next?: Ask; resumeMissing: boolean; resumeErr?: string; done: boolean; ignored: string[] };

// The fields on the current screen (in screen order)
async function fields(t: Target): Promise<Field[]> {
  return JSON.parse(
    await evaluate<string>(
      t,
      `(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const out = [];
    for (const e of document.querySelectorAll('input[id$=":_txtFld"], input[id$=":_input"], textarea[id$=":_txtArea"]')) {
      if (!vis(e)) continue;
      const lab = (e.id && document.querySelector('label[for="' + CSS.escape(e.id) + '"]')?.innerText) || e.getAttribute('aria-label') || e.title || '';
      const kind = e.id.endsWith('_input') ? 'pick' : e.tagName === 'TEXTAREA' ? 'area' : 'text';
      let value = String(e.value || '').trim();
      if (kind === 'pick' && (value === e.placeholder || value === 'No Selection' || value === (e.getAttribute('aria-label') || ''))) value = '';
      let p = e; for (let i = 0; i < 6 && p && !p.querySelector('.rcmValidationMsgArea'); i++) p = p.parentElement;
      const msg = p?.querySelector('.rcmValidationMsgArea')?.innerText?.trim() || '';
      out.push({ id: e.id, label: lab.replace(/\\*/g, '').replace(/\\s+/g, ' ').trim(), required: e.getAttribute('aria-required') === 'true', kind, value, error: e.getAttribute('aria-invalid') === 'true' ? msg : '' });
    }
    return JSON.stringify(out);
  })()`,
    ),
  );
}

const CV_WRAP = `[...document.querySelectorAll('.attachWrapper')].find((w) => /upload a cv|resume|curriculum/i.test(w.innerText))`;

/** Put a file into a file field. Putting it in already fires change once: if change is sent again, SAP uploads twice and shows "Error Encountered while uploading". */
async function setFileOnce(t: Target, el: string, path: string): Promise<boolean> {
  return new Promise((res) => {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const timer = setTimeout(() => (ws.close(), res(false)), 10_000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: el } }));
    ws.onmessage = (m) => {
      const r = JSON.parse(String(m.data));
      if (r.id === 1) {
        const objectId = r.result?.result?.objectId;
        if (!objectId) return clearTimeout(timer), ws.close(), res(false);
        ws.send(JSON.stringify({ id: 2, method: "DOM.setFileInputFiles", params: { files: [path], objectId } }));
      } else if (r.id === 2) clearTimeout(timer), ws.close(), res(!r.error);
    };
    ws.onerror = () => (clearTimeout(timer), res(false));
  });
}

/** If the resume field is empty, press + to open the window, put in the file, then wait until the file name appears in the field. */
async function uploadResume(t: Target, path: string): Promise<string | null> {
  const has = () => evaluate<boolean>(t, `(() => { const w = ${CV_WRAP}; return !!w && /download document/i.test(w.innerText); })()`).catch(() => false);
  if (await has()) return null;
  const icon = await evaluate<string>(t, `(async () => { ${POINTER_INSTALL} const w = ${CV_WRAP}; const i = w?.querySelector('.addAttachments'); if (!i) return ''; i.scrollIntoView({ block: 'center', behavior: 'instant' }); await window.__aidePoint(i); i.click(); return i.id; })()`);
  if (!icon) return "Couldn't find the resume field";
  let input = "";
  for (let i = 0; i < 15 && !input; i++) {
    await wait(200);
    input = await evaluate<string>(t, `[...document.querySelectorAll('input[type=file]')].map((x) => x.id).pop() || ''`);
  }
  if (!input) return "The file picker didn't open";
  if (!(await setFileOnce(t, BY_ID(input), path))) return "Couldn't add the file";
  for (let i = 0; i < 30; i++) {
    await wait(300);
    if (await has()) return null;
    const err = await evaluate<string>(t, `(() => { const w = ${CV_WRAP}; return w?.querySelector('.rcmValidationMsgArea')?.innerText?.trim() || ''; })()`);
    if (/error/i.test(err)) return err;
  }
  return "Couldn't confirm that it uploaded";
}

async function resumeMissing(t: Target): Promise<boolean> {
  return evaluate<boolean>(
    t,
    `(() => { const s = [...document.querySelectorAll('.attachSuccessIcon')]; const lab = [...document.querySelectorAll('.attachmentLabel.invalidInput')]; return lab.length > 0 && !s.some((x) => !x.className.includes('displayNone')); })()`,
  ).catch(() => false);
}

/** Values that can be known directly from the resume (only those whose basis is in the resume). */
function fromResume(): Record<string, string> {
  const r = readResume();
  if (!r.ok) return {};
  const out: Record<string, string> = {};
  const lines = r.text.split("\n").map((l) => l.trim());
  const loc = lines.slice(0, 4).join(" ").match(/([A-Z][\w-]+),\s*([A-Z][A-Za-z ]+?)\s*·/);
  if (loc) out.country = loc[2].trim();
  // First experience line: "Software Engineer · Acme Corp | Jan 2020–Present"
  const job = lines.find((l) => /^[^·|]{2,60} · [^|]{2,60} \|/.test(l));
  if (job) {
    const m = job.match(/^(.+?) · (.+?) \|/)!;
    out.title = m[1].trim();
    out.company = m[2].trim();
  }
  return out;
}

/** Label → value and source. null if unknown (ask). */
function valueFor(f: Field, page: Record<string, string>, given: Record<string, string>): { value: string; source: string } | null {
  const me = applicant();
  const res = fromResume();
  const L = f.label.toLowerCase();
  const g = given[f.id] ?? given[f.label] ?? given[key(f.label)];
  if (g) return { value: g, source: "user" };
  const saved = me.answers[key(f.label)];
  if (saved) return { value: saved, source: "saved answer" };
  const p = me.profile;
  const phone = String(p.phone || "");
  const code = phone.match(/^\+(\d{1,3})/)?.[1];
  if (/^email/.test(L) && p.email) return { value: p.email, source: "profile" };
  if (/^first name/.test(L) && p.first_name) return { value: p.first_name, source: "profile" };
  if (/^last name/.test(L) && p.last_name) return { value: p.last_name, source: "profile" };
  if (/^preferred name/.test(L)) {
    const first = p.first_name || page["first name"];
    if (first) return { value: first, source: "name field" };
  }
  if (/^country$|country of residence/.test(L) && (p.country || res.country)) return { value: p.country || res.country, source: p.country ? "profile" : "resume" };
  if (/primary contact country|country\/region code/.test(L) && /primary/.test(L) && code) return { value: `+${code}`, source: "resume phone" };
  if (/primary contact number|^phone|mobile/.test(L) && phone) return { value: phone.replace(/^\+\d{1,3}\s*/, "").replace(/\s+/g, ""), source: "resume phone" };
  if (/^current company|most recent (employer|company)/.test(L) && res.company) return { value: res.company, source: "resume" };
  if (/^current job title|most recent (job )?title/.test(L) && res.title) return { value: res.title, source: "resume" };
  return null;
}

/** List field: type with keystrokes to narrow it and click the matching candidate. Read the selected value again to confirm. */
export async function fillPick(t: Target, id: string, want: string): Promise<{ err?: string; options?: string[] }> {
  const el = BY_ID(id);
  if (!(await focusField(t, el))) return { err: "Couldn't find the field" };
  await evaluate(t, `(async () => { ${POINTER_INSTALL} const e = ${el}; e.value = ''; await window.__aidePoint(e); e.click(); })()`);
  await wait(300);
  // Search term: if there is a symbol, as in '+1', digits only; if long, as in 'Bolivia (Plurinational State of)', the 20 characters before the comma or parenthesis
  const q = /^\+\d+$/.test(want) ? want.slice(1) : want.split(/[,(]/)[0].trim().slice(0, 20);
  await trustedType(t, q.replace(/[^A-Za-z0-9 ]/g, " ").trim());
  await wait(1300);
  const opts = JSON.parse(
    await evaluate<string>(t, `(() => { const e = ${el}; const l = document.getElementById(e.getAttribute('aria-controls')); if (!l) return '[]'; return JSON.stringify([...l.querySelectorAll('[role=option]')].map((o) => ({ id: o.id, text: o.innerText.trim() })).filter((o) => o.text && o.text !== 'No Selection')); })()`),
  ) as { id: string; text: string }[];
  const w = want.toLowerCase();
  const pick =
    opts.find((o) => o.text.toLowerCase() === w) ??
    (/^\+\d+$/.test(want) ? opts.find((o) => new RegExp(`\\+\\s*${want.slice(1)}\\b|\\(${want.slice(1)}\\)|\\b${want.slice(1)}$`).test(o.text)) : undefined) ??
    undefined; // Don't pick something similar: picking whatever contains "Guinea" would catch Equatorial Guinea or Guinea-Bissau first
  if (!pick) {
    await send(t, [{ method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 } }, { method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 } }]);
    await evaluate(t, `(() => { const e = ${el}; e.value = ''; })()`);
    return { err: opts.length ? `No option exactly matches "${want}"` : "The options did not appear", options: opts.slice(0, 12).map((o) => o.text) };
  }
  if (!(await trustedClick(t, BY_ID(pick.id)).catch(() => false))) await evaluate(t, `(async () => { ${POINTER_INSTALL} const e = ${BY_ID(pick.id)}; if (e) { await window.__aidePoint(e); e.click(); } })()`);
  await wait(500);
  const got = await evaluate<string>(t, `String(${el}?.value ?? '')`);
  if (got.trim() !== pick.text) return { err: `The selected value didn't stick (now: ${JSON.stringify(got.slice(0, 40))})` };
  return {};
}

async function fillText(t: Target, id: string, text: string): Promise<string | null> {
  const el = BY_ID(id);
  if (!(await focusField(t, el))) return "Couldn't find the field";
  await send(t, [{ method: "Input.insertText", params: { text } }]);
  await wait(120);
  await evaluate(t, `(() => { const e = ${el}; e.dispatchEvent(new Event('change', { bubbles: true })); e.blur(); })()`);
  await wait(200);
  const got = await evaluate<string>(t, `String(${el}?.value ?? '')`);
  return got.trim() === text.trim() ? null : `The entered value didn't stick (now: ${JSON.stringify(got.slice(0, 40))})`;
}

// The field asked about last: on the next call, accept only the answer for this field (so that answers for other fields can't be made up and put in)
let asked: { field: string; label: string } | null = null;

/** Fill from the top of the screen and stop at an unknown required field (or an error). given is used only for the answer to the field just asked about. */
export async function fill(t: Target, givenIn: Record<string, string> = {}, resume?: string): Promise<Step> {
  await activate(t).catch(() => {});
  // The top of the screen is My Documents: upload the resume first
  let resumeErr: string | null = null;
  if (resume) resumeErr = await uploadResume(t, resume).catch((e) => String(e?.message ?? e));
  const ignored: string[] = [];
  const given: Record<string, string> = {};
  for (const [k, v] of Object.entries(givenIn)) {
    if (asked && (k === asked.field || key(k) === key(asked.label))) given[asked.field] = v;
    else ignored.push(k);
  }
  const title = await evaluate<string>(t, `(document.querySelector('h1,h2,.jobTitle')?.innerText || document.title || '').trim().slice(0, 120)`).catch(() => "");
  const step: Step = { title, filled: [], skipped: [], resumeMissing: false, done: false, ignored };
  const all = await fields(t);
  const page: Record<string, string> = {};
  for (const f of all) if (f.value) page[f.label.toLowerCase().replace(/\s*\(.*\)$/, "")] = f.value;
  for (const f0 of all) {
    const [f] = (await fields(t)).filter((x) => x.id === f0.id);
    if (!f) continue;
    if (f.value && !f.error) continue; // Fields already filled (including ones the user corrected) are not left
    const v = valueFor(f, page, given);
    if (!v) {
      if (!f.required) {
        step.skipped.push(f.label);
        continue;
      }
      const why = CONSENT.test(f.label) ? L("동의 칸이라 직접 골라 주셔야 해요", "This is a consent box, so you need to choose it yourself") : KNOCKOUT.test(f.label) ? "Requirements differ by company, so you need to answer this yourself" : "It isn't in your resume or saved answers";
      asked = { field: f.id, label: f.label };
      step.next = { field: f.id, label: f.label, why };
      break;
    }
    if (CONSENT.test(f.label) && v.source !== "사용자") {
      asked = { field: f.id, label: f.label };
      step.next = { field: f.id, label: f.label, why: L("동의 칸이라 직접 골라 주셔야 해요", "This is a consent box, so you need to choose it yourself") };
      break;
    }
    let err: string | null | undefined;
    let options: string[] | undefined;
    if (f.kind === "pick") ({ err, options } = await fillPick(t, f.id, v.value));
    else err = await fillText(t, f.id, v.value);
    const after = (await fields(t)).find((x) => x.id === f.id);
    if (err || after?.error) {
      asked = { field: f.id, label: f.label };
      step.next = { field: f.id, label: f.label, why: L(`"${v.value}"(${v.source})를 넣지 못했어요: ${err || after?.error}`, `Could not enter "${v.value}" (${v.source}): ${err || after?.error}`), options };
      break;
    }
    step.filled.push({ label: f.label, value: v.value, source: v.source });
    // Among the user's answers, save those to questions that are the same at every company and use them next time (profile items such as name and contact go to the profile)
    if (v.source === "사용자") {
      const L = f.label.toLowerCase();
      if (/^first name/.test(L)) prof.mergeIdentity({ first_name: v.value });
      else if (/^last name/.test(L)) prof.mergeIdentity({ last_name: v.value });
      else saveAnswers({ [key(f.label)]: v.value });
    }
  }
  if (!step.next) asked = null;
  step.resumeMissing = await resumeMissing(t);
  step.resumeErr = resumeErr ?? undefined;
  step.done = !step.next;
  return step;
}

export function summary(s: Step): string {
  const out = [s.title ? `SAP SuccessFactors application: ${s.title}` : "SAP SuccessFactors application"];
  if (s.filled.length) out.push(`Fields filled this time (screen order, source): ${s.filled.map((f) => `${f.label}=${f.value.slice(0, 40)} (${f.source})`).join(", ")}`);
  if (s.ignored.length) out.push(`Ignored answers: ${s.ignored.join(", ")} — only the answer for the field that was asked about is accepted. Don't put in anything that isn't an answer you got directly from the user.`);
  if (s.next) {
    out.push(`Stopped at one field: ${s.next.field} "${s.next.label}" — ${s.next.why}${s.next.options?.length ? `\nExample options: ${s.next.options.join(" / ")}` : ""}`);
    out.push(`Ask the user about this one field only, then call sapsf_fill again with the user's answer in answers as {"${s.next.field}": answer}. Don't guess and fill in answers that aren't in the resume.`);
  } else out.push("All the required fields on the screen are filled.");
  if (s.resumeMissing) out.push(`The resume (Upload a CV) is still empty${s.resumeErr ? `: ${s.resumeErr}` : ""}.`);
  if (s.skipped.length) out.push(`Optional fields left blank: ${s.skipped.slice(0, 8).join(", ")}`);
  out.push("The final Apply (submit) button was not pressed.");
  return out.join("\n");
}
