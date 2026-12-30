// The first run's last page: the project picker (command-center cc/welcome.html). A pick (a Claude Code project, a GitHub
// one, or a new one) becomes one of the user's projects (src/user-projects.ts) and Aide's current one, and the first run is
// over: from then on the user's words go to the everyday Aide. Nothing of a project is read before the pick.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import * as C from "./first-run-card.js";
import * as P from "./aide-paths.js";
import * as FR from "./first-run-talk.js";
import * as PW from "./project-work.js";
import * as UP from "./user-projects.js";
import { found, isOff } from "./claude-projects.js";

/** After a pick Settings opens the project and shows its three tabs (command-center cc/meet.js) while Aide names them, then
 *  Aide invites a task. The first sentence of each part moves the page to it. */
const parts = (name: string): [string, string][] => [
  ["open", `${name} is now a project in your Settings.`],
  ["memory", "Memory is what I remember about it, so you don't have to explain it again."],
  ["agents", "Agents are the ones who do the work in this project."],
  ["skills", "Skills are the things they know how to do here."],
  ["go", "I also opened a Claude Code session for it. Now give me a task, or ask me a question."],
];
export const picked = (name: string) => parts(name).map(([, l]) => l).join(" ");
const meetFile = () => join(P.meDir(), "first-run-meet.json");
let meeting: { id: string; left: [string, string][] } | null = null;
function meet(id: string, at: string) {
  try { writeFileSync(meetFile() + ".tmp", JSON.stringify({ id, at })); renameSync(meetFile() + ".tmp", meetFile()); } catch (e: any) { console.log(`  (pick: ${e?.message ?? e})`); }
}
/** Aide's voice begins a sentence at startAt: a part of the project is named, and the page shows it */
export function heard(sentence: string, startAt = Date.now()) {
  const i = meeting?.left.findIndex(([, l]) => l.startsWith(sentence.trim())) ?? -1;
  if (!meeting || i < 0 || !sentence.trim()) return;
  const { id } = meeting, [at] = meeting.left[i];
  meeting.left = meeting.left.slice(i + 1);
  if (!meeting.left.length) meeting = null;
  setTimeout(() => meet(id, at), Math.max(0, startAt - Date.now())).unref();
}
export const NEW_HINT = "Click New project and type its name.";
export type Pick = { cwd?: unknown; repo?: unknown; name?: unknown; chats?: unknown };
export type PickDeps = { say: (line: string) => void };

const COPY_FAILED = "I couldn't copy it from GitHub. Check your internet connection, then pick it again.";
const GONE = "I don't see that project any more. Pick another one.";
const BAD_NAME = "Give it a name with letters or numbers.";
const NOT_MADE = "I couldn't make its folder on this Mac. Try another name.";
const TEMP = ".copying-";

const atPick = () => { const s = C.step(); return s?.step === "start" && !C.halted(s) ? s : null; };
const note = (more: { pick?: { state: "busy" | "failed"; key: string; line: string }; picked?: string }) => { const s = C.step(); if (s?.step === "start") C.keep(C.keyOf(s), { pick: undefined, ...more }); };

/** The gh tool, also when the app's PATH does not have it. "" none. VS_GH: tests (empty: none) */
export function ghPath(): string {
  if (process.env.VS_GH !== undefined) return process.env.VS_GH;
  const dirs = [...String(process.env.PATH ?? "").split(delimiter), "/opt/homebrew/bin", "/usr/local/bin"];
  return dirs.map((d) => join(d, "gh")).find((f) => existsSync(f)) ?? "";
}

const origin = (cwd: string) => String(spawnSync("git", ["-C", cwd, "config", "--get", "remote.origin.url"], { encoding: "utf8", timeout: 5_000 }).stdout ?? "").trim();
/** The folder under the new projects folder that this name gets: never one that is there already */
function free(name: string): string {
  const root = FR.newRoot();
  let at = join(root, name);
  for (let i = 2; existsSync(at); i++) at = join(root, `${name}-${i}`);
  return at;
}
const safeName = (s: string) => { const n = s.replace(/[\u0000-\u001f/\\:]+/g, " ").replace(/\s+/g, " ").trim().replace(/^[. ]+/, "").slice(0, 60).trim(); return /[\p{L}\p{N}\p{Emoji_Presentation}]/u.test(n) ? n : ""; }; // dots and signs alone are no name

