// What Aide reads and does on a live form page. Everything runs in an isolated world (first-job-form-browser.ts frames), so
// the page cannot change it, and what the page says is only ever data. There is one way to press something, and it refuses
// whatever could send: there is no other click here.
import * as B from "./first-job-form-browser.js";
// @ts-ignore: the same words as the Writers' send guard
import { PAY_SRC, SEND_SRC } from "./v2/sendguard.mjs";

export type Kind = "text" | "long" | "dropdown" | "radio" | "checkbox" | "file" | "date";
export type Live = { key: string; kind: Kind; type: string; label: string; help: string; required: boolean; max: number; words: number; value: string; options: string[]; combo: boolean; prefix: string };
/** hard: the page is the user's to pass (a sign-in, a code): Aide lets go of it and waits. loading: not all of it is there yet */
export type Seen = { hard: boolean; loading: boolean; kind: "form" | "signin" | "code" | "check" | "blocked" | "noform"; url: string; fields: (Live & { frame: number })[]; buttons: string[]; sent: boolean; apply: string };

/** Runs inside the page. job: what to do. Returns plain data. */
function inPage(job: { do: string; key?: string; value?: string; values?: string[] }, SEND_SRC: string, PAY_SRC: string): any {
  const d = document;
  const clean = (s: any) => String(s ?? "").replace(/\s+/g, " ").trim();
  const roots: (Document | ShadowRoot)[] = [d];
  for (let i = 0; i < roots.length; i++) roots[i].querySelectorAll("*").forEach((e) => { if (e.shadowRoot) roots.push(e.shadowRoot); });
  const all = (css: string) => roots.flatMap((r) => [...r.querySelectorAll(css)]) as any[];
  const seen = (e: Element) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && r.right > 0 && r.bottom + scrollY > 0; };
  const shown = (e: any): boolean => seen(e) && getComputedStyle(e).opacity !== "0";
  // a styled radio, checkbox or file input is often hidden itself: its label or its box is what the user sees
  const usable = (e: any) => shown(e) || (/^(radio|checkbox|file)$/.test(e.type) && ([...(e.labels ?? [])].some(shown) || (!!e.parentElement && shown(e.parentElement))));
  const textOf = (n: Element | null | undefined) => { if (!n) return ""; const c = n.cloneNode(true) as Element; c.querySelectorAll("input,select,textarea,option,script,style,[role=listbox],button").forEach((x) => x.remove()); return clean(c.textContent); };
  const byIds = (e: Element, ids: string | null) => clean((ids ?? "").split(/\s+/).map((i) => textOf((e.getRootNode() as any).getElementById?.(i))).join(" "));
  const CONTROLS = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]), textarea, select, [role=combobox], button[aria-haspopup=listbox], [contenteditable=true], [role=radiogroup]";
  /** the part of the page that belongs to this one question */
  const box = (es: Element[]) => {
    let c: Element = es[0];
    while (c.parentElement && !/^(BODY|FORM|HTML|MAIN)$/.test(c.parentElement.tagName) && [...c.parentElement.querySelectorAll(CONTROLS)].every((x) => es.includes(x) || es.some((y) => y.contains(x) || x.contains(y)))) c = c.parentElement;
    return c;
  };
  /** a text that stands just before the field, when nothing names it */
  const before = (e: Element) => {
    for (let c: Element | null = box([e]), up = 0; c && up < 3; c = c.parentElement, up++) {
      const p = c.previousElementSibling;
      if (p && !p.querySelector(CONTROLS) && textOf(p)) return textOf(p);
    }
    return "";
  };
  const nameOf = (e: any) => byIds(e, e.getAttribute("aria-labelledby")) || clean([...(e.labels ?? [])].map(textOf).join(" ")) || clean(e.getAttribute("aria-label"));
  const labelOf = (e: any) => nameOf(e) || clean(textOf(box([e]).querySelector("label, legend, [class*=label], h1, h2, h3, h4, h5"))) || before(e) || clean(e.placeholder) || clean(e.getAttribute("name"));
  const groupLabel = (es: any[]) => {
    const g = es[0].closest("[role=radiogroup], [role=group], fieldset");
    const own = g ? byIds(g, g.getAttribute("aria-labelledby")) || clean(g.getAttribute("aria-label")) || textOf(g.querySelector(":scope > legend")) : "";
    const b = box(es), head = [...b.querySelectorAll("legend, label, p, h1, h2, h3, h4, h5, span, div")].find((x) => !es.some((e) => x.contains(e) || [...(e.labels ?? [])].some((l: any) => l === x || l.contains(x) || x.contains(l))) && textOf(x));
    return own || textOf(head) || before(es[0]) || clean(es[0].name);
  };
  const help = (es: Element[]) => textOf(box(es)).slice(0, 400);
  const limit = (text: string, unit: string) => { const m = new RegExp(`(\\d[\\d,]{0,6})[\\s-]*(?:${unit})`, "i").exec(text); return m ? Number(m[1].replace(/,/g, "")) : 0; };
  const PLACEHOLDER = /^(|-+|select.*|choose.*|please (select|choose).*|pick (one|an).*|\.\.\.)$/i;

  type Item = { els: any[]; f: any };
  const items: Item[] = [], done = new Set<any>(), count = new Map<string, number>();
  function add(els: any[], f: any) {
    els.forEach((e) => done.add(e));
    const label = clean(f.label).slice(0, 300), note = help(els), base = `${f.kind}|${els[0].getAttribute("name") ?? ""}|${label}`, n = count.get(base) ?? 0;
    count.set(base, n + 1);
    const required = els.some((e) => e.required || e.getAttribute("aria-required") === "true") || /\*\s*$|\(required\)/i.test(label);
    const max = Number(els[0].getAttribute("maxlength")) > 0 ? Number(els[0].getAttribute("maxlength")) : limit(note, "char(?:acter)?s?");
    items.push({ els, f: { key: `${base}|${n}`, type: "", help: note, max, words: limit(note, "words"), value: "", options: [], combo: false, prefix: "", ...f, label: label.replace(/\s*(\*|\(required\))\s*$/i, ""), required } });
  }
  for (const e of all(CONTROLS)) {
    if (done.has(e) || e.disabled || e.closest("[aria-hidden=true]")) continue;
    const tag = e.tagName, type = (e.getAttribute("type") ?? "").toLowerCase(), role = e.getAttribute("role");
    if (/^(password|search)$/.test(type) || e.closest("[role=search]") || e.autocomplete === "one-time-code") continue;
    // the site's own frame (a language picker, a newsletter line) is no question of the application
    if (e.closest("header, footer, nav, [role=banner], [role=navigation], [role=contentinfo]") && !e.closest("main, [role=main], [role=dialog]")) continue;
    if ((tag === "SELECT" || role === "combobox") && (/^(language|langue|sprache|idioma|언어)$/i.test(nameOf(e)) || (tag === "SELECT" && [...e.options].filter((o: any) => /^(English\b|Deutsch|Français|Español|한국어|日本語)/.test(clean(o.text))).length >= 3))) continue;
    if (role === "radiogroup") {
      const rs = [...e.querySelectorAll("[role=radio]")].filter(shown);
      if (rs.length) add([e, ...rs], { kind: "radio", type: "aria", label: nameOf(e) || before(e), options: rs.map((r: any) => clean(r.getAttribute("aria-label")) || textOf(r)), value: rs.filter((r: any) => r.getAttribute("aria-checked") === "true").map((r: any) => clean(r.getAttribute("aria-label")) || textOf(r))[0] ?? "" });
    } else if (type === "radio" || type === "checkbox") {
      if (!usable(e)) continue;
      const g = e.closest("[role=radiogroup], fieldset");
      // a fieldset is one question only when it holds nothing but these boxes: often it is a whole section of the page
      const set = type === "checkbox" && g && [...g.querySelectorAll(CONTROLS)].every((x: any) => x.type === "checkbox") ? g : null;
      const same = all(`input[type=${type}]`).filter((x) => x === e || (!done.has(x) && !x.disabled && usable(x) && ((!!e.name && x.name === e.name && x.form === e.form) || (!!set && set.contains(x)))));
      const opt = (x: any) => nameOf(x) || textOf(x.parentElement) || clean(x.value);
      const one = type === "checkbox" && same.length === 1;
      add(same, { kind: type, label: one ? opt(e) : groupLabel(same), options: same.map(opt), value: same.filter((x) => x.checked).map(opt).join(", ") });
    } else if (type === "file") {
      if (!usable(e) && !shown(box([e]))) continue;
      add([e], { kind: "file", type: e.getAttribute("accept") ?? "", label: [labelOf(e), textOf(box([e]))].join(" ").slice(0, 200), value: e.files?.[0]?.name ?? "" });
    } else if (tag === "SELECT") {
      if (!shown(e)) continue;
      const o = e.options[e.selectedIndex];
      // the first one, picked by the browser and by nobody, is no choice yet
      const empty = !o || PLACEHOLDER.test(clean(o.text)) || !o.value || (e.selectedIndex === 0 && !o.defaultSelected);
      add([e], { kind: "dropdown", label: labelOf(e), options: [...e.options].filter((x: any) => x.value && !PLACEHOLDER.test(clean(x.text))).map((x: any) => clean(x.text)), value: empty ? "" : clean(o.text) });
    } else if (role === "combobox" || (tag === "BUTTON" && e.getAttribute("aria-haspopup") === "listbox")) {
      if (!shown(e)) continue;
      const input = tag === "INPUT", list = (e.getRootNode() as any).getElementById?.(e.getAttribute("aria-controls") || e.getAttribute("aria-owns") || "");
      // a library keeps the picked words beside its input, not in it
      const chosen = input ? clean(e.value) || textOf(box([e]).querySelector("[class*=singleValue], [class*=single-value]")) : clean(e.innerText);
      add([e], { kind: "dropdown", combo: true, label: nameOf(e) || before(e), options: list ? [...list.querySelectorAll("[role=option]")].map(textOf) : [], value: PLACEHOLDER.test(chosen) ? "" : chosen });
    } else {
      if (!shown(e) || e.readOnly) continue;
      const rich = e.getAttribute("contenteditable") === "true" && tag !== "INPUT" && tag !== "TEXTAREA";
      const kind = tag === "TEXTAREA" || rich ? "long" : type === "date" ? "date" : "text";
      const prev = e.previousElementSibling ?? e.parentElement?.previousElementSibling;
      const prefix = prev && /^(https?:\/\/)?[\w.-]+\.\w{2,}\/[\w./-]*$/.test(textOf(prev)) ? textOf(prev) : "";
      add([e], { kind, type: rich ? "rich" : type || tag.toLowerCase(), label: labelOf(e), value: rich ? clean(e.innerText) : String(e.value), prefix });
    }
  }

  const words = (e: any) => clean(e.innerText || e.value || e.getAttribute("aria-label") || e.title);
  if (job.do === "read") {
    const buttons = all("button, input[type=submit], input[type=button], input[type=image], [role=button]").filter(shown).map(words).filter(Boolean).slice(0, 30);
    const head = clean(`${d.title} ${all("h1, h2").filter(shown).map((e) => e.innerText).join(" ")}`).slice(0, 600);
    const text = clean(d.body?.innerText).slice(0, 4000);
    const captcha = all("iframe").some((f) => shown(f) && f.getBoundingClientRect().height > 60 && /recaptcha\/(api2|enterprise)\/(anchor|bframe)|hcaptcha\.com|challenges\.cloudflare\.com/i.test(f.src || ""));
    // followed only when there is one way to go: several (one for each city or batch) are the user's choice
    const ways = new Set(all("a[href]").filter((a) => shown(a) && /^(apply( now| today| here)?|start (your |an |my )?application|start applying)\s*\W*$/i.test(words(a)) && /^https?:/.test(a.href) && a.href.split("#")[0] !== location.href.split("#")[0]).map((a) => a.href));
    return { url: location.href, loading: d.readyState !== "complete", head, text, passwords: all("input[type=password]").filter(shown).length, otp: all("input[autocomplete=one-time-code]").filter(shown).length, captcha, buttons, apply: ways.size === 1 ? [...ways][0] : "", fields: items.map((i) => i.f) };
  }

  // ---- doing
  const item = items.find((i) => i.f.key === job.key);
  const fire = (e: any, ...types: string[]) => types.forEach((t) => e.dispatchEvent(new Event(t, { bubbles: true, composed: true })));
  /** THE one press. A button that submits, a link, anything that says send or pay: refused, whoever asks. */
  function press(e: any): boolean {
    const t = words(e), tag = e.tagName, type = (e.getAttribute("type") ?? "").toLowerCase();
    const submits = (tag === "BUTTON" && !!e.closest("form") && type !== "button") || (tag === "INPUT" && /^(submit|image)$/.test(type)) || !!e.closest("a[href]");
    if (submits || new RegExp(SEND_SRC, "i").test(t) || new RegExp(PAY_SRC, "i").test(t)) return false;
    for (const kind of ["pointerdown", "mousedown", "pointerup", "mouseup"]) e.dispatchEvent(new MouseEvent(kind, { bubbles: true, cancelable: true, composed: true }));
    e.click();
    return true;
  }
  if (job.do === "press") { const e = all(job.value!)[0]; return e ? press(e) : null; }
  if (!item) return null;
  const e = item.els[0];
  e.scrollIntoView?.({ block: "center" });
  const low = (s: string) => clean(s).toLowerCase();
  const setValue = (el: any, v: string) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, v); fire(el, "input", "change"); };
  if (job.do === "focus") {
    e.focus();
    if (e.select) e.select(); else { const r = d.createRange(); r.selectNodeContents(e); const s = getSelection()!; s.removeAllRanges(); s.addRange(r); }
    return true;
  }
  if (job.do === "blur") { fire(e, "change"); e.blur(); return true; }
  if (job.do === "clear") { if ("value" in e) setValue(e, ""); else { e.textContent = ""; fire(e, "input"); } return true; }
  if (job.do === "set") {
    if (e.tagName === "SELECT") { const o = [...e.options].find((x: any) => low(x.text) === low(job.value!)) as any; if (!o) return false; setValue(e, o.value); return true; }
    setValue(e, job.value!);
    return true;
  }
  if (job.do === "choose") {
    const want = job.values!.map(low), aria = item.f.type === "aria", targets = aria ? item.els.slice(1) : item.els;
    return want.every((w) => { const at = item.f.options.findIndex((o: string) => low(o) === w), t = targets[at]; if (!t) return false; return (t.checked || t.getAttribute("aria-checked") === "true") || press(t); });
  }
  if (job.do === "open") return press(e);
  if (job.do === "option") {
    const list = (e.getRootNode() as any).getElementById?.(e.getAttribute("aria-controls") || e.getAttribute("aria-owns") || "");
    const opts = (list ? [...list.querySelectorAll("[role=option]")] : all("[role=option]")).filter(shown);
    const hit = opts.find((o: any) => low(textOf(o)) === low(job.value!));
    return hit ? press(hit) : { options: opts.slice(0, 40).map(textOf) };
  }
  if (job.do === "element") return e;
  return null;
}

