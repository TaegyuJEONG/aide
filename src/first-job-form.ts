// The program's REAL application form, in Aide's own browser (first-job-form-browser.ts). Open it, wait while the user signs
// in, read its boxes, fill what has a source, ask what only the user knows, and stop before Submit. Aide presses no button
// and no link here. A form of several pages: the user presses Next, and Aide fills the page that comes. When the form cannot
// be used, Aide says so in one sentence and the prepared answers stay in Program Apply, with Copy buttons.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as P from "./aide-paths.js";
import * as FR from "./first-run-talk.js";
import * as C from "./first-job-core.js";
import * as A from "./first-job-apply.js";
import * as N from "./first-job-form-answers.js";
import * as B from "./first-job-form-browser.js";
import * as Pg from "./first-job-form-page.js";
import * as R from "./first-job-reach.js";

/** The most questions Aide asks while filling one form */
const MOST = 5;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const POLL = () => Number(process.env.VS_FORM_POLL_MS ?? 2000);

const job = (id: string, run: number) => { const j = C.jobNow(); return j?.id === id && j.web?.run === run && ["opening", "signin", "filling", "ready"].includes(j.phase) ? j : null; };
const tab = (): B.Tab => ({ target: C.work().tab ?? "" });
/** A newer drive, or none, takes over from an older one */
let turn = 0;
/** Stops watching the page (the job was left, or a test is over) */
export const stop = () => { turn++; };
/** What Aide asked the user to do there, so it is said once */
let told = "";
/** Once at a sign-in: the page was found closed and opened again, and words Aide could do nothing with were heard */
let reopened = false, unheard = 0;
/** The boxes of the page as last read */
let page: Pg.Seen | null = null;
/** What the boxes held when Aide handed the form over: what differs from it later is the user's own change */
let was = new Map<string, string>();
const snap = (fields: Pg.Live[]) => { was = new Map(fields.map((f) => [f.key, f.value])); };

// ---------------------------------------------------------------- opening

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])$/;
/** The sample walk and the tests give their own page: VS_FORM_URL, where {id} is the program's */
const address = (id: string, url: string | null) => process.env.VS_FORM_URL?.replaceAll("{id}", id) ?? url;

export async function open(d: C.JobDeps, id: string) {
  const j = C.jobNow()!, p = j.program!, run = j.web!.run, url = address(p.id, p.form_url ?? p.url);
  told = ""; page = null; was = new Map(); reopened = false; unheard = 0;
  if (!url) return fallback(d, id, "I don't have the address of its form.");
  // a home that is not the user's own (the sample walk, the tests) never reaches a real site
  let host = "";
  try { host = new URL(url).hostname; } catch {}
  if (B.sampleHome() && !LOCAL.test(host)) return fallback(d, id, "This is a sample walk, so I don't open the real site.");
  let why = "";
  try {
    const o = await B.openTab(url, C.work().tab);
    C.keepWork({ tab: o.tab.target });
    why = o.why;
  } catch (e: any) {
    console.log(`  (form: ${e?.message ?? e})`);
    return fallback(d, id, /Chrome is not on/.test(String(e?.message)) ? "I need Google Chrome to open the form, and I don't find it." : "I couldn't start my own browser.");
  }
  if (!job(id, run)) return;
  if (why) { console.log(`  (form: ${why})`); return fallback(d, id, "Its page didn't load."); }
  C.patch(id, { web: { ...job(id, run)!.web!, url } });
  await B.front(tab()); // once: the window the user is asked to look at
  return drive(d, id);
}

