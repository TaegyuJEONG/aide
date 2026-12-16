// "Sent" is the user's own act: Aide never presses the button that sends an application (v2/ab.ts, bin/ab).
// So after the Application Writer stops, Aide keeps looking at the tab it filled, in code, with no model.
// Every press of a send-like button is marked in the page (sessionStorage "aide-send", with its time), and each press
// ends in one of three events (the user, 2026-11-26: a press counts, the success screen confirms it).
// Only a final send is a press, and a doubtful one records nothing (a Workday form: "Create Account" on Workday's
// first of six steps was written down as sent). Not a send: a button without a send word (a bare form submit included),
// sign-in / account / next-step words, a form with a password field, a sign-in address. And a press after which the page
// asks to sign in or shows another form (most of its fields were not there at the press) is dropped: no line at all.
//   failed   = the form said no: a field now marked invalid (aria-invalid, the browser's own required check), or an
//              error message that was not there when the watch began. A note, not a stage. The user fixes and presses again.
//   sent     = the success screen: the words below, or Ashby's success box. A form merely gone proves nothing (a spinner
//              between two steps looks the same).
//   pressed  = neither within a few seconds (the user went to another page, a slow server): counted as sent, not confirmed.
//              Those seconds start again while a captcha puzzle is open over the form.
//              A success seen later in the same watch still confirms it.
// Measured on real ATS forms with nothing sent (command-center/aide/fill/sendcheck, 2026-11-26): see RESULTS.md there.
//   Ashby success (measured on real sends): the address stays …/application, the button reads "Submit Application",
//   the page then shows a role=status box with class "ashby-application-form-success-container" headed "Success". The
//   words under it are the company's own (some companies replace them), so the box counts, not the words.
// The mark stays in the tab (sessionStorage) after a watch ends, so recover() can read a press made later, after a restart.
// It dies with the tab, and a send that lands on another site's address leaves it behind.
// A form inside another site's frame cannot be read by a script in the page: there the accessibility snapshot is searched
// for the success words, and a press inside that frame is not seen.

export type Ab = (args: string[]) => Promise<{ code: number; out: string }>;
export type Mark = { at: number; label: string; fields?: string[] };
export type Seen = {
  url: string; title: string; pressed: Mark | null; success: string; errors: string[];
  invalid: { at: number; name: string }[]; inputs: number; frames: number; captcha: boolean; auth: boolean; fields: string[];
};
export type SendEvent = { kind: "pressed" | "failed" | "sent"; at: number; label: string; phrase: string; errors: string[]; url: string; title: string };
export type Outcome = {
  sent: boolean; why: "success" | "timeout" | "tab gone" | "stopped";
  pressed: string | null; phrase: string; url: string; title: string; ms: number; events: SendEvent[];
};

