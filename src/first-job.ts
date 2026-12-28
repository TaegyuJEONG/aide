// The last page's three starts: Apply to a program (first-job-apply.ts), Continue a project (first-job-fix.ts), Start
// something new (first-job-build.ts inside Aide, first-job-own.ts as an app of its own). Every press and every sentence gets an answer the page can see: a job that goes on, or a
// line (first-job-core.ts heardIt), because the page waits until the job's file is another one. This file is the door: what the user says or presses, and what happens after a restart.
// The page reads <Aide home>/me/first-job.json (written only here and by these files) and presses through
// <Aide home>/me/first-job-act.jsonl (written by command-center cc/firstrun.py).
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as P from "./aide-paths.js";
import * as FRC from "./first-run-card.js";
import * as UP from "./user-projects.js";
import { found, isOff } from "./claude-projects.js";
import * as C from "./first-job-core.js";
import * as A from "./first-job-apply.js";
import * as G from "./first-job-things.js";
import * as Q from "./first-job-questions.js";
import * as Fm from "./first-job-form.js";
import * as F from "./first-job-fix.js";
import * as K from "./first-job-agents.js";
import * as B from "./first-job-build.js";
import * as O from "./first-job-own.js";
import { keepForLater } from "./later.js";
import { isRequest, lastAsked } from "./first-job-last.js";
import { fullyNamed } from "./first-job-programs.js";
import { addCard, cardMatch } from "./first-job-skill.js";

export type { Job, JobDeps, Kind } from "./first-job-core.js";
export const jobNow = C.jobNow;

/** These words are for the last page: the first run is at its "start" step. */
export const wants = (text: string): boolean => !!text.trim() && FRC.step()?.step === "start" && !FRC.halted();