/** Watches the page and does what it calls for, until Aide has a question, or the job is over */
export async function drive(d: C.JobDeps, id: string) {
  const mine = ++turn, run = C.jobNow()?.web?.run;
  if (!run) return;
  let tries = 0, quiet = 0, followed = false, since = Date.now(), loading = 0;
  // the sign-in is the user's: what the tabs looked like from outside when Aide let go of them
  let away: string | null = null;
  while (mine === turn && job(id, run)) {
    let s: Pg.Seen;
    try {
      if (!(await B.there(tab()))) {
        // closed while the user was to sign in: opened again, once
        if (job(id, run)!.phase !== "signin" || reopened || !(await reopen(id))) return fallback(d, id, "The form's window is closed.");
        C.hint(d, "That window was closed, so I opened the page again.");
        away = null;
        continue;
      }
      if (away !== null) {
        const o = await B.outside(tab());
        if (o.signingIn || o.mark === away) { await sleep(POLL()); continue; }
        // an address changed, or the sign-in window closed: a moment for the page, then one look
        away = null;
        await sleep(Math.min(POLL(), 800));
        continue;
      }
      s = await Pg.look(tab());
    } catch (e: any) {
      if (++tries > 5) { console.log(`  (form: ${e?.message ?? e})`); return fallback(d, id, "I can't read that page."); }
      await sleep(500);
      continue;
    }
    if (mine !== turn || !job(id, run)) return;
    tries = 0; page = s;
    const j = job(id, run)!, done = new Set(j.web!.done);
    if (s.hard && (s.kind === "signin" || s.kind === "code")) {
      // asked for once it has stayed, and then nothing of Aide's is on the page
      if (s.url) {
        await sleep(Math.min(POLL(), 700));
        const again = await Pg.look(tab()).catch(() => null);
        if (again?.kind !== s.kind || again.url !== s.url) continue;
      }
      if (mine !== turn || !job(id, run)) return;
      await B.disarm(tab()).catch(() => {});
      if (j.phase !== "ready" && told !== s.kind) {
        told = s.kind;
        if (!(await C.say(d, id, asking(s.kind), { phase: "signin" }))) return;
      }
      await B.letGo(tab());
      away = (await B.outside(tab())).mark;
      continue;
    }
    if (j.phase === "ready") {
      // only a plain thank-you, with the form gone, counts as sent
      if (s.sent && !s.fields.some((f) => done.has(f.key))) return sent(d, id);
      // what the user changed or filled in the form themselves is what stands, also in Aide's copy
      if (s.kind === "form") for (const f of s.fields) if (was.has(f.key) && was.get(f.key) !== f.value) { was.set(f.key, f.value); theirs(id, f, f.value); }
      if (s.kind === "form" && s.fields.some((f) => !done.has(f.key))) {
        // the next page, which the user brought up
        if (!(await C.say(d, id, "Here is the next page. I'm filling it.", { phase: "filling" }))) return;
        continue;
      }
    } else if (s.kind === "form") {
      if (s.loading && ++loading < 12) { await sleep(Math.min(POLL(), 500)); continue; }
      // a page still being drawn has fewer boxes than it will have
      const count = s.fields.length;
      await sleep(400);
      const again = await Pg.look(tab()).catch(() => null);
      if (again?.kind !== "form" || again.fields.length !== count) continue;
      page = again;
      await B.disarm(tab()).catch(() => {});
      if (j.phase !== "filling" && !(await C.say(d, id, told ? "Thank you, the form is here. Now I'm filling it in." : "Now I'm filling it in. If I get stuck, I'll ask you here.", { phase: "filling" }))) return;
      told = "";
      return fill(d, id);
    } else {
      // an "Apply" link on the way in: following it sends nothing (it is an address, not a button)
      if (s.kind === "noform" && s.apply && !followed && LOCAL.test(new URL(s.apply).hostname) === LOCAL.test(new URL(s.url).hostname)) {
        followed = true;
        await B.openTab(s.apply, C.work().tab).catch(() => {});
        continue;
      }
      if ((s.kind === "blocked" || s.kind === "noform") && j.phase === "opening" && Date.now() - since < 6000) { await sleep(500); continue; }
      if (s.kind === "blocked") return fallback(d, id, "The site doesn't let my browser in.");
      const line = LINES[s.kind];
      // what stays the same for a moment is said, not a page on its way to the next one
      if (told !== s.kind && ++quiet > 1) {
        told = s.kind; quiet = 0;
        await B.disarm(tab()).catch(() => {});
        if (!(await C.say(d, id, line, { phase: "signin" }))) return;
      }
    }
    if (mine !== turn) return;
    // the browser is only looked at, never reloaded; after ten minutes less often
    await sleep(Date.now() - since > 10 * 60_000 ? POLL() * 5 : told || j.phase === "ready" ? POLL() : Math.min(POLL(), 500));
  }
}
/** What is said at a sign-in. The first time: whose browser this is (the user's decision, 2026-12-28) */
function asking(kind: "signin" | "code"): string {
  // once for this Mac, not once for each application
  const said = join(P.meDir(), "own-browser-said");
  if (kind === "code" || existsSync(said)) return LINES[kind];
  writeFileSync(said, new Date().toISOString());
  return "It wants you to sign in first. I work in my own browser, not in yours. Your saved cards and logins stay in yours. So please sign in here, in mine. I never type your password. When you're in, I go on. If I don't, say: I'm signed in.";
}
const LINES: Record<Exclude<Pg.Seen["kind"], "form" | "blocked">, string> = {
  signin: "It wants you to sign in first. Please do that in my browser. I never type your password.",
  code: "It sent you a code or a link by email. Please finish that in my browser.",
  check: "It checks that you are a person. Please do that in my browser.",
  noform: "I don't see the application form yet. Open it in my browser, and I'll fill it.",
};

