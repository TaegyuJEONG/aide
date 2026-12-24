// Greenhouse 지원서를 AI 없이 채운다 (화면을 보고 추측하지 않는다).
//   Greenhouse 공개 API(boards-api.greenhouse.io ... ?questions=true)가 질문·필드 이름·종류·필수·선택지를 준다.
//   새 폼(job-boards.greenhouse.io)의 칸 id는 그 필드 이름과 같다 (#first_name, #question_123).
//   → 정해진 칸에 진짜 키 입력·진짜 클릭으로 넣고, 넣은 뒤 다시 읽어 확인한다. 제출(Submit)은 절대 누르지 않는다.
// 지원자 정보와 다시 쓸 답은 지원자 프로필(~/.aide/projects/jobsearch/shared/profile.json, profile.ts)에서 온다:
//   { "profile": { "first_name", "last_name", "email", "phone", "country", "linkedin", "website" },
//     "answers": { "<질문 글 소문자>": "<답>" } }   // 비자·이주처럼 회사마다 같은 답
// 참고: career-ops modes/apply.md (제출 전 멈춤, 필수 칸 확인, react-select 주의)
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
  ask: Item[]; // 필수인데 답이 없다 → 사용자에게 묻는다
  consent: Item[]; // 동의·약관: 사용자가 직접 체크
  emptyRequired: string[]; // 마지막 확인에서 비어 있는 필수 칸
};

