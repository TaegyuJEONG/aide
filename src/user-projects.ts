// The user's own Claude Code projects, as Aide projects. A folder the user keeps on becomes a project the first time it is
// used: code writes its entry (project.json: name, folder, the ready workers), and never over a project that already has that
// folder. One choice of project and one choice of worker, used for the first request (src/first-run-talk.ts) and for every
// later one (src/project-work.ts). A folder switched off is never chosen, registered or read, also when it was switched off
// after it was registered.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as P from "./aide-paths.js";
import { isOff, onFolders, switches } from "./claude-projects.js";
import { manifests } from "./cc/packfolder.js";

/** A worker of a project. access "read": it has no tool that can write (src/project-gate.mjs holds that). */
export type Worker = { name: string; job: string; access: "read" | "change"; web?: boolean; why?: string; words?: string[]; from?: "ready" | "opus"; /** made with the user's yes on the first run's last page (first-job-agents.ts) */ team?: boolean };
export type Folder = { cwd: string; name: string; names: string[]; last: number; latest: string };
/** ours: made by code from a Claude Code folder */
export type Entry = { id: string; name: string; cwd: string; workers: Worker[]; ours: boolean };

export const BUILDER: Worker = { name: "Builder", job: "Makes and fixes things in this project's files.", access: "change", from: "ready" };
export const READER: Worker = { name: "Reader", job: "Looks through this project's files and answers questions about it. Changes nothing.", access: "read", from: "ready" };
const READY = [BUILDER, READER];
/** The three agents every new project starts with. More are added when a job needs one, or when the user asks */
export const BASIC: Worker[] = [
  { name: "Coder", job: "Builds and fixes things, one step at a time.", access: "change", words: [] },
  { name: "Designer", job: "Makes it look good and easy to use.", access: "change", words: ["design", "look", "looks", "color", "colour", "font", "spacing", "layout", "style", "bigger", "smaller", "title", "prettier"] },
  { name: "QA", job: "Checks the work when you ask, and says what could break.", access: "read", words: ["check", "review", "qa", "test", "break"] },
];
export function withBasic(e: Entry): Entry {
  if (e.ours) for (const w of BASIC) e = addWorker(e, { ...w, team: true });
  return e;
}

const read = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };
function write(f: string, v: unknown) {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f + ".tmp", JSON.stringify(v, null, 2) + "\n");
  renameSync(f + ".tmp", f);
}

// ---------------------------------------------------------------- what Aide keeps between requests

/** The "which one?" question that is open, with the request it is about. first: asked during the first run */
export type Choice = { at: string; text: string; job: string; role: string; among: string[]; first?: boolean };
type State = { used?: Record<string, number>; sessions?: Record<string, string>; choice?: Choice | null;
  /** files a worker changed and nobody saved yet, with what is in them: Aide's own work, not the user's unsaved work */
  left?: Record<string, Record<string, string>>;
  /** the project the user picked on the first run's last page; currentNew: the open main session has not been told yet */
  current?: string; currentNew?: boolean };
export const stateFile = () => join(P.meDir(), "project-work.json");
export const state = (): State => read<State>(stateFile(), {});
export const patch = (p: Partial<State>) => write(stateFile(), { ...state(), ...p });
export const used = (cwd: string) => patch({ used: { ...(state().used ?? {}), [cwd]: Date.now() } });
export const sessionOf = (cwd: string, role: string) => state().sessions?.[`${cwd}|${role}`];
export function keepSession(cwd: string, role: string, id?: string) {
  const s = { ...(state().sessions ?? {}) };
  if (id) s[`${cwd}|${role}`] = id; else delete s[`${cwd}|${role}`];
  patch({ sessions: s });
}

/** The user's own unsaved files before a job: what git lists, less the files only a worker has changed since. */
export function theirs(cwd: string, now: Map<string, string>): Map<string, string> {
  const left = state().left?.[cwd] ?? {};
  return new Map([...now].filter(([f, mark]) => left[f] !== mark));
}
/** After a job: the unsaved files that are a worker's work alone. before: theirs() of the start. */
export function noteLeft(cwd: string, before: Map<string, string>, now: Map<string, string>) {
  patch({ left: { ...(state().left ?? {}), [cwd]: Object.fromEntries([...now].filter(([f]) => !before.has(f))) } });
}

// ---------------------------------------------------------------- the entry (project.json)

