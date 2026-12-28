// Button row above essay fields: clicking a text field on an application (textarea, long text field) brings up a small row right above it.
//   Shorter · Remove AI feel · Rewrite · [type your own instruction] · 🎤
// Clicking one rewrites just that field with answer.py --rewrite and fills it (rewriteAnswer). Submit is not pressed.
// 🎤 turns on Aide's listening: the next utterance becomes the instruction for this field (takeEssayInstruction).
// It attaches in two ways:
//  - Automation Chrome: attaches to each tab over CDP, injects the script, and receives clicks through Runtime.addBinding (the old path).
//  - User's Chrome (applications are filled here since 2026-11-22): injects the script with Apple Events, receives requests through an html attribute
//    (data-aide-essay-req), and returns status through an attribute (data-aide-essay-msg). The page world and the Apple Events world share the DOM.
//    When apply_fill finishes, it watches that application tab (watchChrome).
//  - Hand's tab (since 2026-12-06): the Application Writer fills in a background tab with the hand (ab). The row is injected into that tab
//    when the Writer finishes and when "open and view" is pressed (watchHand). There can be several tabs for the same posting, so it reads and writes by tab (target), not URL (ab.ts evalTab).
// 'Grounds' button: only when pressed, the 'From the posting / Company research / My memory' groups open below the field. Each line is 'this sentence ← this ground'.
//   command-center/aide/fill/grounds.py checks the grounds and keeps them in applications/<posting>.json. If there are none, it makes them once on the spot.
//   On Rewrite or Remove AI feel, answer.py --rewrite receives the original grounds and returns new ones.
// Salary field (2026-12-07): clicking it opens the grounds for that number right away, along with the 'Grounds' button. The lines are just source, posting, resume, and one line of judgment
//   (keep what is shown to a minimum. The entered value is visible in the field, so only the field is highlighted). It only reads what grounds.py `salary` wrote before the salary was entered. There are no rewrite buttons.
//   For pick lists (select, combobox), only the button appears so the list is not covered, and it has to be pressed to open.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { targets, type Target } from "./cdp.js";
import { rewriteAnswer, rewriteAnswerChrome } from "./apply-fill.js";
import * as ae from "./chrome-ae.js";
import * as hand from "./v2/ab.js";
import * as mem from "./aide-memory.js";
import { act } from "./act.js";
import { AIDE_ROOT, CC_AIDE_DIR, CC_DIR, FILL_DIR as FILL_DIR_FN } from "./install-root.js";

const BINDING = "__aideEssay";
const SKIP = (url: string) => !/^https?:/.test(url) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);
const KO = !(process.env.VS_LOCALE ?? "ko-KR").toLowerCase().startsWith("en");
const t = (ko: string, en: string) => (KO ? ko : en);

// Instructions the buttons send (in English because the model reads them)
const PRESETS: Record<string, string> = {
  short: "Make it about 30% shorter. Keep the single strongest point and its evidence.",
  human: "Make it read like a person wrote it: do not quote or paraphrase the job posting, no hook opener, no em-dashes, no rule-of-three lists, no closing summary line. Plain, specific words.",
  fresh: "Write a fresh answer from a different angle than the current one (another project or another moment), same length.",
};

/** The bar's version: a tab still holding an older bar (Aide was updated while it stayed open) gets this one instead. */
// 8 (2026-12-08): fields inside a page's own shadow roots (SmartRecruiters' spl-textarea) get the bar too.
// 9 (2026-12-08): a tab read by attribute ignores a CDP binding the old path left in it (the salary box and grounds were off).
// 10 (2026-12-09): a salary field whose label is not tied to it is known by its own name (ExampleATS: name=salaryExpectation).
const V = 10;
// Each version talks on its own attributes, so an older bar (or an older Aide still running) never takes the other's messages.
const MSG = `data-aide-essay-msg-${V}`; // Aide → page
const REQ = `data-aide-essay-req-${V}`; // page → Aide
const ON = `data-aide-essay-v${V}`;     // this bar is in the page (gone after a reload)

