// The application material: the answers most startup applications ask for, kept for each project with where each came from.
// Once the user's things are confirmed, first-job-apply.ts fills what it can prove. Here Aide asks for the rest one at a
// time, asks about the answers its source does not prove ("Please check"), and keeps every word for the next form.
// The user sees it on Program Apply's Application material page (cc/fundraising.js), written only here:
// <Aide home>/me/application-material.json.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as P from "./aide-paths.js";
import * as C from "./first-job-core.js";
import * as A from "./first-job-apply.js";
import { programList } from "./first-job-programs.js";

export type Item = { id: string; label: string; question: string; help: string; answer: string; source: string; quote: string; state: "found" | "said" | "blank";
  /** one of the common questions: it counts in "14 of 14". The others are only shown when something was found */ common: boolean;
  check?: boolean; skipped?: boolean; /** an answer the user said is not right: it does not come back */ wrong?: string };
export type Entry = { cwd: string; name: string; product: string; at: string; items: Item[] };

export const materialFile = () => join(P.meDir(), "application-material.json");
const all = (): Record<string, Entry> => { try { return JSON.parse(readFileSync(materialFile(), "utf8")).projects ?? {}; } catch { return {}; } };
export const entry = (cwd: string, product = ""): Entry | undefined => all()[A.productKey(cwd, product)];
const put = (e: Entry) => C.write(materialFile(), { projects: { ...all(), [A.productKey(e.cwd, e.product)]: { ...e, at: new Date().toISOString() } } });

/** The job's answers as they are now, as the material of its project */
export function keep(id: string) {
  const j = C.jobNow(), product = C.work().product ?? "";
  if (j?.id !== id || !j.project || !j.form) return;
  const was = entry(j.project.cwd, product), mine = A.saved(), here = mine.products?.[A.productKey(j.project.cwd, product)] ?? {};
  const item = (d: (typeof A.FORM)[number], common: boolean): Item => {
    const f = j.form!.find((x) => x.id === d.id), q = A.MATERIAL.find((x) => x.id === d.id), old = was?.items.find((x) => x.id === d.id);
    const skipped = !f?.answer && (old?.skipped || (d.me ? mine.me : here)?.[d.id]?.answer === "") || !!f?.check && old?.skipped;
    return { id: d.id, label: d.label, question: d.question, help: q?.help ?? "", answer: f?.answer ?? "", source: f?.answer ? f.source : "", quote: f?.answer ? f.quote : "",
      state: !f?.answer ? "blank" : f.state === "said" ? "said" : "found", common, ...(f?.check && f.answer ? { check: true } : {}), ...(skipped ? { skipped: true } : {}), ...(old?.wrong ? { wrong: old.wrong } : {}) };
  };
  const common = A.MATERIAL.map((m) => item(A.FORM.find((f) => f.id === m.id)!, true));
  const more = A.FORM.filter((d) => !A.MATERIAL.some((m) => m.id === d.id)).map((d) => item(d, false)).filter((x) => x.answer || x.wrong || x.skipped);
  put({ cwd: j.project.cwd, name: j.form.find((f) => f.id === "company_name")?.answer || j.project.name, product, at: "", items: [...common, ...more] });
}
/** One answer changed: the material says the same, whoever changed it */
export function change(cwd: string, product: string, id: string, p: Partial<Item>) {
  const e = entry(cwd, product);
  if (!e) return;
  const d = A.FORM.find((f) => f.id === id), has = e.items.some((x) => x.id === id);
  const items = has || !d ? e.items : [...e.items, { id, label: d.label, question: d.question, help: "", answer: "", source: "", quote: "", state: "blank" as const, common: false }];
  put({ ...e, items: items.map((x) => (x.id === id ? { ...x, ...p } : x)) });
}

const here = () => { const j = C.jobNow(); return j?.project ? entry(j.project.cwd, C.work().product ?? "") : undefined; };
/** What is left to ask: first the blanks, then what needs a look */
function open(e: Entry | undefined): string[] {
  const items = e?.items.filter((x) => !x.skipped) ?? [];
  return [...items.filter((x) => x.common && !x.answer), ...items.filter((x) => x.check && x.answer)].map((x) => x.id);
}
export const counted = (e: Entry | undefined) => {
  const common = e?.items.filter((x) => x.common) ?? [];
  return { have: common.filter((x) => x.answer).length, of: common.length || A.MATERIAL.length, check: common.filter((x) => x.check && x.answer).length };
};
export const readyLine = (e: Entry | undefined) => {
  const n = counted(e);
  return `Your application material is ready: ${n.have} of ${n.of}.${n.check ? ` Please check ${n.check === n.have ? (n.check === 1 ? "it" : "them") : n.check === 1 ? "one of them" : `${n.check} of them`}.` : ""}`;
};