/** The user says they are done there: look now */
export async function ready(d: C.JobDeps, id: string) {
  const s = await Pg.look(tab()).catch(() => null);
  if (C.jobNow()?.id !== id || C.jobNow()!.phase !== "signin") return;
  if (s?.hard) await B.letGo(tab()).catch(() => {});
  if (s && s.kind !== "form") return C.hint(d, s.kind === "noform" ? "I still don't see the form. Open it in my browser, or say: skip the form." : "I still see that page. Finish it in my browser, or say: skip the form.");
  return drive(d, id);
}

/** The page again, in a window of its own. false: it did not come */
async function reopen(id: string): Promise<boolean> {
  const url = C.jobNow()?.web?.url;
  reopened = true;
  if (!url) return false;
  const o = await B.openTab(url, C.work().tab).catch(() => null);
  if (!o || o.why || C.jobNow()?.id !== id) return false;
  C.keepWork({ tab: o.tab.target });
  await B.front(o.tab);
  return true;
}
const OTHER = "Or say: use my prepared answers.";
/** The user says it does not work, or says something Aide can do nothing with a second time: look again, not the same words */
export async function stuck(d: C.JobDeps, id: string, said: "trouble" | "other") {
  if (said === "other" && !unheard++) return C.hint(d, "Do that in my browser window. I'll see when you're done.");
  if (!(await B.there(tab()))) {
    if (!(await reopen(id))) return fallback(d, id, "The form's window is closed.");
    C.hint(d, `Its window was gone, so I opened the page again. Try there. ${OTHER}`);
    return drive(d, id);
  }
  const s = await Pg.look(tab()).catch(() => null);
  if (C.jobNow()?.id !== id || C.jobNow()!.phase !== "signin") return;
  if (s?.kind === "form") return drive(d, id);
  if (s?.hard) await B.letGo(tab()).catch(() => {});
  await B.front(tab());
  return C.hint(d, `I looked again, and the form isn't there yet. ${OTHER}`);
}

// ---------------------------------------------------------------- filling

const set = (id: string, key: string, p: Partial<C.Field>) => C.patch(id, { form: (C.jobNow()?.form ?? []).map((f) => (f.id === key ? { ...f, ...p } : f)) });
const box = (f: Pg.Live): C.Field => ({ id: f.key, label: f.label, long: f.kind === "long", kind: f.kind, required: f.required, max: f.max, options: f.options,
  answer: f.value, source: f.value ? "already in the form" : "", quote: "", state: f.value ? "kept" : "empty" });
/** How long the words take to show in a box: the sample walk types them in the same time */
const typing = (t: string) => (B.headless() ? Math.min(1800, 300 + t.length * 9) * Number(process.env.VS_FIRST_RUN_PACE ?? 1) : 0);

