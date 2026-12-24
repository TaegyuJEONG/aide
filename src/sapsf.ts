// SAP SuccessFactors 지원서 (career*.sapsf.com): 화면 위에서부터 한 칸씩 채우고, 모르는 필수 칸에서 멈춰 그 칸 하나만 묻는다.
//   - 칸: id가 "53:_txtFld"(글), "107:_input"(목록 고르기), "213:_txtArea"(긴 글). 이름표는 aria-label/label[for], 필수는 aria-required.
//   - 목록 칸은 글자를 키로 쳐야 목록이 좁혀진다 (붙여넣기는 무시됨) → 뜬 후보 중 맞는 것을 누른다.
//   - 이력서: "Upload a CV" 칸. 자동 업로드는 SAP 쪽에서 오류가 나서, 사용자가 직접 올리도록 남긴다.
//   - 답의 출처: 사용자가 방금 답한 것(멈춘 칸만) → 저장된 답 → 이력서. 이력서·저장에 없으면 묻는다. 지어내지 않는다.
//   - 마지막 "Apply" 버튼(제출)은 누르지 않는다.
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

// 지금 화면의 칸들 (화면 순서)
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

/** 파일 칸에 파일을 넣는다. 넣기 자체가 change를 한 번 일으킨다: change를 또 보내면 SAP가 두 번 올리다 "Error Encountered while uploading"을 띄운다. */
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

/** 이력서 칸이 비어 있으면 + 를 눌러 창을 열고 파일을 넣은 뒤, 칸에 파일 이름이 뜰 때까지 기다린다. */
async function uploadResume(t: Target, path: string): Promise<string | null> {
  const has = () => evaluate<boolean>(t, `(() => { const w = ${CV_WRAP}; return !!w && /download document/i.test(w.innerText); })()`).catch(() => false);
  if (await has()) return null;
  const icon = await evaluate<string>(t, `(async () => { ${POINTER_INSTALL} const w = ${CV_WRAP}; const i = w?.querySelector('.addAttachments'); if (!i) return ''; i.scrollIntoView({ block: 'center', behavior: 'instant' }); await window.__aidePoint(i); i.click(); return i.id; })()`);
  if (!icon) return "이력서 칸을 못 찾았어요";
  let input = "";
  for (let i = 0; i < 15 && !input; i++) {
    await wait(200);
    input = await evaluate<string>(t, `[...document.querySelectorAll('input[type=file]')].map((x) => x.id).pop() || ''`);
  }
  if (!input) return "파일 고르는 창이 안 열렸어요";
  if (!(await setFileOnce(t, BY_ID(input), path))) return "파일을 넣지 못했어요";
  for (let i = 0; i < 30; i++) {
    await wait(300);
    if (await has()) return null;
    const err = await evaluate<string>(t, `(() => { const w = ${CV_WRAP}; return w?.querySelector('.rcmValidationMsgArea')?.innerText?.trim() || ''; })()`);
    if (/error/i.test(err)) return err;
  }
  return "올라갔는지 확인이 안 돼요";
}

async function resumeMissing(t: Target): Promise<boolean> {
  return evaluate<boolean>(
    t,
    `(() => { const s = [...document.querySelectorAll('.attachSuccessIcon')]; const lab = [...document.querySelectorAll('.attachmentLabel.invalidInput')]; return lab.length > 0 && !s.some((x) => !x.className.includes('displayNone')); })()`,
  ).catch(() => false);
}

/** 이력서에서 바로 알 수 있는 값 (근거가 이력서에 있는 것만). */
function fromResume(): Record<string, string> {
  const r = readResume();
  if (!r.ok) return {};
  const out: Record<string, string> = {};
  const lines = r.text.split("\n").map((l) => l.trim());
  const loc = lines.slice(0, 4).join(" ").match(/([A-Z][\w-]+),\s*([A-Z][A-Za-z ]+?)\s*·/);
  if (loc) out.country = loc[2].trim();
  // 첫 경력 줄: "Software Engineer · Acme Corp | Jan 2020–Present"
  const job = lines.find((l) => /^[^·|]{2,60} · [^|]{2,60} \|/.test(l));
  if (job) {
    const m = job.match(/^(.+?) · (.+?) \|/)!;
    out.title = m[1].trim();
    out.company = m[2].trim();
  }
  return out;
}

/** 라벨 → 값과 출처. 모르면 null (묻는다). */
function valueFor(f: Field, page: Record<string, string>, given: Record<string, string>): { value: string; source: string } | null {
  const me = applicant();
  const res = fromResume();
  const L = f.label.toLowerCase();
  const g = given[f.id] ?? given[f.label] ?? given[key(f.label)];
  if (g) return { value: g, source: "사용자" };
  const saved = me.answers[key(f.label)];
  if (saved) return { value: saved, source: "저장된 답" };
  const p = me.profile;
  const phone = String(p.phone || "");
  const code = phone.match(/^\+(\d{1,3})/)?.[1];
  if (/^email/.test(L) && p.email) return { value: p.email, source: "프로필" };
  if (/^first name/.test(L) && p.first_name) return { value: p.first_name, source: "프로필" };
  if (/^last name/.test(L) && p.last_name) return { value: p.last_name, source: "프로필" };
  if (/^preferred name/.test(L)) {
    const first = p.first_name || page["first name"];
    if (first) return { value: first, source: "이름 칸" };
  }
  if (/^country$|country of residence/.test(L) && (p.country || res.country)) return { value: p.country || res.country, source: p.country ? "프로필" : "이력서" };
  if (/primary contact country|country\/region code/.test(L) && /primary/.test(L) && code) return { value: `+${code}`, source: "이력서 전화" };
  if (/primary contact number|^phone|mobile/.test(L) && phone) return { value: phone.replace(/^\+\d{1,3}\s*/, "").replace(/\s+/g, ""), source: "이력서 전화" };
  if (/^current company|most recent (employer|company)/.test(L) && res.company) return { value: res.company, source: "이력서" };
  if (/^current job title|most recent (job )?title/.test(L) && res.title) return { value: res.title, source: "이력서" };
  return null;
}

