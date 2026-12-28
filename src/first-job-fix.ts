// Continue a project: one small step after another, a fix or a change, in the user's own project by the same safe worker as every
// project job (project-work.ts: sandbox, nothing leaves the Mac), then the page it shows on, with the changed words pointed at.
// Keep it, or undo it, then the next one. Each step has a copy of its own of the project as it was, kept until the user leaves
// the job, so the kept steps can be undone too, one at a time, the latest first. A new app (first-job-own.ts) goes on here too.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import * as FR from "./first-run-talk.js";
import * as PW from "./project-work.js";
import * as UP from "./user-projects.js";
import { isOff } from "./claude-projects.js";
import * as C from "./first-job-core.js";
import * as U from "./first-job-undo.js";

const copies = () => join(C.jobDir(), "undo");
const store = (id: string, n: number) => join(copies(), id, String(n));
const changeList = (at: string) => join(at, "changes.json");
const listOf = (at: string): U.Change[] => { try { return JSON.parse(readFileSync(changeList(at), "utf8")); } catch { return []; } };
const NEXT = "What's next?";
const HISTORY_MOVED = "The saved version history also changed during this job.";
const HISTORY_LEFT = "The saved version history changed during this job too, and I left that as it is.";
/** The job stands still at a place where the user says what to change */
export const ready = (j: C.Job) => (j.kind === "fix" ? ["words", "next"] : j.kind === "build" && j.where === "own" ? ["made", "next"] : []).includes(j.phase);
export const kept = (j: C.Job) => (j.steps ?? []).filter((s) => s.state === "kept");
/** The copies of jobs that are over. The one a stopped step still puts its files back from is left to that step. */
export function forget(but = "") {
  let ids: string[] = [];
  try { ids = readdirSync(copies()); } catch { return; }
  for (const id of ids) if (id !== but && id !== running) U.drop(join(copies(), id));
}
let running = "";
/** Back to "what's next?", with what just happened said first */
const rest = (d: C.JobDeps, id: string, line: string, p: Partial<C.Job> = {}) => C.say(d, id, `${line.trim()} ${NEXT}`, { offer: undefined, ...p, phase: "next", change: undefined });

const ASK = [
  "[first-job:fix] This is one small next step in the project: something to fix, or something to change (a size, a color, a line of text). Do just that and leave everything else as it is. If it asks for more than one small step, do only the first part that can be seen, and say what is left. Do not commit, push or install anything. After your plain sentences, end with exactly these two lines:",
  "PAGE: <the html file (path inside the project) that shows the change when opened as a file, or a localhost address only if that server is running already, or none. Do not start a server and do not guess an address>",
  "TEXT: <the words now visible on that page at the changed place, copied exactly, or none>",
].join("\n");
const CARRY = "[first-job:carry] The user asked for this before in this project, and now wants to carry on with it. Look first at what is there already, then do the next small part that is missing.";

/** One fix at a time: a new one waits until a stopped one has put its files back. */
let lane: Promise<unknown> = Promise.resolve();
export const idle = () => lane;