async function run(frame: B.Frame, job: Parameters<typeof inPage>[0], byValue = true): Promise<any> {
  const r = await B.call("Runtime.evaluate", { expression: `(${inPage.toString()})(${JSON.stringify(job)}, ${JSON.stringify(SEND_SRC)}, ${JSON.stringify(PAY_SRC)})`, contextId: frame.context, returnByValue: byValue, awaitPromise: true }, frame.sid);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] ?? "the page could not be read");
  return byValue ? r.result?.value : r.result;
}
// tsx (esbuild) wraps inner functions in __name(): the page has no such thing
const NAME = "globalThis.__name ||= (f) => f";

// ---------------------------------------------------------------- what kind of page this is

const BLOCKED = /access (is )?denied|you have been blocked|403 forbidden|unusual traffic|temporarily blocked|too many requests/i;
const HUMAN = /verify (that )?you('| a)?re (human|not a robot)|are you a robot|just a moment|security check|checking your browser/i;
const CODE = /check your (e-?mail|inbox)|verification code|enter (the|your|a) code|we('ve| have)? (just )?(sent|e-?mailed) (you )?(a|an|the) [\w -]{0,12}(code|link)|magic link|confirm your e-?mail/i;
const SIGN = /\b(sign ?in|log ?in|sign ?up|create (an |your )?account|welcome back)\b/i;
const SIGN_URL = /\/(log-?in|sign-?in|sign-?up|signin|signup|auth|register|session\/new)(\/|\?|#|$)/i;
/** An account being made is the user's part too, also before its password is asked for */
const NEW_ACCOUNT = /\/(registrations?|register|sign-?up)(\/|\?|#|$)/i;
const SENT = /thank(s| you) for (your )?(applying|application|submitting|submission|pitch)|(application|submission|pitch) (has been |was )?(received|submitted|sent)|we(['’]ve| have)? received your (application|submission|pitch)|successfully submitted/i;

/** A button that sends a code or a link to sign in with */
const SEND_CODE = /^(send|e-?mail|get)( me)?( a| an| the| my)?( magic| sign.?in| log.?in| verification| one.?time)? ?(code|link)\b|magic link/i;
const WITH = /^(continue|sign ?in|sign ?up|log ?in) with (google|linkedin|github|apple|microsoft)\b/i;
/** A box that asks only who is signing in */
const WHO = /^(your )?(work |personal )?(e-?mail|user ?name|phone|mobile)( address| number)?( or (e-?mail|user ?name|phone( number)?))?\W*$/i;
const who = (f: Live) => f.type === "email" || WHO.test(f.label);

export async function look(tab: B.Tab): Promise<Seen> {
  const away: Seen = { kind: "signin", hard: true, loading: false, url: "", fields: [], buttons: [], sent: false, apply: "" };
  // a sign-in provider's page is in front: nothing of this tab is read at all
  if ((await B.outside(tab)).signingIn) { await B.letGo(tab); return away; }
  const frames = await B.frames(tab), seen: any[] = [], fields: Seen["fields"] = [];
  for (const [i, f] of frames.entries()) {
    await B.call("Runtime.evaluate", { expression: NAME, contextId: f.context }, f.sid).catch(() => {});
    const r = await run(f, { do: "read" }).catch(() => null);
    seen[i] = r;
  }
  // the newest tab that has a form is the one to fill; its frames count as one page
  const withForm = seen.findIndex((r) => r && (fillable(r.fields) || shortStep(r)));
  const sid = withForm >= 0 ? frames[withForm].sid : "";
  for (const [i, r] of seen.entries()) if (r && (frames[i].sid === sid || frames.some((x) => x.sid === sid && !x.main))) fields.push(...r.fields.map((x: Live) => ({ ...x, frame: i })));
  const main = seen.find((r, i) => r && frames[i].main), status = frames.find((f) => f.main)?.status ?? 200;
  const some = seen.filter(Boolean), head = some.map((r) => r.head).join(" "), buttons: string[] = some.flatMap((r) => r.buttons);
  // every box on the page, also when they are too few to be a form
  const every: Live[] = some.flatMap((r) => r.fields), boxes = every.filter((f) => f.kind !== "checkbox"), few = boxes.length <= 1;
  const password = some.some((r) => r.passwords > 0), otp = some.some((r) => r.otp > 0);
  // a long answer or a file is what an application has and a sign-in has not
  const strong = every.some((f) => f.kind === "long" || f.kind === "file"), url = main?.url ?? "";
  const isForm = fillable(fields) || some.some(shortStep);
  // a sign-in or an account being made: a password, an address that says so, a code to be sent, only "who are you"
  const signing = password || (!strong && (NEW_ACCOUNT.test(url) || SIGN_URL.test(url) || buttons.some((b) => SEND_CODE.test(b)) || (few && buttons.some((b) => WITH.test(b))) ||
    (SIGN.test(head) && boxes.length > 0 && boxes.every(who))));
  const coded = otp || (CODE.test(head) && few);
  const kind: Seen["kind"] = status >= 400 && !password && !fillable(fields) || BLOCKED.test(head) && few ? (HUMAN.test(head) ? "check" : "blocked")
    : (HUMAN.test(head) && few) || (some.some((r) => r.captcha) && boxes.length === 0) ? "check"
    : password ? "signin" : coded ? "code" : signing ? "signin"
    : !isForm && (SIGN.test(head) || buttons.some((b) => WITH.test(b) || /^(continue with e-?mail|(sign|log) ?in\b)/i.test(b)) || every.some((f) => f.type === "email")) ? "signin"
    : isForm ? "form" : "noform";
  // a heading or a "Log in" button alone may be a page still on its way to its form: that one is read again
  const hard = kind === "code" || (kind === "signin" && (signing || boxes.length > 0));
  return { kind, hard, loading: some.some((r) => r.loading), url, fields: kind === "form" ? fields : [], buttons, sent: some.some((r) => SENT.test(`${r.head} ${r.text.slice(0, 600)}`)), apply: main?.apply ?? "" };
}
/** A form, and not only a search box or a newsletter line */
const fillable = (f: Live[]) => f.filter((x) => x.kind !== "checkbox").length >= 2 || f.some((x) => x.kind === "long" || x.kind === "file");
/** The short first page of a form of several: a real question, and a Next */
function shortStep(r: { fields: Live[]; buttons: string[]; head: string }): boolean {
  const boxes = r.fields.filter((f) => f.kind !== "checkbox");
  return boxes.length > 0 && !boxes.every(who) && !SIGN.test(r.head) && r.buttons.some((b) => /^(next|continue|next step)\b(?! with)/i.test(b));
}

// ---------------------------------------------------------------- one box

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function read(tab: B.Tab, key: string): Promise<{ frame: B.Frame; field: Live } | null> {
  const s = await look(tab), at = s.fields.find((f) => f.key === key);
  return at ? { frame: (await B.frames(tab))[at.frame], field: at } : null;
}
/** What the box holds right now, or null when it is gone */
export async function valueOf(tab: B.Tab, key: string): Promise<string | null> {
  return (await read(tab, key))?.field.value ?? null;
}

/** Puts the answer into the box and reads it back. false: it did not take, and nothing of it is left there (where that can
 *  be undone). Choices are one of the box's own options, split by the caller. */
export async function fill(tab: B.Tab, key: string, answer: string, values: string[] = [answer]): Promise<boolean> {
  const at = await read(tab, key);
  if (!at) return false;
  const { frame, field } = at;
  await B.arm(tab);
  await B.call("Runtime.evaluate", { expression: NAME, contextId: frame.context }, frame.sid).catch(() => {});
  if (field.kind === "file") return false;
  if (field.kind === "radio" || field.kind === "checkbox") {
    await run(frame, { do: "choose", key, values });
  } else if (field.kind === "dropdown" && !field.combo) {
    await run(frame, { do: "set", key, value: answer });
  } else if (field.kind === "dropdown") {
    await run(frame, { do: "open", key });
    await nap(150);
    let hit = await run(frame, { do: "option", key, value: answer });
    if (hit !== true) { // a long list: typing narrows it
      await run(frame, { do: "focus", key });
      await B.call("Input.insertText", { text: answer }, frame.sid).catch(() => {});
      for (let i = 0; i < 6 && hit !== true; i++) { await nap(250); hit = await run(frame, { do: "option", key, value: answer }); }
    }
    if (hit !== true) { await run(frame, { do: "clear", key }); await run(frame, { do: "blur", key }); return false; }
  } else if (field.kind === "date") {
    await run(frame, { do: "set", key, value: answer });
  } else {
    await run(frame, { do: "focus", key });
    await B.call("Input.insertText", { text: field.kind === "long" ? answer : answer.replace(/[\r\n]+/g, " ") }, frame.sid);
    await run(frame, { do: "blur", key }).catch(() => {});
  }
  await nap(120);
  const now = await valueOf(tab, key);
  const took = now !== null && (field.kind === "checkbox" ? values.every((v) => now.split(", ").includes(v))
    : field.kind === "text" && field.type === "tel" ? now.replace(/\D/g, "") === answer.replace(/\D/g, "") : same(now, answer));
  if (!took && (field.kind === "text" || field.kind === "long" || field.kind === "date")) await run(frame, { do: "clear", key }).catch(() => {});
  return took;
}

/** Empties a box of words, as the user would */
export async function clear(tab: B.Tab, key: string): Promise<boolean> {
  const at = await read(tab, key);
  if (!at || !["text", "long", "date"].includes(at.field.kind)) return false;
  await B.arm(tab);
  await B.call("Runtime.evaluate", { expression: NAME, contextId: at.frame.context }, at.frame.sid).catch(() => {});
  await run(at.frame, { do: "clear", key });
  return true;
}

/** Puts a file into its box. Some sites send it at once: only ever called after the user's yes. */
export async function attach(tab: B.Tab, key: string, path: string): Promise<boolean> {
  const at = await read(tab, key);
  if (!at || at.field.kind !== "file" || at.field.value) return false;
  await B.arm(tab);
  const o = await run(at.frame, { do: "element", key }, false);
  if (!o?.objectId) return false;
  await B.call("DOM.setFileInputFiles", { files: [path], objectId: o.objectId }, at.frame.sid);
  await nap(200);
  return true;
}

/** For the test of the rule "never press what sends": asks the one press for this element. false: refused. */
export async function tryPress(tab: B.Tab, css: string): Promise<boolean | null> {
  await B.arm(tab);
  for (const f of await B.frames(tab)) {
    await B.call("Runtime.evaluate", { expression: NAME, contextId: f.context }, f.sid).catch(() => {});
    const r = await run(f, { do: "press", value: css });
    if (r !== null) return r;
  }
  return null;
}