const metas = (): { id: string; meta: any }[] => P.packIds().filter((id) => id !== "me").map((id) => ({ id, meta: P.loadPack(id) })).filter((x) => x.meta);
const same = (a: unknown, b: string) => typeof a === "string" && resolve(a.replace(/^~(?=\/|$)/, homedir())) === resolve(b);
const metaOf = (cwd: string, all = metas()) => all.find(({ meta }) => (meta.repos ?? []).some((r: unknown) => same(r, cwd))) ?? null;

/** Made by code from a Claude Code folder: its workers run only through src/project-work.ts. */
export const isOurs = (p: any): boolean => p?.made_from === "claude-code";
/** The entry of a folder that is switched off now: nothing of Aide lists, loads or starts it (aide-memory.ts packs). */
export const hidden = (p: any): boolean => isOurs(p) && (p.repos ?? []).some((r: string) => isOff(r));

/** The two ready workers, then the ones saved in the project's entry. */
export function workersOf(meta: any): Worker[] {
  const saved = Object.entries((meta?.workers ?? {}) as Record<string, any>)
    .filter(([n, w]) => !READY.some((r) => r.name === n) && (w?.access === "read" || w?.access === "change"))
    .map(([name, w]) => ({ name, job: String(w.job ?? ""), access: w.access, web: w.access === "read" && !!w.web, why: w.why, words: Array.isArray(w.words) ? w.words.map(String) : [], from: "opus" as const, ...(w.team ? { team: true } : {}) }));
  return [...READY, ...saved];
}
const saved = ({ name: _n, from: _f, ...w }: Worker) => w;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || "project";
export function entryOf(cwd: string): Entry | null {
  const m = metaOf(cwd);
  return m && { id: m.id, name: String(m.meta.name ?? m.id), cwd, workers: workersOf(m.meta), ours: isOurs(m.meta) };
}

/** The user said no to reading their past Claude Code chats of this folder: nothing of Aide's reads or resumes them */
export const chatsClosed = (cwd: string): boolean => { const e = entryOf(cwd); return !!e && P.loadPack(e.id)?.read_chats === false; };
export function setChats(cwd: string, read: boolean) {
  const e = entryOf(cwd), pack = e && P.loadPack(e.id);
  if (e && pack && (pack.read_chats === false) === read) P.savePack(e.id, { ...pack, read_chats: read ? undefined : false });
}

/** The project of a folder that is on; made now when there is none. null: the folder is switched off. */
export function ensure(cwd: string): Entry | null {
  if (isOff(cwd)) return null;
  const have = entryOf(cwd);
  if (have) return have;
  const all = metas(), names = new Set(all.map(({ meta }) => String(meta.name ?? "").toLowerCase()));
  // an id or a name of a project that ships with Aide would be taken for that one (cc/packfolder.ts manifestOf)
  const ids = new Set([...all.map((x) => x.id), ...manifests().map((m) => m.id), "me", P.JOBSEARCH, "aide-core", "aide-self"]);
  const base = slug(folderName(cwd));
  let id = base, name = folderName(cwd);
  for (let i = 2; ids.has(id) || existsSync(P.projectDir(id)); i++) id = `${base}-${i}`;
  if (names.has(name.toLowerCase()) || ids.has(base)) name = `${name} (${basename(dirname(cwd)) || "folder"})`;
  for (let i = 2, n = name; names.has(name.toLowerCase()); i++) name = `${n} ${i}`;
  P.savePack(id, { name, aliases: [], summary: `The user's own project in ${cwd.replace(homedir(), "~")}`, repos: [cwd], made_from: "claude-code",
    roles: READY.map((r) => r.name), role_cards: Object.fromEntries(READY.map((r) => [r.name, r.job])), workers: Object.fromEntries(READY.map((r) => [r.name, saved(r)])), memories: [] });
  return entryOf(cwd);
}

/** A new worker is saved in its project: a real role from the next session on (cc/packs.ts buildPlugins). Only the entry is
 *  written, not the project's memory. */
export function addWorker(e: Entry, w: Worker): Entry {
  const m = metaOf(e.cwd);
  if (!m || e.workers.some((x) => x.name.toLowerCase() === w.name.toLowerCase())) return e;
  const add = (x: any) => ({ ...x, roles: [...new Set([...(x.roles ?? []), w.name])], role_cards: { ...(x.role_cards ?? {}), [w.name]: w.job }, workers: { ...(x.workers ?? {}), [w.name]: saved(w) } });
  if (P.legacy()) P.savePack(m.id, add(m.meta));
  else { const f = join(P.projectDir(m.id), "project.json"); write(f, add(read<any>(f, {}))); }
  return entryOf(e.cwd) ?? e;
}

// ---------------------------------------------------------------- which project