export const WIDGET = `(() => {
  if (window.top !== window || window.__aideEssayOn >= ${V}) return;
  // a bar from before Aide was updated (the tab stayed open): hidden for good. Its listeners stay, so it talks on the old channel.
  if (window.__aideEssayOn) for (const e of document.documentElement.children) if (e.shadowRoot && e.shadowRoot.querySelector('.b .orb, .mk') && e.getAttribute('data-aide-essay-host') !== '${V}') {
    const st = document.createElement('style'); st.textContent = ':host{display:none!important}'; e.shadowRoot.appendChild(st); }
  window.__aideEssayOn = ${V};
  document.documentElement.setAttribute('${ON}', '1'); // a mark that is visible from the Apple Events side too (gone after a reload)
  const L = ${JSON.stringify({ short: t("짧게", "Shorter"), human: t("AI 티 빼기", "Less AI"), fresh: t("다시 쓰기", "Rewrite"), basis: t("근거", "Sources"), ph: t("어떻게 고칠까요?", "How should I change it?"), busy: t("고쳐 쓰는 중…", "Rewriting…"), mic: t("말로 지시", "Say it"), send: t("보내기", "Send"), done: t("고쳤어요", "Done"),
    gJ: t("공고에서", "From the posting"), gC: t("회사 조사", "Company research"), gM: t("내 기억", "My memory"), none: t("이 문장에 남은 근거가 없어요.", "No sources kept for this sentence."), close: t("닫기", "Close"),
    nth: t("번째 문장", ""), sent: t("문장", "Sentence"), other: t("다른 페이지", "Other page"), notHere: t("이 페이지에 없어요: 누르면 공고 페이지에서 보여요", "Not on this page: press to see it on the posting"),
    open: t("커맨드 센터에서 보기", "Open in Command Center"), src: t("출처 열기", "Open source"), resume: t("이력서 · 읽기만", "Resume · read only"),
    save: t("저장", "Save"), saved: t("저장했어요", "Saved"), changed: t("근거가 바뀜: 이 답은 예전 값으로 썼어요. 고치려면 '다시 쓰기'", "Source changed: this answer used the old value. Press Rewrite to update it"),
    saveFail: t("저장하지 못했어요", "Could not save"), all: t("모두 보기", "Show all"), off: t("근거 표시 끄기", "Hide sources"),
    prevS: t("이전 문장", "Previous sentence"), nextS: t("다음 문장", "Next sentence"), edit: t("이 자리에서 고치기", "Edit here"),
    wJ: t("공고", "Posting"), wC: t("회사 조사", "Company research"), wR: t("이력서", "Resume"), wP: t("프로필", "Profile"),
    goJ: t("공고의 그 대목으로", "Go to the passage"), goR: t("이력서 열기", "Open the resume"),
    sSrc: t("출처", "Source"), sWhy: t("판단", "So"), sNone: t("남은 근거가 없어요.", "No sources kept."), sEst: t("없음 · 추정", "none · estimate"),
    sUser: t("직접 말한 금액", "your number"), sWas: t("조사값", "researched"),
    meets: { yes: '', partly: t("일부", "partly"), no: t("없음", "not met") } })};
  const isEssay = (e) => e && !e.disabled && !e.readOnly && (e.tagName === 'TEXTAREA' ||
    (e.tagName === 'INPUT' && /^(text|)$/.test(e.type) && (e.value || '').length > 80));
  // the expected-salary field (the same words the hand guards, src/v2/bin/ab); a current-salary field has nothing kept
  const SAL = /salary|compensation|remuneration|rémunération|salaire|gehalt|vergütung|pay expectation|expected pay|desired pay|wage|\\bctc\\b|\\bote\\b|stipendio|salario|연봉|급여/i;
  // Which way requests go, read at each use: the old automation path's CDP binding, or the html attribute Aide reads.
  // Aide's own Chrome is both (2026-12-08, Beta: the Writer's tab got the binding from sync(), so the salary box and
  // Sources were off there). A tab Aide reads by attribute says so (window.__aideEssayVia = 'attr'), and the binding is ignored.
  const viaCdp = () => typeof window.${BINDING} === 'function' && window.__aideEssayVia !== 'attr';
  const isSalary = (e) => {
    if (!e || e.disabled || !e.getAttribute || viaCdp()) return false;
    const combo = e.getAttribute('role') === 'combobox';
    if (!(combo || e.tagName === 'SELECT' || e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && /^(text|number|tel|)$/.test(e.getAttribute('type') || '')))) return false;
    let l = labelOf(e); if (l.length > (e.tagName === 'TEXTAREA' ? 120 : 220)) return false;
    // a label not tied to its field (2026-12-09, ExampleATS/Initech: "Expected Salary" beside it, the placeholder "e.g. 12,000"
    // read as the label): the field's own name, as the hand's guard reads it (src/v2/bin/ab field_name)
    if (!SAL.test(l)) l = [e.getAttribute('name'), e.id].filter(Boolean).join(' ');
    return SAL.test(l) && !/current|actuel|aktuell|현재/i.test(l);
  };
  // A field can sit in the page's own shadow root (2026-12-08, SmartRecruiters' spl-textarea): the page's events name its host,
  // document.activeElement is the host, and document.querySelector does not reach inside. These look through open ones.
  const fieldOf = (ev) => (ev.composedPath && ev.composedPath()[0]) || ev.target;
  const deepActive = () => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a; };
  const deepFind = (sel, r = document) => { const hit = r.querySelector(sel); if (hit) return hit;
    for (const e of r.querySelectorAll('*')) if (e.shadowRoot && e !== host) { const x = deepFind(sel, e.shadowRoot); if (x) return x; } return null; };
  const labelOf = (e) => {
    const r = e.getRootNode && e.getRootNode(), h = r && r !== document && r.host ? r.host : null;
    const own = e.labels && e.labels[0];
    const byFor = !own && e.id && (h ? r : document).querySelector('label[for="' + CSS.escape(e.id) + '"]');
    const lab = own || byFor || e.closest('label') || e.closest('[class*=field], [class*=question], fieldset')?.querySelector('label, legend, [class*=label]');
    // nothing inside its shadow root: the host's own label, or the light page around the host
    const hostLab = h && !lab ? (h.getAttribute('label') || h.getAttribute('aria-label') || labelOf(h)) : '';
    return ((lab && lab.innerText) || hostLab || e.getAttribute('aria-label') || e.placeholder || e.name || '').trim();
  };
  // Tone: same as the Aide overlay and Command Center. Translucent paper + navy text + one blue accent, Wanted Sans, line icons instead of emoji.
  const STYLE = \`
      :host{--ink:#191f28;--ink-3:#4e5968;--ink-5:#8b95a1;--line:rgba(15,42,74,.12);--accent:#598cff;
            --accent-tint:rgba(89,140,255,.1);--good:#12a160;--warn:#c27c0e;--rec:#db2626;--ease:cubic-bezier(.16,1,.3,1);
            --sans:"Wanted Sans","Apple SD Gothic Neo","Noto Sans KR",sans-serif}
      .b,.pop{background:rgba(249,250,251,.94);backdrop-filter:blur(18px) saturate(1.4);-webkit-backdrop-filter:blur(18px) saturate(1.4);
         border-radius:12px;box-shadow:inset 0 0 0 .5px var(--line),0 10px 28px -12px rgba(15,42,74,.32);animation:in .28s var(--ease)}
      .b{display:flex;align-items:center;gap:2px;padding:4px;font:500 12.5px/1 var(--sans);color:var(--ink)}
      @keyframes in{from{opacity:0;transform:translateY(-4px) scale(.98)}}
      .orb{width:18px;height:18px;border-radius:50%;flex:none;margin:0 4px 0 2px;
           background:radial-gradient(circle at 35% 30%,#9cc2ff,#598cff 55%,#7a68e6)}
      button{all:unset;box-sizing:border-box;cursor:pointer;height:28px;padding:0 10px;border-radius:8px;white-space:nowrap;
             display:inline-flex;align-items:center;gap:5px;transition:background-color .15s var(--ease),color .15s var(--ease)}
      button:hover{background:var(--accent-tint);color:#2f62d8}
      button:active{background:rgba(89,140,255,.18)}
      button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
      .sep{width:1px;height:16px;background:var(--line);margin:0 4px;flex:none}
      .ask{display:flex;align-items:center;height:28px;border-radius:8px;background:#fff;box-shadow:inset 0 0 0 .5px var(--line);padding:0 2px 0 9px}
      .ask:focus-within{box-shadow:inset 0 0 0 1px var(--accent)}
      input{all:unset;font:500 12.5px var(--sans);color:var(--ink);width:150px}
      input::placeholder{color:var(--ink-5)}
      .ic{width:24px;height:24px;padding:0;justify-content:center;border-radius:50%}
      .go{background:var(--ink);color:#fff}
      .go:hover{background:#333d4b;color:#fff}
      .go[disabled]{background:rgba(25,31,40,.16);pointer-events:none}
      .mic{color:var(--accent)}
      .mic.on{background:var(--rec);color:#fff;animation:pulse 1.2s ease-in-out infinite}
      @keyframes pulse{50%{box-shadow:0 0 0 4px rgba(219,38,38,.18)}}
      svg{width:13px;height:13px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
      .msg{display:none;align-items:center;gap:7px;height:28px;padding:0 10px 0 2px;color:var(--ink-3)}
      .msg.ok{color:var(--good)}
      .spin{width:11px;height:11px;border-radius:50%;border:1.5px solid rgba(89,140,255,.25);border-top-color:var(--accent);animation:sp .8s linear infinite}
      @keyframes sp{to{transform:rotate(360deg)}}
      .tools{display:contents}
      .sal .tools > :not([data-k="basis"]){display:none}
      .pop .rw.two .wv{white-space:normal;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
      .busy .tools,.said .tools{display:none}
      .busy .msg,.said .msg{display:inline-flex}
      .bs.on{background:var(--accent-tint);color:#2f62d8}
      /* one <> per sentence, beside the line it ends on */
      .w{display:flex;flex-direction:column;align-items:flex-end;gap:6px}
      .ms{display:inline-flex;align-items:center;gap:2px}
      .ms:empty{display:none}
      .mk{flex:none;height:22px;min-width:34px;padding:0 6px;gap:3px;border-radius:11px;font:600 11px/1 var(--sans);color:#2f62d8;
          background:rgba(234,241,255,.96);box-shadow:inset 0 0 0 .5px rgba(89,140,255,.45),0 2px 6px -3px rgba(15,42,74,.3);justify-content:center}
      .mk .n{color:var(--ink-5);font-weight:500}
      .mk.none{color:var(--ink-5);background:rgba(249,250,251,.9);box-shadow:inset 0 0 0 .5px var(--line)}
      .mk.on{background:var(--accent);color:#fff} .mk.on .n{color:rgba(255,255,255,.8)}
      .mk.chg{box-shadow:inset 0 0 0 1px var(--warn)}
      .pop{position:relative;width:380px;max-height:380px;overflow:auto;padding:8px 8px 6px;font:500 12.5px/1.45 var(--sans);color:var(--ink);background:#fbfcfd}
      .nv{width:24px;height:24px;padding:0;justify-content:center;border-radius:50%}
      .nv[disabled]{opacity:.3;pointer-events:none}
      .pos{font:600 11px/1 var(--sans);color:var(--ink-3);min-width:26px;text-align:center;font-variant-numeric:tabular-nums}
      .pop .rw{display:flex;align-items:center;gap:6px;padding:4px 4px 4px 6px;border-radius:8px;min-height:28px}
      .pop .rw:hover{background:rgba(15,42,74,.04)}
      .pop .rw .wk{flex:none;font-weight:600;color:var(--ink-3)}
      .pop .rw .sep2{flex:none;color:var(--ink-5)}
      .pop .rw .wv{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .pop .rw.chg .wv{color:var(--warn)}
      .pop .sm{flex:none;width:24px;height:24px;padding:0;justify-content:center;border-radius:6px;color:var(--ink-3)}
      .pop h5{margin:8px 6px 2px;font:600 11px var(--sans);color:var(--ink-5);letter-spacing:.02em}
      .pop .ln{display:flex;width:100%;height:auto;padding:4px 6px;white-space:normal;line-height:1.45;align-items:flex-start;gap:6px}
      .pop .ln .g{flex:1}
      .pop .tag{flex:none;font:600 10px/16px var(--sans);color:var(--ink-5);padding:0 5px;border-radius:5px;box-shadow:inset 0 0 0 .5px var(--line)}
      .pop .ln.miss .g{color:var(--ink-3)}
      .pop .mem{margin:2px 6px 6px;padding:6px 8px;border-radius:8px;background:#fff;box-shadow:inset 0 0 0 .5px var(--line)}
      .pop .mem .k{font:600 10.5px var(--sans);color:var(--ink-5);margin-bottom:3px}
      .pop .mem textarea{all:unset;display:block;width:100%;box-sizing:border-box;min-height:20px;font:500 12.5px/1.45 var(--sans);color:var(--ink);white-space:pre-wrap;field-sizing:content}
      .pop .mem .row{display:flex;align-items:center;gap:8px;margin-top:4px}
      .pop .mem .row button{height:24px;padding:0 9px;font-weight:600}
      .pop .mem .sv{background:var(--ink);color:#fff} .pop .mem .sv:hover{background:#333d4b;color:#fff}
      .pop .mem .st{color:var(--good);font-size:11.5px}
      .pop .mem .st.bad{color:var(--rec)}
      .pop .mem.ro{color:var(--ink-3);white-space:pre-wrap}
      .pop a{color:#2f62d8;cursor:pointer;text-decoration:underline;font-size:11.5px}
      .pop .chg{margin:4px 6px;padding:6px 8px;border-radius:8px;background:rgba(194,124,14,.08);color:var(--warn);font-size:11.5px}
      .pop .ft{display:flex;justify-content:space-between;padding:6px 6px 0;border-top:.5px solid var(--line);margin-top:6px}
      .pop .em{padding:6px;color:var(--ink-5)}
      @media (prefers-reduced-motion:reduce){.b,.pop,.mic.on,.spin{animation:none}}\`;
  let host, root, bar, input, cur = null, busy = false;
  // the sources layer: one <> per sentence of the field and the popover of one sentence (document coordinates)
  let lay, lroot, marks = null; // marks: { el, grounds, sents: [{text, start, end, gs}], open: index | -1 }
  let sal = null; // the salary box that is open: { el, rec }
  const mount = () => {
    if (host && document.documentElement.contains(host)) return;
    host = document.createElement('div'); host.setAttribute('data-aide-essay-host', '${V}');
    host.style.cssText = 'position:absolute;z-index:2147483647;display:none;';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = \`<style>\${STYLE}</style><div class="w"><div class="b"><span class="orb" aria-hidden="true"></span>
      <span class="tools">
        <button data-k="short">\${L.short}</button><button data-k="human">\${L.human}</button><button data-k="fresh">\${L.fresh}</button><button data-k="basis" class="bs">\${L.basis}</button><span class="ms" role="group" aria-label="\${L.basis}"></span>
        <span class="sep"></span>
        <span class="ask"><input placeholder="\${L.ph}" aria-label="\${L.ph}">
          <button class="ic mic" data-k="mic" title="\${L.mic}" aria-label="\${L.mic}"><svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>
          <button class="ic go" data-k="custom" title="\${L.send}" aria-label="\${L.send}" disabled><svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button>
        </span>
      </span><span class="msg" role="status"></span></div><div class="pop" role="dialog" style="display:none"></div></div>\`;
    bar = root.querySelector('.b'); input = root.querySelector('input');
    const msg = root.querySelector('.msg'), go = root.querySelector('.go'), mic = root.querySelector('.mic'), bs = root.querySelector('.bs');
    window.__aideEssayState = (state, text) => {
      // state: busy (rewriting) · listening (🎤 listening) · done (finished) · idle
      bar.classList.toggle('busy', state === 'busy');
      mic.classList.toggle('on', state === 'listening');
      bar.classList.toggle('said', state === 'done' || state === 'fail');
      msg.classList.toggle('ok', state === 'done');
      requestAnimationFrame(place); // when the width changes, line up the right edge again
      if (state === 'busy') clearMarks();
      msg.innerHTML = state === 'busy' ? '<span class="spin"></span>' + esc(text || L.busy)
        : state === 'fail' ? esc(text || '')
        : state === 'done' ? '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>' + esc(text || L.done) : '';
    };
    const send = (k, instruction) => {
      if (!cur || busy) return;
      if (k === 'basis' && marks && marks.el === cur) { clearMarks(); return; }
      if (k === 'basis' && bar.classList.contains('sal')) { if (sal) closeSal(); else askSalary(cur); return; }
      if (k === 'custom') { instruction = input.value.trim(); if (!instruction) return; input.value = ''; go.disabled = true; }
      const question = labelOf(cur);
      if (!cur.dataset.aideEssayFid) cur.dataset.aideEssayFid = 'f' + Math.random().toString(36).slice(2, 9);
      if (k === 'mic') { if (mic.classList.contains('on')) return; window.__aideEssayState('listening'); }
      else { busy = true; if (k !== 'basis') clearMarks(); window.__aideEssayState('busy', k === 'basis' ? ${JSON.stringify(t("근거 찾는 중…", "Finding sources…"))} : ''); }
      ask({ k, question, instruction: instruction || '', fid: cur.dataset.aideEssayFid, current: cur.value || '' });
    };
    root.querySelectorAll('.b button[data-k]').forEach((b) => b.addEventListener('mousedown', (ev) => { ev.preventDefault(); send(b.dataset.k); }));
    // the sentence buttons and the sources box live in the bar's own container
    root.addEventListener('mousedown', onLayer);
    root.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); closePop(); } });
    input.addEventListener('input', () => { go.disabled = !input.value.trim(); });
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); send('custom'); } });
    document.documentElement.appendChild(host);
  };
  const place = () => {
    if (cur && host) {
      const r = cur.getBoundingClientRect();
      // right below the field, aligned to its right edge (above it would cover the question text)
      host.style.left = Math.max(8, window.scrollX + r.right - (host.offsetWidth || 0)) + 'px';
      host.style.top = (window.scrollY + r.bottom + 6) + 'px';
    }
    placeMarks();
  };
  const show = (e) => {
    mount(); if (marks && marks.el !== e) clearMarks(); if (sal && sal.el !== e) closeSal();
    // the automation Chrome's path (CDP binding) has no grounds: the button is only where Aide reads requests from the page
    root.querySelector('.bs').style.display = viaCdp() ? 'none' : '';
    cur = e; const s = isSalary(e); bar.classList.toggle('sal', s); host.style.display = 'block'; place();
    // a salary field you type in: its grounds open at once; a list to choose from is left uncovered until Sources is pressed
    if (s && !sal && e.tagName !== 'SELECT' && e.getAttribute('role') !== 'combobox') askSalary(e);
  };
  const askSalary = (el) => {
    if (!el.dataset.aideEssayFid) el.dataset.aideEssayFid = 'f' + Math.random().toString(36).slice(2, 9);
    ask({ k: 'salary', question: labelOf(el), fid: el.dataset.aideEssayFid });
  };
  // the entered number stands out in its field while its box is open (the field's own style is put back after)
  let lit = null;
  const unlight = () => { if (lit) { lit.el.style.boxShadow = lit.was; lit = null; } };
  const light = (el) => { unlight(); lit = { el, was: el.style.boxShadow }; el.style.boxShadow = 'inset 0 0 0 100px rgba(89,140,255,.18), 0 0 0 1.5px #598cff'; };
  function closeSal() { if (!sal) return; sal = null; unlight(); root.querySelector('.bs').classList.remove('on'); closePop(); }
  const openLinkBtn = (attr, title) => '<button class="ic sm" ' + attr + ' title="' + esc(title) + '" aria-label="' + esc(title) + '">' + ICON.open + '</button>';
  // the same row as a written answer's source: "kind › one line ↗", the whole of it on hover
  const srow = (k, v, btn, full, cls) => '<div class="rw' + (cls ? ' ' + cls : '') + '" title="' + esc(full || v) + '"><span class="wk">' + esc(k) + '</span><span class="sep2">›</span><span class="wv">' + esc(v) + '</span>' + (btn || '') + '</div>';
  // what the field's own label already says (currency, gross) is not said again on a line
  const unsaid = (s, label) => {
    let out = String(s || '');
    for (const [has, words] of [[/EUR|€|유로/i, /\\s*(EUR|€|유로)/gi], [/USD|\\$|달러/i, /\\s*(USD|\\$|달러)/gi], [/GBP|£|파운드/i, /\\s*(GBP|£|파운드)/gi], [/PLN|zł/i, /\\s*(PLN|zł)/gi],
      [/gross|brut|세전/i, /\\s*(gross|brut|세전)/gi]]) if (has.test(label)) out = out.replace(words, '');
    return out.replace(/\\s{2,}/g, ' ').replace(/^[\\s·]+|[\\s·]+$/g, '');
  };
  const showSalary = (el, rec) => {
    mountLayer(); sal = { el, rec: rec || null };
    const p = lroot.querySelector('.pop'); root.querySelector('.bs').classList.add('on');
    if (!rec || !rec.value) p.innerHTML = '<div class="em">' + esc(L.sNone) + '</div>';
    else {
      if (el.value) light(el);
      const label = labelOf(el), links = rec.links || [], reqs = rec.requirements || [];
      let h = links.length ? links.map((x, i) => srow(x.site || L.sSrc, unsaid(x.says, label), openLinkBtn('data-slink="' + i + '"', L.src), x.says + '\\n' + x.url)).join('') : srow(L.sSrc, L.sEst);
      h += reqs.map((r, i) => srow(L.wJ, '“' + r.quote + '”', openLinkBtn('data-sreq="' + i + '"', L.goJ))
        + srow(r.kind === 'P' ? L.wP : L.wR, [L.meets[r.meets], unsaid(r.note, label)].filter(Boolean).join(' · '), '', [r.note, r.fact].filter(Boolean).join('\\n'))).join('');
      // the user's own number: the research above was for another one, so the line says whose this is
      const why = rec.by === 'user' ? L.sUser + (rec.researched ? ' (' + L.sWas + ' ' + Number(rec.researched).toLocaleString('en-US') + ')' : '') : unsaid(rec.why, label);
      if (why) h += srow(L.sWhy, why, '', '', 'two');
      p.innerHTML = h;
    }
    p.style.display = 'block'; p.scrollTop = 0; requestAnimationFrame(place);
  };
  const hide = () => { if (!busy && host && !marks) { closeSal(); host.style.display = 'none'; } };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const cut = (s, n) => { s = String(s || '').replace(/\\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const ask = (o) => { const req = JSON.stringify({ ...o, id: Date.now() + '-' + Math.random().toString(36).slice(2, 6) });
    // the CDP binding in the automation Chrome, an html attribute in the user's Chrome (Aide reads it from there)
    if (viaCdp()) window.${BINDING}(req); else document.documentElement.setAttribute('${REQ}', req); };

  // ---- sentences of the field and where each one ends on screen ----
  const norm = (s) => String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\\s+/g, ' ').trim();
  // a sentence ends at . ! ? followed by a space (not "86.3%"), or at a line break
  const splitSents = (v) => { const out = [];
    const push = (a, b) => { const raw = v.slice(a, b), lead = raw.length - raw.trimStart().length, t = raw.trim(); if (t) out.push({ text: t, start: a + lead, end: a + lead + t.length }); };
    let st = 0;
    for (let i = 0; i < v.length; i++) { const c = v[i];
      if (c === '\\n' || (/[.!?]/.test(c) && (i + 1 >= v.length || /\\s/.test(v[i + 1])))) { push(st, c === '\\n' ? i : i + 1); st = i + 1; } }
    push(st, v.length); return out; };
  // a copy of the field with the same box and font: where the character at idx sits (the field itself has no per-letter boxes)
  const caret = (ta, idx) => {
    const cs = getComputedStyle(ta), m = document.createElement('div');
    for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'textIndent', 'tabSize', 'paddingTop', 'paddingLeft', 'paddingRight', 'borderTopWidth', 'borderLeftWidth', 'borderRightWidth', 'borderStyle']) m.style[p] = cs[p];
    const pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
    Object.assign(m.style, { position: 'fixed', visibility: 'hidden', top: '0', left: '-99999px', pointerEvents: 'none', boxSizing: 'content-box', width: (ta.clientWidth - pl - pr) + 'px',
      whiteSpace: ta.tagName === 'TEXTAREA' ? 'pre-wrap' : 'pre', overflowWrap: 'break-word', height: 'auto', overflow: 'hidden' });
    m.textContent = ta.value.slice(0, idx); const sp = document.createElement('span'); sp.textContent = ta.value.slice(idx, idx + 1) || '.'; m.appendChild(sp);
    document.body.appendChild(m); const x = sp.offsetLeft, y = sp.offsetTop, h = sp.offsetHeight; m.remove();
    return { x: x - ta.scrollLeft, y: y - ta.scrollTop, h };
  };
  // one <> per sentence sits in the bar, right of Sources; the sources of one sentence open under the bar (never over the answer)
  const mountLayer = () => { mount(); lroot = root; };
  // The page never moves under the user (2026-12-06, the user asked for this): whatever showing the
  // sources does (a selection in the field, a re-render), the window and the field's scrolling boxes are put back where they were.
  const keepScroll = (el, fn) => {
    const boxes = []; for (let e = el && el.parentElement; e; e = e.parentElement) if (e.scrollHeight > e.clientHeight) boxes.push([e, e.scrollTop, e.scrollLeft]);
    const x = window.scrollX, y = window.scrollY;
    const back = () => { for (const [e, t, l] of boxes) if (e.scrollTop !== t || e.scrollLeft !== l) { e.scrollTop = t; e.scrollLeft = l; }
      if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y); };
    try { fn(); } finally { back(); requestAnimationFrame(back); setTimeout(back, 120); }
  };
  function clearMarks() {
    marks = null; sal = null; unlight(); if (lroot) { lroot.querySelector('.ms').innerHTML = ''; closePop(); }
    const bs = root && root.querySelector('.bs'); if (bs) bs.classList.remove('on');
    try { CSS.highlights && CSS.highlights.delete('aide-basis'); } catch (e) {}
  }
  // grounds: [{kind: J|C|P|R, sentence, text, url?, key?, ref?}]. In the bar, right of Sources: ‹ n/N › (2026-12-06;
  // ‹ › are previous/next buttons). › from the start is the first sentence; each press moves one sentence, no wrap at either end. The
  // sentence is selected in the field and its sources open under the bar.
  const ICON = { open: '<svg viewBox="0 0 24 24"><path d="M7 17L17 7M8 7h9v9"/></svg>', edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>',
    prev: '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>', next: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>' };
  const showMarks = (el, grounds) => {
    mountLayer(); clearMarks();
    const sents = splitSents(el.value).map((s) => ({ ...s, gs: [] }));
    for (const g of grounds || []) {
      const want = norm(g.sentence); if (!want) continue;
      const s = sents.find((x) => norm(x.text) === want) || sents.find((x) => norm(x.text).includes(want) || want.includes(norm(x.text)));
      if (s) s.gs.push(g);
    }
    marks = { el, grounds: grounds || [], sents, open: -1 };
    el.scrollTop = 0; // from the first sentence
    lroot.querySelector('.ms').innerHTML = '<button class="ic nv" data-nav="-1" title="' + esc(L.prevS) + '" aria-label="' + esc(L.prevS) + '">' + ICON.prev + '</button>'
      + '<span class="pos" aria-live="polite"></span>'
      + '<button class="ic nv" data-nav="1" title="' + esc(L.nextS) + '" aria-label="' + esc(L.nextS) + '">' + ICON.next + '</button>';
    navState();
    root.querySelector('.bs').classList.add('on');
    requestAnimationFrame(place);
  };
  function navState() {
    if (!marks || !lroot) return; const n = marks.sents.length, i = marks.open;
    lroot.querySelector('.pos').textContent = (i >= 0 ? i + 1 : '–') + '/' + n;
    lroot.querySelector('[data-nav="-1"]').disabled = i <= 0;
    lroot.querySelector('[data-nav="1"]').disabled = i >= n - 1;
  }
  function placeMarks() {}
  function closePop() { if (!lroot) return; const p = lroot.querySelector('.pop'); p.style.display = 'none'; p.innerHTML = ''; requestAnimationFrame(place); }
  const memValue = (g) => { const k = String(g.key || '').split('.').slice(1).join('.'); const t = String(g.text || '');
    return k && t.startsWith(k + ':') ? t.slice(k.length + 1).trim() : t.replace(/^- /, ''); };
  // where a source is, in one line: "Posting › …", "Resume › Project X", "Profile › experience.years_total"
  const where = (g) => {
    if (g.kind === 'J') return [L.wJ, '“' + cut(g.text, 70) + '”'];
    if (g.kind === 'C') { let h = ''; try { h = new URL(g.url).host.replace(/^www\\./, ''); } catch (e) {} return [L.wC, (h ? h + ' · ' : '') + cut(g.text, 50)]; }
    if (g.kind === 'R') return [L.wR, cut(String(g.text || '').split('\\n')[0].split(/\\s{2,}|\\s\\|\\s/)[0], 50)];
    return [L.wP, String(g.key || '')];
  };
  const openPop = (i) => {
    if (!marks) return; const s = marks.sents[i]; if (!s) return;
    marks.open = i; navState();
    // the sentence itself is shown selected in the field (nothing in it changes), scrolled into the field's view
    const el = marks.el;
    try { if (document.activeElement !== el) el.focus({ preventScroll: true }); el.setSelectionRange(s.start, s.end); } catch (e) {}
    const c0 = caret(el, s.start), c1 = caret(el, Math.max(s.start, s.end - 1));
    if (c0.y < 0 || c1.y + c1.h > el.clientHeight) el.scrollTop = Math.max(0, el.scrollTop + c0.y - (parseFloat(getComputedStyle(el).paddingTop) || 0));
    const order = { J: 0, C: 1, P: 2, R: 3 };
    const rows = s.gs.slice().sort((a, b) => order[a.kind] - order[b.kind]).map((g) => { const gi = marks.grounds.indexOf(g); const [k, v] = where(g);
      const full = g.kind === 'C' && g.url ? g.text + '\\n' + g.url : String(g.text || '');
      return '<div class="rw' + (g.changed ? ' chg' : '') + '" data-row="' + gi + '" title="' + esc(full) + '"><span class="wk">' + esc(k) + '</span><span class="sep2">›</span><span class="wv">' + esc(v) + '</span>'
        + (g.kind === 'P' ? '<button class="ic sm" data-edit="' + gi + '" title="' + esc(L.edit) + '" aria-label="' + esc(L.edit) + '">' + ICON.edit + '</button>' : '')
        + '<button class="ic sm" data-go="' + gi + '" title="' + esc(g.kind === 'J' ? L.goJ : g.kind === 'C' ? L.src : g.kind === 'R' ? L.goR : L.open) + '" aria-label="' + esc(L.open) + '">' + ICON.open + '</button></div>'
        + (g.kind === 'P' ? '<div class="mem" data-mem="' + gi + '" style="display:none"><textarea rows="1" spellcheck="false">' + esc(memValue(g)) + '</textarea>'
          + '<div class="row"><button class="sv" data-save="' + gi + '">' + L.save + '</button><span class="st"></span></div></div>' : ''); }).join('');
    const p = lroot.querySelector('.pop');
    // the sentence itself is the one selected in the field: the box holds only what it rests on
    p.innerHTML = (s.gs.some((g) => g.changed) ? '<div class="chg">' + esc(L.changed) + '</div>' : '') + (rows || '<div class="em">' + esc(L.none) + '</div>');
    p.style.display = 'block'; requestAnimationFrame(place);
  };
  function onLayer(ev) {
    const t = ev.target;
    if (t.closest('textarea')) return; // typing a memory value: the field keeps it
    if (sal && t.closest('.pop')) { // the salary box: its links, and nothing in it takes the field's focus
      ev.preventDefault();
      const a = t.closest('[data-slink]'), q = t.closest('[data-sreq]');
      if (a) return ask({ k: 'open', url: sal.rec.links[Number(a.dataset.slink)].url });
      if (q) { const quote = sal.rec.requirements[Number(q.dataset.sreq)].quote, r = findRange(quote); return r ? mark(r) : ask({ k: 'goto', quote }); }
      return;
    }
    const b = t.closest('[data-nav], [data-go], [data-edit], [data-save]'); if (!b) return;
    ev.preventDefault();
    if (!marks) return;
    if (b.dataset.nav != null) { const n = marks.sents.length; const i = Math.max(0, Math.min(n - 1, marks.open + Number(b.dataset.nav)));
      if (marks.open < 0 && Number(b.dataset.nav) < 0) return; // nothing before the start
      return keepScroll(marks.el, () => openPop(i)); }
    const g = marks.grounds[Number(b.dataset.go ?? b.dataset.edit ?? b.dataset.save)]; if (!g) return;
    if (b.dataset.edit != null) { const m = lroot.querySelector('.mem[data-mem="' + b.dataset.edit + '"]'); if (m) { const on = m.style.display === 'none'; m.style.display = on ? 'block' : 'none';
      if (on) { const ta = m.querySelector('textarea'); ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); } } return; }
    if (b.dataset.save != null) { const box = b.closest('.mem'); const v = box.querySelector('textarea').value.trim(); box.querySelector('.st').textContent = '…';
      return ask({ k: 'edit', key: g.key, text: v, fid: marks.el.dataset.aideEssayFid, question: labelOf(marks.el) }); }
    // ↗: the place the source is
    if (g.kind === 'J') { const r = findRange(g.text); if (r) return mark(r); return ask({ k: 'goto', quote: g.text }); } // another page: the posting's own tab
    if (g.kind === 'C' && g.url) return ask({ k: 'open', url: g.url });
    if (g.kind === 'P') return ask({ k: 'open', url: 'http://127.0.0.1:8800/#svc=jobapply/material&entry=' + encodeURIComponent(g.key || '') });
    if (g.kind === 'R') return ask({ k: 'resume' });
  }
  // the posting's words on this page: matched with spacing ignored, highlighted without touching the page's DOM
  const findRange = (q) => {
    const part = String(q || '').split(/\\.\\.\\.|…/).map((x) => x.trim()).filter((x) => x.length >= 4)[0] || String(q || '');
    const fold = (c) => c.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-');
    const want = fold(part).replace(/\\s+/g, ''); if (!want) return null;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => { const p = n.parentElement;
      return !p || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/.test(p.tagName) || (host && host.contains(p)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; } });
    let s = ''; const map = [];
    for (let n; (n = w.nextNode());) { const t = n.nodeValue; for (let i = 0; i < t.length; i++) { if (/\\s/.test(t[i])) continue; s += fold(t[i]); map.push([n, i]); } }
    const at = s.indexOf(want); if (at < 0) return null;
    const r = document.createRange(); const a = map[at], b = map[at + want.length - 1];
    r.setStart(a[0], a[1]); r.setEnd(b[0], b[1] + 1); return r;
  };
  window.__aideEssayFind = (q) => { const r = findRange(q); if (r) mark(r); return !!r; }; // Aide calls it in the posting's own tab
  const mark = (r) => {
    if (!document.getElementById('aide-basis-style')) { const st = document.createElement('style'); st.id = 'aide-basis-style';
      st.textContent = '::highlight(aide-basis){background-color:rgba(89,140,255,.28);color:inherit}'; (document.head || document.documentElement).appendChild(st); }
    try { if (window.CSS && CSS.highlights && window.Highlight) CSS.highlights.set('aide-basis', new Highlight(r)); } catch (e) {}
    const el = r.startContainer.parentElement; if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && sal) return closeSal(); if (ev.key === 'Escape' && marks) { if (marks.open >= 0) closePop(); else { clearMarks(); hide(); } } }, true);
  // (the bar's own fields, e.g. a memory value in its popover, are not a form's field)
  document.addEventListener('focusin', (ev) => { const f = fieldOf(ev); if (root && f.getRootNode && f.getRootNode() === root) return; if (isSalary(f) || isEssay(f)) show(f); }, true);
  document.addEventListener('focusout', (ev) => {
    setTimeout(() => { const a = document.activeElement, d = deepActive(); if (!busy && a !== host && a !== lay && !isEssay(d) && !isSalary(d)) hide(); }, 150);
  }, true);
  // the field edited by hand: the sentences moved, so the <> go (press Sources again)
  document.addEventListener('input', (ev) => { if (marks && fieldOf(ev) === marks.el) clearMarks(); }, true);
  window.addEventListener('scroll', place, true); window.addEventListener('resize', place);
  window.__aideEssayDone = (ok, msg) => {
    busy = false; if (!bar) return;
    window.__aideEssayState(ok ? 'done' : 'fail', msg);
    setTimeout(() => { if (!busy) window.__aideEssayState('idle'); }, 2400);
  };
  window.__aideEssayBusy = () => { busy = true; bar && window.__aideEssayState('busy'); };
  // the user's Chrome: Aide sends the state through an html attribute {state: busy|done|fail|basis|edited, text, grounds?}
  new MutationObserver(() => {
    const raw = document.documentElement.getAttribute('${MSG}'); if (!raw) return;
    document.documentElement.removeAttribute('${MSG}');
    let m = {}; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m.state === 'basis') { busy = false; if (!bar) return; window.__aideEssayState('idle');
      const el = (m.fid && deepFind('[data-aide-essay-fid="' + m.fid + '"]')) || cur;
      if (el) keepScroll(el, () => { if (el !== cur) show(el); if (host) host.style.display = 'block'; showMarks(el, m.grounds || []); }); return; }
    if (m.state === 'salary') { // the grounds of the salary field the user is on (they may have moved on: then nothing)
      if (bar && cur && bar.classList.contains('sal') && cur.dataset.aideEssayFid === m.fid && host.style.display !== 'none') keepScroll(cur, () => showSalary(cur, m.salary));
      return; }
    if (m.state === 'edited') { // a memory value saved from the popover: every <> of that entry shows the source changed
      if (marks) { for (const g of marks.grounds) if (g.key === m.key && m.ok) { g.changed = true; g.text = m.text; }
        const i = marks.open; if (m.ok) { showMarks(marks.el, marks.grounds); if (i >= 0) openPop(i); }
        const box = lroot && [...lroot.querySelectorAll('.mem[data-mem]')].find((b) => (marks.grounds[Number(b.dataset.mem)] || {}).key === m.key);
        if (box) { const s2 = box.querySelector('.st'); s2.textContent = m.ok ? L.saved : L.saveFail; s2.classList.toggle('bad', !m.ok); } }
      return; }
    if (m.state === 'busy') { window.__aideEssayBusy(); if (m.text) window.__aideEssayState('busy', m.text); }
    else window.__aideEssayDone(m.state === 'done', m.text || '');
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['${MSG}'] });
})()`;

