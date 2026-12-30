// Start something new, as an app of its own: a new folder under the new projects folder, where Claude Code builds a first page
// by the same safe worker as every project job (sandbox, no network, nothing leaves the Mac). Aide makes the folder and its
// history itself. The page is opened, and the folder is one of the user's projects from then on (the page's list, the work board).
// After the first version the user says what to change, as in any project (first-job-fix.ts).
// Also here: do the words say where the new thing should live, inside Aide or on its own? If not, one question asks.
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import * as P from "./aide-paths.js";
import * as FR from "./first-run-talk.js";
import * as PW from "./project-work.js";
import * as UP from "./user-projects.js";
import { isOff } from "./claude-projects.js";
import * as C from "./first-job-core.js";
import * as F from "./first-job-fix.js";

export type Where = "inside" | "own";
export const WHERE = "Do you want to build it on top of me, or outside of me?";
export const CHOICES = [{ id: "inside", label: "On top of Aide" }, { id: "own", label: "Outside Aide" }];
/** Said when the user has not said yet what to make */
export const WHAT: Record<Where, string> = {
  inside: "What do you want to build on top of me? For example: a tab for my reading list.",
  own: "What do you want to make? It gets its own folder, and I build a first version.",
};

const SAYS_INSIDE = /\b(?:in(?:side|to)?|within|on) (?:my )?(?:aide|command cent(?:er|re))\b|\baide'?s\b/i;
const SAYS_OWN = /\b(?:of its own|on its own|by itself|stand-?alone|own (?:app|page|site|website|folder|project)|(?:separate|outside)(?: of)?(?: aide| app)?)\b/i;
const INSIDE = /\b(?:tabs?|skills?|memory(?! (?:game|card|match|test|quiz|train)))\b/i;
const OWN = /\b(?:apps?|web ?apps?|web ?sites?|home ?pages?|landing pages?|web ?pages?|pages?|sites?|games?|calculators?|timers?|stop ?watch|quiz|portfolio|blog|online shop|web ?shop|converter|generator)\b/i;
/** Where these words put the new thing, or null when they do not say. The thing that is named first counts: "a tab for my app
 *  ideas" is a tab, "a website with two tabs" is a website. */