const folderName = (cwd: string) => (cwd === homedir() ? "Home folder" : basename(cwd) || "project");
/** The folders that are on, the most recently used first (by Claude Code or through Aide). The home folder itself comes last:
 *  it holds every other project, so it is worked in only when it is named or is the only one. */
export function folders(): Folder[] {
  const u = state().used ?? {}, all = metas();
  const chats = onFolders(P.AIDE_HOME());
  // one Aide made or copied has no Claude Code chat yet, and is a project all the same
  const fresh = all.flatMap(({ meta }) => (isOurs(meta) && typeof meta.repos?.[0] === "string" ? [meta.repos[0] as string] : []))
    .filter((cwd) => !chats.some((f) => f.cwd === cwd) && existsSync(cwd) && !isOff(cwd)).map((cwd) => ({ cwd, name: folderName(cwd), last: 0, latest: "" }));
  return [...chats, ...fresh].map((f) => {
    const meta = metaOf(f.cwd, all)?.meta, shown = String(meta?.name ?? f.name);
    return { cwd: f.cwd, name: shown, names: [...new Set([f.name, shown, ...((meta?.aliases ?? []) as string[])])], last: Math.max(f.last, u[f.cwd] ?? 0), latest: f.latest };
  }).sort((a, b) => Number(a.cwd === homedir()) - Number(b.cwd === homedir()) || b.last - a.last);
}