/** The worker a step is given to: a step changes files, so the project's matching agent, its Coder, or the ready Builder */
const workerOf = (cwd: string, said: string) => UP.changer(said, UP.entryOf(cwd)?.workers ?? []);
/** Was this suggestion what was just asked for, or done? Most of its telling words are in there */
const covered = (idea: string, done: string) => {
  const words = (t: string) => new Set((t.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !["the", "and", "that", "this", "with", "for", "fix", "add", "make", "github", "issue", "please", "can", "you"].includes(w)).map((w) => w.replace(/(ing|es|s)$/, "")));
  const a = [...words(idea)], b = words(done);
  return a.length > 0 && a.filter((w) => b.has(w)).length >= Math.ceil(a.length * 0.6);
};
const same = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === b.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export function words(d: C.JobDeps, id: string, said: string, o: { carry?: boolean } = {}): Promise<void> {
  const j = C.jobNow();
  if (j?.id !== id || !ready(j) || !j.project) return Promise.resolve();
  const n = (C.work().n ?? 0) + 1;
  C.keepWork({ words: said, n, card: n === 1 ? id : `${id}-${n}`, touched: [], spans: [], bash: false, pid: 0, stopping: false });
  const worker = workerOf(j.project.cwd, said), who = worker.team ? worker.name : "", ideas = j.ideas?.filter((x) => !same(x.ask, said) && !covered(x.ask, said));
  const began = C.say(d, id, j.kind === "fix" ? (who ? `On it. The ${who} takes this one.` : "On it. I'll do this one myself.") : "On it. I'm doing that one step now.", { asked: said, did: [], who, ideas, offer: undefined, phase: "working", card: n === 1 ? id : `${id}-${n}`, last: undefined, change: undefined });
  const p = lane.catch(() => {}).then(() => began).then(() => run(d, id, n, j.project!, said, !!o.carry)).finally(() => { running = ""; if (!C.isNow(id)) forget(C.jobNow()?.id); });
  lane = p;
  return p;
}
/** "Stop" while a step is made: seen at once, and said once the files are back (run) */
export function stop(id: string) {
  C.keepWork({ stopping: true });
  C.patch(id, { say: "Okay, I'm stopping it." });
}