/** After the answers that could be found: the questions, or ready at once */
export function start(d: C.JobDeps, id: string, lead: string): Promise<void> {
  C.keepWork({ queue: open(here()), saved: 0 });
  return next(d, id, lead, true);
}
export async function next(d: C.JobDeps, id: string, lead = "", first = false): Promise<void> {
  const j = C.jobNow();
  if (j?.id !== id) return;
  const e = here(), queue = (C.work().queue ?? []).filter((x) => open(e).includes(x)), item = e?.items.find((x) => x.id === queue[0]);
  C.keepWork({ queue });
  if (!item) {
    const saved = C.work().saved ?? 0, thanks = saved ? `Thank you. I'll remember ${saved > 1 ? "those" : "that"}, so the next form won't ask you again.` : "";
    return void (await C.say(d, id, [lead, thanks, readyLine(e)].filter(Boolean).join(" "), { phase: "material-ready", ask: null, check: undefined }));
  }
  const check = !!item.check && !!item.answer;
  const question = check ? `I found one I'm not sure of: ${item.label.toLowerCase()}. Is it right?` : item.question;
  const intro = !first || check ? "" : "Now a few I couldn't find. Skip any you like. ";
  await C.say(d, id, `${lead ? `${lead} ` : ""}${intro}${question}`, { phase: "material", ask: { id: item.id, question, help: check ? `Say yes, or give me the right answer. ${item.help}`.trim() : item.help, ...(check ? { check: true } : {}) } });
}

