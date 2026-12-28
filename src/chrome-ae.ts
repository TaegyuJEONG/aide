/** Aide's own code runs the application script (.inject.js) in the Chrome tab the user normally uses (Apple Events).
 *  The model does not upload or run code: the front agent only calls apply_fill and receives the result.
 *  It runs under Aide's name (runJxaViaHelper): the permission to control Chrome attaches only to Aide, not to node,
 *  so other node programs on this Mac (npm packages, etc.) do not inherit that permission (2026-11-22).
 *  Must be turned on once: Chrome menu View > Developer > Allow JavaScript from Apple Events. */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { runJxaViaHelper } from "./stage.js";
import { POINTER_INSTALL, POINTER_SETUP } from "./cdp.js";
import { L } from "./lang.mjs";

// argv[0]: JSON { mode: open|exec, wants: URL candidates (from the front, the first URL that matches an open tab), file: code file to run }
// open returns the chosen tab's URL as "ok\tURL". If no tab matches, it uses the current tab of the frontmost window without opening a new tab:
// when the front model copied a URL wrong (a character in a job posting id has changed before), a stray empty tab opened.
// The fallback URL is opened only when Chrome has no window at all.
const JXA = `ObjC.import('Foundation');
function run(argv) {
  const { mode, wants, fallback, file, pin } = JSON.parse(argv[0]);
  const c = Application('Google Chrome');
  // AIDE_CHROME_PIN (night runs): one tab only, never brought forward, no new tabs
  if (pin) { const w = c.windows.byId(pin.win), t = pin.prefix ? w.tabs().find((x) => String(x.url()).startsWith(pin.prefix)) : w.tabs.byId(pin.tab);
    if (!t) return 'none';
    if (mode === 'new') return 'none';
    if (mode === 'open') return 'ok\t' + String(t.url());
    const src = $.NSString.stringWithContentsOfFileEncodingError(file, $.NSUTF8StringEncoding, null).js;
    const r = t.execute({ javascript: src }); return r == null ? '' : String(r); }
  const base = (u) => String(u).split(/[?#]/)[0].replace(/\\/(apply|application)\\/?$/, '').replace(/\\/$/, '');
  let hit = null;
  // A tab with the exact same URL first, otherwise a tab whose URL matches without the query (if the same posting is open in two tabs, work in the chosen one)
  for (const same of [(a, b) => String(a) === String(b), (a, b) => base(a) === base(b)]) {
    for (const want of wants) {
      if (hit || !want) continue;
      c.windows().forEach((win) => win.tabs().forEach((t, i) => { if (!hit && same(t.url(), want)) hit = [win, i + 1, t]; }));
    }
  }
  if (!hit && c.windows().length) { const win = c.windows[0]; hit = [win, win.activeTabIndex(), win.activeTab()]; }
  if (mode === 'new') {
    // Open the URL in a new tab (right after the tab being viewed). Chrome blocks new-window links clicked by a script, so the code opens it directly.
    if (!c.windows().length) c.Window().make();
    const win = c.windows[0];
    win.tabs.push(c.Tab({ url: wants[0] }));
    win.activeTabIndex = win.tabs().length; win.index = 1; c.activate();
    return 'ok\\t' + wants[0];
  }
  if (mode === 'open') {
    let url = hit ? String(hit[2].url()) : '';
    if (!hit) {
      if (!fallback) return 'none';
      c.Window().make();
      const win = c.windows[0];
      win.activeTab.url = fallback;
      hit = [win, 1, null]; url = fallback;
    }
    hit[0].activeTabIndex = hit[1]; hit[0].index = 1; c.activate();
    return 'ok\\t' + url;
  }
  if (!hit) return 'none';
  const src = $.NSString.stringWithContentsOfFileEncodingError(file, $.NSUTF8StringEncoding, null).js;
  const r = hit[2].execute({ javascript: src });
  return r == null ? '' : String(r);
}`;