async function fill(d: C.JobDeps, id: string) {
  const run = C.jobNow()!.web!.run, here = () => { const j = job(id, run); return j?.phase === "filling" ? j : null; };
  // twice: an answer can open more boxes under it
  for (let round = 0; round < 3; round++) {
    let j = here();
    if (!j) return;
    const s: Pg.Seen | null = round ? await Pg.look(tab()).catch(() => null) : page;
    if (!s || s.kind !== "form") break;
    page = s;
    const fresh = s.fields.filter((f) => !j!.web!.done.includes(f.key));
    if (!fresh.length) break;
    // the first page replaces the prepared answers in the job: these are the real boxes
    const form = j.web!.done.length ? [...j.form!] : [];
    for (const f of fresh) if (!form.some((x) => x.id === f.key)) form.push(box(f));
    const open = fresh.filter((f) => !f.value && f.kind !== "file" && !N.yours(f));
    C.patch(id, { form: form.map((x) => (open.some((f) => f.key === x.id) ? { ...x, state: "working" as const } : x)) });
    const got = await N.answers(id, open);
    if (!here()) return;
    if (got.played) C.patch(id, { played: true });
    C.patch(id, { form: C.jobNow()!.form!.map((x) => (x.state === "working" ? { ...x, state: "empty" as const } : x)) });
    for (const f of fresh) {
      j = here();
      if (!j) return;
      const a = got.by.get(f.key);
      C.patch(id, { web: { ...j.web!, at: f.key } });
      if (a && !(await put(id, f, a.answer, { source: a.source, quote: a.quote, state: a.said ? "said" : "filled" }))) set(id, f.key, { state: "empty" });
      if (a) await sleep(typing(a.answer));
      j = here();
      if (!j) return;
      C.patch(id, { web: { ...j.web!, done: [...j.web!.done, f.key] } });
    }
  }
  if (here()) return after(d, id);
}

/** One box, unless the user has typed there meanwhile: theirs is never written over */
async function put(id: string, f: Pg.Live, answer: string, as: Pick<C.Field, "source" | "quote" | "state">): Promise<boolean> {
  const made = N.shaped(answer, f);
  if (!made) return false;
  try {
    const now = await Pg.valueOf(tab(), f.key);
    if (now === null) return false;
    if (now) { set(id, f.key, { answer: now, source: "already in the form", quote: "", state: "kept" }); return true; }
    set(id, f.key, { answer: made.answer, ...as });
    if (await Pg.fill(tab(), f.key, made.answer, made.values)) return true;
  } catch (e: any) { console.log(`  (form: ${e?.message ?? e})`); }
  set(id, f.key, { answer: "", source: "", quote: "", state: "empty" });
  return false;
}

