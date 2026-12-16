// 스킬 녹화 3단계: 저장한 스킬(~/.aide/skills/*/steps.json)을 AI 없이 다시 한다.
//   어디서: 자동화 Chrome에서 지금 보고 있는 탭 (커맨드 센터 탭 제외, 가장 최근 탭)
//   찾기:   ① 녹화된 셀렉터(이름이 맞을 때만) ② 페이지 틀의 셀렉터 ③ 이름(aria-label·라벨·글자)으로 찾기
//           찾으면 페이지 틀에 적는다 (셀렉터가 깨졌으면 새 셀렉터로 고침). 끝내 못 찾으면 멈추고 말한다.
//   멈춤:   judge(판단)·confirm(직접 확인)·값을 모르는 입력칸은 멈추고 사용자에게 묻는다. "응/계속"이면 이어서.
//   설계: command-center/docs/skill-recording-design.md 5장, 10장 3단계
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";
import { aideClick, evaluate, send, setFiles, targets, type Target } from "./cdp.js";
import * as pages from "./pages.js";
import { core } from "./skills/utterance.js";
import type { DraftStep } from "./skill-draft.js";

export type SavedSkill = { slug: string; name: string; when: string; triggers: string[]; steps: DraftStep[] };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SKIP = (url: string) => !/^https?:/.test(url) || /^https?:\/\/(localhost|127\.0\.0\.1):88\d\d\b/.test(url);

export function list(): SavedSkill[] {
  const root = join(AIDE_HOME(), "skills");
  if (!existsSync(root)) return [];
  const out: SavedSkill[] = [];
  for (const slug of readdirSync(root)) {
    const f = join(root, slug, "steps.json");
    if (!existsSync(f)) continue;
    try {
      const j = JSON.parse(readFileSync(f, "utf8"));
      out.push({ slug, name: j.name ?? slug, when: j.when ?? "", triggers: j.triggers ?? [], steps: j.steps ?? [] });
    } catch {}
  }
  return out;
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9가-힣]+/g, " ").split(" ").filter((w) => w.length > 1);

// 대상이 없는 흔한 말: 이것만으로는 어느 스킬인지 알 수 없다
// (2026-12-04: "지원해보자" ran a recorded LinkedIn skill instead of the '지원하자' shortcut, on any posting)
const GENERIC = new Set(("이거 이것 저거 그거 여기 이걸 저걸 그걸 지원 지원해 지원해줘 지원할까 지원하자 지원하기 지원해보자 지원해볼까 지원해봐 지원할게 열어 열어줘 해줘 해 줘 눌러 눌러줘 좀 다시 계속 "
  + "apply to this that it job the should can open please").split(" "));

// 부르는 말에 덧붙어도 같은 명령인 말. 이 밖의 말이 섞이면 부르는 말을 언급한 것이다 (D55)
const EXTRA = /^(?:\s|좀|다시|한\s*번|지금|오늘(?:은)?|이거|스킬|을|를|으?로|해\s*줘|해\s*줄래|해\s*주세요|해\s*봐|해|하자|할게|줘|줄래|실행(?:해)?|돌려|시작(?:해)?|틀어|켜|요|please|run|do|the|skill|again|now)*$/i;

/** 말이 어느 스킬의 부르는 말(또는 이름)과 맞는지. 낱말이 70% 이상 겹치거나, 말이 부르는 말에 명령 꼬리만 붙은 것이면. */
export function match(text: string): SavedSkill | null {
  const t = core(text).toLowerCase().replace(/[.?!]/g, "").trim();
  const tw = new Set(words(t));
  let best: SavedSkill | null = null;
  let score = 0;
  for (const s of list()) {
    for (const p of [...s.triggers, s.name]) {
      const pl = p.toLowerCase().replace(/[.?!]/g, "").trim();
      const pw = new Set(words(pl));
      // "이거 지원할까"처럼 무엇을 가리키는지 없는 말은 부르는 말로 치지 않는다 (아무 공고에서나 이 스킬이 돌았다)
      const specific = [...pw].filter((w) => !GENERIC.has(w));
      if (!specific.length || !specific.some((w) => tw.has(w))) continue;
      const at = pl ? t.indexOf(pl) : -1;
      if (pl && (t === pl || (pl.length >= 4 && at >= 0 && EXTRA.test(t.slice(0, at)) && EXTRA.test(t.slice(at + pl.length))))) return s;
      if (!tw.size) continue;
      const inter = [...tw].filter((w) => pw.has(w)).length;
      const sc = inter / Math.max(tw.size, pw.size);
      if (sc > score) (score = sc), (best = s);
    }
  }
  return score >= 0.7 ? best : null;
}

/** 지금 화면에 보이는 탭 (커맨드 센터 제외). 숨은 탭에서 몰래 하지 않도록, 보이는 탭이 없으면 null. */
export async function currentTab(): Promise<Target | null> {
  for (const t of (await targets()).filter((x) => !SKIP(x.url)).slice(0, 12)) {
    const vis = await evaluate<string>(t, "document.visibilityState").catch(() => "");
    if (vis === "visible") return t;
  }
  return null;
}