const SEND = String.raw`^\s*(apply|submit|send|confirm|finish|envoyer|postuler|soumettre|absenden|bewerben)\b|submit application|send application|confirm\s*(&|and)\s*apply|^\s*(je postule|candidater|지원하기|(지원서? ?)?(제출|보내기))`;
// Buttons that go on, sign in or make an account, never the final send, whatever else they say.
const STEP = String.raw`^\s*(next|continue|save|back|previous|sign[ -]?(in|up)|log[ -]?in|register|create\b.{0,20}\baccount|verify|reset|suivant|continuer|enregistrer|retour|se connecter|connexion|s.?inscrire|cr[ée]er\b.{0,20}\bcompte|weiter|zurück|speichern|anmelden|einloggen|registrieren|apply (manually|with|using|filters?)|다음|계속|이전|저장|로그인|회원 ?가입|계정 ?만들기)(?![a-z])|(\band|&) (continue|next)\b`;
const AUTH_PATH = String.raw`\/(log[-_]?in|sign[-_]?in|sign[-_]?up|register|registration|create[-_]?account|authentication|auth|sso|cas|session\/new)(\/|\.[a-z]+$|$)`;
// An application that went through, as pages say it. "Thank you for your interest" is left out on purpose: postings and
// rejections say it too.
export const SUCCESS = new RegExp([
  String.raw`thank(s| you) for (applying|your application|submitting your application)`,
  String.raw`(your )?application (has been|was|is) (successfully )?(submitted|received|sent)`,
  String.raw`(we('ve| have)|successfully) (received|submitted) your application`,
  String.raw`application (successfully )?(submitted|received|sent|complete)\b`,
  String.raw`merci (pour|de) (votre|ta) candidature`,
  String.raw`(votre|ta) candidature a (bien )?été (envoyée|reçue|enregistrée|transmise|prise en compte)`,
  String.raw`candidature (bien )?(envoyée|reçue|enregistrée)`,
  String.raw`vielen dank für (ihre|deine) bewerbung`,
  String.raw`bewerbung (wurde |ist )?(erfolgreich )?(gesendet|eingegangen|übermittelt|abgeschickt)`,
  String.raw`지원(이|서가)? ?(완료|제출|접수)`,
].join("|"), "i");
// Boxes an ATS draws for a send that went through, whatever the company wrote in them.
const SUCCESS_BOX = ".ashby-application-form-success-container";
// Words that make a message an error rather than a hint. A field marked aria-invalid needs none.
const ERROR_WORDS = String.raw`required|invalid|missing|please (enter|fill|select|provide|complete|upload|check|verify)|can.?t be blank|must|error|couldn.?t submit|could not submit|failed|obligatoire|requis|erforderlich|pflichtfeld|필수`;