let seq = 0;
export async function call(mode: "open" | "exec" | "new", url: string | string[], code = ""): Promise<{ out: string; err: string }> {
  const wants = (Array.isArray(url) ? url : [url]).filter((u) => u.startsWith("http"));
  // A different file for each call: even if another task, such as a salary lookup, reads the same tab while filling, the code doesn't get mixed
  const file = join(tmpdir(), `aide-chrome-ae-${process.pid}-${++seq}.js`);
  if (mode === "exec") writeFileSync(file, code);
  try {
    const pe = process.env.AIDE_CHROME_PIN, ci = pe ? pe.indexOf(":") : -1;
    const pin = pe && ci > 0 ? (pe.slice(ci + 1).startsWith("@") ? { win: Number(pe.slice(0, ci)), prefix: pe.slice(ci + 2) } : { win: Number(pe.slice(0, ci)), tab: Number(pe.slice(ci + 1)) }) : undefined;
    return { out: await runJxaViaHelper(JXA, JSON.stringify({ mode, wants, fallback: wants[wants.length - 1] ?? "", file, pin })), err: "" };
  } catch (e: any) {
    return { out: "", err: e?.message === "ACCESS" ? L("Aide에 손쉬운 사용 권한이 필요해요", "Aide needs the Accessibility permission") : String(e?.message ?? e) };
  } finally {
    if (mode === "exec") rmSync(file, { force: true });
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type FillResult = { ok: true; result: any } | { ok: false; why: string };

/** Brings to the front the open tab matching the URL candidates (from the front), or if none, the tab the user is looking at. Returns the chosen tab's URL:
 *  later runs happen only in that tab (even if the user moves to another tab midway). */
export async function pickTab(urls: string[]): Promise<{ ok: true; url: string } | { ok: false; why: string }> {
  const o = await call("open", urls);
  if (!o.out.startsWith("ok\t")) return { ok: false, why: o.err ? `${L("Chrome 탭을 잡지 못했어요", "Could not get hold of the Chrome tab")} (${o.err.slice(-160)})` : L("Chrome에 열린 탭이 없어요.", "Chrome has no open tab.") };
  return { ok: true, url: o.out.slice(3) };
}

/** Opens the URL in a new tab of the user's Chrome and brings it to the front. */
export async function openTab(url: string): Promise<boolean> {
  return (await call("new", [url])).out.startsWith("ok\t");
}

/** Evaluates one expression in the tab and gets it back as text (only expressions that finish right away). Empty text on failure. */
export async function evalIn(url: string, expr: string): Promise<string> {
  return (await call("exec", url, expr)).out;
}

/** Waits until the page has fully loaded (up to 20 seconds). If the Chrome setting is off, returns a message saying so. */
export async function ready(url: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const s = await call("exec", url, "document.readyState");
    if (/Apple ?Events/i.test(s.err)) return L("Chrome 메뉴 View > Developer > Allow JavaScript from Apple Events 를 켜야 해요.", "Turn on Chrome's menu View > Developer > Allow JavaScript from Apple Events.");
    if (s.out === "complete") break;
    await sleep(500);
  }
  return "";
}

const OPEN_FORM_BODY = `${POINTER_SETUP}
  if (/successfactors|sapsf/i.test(location.host)) return {};
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
  const inView = (e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; };
  // Apply button text: starts with one of a fixed set of words, followed by only a few more words ("Apply for this job", "Jetzt bewerben").
  // Some companies rename the button (a renamed apply button): so look at the button's markers (attributes) too, not just its text.
  const re = /^(apply|easy apply|i'?m interested|start (your )?application|apply manually|postuler|candidater|je postule|je candidate|rejoins[- ]nous|rejoignez[- ]nous|join us|join the team|(jetzt |online )?bewerben|auf diese stelle bewerben|solliciteer|aplicar|candidatar|inscr[ií]bete|지원하기|지원하러 가기|지원서 작성)(?![a-z])[^\\n]{0,40}$/i;
  const NOT = /submit|send|senden|absenden|envoyer|soumettre|linkedin|indeed|google|seek|xing|facebook|with your|avec votre|mit ihrem|later|später|plus tard|alert|newsletter|log ?in|sign ?in|connexion/i;
  const MARK = /form-overlay|show-?form|apply|application|candidat|bewerb/i;
  const txtOf = (e) => (e.innerText || e.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ");
  const marks = (e) => [e.getAttribute("data-action"), e.getAttribute("data-automation-id"), e.getAttribute("data-qa"), e.getAttribute("data-testid"), e.id, typeof e.className === "string" ? e.className : "", e.getAttribute("href")].filter(Boolean).join(" ");
  // A <button> outside a form reads as "submit" even without a type: exclude only buttons tied to a form.
  const ok = (e) => vis(e) && !e.disabled && !e.closest("form") && !e.form && txtOf(e).length <= 50 && !NOT.test(txtOf(e));
  // If there is a button learned from this site, also look at things that are not a or button (a span with role=link, etc.). Those are picked only when they match the learned text exactly.
  const SEL = typeof PREFER === "string" && PREFER ? "a, button, [role=button], [role=link], [onclick], [tabindex], span, div" : "a, button, [role=button]";
  const cands = [...document.querySelectorAll(SEL)].filter(ok);
  // LinkedIn: a saved application is reopened with "Continue" on the job posting screen
  const resume = (e) => /(^|\.)linkedin\.com$/.test(location.host) && /^continue( applying| application)?$/i.test(txtOf(e));
  // Score every candidate (don't guess by clicking whatever comes first).
  //  Text is an apply word = 10 · button text learned from the site = 12 · only the attributes look like apply = 4 (only inside the body, and when it goes to the same page or an application site).
  //  Exclude anything in a header, footer, or menu, and legal, privacy, or notice links (a notice link has been clicked as the apply button before).
  const ATS = /greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com|teamtailor\.com|personio\.|jobvite\.com|icims\.com|bamboohr\.com|myworkdayjobs\.com|breezy\.hr|applytojob\.com|join\.com|pinpointhq\.com|successfactors|taleo\.net/i;
  const LEGAL = /legal|privacy|notice|terms|cookie|policy|accessib|gdpr|datenschutz|impressum|mentions|confidentialit/i;
  const chrome_ = (e) => !!e.closest("footer, nav, header, aside, [role=contentinfo], [role=navigation], [role=banner], [class*=footer i], [class*=cookie i]");
  const hrefOf = (e) => { const a = e.closest("a[href]"); return a ? a.href : ""; };
  const samePage = (h) => !h || h.split("#")[0] === location.href.split("#")[0] || /^javascript:/i.test(h);
  const scored = cands.map((e) => {
    const t = txtOf(e), h = hrefOf(e);
    if (typeof PREFER === "string" && PREFER && t.toLowerCase() === PREFER.toLowerCase()) return { e, s: 12, why: "learned" };
    if (!e.matches("a, button, [role=button]")) return { e, s: 0, why: "" };
    if (re.test(t) || resume(e)) return { e, s: 10, why: "text" };
    if (!t || chrome_(e) || LEGAL.test(t + " " + h)) return { e, s: 0, why: "" };
    if (MARK.test(marks(e)) && (samePage(h) || ATS.test(h) || e.tagName === "BUTTON")) return { e, s: 4, why: "marks" };
    return { e, s: 0, why: "" };
  }).filter((x) => x.s > 0)
    // when an outer box and an inner element with the same score both match, keep only the inner one (the thing actually clicked)
    .filter((x, _i, all) => !all.some((y) => y !== x && y.s === x.s && x.e.contains(y.e)))
    .sort((a, b) => b.s - a.s);
  const hit = scored.length ? scored[0].e : null;
  const pickedWhy = scored.length ? scored[0].why : "";
  const considered = scored.slice(0, 4).map((x) => txtOf(x.e).slice(0, 30) + " (" + x.why + ")");
  // If something else (an already open application window, a popup) covers the button, don't click: it amounts to clicking outside the covering thing, which closes the window
  // (a real click on a button behind an open Easy Apply window brought up "Save this application?").
  const covered = (e) => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    const top = document.elementFromPoint(x, y); return !!top && !e.contains(top) && !top.contains(e); };
  // Move Aide's black pointer to the button to show it being clicked (the real mouse does not move)
  // Leave a mark on the clicked button: if the page ignores the simulated click, Aide really clicks the same button through CDP (apply-fill.ts cdpClickMarked)
  document.querySelectorAll("[data-aide-hit]").forEach((x) => x.removeAttribute("data-aide-hit"));
  const press = async (e) => {
    e.setAttribute("data-aide-hit", "1");
    e.scrollIntoView({ block: "center", behavior: "smooth" }); await sleep(400);
    const r = e.getBoundingClientRect();
    await moveTo(r.left + r.width / 2, r.top + r.height / 2);
    p.style.transform = "scale(.7)"; await sleep(160); p.style.transform = "scale(1)";
  };
  const fields = [...document.querySelectorAll("input:not([type=hidden]):not([type=search]), textarea, select")].filter(vis);
  const open = fields.length > 6 || [...document.querySelectorAll("textarea, input[type=file], [role=dialog] input, [role=dialog] textarea, [aria-modal=true] input, [aria-modal=true] textarea, dialog[open] input, dialog[open] textarea")].some((e) => (e.type === "file" ? !!(e.form || e.closest("form") || e.parentElement)?.getClientRects().length : vis(e)));
  if (open) {
    // The form is already on this page: click no button, just scroll to the first field.
    // (On one site an "Apply" outside the form is the submit button itself. Clicking it while the view was further down nearly sent the application.)
    const first = fields.find((e) => e.closest("form")) || fields[0];
    if (!first || inView(first)) return {};
    first.scrollIntoView({ block: "center", behavior: "smooth" }); await sleep(700);
    return { text: "", shown: true, why: "scrolled", considered };
  }
  if (!hit) return { considered, total: cands.length };
  hit.scrollIntoView({ block: "center" }); await sleep(250);
  if (covered(hit)) return { covered: true, considered }; // a window is already open (some windows have no role=dialog)
  const text = (hit.innerText || "").trim().slice(0, 40);
  // Don't click a link that goes to another address (external application site, new window); return the address instead: Chrome blocks a new window clicked by a script,
  // so no tab opened and only the site's "Did you apply?" window appeared (a job board's apply link → external ATS).
  const link = hit.closest("a[href]");
  const href = link && /^https?:/.test(link.href) && link.href.split("#")[0] !== location.href.split("#")[0] ? link.href : "";
  await press(hit);
  if (href && (link.target === "_blank" || new URL(href).host !== location.host)) return { text, href, why: pickedWhy, considered };
  hit.click();
  // When the application window opened by the click loads the form late: a frame that loads when visible (lazy) never appears if the tab is in the background
  // (it stayed stuck on the form's loading text). Switch it to load right away.
  await sleep(600);
  document.querySelectorAll("turbo-frame[loading=lazy], iframe[loading=lazy]").forEach((f) => f.setAttribute("loading", "eager"));
  return { text, why: pickedWhy, considered };`;

/** Presses, inside the page, the button that opens a closed application form (Apply). Shows Aide's black pointer moving to the button and pressing it.
 *  Does not press submit buttons: buttons inside a form and submit are skipped. SAP SuccessFactors is excluded because Apply is the final submission there.
 *  If the form is already on the same page but off screen, presses Apply (or scrolls) to show the form and returns shown=true.
 *  If there is an href, it was not pressed: that URL must be opened in a new tab. If not found, {}.
 *  If the front agent presses by screen coordinates (desktop_click), it takes over the user's mouse (e.g. "APPLY FOR THIS JOB"). */
export type FormHit = { text?: string; href?: string; shown?: boolean; why?: string; considered?: string[]; total?: number; covered?: boolean };
export async function openForm(url: string, prefer = ""): Promise<FormHit> {
  const r = await runAsync(url, `const PREFER = ${JSON.stringify(prefer)};\n${OPEN_FORM_BODY}`, undefined, "open", 15_000);
  return r.ok && r.result && typeof r.result === "object" ? r.result : {};
}

/** Runs long-running code (the body of an async function: returns a value with return) in the tab and receives the result (JSON). resume is loaded as __resume(File).
 *  Apple Events scripts run in a world separated from the page: the page's React state (react-select values, etc.) isn't visible, so
 *  dropdowns can't be selected, or filled fields are seen as empty (e.g. the "Country" field). So it runs in the page world via <script>
 *  and receives the result through an attribute on html. If the page blocks inline scripts (CSP), it runs as is in the separated world.
 *  With different keys, several can be received separately in one tab. */
export async function runAsync(url: string, body: string, resume?: string, key = "fill", maxMs = 120_000): Promise<FillResult> {
  const file = resume && existsSync(resume)
    ? `const __resume = new File([Uint8Array.from(atob(${JSON.stringify(readFileSync(resume).toString("base64"))}), (ch) => ch.charCodeAt(0))], ${JSON.stringify(basename(resume))}, { type: "application/pdf" });`
    : "";
  const run = `(async () => {\n${file}\n${body}\n})()`;
  const attr = `data-aide-${key}`, slot = `__aide_${key}`;
  const main = `${run}.then((r) => document.documentElement.setAttribute("${attr}", JSON.stringify(r === undefined ? null : r)), (e) => document.documentElement.setAttribute("${attr}", JSON.stringify({ error: String((e && e.stack) || e) })));`;
  const code = `(() => {
  const root = document.documentElement;
  window.${slot} = null; root.removeAttribute("${attr}");
  const add = (text) => { const el = document.createElement("script"); el.textContent = text; root.appendChild(el); el.remove(); };
  // If the page blocks <script> (CSP) it silently does not run, and if it uses Trusted Types, textContent throws an error.
  // Return "blocked" for both so it runs in the isolated world (on an error the result was an empty string and it ended with "The script did not start").
  try {
    add('document.documentElement.setAttribute("data-aide-probe", "1")');
    const ok = root.getAttribute("data-aide-probe") === "1"; root.removeAttribute("data-aide-probe");
    if (!ok) return "blocked";
    add(${JSON.stringify(main)});
  } catch (e) { root.removeAttribute("data-aide-probe"); return "blocked"; }
  return "started";
})()`;
  let s = await call("exec", url, code);
  if (s.out === "blocked")
    s = await call("exec", url, `window.${slot} = null;\n${run}.then((r) => { window.${slot} = JSON.stringify(r === undefined ? null : r); }, (e) => { window.${slot} = JSON.stringify({ error: String((e && e.stack) || e) }); });\n"started"`);
  if (s.out !== "started") return { ok: false, why: `${L("스크립트를 시작하지 못했어요", "The script did not start")} (${(s.err || s.out).slice(-200)})` };
  // The result doesn't come right away: read back what was left. A single failed read (Apple Events briefly blocked) doesn't mean the tab is lost: it is lost only after three failures in a row
  let misses = 0;
  for (let i = 0; i < maxMs / 500; i++) {
    await sleep(500);
    const r = await call("exec", url, `(() => { const root = document.documentElement, v = root.getAttribute("${attr}") || window.${slot} || ""; if (v) root.removeAttribute("${attr}"); return v; })()`);
    if (r.out) {
      try {
        const j = JSON.parse(r.out);
        return j && j.error ? { ok: false, why: `${L("스크립트 오류", "Script error")}: ${String(j.error).slice(0, 300)}` } : { ok: true, result: j };
      } catch { return { ok: false, why: `${L("결과를 읽지 못했어요", "Could not read the result")}: ${r.out.slice(0, 200)}` }; }
    }
    if (r.out === "" && r.err) { if (++misses >= 3) return { ok: false, why: `${L("탭을 잃었어요", "Lost the tab")} (${r.err.slice(-160)})` }; }
    else misses = 0;
  }
  return { ok: false, why: L("시간 안에 끝나지 않았어요.", "It did not finish in time.") };
}

/** tab_run: helpers and safeguards prepended when running, in the user's tab, code the front model wrote on the spot.
 *  - aide.find / click / set / fields: short forms for common tasks. Briefly draws an outline where it pressed or filled (Aide's cursor: the real mouse does not move).
 *  - While running, blocks submit, payment and delete buttons pressed by the script, and form submissions (things a person presses directly still work).
 *  - Password fields are not touched. */
/** While filling, blocks send buttons pressed by scripts in the page, and form submissions. Things a person presses directly (isTrusted) still work.
 *  What was blocked remains in window.__aideBlocked. */
export const SEND_GUARD = `(() => { if (window.__aideSendGuard) return; window.__aideSendGuard = true; window.__aideBlocked = [];
  const SEND = /^(submit|send|apply|apply now|finish|complete|confirm|envoyer|soumettre|postuler|absenden|senden|bewerben|enviar|inviare|verzenden|제출|보내기|지원하기)(\\b|$)|submit application|send application|review and submit/i;
  const txt = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  document.addEventListener('click', (ev) => { const b = ev.target && ev.target.closest && ev.target.closest('button, [role=button], input[type=submit], input[type=button], a');
    if (!ev.isTrusted && b && SEND.test(txt(b))) { ev.preventDefault(); ev.stopImmediatePropagation(); window.__aideBlocked.push(txt(b).slice(0, 40)); } }, true);
  document.addEventListener('submit', (ev) => { if (!ev.isTrusted || !ev.submitter || SEND.test(txt(ev.submitter))) { ev.preventDefault(); ev.stopImmediatePropagation(); window.__aideBlocked.push('form submit'); } }, true);
  HTMLFormElement.prototype.submit = function () { window.__aideBlocked.push('form.submit()'); };
  HTMLFormElement.prototype.requestSubmit = function () { window.__aideBlocked.push('form.requestSubmit()'); };
})();`;

export const TAB_LIB = `const aide = (() => {
  const SEND = /^(submit|send|apply|finish|complete|confirm|pay|buy|purchase|order|delete|remove|sign|publish|post|envoyer|soumettre|postuler|payer|supprimer|absenden|senden|bewerben|kaufen|löschen|제출|보내기|지원하기|결제|구매|삭제|게시)(\\b|$)|submit application|place order/i;
  const txt = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  const blocked = [];
  const onClick = (ev) => { const b = ev.target && ev.target.closest && ev.target.closest('button, [role=button], input[type=submit], input[type=button], a'); if (!ev.isTrusted && b && SEND.test(txt(b))) { ev.preventDefault(); ev.stopImmediatePropagation(); blocked.push(txt(b).slice(0, 40)); } };
  const onSubmit = (ev) => { if (!ev.submitter || SEND.test(txt(ev.submitter))) { ev.preventDefault(); ev.stopImmediatePropagation(); blocked.push('form submit'); } };
  document.addEventListener('click', onClick, true); document.addEventListener('submit', onSubmit, true);
  const fs = HTMLFormElement.prototype.submit, fr = HTMLFormElement.prototype.requestSubmit;
  HTMLFormElement.prototype.submit = function () { blocked.push('form.submit()'); };
  HTMLFormElement.prototype.requestSubmit = function () { blocked.push('form.requestSubmit()'); };
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const ring = (e) => { try { const r = e.getBoundingClientRect(), d = document.createElement('div');
    d.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #598cff;border-radius:6px;box-shadow:0 0 0 4px rgba(89,140,255,.25);transition:opacity .6s;left:' + (r.left - 3) + 'px;top:' + (r.top - 3) + 'px;width:' + (r.width + 2) + 'px;height:' + (r.height + 2) + 'px';
    document.documentElement.appendChild(d); setTimeout(() => { d.style.opacity = '0'; setTimeout(() => d.remove(), 700); }, 900); } catch {} };
  const labelOf = (e) => ((e.labels && e.labels[0] && e.labels[0].innerText) || e.getAttribute('aria-label') || (e.closest('fieldset, [class*=field], [class*=question]') || {}).innerText || e.placeholder || e.name || '').replace(/\\s+/g, ' ').trim().slice(0, 140);
  const pending = [];
  return {
    blocked,
    /** Finds an element by its visible text (exact match first, then partial). Narrow the kind with sel. */
    find(text, sel = 'button, a, label, [role=button], [role=option], [role=radio], [role=checkbox], input, textarea, select, summary') {
      const t = String(text).toLowerCase().trim(), all = [...document.querySelectorAll(sel)].filter(vis);
      return all.find((e) => txt(e).toLowerCase() === t) || all.find((e) => txt(e).toLowerCase().includes(t)) || all.find((e) => labelOf(e).toLowerCase().includes(t)) || null;
    },
    /** Click: Aide's black cursor moves there first, then clicks. Even without await, all clicks finish before tab_run ends. */
    click(e) { if (!e) throw new Error('aide.click: no element');
      const go = (async () => { await window.__aidePoint(e); ring(e); for (const k of ['mouseover', 'mousedown', 'mouseup']) e.dispatchEvent(new MouseEvent(k, { bubbles: true, cancelable: true, view: window })); e.click(); return true; })();
      pending.push(go); return go; },
    _pending: () => Promise.all(pending),
    /** Puts a value into a text field or select (so that React notices too). Password fields are never filled. */
    set(e, value) { if (!e) throw new Error('aide.set: no element'); if (e.type === 'password') throw new Error('password fields are never filled');
      e.scrollIntoView({ block: 'center' }); ring(e); e.focus();
      const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, value);
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); e.blur(); return e.value; },
    /** List of the form's fields: type, question, current value, whether required. For seeing what is still empty. */
    fields() { return [...document.querySelectorAll('input:not([type=hidden]):not([type=password]), textarea, select')].filter((e) => vis(e) || e.type === 'radio' || e.type === 'checkbox').slice(0, 200).map((e) => ({ type: e.type || e.tagName.toLowerCase(), label: labelOf(e), option: (e.type === 'radio' || e.type === 'checkbox') ? txt(e.closest('label') || e.parentElement).slice(0, 60) : undefined, value: (e.type === 'radio' || e.type === 'checkbox') ? e.checked : String(e.value || '').slice(0, 80), required: e.required || e.getAttribute('aria-required') === 'true' || undefined })); },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    _off() { document.removeEventListener('click', onClick, true); document.removeEventListener('submit', onSubmit, true); HTMLFormElement.prototype.submit = fs; HTMLFormElement.prototype.requestSubmit = fr; },
  };
})();`;

/** Things that stop the code from running if present: passwords, cookies, storage, communication that sends outward, creating code within code. */
const TAB_DENY = /password|\.cookie|localStorage|sessionStorage|indexedDB|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\bfetch\s*\(|\bimport\s*\(|\beval\s*\(|new\s+Function\b|navigator\.(credentials|clipboard|serviceWorker)|window\.open|location\.(href|assign|replace)\s*[=(]|\.src\s*=|document\.write/i;

/** Runs code written by the model (the body of an async function) in the tab. { result, blocked } or the reason for refusal. */
export async function tabRun(url: string, code: string): Promise<FillResult> {
  // Pressing is done only through aide.click (the black cursor goes first): code that calls .click() or sends mouse events directly on an element is not run
  const direct = /(?<!aide)\.click\(\s*\)|new\s+(Mouse|Pointer)Event\b/.exec(code);
  if (direct) return { ok: false, why: `Click only with await aide.click(element) (Aide's black cursor moves there and clicks). "${direct[0]}" is not allowed.` };
  const bad = TAB_DENY.exec(code);
  if (bad) return { ok: false, why: `This code will not be run ("${bad[0]}"): passwords, cookies, storage, sending data elsewhere, changing the address, and building code from within code are not allowed.` };
  return runAsync(url, `${POINTER_INSTALL}\n${TAB_LIB}\ntry { const result = await (async () => {\n${code}\n})(); await aide._pending(); await aide.sleep(150); return { result: result === undefined ? null : result, blocked: aide.blocked }; } finally { aide._off(); }`, undefined, "run", 60_000);
}