// 페이지 안에서 요소를 찾아 표시(data-aide-target)를 달고, 어떻게 찾았는지와 새 셀렉터를 돌려준다.
const FIND_JS = (spec: { selector?: string; tplSelector?: string; name?: string; fill: boolean; mark: string }) => `(() => {
  const spec = ${JSON.stringify(spec)};
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const want = norm(spec.name);
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const nameOf = (e) => norm(e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].innerText) || (e.tagName === 'INPUT' && !/^(submit|button)$/.test(e.type) ? e.placeholder : e.innerText || e.value) || e.title);
  const bySel = (sel) => { if (!sel) return null; try { const c = [...document.querySelectorAll(sel)].filter(vis); return c.find((e) => !want || nameOf(e) === want) || null; } catch (_) { return null; } };
  let el = bySel(spec.selector), how = el ? 'selector' : '';
  if (!el) { el = bySel(spec.tplSelector); if (el) how = 'template'; }
  if (!el && want) {
    const pool = [...document.querySelectorAll(spec.fill ? 'input,textarea,select,[contenteditable=true]' : 'button,a,[role=button],[role=link],[role=tab],[role=menuitem],summary,input[type=submit],input[type=button]')].filter(vis);
    el = pool.find((e) => nameOf(e) === want) || pool.find((e) => nameOf(e).includes(want)) || null;
    if (el) how = 'name';
  }
  if (!el) return null;
  document.querySelectorAll('[data-aide-target]').forEach((e) => e.removeAttribute('data-aide-target'));
  el.setAttribute('data-aide-target', spec.mark);
  const stable = (c) => !/\\d{3,}|^ember|^ng-|^css-|^sc-|^_|__[a-z0-9]{5,}$/i.test(c);
  let sel = '';
  if (el.id && stable(el.id)) sel = '#' + CSS.escape(el.id);
  else { const parts = []; let e = el; while (e && e.nodeType === 1 && parts.length < 4) { let s = e.tagName.toLowerCase(); const cls = [...e.classList].filter(stable).slice(0, 2); if (cls.length) s += '.' + cls.map((c) => CSS.escape(c)).join('.'); parts.unshift(s); if (e.id && stable(e.id)) { parts[0] = '#' + CSS.escape(e.id); break; } e = e.parentElement; } sel = parts.join(' > '); }
  return { how, selector: sel, role: el.getAttribute('role') || el.tagName.toLowerCase() };
})()`;

// React 같은 화면도 값이 들어간 걸 알게: 원래 setter로 넣고 input·change를 보낸다
const FILL_JS = (mark: string, value: string) => `(() => {
  const el = document.querySelector('[data-aide-target="${mark}"]'); if (!el) return false;
  el.focus();
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  set ? set.call(el, ${JSON.stringify(value)}) : (el.value = ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

export type StepOutcome = { ok: true; how?: string } | { ok: false; reason: string };

/** 클릭·입력 한 단계. 요소가 늦게 나올 수 있어 8초까지 다시 찾는다. */
export async function doStep(t: Target, s: DraftStep, value?: string): Promise<StepOutcome> {
  const tab = (await targets()).find((x) => x.id === t.id) ?? t;
  const tpl = pages.load(tab.url);
  const mark = `s${Date.now()}`;
  const spec = { selector: s.selector, tplSelector: s.target ? tpl.parts[s.target]?.selector : undefined, name: s.target, fill: s.kind === "fill", mark };
  let found: { how: string; selector: string; role: string } | null = null;
  for (let i = 0; i < 16 && !found; i++) {
    found = await evaluate(tab, FIND_JS(spec)).catch(() => null);
    if (!found) await wait(500);
  }
  if (!found) return { ok: false, reason: "not-found" };
  if (s.kind === "click") await aideClick(tab, `document.querySelector('[data-aide-target="${mark}"]')`, "click");
  else if (!(await evaluate(tab, FILL_JS(mark, value ?? "")))) return { ok: false, reason: "not-found" };
  pages.learn(tab.url, s.target ?? "", found);
  await wait(900); // 화면이 바뀔 틈
  return { ok: true, how: found.how };
}

/** 파일 첨부: 입력칸을 찾아 CDP로 파일을 넣는다 (사람이 파일을 고른 것과 같다) */
export async function doUpload(t: Target, s: DraftStep, path: string): Promise<StepOutcome> {
  const tab = (await targets()).find((x) => x.id === t.id) ?? t;
  const mark = `u${Date.now()}`;
  const spec = { selector: s.selector, tplSelector: s.target ? pages.load(tab.url).parts[s.target]?.selector : undefined, name: s.target, fill: true, mark };
  let found: any = null;
  for (let i = 0; i < 16 && !found; i++) {
    found = await evaluate(tab, FIND_JS(spec)).catch(() => null);
    if (!found) found = await evaluate(tab, `(() => { const f = [...document.querySelectorAll('input[type=file]')]; if (f.length !== 1) return null; f[0].setAttribute('data-aide-target', '${mark}'); return { how: 'only-file-input', selector: 'input[type=file]', role: 'input' }; })()`).catch(() => null);
    if (!found) await wait(500);
  }
  if (!found) return { ok: false, reason: "not-found" };
  if (!(await setFiles(tab, `document.querySelector('[data-aide-target="${mark}"]')`, [path]))) return { ok: false, reason: "upload-failed" };
  pages.learn(tab.url, s.target ?? "", found);
  await wait(900);
  return { ok: true, how: found.how };
}

/** open 단계: 지금 탭이 같은 페이지 틀이면 그대로 (다른 공고에서 다시 하는 경우), 아니면 그 주소로 간다. */
export async function doOpen(t: Target, url: string): Promise<"same" | "went"> {
  if (pages.pageKey(t.url) === pages.pageKey(url) || new URL(t.url).host === new URL(url).host) return "same";
  await send(t, [{ method: "Page.navigate", params: { url } }]);
  await wait(2500);
  return "went";
}