export function whereIn(text: string): Where | null {
  const inside = SAYS_INSIDE.test(text), own = SAYS_OWN.test(text);
  if (inside !== own) return inside ? "inside" : "own";
  const a = INSIDE.exec(text)?.index ?? Infinity, b = OWN.exec(text)?.index ?? Infinity;
  return a === b ? null : a < b ? "inside" : "own";
}
/** Under "Build on top of Aide", only words that clearly mean something of its own leave it */
export const leaves = (text: string) => SAYS_OWN.test(text) || /\b(?:web ?sites?|home ?pages?|landing pages?)\b/i.test(text);
/** Both places are named: only then is it unclear */
export const bothWays = (text: string) => SAYS_INSIDE.test(text) && SAYS_OWN.test(text);
/** The answer to the question, or null */
export function answer(text: string): Where | null {
  const t = text.trim();
  if (/\bbrand[- ]?new\b|\bfrom scratch\b|\bsomething new\b/i.test(t)) return "own";
  if (/\boutside\b/i.test(t)) return "own";
  if (/\bon top\b|\bon (?:you|aide)\b/i.test(t)) return "inside";
  if (/^\W*(?:the )?(?:first|either|both|any|you (?:choose|pick|decide)|i don'?t (?:care|mind|know)|whatever)\b/i.test(t)) return "inside";
  if (/^\W*(?:the )?(?:second|other|own|its own|itself|separate|outside|not inside)\b/i.test(t)) return "own";
  if (/^\W*(?:inside|aide|in there|in here)\b/i.test(t)) return "inside";
  return whereIn(t);
}
/** Only where, not yet what: "an app", "make me a website", "a tab inside Aide" */
const ONLY = /^\W*(?:(?:please|let'?s|can you|i want|i'd like|make|build|create|start|me|us|it|to|be|should|something|a|an|my|the|new|simple|small|little|own)\s+)*(?:tab|skill|app|web ?app|website|web ?page|page|site|project)?(?:\s*(?:inside|in|of its own|on its own|by itself|aide|command center|please))*\W*$/i;
export const only = (text: string): Where | null => (ONLY.test(text) ? whereIn(text) : null);

const ASK = [
  "[first-job:own] This folder is new and empty: it is the user's new project. Build a small first version of what they asked for, that already works, and that opens straight in a web browser with no install step: an index.html, with css and js beside it. There is no network, so load nothing from the internet. Keep it to one page and simple. Use clear example content where theirs is missing, and never make up facts about the user.",
  "Aide already made the folder a git repository and saves the first version itself, so do not run git init or git commit. Do not push or install anything.",
  "After your plain sentences, end with exactly this line:",
  "PAGE: <the html file to open, its path inside the project>",
].join("\n");

/** What it is about, for its name: "an app for my reading list" is reading-list, "an app that counts my candle stock" is candle-stock */
const DOES = /\b(?:that|which|who|to)\s+(?:will |can |should )?(?:helps?|lets?|counts?|tracks?|shows?|lists?|keeps?(?: track of)?|follows?|collects?|manages?|plans?|logs?|stores?|saves?|remembers?|organi[sz]es?|tells?|gives?|makes?|calculates?|sorts?|records?|checks?)\b(?:\s+(?:me|us|you|people))?/gi;
const about = (said: string) => { const t = said.replace(SAYS_OWN, " ").replace(DOES, " ").replace(/\b(?:an app|apps?|web ?apps?|web ?sites?|web ?pages?|pages?|sites?|something|anything|it|need|give|as|to (?:follow|keep|track|show|see|collect)|keep track of|own)\b/gi, " "); return /[a-z0-9]{3}/i.test(t) ? t : said; };
const holds = (cwd: string) => { try { return readdirSync(cwd).filter((n) => n !== ".git" && n !== ".DS_Store"); } catch { return []; } };
/** Its name as people write it, "Candle stock", when no other project has it. The folder keeps its own */
function call(e: UP.Entry): UP.Entry {
  const name = basename(e.cwd).replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()), pack = P.loadPack(e.id);
  if (!e.ours || !pack || P.packIds().some((id) => id !== e.id && String(P.loadPack(id)?.name ?? "").toLowerCase() === name.toLowerCase())) return e;
  P.savePack(e.id, { ...pack, name });
  return { ...e, name };
}
/** Its page is on the project's list in Memory, and what Open opens */
const APP = { id: "app", base: "setup", key: "app", where: "shared", name_ko: "앱의 첫 화면", name_en: "The app's page", who_ko: "", who_en: "", when_ko: "", when_en: "", outside_ko: "앱의 폴더", outside_en: "in the app's own folder", view: "text" };
function listPage(e: UP.Entry, file: string) {
  const pack = P.loadPack(e.id);
  if (!pack || !file) return;
  C.write(join(P.projectDir(e.id), "setup.json"), { answers: { ...P.setupAnswers(e.id), app: file } });
  P.savePack(e.id, { ...pack, memory_files: [APP, ...(pack.memory_files ?? []).filter((f: any) => f?.id !== "app")] });
}
/** "Open" on a card or in Memory: the page of a project that Aide works in, in front of the user */
export async function open(d: C.JobDeps, project: string) {
  const repo = P.packIds().includes(project) ? P.loadPack(project)?.repos?.[0] : "", cwd = typeof repo === "string" && repo ? resolve(repo.replace(/^~(?=\/|$)/, homedir())) : "";
  if (!cwd || isOff(cwd) || !UP.entryOf(cwd)?.ours) return;
  let root = "";
  try { root = realpathSync(cwd); } catch { return; }
  const app = P.setupAnswers(project).app, page = await F.pageFor(root, app ? relative(root, app) : "", ["index.html", "public/index.html"]);
  if (page.url) await (d.open ?? d.openPreview)?.(page.url);
}
/** Nothing was made in the new folder: the folder and its place among the projects go again. Something was begun: both stay. */
function sweep(cwd: string): boolean {
  if (holds(cwd).length) return true;
  const e = UP.entryOf(cwd);
  if (e?.ours) rmSync(P.projectDir(e.id), { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
  return false;
}
/** "What was begun ..." or "Nothing was made." */
const rest = (cwd: string) => (cwd && sweep(cwd) ? ` What was begun is in your projects, as ${basename(cwd)}.` : " Nothing was made.");

export async function words(d: C.JobDeps, id: string, said: string): Promise<void> {
  const j = C.jobNow();
  if (j?.id !== id || !["words", "where"].includes(j.phase)) return;
  C.keepWork({ words: said, n: 1, card: id, stopping: false, pid: 0 });
  if (!(await C.say(d, id, "On it. I made a new folder for it, and I'm building a first version.", { phase: "making", where: "own", ask: null, choices: undefined, own: { folder: "", page: "", saved: false }, card: id }))) return;
  const mine = () => C.isNow(id) && C.jobNow()!.phase === "making";
  let cwd = "", entry: UP.Entry | null = null;
  try {
    const at = FR.folderFor(about(said));
    if (isOff(at)) return C.fail(d, id, "The folder for new projects is switched off in Command Center, so I made nothing.");
    mkdirSync(at, { recursive: true });
    cwd = realpathSync(at);
    // its history is made by Aide, outside the sandbox (inside it, git may not create it)
    FR.ensureRepo(cwd);
    entry = UP.ensure(cwd);
    if (entry) entry = UP.withBasic(call(entry));
  } catch {}
  if (!cwd || !entry) return C.fail(d, id, `I couldn't make a new folder on this Mac.${rest(cwd)}`);
  C.patch(id, { project: { cwd, name: entry.name }, own: { folder: `${basename(dirname(cwd))}/${basename(cwd)}`, page: "", saved: false } });
  C.cardStart(d, id, { pack: entry.name, role: UP.BUILDER.name, title: `Build ${entry.name.replace(/-/g, " ").toLowerCase()}`.slice(0, 60), asked: said, cwd, model: process.env.VS_ROLE_MODEL ?? "sonnet" });
  PW.guard();
  let chat = "";
  const r = await C.runClaude(id, { ...PW.workerPlan(entry, UP.BUILDER, said, { stream: true, fresh: true, undo: true }), prompt: `${said}\n\n${ASK}` }, F.STEP_MS(), {
    pid: (pid) => { if (mine()) C.keepWork({ pid }); },
    line: (l) => {
      let x: any;
      try { x = JSON.parse(l); } catch { return; }
      if (x.session_id && x.session_id !== chat) C.cardChat(d, id, chat = String(x.session_id));
      if (x.type === "assistant") for (const c of x.message?.content ?? []) if (c.type === "tool_use") C.cardTool(d, id, String(c.name), c.input);
    },
  });
  await C.turn(d); // the new page is there when Aide says so, not before
  if (r.played) C.patch(id, { played: true });
  const stopped = !mine() || !!C.work().stopping || r.why === "stopped";
  if (!r.ok || stopped || !holds(cwd).length) {
    const left = rest(cwd);
    C.cardEnd(d, id, { ok: false, stopped, session: r.session, text: `Not finished.${left}` });
    if (!mine()) return;
    if (stopped) { if (await C.say(d, id, C.WHY.stopped + left, { phase: "failed", error: C.WHY.stopped })) d.move("end"); return; }
    return C.fail(d, id, `${r.ok ? "Claude Code didn't make anything." : C.WHY[r.why ?? "failed"]}${left}`);
  }
  if (r.session) UP.keepSession(cwd, UP.BUILDER.name, r.session);
  UP.used(cwd);
  const saved = FR.saveVersion(cwd, `First version: ${said.slice(0, 60)}`), did = F.tell(r.text) || "I built the first version.";
  const page = await F.pageFor(cwd, F.marked(r.text, "PAGE"), ["index.html", ...holds(cwd)]);
  if (!C.patch(id, { own: { folder: `${basename(dirname(cwd))}/${basename(cwd)}`, page: page.url, saved } })) return;
  C.cardEnd(d, id, { ok: true, session: r.session, look: true, text: did });
  if (page.file) { C.cardPage(id); listPage(entry, page.file); }
  FR.writeJournal({ at: new Date().toISOString(), path: "scratch", asked: said, project: entry.name, cwd, session: r.session, ok: true, did, ...(page.url ? { preview: page.url } : {}) });
  let shown = false;
  if (page.url) try { if (d.openPreview) { await d.openPreview(page.url); shown = true; } } catch {}
  await C.say(d, id, shown ? "Here's the first version. It has its own folder, and it's one of your projects now. What do you want to change?"
    : page.url ? "The first version is ready, but I couldn't open its page. It's one of your projects now. What do you want to change?"
      : "I built the first version, but it has no page I can open. It's one of your projects now. What do you want to change?", { phase: "made", steps: [] });
}

/** At Aide's start, for a first version a restart cut off */
export function recover(d: C.JobDeps, id: string) {
  const cwd = C.jobNow()?.project?.cwd ?? "";
  F.endLeft(C.work().pid);
  const left = cwd && existsSync(cwd) ? rest(cwd) : " Nothing was made.";
  C.cardNote(id, { status: "failed", summary: `Aide was restarted before it ended.${left}` });
  void C.fail(d, id, `I was restarted in the middle of that.${left}`);
}