async function run(d: C.JobDeps, id: string, n: number, project: { cwd: string; name: string }, said: string, carry: boolean) {
  const mine = () => C.isNow(id) && C.jobNow()!.phase === "working" && C.work().n === n;
  if (!mine()) return;
  if (C.work().stopping) return void rest(d, id, "Okay, I stopped it. Nothing changed.");
  running = id;
  const card = C.work().card!, at = store(id, n);
  // the project can't be worked in at all: with changes made before, those can still be undone
  const cannot = (line: string) => { U.drop(at); C.cardEnd(d, card, { ok: false, text: line }); if (C.jobNow()!.steps?.length) void rest(d, id, line); else void C.fail(d, id, line); };
  const entry = isOff(project.cwd) ? null : UP.ensure(project.cwd);
  if (!entry) return cannot(UP.offLine(project.name));
  C.cardStart(d, card, { pack: entry.name, role: C.jobNow()!.who || UP.BUILDER.name, title: said.slice(0, 60), asked: said, cwd: project.cwd, model: process.env.VS_ROLE_MODEL ?? "sonnet" });
  let snap: U.Snap;
  try { snap = U.snapshot(project.cwd, at); }
  catch { return cannot("That project is too big or has files I can't copy, so I couldn't promise an undo. I changed nothing."); }
  UP.used(project.cwd);
  PW.guard();
  const worker = workerOf(entry.cwd, said), unsavedBefore = UP.theirs(entry.cwd, FR.unsaved(entry.cwd));
  const plan = PW.workerPlan(entry, worker, said, { stream: true, undo: true });
  const touched = new Set<string>(), spans: U.Span[] = [], open = new Map<string, U.Span>();
  let bash = false, chat = "";
  const line = (l: string) => {
    let x: any;
    try { x = JSON.parse(l); } catch { return; }
    if (x.session_id && x.session_id !== chat) C.cardChat(d, card, chat = String(x.session_id));
    if (x.type === "user") {
      for (const c of Array.isArray(x.message?.content) ? x.message.content : []) { const s = c?.type === "tool_result" && open.get(String(c.tool_use_id)); if (s) s[1] = Date.now(); }
      if (mine()) C.keepWork({ spans });
    }
    if (x.type !== "assistant") return;
    for (const c of x.message?.content ?? []) if (c.type === "tool_use") {
      if (/^(Bash|Write|Edit|MultiEdit|NotebookEdit)$/.test(c.name)) { const s: U.Span = [Date.now(), 0]; spans.push(s); open.set(String(c.id), s); }
      C.cardTool(d, card, String(c.name), c.input);
      const kind = /__look$/.test(c.name) ? "see" : /__recall$/.test(c.name) ? "remember" : /__browse$/.test(c.name) ? "act" : /^(Write|Edit|MultiEdit)$/.test(c.name) ? "change" : null;
      if (kind && mine()) C.patch(id, { did: [...(C.jobNow()!.did ?? []), { kind, note: C.oneLine(c.input?.note, 120) }] });
      if (c.name === "Bash") bash = true;
      else if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(c.name)) touched.add(String(c.input?.file_path ?? c.input?.notebook_path ?? ""));
      if (mine()) C.keepWork({ touched: [...touched], bash, spans });
    }
  };
  const go = () => C.runClaude(id, { ...plan, prompt: `${said}\n\n${carry ? `${CARRY}\n` : ""}${ASK}` }, STEP_MS(), { line, pid: (pid) => { if (mine()) C.keepWork({ pid }); } });
  let r = await go();
  // the project's earlier chat is gone from this Mac: without it
  if (!r.ok && /no conversation found|session.*not found/i.test(r.error ?? "") && mine() && !C.work().stopping) {
    Object.assign(plan, PW.workerPlan(entry, worker, said, { stream: true, fresh: true, undo: true }));
    r = await go();
  }
  const list = U.changes(snap, bash ? undefined : [...touched], spans, [...touched]);
  U.left(at, spans);
  const past = U.moved(snap);
  await C.turn(d); // its card and its page say done when Aide does, not before
  const note = () => UP.noteLeft(entry.cwd, unsavedBefore, FR.unsaved(entry.cwd));
  if (r.played) C.patch(id, { played: true });
  if (!r.ok || !mine() || C.work().stopping) {
    // stopped, failed or replaced half way: what was begun is put back
    const stopped = !mine() || !!C.work().stopping || r.why === "stopped";
    const back = U.restore(at, list);
    note();
    U.drop(at);
    C.cardEnd(d, card, { ok: false, stopped, session: r.session, text: "Not finished. Your files are as they were." });
    if (!mine()) return;
    const tail = back.history === "left" ? ` ${HISTORY_LEFT}` : !list.length && !back.history ? " Nothing changed." : back.kept.length ? ` I put back what I could. Please look at ${back.kept.map((f) => basename(f)).join(", ")}.` : " I put your files back the way they were.";
    const why = stopped ? C.WHY.stopped : C.WHY[r.why ?? "failed"].replace(/ You can try again\.$/, "");
    // no Claude Code on this Mac: nothing can come next
    if (!stopped && r.why === "noclaude" && j0(id).kind === "fix" && !j0(id).steps?.length) return C.fail(d, id, why + tail);
    return void rest(d, id, why + tail);
  }
  note();
  if (r.session) UP.keepSession(entry.cwd, worker.name, r.session);
  const summary = tell(r.text);
  if (!list.length && !past) {
    U.drop(at);
    C.cardEnd(d, card, { ok: false, session: r.session, text: `Nothing was changed. ${summary}`.trim() });
    return void rest(d, id, `I didn't change anything. ${summary}`);
  }
  C.write(changeList(at), list);
  C.cardEnd(d, card, { ok: true, session: r.session, look: true, text: summary || "I made one small change." });
  if (!list.length) {
    C.patch(id, { change: { summary: HISTORY_MOVED, url: "", text: "", before: "", after: "" } });
    return void C.say(d, id, `${HISTORY_MOVED} No file is different. Keep it, or undo it?`, { phase: "look" });
  }
  await look(d, id, at, snap, list, r.text, summary, past);
}
const j0 = (id: string) => { const j = C.jobNow()!; if (j.id !== id) throw new Error("another job"); return j; };
export const STEP_MS = () => Number(process.env.VS_FIRST_JOB_FIX_TIMEOUT_MS ?? 10 * 60_000);
/** What Claude Code said it did, as it is read aloud: without its two last lines */
export const tell = (text: string) => FR.plainWords(FR.spoken(text.replace(/^\s*(PAGE|TEXT):.*$/gim, ""))).slice(0, 300);
/** One of its two last lines */
export const marked = (result: string, k: "PAGE" | "TEXT") => new RegExp(`^\\s*${k}:\\s*\`?(.*?)\`?\\s*$`, "im").exec(result)?.[1] ?? "";

const visible = (t: string) => t.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const textOf = (f: string) => { try { if (statSync(f).size > 500_000) return ""; const t = readFileSync(f, "utf8"); return t.includes("\0") ? "" : t; } catch { return ""; } };

