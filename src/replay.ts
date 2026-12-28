// Skill recording stage 3: replays a saved skill (~/.aide/skills/*/steps.json) without AI.
//   Where: in the automation Chrome, the tab being viewed now (excluding the Command Center tab, the most recent tab)
//   Finding: ① the recorded selector (only when the name matches) ② the page template's selector ③ search by name (aria-label, label, text)
//           When found, it is written to the page template (a broken selector is fixed with the new one). If it still can't be found, stop and say so.
//   Stops:   at judge (a judgment call), confirm (check it yourself) and input fields with unknown values, it stops and asks the user. On "yes/continue", it carries on.
//   Design: command-center/docs/skill-recording-design.md chapter 5, chapter 10 stage 3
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

// Common words with no object: these alone don't tell which skill is meant
// (2026-12-04: "let's try applying" ran a recorded LinkedIn skill instead of the 'let's apply' shortcut, on any posting)
const GENERIC = new Set(("이거 이것 저거 그거 여기 이걸 저걸 그걸 지원 지원해 지원해줘 지원할까 지원하자 지원하기 지원해보자 지원해볼까 지원해봐 지원할게 열어 열어줘 해줘 해 줘 눌러 눌러줘 좀 다시 계속 "
  + "apply to this that it job the should can open please").split(" "));

// Words that can be added to a trigger phrase and still leave it the same command. If any other words are mixed in, the trigger phrase is only being mentioned (D55)
const EXTRA = /^(?:\s|좀|다시|한\s*번|지금|오늘(?:은)?|이거|스킬|을|를|으?로|해\s*줘|해\s*줄래|해\s*주세요|해\s*봐|해|하자|할게|줘|줄래|실행(?:해)?|돌려|시작(?:해)?|틀어|켜|요|please|run|do|the|skill|again|now)*$/i;

/** Whether an utterance matches some skill's trigger phrase (or name): 70% or more of the words overlap, or the utterance is just the trigger phrase with a command ending added. */
export function match(text: string): SavedSkill | null {
  const t = core(text).toLowerCase().replace(/[.?!]/g, "").trim();
  const tw = new Set(words(t));
  let best: SavedSkill | null = null;
  let score = 0;
  for (const s of list()) {
    for (const p of [...s.triggers, s.name]) {
      const pl = p.toLowerCase().replace(/[.?!]/g, "").trim();
      const pw = new Set(words(pl));
      // Words that don't say what they refer to, like "should I apply to this", don't count as a trigger phrase (this skill ran on any posting)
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

/** The tab visible on screen now (excluding the Command Center). null if no tab is visible, so that nothing is done secretly in a hidden tab. */
export async function currentTab(): Promise<Target | null> {
  for (const t of (await targets()).filter((x) => !SKIP(x.url)).slice(0, 12)) {
    const vis = await evaluate<string>(t, "document.visibilityState").catch(() => "");
    if (vis === "visible") return t;
  }
  return null;
}

// Finds the element inside the page, marks it (data-aide-target), and returns how it was found and the new selector.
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

// So that screens such as React also notice the value went in: set it with the native setter and send input and change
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

/** One click or input step. The element may appear late, so keep looking for up to 8 seconds. */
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
  await wait(900); // time for the screen to change
  return { ok: true, how: found.how };
}

/** File attachment: finds the input field and puts the file in via CDP (same as a person choosing the file) */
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

/** open step: if the current tab has the same page template, stay (when redoing it on a different posting); otherwise go to that address. */
export async function doOpen(t: Target, url: string): Promise<"same" | "went"> {
  if (pages.pageKey(t.url) === pages.pageKey(url) || new URL(t.url).host === new URL(url).host) return "same";
  await send(t, [{ method: "Page.navigate", params: { url } }]);
  await wait(2500);
  return "went";
}