type Sock = { ws: WebSocket; seq: number; call: (method: string, params?: any) => void };
const socks = new Map<string, Sock>();

/** The field where 🎤 was pressed: the next utterance is used as the instruction for this field (within 1 minute) */
let micFor: { tab: string; question: string; at: number; io?: Io; req?: any } | null = null;
let onMic: (() => void) | null = null;

async function run(tabId: string, question: string, instruction: string) {
  const s = socks.get(tabId);
  const done = (ok: boolean, msg = "") => s?.call("Runtime.evaluate", { expression: `window.__aideEssayDone && window.__aideEssayDone(${ok}, ${JSON.stringify(msg)})` });
  try {
    const cur = (await targets()).find((x) => x.id === tabId);
    if (!cur) return done(false, t("탭을 못 찾았어요", "Tab not found"));
    const r = await rewriteAnswer(cur, question, instruction);
    const ok = /^(고쳐 썼어요|Rewritten)/.test(r);
    done(ok, ok ? "" : r.split("\n")[0]);
  } catch (e: any) {
    done(false, t("고치지 못했어요", "Could not rewrite"));
    console.log(`  (essay rewrite failed: ${e?.message ?? e})`);
  }
}

function attach(tg: Target) {
  const ws = new WebSocket(tg.webSocketDebuggerUrl);
  const s: Sock = { ws, seq: 0, call: (method, params = {}) => ws.send(JSON.stringify({ id: ++s.seq, method, params })) };
  socks.set(tg.id, s);
  ws.onopen = () => {
    s.call("Runtime.enable");
    s.call("Page.enable");
    s.call("Runtime.addBinding", { name: BINDING });
    s.call("Page.addScriptToEvaluateOnNewDocument", { source: WIDGET });
    s.call("Runtime.evaluate", { expression: WIDGET });
  };
  ws.onmessage = (m) => {
    const r = JSON.parse(String(m.data));
    if (r.method !== "Runtime.bindingCalled" || r.params?.name !== BINDING) return;
    let req: any = {};
    try { req = JSON.parse(r.params.payload); } catch { return; }
    // this path only rewrites (and the mic): anything else (sources, salary, links) is the attribute path's
    if (!req.question || !/^(short|human|fresh|custom|mic)$/.test(String(req.k))) return;
    if (req.k === "mic") {
      micFor = { tab: tg.id, question: req.question, at: Date.now() };
      onMic?.();
      return;
    }
    void run(tg.id, req.question, req.k === "custom" ? req.instruction : PRESETS[req.k] ?? req.instruction);
  };
  ws.onclose = () => socks.delete(tg.id);
  ws.onerror = () => socks.delete(tg.id);
}