/** The first lines that differ, as they were and as they are. */
export function difference(was: string, is: string): { before: string; after: string } {
  const a = was.split("\n"), b = is.split("\n");
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let x = a.length, y = b.length;
  while (x > i && y > i && a[x - 1] === b[y - 1]) { x--; y--; }
  // a tag, or a line's indent, says nothing to the user
  // a hidden space is named, else before and after would read the same
  const raw = (l: string[]) => l.join("\n").replace(/\u00a0/g, "[hidden space]");
  const one = raw(a.slice(i, x)), two = raw(b.slice(i, y));
  // a change of size or color is only in the tag or the style: then the code itself is shown, or both would read the same
  const same = visible(one) === visible(two);
  const tidy = (t: string) => ((!same && visible(t)) || t.replace(/\s+/g, " ").trim()).slice(0, 240);
  return { before: tidy(one), after: tidy(two) };
}

async function answers(url: string): Promise<boolean> {
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/.test(url)) return false;
  try { const r = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: "manual" }); return r.status < 400; } catch { return false; }
}
/** A page that shows nothing when opened as a file: it is built or filled by a server the project needs */
const needsServer = (html: string) => /<script[^>]*type=["']module["'][^>]*\ssrc=|<script[^>]*\ssrc=["'][^"']+\.(?:tsx?|jsx)["']|<(?:script|link)[^>]*\s(?:src|href)=["']\/(?!\/)|%PUBLIC_URL%|\{%|<%/i.test(html);
/** The page to open: the one Claude Code named (a file of the project, or a local page that answers), else a changed html
 *  file, else the project's index page when what changed belongs to a web page. "" when there is none. */
export async function pageFor(root: string, named: string, changed: string[]): Promise<{ url: string; file: string }> {
  const file = (rel: string) => {
    if (!/\.html?$/i.test(rel)) return null;
    const f = resolve(root, rel);
    try { const real = realpathSync(f); return real.startsWith(root + sep) && statSync(real).isFile() && !needsServer(textOf(real)) ? { url: pathToFileURL(real).href, file: real } : null; } catch { return null; }
  };
  if (/^http:/i.test(named) && (await answers(named))) return { url: named, file: "" };
  const web = changed.some((f) => /\.(html?|css|js|jsx|ts|tsx|json|svg)$/i.test(f));
  for (const rel of [named, ...changed, ...(web ? ["index.html", "public/index.html"] : [])]) {
    const hit = rel && rel.toLowerCase() !== "none" && file(rel);
    if (hit) return hit;
  }
  return { url: "", file: "" };
}

async function look(d: C.JobDeps, id: string, at: string, snap: U.Snap, list: U.Change[], result: string, summary: string, past = false) {
  const first = list.find((c) => c.kind !== "deleted" && textOf(join(snap.cwd, c.rel))) ?? list[0];
  const diff = difference(U.before(at, first.rel), textOf(join(snap.cwd, first.rel)));
  const page = await pageFor(snap.cwd, marked(result, "PAGE"), list.filter((c) => c.kind !== "deleted").map((c) => c.rel));
  // the words to point at must really be there: in the page, or in what was written
  const where = [page.file ? visible(textOf(page.file)) : "", ...list.map((c) => textOf(join(snap.cwd, c.rel)))];
  const said = marked(result, "TEXT");
  const fits = (t: string, places: string[]) => !!t && t.toLowerCase() !== "none" && t.length <= 200 && (/^http:/.test(page.url) || places.some((w) => w.includes(t)));
  // what Claude Code named, or else the new words themselves, but only when they can be read on the page (never a line of code)
  const text = !page.url ? "" : fits(said, where) ? said : page.file && fits(diff.after, where.slice(0, 1)) ? diff.after : "";
  const files = list.map((c) => basename(c.rel)), which = j0(id).kind !== "fix" || past ? "" : ` Changed: ${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${files.length - 3} more` : ""}. The change is in your files. I saved no version of it.`;
  const change = { summary: `${summary || `I changed ${list.map((c) => basename(c.rel)).join(", ")}.`}${past ? ` ${HISTORY_MOVED}` : ""}${which}`, url: page.url, text, before: diff.before, after: diff.after };
  if (!C.patch(id, { change })) return;
  if (page.file) C.cardPage(C.work().card ?? id);
  let shown = false;
  if (page.url) {
    try { if (d.openPreview) { await d.openPreview(page.url); shown = true; } } catch {}
    if (shown) { try { await d.point?.({ url: page.url, ...(text ? { text } : {}) }); } catch {} }
  }
  await C.say(d, id, past ? `I changed it. ${HISTORY_MOVED} Keep it, or undo it?` : shown ? "Here it is. I changed it. Keep it, or undo it?"
    : page.url ? "I changed it, but I couldn't open the page. Here is the text before and after. Keep it, or undo it?"
      : "I changed it. There's no page I can open, so here is the text before and after. Keep it, or undo it?", { phase: "look" });
}

/** The user's choice is written down: on the board, in the journal, and in the job's list of changes. */
function settle(d: C.JobDeps, j: C.Job, did: string, state: "kept" | "undone", look: boolean): C.Step[] {
  const w = C.work(), summary = j.change?.summary ?? "One small change.";
  C.cardNote(w.card ?? j.id, { summary: state === "undone" ? did : `${summary} ${did}`, look, undone: state === "undone" }, d);
  FR.writeJournal({ at: new Date().toISOString(), path: "continue", asked: w.words ?? "Continue a project", project: j.project!.name, cwd: j.project!.cwd, ok: true,
    did: state === "kept" ? `${summary} You kept it.` : "Made one small change, then undid it." });
  return [...(j.steps ?? []), { n: w.n ?? 1, asked: w.words ?? "", summary, state }];
}
/** A new app's history has every change the user kept or took back. The user's own projects get no version from Aide. */
const version = (j: C.Job, message: string) => { if (j.where === "own" && !isOff(j.project!.cwd)) FR.saveVersion(j.project!.cwd, message.slice(0, 80)); };

/** quiet: the user leaves, so there is no next step to ask for */
export function keep(d: C.JobDeps, id: string, quiet = false) {
  const j = C.jobNow();
  if (j?.id !== id || j.phase !== "look") return;
  const steps = settle(d, j, quiet ? "You left it as it is." : "You kept it.", "kept", quiet); // kept: the user has looked, nothing waits on the board
  version(j, C.work().words ?? "One change");
  if (quiet) return void C.patch(id, { phase: "next", steps, change: undefined });
  // what was suggested is done now: it is not offered again
  const done = `${C.work().words ?? ""} ${j.change?.summary ?? ""}`, ideas = j.ideas?.filter((x) => !same(x.ask, C.work().words ?? "") && !covered(x.ask, done));
  const at = store(id, C.work().n ?? 1), snap = U.loadSnap(at);
  void rest(d, id, snap && U.moved(snap) ? "Kept. The saved version history also changed during this job." : "Kept.", { steps, ideas });
}
/** At "keep it, or undo it?": the change that is shown. Later: the latest kept one, then the one before it. */
export function undo(d: C.JobDeps, id: string) {
  const j = C.jobNow();
  if (j?.id !== id || !j.project) return;
  const shown = j.phase === "look", last = shown ? null : kept(j).at(-1);
  if (!shown && !["next", "done"].includes(j.phase)) return;
  if (!shown && !last) return C.hint(d, `There is nothing left to undo. ${NEXT}`);
  if (isOff(j.project.cwd)) return C.hint(d, UP.offLine(j.project.name));
  const at = store(id, last?.n ?? C.work().n ?? 1), r = U.restore(at, listOf(at));
  // what a worker left unsaved is noted by what is in it now
  UP.noteLeft(j.project.cwd, UP.theirs(j.project.cwd, FR.unsaved(j.project.cwd)), FR.unsaved(j.project.cwd));
  U.drop(at);
  const old = r.history === "left" ? HISTORY_LEFT : "";
  let left = r.kept.length ? `I put back what I changed, except ${r.kept.map((f) => basename(f)).join(", ")}: ${r.kept.length > 1 ? "they were" : "it was"} saved again after my change, so I left ${r.kept.length > 1 ? "them" : "it"} as ${r.kept.length > 1 ? "they are" : "it is"}.` : "";
  if (old) left = `${left || "I put the files back the way they were."} ${old}`;
  let steps: C.Step[];
  if (last) {
    C.patch(id, { card: last.n === 1 ? id : `${id}-${last.n}` });
    steps = j.steps!.map((s) => (s.n === last.n ? { ...s, state: "undone" as const } : s));
    C.cardNote(last.n === 1 ? id : `${id}-${last.n}`, { summary: left || "You kept it first, then took it back. The files are as they were.", undone: !r.kept.length }, d);
    FR.writeJournal({ at: new Date().toISOString(), path: "continue", asked: `Undo: ${last.asked}`, project: j.project.name, cwd: j.project.cwd, ok: true, did: left || "Took back a change that was kept before." });
  } else steps = settle(d, j, left || "You took it back. The files are as they were.", "undone", false);
  // the list on the page does not call a step undone when a part of it is still there
  if (r.kept.length) { const n = last?.n ?? C.work().n ?? 1; steps = steps.map((x) => (x.n === n ? { ...x, summary: `${x.summary} Left as it is: ${r.kept.map((f) => basename(f)).join(", ")}.` } : x)); }
  version(j, `Undone: ${last?.asked ?? C.work().words ?? "one change"}`);
  const more = last && steps.some((s) => s.state === "kept");
  void rest(d, id, left || (last ? `Okay, I took back the ${more ? "latest" : "last"} change.` : "Okay, I put it back the way it was."), { steps });
  if (j.phase === "done") d.move("job");
}
/** "That's all": the job is over. What was kept can still be undone until the user goes on to something else. */
export function enough(d: C.JobDeps, id: string) {
  const j = C.jobNow();
  if (j?.id !== id || !ready(j)) return;
  const n = kept(j).length, changes = n === 1 ? "One change is kept" : `${n} changes are kept`;
  const line = j.where === "own" ? `Okay. ${j.project!.name.charAt(0).toUpperCase()}${j.project!.name.slice(1).replace(/-/g, " ")} is in your projects, so we can go on with it any time.`
    : n ? `Okay. ${changes} in your files. Nothing was sent or published.` : "Okay. Your project is as it was.";
  void C.say(d, id, line, { phase: "done", last: undefined }).then((ok) => { if (ok && C.isNow(id)) d.move("end"); });
}

/** Ends the process a restart left behind: only one that was given a worker's gate is ours to end */
export function endLeft(pid?: number) {
  if (!pid) return;
  try { if (/first-job:|project-gate|claude/i.test(execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }))) process.kill(pid, "SIGTERM"); } catch {}
}
/** At Aide's start, for a step a restart cut off: its process is ended, and what differs now is offered for keep or undo. */
export function recover(d: C.JobDeps, id: string) {
  const w = C.work(), at = store(id, w.n ?? 1), snap = U.loadSnap(at), card = w.card ?? id;
  endLeft(w.pid);
  const list = snap && existsSync(snap.cwd) ? U.changes(snap, w.bash ? undefined : w.touched ?? [], w.spans, w.touched ?? []) : [];
  if (!list.length && !(snap && existsSync(snap.cwd) && U.moved(snap))) { U.drop(at); C.cardNote(card, { status: "failed", summary: "Aide was restarted before it ended. Nothing changed." }); return void rest(d, id, "I was restarted in the middle of that. Nothing changed."); }
  U.left(at, w.spans ?? []);
  C.write(changeList(at), list);
  C.cardNote(card, { summary: "Aide was restarted before it ended. It waits for you: keep what is there, or undo it.", look: true });
  const diff = list.length ? difference(U.before(at, list[0].rel), textOf(join(snap!.cwd, list[0].rel))) : { before: "", after: "" };
  void C.say(d, id, "I was restarted in the middle of it, so I may not have finished. Keep what's there, or undo it.",
    { phase: "look", change: { summary: `Changed so far: ${list.map((c) => basename(c.rel)).join(", ")}.`, url: "", text: "", ...diff } });
}