export function applicant(): Applicant {
  const d = prof.legacy();
  const a: Applicant = { profile: { ...d.profile }, answers: { ...d.answers } };
  // 프로필에 없는 연락처는 이력서에서 한 번 뽑아 둔다 (이름은 추측하지 않는다: 물어본다)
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
/** 사용자에게 받은 답을 프로필의 저장된 답으로 (같은 질문에 다시 쓴다). 그 답이 알려 주는 사실은 뒤에서 프로필에 정리된다. */
export function saveAnswers(answers: Record<string, string>) {
  if (Object.keys(answers).length) void gate.answered(answers);
}
export const key = (label: string) => label.toLowerCase().replace(/\s+/g, " ").trim();

/** 공고 주소에서 보드 이름과 공고 번호를 뽑는다. 회사 사이트에 끼워 넣은 폼(gh_jid=)은 board를 따로 줘야 한다. */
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
  if (!r.ok) throw new Error(`Greenhouse에서 공고를 못 찾았어요 (${r.status}).`);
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

/** 질문마다 무엇으로 채울지 정한다. answers(이번에 사용자에게 받은 답)가 저장된 답·프로필보다 먼저다. */
export function plan(job: Job, given: Record<string, string> = {}): Item[] {
  const me = applicant();
  const items: Item[] = [];
  for (const q of job.questions) {
    // 이력서는 파일 칸 하나만 (붙여넣기 textarea는 건너뜀). 다른 질문은 첫 필드.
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
    // 선택지 답은 정확한 선택지 글로 맞춘다 (앞글자만 맞으면 다른 항목이 골라질 수 있다)
    if (it.value && options.length) {
      const exact = options.find((o) => o.toLowerCase() === it.value!.toLowerCase()) ?? options.find((o) => o.toLowerCase().startsWith(it.value!.toLowerCase()));
      if (exact) it.value = exact;
      else delete it.value, delete it.source;
    }
    items.push(it);
  }
  return items;
}

/** 사용자에게 받은 답 중 회사마다 같은 것(비자·이주 등)을 저장해 다음 지원에 쓴다. */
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

/** 칸을 화면 가운데로 옮기고(바로, 부드러운 스크롤 없이) 포인터로 가리킨 뒤 코드로 포커스한다.
 *  좌표 클릭은 스크롤 중이면 옆 칸을 누른다 (성이 이메일 칸에 들어갔다). */
export async function focusField(t: Target, el: string): Promise<boolean> {
  const ok = await evaluate<boolean>(t, `(() => { const e = ${el}; if (!e) return false; e.scrollIntoView({ block: "center", behavior: "instant" }); return true; })()`);
  if (!ok) return false;
  await aidePoint(t, el).catch(() => {});
  return evaluate<boolean>(t, `(() => { const e = ${el}; e.focus(); if (e.select) e.select(); return document.activeElement === e; })()`);
}

async function fillText(t: Target, id: string, text: string): Promise<string | null> {
  const el = BY_ID(id);
  if (!(await focusField(t, el))) return "칸을 못 찾았어요";
  // 고른 글 위에 실제 입력 이벤트로 넣는다 (React가 받는다). 키 하나씩 치면 '.'(46)이 Delete 키로 읽힌다.
  await send(t, [{ method: "Input.insertText", params: { text } }]);
  await wait(150);
  const got = await evaluate<string>(t, `(() => { const e = ${el}; return e ? String(e.value ?? '') : ''; })()`);
  if (got.trim() !== text.trim()) return `넣은 값이 안 남았어요 (지금: ${JSON.stringify(got.slice(0, 40))})`;
  return null;
}

/** react-select: 칸에 포커스하고 선택지 글을 쳐서 목록을 좁힌 뒤, 맞는 항목까지 ↓로 가서 Enter. 고른 값을 다시 읽어 확인한다. */
async function fillSelect(t: Target, id: string, label: string): Promise<string | null> {
  const input = BY_ID(id);
  const cur = () => evaluate<string>(t, `(() => { const c = (${input})?.closest('.select-shell, .select__container'); const v = c?.querySelector('[class*="single-value"], [class*="multi-value__label"]'); return v ? v.innerText.trim() : ''; })()`);
  if ((await cur()).toLowerCase() === label.toLowerCase()) return null;
  if (!(await focusField(t, input))) return "선택 칸을 못 찾았어요";
  await send(t, key1("ArrowDown")); // 글자만 넣으면 목록이 안 열린다: ↓로 먼저 연다
  await wait(250);
  await send(t, [{ method: "Input.insertText", params: { text: label.length > 40 ? label.slice(0, 40) : label } }]);
  await wait(600);
  // 같은 글이 먼저, 없으면 그 글로 시작하는 항목 (나라 칸은 "Germany +49"처럼 번호가 붙는다)
  const L = JSON.stringify(label.toLowerCase());
  const idx = await evaluate<number>(t, `(() => { const os = [...document.querySelectorAll('[id^="react-select-${id}-option"]')].map(o => o.innerText.trim().toLowerCase()); let i = os.indexOf(${L}); if (i < 0) i = os.findIndex(o => o.startsWith(${L})); return i; })()`);
  if (idx < 0) return "맞는 선택지가 목록에 없어요";
  const chosen = await evaluate<string>(t, `(document.querySelectorAll('[id^="react-select-${id}-option"]')[${idx}]?.innerText || '').trim()`);
  // 목록이 열리면 첫 항목에 초점이 있다
  const calls = [];
  for (let i = 0; i < idx; i++) calls.push(...key1("ArrowDown"));
  calls.push(...key1("Enter"));
  await send(t, calls);
  await wait(300);
  const got = await cur();
  // 나라 칸은 고른 뒤 "+49"처럼 번호만 보인다: 고른 항목 글에 그 값이 들어 있으면 맞다
  if (!got || !(got.toLowerCase().startsWith(label.toLowerCase()) || chosen.replace(/\s+/g, "").endsWith(got.replace(/\s+/g, "")))) return `골라지지 않았어요 (지금: ${JSON.stringify(got)})`;
  return null;
}

/** 예전 폼(boards.greenhouse.io)의 보통 <select>. */
async function fillNativeSelect(t: Target, id: string, label: string): Promise<string | null> {
  const ok = await evaluate<boolean>(
    t,
    `(() => { const s = ${BY_ID(id)}; if (!s || s.tagName !== 'SELECT') return false; const o = [...s.options].find(o => o.text.trim().toLowerCase() === ${JSON.stringify(label.toLowerCase())}); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`,
  );
  return ok ? null : "선택지를 못 찾았어요";
}

/** 마지막 확인: 화면의 필수 칸을 모두 훑어 빈 것을 돌려준다 (career-ops 7b). */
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

/** 화면 위에서 아래로 칸 순서 (API 순서는 화면 순서와 다르다). 이력서 칸은 upload-label-<field> 그룹으로 잡는다. */
async function screenOrder(t: Target): Promise<string[]> {
  return evaluate<string[]>(
    t,
    `(() => { const out = []; for (const e of document.querySelectorAll('input[id], textarea[id], select[id], [role=group][aria-labelledby^="upload-label-"]')) {
        const id = e.getAttribute('role') === 'group' ? e.getAttribute('aria-labelledby').replace('upload-label-', '') : e.id;
        if (id && !out.includes(id)) out.push(id); }
      return out; })()`,
  );
}

/** 칸 상태: 채워졌나, 빨간 오류가 있나 (aria-invalid 또는 #<id>-error 글). */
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
  filled: { label: string; value: string }[]; // 이번에 채운 칸 (화면 순서)
  next?: { field: string; label: string; kind: Kind | "error"; options: string[]; why: string }; // 멈춘 칸 하나
  done: boolean; // 끝까지 갔고 필수 칸이 다 찼다
  emptyRequired: string[];
};