/**
 * If this is what was said after 🎤, use it as the instruction for that field and return true. coworker's handle() calls it first thing.
 * A spoken instruction is passed to the model as is (the model understands Korean instructions too).
 */
export function takeEssayInstruction(text: string): boolean {
  if (!micFor || Date.now() - micFor.at > 60_000) { micFor = null; return false; }
  const { tab, question, io, req } = micFor;
  micFor = null;
  if (io) { void handle(io, JSON.stringify({ ...req, k: "custom", instruction: text })); return true; }
  socks.get(tab)?.call("Runtime.evaluate", { expression: "window.__aideEssayBusy && window.__aideEssayBusy()" });
  void run(tab, question, text);
  return true;
}

// ---------- User's Chrome: exchange through the page and html attributes (used by both the Apple Events path and the hand's tab path) ----------
// read by attribute: the tab is told so each time (a binding the old CDP path put there is then not used: WIDGET viaCdp)
const READ_REQ = `(() => { window.__aideEssayVia = 'attr'; const r = document.documentElement.getAttribute('${REQ}'); if (!r) return document.documentElement.hasAttribute('${ON}') ? '' : 'GONE'; document.documentElement.removeAttribute('${REQ}'); return r; })()`;
const STATE_JS = (m: Record<string, unknown>) => `document.documentElement.setAttribute('${MSG}', ${JSON.stringify(JSON.stringify(m))}); 1`;
/** What the posting page says, as a person reads it (the bar itself is in a shadow root, the answers in fields: neither is in it). */
const PAGE_TEXT = `(document.body ? document.body.innerText : '').slice(0, 40000)`;
/** The one field the bar was over (marked by the widget), set the way a person's typing sets it (frameworks hear input/change). */
const PUT_JS = (fid: string, v: string) => `(() => {
  const sel = '[data-aide-essay-fid=' + ${JSON.stringify(JSON.stringify(fid))} + ']';
  const find = (r) => { const hit = r.querySelector(sel); if (hit) return hit; for (const x of r.querySelectorAll('*')) if (x.shadowRoot) { const y = find(x.shadowRoot); if (y) return y; } return null; };
  const e = find(document); if (!e) return 'gone'; // the field may be in the page's own shadow root
  const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(v)});
  // composed: the component around a shadow-root field hears it too
  e.dispatchEvent(new Event('input', { bubbles: true, composed: true })); e.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  return e.value === ${JSON.stringify(v)} ? 'ok' : 'differs';
})()`;