/** A GitHub project is copied down first. It is there already (an earlier pick): that copy is taken */
async function copyDown(repo: string): Promise<string> {
  const name = repo.split("/")[1], have = join(FR.newRoot(), name);
  if (existsSync(join(have, ".git")) && origin(have).replace(/\.git$/, "").toLowerCase().endsWith(`/${repo.toLowerCase()}`)) return have;
  const gh = ghPath();
  if (!gh) return "";
  mkdirSync(FR.newRoot(), { recursive: true });
  const temp = join(FR.newRoot(), `${TEMP}${process.pid}-${name}`);
  rmSync(temp, { recursive: true, force: true });
  const ok = await new Promise<boolean>((done) => execFile(gh, ["repo", "clone", repo, temp], { timeout: 10 * 60_000, env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" } }, (e) => done(!e)));
  if (!ok || !existsSync(temp)) { rmSync(temp, { recursive: true, force: true }); return ""; }
  const at = free(name);
  renameSync(temp, at);
  return at;
}

let busy = false;
export async function pick(a: Pick, d: PickDeps): Promise<void> {
  if (busy || !atPick()) return;
  busy = true;
  const repo = typeof a.repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(a.repo) && !/\/\.+$/.test(a.repo) ? a.repo : "";
  const name = typeof a.name === "string" ? safeName(a.name) : "";
  const key = repo || (typeof a.cwd === "string" ? a.cwd : name);
  const failed = (line: string) => { note({ pick: { state: "failed", key, line } }); d.say(line); };
  try {
    note({ pick: { state: "busy", key, line: repo ? "Copying it from GitHub into Aide Projects." : "" } });
    let cwd = "";
    if (repo) {
      cwd = await copyDown(repo);
      if (!cwd) return failed(COPY_FAILED);
    } else if (typeof a.cwd === "string") {
      cwd = found(P.AIDE_HOME()).find((f) => f.cwd === a.cwd)?.cwd ?? "";
      if (!cwd || cwd === homedir()) return failed(GONE);
    } else if (name) {
      try {
        const at = free(name);
        if (isOff(at)) return failed("The folder for new projects is switched off in Command Center, so I made nothing.");
        mkdirSync(at, { recursive: true });
        cwd = realpathSync(at);
        FR.ensureRepo(cwd);
      } catch { return failed(NOT_MADE); }
    } else if (typeof a.name === "string" && a.name.trim()) return failed(BAD_NAME);
    else return note({});
    // Back, Pause or Finish later while it was copied: nothing is opened behind the user's back
    if (!atPick()) return note({});
    let entry = UP.ensure(cwd);
    if (!entry) return failed(UP.offLine(basename(cwd)));
    // the three agents every project starts with, as its page shows them
    entry = UP.withBasic(entry);
    if (a.chats === false) UP.setChats(cwd, false);
    UP.used(cwd);
    UP.patch({ current: cwd, currentNew: true });
    PW.guard();
    meeting = { id: entry.id, left: parts(entry.name) };
    meet(entry.id, "");
    note({ picked: entry.id });
    C.startView("done");
    d.say(picked(entry.name));
  } catch (e: any) {
    console.log(`  (pick: ${e?.message ?? e})`);
    failed("Something went wrong there. Pick it again.");
  } finally { busy = false; }
}

/** At Aide's start: a copy that a restart cut off is thrown away, and the picker takes a press again */
export function recover() {
  try { for (const n of readdirSync(FR.newRoot())) if (n.startsWith(TEMP)) rmSync(join(FR.newRoot(), n), { recursive: true, force: true }); } catch {}
  const s = C.step();
  if (s?.step === "start" && s.pick) C.keep(C.keyOf(s), { pick: undefined });
}

/** Words at the picker: a project's name alone picks it, "new project called X" makes it. Anything else is for the everyday
 *  Aide: "form" says where to click for a new one. */
export function said(text: string): Pick | "form" | null {
  const t = text.trim().replace(/[.!?\s]+$/, "");
  const made = /^\W*(?:(?:okay|ok|please|let'?s|can you)[\s,]+)*(?:(?:make|create|start|open)\s+)?(?:a\s+)?new project(?:\s+(?:called|named)\s+(.+))?$/i.exec(t);
  if (made) return made[1] ? { name: made[1].replace(/^["“']|["”']$/g, "") } : "form";
  const rest = t.replace(/^\W*(?:(?:okay|ok|yes|please|let'?s|can we|i want to|i'd like to)[\s,]+)*(?:(?:open|pick|choose|continue|use|work on|go with)\s+)?/i, "")
    .replace(/^(?:my|the)\s+/i, "").replace(/\s+(?:project|repo|folder)?(?:\s*please)?$/i, "").replace(/\s+(?:project|repo|folder)$/i, "");
  const glued = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const hit = UP.folders().filter((f) => f.cwd !== homedir() && f.names.some((n) => glued(n) === glued(rest)));
  return glued(rest) && hit.length === 1 ? { cwd: hit[0].cwd } : null;
}
