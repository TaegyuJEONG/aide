/** 사용자가 평소 쓰는 Chrome 탭에서 Aide 자체 코드가 지원서 스크립트(.inject.js)를 실행한다 (Apple Events).
 *  모델이 코드를 올리거나 실행하지 않는다: 앞단은 apply_fill만 부르고 결과만 받는다.
 *  Aide 이름으로 실행한다 (runJxaViaHelper): Chrome 제어 권한이 node가 아니라 Aide에만 붙어서,
 *  이 Mac의 다른 node 프로그램(npm 패키지 등)은 그 권한을 물려받지 못한다 (2026-11-22).
 *  한 번 켜야 하는 것: Chrome 메뉴 View > Developer > Allow JavaScript from Apple Events. */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { runJxaViaHelper } from "./stage.js";
import { POINTER_INSTALL, POINTER_SETUP } from "./cdp.js";
import { L } from "./lang.mjs";

// argv[0]: JSON { mode: open|exec, wants: 주소 후보들(앞에서부터, 열린 탭과 맞는 첫 주소), file: 실행할 코드 파일 }
// open은 고른 탭의 주소를 "ok\t주소"로 돌려준다. 맞는 탭이 없으면 새 탭을 열지 않고 맨 앞 창의 지금 탭을 쓴다:
// 앞단 모델이 주소를 틀리게 옮겨 적으면(공고 id 글자가 바뀐 적이 있다) 엉뚱한 빈 탭이 열렸다.
// Chrome에 창이 하나도 없을 때만 fallback 주소를 연다.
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
  // 주소가 똑같은 탭을 먼저, 없으면 쿼리를 뺀 주소가 같은 탭 (같은 공고가 두 탭에 열려 있으면 고른 그 탭에서 일한다)
  for (const same of [(a, b) => String(a) === String(b), (a, b) => base(a) === base(b)]) {
    for (const want of wants) {
      if (hit || !want) continue;
      c.windows().forEach((win) => win.tabs().forEach((t, i) => { if (!hit && same(t.url(), want)) hit = [win, i + 1, t]; }));
    }
  }
  if (!hit && c.windows().length) { const win = c.windows[0]; hit = [win, win.activeTabIndex(), win.activeTab()]; }
  if (mode === 'new') {
    // 주소를 새 탭으로 연다 (지금 보던 탭 바로 다음 자리). 스크립트가 누른 새 창 링크는 Chrome이 막기 때문에 코드가 직접 연다.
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
  // 호출마다 다른 파일: 채우는 동안 연봉 찾기 같은 다른 일이 같은 탭을 읽어도 코드가 섞이지 않는다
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

/** 주소 후보(앞에서부터)와 맞는 열린 탭을, 없으면 사용자가 보고 있는 탭을 앞으로 띄운다. 고른 탭의 주소를 돌려준다:
 *  이후 실행은 그 탭에만 한다 (사용자가 도중에 다른 탭으로 가도). */
export async function pickTab(urls: string[]): Promise<{ ok: true; url: string } | { ok: false; why: string }> {
  const o = await call("open", urls);
  if (!o.out.startsWith("ok\t")) return { ok: false, why: o.err ? `${L("Chrome 탭을 잡지 못했어요", "Could not get hold of the Chrome tab")} (${o.err.slice(-160)})` : L("Chrome에 열린 탭이 없어요.", "Chrome has no open tab.") };
  return { ok: true, url: o.out.slice(3) };
}

/** 주소를 사용자 Chrome의 새 탭으로 열고 앞으로 띄운다. */
export async function openTab(url: string): Promise<boolean> {
  return (await call("new", [url])).out.startsWith("ok\t");
}

/** 탭에서 식 하나를 계산해 글자로 받는다 (바로 끝나는 식만). 실패하면 빈 글. */
export async function evalIn(url: string, expr: string): Promise<string> {
  return (await call("exec", url, expr)).out;
}

/** 페이지가 다 뜰 때까지 기다린다 (최대 20초). Chrome 설정이 꺼져 있으면 그 말을 돌려준다. */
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
  // 지원 버튼 글자: 정해진 낱말로 시작하고 몇 낱말만 더 붙는다 ("Apply for this job", "Jetzt bewerben").
  // 회사마다 이름을 바꾼 버튼도 있다 (a renamed apply button): 그래서 글자 말고 버튼의 표시(속성)도 본다.
  const re = /^(apply|easy apply|i'?m interested|start (your )?application|apply manually|postuler|candidater|je postule|je candidate|rejoins[- ]nous|rejoignez[- ]nous|join us|join the team|(jetzt |online )?bewerben|auf diese stelle bewerben|solliciteer|aplicar|candidatar|inscr[ií]bete|지원하기|지원하러 가기|지원서 작성)(?![a-z])[^\\n]{0,40}$/i;
  const NOT = /submit|send|senden|absenden|envoyer|soumettre|linkedin|indeed|google|seek|xing|facebook|with your|avec votre|mit ihrem|later|später|plus tard|alert|newsletter|log ?in|sign ?in|connexion/i;
  const MARK = /form-overlay|show-?form|apply|application|candidat|bewerb/i;
  const txtOf = (e) => (e.innerText || e.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ");
  const marks = (e) => [e.getAttribute("data-action"), e.getAttribute("data-automation-id"), e.getAttribute("data-qa"), e.getAttribute("data-testid"), e.id, typeof e.className === "string" ? e.className : "", e.getAttribute("href")].filter(Boolean).join(" ");
  // 폼 밖의 <button>은 type이 없어도 "submit"으로 읽힌다: 폼에 묶인 버튼만 뺀다.
  const ok = (e) => vis(e) && !e.disabled && !e.closest("form") && !e.form && txtOf(e).length <= 50 && !NOT.test(txtOf(e));
  // 사이트에서 배운 버튼이 있으면 a·button이 아닌 것(role=link인 span 등)도 본다. 그런 것은 배운 글자와 똑같을 때만 고른다.
  const SEL = typeof PREFER === "string" && PREFER ? "a, button, [role=button], [role=link], [onclick], [tabindex], span, div" : "a, button, [role=button]";
  const cands = [...document.querySelectorAll(SEL)].filter(ok);
  // LinkedIn: 저장해 둔 지원서는 공고 화면의 "Continue"로 다시 연다
  const resume = (e) => /(^|\.)linkedin\.com$/.test(location.host) && /^continue( applying| application)?$/i.test(txtOf(e));
  // 후보마다 점수를 매긴다 (짐작으로 처음 나온 것을 누르지 않는다).
  //  글자가 지원 낱말 = 10 · 사이트에서 배운 버튼 글자 = 12 · 속성만 지원 같음 = 4 (본문 안이고, 같은 페이지나 지원 사이트로 갈 때만).
  //  머리말·꼬리말·메뉴 안이거나 법률·개인정보·안내 링크면 뺀다 (안내 링크를 지원 버튼으로 누른 적이 있다).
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
    // 같은 점수의 바깥 상자와 안쪽 요소가 함께 걸리면 안쪽(실제로 눌리는 것)만 남긴다
    .filter((x, _i, all) => !all.some((y) => y !== x && y.s === x.s && x.e.contains(y.e)))
    .sort((a, b) => b.s - a.s);
  const hit = scored.length ? scored[0].e : null;
  const pickedWhy = scored.length ? scored[0].why : "";
  const considered = scored.slice(0, 4).map((x) => txtOf(x.e).slice(0, 30) + " (" + x.why + ")");
  // 버튼 위에 다른 것(이미 열린 지원 창, 팝업)이 덮여 있으면 누르지 않는다: 덮은 것의 바깥을 누르는 셈이라 창이 닫힌다
  // (열린 Easy Apply 창 뒤의 버튼을 진짜 클릭으로 눌러 "Save this application?"이 떴다).
  const covered = (e) => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    const top = document.elementFromPoint(x, y); return !!top && !e.contains(top) && !top.contains(e); };
  // 에이드의 검은 포인터를 버튼으로 옮겨 누르는 모습을 보여 준다 (진짜 마우스는 안 움직인다)
  // 누른 버튼에 표시를 남긴다: 페이지가 흉내 클릭을 무시하면 Aide가 CDP로 같은 버튼을 진짜로 누른다 (apply-fill.ts cdpClickMarked)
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
    // 폼이 이미 이 페이지에 있다: 어떤 버튼도 누르지 않고 첫 칸으로 스크롤만 한다.
    // (어떤 사이트는 폼 밖에 있는 "Apply"가 바로 제출 버튼이다. 화면이 아래에 있을 때 그걸 눌러 지원서를 보낼 뻔했다.)
    const first = fields.find((e) => e.closest("form")) || fields[0];
    if (!first || inView(first)) return {};
    first.scrollIntoView({ block: "center", behavior: "smooth" }); await sleep(700);
    return { text: "", shown: true, why: "scrolled", considered };
  }
  if (!hit) return { considered, total: cands.length };
  hit.scrollIntoView({ block: "center" }); await sleep(250);
  if (covered(hit)) return { covered: true, considered }; // 창이 이미 열려 있다 (role=dialog가 없는 창도 있다)
  const text = (hit.innerText || "").trim().slice(0, 40);
  // 다른 주소로 가는 링크(외부 지원 사이트, 새 창)는 누르지 않고 주소를 돌려준다: 스크립트가 누른 새 창은 Chrome이 막아서
  // 탭은 안 열리고 사이트의 "지원하셨나요?" 창만 떴다 (잡보드의 지원 링크 → 외부 ATS).
  const link = hit.closest("a[href]");
  const href = link && /^https?:/.test(link.href) && link.href.split("#")[0] !== location.href.split("#")[0] ? link.href : "";
  await press(hit);
  if (href && (link.target === "_blank" || new URL(href).host !== location.host)) return { text, href, why: pickedWhy, considered };
  hit.click();
  // 눌러서 연 지원 창이 폼을 늦게 불러오는 경우: 화면에 보일 때 불러오는 틀(lazy)은 탭이 뒤에 있으면 끝내 안 뜬다
  // (폼을 불러오는 중 글자에 멈춰 있었다). 바로 불러오게 바꾼다.
  await sleep(600);
  document.querySelectorAll("turbo-frame[loading=lazy], iframe[loading=lazy]").forEach((f) => f.setAttribute("loading", "eager"));
  return { text, why: pickedWhy, considered };`;

/** 닫힌 지원서 폼을 여는 버튼(Apply)을 페이지 안에서 누른다. 에이드의 검은 포인터가 버튼까지 가서 누르는 모습을 보여 준다.
 *  제출 버튼은 누르지 않는다: 폼 안의 버튼, submit은 건너뛴다. SAP SuccessFactors는 Apply가 최종 제출이라 뺀다.
 *  폼이 이미 같은 페이지에 있지만 화면 밖이면 Apply를 눌러(또는 스크롤해) 폼을 보여 주고 shown=true를 돌려준다.
 *  href가 있으면 누르지 않은 것이다: 그 주소를 새 탭으로 열어야 한다. 못 찾으면 {}.
 *  앞단이 화면 좌표로 누르면(desktop_click) 사용자의 마우스를 가져간다 (예: "APPLY FOR THIS JOB"). */
export type FormHit = { text?: string; href?: string; shown?: boolean; why?: string; considered?: string[]; total?: number; covered?: boolean };
export async function openForm(url: string, prefer = ""): Promise<FormHit> {
  const r = await runAsync(url, `const PREFER = ${JSON.stringify(prefer)};\n${OPEN_FORM_BODY}`, undefined, "open", 15_000);
  return r.ok && r.result && typeof r.result === "object" ? r.result : {};
}

/** 탭에서 오래 걸리는 코드(async 함수의 몸통: return으로 값을 돌려준다)를 돌리고 결과(JSON)를 받는다. resume은 __resume(File)로 실린다.
 *  Apple Events 스크립트는 페이지와 분리된 세계에서 돈다: 페이지의 React 상태(react-select의 값 등)가 안 보여서
 *  드롭다운을 못 고르거나, 채워진 칸을 비었다고 본다 (예: "Country" 칸). 그래서 <script>로 페이지 세계에서 돌리고
 *  결과는 html의 속성으로 받는다. 페이지가 인라인 스크립트를 막으면(CSP) 분리된 세계에서 그대로 돌린다.
 *  key가 다르면 한 탭에서 여러 개를 따로 받을 수 있다. */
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
  // 페이지가 <script>를 막으면(CSP) 조용히 안 돌고, Trusted Types를 쓰면 textContent에서 오류가 난다.
  // 둘 다 "blocked"로 돌려줘서 분리된 세계로 돌린다 (오류가 나면 결과가 빈 글이 되어 "시작하지 못했어요"로 끝났다).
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
  // 결과는 바로 오지 않는다: 남긴 것을 다시 읽는다. 한 번 읽기에 실패한 것(Apple Events가 잠깐 막힘)은 탭을 잃은 것이 아니다: 세 번 이어서 실패해야 잃은 것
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

/** tab_run: 앞단 모델이 그 자리에서 쓴 코드를 사용자 탭에서 돌릴 때 앞에 붙는 도우미와 안전장치.
 *  - aide.find / click / set / fields: 흔한 일을 짧게. 누르거나 채운 곳에 잠깐 테두리를 그린다 (에이드의 커서: 진짜 마우스는 안 움직인다).
 *  - 실행하는 동안 스크립트가 누르는 제출·결제·삭제 버튼과 폼 제출은 막는다 (사람이 직접 누르는 것은 그대로 된다).
 *  - 비밀번호 칸은 건드리지 않는다. */
/** 채우는 동안 페이지 안 스크립트가 누르는 보내기 버튼과 폼 제출을 막는다. 사람이 직접 누르는 것(isTrusted)은 그대로 된다.
 *  막은 것은 window.__aideBlocked에 남는다. */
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
    /** 보이는 글자로 요소를 찾는다 (정확히 같은 것 먼저, 그다음 포함). sel로 종류를 좁힌다. */
    find(text, sel = 'button, a, label, [role=button], [role=option], [role=radio], [role=checkbox], input, textarea, select, summary') {
      const t = String(text).toLowerCase().trim(), all = [...document.querySelectorAll(sel)].filter(vis);
      return all.find((e) => txt(e).toLowerCase() === t) || all.find((e) => txt(e).toLowerCase().includes(t)) || all.find((e) => labelOf(e).toLowerCase().includes(t)) || null;
    },
    /** 누르기: 에이드의 검은 커서가 먼저 가서 누른다. await 하지 않아도 tab_run이 끝나기 전에 다 누른다. */
    click(e) { if (!e) throw new Error('aide.click: no element');
      const go = (async () => { await window.__aidePoint(e); ring(e); for (const k of ['mouseover', 'mousedown', 'mouseup']) e.dispatchEvent(new MouseEvent(k, { bubbles: true, cancelable: true, view: window })); e.click(); return true; })();
      pending.push(go); return go; },
    _pending: () => Promise.all(pending),
    /** 글 칸·select에 값을 넣는다 (React도 알아채게). 비밀번호 칸은 넣지 않는다. */
    set(e, value) { if (!e) throw new Error('aide.set: no element'); if (e.type === 'password') throw new Error('password fields are never filled');
      e.scrollIntoView({ block: 'center' }); ring(e); e.focus();
      const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, value);
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); e.blur(); return e.value; },
    /** 폼의 칸 목록: 종류, 질문, 지금 값, 필수 여부. 무엇이 비었는지 볼 때. */
    fields() { return [...document.querySelectorAll('input:not([type=hidden]):not([type=password]), textarea, select')].filter((e) => vis(e) || e.type === 'radio' || e.type === 'checkbox').slice(0, 200).map((e) => ({ type: e.type || e.tagName.toLowerCase(), label: labelOf(e), option: (e.type === 'radio' || e.type === 'checkbox') ? txt(e.closest('label') || e.parentElement).slice(0, 60) : undefined, value: (e.type === 'radio' || e.type === 'checkbox') ? e.checked : String(e.value || '').slice(0, 80), required: e.required || e.getAttribute('aria-required') === 'true' || undefined })); },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    _off() { document.removeEventListener('click', onClick, true); document.removeEventListener('submit', onSubmit, true); HTMLFormElement.prototype.submit = fs; HTMLFormElement.prototype.requestSubmit = fr; },
  };
})();`;

/** 코드에 있으면 실행하지 않는 것: 비밀번호·쿠키·저장소, 밖으로 보내는 통신, 코드 안에서 코드 만들기. */
const TAB_DENY = /password|\.cookie|localStorage|sessionStorage|indexedDB|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\bfetch\s*\(|\bimport\s*\(|\beval\s*\(|new\s+Function\b|navigator\.(credentials|clipboard|serviceWorker)|window\.open|location\.(href|assign|replace)\s*[=(]|\.src\s*=|document\.write/i;

/** 모델이 쓴 코드(async 함수의 몸통)를 탭에서 돌린다. { result, blocked } 또는 거절 이유. */
export async function tabRun(url: string, code: string): Promise<FillResult> {
  // 누르기는 aide.click 하나로 (검은 커서가 먼저 간다): 요소에 직접 .click()이나 마우스 이벤트를 보내는 코드는 돌리지 않는다
  const direct = /(?<!aide)\.click\(\s*\)|new\s+(Mouse|Pointer)Event\b/.exec(code);
  if (direct) return { ok: false, why: `누르기는 await aide.click(요소)로만 해 (에이드의 검은 커서가 가서 누른다). "${direct[0]}"는 안 돼.` };
  const bad = TAB_DENY.exec(code);
  if (bad) return { ok: false, why: `이 코드는 실행하지 않아요 ("${bad[0]}"): 비밀번호·쿠키·저장소, 다른 곳으로 보내는 통신, 주소 바꾸기, 코드 안에서 코드 만들기는 못 써요.` };
  return runAsync(url, `${POINTER_INSTALL}\n${TAB_LIB}\ntry { const result = await (async () => {\n${code}\n})(); await aide._pending(); await aide.sleep(150); return { result: result === undefined ? null : result, blocked: aide.blocked }; } finally { aide._off(); }`, undefined, "run", 60_000);
}