const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replace(/['’]s\b/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** The places in t where these words stand together, whether written as one word or as several */
function places(t: string[], w: string[]): [number, number][] {
  const glued = w.join(""), out: [number, number][] = [];
  if (glued) for (let i = 0; i < t.length; i++) for (let j = i, s = ""; j < t.length && s.length < glued.length; j++) { s += t[j]; if (s === glued) out.push([i, j + 1]); }
  return out;
}
// words many folder names share: they alone do not name a project
const COMMON = new Set("my the a an new old app apps site sites website web page pages project projects code repo demo test main master frontend backend server client api final copy folder home for of and in on to at with".split(" "));
const KINDS = new Set("project site website app repo repository folder codebase".split(" "));
const PREP = /^(in|on|for|to|from|of|inside|into)$/;

type Hit = { level: number; said: string };
/** How surely these words name this project: 3 "the shop project", 2 "in the shop", 1 the word is only there, 0 not at all.
 *  A part of a longer name ("bakery" for bakery-site-2024) counts a little less than the whole name. */
export function named(text: string, names: string[]): Hit {
  const t = words(text), best: Hit = { level: 0, said: "" };
  const at = (from: number, to: number, part: number) => {
    const lead = t[from - 1] ?? "", lead2 = t[from - 2] ?? "";
    const level = (KINDS.has(t[to] ?? "") ? 3 : PREP.test(lead) || (/^(my|the|our|this)$/.test(lead) && PREP.test(lead2)) ? 2 : 1) - part;
    if (level > best.level) { best.level = level; best.said = t.slice(from, to).join(" "); }
  };
  for (const n of names) {
    const w = words(n);
    for (const [i, j] of places(t, w)) at(i, j, 0);
    if (w.length > 1) for (const p of w) if (p.length > 2 && !COMMON.has(p) && !/^\d+$/.test(p)) t.forEach((x, i) => { if (x === p) at(i, i + 1, 0.5); });
  }
  return best;
}
/** Two folders with one name: the folder they sit in tells them apart. */
const parent = (f: { cwd: string }) => basename(dirname(f.cwd));
const twin = (f: Folder, all: Folder[]) => all.some((x) => x.cwd !== f.cwd && x.names[0].toLowerCase() === f.names[0].toLowerCase());
const tell = (f: Folder, all: Folder[]) => (twin(f, all) ? `${f.names[0]} in ${parent(f)}` : f.name);

/** What is in front of the user: an app's window title, or the address of a page */
export type Front = { app?: string; window?: string; url?: string } | null;
const WORK_APPS = /code|cursor|windsurf|zed|xcode|finder|terminal|iterm|warp|ghostty|webstorm|intellij|pycharm|phpstorm|sublime|nova|bbedit|claude|kitty|alacritty/i;
const deepest = (l: Folder[]) => l.sort((a, b) => b.cwd.length - a.cwd.length).slice(0, 1);
function inFront(front: Front, list: Folder[]): Folder[] {
  if (!front) return [];
  if (String(front.url ?? "").startsWith("file://")) {
    let p = ""; try { p = decodeURIComponent(new URL(front.url!).pathname); } catch {}
    const hit = list.filter((f) => p.startsWith(f.cwd + "/"));
    if (hit.length) return deepest(hit);
  }
  const win = String(front.window ?? "");
  if (!win || !WORK_APPS.test(String(front.app ?? ""))) return [];
  const path = list.filter((f) => [f.cwd, f.cwd.replace(homedir(), "~")].some((c) => { const i = win.indexOf(c); return i >= 0 && !/[\w-]/.test(win[i + c.length] ?? ""); }));
  return path.length ? deepest(path) : list.filter((f) => f.names.some((n) => places(words(win), words(n)).length));
}

export type Picked = { kind: "one"; folder: Folder; by: "name" | "front" | "recent" } | { kind: "ask"; among: Folder[]; line: string } | { kind: "off"; name: string; line: string } | { kind: "none" };
const orList = (n: string[]) => (n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} or ${n.at(-1)}`);
const ask = (among: Folder[], lead = ""): Picked => ({ kind: "ask", among: among.slice(0, 3), line: `${lead}Which project: ${orList(among.slice(0, 3).map((f) => tell(f, among)))}?` });
export const offLine = (name: string) => `Your ${name} project is switched off, so I don't open it. You can turn it on in Command Center.`;

/** The project a request is about: the name the user said, then the folder or app in front, then the one used last. It asks
 *  only when two really fit. hint: what Aide's main took the project to be (used when the words name none, or name two). */
export async function choose(text: string, o: { hint?: string; front?: () => Promise<Front> | Front } = {}): Promise<Picked> {
  const all = folders(), offs = switches().filter((p) => p.on === false).map((p) => p.name || folderName(p.cwd));
  const byName = (t: string, list: Folder[]) => {
    const h = list.map((f) => ({ f, hit: named(t, f.names) })), top = Math.max(0, ...h.map((x) => x.hit.level));
    return { top, hits: top ? h.filter((x) => x.hit.level === top) : [] };
  };
  const isOffName = (t: string, over: number) => offs.map((n) => ({ n, l: named(t, [n]).level })).filter((x) => x.l >= 1.5 && x.l > over).sort((a, b) => b.l - a.l)[0]?.n;
  const { top, hits } = byName(text, all);
  // a switched-off project is said to be off; no other one is changed in its place
  const off = isOffName(text, top);
  if (off) return { kind: "off", name: off, line: offLine(off) };
  if (!all.length) return { kind: "none" };
  if (hits.length === 1) return { kind: "one", folder: hits[0].f, by: "name" };
  const front = async (list: Folder[]) => {
    if (!o.front || list.length < 2) return null;
    let f: Front = null; try { f = await o.front(); } catch {}
    const h = inFront(f, list);
    return h.length === 1 ? h[0] : null;
  };
  if (hits.length > 1) {
    // each by a name of its own ("in the shop and in the blog"): the main asks for one at a time and says which
    if (o.hint && new Set(hits.map((h) => h.hit.said)).size === hits.length) { const h = byName(o.hint, hits.map((x) => x.f)).hits; if (h.length === 1) return { kind: "one", folder: h[0].f, by: "name" }; }
    const f = await front(hits.map((h) => h.f));
    return f ? { kind: "one", folder: f, by: "front" } : ask(hits.map((h) => h.f));
  }
  // "in my bakery project", and there is no such project: never another one in its place
  const other = /\b(?:my|the|our)\s+([\p{L}\p{N}-]+(?:\s+[\p{L}\p{N}-]+)?)\s+project\b/iu.exec(text)?.[1];
  if (other && !/\b(whole|entire|same|current|this|last|latest|recent|new|right)$/i.test(other) && !words(other).every((w) => COMMON.has(w))) return ask(all, `I don't see a project called ${other}. `);
  if (o.hint) {
    const h = byName(o.hint, all), offHint = isOffName(`the ${o.hint} project`, h.top + 1);
    if (offHint && !h.hits.length) return { kind: "off", name: offHint, line: offLine(offHint) };
    if (h.hits.length === 1) return { kind: "one", folder: h.hits[0].f, by: "name" };
  }
  const f = await front(all);
  return f ? { kind: "one", folder: f, by: "front" } : { kind: "one", folder: all[0], by: "recent" };
}

/** The answer to "Which project: … or …?", or null when the words are not one of them. */
export function answerTo(text: string, among: string[]): Folder | null {
  const list = folders().filter((f) => among.includes(f.cwd)), n = words(text).length;
  if (!n || n > 8) return null;
  const nth = /\b(first|second|third|last)\b/i.exec(text)?.[1]?.toLowerCase();
  if (nth && n <= 5) { const c = nth === "last" ? among.at(-1) : among[["first", "second", "third"].indexOf(nth)]; return list.find((f) => f.cwd === c) ?? null; }
  const own = list.map((f) => ({ f, l: named(text, f.names).level + (twin(f, list) && named(text, [parent(f)]).level ? 5 : 0) }));
  const top = Math.max(0, ...own.map((x) => x.l)), hit = own.filter((x) => x.l === top);
  return top > 0 && hit.length === 1 ? hit[0].f : null;
}

// ---------------------------------------------------------------- which worker

const POLITE = /^(?:\s*(?:hey|hi|ok(?:ay)?|so|well|aide|please|now|then|also|and|can you|could you|would you|will you|i want you to|i(?:'d| would) like you to|i need you to|i want to|let's|help me(?: to)?|go(?: ahead)?(?: and)?)[\s,]+)+/i;
const DO = "fix|change|add|remove|delete|build|make|create|update|rename|replace|move|write|edit|implement|improve|clean|refactor|install|translate|redesign|style|color|colour|set up|put|turn|correct|finish|undo|revert|save|push|publish|deploy|send|run|test|hide|center|centre|align|resize|swap|convert|connect|enable|disable|increase|decrease";
const CHANGE = new RegExp(`\\b(?:${DO})\\b`, "i"), THEN_DO = new RegExp(`(?:[,.;?!]|\\b(?:and|then|please|just))\\s+(?:(?:and|then|please|just)\\s+)*(?:${DO})\\b`, "i");
// "open the admin page", "check if the server is running and open it": the one who can also run things takes it
const OPEN = "open|start|restart|launch|stop|see|view|go to|pull up|bring up", OPENS = new RegExp(`^(?:${OPEN})\\b`, "i"), THEN_OPEN = /(?:[,.;?!]|\b(?:and|then))\s+(?:(?:and|then|please|just)\s+)*(?:open|start|restart|launch)\b/i;
const FIND_OUT = /\b(?:research(?:ing)?|look (?:up|into)|find out|compar(?:e|ing)|competitors?|benchmark|survey|best practices?|how (?:do |does |are |is )?(?:others?|other [\w-]+|companies|big [\w-]+)|(?:look|search|check|see) online|on the (?:web|internet)|inspiration)\b/i;
const QUESTION = /^(?:what|which|where|who|why|when|how|is|are|does|do|did|has|have|explain|tell me|show me|describe|summari[sz]e|list|check|review|look|read|find|walk me)\b/i;

/** What a request asks for: a change in the files, something found out from outside, a question about the project, or ""
 *  (not clear from the words alone). */
export function kindOf(text: string): "change" | "research" | "question" | "" {
  const t = text.replace(POLITE, "").trim();
  const c = CHANGE.exec(t)?.index ?? -1, f = FIND_OUT.exec(t)?.index ?? -1;
  if (f >= 0 && (c < 0 || f <= c)) return "research";
  if (QUESTION.test(t)) return THEN_DO.test(t) ? "change" : f >= 0 ? "research" : THEN_OPEN.test(t) ? "change" : "question";
  return c >= 0 || OPENS.test(t) ? "change" : "";
}

/** The agent the user said yes to whose words these are, of one access */
const ofTeam = (text: string, workers: Worker[], access: Worker["access"]) => { const t = words(text); return workers.find((w) => w.team && w.access === access && (w.words ?? []).some((x) => places(t, words(x)).length)); };
/** Who changes things for these words: a matching agent of the project, else its Coder, else the ready Builder */
export const changer = (text: string, workers: Worker[]): Worker => ofTeam(text, workers, "change") ?? workers.find((w) => w.team && w.name === "Coder") ?? BUILDER;

/** The saved worker for a request, or null when none fits (then Opus picks one, src/project-work.ts). A clear change goes
 *  straight to the Builder. hint: the worker Aide's main named. */
export function fit(text: string, workers: Worker[], hint = ""): Worker | null {
  const kind = kindOf(text), h = workers.find((w) => w.name.toLowerCase() === hint.trim().toLowerCase());
  const own = workers.filter((w) => w.from === "opus");
  if (kind === "change") return h?.access === "change" ? h : changer(text, workers);
  if (kind === "research") return (h?.web ? h : null) ?? own.find((w) => w.web) ?? null;
  if (kind === "question") return h?.access === "read" ? h : ofTeam(text, workers, "read") ?? READER;
  if (h) return h;
  const t = words(text);
  return own.find((w) => (w.words ?? []).some((x) => places(t, words(x)).length)) ?? null;
}