/** One tab the bar is in: how to run code there, and which posting it is (applications/<posting>.json keeps the grounds). */
export type Io = { id: string; eval: (js: string) => Promise<any>; posting: string; title: string; form: () => Promise<string>; rewrite?: (question: string, instruction: string) => Promise<string> };

const FILL_DIR = () => FILL_DIR_FN();
/** A Python script of the fill engine, without blocking Aide (a rewrite takes 20-60 s). */
function py(args: string[], input?: unknown, timeoutMs = 300_000): Promise<any> {
  return new Promise((res) => {
    const c = spawn("python3", args, { cwd: FILL_DIR(), env: { ...process.env, AIDE_HOME: mem.AIDE_HOME() } });
    let out = "", err = "";
    const kill = setTimeout(() => c.kill("SIGTERM"), timeoutMs);
    c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { err += d; });
    c.on("close", () => { clearTimeout(kill); try { res(JSON.parse(out.trim().split("\n").pop() || "null")); } catch { console.log(`  (essay-bar ${args[1] ?? args[0]}: ${err.trim().slice(-200)})`); res(null); } });
    c.on("error", () => { clearTimeout(kill); res(null); });
    if (input !== undefined) c.stdin.end(JSON.stringify(input)); else c.stdin.end();
  });
}
const GROUNDS = () => join(FILL_DIR(), "grounds.py");
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/** "Grounds": the grounds kept for this answer; none kept (written before grounds were kept, or edited by hand since): made now, once. */
async function basis(io: Io, req: any) {
  const c = act(`${t("서술형 근거", "Answer sources")}: ${String(req.question).slice(0, 50)}`, { icon: "sf:doc.text.magnifyingglass" });
  const form = await io.form();
  const kept = await py([GROUNDS(), "get"], { posting_url: io.posting, form_url: form, question: req.question });
  let grounds = kept?.essay?.grounds;
  if (!Array.isArray(grounds) || !same(String(kept?.essay?.answer ?? ""), String(req.current ?? ""))) {
    if (!String(req.current ?? "").trim()) { await io.eval(STATE_JS({ state: "basis", fid: req.fid, grounds: [] })); c.done(t("빈 칸이에요", "The field is empty")); return; }
    c.update(`${t("근거 찾는 중", "Finding sources")}: ${String(req.question).slice(0, 50)}`);
    const page = String(await io.eval(PAGE_TEXT) ?? "");
    const made = await py([GROUNDS(), "make"], { question: req.question, answer: req.current, page, posting_url: io.posting, form_url: form, title: io.title, prev: Array.isArray(grounds) ? grounds : [] });
    if (!made) { await io.eval(STATE_JS({ state: "fail", text: t("근거를 찾지 못했어요", "Could not find sources") })); c.fail(); return; }
    grounds = made.grounds ?? [];
  }
  await io.eval(STATE_JS({ state: "basis", fid: req.fid, grounds }));
  c.done(`${t("근거", "Sources")} ${grounds.length}${t("개", "")}: ${String(req.question).slice(0, 50)}`,
    grounds.map((g: any) => `${g.kind} · ${String(g.sentence || "").slice(0, 50)} ← ${String(g.text || "").replace(/\s+/g, " ").slice(0, 80)}`));
}