// ---------------------------------------------------------------- the questions, the files, the end

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, "")}...` : s);
/** What Aide asks for a box, or "": it is better left to the user in the form */
function question(f: C.Field): string {
  const def = A.FORM.find((x) => x.id === N.keptId(f.label));
  if (f.options?.length) return f.options.length <= 5 && (f.kind === "radio" || f.kind === "dropdown") ? `${short(f.label, 100)}${/[?:]$/.test(f.label) ? "" : ":"} ${f.options.join(", or ")}?` : "";
  if (f.kind === "dropdown" || f.kind === "radio" || f.kind === "checkbox" || f.kind === "file") return "";
  if (def) return def.question;
  return /\?$/.test(f.label) ? short(f.label, 160) : `What should I put for ${short(f.label, 100).replace(/[:.]$/, "")}?`;
}
const asked = () => C.work().queue ?? [];
/** The box asked about next: one the form requires first, then the ones most programs ask */
function nextBox(j: C.Job): C.Field | undefined {
  if (asked().filter((k) => k !== "files").length >= MOST) return;
  const order = A.askFirst(A.questions(), j.program?.id), rank = (f: C.Field) => { const at = order.indexOf(N.keptId(f.label)); return (f.required ? 0 : 100) + (at < 0 ? 50 : at); };
  const onPage = new Set(page?.fields.map((f) => f.key));
  return j.form!.filter((f) => !f.answer && f.state === "empty" && onPage.has(f.id) && !asked().includes(f.id) && question(f) && !N.yours(page!.fields.find((x) => x.key === f.id)!)
    && (f.required || A.FORM.some((x) => x.id === N.keptId(f.label)) || N.usual(f.label)) && A.answerKept(N.keptId(f.label)) !== "")
    .sort((a, b) => rank(a) - rank(b))[0];
}

/** After the boxes: the next question, then the files, then the user's turn */
export async function after(d: C.JobDeps, id: string): Promise<void> {
  let j = C.jobNow();
  if (j?.id !== id || !j.web) return;
  if (!page) { page = await Pg.look(tab()).catch(() => null); j = C.jobNow()!; }
  if (!page) return fallback(d, id, "I can't read that page.");
  // the page turned into a sign-in while it was being filled: that is the user's again
  const now = await Pg.look(tab()).catch(() => null);
  if (now?.hard) { C.patch(id, { phase: "filling", ask: null }); return drive(d, id); }
  const f = nextBox(j);
  if (f) {
    const q = question(f), first = !asked().length;
    C.keepWork({ queue: [...asked(), f.id] });
    set(id, f.id, { state: "ask" });
    await B.disarm(tab()).catch(() => {});
    C.patch(id, { web: { ...C.jobNow()!.web!, at: f.id } });
    return void C.say(d, id, `${first ? "I'm stuck on this one. " : ""}${q}`, { phase: "ask", ask: { id: f.id, question: q } });
  }
  const files = N.toAttach(page.fields);
  if (files.length && !asked().includes("files")) {
    const q = `Should I add your ${files.map((x) => x.what).join(" and ")}? Some sites send a file as soon as it is added.`;
    C.keepWork({ queue: [...asked(), "files"] });
    C.patch(id, { web: { ...j.web!, at: "" } });
    return void C.say(d, id, q, { phase: "ask", ask: { id: "files", question: q } });
  }
  return finish(d, id);
}

async function finish(d: C.JobDeps, id: string) {
  const j = C.jobNow()!, fields = page!.fields;
  C.patch(id, { web: { ...j.web!, at: "" }, form: j.form!.map((f) => (f.state === "ask" || f.state === "working" ? { ...f, state: "empty" as const } : f)) });
  snap(fields);
  await B.disarm(tab()).catch(() => {});
  const next = page!.buttons.some((b) => /^(next|continue|next step|save (and|&) continue)\b/i.test(b)) && !page!.buttons.some((b) => /^(submit|send|apply|finish)\b/i.test(b));
  const theirs = fields.some((f) => !f.value && N.yours(f));
  const line = next ? `That's all I can fill on this page. ${theirs ? "Tick the consent boxes, p" : "P"}ress Next yourself, and I'll fill the next one.`
    : `That's all I can fill. ${theirs ? "Do the personal and consent boxes, check it," : "Check it,"} then press Submit yourself.`;
  if (!(await C.say(d, id, line, { phase: "ready", ask: null }))) return;
  C.cardEnd(d, id, { ok: true, text: `${count(C.jobNow()!)}. You check it and press Submit.` });
  return drive(d, id);
}
export const count = (j: C.Job) => `Filled ${j.form!.filter((f) => f.answer).length} of ${j.form!.length} boxes`;