/** 목록 칸: 키로 쳐서 좁히고 맞는 후보를 누른다. 고른 값을 다시 읽어 확인. */
export async function fillPick(t: Target, id: string, want: string): Promise<{ err?: string; options?: string[] }> {
  const el = BY_ID(id);
  if (!(await focusField(t, el))) return { err: "칸을 못 찾았어요" };
  await evaluate(t, `(async () => { ${POINTER_INSTALL} const e = ${el}; e.value = ''; await window.__aidePoint(e); e.click(); })()`);
  await wait(300);
  // 검색어: '+1'처럼 기호가 있으면 숫자만, 'Bolivia (Plurinational State of)'처럼 길면 쉼표·괄호 앞 20자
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
    undefined; // 비슷한 것은 고르지 않는다: "Guinea"가 들어 있다고 고르면 Equatorial Guinea나 Guinea-Bissau가 먼저 걸린다
  if (!pick) {
    await send(t, [{ method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 } }, { method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 } }]);
    await evaluate(t, `(() => { const e = ${el}; e.value = ''; })()`);
    return { err: opts.length ? `"${want}"와 딱 맞는 선택지가 없어요` : "선택지가 안 떴어요", options: opts.slice(0, 12).map((o) => o.text) };
  }
  if (!(await trustedClick(t, BY_ID(pick.id)).catch(() => false))) await evaluate(t, `(async () => { ${POINTER_INSTALL} const e = ${BY_ID(pick.id)}; if (e) { await window.__aidePoint(e); e.click(); } })()`);
  await wait(500);
  const got = await evaluate<string>(t, `String(${el}?.value ?? '')`);
  if (got.trim() !== pick.text) return { err: `고른 값이 안 남았어요 (지금: ${JSON.stringify(got.slice(0, 40))})` };
  return {};
}

async function fillText(t: Target, id: string, text: string): Promise<string | null> {
  const el = BY_ID(id);
  if (!(await focusField(t, el))) return "칸을 못 찾았어요";
  await send(t, [{ method: "Input.insertText", params: { text } }]);
  await wait(120);
  await evaluate(t, `(() => { const e = ${el}; e.dispatchEvent(new Event('change', { bubbles: true })); e.blur(); })()`);
  await wait(200);
  const got = await evaluate<string>(t, `String(${el}?.value ?? '')`);
  return got.trim() === text.trim() ? null : `넣은 값이 안 남았어요 (지금: ${JSON.stringify(got.slice(0, 40))})`;
}

// 마지막으로 물어본 칸: 다음 호출에서 이 칸의 답만 받는다 (나머지 칸 답을 지어 넣지 못하게)
let asked: { field: string; label: string } | null = null;

/** 화면 위에서부터 채우다 모르는 필수 칸(또는 오류)에서 멈춘다. given은 방금 물어본 칸의 답만 쓴다. */
export async function fill(t: Target, givenIn: Record<string, string> = {}, resume?: string): Promise<Step> {
  await activate(t).catch(() => {});
  // 화면 맨 위가 My Documents: 이력서부터 올린다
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
    if (f.value && !f.error) continue; // 이미 찬 칸(사용자가 고친 칸 포함)은 두지 않는다
    const v = valueFor(f, page, given);
    if (!v) {
      if (!f.required) {
        step.skipped.push(f.label);
        continue;
      }
      const why = CONSENT.test(f.label) ? L("동의 칸이라 직접 골라 주셔야 해요", "This is a consent box, so you need to choose it yourself") : KNOCKOUT.test(f.label) ? "회사마다 조건이 달라 직접 답해 주셔야 해요" : "이력서와 저장된 답에 없어요";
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
    // 사용자가 답한 것 중 회사마다 같은 질문은 저장해 다음에 쓴다 (이름·연락처 같은 프로필은 프로필로)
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
  const out = [s.title ? `SAP SuccessFactors 지원서: ${s.title}` : "SAP SuccessFactors 지원서"];
  if (s.filled.length) out.push(`이번에 채운 칸 (화면 순서, 출처): ${s.filled.map((f) => `${f.label}=${f.value.slice(0, 40)} (${f.source})`).join(", ")}`);
  if (s.ignored.length) out.push(`무시한 답: ${s.ignored.join(", ")} — 물어본 칸의 답만 받아요. 사용자에게 직접 받은 답이 아니면 넣지 마.`);
  if (s.next) {
    out.push(`멈춘 칸 하나: ${s.next.field} "${s.next.label}" — ${s.next.why}${s.next.options?.length ? `\n선택지 예: ${s.next.options.join(" / ")}` : ""}`);
    out.push(`이 칸 하나만 사용자에게 물어보고, 사용자의 답을 answers에 {"${s.next.field}": 답}으로 넣어 sapsf_fill을 다시 불러. 이력서에 없는 답을 짐작해 넣지 마.`);
  } else out.push("화면의 필수 칸이 다 찼어요.");
  if (s.resumeMissing) out.push(`이력서(Upload a CV)가 아직 비어 있어요${s.resumeErr ? `: ${s.resumeErr}` : ""}.`);
  if (s.skipped.length) out.push(`비워 둔 선택 칸: ${s.skipped.slice(0, 8).join(", ")}`);
  out.push("마지막 Apply(제출)는 누르지 않았어요.");
  return out.join("\n");
}
