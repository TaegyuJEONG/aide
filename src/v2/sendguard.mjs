// The send guard in the page (2026-12-07): in an application's tab, the application is never sent by Aide, however the press
// is made. The user approved three layers: (1) this, in every document (and frame) of a tab Aide opened for a Writer's hand,
// put there by Aide's one connection to Chrome (cdpmux.mjs); the user's own tabs never get it, even when look reads them; (2) a hook that closes the side doors to Chrome and Mail (src/cc/sidedoor.mjs); (3) measured on test forms and
// real application sites (scripts/test-send-guard.mts).
//
// When it acts ("on"):
//   - armed: a hand's command reached this tab in the last few seconds (cdpmux arms before forwarding it), or the code now
//     running was scheduled while armed (setTimeout / setInterval / requestAnimationFrame / queueMicrotask / then), or
//   - the tab is hidden (a background tab: the user cannot be pressing in it) and the user has not pressed in it for a minute.
//   The user's own press on the tab in front, with no hand command running, is never touched. "열어서 보기" (open and view) disarms at once.
// What it stops while on: a click / Enter / Space / pointer press on a control that sends (SEND words, the same as the hand's
// bin/ab) once the page holds the applicant's data (the old rule: "Apply" that only opens the form stays allowed), any payment
// control, any forward control on a review / last step (anything but Back / Edit and form widgets), a form submit by Enter in
// an application form, form.submit() / requestSubmit() / a submit event with no clear middle-step button, and a form post
// navigation that did not come through an allowed submit. Each stop is reported to cdpmux (binding __aideBlocked).
// Not covered here (see docs/spec/03): a request the page makes itself after a middle-step button that in truth sends,
// a cross-origin frame inside the same process before its arm message lands, and code chained past one microtask turn.
//
// The user's own mouse press always goes, even while armed (design: a submit the user presses themselves is never blocked, even while Aide is working). Both are trusted events, so they are told apart by the press itself: cdpmux.mjs stamps every mouse event of
// a hand with twist HAND_TWIST, and a real mouse's pointer events carry twist 0, tilt 0 and pointerType "mouse". A press is the
// user's only when its pointerdown and pointerup are both trusted, "mouse" and unstamped; anything else (a stamped press, a
// touch or a pen, a script's click()) is judged as before. The form submit, form.submit() and form post that the user's click
// itself starts (in the same task) go too. Keys stay as before: a hand's key cannot be told from the user's.

export const GUARD_V = 2;
/** the stamp cdpmux puts on every mouse event of a hand (a real mouse never has a twist) */
export const HAND_TWIST = 271;
/** the same words as bin/ab SEND and PAY (scripts/test-send-guard.mts checks they stay the same) */
export const SEND_SRC = String.raw`^\s*(apply|submit|send|confirm|finish|envoyer|postuler|absenden|bewerben)\b|submit application|send application|confirm\s*(&|and)\s*apply`;
export const PAY_SRC = String.raw`\b(pay|pay now|checkout|check out|buy|buy now|purchase|place (your )?order|complete (purchase|order)|subscribe|upgrade|add payment|confirm payment)\b|결제|구매|주문하기|구독|payer|acheter|commander|bezahlen|kaufen|jetzt kaufen`;
/** a step that shows the application back before it goes: its heading, or "step N of N" */
export const REVIEW_SRC = String.raw`^\s*(review|summary|récapitulatif|recapitulatif|zusammenfassung|überprüf\w*|vérification|confirm\w*|final step|last step|letzter schritt|dernière étape)\b|review (your |the |my )?(application|answers|details|information|submission)|review (and|&) (submit|send|apply)|application (summary|review)|summary of your application|check your (application|answers|details)`;
export const BACK_SRC = String.raw`^\s*(back|previous|prev|edit|change|cancel|close|zurück|retour|précédent|modifier|bearbeiten|ändern|annuler|abbrechen|이전|수정|취소)\b`;

/** applicant marks from the profile, like bin/ab: email, last name, the last 8 digits of the phone */
export function marksOf(identity = {}) {
  return [identity.email, identity.last_name, String(identity.phone ?? "").replace(/\D/g, "").slice(-8)].filter((m) => m && String(m).length >= 4).map(String);
}