/** The user answered a question about a box of the live form (or about the files) */
export async function answer(d: C.JobDeps, id: string, key: string, text: string) {
  const j = C.jobNow()!;
  if (key === "files") {
    const yes = C.answerOf(text) === "yes", no = C.answerOf(text) === "no";
    if (!yes && !no) return C.hint(d, "Say yes and I add them. Or say no.");
    C.patch(id, { ask: null, phase: "filling" });
    let failed = false;
    if (yes) for (const f of N.toAttach(page?.fields ?? [])) {
      const ok = await Pg.attach(tab(), f.key, f.path).catch(() => false);
      if (ok) set(id, f.key, { answer: f.name, source: "your own file", state: "filled" }); else failed = true;
    }
    page = await Pg.look(tab()).catch(() => page);
    if (failed) C.hint(d, "One file didn't go in. Please add it yourself.");
    return after(d, id);
  }
  const f = page?.fields.find((x) => x.key === key) ?? (page = await Pg.look(tab()).catch(() => null))?.fields.find((x) => x.key === key);
  const said = C.oneLine(text, 4000);
  if (!said) return C.hint(d, j.ask!.question);
  if (/\?$/.test(said)) return C.hint(d, `I need your answer for the form, or say skip. ${j.ask!.question}`);
  const skip = A.SKIP.test(said), kept = N.keptId(f?.label ?? key);
  let made: { answer: string } | null = null;
  if (!skip && f) {
    const one = said.replace(/^(?:it'?s|it is|the)\s+/i, "").replace(/[.!\s]+$/, "");
    made = N.shaped(f.options.length || f.type ? one : said, f);
    if (!made) return C.hint(d, f.options.length ? `It has to be one of these: ${f.options.slice(0, 5).join(", ")}. Or say skip.` : !N.fits(said, f) ? "That is too long for this box. Give me a shorter one, or say skip." : "That doesn't fit this box. Try again, or say skip.");
  }
  if (!f) return after(d, id);
  C.patch(id, { ask: null, phase: "filling" });
  set(id, key, { state: "empty" });
  A.remember(kept, f.label, skip ? "" : made!.answer);
  if (!skip && !(await put(id, f, made!.answer, { source: "you said it just now", quote: made!.answer, state: "said" }))) C.hint(d, "That didn't go into the box. Please type it there yourself.");
  return after(d, id);
}

// ---------------------------------------------------------------- the user's own changes

/** A box the user changed: their words stand, Aide leaves it alone from now on, and the answer it keeps is theirs */
function theirs(id: string, f: Pg.Live, value: string) {
  const j = C.jobNow();
  if (j?.id !== id || !j.web || f.kind === "file" || N.yours(f)) return;
  if (!j.web.done.includes(f.key)) C.patch(id, { web: { ...j.web, done: [...j.web.done, f.key] } });
  set(id, f.key, { answer: value, source: value ? "you changed it in the form" : "", quote: "", state: value ? "kept" : "empty" });
  if (value) A.corrected(N.keptId(f.label), value);
}
/** The user's own typing, where the window they see is not the form itself (the sample walk): it goes into the form as typed */
export async function corrected(id: string, key: string, value: string) {
  const j = C.jobNow();
  if (j?.id !== id || !j.web || !["filling", "ask", "ready"].includes(j.phase)) return;
  const f = (await Pg.look(tab()).catch(() => null))?.fields.find((x) => x.key === key);
  if (!f) return;
  const said = value ? C.oneLine(value, 4000) : "";
  const took = said ? await Pg.fill(tab(), key, said).catch(() => false) : await Pg.clear(tab(), key).catch(() => false);
  await B.disarm(tab()).catch(() => {});
  if (!took) return;
  was.set(key, (await Pg.valueOf(tab(), key)) ?? said);
  theirs(id, f, said);
}

// ---------------------------------------------------------------- the ends

async function sent(d: C.JobDeps, id: string) {
  // the sample walk's form goes nowhere: it is never called sent
  const practice = R.sample(), line = practice ? "Practice: nothing was sent." : "I can see that it was sent. You pressed Submit yourself.";
  A.mark(C.jobNow()!.program!.id, practice ? "practiced" : "submitted");
  if (!(await C.say(d, id, line, { phase: "sent", web: { ...C.jobNow()!.web!, sent: true } }))) return;
  await sleep(1500 * Number(process.env.VS_FIRST_RUN_PACE ?? 1)); await C.turn(d);
  if (C.isNow(id) && C.jobNow()!.phase === "sent") A.over(d, id);
}

/** The form cannot be used. One sentence, and the prepared answers are where they can be copied. */
export async function fallback(d: C.JobDeps, id: string, why: string) {
  turn++;
  const j = C.jobNow();
  if (j?.id !== id) return;
  const name = A.short(j.program!);
  C.patch(id, { web: undefined, form: A.preparedForm(j.program!.id) ?? j.form });
  if (!(await C.say(d, id, `${why} Your answers are in Program Apply, with Copy buttons.`, { phase: "done", ask: null }))) return;
  C.cardEnd(d, id, { ok: true, text: `Could not use the form of ${name.replace(/\.$/, "")}. The answers are in Program Apply.` });
  C.cardNote(id, { summary: `Could not use the form of ${name.replace(/\.$/, "")}. The answers are in Program Apply. Nothing was sent.`, look: false }, d);
  FR.writeJournal({ at: new Date().toISOString(), path: "continue", asked: `Fill the application form of ${name}`, project: j.project!.name, cwd: j.project!.cwd, ok: false, did: `The form of ${name} could not be used: ${why} Nothing was sent.` });
  d.move("end");
}

/** After a restart of Aide: the window is still there, or the form is said to be gone */
export async function resume(d: C.JobDeps, id: string) {
  page = null; told = ""; was = new Map();
  const j = C.jobNow();
  if (j?.id !== id || !j.web) return;
  if (j.phase === "ask") return;
  if (!(await B.there(tab()))) return fallback(d, id, "I was restarted, and the form's window is closed.");
  if (j.phase === "filling") C.patch(id, { form: j.form?.map((f) => (f.state === "working" ? { ...f, state: "empty" as const } : f)) });
  return drive(d, id);
}