export const SKIP_REST = /^\W*(?:(?:ok(?:ay)?|please|no)[, ]+)*(?:skip (?:the rest|all(?: of (?:them|these))?|everything|them all)|(?:that'?s|that is) (?:enough|all)(?: for now)?|(?:i'?m|we'?re) done|enough(?: for now)?|no more(?: questions)?|later|not now|stop asking)[.! ]*$/i;
const YES = /^\W*(?:yes|yeah|yep|correct|right|that'?s (?:right|correct|it)|it is|looks (?:right|good)|that is right)(?:[, ]+(?:that'?s (?:right|correct|it)|it is|please))?[.! ]*$/i;
const NO = /^\W*(?:no|nope|wrong|not (?:right|quite)|that'?s (?:not right|wrong)|it is not|it isn'?t)[.! ]*$/i;
const YES_NO = new Set(["has_revenue", "funding", "active_users"]);

/** Said or typed while a question of the material is open. field: the one the words were typed for */
export function answer(d: C.JobDeps, id: string, field: string, text: string): void | Promise<void> {
  const j = C.jobNow();
  if (j?.id !== id || j.phase !== "material" || !j.ask) return;
  if (j.ask.id !== field) return C.hint(d, `That one is answered already. ${j.ask.question}`);
  const def = A.FORM.find((f) => f.id === field)!, item = here()?.items.find((x) => x.id === field), check = !!j.ask.check;
  let said = C.oneLine(text, 2000);
  if (!said) return C.hint(d, j.ask.question);
  if (SKIP_REST.test(said)) return finishAsking(d, id);
  if (A.SKIP.test(said) || /^\W*(?:skip|pass|next)\b.{0,12}$/i.test(said)) {
    if (check) change(j.project!.cwd, C.work().product ?? "", field, { skipped: true });
    else { A.keepMine(field, ""); change(j.project!.cwd, C.work().product ?? "", field, { skipped: true }); }
    return move(d, id, field);
  }
  if (C.wish(said)) return C.hint(d, `I can't do that while we fill this in. Say skip the rest to stop here. ${j.ask.question}`);
  if (C.answerOf(said) === "ask") return C.hint(d, `I need your answer for the form, or say skip. ${j.ask.question}`);
  if (check && YES.test(said)) return confirm(d, id, field);
  if (check && NO.test(said)) {
    const cwd = j.project!.cwd, product = C.work().product ?? "";
    A.forget(cwd, product, field);
    change(cwd, product, field, { answer: "", source: "", quote: "", state: "blank", check: undefined, wrong: item?.answer });
    C.patch(id, { form: j.form!.map((f) => (f.id === field ? { ...f, answer: "", source: "", quote: "", check: undefined, state: "empty" as const } : f)) });
    return void C.say(d, id, `Okay, I took it out. ${item!.question}`, { ask: { id: field, question: item!.question, help: item!.help } });
  }
  if (!check && !YES_NO.has(field) && (YES.test(said) || NO.test(said))) return C.hint(d, `Tell me in a few words, or say skip. ${j.ask.question}`);
  if (check) said = said.replace(/^\W*(?:no|nope)[,.]\s*/i, "") || said;
  if (field === "company_name") said = said.replace(/[.!\s]+$/, "");
  const long = A.tooLong(said, def);
  if (long) return C.hint(d, `${long} Give me a shorter one, or say skip.`);
  A.keepMine(field, said);
  C.keepWork({ saved: (C.work().saved ?? 0) + 1 });
  C.patch(id, { form: j.form!.map((f) => (f.id === field ? { ...f, answer: said, source: "you said it just now", quote: said, check: undefined, state: "said" as const } : f)) });
  return move(d, id, field);
}
/** The found answer is right: from now on it is the user's own, with where Aide found it */
function confirm(d: C.JobDeps, id: string, field: string): void | Promise<void> {
  const j = C.jobNow()!, f = j.form!.find((x) => x.id === field)!;
  const source = A.confirmed(j.project!.cwd, C.work().product ?? "", field, f.answer, f.source, f.quote);
  C.patch(id, { form: j.form!.map((x) => (x.id === field ? { ...x, source, check: undefined, state: "said" as const } : x)) });
  return move(d, id, field);
}
function move(d: C.JobDeps, id: string, field: string): Promise<void> {
  C.keepWork({ queue: (C.work().queue ?? []).filter((x) => x !== field) });
  C.patch(id, { ask: null });
  return next(d, id);
}
function finishAsking(d: C.JobDeps, id: string): Promise<void> {
  C.keepWork({ queue: [] });
  return next(d, id);
}

const CHOOSE = /\b(choose|pick|program|let'?s|yes|yeah|sure|ok(?:ay)?|apply|go on|continue)\b/i;
/** Words at "ready". The name of a program opens that one */
export function readySaid(d: C.JobDeps, id: string, t: string): void | Promise<void> {
  const named = A.programSaid(t);
  if (named) return choose(d, id, named);
  if (/\b(later|not (?:now|yet)|no|nope|that'?s all|i'?m done|done|enough)\b/i.test(t) && !/\?\s*$/.test(t)) return later(d, id);
  if (C.answerOf(t) !== "ask" && !C.wish(t) && CHOOSE.test(t)) return choose(d, id);
  return C.hint(d, "Say choose a program, or say later. Nothing is sent either way.");
}
export function choose(d: C.JobDeps, id: string, program = ""): void | Promise<void> {
  const j = C.jobNow();
  if (j?.id !== id || !["material-ready", "material"].includes(j.phase)) return;
  keep(id);
  C.keepWork({ queue: [] });
  if (program) { C.patch(id, { phase: "program", ask: null, programs: programList().programs }); return A.program(d, id, program, []); }
  if (j.program) { C.patch(id, { phase: "program", ask: null, programs: programList().programs }); return A.program(d, id, j.program.id, []); }
  return void C.say(d, id, A.READY, { phase: "program", ask: null, programs: programList().programs });
}
export async function later(d: C.JobDeps, id: string): Promise<void> {
  const j = C.jobNow();
  if (j?.id !== id || j.phase !== "material-ready") return;
  const n = counted(here());
  if (!(await C.say(d, id, "Okay. I'll keep your answers for later. Nothing was sent.", { phase: "done", ask: null }))) return;
  C.cardNote(id, { summary: `Application material is ready: ${n.have} of ${n.of} answers. Nothing was sent.`, look: true }, d);
  d.move("end");
}

/** A press on the material page: the open question's own buttons, "ready"'s two, or a change of any answer at any time */
export function press(d: C.JobDeps, a: { id?: unknown; text?: unknown; cwd?: unknown; product?: unknown }): void | Promise<void> {
  const j = C.jobNow(), field = String(a.id), text = C.oneLine(a.text, 2000);
  // the two things asked about a product Aide has nothing to read of
  if (j?.phase === "ask" && j.told && j.ask?.id === field) return A.answer(d, j.id, field, String(a.text));
  if (field === "ready") return !j ? undefined : text === "later" ? later(d, j.id) : text === "choose" ? choose(d, j.id) : undefined;
  if (j?.phase === "material" && SKIP_REST.test(text)) return finishAsking(d, j.id);
  const cwd = String(a.cwd ?? j?.project?.cwd ?? ""), product = String(a.product ?? ""), mine = j?.project?.cwd === cwd && (C.work().product ?? "") === product;
  if (j && mine && j.phase === "material" && j.ask?.id === field) return answer(d, j.id, field, text);
  const def = A.FORM.find((f) => f.id === field), item = entry(cwd, product)?.items.find((x) => x.id === field);
  if (!def || !text || /^skip\b/i.test(text)) return;
  if (j && !C.TERMINAL.has(j.phase) && !["material", "material-ready", "program"].includes(j.phase)) return C.hint(d, "Let's finish this first. Then you can change any answer.");
  let now: Partial<C.Field>;
  if (text === "yes" && item?.check) now = { answer: item.answer, source: A.confirmed(cwd, product, field, item.answer, item.source, item.quote), quote: item.quote };
  else {
    const long = A.tooLong(text, def);
    if (long) return C.hint(d, long);
    A.changed(cwd, product, field, text);
    now = { answer: text, source: "you said it just now", quote: text };
  }
  if (j && mine && j.form) {
    C.patch(j.id, { form: j.form.map((f) => (f.id === field ? { ...f, ...now, check: undefined, state: "said" as const } : f)) });
    if (j.phase === "material") C.keepWork({ queue: (C.work().queue ?? []).filter((x) => x !== field) });
  }
  C.heardIt();
}