/** A salary field's grounds, as written before the number went in (grounds.py `salary`). Read only. */
async function salaryBasis(io: Io, req: any) {
  const kept = await py([GROUNDS(), "salary_get"], { posting_url: io.posting, form_url: await io.form() }, 30_000);
  await io.eval(STATE_JS({ state: "salary", fid: req.fid, salary: kept?.salary ?? null }));
}

/** Rewrite the one field the bar is over and keep the grounds with the new answer (answer.py --rewrite gets the old ones). */
async function rewriteIn(io: Io, req: any, instruction: string) {
  await io.eval(STATE_JS({ state: "busy" }));
  const c = act(`${t("서술형 고쳐 쓰기", "Rewrite answer")}: ${String(req.question).slice(0, 50)}`, { icon: "sf:pencil.line", details: [instruction] });
  try {
    const form = await io.form();
    const page = String(await io.eval(PAGE_TEXT) ?? "");
    const kept = await py([GROUNDS(), "get"], { posting_url: io.posting, form_url: form, question: req.question });
    const prev = same(String(kept?.essay?.answer ?? ""), String(req.current ?? "")) ? kept?.essay?.grounds ?? [] : [];
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = join(FILL_DIR(), "pending"); mkdirSync(dir, { recursive: true });
    const file = join(dir, `rewrite-${io.id.slice(0, 12)}-${Date.now().toString(36)}.json`);
    writeFileSync(file, JSON.stringify({ question: req.question, current: req.current, instruction, url: form, posting_url: io.posting, title: io.title,
      company: (() => { try { return new URL(form).host; } catch { return ""; } })(), grounds: prev, page }));
    const r = await py([join(FILL_DIR(), "answer.py"), "--rewrite", file]);
    await import("node:fs").then((f) => f.rmSync(file, { force: true })).catch(() => {});
    const next = String(r?.answer ?? "").trim();
    if (!next) { c.fail(t("다시 쓰지 못함", "Could not rewrite")); await io.eval(STATE_JS({ state: "fail", text: t("다시 쓰지 못했어요", "Could not rewrite") })); return; }
    const put = await io.eval(PUT_JS(String(req.fid), next));
    if (put !== "ok") { c.fail(t("칸에 넣지 못함", "Could not put it in"), [String(put)]); await io.eval(STATE_JS({ state: "fail", text: t("칸에 넣지 못했어요", "Could not put it in") })); return; }
    c.done(`${t("고쳐 씀", "Rewritten")}: ${String(req.question).slice(0, 50)} · ${t("근거", "sources")} ${(r.grounds ?? []).length}`, [next.replace(/\s+/g, " ").slice(0, 200)]);
    await io.eval(STATE_JS({ state: "done", text: "" }));
  } catch (e: any) {
    c.fail(t("고치지 못했어요", "Could not rewrite"));
    await io.eval(STATE_JS({ state: "fail", text: t("고치지 못했어요", "Could not rewrite") }));
    console.log(`  (essay rewrite failed: ${e?.message ?? e})`);
  }
}