/** 화면 위에서부터 한 칸씩 채운다. 답을 모르는 필수 칸·동의 칸·빨간 오류 칸을 만나면 거기서 멈추고 그 하나만 돌려준다.
 *  사용자가 답하면 answers에 넣어 다시 부른다 (이미 찬 칸은 건너뛴다). Submit은 누르지 않는다. */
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
  await activate(t).catch(() => {}); // 눈앞에서 채운다 (뒤에 있는 탭은 키 입력을 못 받는다)
  await wait(400);
  const native = await evaluate<boolean>(t, `!document.querySelector('.select__control') && !!document.querySelector('select')`).catch(() => false);
  const me = applicant();
  const items = plan(job, given);
  const byField = new Map(items.map((i) => [i.field, i]));
  // 전화번호 옆 나라 칸: API 질문에 없다
  const countryValue = given.country ?? me.profile.country;
  byField.set("country", { field: "country", label: "Country (phone)", required: true, kind: "profile", ftype: "select", options: [], value: countryValue, source: countryValue ? "profile" : undefined });

  const stop = (it: Item, kind: Step["next"] extends infer N ? (N extends { kind: infer K } ? K : never) : never, why: string) => {
    step.next = { field: it.field, label: it.label, kind, options: it.options, why };
    remember(items);
    return step;
  };

  for (const id of await screenOrder(t)) {
    const it = byField.get(id);
    if (!it) continue; // EEOC 등 API 질문이 아닌 칸
    const st = await fieldState(t, id);
    if (st.filled && !st.error) continue; // 이미 찼다: 다시 치지 않는다 (사람이 고친 값도 그대로 둔다)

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
      if (!it.required) continue; // 모르는 선택 항목은 건너뛴다
      return stop(it, it.kind, it.kind === "text" ? "답을 몰라요 (이력서·판단으로 초안을 만들어 보여 주고 확인받기)" : "답을 몰라요");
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

/** 에이드가 말로 전하기 좋은 요약. 질문은 한 번에 하나만. 회사·질문 글은 원문 그대로. */
export function summary(r: Step): string {
  const lines = [`${r.job.company} — ${r.job.title}`];
  if (r.filled.length) lines.push(`이번에 채운 칸 (화면 순서): ${r.filled.map((f) => `${f.label}=${f.value.length > 30 ? f.value.slice(0, 30) + "…" : f.value}`).join(", ")}`);
  if (r.next) {
    lines.push(`멈춘 칸 하나: ${r.next.field ? `${r.next.field} ` : ""}"${r.next.label}" [${r.next.kind}] — ${r.next.why}${r.next.options.length ? `\n선택지: ${r.next.options.map((o) => JSON.stringify(o)).join(", ")}` : ""}`);
    lines.push("이 칸 하나만 사용자에게 물어보고, 답을 answers에 {field: 답}으로 넣어 greenhouse_fill을 다시 불러 (다음 칸부터 이어서 채운다). 여러 개를 한꺼번에 묻지 마.");
  } else if (r.done) lines.push("필수 칸이 다 찼어요. 제출(Submit)은 사용자가 직접 확인하고 눌러요.");
  else if (r.emptyRequired.length) lines.push(`끝까지 갔는데 아직 빈 필수 칸: ${r.emptyRequired.map((x) => JSON.stringify(x)).join(", ")}`);
  lines.push("제출(Submit)은 누르지 않았어요.");
  return lines.join("\n");
}