/** the page script: run in every document (main world) of a hand's tab */
export function guardSource(marks, o = {}) {
  const ARM_MS = o.armMs ?? 6000, USER_MS = o.userMs ?? 60000;
  return `(() => { if (window.__aideGuard) return;
  const MARKS = ${JSON.stringify(marks)}, SEND = new RegExp(${JSON.stringify(SEND_SRC)}, 'i'), PAY = new RegExp(${JSON.stringify(PAY_SRC)}, 'i');
  const REVIEW = new RegExp(${JSON.stringify(REVIEW_SRC)}, 'i'), BACK = new RegExp(${JSON.stringify(BACK_SRC)}, 'i');
  const ARM_MS = ${ARM_MS}, USER_MS = ${USER_MS};
  const nThen = Promise.prototype.then, nSetTimeout = window.setTimeout, nSetInterval = window.setInterval, nRaf = window.requestAnimationFrame, nQm = window.queueMicrotask, nSubmit = HTMLFormElement.prototype.submit;
  let armedUntil = 0, userAt = 0, taint = 0, enterAt = 0, okAt = 0;
  const now = () => Date.now();
  const armedNow = () => { if (now() < armedUntil) return true; try { return window !== parent && !!parent.__aideGuard && parent.__aideGuard.armed(); } catch (e) { return false; } };
  const on = () => armedNow() || taint > 0 || (document.visibilityState === 'hidden' && now() - userAt > USER_MS);
  const each = (fn, msg) => { for (let i = 0; i < window.frames.length; i++) { const f = window.frames[i]; try { f.__aideGuard[fn](msg); } catch (e) { try { f.postMessage({ __aideGuard: fn, v: msg }, '*'); } catch (e2) {} } } };
  const guard = { v: ${GUARD_V},
    arm(ms) { armedUntil = now() + (ms || ARM_MS); each('arm', ms); return 1; },
    disarm() { armedUntil = 0; taint = 0; each('disarm'); return 1; },
    armed: armedNow, on, log: [] };
  Object.defineProperty(window, '__aideGuard', { value: guard, enumerable: false });
  window.addEventListener('message', (e) => { const d = e.data; if (e.source === parent && d && (d.__aideGuard === 'arm' || d.__aideGuard === 'disarm')) guard[d.__aideGuard](d.v); }, true);
  // code scheduled while armed carries it: a hand's eval that submits later is still the hand
  const wrap = (fn) => { if (typeof fn !== 'function' || !(armedNow() || taint > 0)) return fn;
    return function () { taint++; try { return fn.apply(this, arguments); } finally { nSetTimeout.call(window, () => { taint--; }, 0); } }; }; // until the next task: every await chained in it is the hand's too
  window.setTimeout = function (fn, ...r) { return nSetTimeout.call(this, wrap(fn), ...r); };
  window.setInterval = function (fn, ...r) { return nSetInterval.call(this, wrap(fn), ...r); };
  if (nRaf) window.requestAnimationFrame = function (fn) { return nRaf.call(this, wrap(fn)); };
  if (nQm) window.queueMicrotask = function (fn) { return nQm.call(this, wrap(fn)); };
  Promise.prototype.then = function (a, b) { return nThen.call(this, wrap(a), wrap(b)); };
  const vals = (d, fin) => [...d.querySelectorAll(fin ? 'input:not([type=password]), textarea' : 'input:not([type=hidden]):not([type=password]), textarea')].map((e) => String(e.value || ''))
    .concat(fin && d.body ? [d.body.innerText.slice(0, 50000)] : []);
  /** the page holds the applicant's data: typed in a field, or (on a review step) shown back as text */
  const marked = (fin) => { if (!MARKS.length) return true; // no profile: fail closed, like bin/ab
    let v = vals(document, fin); try { if (window !== top) v = v.concat(vals(top.document, fin)); } catch (e) {}
    return v.some((x) => MARKS.some((m) => x.includes(m) || (/^\\d+$/.test(m) && x.replace(/\\D/g, '').includes(m)))); };
  const CONTROL = 'button, input[type=submit], input[type=button], input[type=image], [role=button], a[href], [role=link], [role=menuitem]';
  const WIDGET = '[role=combobox], [aria-haspopup]:not([aria-haspopup=false]), [role=option], [role=radio], [role=checkbox], [role=switch], [role=tab], [role=treeitem], [role=gridcell], [role=menuitemradio], [role=menuitemcheckbox], select, option, input[type=checkbox], input[type=radio], input[type=file]';
  const words = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || e.title || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const final = () => {
    const heads = [...document.querySelectorAll('h1, h2, h3, h4, legend, [role=heading], [aria-current=step], [aria-current=page][role=tab], [aria-selected=true][role=tab]')].filter(vis).map(words);
    if (heads.some((t) => REVIEW.test(t))) return true;
    const m = /(?:step|étape|schritt|단계)\\s*(\\d+)\\s*(?:of|sur|von|\\/)\\s*(\\d+)/i.exec((document.body && document.body.innerText || '').slice(0, 20000));
    return !!(m && +m[1] === +m[2] && +m[2] > 1);
  };
  const controlOf = (e) => { const p = e.composedPath ? e.composedPath() : [e.target]; for (const n of p) if (n && n.nodeType === 1 && n.matches && n.matches(CONTROL)) return n; return null; };
  /** why pressing this control sends, or '' */
  const verdict = (c) => {
    if (!c || c.matches(WIDGET) || c.closest('[role=listbox], [role=menu], [role=grid], [role=tree]')) return '';
    const t = words(c);
    if (PAY.test(t)) return 'pay';
    if (BACK.test(t)) return '';
    const fin = final();
    if (!marked(fin)) return '';
    if (SEND.test(t)) return 'send';
    if (fin) return 'last step';
    return '';
  };
  let toastAt = 0;
  // only a key is ever stopped from the user (a hand's key looks the same): the toast says how to send
  const toast = () => { if (document.visibilityState !== 'visible' || now() - toastAt < 3000 || !document.body) return; toastAt = now();
    try { const h = document.createElement('div'); const s = h.attachShadow({ mode: 'closed' });
      s.innerHTML = '<div style="position:fixed;z-index:2147483647;left:50%;top:16px;transform:translateX(-50%);background:#111827;color:#fff;font:14px -apple-system,sans-serif;padding:10px 14px;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.25)">An Aide hand is working in this tab, so sending by keyboard was blocked. Please click the send button with your mouse.</div>';
      document.body.appendChild(h); nSetTimeout.call(window, () => h.remove(), 3500); } catch (e) {} };
  const note = (why, what, ev) => {
    const n = { why, what: String(what || '').slice(0, 80), url: location.href.slice(0, 200), at: now(), trusted: !!(ev && ev.isTrusted), armed: armedNow(), hidden: document.visibilityState === 'hidden', type: ev ? ev.type : '' };
    guard.log.push(n); if (guard.log.length > 50) guard.log.shift();
    try { if (typeof window.__aideBlocked === 'function') window.__aideBlocked(JSON.stringify(n)); } catch (e) {}
    if (ev && ev.isTrusted && ev.type === 'keydown') toast();
  };
  const stop = (e, why, what) => { e.preventDefault(); e.stopImmediatePropagation(); note(why, what, e); };
  // the user's own mouse press (see the top of sendguard.mjs): set by its pointerdown, kept only by an unstamped pointerup
  const realMouse = (e) => e.isTrusted && e.pointerType === 'mouse' && !e.twist && !e.tiltX && !e.tiltY && document.visibilityState === 'visible';
  let gesture = '', gestureAt = 0, userTask = false;
  const userPress = (e) => e.isTrusted && gesture === 'user' && now() - gestureAt < 60000;
  const PRESS = ['click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend'];
  for (const type of PRESS) window.addEventListener(type, (e) => {
    if (type === 'pointerdown') { gesture = realMouse(e) ? 'user' : 'hand'; gestureAt = now(); }
    else if ((type === 'pointerup' && !realMouse(e)) || type === 'touchstart' || type === 'touchend') gesture = 'hand';
    if (e.isTrusted && !armedNow() && document.visibilityState === 'visible' && (type === 'pointerdown' || type === 'mousedown')) userAt = now(); // the user's own press
    if (userPress(e)) { if (type === 'click') { userTask = true; nSetTimeout.call(window, () => { userTask = false; }, 0); } return; } // the user's: never stopped
    if (!on()) return;
    const c = controlOf(e), why = verdict(c);
    if (why) stop(e, why, words(c));
  }, true);
  window.addEventListener('keydown', (e) => {
    if (e.isTrusted && !armedNow() && document.visibilityState === 'visible') userAt = now();
    if (!on()) return;
    if (e.key === 'Enter') enterAt = now();
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const c = controlOf(e), why = verdict(c);
    if (why) stop(e, why, words(c));
  }, true);
  const defaultButton = (f) => f && [...f.querySelectorAll('button, input[type=submit], input[type=image]')].find((b) => (b.type || 'submit') === 'submit' && !b.disabled);
  const loginForm = (f) => !!(f && f.querySelector('input[type=password]'));
  /** why this form submission sends, or '' (allowed: a middle step's button, a login, a search) */
  const formVerdict = (f, submitter, byEnter) => {
    if (!marked(final())) return '';
    if (submitter) { const v = verdict(submitter); if (v) return v; }
    if (byEnter && !loginForm(f)) return 'Enter in the application form';
    if (submitter) return '';
    const d = defaultButton(f);
    if (d) return verdict(d);
    return loginForm(f) ? '' : 'a script submitted the form';
  };
  window.addEventListener('submit', (e) => {
    if (userTask) { okAt = now(); return; } // started by the user's own click (in its task)
    if (!on()) return;
    const f = e.target, sub = e.submitter || null, why = formVerdict(f, sub, now() - enterAt < 400);
    if (why) stop(e, why, sub ? words(sub) : (f && f.action) || 'form'); else okAt = now();
  }, true);
  HTMLFormElement.prototype.submit = function () {
    if (userTask) okAt = now();
    else if (on()) { const why = formVerdict(this, null, false); if (why) { note(why, this.action || 'form.submit()'); return; } okAt = now(); }
    return nSubmit.call(this);
  };
  // a request made straight from code a debugger ran (a hand's eval: no file name in its stack) that is not a plain read.
  // The page's own requests (its handlers have a file name) are left alone: uploads, autosave and a middle step go on.
  const fromEval = () => { const l = String(new Error().stack || '').split('\\n').slice(1).filter((x) => !x.includes('aide-send-guard.js'));
    return !!l[0] && /^\\s*at (?:async )?(?:\\S+ \\()?<anonymous>:\\d+:\\d+\\)?\\s*$/.test(l[0]); };
  const reads = (m) => /^(GET|HEAD|OPTIONS)$/i.test(String(m || 'GET'));
  const nFetch = window.fetch, nOpen = XMLHttpRequest.prototype.open, nSend = XMLHttpRequest.prototype.send, nBeacon = navigator.sendBeacon;
  if (nFetch) window.fetch = function (input, init) {
    const m = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
    if (on() && !reads(m) && fromEval()) { note('a request from a hand script', String(input && input.url || input)); return Promise.reject(new TypeError('Aide: a hand does not send requests')); }
    return nFetch.apply(this, arguments);
  };
  XMLHttpRequest.prototype.open = function (m) { this.__aideM = m; return nOpen.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    if (on() && !reads(this.__aideM) && fromEval()) { note('a request from a hand script', 'XMLHttpRequest'); throw new TypeError('Aide: a hand does not send requests'); }
    return nSend.apply(this, arguments);
  };
  if (nBeacon) navigator.sendBeacon = function () { if (on() && fromEval()) { note('a request from a hand script', 'sendBeacon'); return false; } return nBeacon.apply(this, arguments); };
  // a form post by any road (another JS world, a form the listeners never saw): the navigation itself
  if (window.navigation && navigation.addEventListener) navigation.addEventListener('navigate', (e) => {
    if (!e.formData || !e.cancelable || !on() || now() - okAt < 1500) return;
    if (marked(final())) { e.preventDefault(); note('a form post', e.destination && e.destination.url, e); }
  });
})();
//# sourceURL=aide-send-guard.js`;
}

/** the arm a hand's command sends first (cdpmux) */
export const ARM_EXPR = `(window.__aideGuard && window.__aideGuard.arm()) || 0`;
export const DISARM_EXPR = `(window.__aideGuard && window.__aideGuard.disarm()) || 0`;