/** A link in the grounds popover: opened in the user's Chrome as a tab of its own (the hand's tab would follow it and lose the
 *  form). Command Center: its open tab goes to the place and comes up (a new tab only when none is open). */
async function openLink(url: string) {
  if (!/^https?:\/\//.test(url)) return;
  if (/^http:\/\/(127\.0\.0\.1|localhost):8800\//.test(url)) {
    const cc = (await hand.tabs()).find((x) => /^http:\/\/(127\.0\.0\.1|localhost):8800\//.test(x.url));
    if (cc) { await hand.evalTab(cc.targetId, `location.href = ${JSON.stringify(url)}; location.reload(); 1`); if (await hand.activateTab(cc.targetId)) return; }
  }
  spawn("open", ["-a", "Google Chrome", url], { stdio: "ignore", detached: true }).unref();
}

/** A resume piece's ↗: the resume file the pack sends with applications, opened in Chrome. */
async function openResume() {
  const f = join(process.env.AIDE_HOME || join(homedir(), ".aide"), "projects", "jobsearch", "files", "resume.pdf");
  if (!existsSync(f)) return;
  spawn("open", ["-a", "Google Chrome", f], { stdio: "ignore", detached: true }).unref();
}

/** The posting's words in another tab: matched with spacing ignored, highlighted and scrolled to (no change to the page). */
const FIND_JS = (q: string) => `(() => {
  const part = String(${JSON.stringify(q)}).split(/\\.\\.\\.|…/).map((x) => x.trim()).filter((x) => x.length >= 4)[0] || ${JSON.stringify(q)};
  const fold = (c) => c.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-');
  const want = fold(part).replace(/\\s+/g, ''); if (!want) return false;
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement && !/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/.test(n.parentElement.tagName) ? 1 : 2 });
  let s = ''; const map = [];
  for (let n; (n = w.nextNode());) { const t = n.nodeValue; for (let i = 0; i < t.length; i++) { if (/\\s/.test(t[i])) continue; s += fold(t[i]); map.push([n, i]); } }
  const at = s.indexOf(want); if (at < 0) return false;
  const r = document.createRange(); r.setStart(map[at][0], map[at][1]); r.setEnd(map[at + want.length - 1][0], map[at + want.length - 1][1] + 1);
  if (!document.getElementById('aide-basis-style')) { const st = document.createElement('style'); st.id = 'aide-basis-style';
    st.textContent = '::highlight(aide-basis){background-color:rgba(89,140,255,.28);color:inherit}'; (document.head || document.documentElement).appendChild(st); }
  try { CSS.highlights.set('aide-basis', new Highlight(r)); } catch (e) {}
  r.startContainer.parentElement.scrollIntoView({ block: 'center' }); return true;
})()`;
const bare = (u: string) => { try { const x = new URL(u); return (x.host.replace(/^www\./, "") + x.pathname).replace(/\/+$/, ""); } catch { return u; } };

/** A posting quote that is not on the form's page: the posting's own tab comes up at that passage; no such tab, the posting
 *  opens in a new one at it (Chrome's text fragment link). */
async function gotoQuote(io: Io, quote: string) {
  const want = bare(io.posting);
  const other = (await hand.tabs()).find((x) => x.targetId !== io.id && bare(x.url) === want);
  if (other) { await hand.evalTab(other.targetId, FIND_JS(quote)); await hand.activateTab(other.targetId); return; }
  const words = quote.split(/\.\.\.|…/)[0].trim().split(/\s+/).slice(0, 12).join(" ");
  const enc = (x: string) => encodeURIComponent(x).replace(/-/g, "%2D");
  openLink(`${io.posting.split("#")[0]}#:~:text=${enc(words)}`);
}

/** A memory value fixed in the popover: into the profile (applicant.py set), and every answer resting on it is marked. */
async function editMemory(io: Io, req: any) {
  const key = String(req.key ?? ""), text = String(req.text ?? "").trim();
  const c = act(`${t("기억 고침", "Memory edited")}: ${key}`, { icon: "sf:brain", details: [text.slice(0, 200)] });
  const ok = !!key && !!text && (await py([join(FILL_DIR(), "..", "applicant.py"), "set", key, text]))?.ok === true;
  if (ok) await py([GROUNDS(), "edited"], { posting_url: io.posting, form_url: await io.form(), key, text });
  const short = key.split(".").slice(1).join(".");
  await io.eval(STATE_JS({ state: "edited", key, ok, text: /\.\d+$/.test(key) ? text : `${short}: ${text}` }));
  if (ok) c.done(); else c.fail(t("저장하지 못함", "Could not save"));
}

/** One request from the bar in a tab (exported for scripts/test-salary.mts). */
export async function handle(io: Io, raw: string) {
  let req: any = {};
  try { req = JSON.parse(raw); } catch { return; }
  if (req.k === "open") return openLink(String(req.url ?? ""));
  if (req.k === "goto") return gotoQuote(io, String(req.quote ?? ""));
  if (req.k === "resume") return openResume();
  if (req.k === "edit") return editMemory(io, req);
  if (req.k === "salary") return salaryBasis(io, req);
  // the label as the page shows it: "Why us?*\nRequired" is the question "Why us?"
  req.question = String(req.question ?? "").replace(/\s*\*?\s*(required|obligatoire|erforderlich|obligatorio|verplicht)\s*$/i, "").replace(/\s*[*✱]\s*$/, "").trim();
  if (!req.question) return;
  if (req.k === "mic") { micFor = { tab: io.id, question: req.question, at: Date.now(), io, req }; onMic?.(); return; }
  if (req.k === "basis") return basis(io, req).catch(async (e) => { console.log(`  (essay sources failed: ${e?.message ?? e})`); await io.eval(STATE_JS({ state: "fail", text: t("근거를 찾지 못했어요", "Could not find sources") })); });
  const instruction = req.k === "custom" ? req.instruction : PRESETS[req.k] ?? req.instruction;
  if (io.rewrite) { // the Apple Events tab: the rewrite it always had (fill.js puts it in); grounds follow when the answer is saved
    await io.eval(STATE_JS({ state: "busy" }));
    const r = await io.rewrite(req.question, instruction).catch(() => "");
    const ok = /^(고쳐 썼어요|Rewritten)/.test(r);
    await io.eval(STATE_JS({ state: ok ? "done" : "fail", text: ok ? "" : r.split("\n")[0] || t("고치지 못했어요", "Could not rewrite") }));
    return;
  }
  return rewriteIn(io, req, instruction);
}

// ---------- User's Chrome (Apple Events) ----------
const aeIo = (url: string): Io => ({ id: url, eval: (js) => ae.evalIn(url, js), posting: url, title: "", form: async () => url,
  rewrite: (q, i) => rewriteAnswerChrome(url, q, i) });

let watched = "";
let watchTimer: ReturnType<typeof setInterval> | null = null;
let watchUntil = 0;
let polling = false;
/** Inject the button row into the application tab (user's Chrome) and watch for button requests. When a new application tab comes, switch to it. Stops after 45 minutes or when the tab is gone. */
export async function watchChrome(url: string) {
  if (!/^https?:/.test(url)) return;
  watched = url;
  watchUntil = Date.now() + 45 * 60_000;
  await ae.runAsync(url, `${WIDGET};\nreturn true;`, undefined, "essaybar", 10_000).catch(() => null);
  if (watchTimer) return;
  watchTimer = setInterval(async () => {
    if (polling) return;
    if (Date.now() > watchUntil) { clearInterval(watchTimer!); watchTimer = null; return; }
    polling = true;
    try {
      const u = watched;
      const raw = await ae.evalIn(u, READ_REQ);
      // If a reload or navigation removed the button row, inject it again
      if (raw === "GONE") { await ae.runAsync(u, `${WIDGET};\nreturn true;`, undefined, "essaybar", 10_000).catch(() => null); return; }
      if (raw) await handle(aeIo(u), raw);
    } finally {
      polling = false;
    }
  }, 900);
}

// ---------- Hand's tab (the application the Application Writer filled in a background tab) ----------
type Watch = { io: Io; until: number; busy: boolean; misses: number };
const hands = new Map<string, Watch>();
let handTimer: ReturnType<typeof setInterval> | null = null;
const HAND_HOURS = 12; // the form waits for the user's review, often for hours

const handIo = (target: string, posting: string, title: string): Io => ({
  id: target, posting, title,
  eval: async (js) => { const r = await hand.evalTab(target, js); return r && !r.error ? r.value : undefined; },
  form: async () => { const r = await hand.evalTab(target, "location.href"); return String(r?.value ?? posting); },
});

/** Put the bar in a hand's tab (by target, not URL: two tabs of the same posting are two forms) and keep reading its requests.
 *  Called when the Writer ends and when the user presses "open and view". Again on the same tab: only renews the bar. */
export async function watchHand(target: string, posting: string, title = "") {
  if (!target) return;
  const w = hands.get(target);
  if (w) { w.until = Date.now() + HAND_HOURS * 3600_000; if (posting) w.io.posting = posting; }
  else hands.set(target, { io: handIo(target, posting, title), until: Date.now() + HAND_HOURS * 3600_000, busy: false, misses: 0 });
  dropCdp(target);
  await hand.evalTab(target, `window.__aideEssayVia = 'attr'; ${WIDGET}; 1`);
  if (handTimer) return;
  handTimer = setInterval(() => {
    for (const [id, w] of hands) {
      if (w.busy) continue;
      if (Date.now() > w.until) { hands.delete(id); continue; }
      w.busy = true;
      void (async () => {
        const r = await hand.evalTab(id, READ_REQ, 5000);
        if (r === undefined) { if (++w.misses >= 5) hands.delete(id); return; } // the tab was closed (or Chrome is gone)
        w.misses = 0;
        if (r.value === "GONE") { await hand.evalTab(id, `window.__aideEssayVia = 'attr'; ${WIDGET}; 1`); return; } // reloaded or moved on: the bar again
        if (r.value) await handle(w.io, String(r.value));
      })().catch(() => {}).finally(() => { w.busy = false; });
    }
    if (!hands.size) { clearInterval(handTimer!); handTimer = null; }
  }, 1000);
}

async function sync() {
  let list: Target[];
  try { list = await targets(); } catch { return; }
  // Aide's own Chrome (VS_CDP_PORT) is also where Writers fill since 2026-12-07: their tabs are the hand path's (watchHand)
  const mine = new Set<string>([...hands.keys(), ...hand.hands().map((h) => h.target)]);
  for (const tg of list) if (!socks.has(tg.id) && !SKIP(tg.url) && !mine.has(tg.id)) attach(tg);
  for (const id of mine) dropCdp(id);
}

/** A hand's tab is read by attribute: the old path's connection to it goes (its new-page script goes with it). */
function dropCdp(target: string) {
  const s = socks.get(target);
  if (!s) return;
  socks.delete(target);
  try { s.call("Runtime.removeBinding", { name: BINDING }); s.ws.close(); } catch {}
}

let timer: ReturnType<typeof setInterval> | null = null;
/** Once, when the daemon starts. listen: the function that turns on Aide's listening when 🎤 is pressed. */
export function start(listen: () => void) {
  onMic = listen;
  if (timer) return;
  void sync();
  timer = setInterval(sync, 1500);
}