const KEY = "aide-send", KEY_INVALID = "aide-send-invalid";
/** A posting's address without query, hash, trailing /apply or /application: the form and its posting are one place. */
export const placeOf = (u: string) => String(u).split(/[?#]/)[0].replace(/\/(apply|application)\/?$/, "").replace(/\/$/, "");
/** One look at the page. Puts the listeners in (once per document); `reset` clears old marks. With `only`, a page at
 *  another address answers with its address alone and is left untouched (recovery may be answered by the tab in front). */
/** Marks an expression as Aide's own read of a hand's tab (src/v2/ab.ts handAb): it goes through Aide's connection, not the
 *  hand, so it does not arm the send guard. Watching every 2 s through the hand kept the guard on for 30 minutes and stopped
 *  the user's own Submit (measured). Only code of Aide's calls handAb: a Writer's bin/ab ignores the mark. */
export const READ_MARK = "/*aide:read*/";
export const LOOK = (reset: boolean, only = "") => `${READ_MARK}(() => {
  const place = (u) => String(u).split(/[?#]/)[0].replace(/\\/(apply|application)\\/?$/, '').replace(/\\/$/, '');
  if (${JSON.stringify(only)} && place(location.href) !== ${JSON.stringify(only)}) return JSON.stringify({ url: location.href, other: true });
  const SEND = new RegExp(${JSON.stringify(SEND)}, 'i'), SUCCESS = new RegExp(${JSON.stringify(SUCCESS.source)}, 'i'), ERR = new RegExp(${JSON.stringify(ERROR_WORDS)}, 'i');
  const STEP = new RegExp(${JSON.stringify(STEP)}, 'i'), AUTH = new RegExp(${JSON.stringify(AUTH_PATH)}, 'i');
  const K = ${JSON.stringify(KEY)}, KI = ${JSON.stringify(KEY_INVALID)};
  const get = (k, d) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null') || d; } catch (e) { return d; } };
  const put = (k, v) => { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const clip = (s, n) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, n);
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const docsNow = () => { const docs = [document]; let foreign = 0;
    for (const f of document.querySelectorAll('iframe')) { try { if (f.contentDocument && f.contentDocument.body) docs.push(f.contentDocument); else foreign++; } catch (e) { foreign++; } }
    return { docs, foreign }; };
  const hasPassword = (root) => [...root.querySelectorAll('input[type=password]')].some(vis);
  const signInPage = (d) => AUTH.test((d.location && d.location.pathname) || '');
  const fieldKeys = (docs) => docs.flatMap((d) => [...d.querySelectorAll('input:not([type=hidden]), textarea, select')].filter(vis).map((x) => clip(x.name || x.id || x.getAttribute('aria-label') || x.type, 60))).slice(0, 80);
  const labelText = (b) => clip(b && (b.innerText || b.value || b.getAttribute('aria-label')), 80);
  // a final send: a send word, not a step or account word, and neither the form nor the address is a sign-in
  const finalSend = (doc, label, form) => SEND.test(label) && !STEP.test(label) && !signInPage(doc) && !hasPassword(form || doc);
  const mark = (label) => put(K, { at: Date.now(), label: clip(label, 60), fields: fieldKeys(docsNow().docs) });
  const listen = (doc) => {
    if (doc.__aideSendWatch) return; doc.__aideSendWatch = true;
    doc.addEventListener('click', (e) => { const b = e.target && e.target.closest && e.target.closest('button, [role=button], input[type=submit], input[type=button], a'); if (!b) return; const l = labelText(b); if (!finalSend(doc, l, b.closest('form'))) return;
      // a send needs a form in front of it: an "Apply" that only opens the form (Recruitee's tab, measured 2026-11-26) is not one
      if (!b.closest('form') && [...doc.querySelectorAll('input:not([type=hidden]), textarea, select')].filter((x) => x.getBoundingClientRect().width > 0).length < 3) return;
      mark(l); }, true);
    // a submit by Enter: only its own button's send word counts; a click that led here already left its mark
    doc.addEventListener('submit', (e) => { const l = labelText(e.submitter); if (!finalSend(doc, l, e.target)) return; const m = get(K, null); if (!m || Date.now() - m.at > 3000) mark(l); }, true);
    doc.addEventListener('invalid', (e) => { const el = e.target; const l = get(KI, []); l.push({ at: Date.now(), name: clip(el.name || el.id || el.type, 60) }); put(KI, l.slice(-40)); }, true); // the browser's own required check: its bubble is not in the page
  };
  if (${reset}) { try { sessionStorage.removeItem(K); sessionStorage.removeItem(KI); } catch (e) {} }
  const { docs, foreign } = docsNow();
  docs.forEach(listen);
  const txt = (el) => clip(el && (el.innerText || el.textContent), 160);
  const labelOf = (el) => { const d = el.ownerDocument; const l = el.id && d.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) return txt(l);
    const by = el.getAttribute('aria-labelledby'); if (by) return clip(by.split(/\\s+/).map((i) => txt(d.getElementById(i))).join(' '), 80);
    const box = el.closest('label, fieldset, .form-group, [class*=field i], [class*=question i]'), bl = box && box.querySelector('label, legend');
    return clip(el.getAttribute('aria-label') || (bl && txt(bl)) || el.placeholder || el.name || txt(box), 80); }; // Manatal names fields by number: the label says it
  let success = '', inputs = 0; const errors = [];
  // a captcha puzzle open over the form (Ashby's reCAPTCHA, Lever's hCaptcha, measured 2026-11-26): the send is not done yet
  const captcha = [...document.querySelectorAll('iframe')].some((f) => /recaptcha\\/(api2|enterprise)\\/bframe|hcaptcha\\.com.*(challenge|frame=challenge)|challenges\\.cloudflare\\.com/.test(f.src) && vis(f) && f.getBoundingClientRect().height > 100);
  for (const d of docs) {
    const box = d.querySelector(${JSON.stringify(SUCCESS_BOX)}); if (!success && box && vis(box)) success = txt(box);
    const t = clip(d.body ? d.body.innerText : '', 1e6); const m = !success && t.match(SUCCESS);
    if (m) { const rest = t.slice(m.index + m[0].length, m.index + m[0].length + 80), stop = rest.search(/[.!。]/); success = (m[0] + (stop < 0 ? '' : rest.slice(0, stop + 1))).trim(); }
    inputs += [...d.querySelectorAll('input:not([type=hidden]), textarea, select')].filter(vis).length;
    // a field the form marked: aria-invalid, or Bootstrap's is-invalid (Manatal, measured 2026-11-26)
    for (const el of d.querySelectorAll('[aria-invalid=true], input.is-invalid, textarea.is-invalid, select.is-invalid')) if (vis(el) || el.type === 'file') errors.push('field: ' + labelOf(el));
    for (const el of d.querySelectorAll('[role=alert], [aria-live=assertive], [aria-errormessage], [class*=error i], [class*=invalid-feedback i]')) {
      const tx = txt(el); if (tx && tx.length < 160 && vis(el) && ERR.test(tx) && !SUCCESS.test(tx) && !el.querySelector('input, textarea, select')) errors.push(tx);
    }
  }
  return JSON.stringify({ url: location.href, title: document.title, pressed: get(K, null), success, errors: [...new Set(errors)].slice(0, 30), invalid: get(KI, []), inputs, frames: foreign, captcha, auth: docs.some((d) => signInPage(d) || hasPassword(d)), fields: fieldKeys(docs) });
})()`;

const parse = (out: string): any => { let v: any = out.trim(); for (let i = 0; i < 2 && typeof v === "string"; i++) { try { v = JSON.parse(v); } catch { break; } } return v; };
/** The line of an accessibility snapshot that says it, without the tree's own markings. */
const inSnapshot = (snap: string): string => { const l = snap.split("\n").find((x) => SUCCESS.test(x)); return l ? (l.match(/"([^"]*)"/)?.[1] ?? l.replace(/^[\s-]*|\[ref=\w+\]/g, "")).trim().slice(0, 160) : ""; };

/** Read a LOOK result; null when it is not one. */
export function seen(out: string): Seen | null {
  const s = parse(out);
  if (!s || typeof s !== "object" || typeof s.url !== "string") return null;
  // "form submit" marks were left by the watch before 2026-12-08 for any form at all (a sign-in, an account): not a send
  return { url: s.url, title: String(s.title ?? ""), pressed: s.pressed && typeof s.pressed.at === "number" && s.pressed.label !== "form submit" ? s.pressed : null, success: String(s.success ?? ""),
    errors: Array.isArray(s.errors) ? s.errors.map(String) : [], invalid: Array.isArray(s.invalid) ? s.invalid : [], inputs: Number(s.inputs) || 0, frames: Number(s.frames) || 0, captcha: !!s.captcha,
    auth: !!s.auth, fields: Array.isArray(s.fields) ? s.fields.map(String) : [] };
}

/** What the tab shows now, or null when it cannot be read (the tab is gone, or the page is between two loads). */
export async function look(ab: Ab, reset = false, deep = true): Promise<Seen | null> {
  const r = await ab(["eval", LOOK(reset)]);
  const s = r.code === 0 ? seen(r.out) : null;
  if (!s) return null;
  // a form in another site's frame: read what the page shows through the accessibility tree. That read goes through the hand
  // and arms the guard, so the watch asks for it only after a press, and now and then (deep)
  if (deep && !s.success && s.frames > 0) {
    const snap = await ab(["snapshot"]);
    if (snap.code === 0) s.success = inSnapshot(snap.out);
  }
  return s;
}

/** After a press: what the page says now, against what it said before the press (`base`). */
export function judge(s: Seen, press: Mark, base: { errors: Set<string> }): { kind: "failed" | "sent"; phrase: string; errors: string[] } | null {
  const fields = s.invalid.filter((x) => x.at >= press.at - 500).map((x) => `field: ${x.name}`);
  const errors = [...new Set([...s.errors.filter((e) => !base.errors.has(e)), ...fields])];
  if (errors.length) return { kind: "failed", phrase: "", errors };
  if (s.success) return { kind: "sent", phrase: s.success, errors: [] };
  return null;
}

/** The press led on to something else to do, so it was not the last one: a page that asks to sign in, or another form
 *  (more than two fields, most of them not there at the press). */
export function wentOn(s: Seen, press: Mark): boolean {
  if (s.auth) return true;
  if (!press.fields || s.fields.length <= 2) return false;
  const had = new Set(press.fields);
  return s.fields.filter((k) => !had.has(k)).length > s.fields.length / 2;
}

/** Watch the tab until the success screen shows, the tab goes away, the time is up, or `stopped()` says so.
 *  Each press ends in one event (onEvent): failed, sent, or pressed after `settleMs` with neither. A press that turns
 *  out to be a step (wentOn) ends in none (onStep). */
export async function watch(o: {
  ab: Ab; everyMs?: number; forMs?: number; settleMs?: number; stopped?: () => boolean;
  onPress?: (label: string) => void; onEvent?: (e: SendEvent) => void; onStep?: (label: string) => void;
}): Promise<Outcome> {
  const every = o.everyMs ?? 2000, limit = o.forMs ?? 30 * 60_000, settle = o.settleMs ?? 6000, t0 = Date.now();
  let base: boolean | null = null, last: Seen | null = null, blind = 0, handled = 0, lastLabel: string | null = null;
  let startErrors = new Set<string>();
  let pending: { mark: Mark; since: number } | null = null;
  const events: SendEvent[] = [];
  const fire = (kind: SendEvent["kind"], mark: Mark, phrase = "", errors: string[] = []) => {
    const e: SendEvent = { kind, at: mark.at, label: mark.label, phrase, errors, url: last?.url ?? "", title: last?.title ?? "" };
    events.push(e); o.onEvent?.(e);
  };
  /** a press with no answer: sent unconfirmed, unless the page now shows it was only a step */
  const unanswered = (mark: Mark) => { if (last && wentOn(last, mark)) o.onStep?.(mark.label); else fire("pressed", mark); };
  const end = (why: Outcome["why"], phrase = ""): Outcome => {
    if (pending && why !== "stopped") { unanswered(pending.mark); pending = null; }
    return { sent: why === "success", why, pressed: lastLabel, phrase, url: last?.url ?? "", title: last?.title ?? "", ms: Date.now() - t0, events };
  };
  let round = 0;
  for (;;) {
    if (o.stopped?.()) return end("stopped");
    const s: Seen | null = await look(o.ab, base === null, !!pending || round++ % 15 === 0).catch(() => null);
    if (o.stopped?.()) return end("stopped");
    if (!s) { // a page that is loading reads as nothing for a moment
      if (++blind >= 8) return end("tab gone");
    } else {
      blind = 0; last = s;
      if (base === null) { base = !!s.success; startErrors = new Set(s.errors); } // already said before anything was sent: proves nothing
      else if (base && !s.success) base = false; // those words are gone now; if they come back, that is news
      if (s.pressed && s.pressed.at > handled) {
        if (pending) unanswered(pending.mark); // pressed again before the first one settled
        handled = s.pressed.at; lastLabel = s.pressed.label;
        // errors already there when the watch began are the page's own (a banner, a field the Writer left): not this press's.
        // Errors left from an earlier press of this watch do count: pressed again unfixed, the form says no again.
        pending = { mark: s.pressed, since: Date.now() };
        o.onPress?.(s.pressed.label);
      }
      if (pending) {
        const j = judge(base ? { ...s, success: "" } : s, pending.mark, { errors: startErrors });
        if (j?.kind === "sent") { fire("sent", pending.mark, j.phrase); pending = null; return end("success", j.phrase); }
        if (j?.kind === "failed") { fire("failed", pending.mark, "", j.errors); pending = null; }
        else if (wentOn(s, pending.mark)) { o.onStep?.(pending.mark.label); pending = null; }
        else if (s.captcha) pending.since = Date.now(); // the user is solving a captcha: the send has not gone yet
        else if (Date.now() - pending.since >= settle) { unanswered(pending.mark); pending = null; }
      } else if (!base && s.success && handled) { // the success came later than the settle time: it still confirms the press
        fire("sent", { at: handled, label: lastLabel ?? "" }, s.success); return end("success", s.success);
      } else if (!base && s.success) { // a success with no press seen (Enter in a frame, a press before the watch began)
        fire("sent", { at: Date.now(), label: "" }, s.success); return end("success", s.success);
      }
    }
    if (Date.now() - t0 > limit) return end("timeout");
    await new Promise((r) => setTimeout(r, every));
  }
}