const PICK_LINE = "You can apply to a startup program, continue a project, or start something new. Which one?";
/** Words that name none of the three. Something to do goes on the board's Later list (its Now gives it to Aide); the rest is only answered */
const LATER = "I can't start that one from here, so I put it on your Later list in Command Center. After the welcome, press Now there, and I'll start it.";
const NOT_HERE = "I heard you. Here I can start one of these three. After the welcome you can ask me for anything else.";
const STILL_LATER = "That one waits until the welcome is over. It stays on your Later list.";
/** What Later's own buttons say to Aide (cc/later.py say_one, say_all) */
const FROM_LATER = /^Do (?:this job|all the jobs) from my Later list\b[^:]*:\s*([\s\S]*?)\.\s*Only do what can be undone\b/i;
const ERRAND = /^\W*(?:(?:please|can you|could you|i want you to|i need you to|i want to|help me(?: to)?|let'?s|now|also)[\s,]+)*(?:draft|reply|answer|email|mail|call|book|plan|organi[sz]e|summari[sz]e|read|remind|schedule|order|buy|prepare|track|collect|list|design|record|post|publish|explain|look up|send|tidy|sort out|review|count|calculate|print|invite)\b\s+\S/i;
/** Asked for, and no question: something Aide can be given later */
const toDo = (t: string) => !/\?\s*$/.test(t) && t.split(/\s+/).length >= 3 && (ERRAND.test(t) || isRequest(t));
function notHere(t: string, d: C.JobDeps) {
  const again = FROM_LATER.exec(t)?.[1];
  let line = NOT_HERE;
  try {
    // "Run all" names them one after another: "1. this / 2. that". The page takes them off its list when Aide has heard them
    if (again) { for (const x of again.split(/ \/ (?=\d+\. )/)) keepForLater({ title: x.replace(/^\d+\. /, ""), source: "first-run" }); line = STILL_LATER; }
    else if (toDo(t) && keepForLater({ title: C.oneLine(t, 200), source: "first-run" })) line = LATER;
  } catch {}
  C.heardIt(line, again ? undefined : C.oneLine(t, 200));
  d.say(line);
}
/** The welcome is over and Command Center is in front: where the user is, and what to do next */
export const HOME_LINE = "This is your Command Center. To give me a job, hold the right Command key, say what you need, then let go.";
const NO_PROJECT = "I don't see a Claude Code project that is switched on, so there is none to pick. You can start something new.";
/** Where the names on the buttons come from is said with them */
const WHICH = (_n: number) => "This is just like a new Claude Code session, with your project attached. The difference is that I can also hear you, see what you see, remember what you do, and act for you. Which project should I attach?";
/** "Don't read my chats", "no chats", "keep my chats closed" */
const NO_CHATS = /\b(?:no|not|don'?t|do not|never|skip|without)\b[^.?!]{0,30}\b(?:chats?|conversations?)\b|\bchats?\b[^.?!]{0,12}\bclosed\b/i;
const CHATS_KEPT = "Okay, I won't read your past chats there.";
const NOT_THERE = "I don't see a project with that name. Pick one from the list, or say: something new.";
const NONE_OF_THESE = "Okay, none of these.";
const NEXT_STEP = "What's one small next step there? Something to fix, or something to change.";
const NEW_WHAT = O.WHAT.inside;
const DECIDE = "First this one: keep it, or undo it?";

function ago(t: number): string {
  const days = Math.floor((Date.now() - t) / 86_400_000);
  return days < 1 ? "today" : days < 2 ? "yesterday" : days < 7 ? `${days} days ago` : days < 14 ? "last week" : days < 60 ? `${Math.floor(days / 7)} weeks ago` : `${Math.floor(days / 30)} months ago`;
}
/** The user's Claude Code projects that are switched on. The home folder holds everything else, so it is not offered. */
export function offered(): { cwd: string; name: string; detail: string }[] {
  const slugs = new Map(found(P.AIDE_HOME()).map((f) => [f.cwd, f.slugs]));
  return UP.folders().filter((f) => f.cwd !== homedir() && !isOff(f.cwd)).slice(0, 8).map((f) => {
    let chats = 0;
    for (const s of slugs.get(f.cwd) ?? []) { try { chats += readdirSync(join(homedir(), ".claude", "projects", s)).filter((x) => x.endsWith(".jsonl")).length; } catch {} }
    return { cwd: f.cwd, name: f.name, detail: `${chats} Claude Code chat${chats === 1 ? "" : "s"} · ${ago(f.last)}` };
  });
}

// ---------------------------------------------------------------- starting and leaving

/** Where Aide is told that a job is over, also when the stop came from outside (coworker.ts) */
let deps: C.JobDeps | null = null;

/** Ends what is running and lets go of the job on the page. */
function leave(d: C.JobDeps | null) {
  const j = C.jobNow();
  C.halt();
  // between two steps nothing runs: the finished ones stay on the board as they are
  if (j && !C.TERMINAL.has(j.phase) && !MADE.has(j.phase) && !F.ready(j)) C.cardStop(d, C.work().card ?? j.id);
  C.clearJob();
  F.forget();
}
/** The new tab is there already: what is left is only to try its skill */
const MADE = new Set(["made", "add"]);
/** A change that is on the user's files waits for Keep or Undo: nothing else begins before that. */
const undecided = () => { const j = C.jobNow(); return j?.phase === "look"; };

/** The project these words name ("in soup shelf", "continue soup shelf"), and the words without it. */
function projectIn(said: string, list: { cwd: string; name: string }[]): { cwd: string; rest: string } | null {
  const lead = /^\W*(?:(?:let'?s|please|can we|i want to)\s+)*(?:continue|keep (?:going|working)|work|go on)\b/i.test(said);
  const hits = list.map((p) => ({ p, hit: UP.named(said, [p.name]) })).filter((x) => x.hit.level >= (lead ? 1 : 2));
  if (hits.length !== 1) return null;
  const word = hits[0].hit.said.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]*");
  const rest = said.replace(new RegExp(`(?:\\b(?:in|on|with|for)\\s+)?(?:\\b(?:my|the|our)\\s+)?${word}(?:\\s+(?:project|website|site|app|repo|folder))?`, "iu"), " ").replace(/\s+/g, " ").replace(/^[\s,.:;]+|[\s,:;]+$/g, "").replace(/^(?:and|then)\s+/i, "");
  return { cwd: hits[0].p.cwd, rest };
}

export async function start(kind: C.Kind, d: C.JobDeps, said = "", lead = "", cwd = ""): Promise<void> {
  deps = d;
  if (undecided()) return C.hint(d, DECIDE);
  leave(d);
  const words = isBare(said) ? "" : said;
  if (kind === "build") {
    const j = C.begin("build", "words");
    d.move("job");
    if (O.only(said)) return whatFor(d, O.only(said)!);
    // "Build on top of Aide", "Start something new": nothing is said yet about what
    const rest = said.replace(ON_TOP, " ").replace(/\s+/g, " ").trim();
    if (!words || ON_TOP.test(said) && (isBare(rest) || !rest)) return whatFor(d, "inside", lead);
    return build(d, j.id, words);
  }
  if (kind === "apply") {
    const { programs, checked } = A.shortlist(), projects = [...offered(), ...A.toldOnes()], at = projectIn(said, projects);
    // "Let's apply to Y Combinator": the program is known already, so it is not asked at the end
    // (one that was sent already is not taken up again by itself: picking it at the list says so)
    const named = said ? fullyNamed(said, programs) : null, p = named && A.statusOf(named.id) !== "submitted" ? named : null;
    const j = C.begin("apply", "which", { flow: true, programs, checked, projects, ...(p ? { program: p } : {}) });
    d.move("job");
    if (at) return project(d, at.cwd);
    if (!projects.length) return A.tell(d, j.id, "", "I see no project of yours here, so I'll use only what you tell me. What is it called?");
    return void C.say(d, j.id, `${p ? `Okay, ${p.name}.` : "Okay."} First, which project are you applying with?`);
  }
  const noChats = NO_CHATS.test(said), projects = offered(), at = projectIn(said, projects);
  const j = C.begin("fix", "which", { projects });
  const asked = noChats ? "" : at ? (isBare(at.rest) ? "" : at.rest) : words;
  if (asked) C.keepWork({ asked });
  if (noChats) C.keepWork({ nochats: true });
  d.move("job");
  // a project was clicked by its name on the three starts: it is not asked again
  if (cwd && projects.some((p) => p.cwd === cwd)) return project(d, cwd);
  if (at) return project(d, at.cwd);
  void C.say(d, j.id, projects.length ? WHICH(projects.length) : NO_PROJECT);
}
/** Where is known, but not yet what */
function whatFor(d: C.JobDeps, where: O.Where, lead = "") { C.keepWork({ where }); const j = C.jobNow(); if (j) void C.say(d, j.id, (lead ? `${lead} ` : "") + O.WHAT[where], { phase: "words", where, ask: null, choices: undefined }); }
/** Something new. It is built on top of Aide, unless the words clearly say it is something of its own; there is no question about where. */
function build(d: C.JobDeps, id: string, said: string, at?: O.Where): void | Promise<void> {
  const chosen = at ?? C.work().where;
  const where = at ?? (O.bothWays(said) ? "inside" : chosen === "own" ? (O.whereIn(said) === "inside" ? "inside" : "own") : chosen === "inside" ? (O.leaves(said) ? "own" : "inside") : O.whereIn(said) ?? "inside");
  return where === "own" ? O.words(d, id, said) : B.words(d, id, said);
}
/** "Prepare my answers" on Program Apply's page: the program is picked already. The project is the one of the last form (or the
 *  one that is given; "" asks for it), so a second program asks only what is still missing. */
function prepare(d: C.JobDeps, id: string, cwd?: string): void | Promise<void> {
  if (undecided()) return C.hint(d, DECIDE);
  const p = A.shortlist().programs.find((x) => x.id === id);
  if (!p) return C.hint(d, "I don't have that program on my list any more.");
  leave(d);
  const projects = offered(), last = A.lastProject(), want = cwd ?? last?.cwd;
  const known = want ? projects.find((x) => x.cwd === want) : undefined;
  const j = C.begin("apply", "program", { programs: [p], page: true });
  d.move("job");
  // the last form was for something the user told Aide about: the same one again
  if (want === A.TOLD && last?.product) return A.toldAgain(d, j.id, last.product, p.id);
  return A.program(d, j.id, p.id, projects, known && { cwd: known.cwd, name: known.name, product: last?.cwd === known.cwd ? last.product : "" });
}
async function project(d: C.JobDeps, cwd: string) {
  const j = C.jobNow();
  if (!j || j.phase !== "which") return;
  const f = j.projects?.find((p) => p.cwd === cwd);
  if (!f) return C.hint(d, "I don't see that project any more. Pick another one.");
  if (cwd.startsWith(`${A.TOLD}|`)) return A.toldAgain(d, j.id, f.name);
  if (isOff(cwd)) return C.fail(d, j.id, UP.offLine(f.name));
  const picked = { cwd, name: f.name };
  if (j.kind === "apply") return A.pick(d, j.id, picked);
  // it is one of Aide's projects from here on, so that its tab in Command Center is there also tomorrow
  const entry = UP.ensure(cwd);
  if (!entry) return C.fail(d, j.id, UP.offLine(f.name));
  // picking it is the yes to reading it; "no chats" keeps the past conversations closed
  UP.setChats(cwd, !C.work().nochats);
  const asked = C.work().asked, last = asked ? null : lastAsked(cwd, P.AIDE_HOME());
  C.patch(j.id, { project: { ...picked, id: entry.id }, projects: undefined, ...(last ? { last } : {}) });
  return K.begin(d, j.id);
}

function again(d: C.JobDeps) {
  if (undecided()) return C.hint(d, DECIDE);
  leave(d);
  d.move("pick");
  C.hint(d, `Okay. ${PICK_LINE}`);
}

const IN_FORM = new Set(["opening", "signin", "filling", "ask", "ready"]);
const AFTER_PROJECT = new Set(["things", "finding", "latest", "missing", "ready-things", "material", "material-ready", "program", "product", "reading", "allow", "connect", "ask", "check"]);
/** Where Back goes from here: one step of an application where that keeps what was found and said, else the three starts */
export function backTo(j: C.Job | null = C.jobNow()): "programs" | "projects" | "starts" {
  if (j?.kind !== "apply" || !j.flow) return "starts";
  if (j.web && IN_FORM.has(j.phase)) return "programs";
  return AFTER_PROJECT.has(j.phase) ? "projects" : "starts";
}
function back(d: C.JobDeps): void | Promise<void> {
  const to = backTo(), j = C.jobNow();
  if (to === "programs") return A.otherProgram(d, j!.id);
  if (to === "projects") return start("apply", d);
  return again(d);
}

/** "Stop": ends the job that is going on. false when there is none. here: it was said or pressed for this job. A general stop
 *  (Aide should stop talking) does not end a form of Program Apply that only waits for the user. */
export function stopJob(here = false): boolean {
  const j = C.jobNow();
  if (j?.page && !here && !C.RUNNING.has(j.phase)) return false;
  // between two steps nothing runs: "stop" said to a talking Aide does not end the project's job
  if (j && !here && F.ready(j) && j.phase !== "words") return false;
  const ran = C.halt();
  if (!j || C.TERMINAL.has(j.phase)) return ran;
  // a change that waits for Keep or Undo stays waiting
  if (undecided()) { if (deps) C.hint(deps, "I already stopped. Keep the change, or undo it?"); return true; }
  if (F.ready(j) && j.phase !== "words") { if (deps) F.enough(deps, j.id); return true; }
  // a step, or a first version, says itself that it stopped, once the files are back
  if (j.phase === "working" || (j.phase === "making" && j.where === "own")) { F.stop(j.id); return true; }
  // the tab is made: there is nothing left to stop, and it is not taken away
  if (MADE.has(j.phase)) {
    if (deps) void C.say(deps, j.id, "Okay. Your tab is saved in Command Center.", { phase: "done" }).then((ok) => { if (ok && C.isNow(j.id)) deps?.move("end"); });
    return true;
  }
  C.patch(j.id, { phase: "failed", say: C.WHY.stopped, error: C.WHY.stopped, ask: null,
    ...(j.form ? { form: j.form.map((f) => (f.state === "working" || f.state === "ask" ? { ...f, state: "empty" as const } : f)) } : {}) });
  C.cardStop(deps, j.id);
  deps?.move("end");
  return true;
}

// ---------------------------------------------------------------- the words

const TAB = /\b(tabs?|board|tracker|keep track|a place (?:for|to)|somewhere to keep)\b/i;
const NEW = /\b(something (?:whole |brand )?new|(?:brand )?new (?:project|one|thing)|from scratch)\b|^\W*(?:(?:please|can you|could you|let'?s|i want to|i want you to)\s+)*(?:build|create|start|make) (?:me )?(?:something|a|an)\b/i;
/** The thing itself is named, with nothing about one that is there: "an app for my reading list" */
const THING = /^\W*(?:(?:i want|i'd like|i need|give me)\s+)?an? (?:[\w-]+ ){0,3}(?:app|website|web ?page|site|game|page|skill)\b/i;
const APPLY = /\b(appl(?:y|ying|ication)|accelerator|program apply)\b/i;
const FIX = /\b(fix|broken|bug|wrong|can'?t|cannot|doesn'?t|does not|not work\w*|typo|bothers?)\b/i;
/** Going on with what is there: a change, or the wish to continue */
const CHANGE = /\b(continue|keep (?:going|working)|carry on|next step|existing|chang(?:e|ing)|rename|remove|move|replace|update|improve|add|bigger|smaller|larger|darker|lighter|shorter|longer|make (?:the|this|that|it|its|every|all)|work on)\b/i;
/** Words that lead with changing something that is there: "Change the tab's title" is no new tab */
const CHANGE_FIRST = /^\W*(?:(?:please|can you|could you|let'?s|i want to|i want you to)\s+)*(?:continue|keep (?:going|working)|carry on|change|rename|remove|move|replace|update|improve|make (?:the|this|that|it|its)|(?:make|do) (?:a|one) (?:small |little |tiny |next )*(?:change|fix|step))\b/i;
/** "Build on top of Aide": something new, and where it lives is said too */
const ON_TOP = /\bon top of (?:aide|you|it)\b/i;
export function kindIn(text: string): C.Kind | null {
  if (ON_TOP.test(text)) return "build";
  const fix = FIX.test(text), first = CHANGE_FIRST.test(text);
  if (APPLY.test(text) && !fix && !first) return "apply";
  if ((TAB.test(text) || NEW.test(text) || THING.test(text)) && !first && !/\b(fix|broken|bug|wrong)\b/i.test(text)) return "build";
  return fix || first || CHANGE.test(text) ? "fix" : null;
}
const POLITE = String.raw`^\W*(?:(?:okay|ok|yes|yeah|please|let'?s|let us|i want to|i'd like to|can we|can you|we can)[\s,]+)*`;
/** A start is named, but not yet what to do there: "Let's continue a project", "Build me something new" */
const BARE = [
  String.raw`(?:build|make|start|create|begin|do)(?: me)?(?: something| anything| one)?(?: a| the)?(?: new)?(?: project| tab| thing| one)?(?: for me)?`,
  String.raw`something new`, String.raw`(?:a )?new (?:project|one|tab)`,
  String.raw`(?:do |make )?(?:fix|a fix|a (?:small )?(?:fix|change)|(?:one|a) small (?:next )?(?:step|change|fix)|(?:the |a )?next step)(?: me)?(?: something| a bug| it| one thing)?(?: small)?`,
  String.raw`(?:continue|keep going|keep working|carry on|go on|work)(?: with| on)?(?: a| my| the| an| one of my| our)?(?: existing| old)?(?: projects?| one| work)?`,
  String.raw`an existing project`,
].map((x) => new RegExp(`${POLITE}(?:${x})\\W*$`, "i"));
const isBare = (t: string) => !t.trim() || BARE.some((x) => x.test(t));
/** A new thing is asked for, not a change of the project at hand: "Make me a tab for my content ideas". "Add a tab to the page"
 *  and "make a tab here" are changes. */
const NEW_THING = new RegExp(`${POLITE}(?:(?:now|also|can you|could you)[\\s,]+)*(?:(?:build|create|start|make)(?: me)?|i want|i need|give me) (?:an?|another)(?: new)? (?:[\\w-]+ ){0,3}(?:tab|skill|app|website|site|game)\\b`, "i");
const newThing = (t: string) => NEW_THING.test(t) && !/\b(?:here|(?:in|on|to|into|of) (?:the|this|that|my) (?:page|site|website|app|project|menu|header|footer|top|bottom))\b/i.test(t);
/** At "what should it be?" these words name another start, and nothing else: "Let's apply to a program" */
const otherStart = (t: string, now: C.Kind): C.Kind | null => {
  if (now === "fix" && newThing(t)) return "build";
  const k = kindIn(t);
  return k && k !== now && (isBare(t) || (k === "apply" && /^\W*(?:(?:okay|please|let'?s|i want to|can we)\s+)*apply (?:to|for)\b/i.test(t))) ? k : null;
};

const AGAIN = /^(?:(?:please|let'?s|can we)\s+)*(?:go back|back|something else|start over|again|try (?:another|again)(?: start| one)?|another (?:one|start)|pick again)[.! ]*$/i;
const STOP = /^(?:please\s+)?(?:stop|cancel|abort)(?: it| that| this| now| please)*[.! ]*$/i;
const KEEP = /^(?:(?:yes|yeah|ok(?:ay)?|sure)[, ]*)?(?:keep(?: it| that| this)?(?: as it is)?|that'?s (?:good|fine|great)|looks good|good|leave it(?: like that)?)[.! ]*$|^(?:yes|yeah|yep|sure)[.! ]*$/i;
const UNDO = /^(?:no[, ]*)?(?:undo(?: it| that| this)?|put it back(?: the way it was)?|revert(?: it)?|change it back|take it back)[.! ]*$|^(?:no|nope)[.! ]*$/i;
/** Between two steps a plain "no" answers "What's next?", and takes nothing back */
const UNDO_LAST = /^(?:please |no[, ]+)?(?:undo(?: it| that| this| again)?|(?:undo|take back|revert)(?: the)? (?:last|latest|change)(?: one| change| step)?|put it back(?: the way it was)?|revert(?: it)?|change it back|take it back)[.! ]*$/i;
const ENOUGH = /^(?:(?:okay|ok|no)[, ]+)?(?:that(?:'?s| is| was) (?:all|it|enough|everything)|nothing(?: else| more)?|no(?:pe)?(?: more| thanks| thank you)?|(?:i'?m|we'?re|i am|we are) (?:done|finished)|done|finished|enough)(?: for (?:now|today))?(?:[, ]+(?:thanks|thank you))?[.! ]*$/i;
const CARRY = /^(?:(?:yes|yeah|okay|ok|sure|please|let'?s)[, ]+)*(?:(?:carry|go|keep) (?:on|going)|continue|do|finish)(?: with)?(?: that| it| this| the last one)?(?: one)?[.! ]*$|^(?:yes|yeah|yep|sure)[.! ]*$/i;
const SHORTER = /\b(shorter|shorten|too long|trim it|cut it down)\b/i;

const ASKS = new Set(["product", "ask", "material", "check", "look", "signin", "ready"]);
const CANT = "I can't do that from here. Say a program's name to go on, or say not yet.";
export async function hear(text: string, d: C.JobDeps): Promise<void> {
  deps = d;
  const t = text.trim();
  if (!t) return;
  d.quiet?.(); // the user went on: what Aide was saying about before is over
  const missed = C.held() && (await C.settle()), j = C.jobNow();
  // a question Aide had not come to yet is not answered by these words: it is asked now
  if (missed && j && ASKS.has(j.phase) && !STOP.test(t) && !AGAIN.test(t)) return C.hint(d, j.say);
  const before = C.mark(), going = heard(t, j, d);
  if (C.mark() === before) C.heardIt();
  return going;
}
/** Words that mean the same at any place of a job. true: they were that. */
function control(t: string, d: C.JobDeps): boolean {
  const j = C.jobNow();
  if (STOP.test(t) && j && !C.TERMINAL.has(j.phase)) { if (stopJob(true) && C.jobNow()?.phase === "failed") d.say(C.WHY.stopped); return true; }
  if (AGAIN.test(t)) { again(d); return true; }
  return false;
}
async function heard(t: string, j: C.Job | null, d: C.JobDeps): Promise<void> {
  // one more tab for the project that was just made
  if (j?.kind === "build" && j.where !== "own" && j.tab && ["made", "add", "done"].includes(j.phase) && B.MORE.test(t)) {
    const into = j.tab.service, x = C.begin("build", "words", { where: "inside" });
    d.move("job");
    return B.words(d, x.id, t, into);
  }
  if (j && j.where !== "own" && (j.phase === "made" || j.phase === "add") && B.added(d, j.id, t)) return;
  // also after the first card: "add ..." puts one more on the tab that was just made
  if (j?.kind === "build" && j.where !== "own" && j.tab && j.phase === "done" && /^\W*(?:(?:please|can you|could you|now|also)[\s,]+)*(?:add|put)\b/i.test(t) && B.cardTitle(t)) return B.more(d, j.id, B.asCard(t));
  // a saved skill said at any other time on this page runs as it would anywhere
  const card = cardMatch(t);
  if (card?.title && (!j || C.TERMINAL.has(j.phase))) return d.say(addCard(card.skill, card.title));
  if (control(t, d)) return;
  if (j?.kind === "fix" && ["allow", "connect"].includes(j.phase) && j.project && NO_CHATS.test(t)) {
    UP.setChats(j.project.cwd, false);
    return C.hint(d, `${CHATS_KEPT} ${j.say}`);
  }
  // also after "that's all" the kept changes can be taken back, one at a time
  if (j?.phase === "done" && F.kept(j).length && UNDO_LAST.test(t)) return F.undo(d, j.id);
  // the form of one program is over: the name of another opens that one, with the same answers
  if (j?.flow && j.form && C.TERMINAL.has(j.phase)) { const p = A.programSaid(t); if (p) return A.program(d, j.id, p, offered()); }
  if (!j || C.TERMINAL.has(j.phase)) {
    const kind = kindIn(t);
    if (!kind || FROM_LATER.test(t)) return notHere(t, d);
    // "Make me a tab for my ideas" says what to make; "Search can't find it" and "Make the title bigger" say the next step
    return start(kind, d, t);
  }
  switch (j.phase) {
    case "signin": case "ready": return A.formSaid(d, t);
    case "program": {
      const id = A.programSaid(t), other = kindIn(t);
      if (id !== null) return A.program(d, j.id, id, offered());
      return other && other !== "apply" ? start(other, d, t) : C.wish(t) ? C.hint(d, CANT) : C.hint(d, j.programs?.length ? A.NOT_LISTED : "I have no program to pick from. Say: just practice.");
    }
    case "which": {
      if (j.kind === "fix" && NO_CHATS.test(t)) {
        C.keepWork({ nochats: true });
        const named = projectIn(t, j.projects ?? []);
        return named ? project(d, named.cwd) : C.hint(d, `${CHATS_KEPT} Which project?`);
      }
      const f = UP.answerTo(t, (j.projects ?? []).map((p) => p.cwd));
      const told = f || j.kind !== "apply" ? null : A.toldSaid(t, j.projects ?? []);
      if (f || told) return project(d, f?.cwd ?? told!);
      if (j.kind === "apply") {
        const other = otherStart(t, "apply");
        if (other) return start(other, d, t);
        // a project Aide does not know: the user tells about it
        return /\?\s*$/.test(t) ? C.hint(d, "Say the project's name, or say: none of these.") : A.tell(d, j.id, A.noneSaid(t));
      }
      const other = kindIn(t);
      if (other && other !== j.kind) return start(other, d, t);
      if (j.projects?.length && A.noneSaid(t) === "" && t.split(/\s+/).length < 6) return start("build", d, "", NONE_OF_THESE);
      return C.hint(d, j.projects?.length ? NOT_THERE : NO_PROJECT);
    }
    case "things": case "finding": case "latest": case "missing": return G.said(d, t);
    case "ready-things": return C.hint(d, "One moment, please.");
    case "suggest": return K.decide(d, j.id, t);
    case "allow": case "connect": return (j.kind === "fix" ? K : A).reachSaid(d, t) ? undefined : C.hint(d, j.phase === "allow" ? "Say yes, and your Mac asks you. Or say skip." : "Say yes to sign in. Or say skip.");
    case "product": return A.chooseProduct(d, j.id, t);
    case "ask": return A.answer(d, j.id, j.ask!.id, t);
    case "material": {
      const other = otherStart(t, j.kind), to = /\bapply(?:ing)? (?:to|for)\b/i.test(t) ? A.programSaid(t) : null;
      return to ? Q.choose(d, j.id, to) : other && other !== "apply" ? start(other, d, t) : Q.answer(d, j.id, j.ask!.id, t);
    }
    case "material-ready": {
      const other = otherStart(t, j.kind);
      return other && other !== "apply" ? start(other, d, t) : Q.readySaid(d, j.id, t);
    }
    case "check": return SHORTER.test(t) ? A.shorter(d, j.id, j.check!) : KEEP.test(t) ? A.keep(d, j.id) : C.hint(d, "Say keep it, or make it shorter.");
    case "words": {
      const other = otherStart(t, j.kind);
      if (other) return start(other, d, t);
      if (j.kind === "fix") return step(t, j, d);
      if (O.only(t)) return whatFor(d, O.only(t)!);
      return isBare(t) ? C.hint(d, NEW_WHAT) : build(d, j.id, t);
    }
    case "where": {
      const other = otherStart(t, j.kind), at = O.answer(t);
      if (at && !C.work().words && (isBare(t) || t.split(/\s+/).length < 9)) return whatFor(d, at);
      if (at) return build(d, j.id, C.work().words ?? t, at);
      return other ? start(other, d, t) : C.hint(d, "Say: on top of Aide. Or say: outside Aide.");
    }
    case "next": {
      const other = otherStart(t, j.kind);
      return other ? start(other, d, t) : step(t, j, d);
    }
    case "look": return UNDO.test(t) ? F.undo(d, j.id) : KEEP.test(t) ? F.keep(d, j.id) : C.hint(d, "Say keep it, or undo it.");
    case "made": if (j.where === "own") { const other = otherStart(t, j.kind); return other ? start(other, d, t) : step(t, j, d); } // else as "add"
    case "add": {
      // the tab takes ordinary words; what it can not take stays on the page ("You said")
      if (/^\W*(?:that'?s all|i'?m done|done|finish(?:ed)?|nothing else)\W*$/i.test(t)) return void C.say(d, j.id, "Okay. Your tab is saved in Command Center.", { phase: "done" }).then((ok) => { if (ok && C.isNow(j.id)) d.move("end"); });
      if (B.cardTitle(t) && B.added(d, j.id, B.asCard(t))) return;
      const other = otherStart(t, j.kind);
      if (other) return start(other, d, t);
      C.heardIt("I can add cards here. Say add, and then what it is.", C.oneLine(t, 200));
      return void d.say(C.jobNow()!.say);
    }
    default: return C.hint(d, C.wish(t) ? "I can't do that while I'm on your application. Say stop if you want me to stop." : "I'm still on it. Say stop if you want me to stop.");
  }
}

/** The words where the user says what to change in a project: at the first step and after each one */
function step(t: string, j: C.Job, d: C.JobDeps): void | Promise<void> {
  // "yes" to what Aide suggested next
  if (j.kind === "fix" && j.ideas?.length && (CARRY.test(t) || C.answerOf(t) === "yes")) return F.words(d, j.id, j.ideas[0].ask);
  if (j.last && CARRY.test(t)) return F.words(d, j.id, j.last.text, { carry: true });
  if (UNDO_LAST.test(t)) return F.undo(d, j.id);
  if (/^\W*(?:undo|revert|take back)\b/i.test(t)) return C.hint(d, "I take back one change at a time, the latest first. Say: undo.");
  if (j.phase === "words") return isBare(t) || ENOUGH.test(t) || CARRY.test(t) ? C.hint(d, NEXT_STEP) : F.words(d, j.id, t);
  if (ENOUGH.test(t)) return F.enough(d, j.id);
  // another new thing, not a change of this one
  if (j.kind === "build" && (newThing(t) || (isBare(t) && kindIn(t) === "build"))) return start("build", d, t);
  if (isBare(t) || KEEP.test(t) || CARRY.test(t)) return C.hint(d, "Tell me one thing to change. Or say: that's all.");
  return F.words(d, j.id, t);
}

// ---------------------------------------------------------------- what the page presses

export async function doAct(a: any, d: C.JobDeps): Promise<void> {
  deps = d;
  d.quiet?.();
  if (C.held()) await C.settle();
  const before = C.mark(), going = pressed(a, d);
  // also a press that came too late, or one that changes nothing here: the page must not wait for it
  if (C.mark() === before && a?.do !== "finish") C.heardIt();
  return going;
}
async function pressed(a: any, d: C.JobDeps): Promise<void> {
  const j = C.jobNow(), text = typeof a?.text === "string" ? a.text : "";
  switch (a?.do) {
    case "start": return ["apply", "fix", "build"].includes(a.kind) ? start(a.kind, d, "", "", typeof a.cwd === "string" ? a.cwd : "") : undefined;
    case "prepare": return prepare(d, String(a.id), typeof a.cwd === "string" ? a.cwd : undefined);
    case "fill": return A.fill(d, a);
    case "material": return Q.press(d, a);
    case "program": return j && typeof a.id === "string" ? A.program(d, j.id, a.id, offered()) : undefined;
    case "things": return G.press(d, String(a.id), text, typeof a.cwd === "string" ? a.cwd : undefined);
    case "reach": if (G.granted(String(a.id), text === "open", d)) return; return j?.kind === "fix" ? K.reached(d, String(a.id), text) : A.reached(d, String(a.id), text);
    case "signin": return j ? A.signedIn(d, j.id) : undefined;
    case "submit": return j ? A.submitted(d, j.id) : undefined;
    case "none": return j?.phase !== "which" ? undefined : j.kind === "apply" ? A.tell(d, j.id) : start("build", d, "", NONE_OF_THESE);
    case "project":
      if (j?.kind === "fix" && typeof a.chats === "boolean") C.keepWork({ nochats: !a.chats });
      return typeof a.cwd === "string" ? project(d, a.cwd) : undefined;
    case "say": return hear(text, d);
    case "answer":
      if (!j || control(text.trim(), d)) return;
      // the question is over: the words count as any other words said here
      if (j.phase === "material") return Q.answer(d, j.id, String(a.id), text);
      if (j.phase !== "ask" && j.phase !== "product") return hear(text, d);
      return j.phase === "product" && a.id === "product" ? A.chooseProduct(d, j.id, text) : A.answer(d, j.id, String(a.id), text);
    case "keep": return !j ? undefined : j.kind === "apply" ? A.keep(d, j.id) : F.keep(d, j.id);
    case "shorter": return j?.kind === "apply" ? A.shorter(d, j.id, String(a.id)) : undefined;
    case "undo": return j && j.kind !== "apply" ? F.undo(d, j.id) : undefined;
    case "stop": {
      // a press on the page: nothing else answers it, so the card must not keep saying "on it"
      if (stopJob(true) && C.jobNow()?.phase === "failed") d.say(C.WHY.stopped);
      return;
    }
    case "again": return again(d);
    case "back": return back(d);
    case "correct": return j?.kind === "apply" && typeof a.id === "string" ? Fm.corrected(j.id, a.id, text) : undefined;
    case "open": return O.open(d, String(a.project ?? ""));
    case "finish":
      // a change that still waits stays, and is written down as kept: leaving takes nothing back
      if (j && undecided()) F.keep(d, j.id, true);
      leave(d);
      d.move("done");
      d.say(HOME_LINE);
      return;
  }
}

/** A job a restart cut off: the page must not wait for it forever. */
export function recover(d: C.JobDeps) {
  deps = d;
  const j = C.jobNow();
  F.forget(j?.id);
  if (!j) return;
  // a form that is open in Aide's browser is watched again
  if (j.kind === "apply" && j.web && ["opening", "signin", "filling", "ready"].includes(j.phase)) return void Fm.resume(d, j.id);
  if (j.phase === "working") return F.recover(d, j.id);
  if (j.phase === "finding") return G.recover(d, j.id);
  // the application material: reading begins again, a question that was being asked is still there
  if (j.kind === "apply" && j.flow && j.project && (j.phase === "reading" || j.phase === "ready-things")) return void A.readAgain(d, j.id);
  if (j.phase === "material" && !j.ask) return void Q.next(d, j.id);
  if (j.phase === "making" && j.where === "own") return O.recover(d, j.id);
  if (j.phase === "reading" || j.phase === "making") {
    C.cardNote(j.id, { status: "failed", summary: "Aide was restarted before it ended." });
    return C.fail(d, j.id, "I was restarted in the middle of that. You can start again.", j.form ? { form: j.form.map((f) => ({ ...f, state: f.state === "working" ? "empty" as const : f.state })) } : {});
  }
  if (j.phase === "check" && j.form?.some((f) => f.state === "working")) C.patch(j.id, { form: j.form.map((f) => (f.state === "working" ? { ...f, state: "filled" as const } : f)) });
  if (j.phase === "ask" && !j.ask) A.next(d, j.id);
  if (j.phase === "made" && j.where !== "own") B.invite(d, j.id);
}

/** How far the presses are read: a new Aide does not press an old button again. */
const seenFile = () => join(P.meDir(), "first-job-seen.json");

/** Follows the page's presses. Returns how to stop following. */
export function watchActs(d: C.JobDeps, everyMs = 300): () => void {
  const started = Date.now();
  let at = -1, first = true;
  try { at = Number(JSON.parse(readFileSync(seenFile(), "utf8")).at); } catch {}
  if (!Number.isFinite(at)) at = -1;
  try { recover(d); } catch (e: any) { console.log(`  (first job: ${e?.message ?? e})`); }
  const tick = () => {
    let fd: number;
    try { fd = openSync(C.actFile(), "r"); } catch { return; }
    let body = "";
    try {
      const size = fstatSync(fd).size;
      if (at < 0 || at > size) at = 0;
      const buf = Buffer.alloc(size - at);
      readSync(fd, buf, 0, buf.length, at);
      const whole = buf.lastIndexOf(10) + 1; // a line still being written is read next time
      body = buf.subarray(0, whole).toString("utf8");
      at += whole;
      // at Aide's start only what was pressed just now counts: an older press got no answer then, and the page has said so
      if (first) body = body.split("\n").filter((l) => { try { return Date.parse(JSON.parse(l).at) > started - 30_000; } catch { return false; } }).join("\n");
      first = false;
    } finally { closeSync(fd); }
    if (!body.trim()) return;
    C.write(seenFile(), { at });
    for (const l of body.split("\n")) {
      let a: any;
      try { a = JSON.parse(l); } catch { continue; }
      // not waited for: "stop" must be heard while a job runs
      void doAct(a, d).catch((e) => {
        console.log(`  (first job: ${e?.message ?? e})`);
        const j = C.jobNow();
        const line = "Something went wrong there. You can try again.";
        if (j && !C.TERMINAL.has(j.phase)) void C.fail(d, j.id, line); else if (!j) C.hint(d, line);
      });
    }
  };
  const timer = setInterval(tick, everyMs);
  tick();
  return () => clearInterval(timer);
}
