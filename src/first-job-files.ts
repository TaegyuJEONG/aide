// The user's own files for a program's form: CV, portfolio, pitch deck, demo video. Looked for by name, type and date in the
// folders the user said yes to, with limits on depth, number and time; hidden folders, code packages, app bundles and links are
// never entered. Only the few best CV and deck candidates are opened, and only a little of their text is read, to tell the
// user's CV from someone else's. Read only: Aide keeps where a file is, never a copy.
import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join, relative, sep } from "node:path";
import * as R from "./first-job-reach.js";

export type Kind = "cv" | "portfolio" | "deck" | "demo";
export type File = { path: string; name: string; dir: string; mtime: number };
export type Hit = { path: string; value: string; where: string; note: string; text: string };

export const TYPES: Record<Kind, string[]> = {
  cv: ["pdf", "docx", "doc", "pages", "rtf", "odt"],
  portfolio: ["pdf", "pptx", "ppt", "key", "docx", "pages"],
  deck: ["pdf", "pptx", "ppt", "key"],
  demo: ["mp4", "mov", "m4v", "webm"],
};
const ALL = new Set(Object.values(TYPES).flat());
const MAX_DEPTH = 3, MAX_ENTRIES = 6000, MAX_MS = 6000, MAX_BYTES = 30_000_000;
const SKIP = /^(node_modules|bower_components|vendor|__pycache__|Library|venv|target|Pods)$/i;
const BUNDLE = /\.(app|framework|bundle|plugin|kext|photoslibrary|musiclibrary|tvlibrary|fcpbundle|imovielibrary|xcodeproj|xcworkspace|rtfd|sparsebundle|download)$/i;

/** One folder of the user's home. null: macOS or the file system says Aide may not look there (never "nothing found"). */
export async function walk(folder: string): Promise<File[] | null> {
  const root = join(homedir(), folder);
  let top;
  // the first read is the one macOS asks about: it may wait for the user, so the time limit starts after it
  try { if (!(await lstat(root)).isDirectory()) return []; top = await readdir(root, { withFileTypes: true }); }
  catch (e) { return R.refusedError(e) ? null : []; }
  const out: File[] = [], queue: { dir: string; depth: number; list?: typeof top }[] = [{ dir: root, depth: 0, list: top }], end = Date.now() + MAX_MS;
  let seen = 0;
  while (queue.length && seen < MAX_ENTRIES && Date.now() < end) {
    const at = queue.shift()!;
    let list = at.list;
    try { list ??= await readdir(at.dir, { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      if (++seen > MAX_ENTRIES || Date.now() >= end) break;
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const path = join(at.dir, e.name), ext = extname(e.name).slice(1).toLowerCase();
      // a Pages or Keynote document can be a folder: it is one file, and is not entered
      if (e.isDirectory() && !(ext === "pages" || ext === "key")) {
        if (at.depth < MAX_DEPTH && !SKIP.test(e.name) && !BUNDLE.test(e.name)) queue.push({ dir: path, depth: at.depth + 1 });
        continue;
      }
      if (!ALL.has(ext)) continue;
      try { out.push({ path, name: e.name.normalize("NFC"), dir: at.dir, mtime: (await lstat(path)).mtimeMs }); } catch {}
    }
  }
  return out;
}

// ---------------------------------------------------------------- a little of a file's text

const PDF = `ObjC.import('Quartz'); function run(a) { const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0])); if (!d || d.isNil()) return ''; const out = []; for (let i = 0; i < Math.min(Number(d.pageCount), 8); i++) { const s = d.pageAtIndex(i).string; if (s && !s.isNil()) out.push(s.js); } return out.join('\\n'); }`;
const run = (bin: string, args: string[]) => new Promise<string>((done) => execFile(bin, args, { timeout: 20_000, maxBuffer: 8_000_000 }, (e, out) => done(e ? "" : String(out))));
/** What the file says, with macOS's own tools; "" when it can't be told (a video, a scan, Keynote). At most `max` characters. */
export async function textOf(path: string, max = 8000): Promise<string> {
  const ext = extname(path).slice(1).toLowerCase();
  try { const s = await lstat(path); if (!s.isFile() || s.size > MAX_BYTES) return ""; } catch { return ""; }
  let t = "";
  if (ext === "pdf") t = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", PDF, path]);
  else if (["docx", "doc", "rtf", "odt", "txt", "md"].includes(ext)) t = await run("/usr/bin/textutil", ["-convert", "txt", "-stdout", path]);
  else if (ext === "pptx") t = (await run("/usr/bin/unzip", ["-p", path, "ppt/slides/slide*.xml"])).replace(/<\/a:p>/g, "\n").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&");
  return t.normalize("NFC").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

// ---------------------------------------------------------------- which one is it

/** Lower case, accents off, words apart */
const plain = (s: string) => ` ${s.normalize("NFKD").replace(/\p{M}/gu, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** One of the words of one of the names stands in the text */
export function named(text: string, names: string[]): boolean {
  const t = plain(text);
  return names.flatMap((n) => plain(n).trim().split(" ")).filter((w) => w.length >= 2).some((w) => t.includes(` ${w} `));
}
export const where = (path: string) => relative(homedir(), path).split(sep).slice(0, -1).join(" / ");
const ago = (t: number) => { const d = Math.floor((Date.now() - t) / 86_400_000); return d < 1 ? "today" : d === 1 ? "yesterday" : d < 60 ? `${d} days ago` : d < 700 ? `${Math.round(d / 30)} months ago` : `${Math.round(d / 365)} years ago`; };

const WORD: Record<Kind, RegExp> = { cv: / (cv|resume|curriculum|lebenslauf) /, portfolio: / portfolio /, deck: / (pitch|deck|pitchdeck) /, demo: / demo / };
const NOT_CV = / (cover|letter|template|sample cv|example) /;

/** The best one of this kind, or why there is none. names: what the user is called; project: what the form is about */
export async function best(kind: Kind, files: File[], names: string[], project: string): Promise<{ hit?: Hit; why: string }> {
  const ofType = files.filter((f) => TYPES[kind].includes(extname(f.name).slice(1).toLowerCase()));
  const about = (s: string) => !!project && plain(s).replace(/ /g, "").includes(plain(project).replace(/ /g, ""));
  const wanted = ofType.filter((f) => {
    const n = plain(f.name.replace(/\.[^.]+$/, ""));
    if (kind === "cv") return !NOT_CV.test(n) && (WORD.cv.test(n) || /\.(pdf|docx)$/i.test(f.name) && named(n, names));
    return WORD[kind].test(n) || kind === "demo" && about(n);
  });
  if (!wanted.length) return { why: "Not found" };
  const newest = [...wanted].sort((a, b) => Number(WORD[kind].test(plain(b.name))) - Number(WORD[kind].test(plain(a.name))) || b.mtime - a.mtime);
  type Read = File & { text: string; rank: number };
  const read: Read[] = [];
  let others = 0;
  for (const f of newest.slice(0, kind === "demo" ? 3 : 6)) {
    const text = kind === "demo" ? "" : await textOf(f.path);
    let rank = 0;
    if (kind === "cv") {
      const word = WORD.cv.test(plain(f.name.replace(/\.[^.]+$/, ""))), mine = named(f.name, names);
      // a CV with a name on it that is not the user's is someone else's
      if (names.length && text && !named(text.slice(0, 2500), names) && !mine) { others++; continue; }
      // a paper with the user's name is a CV only if it reads like one
      if (!word && !/\b(experience|education|employment|skills)\b/i.test(text)) continue;
      rank = (word ? 2 : 0) + (names.length && (mine || named(text.slice(0, 2500), names)) ? 1 : 0);
    } else if (kind === "deck") rank = about(f.name) || about(text) ? 2 : 0;
    else if (kind === "portfolio") rank = names.length && (named(f.name, names) || named(text.slice(0, 2500), names)) ? 1 : 0;
    else rank = about(f.name) ? 2 : 0;
    read.push({ ...f, text, rank });
  }
  read.sort((a, b) => b.rank - a.rank || b.mtime - a.mtime);
  const top = read[0];
  if (!top) return { why: others ? "Only one with another name on it" : "Not found" };
  const older = read.find((f) => f !== top && f.mtime < top.mtime && (kind !== "deck" || f.rank === top.rank));
  const note = [`Changed ${ago(top.mtime)}`, older ? `An older one is in ${where(older.path)}` : "", kind === "deck" && project && !top.rank ? `I don't see ${project} in it` : ""].filter(Boolean).join(". ");
  return { why: "", hit: { path: top.path, value: basename(top.path).normalize("NFC"), where: where(top.path), note, text: top.text } };
}

// ---------------------------------------------------------------- the Mac's own file window

const CHOOSE = `function run(a) { const app = Application.currentApplication(); app.includeStandardAdditions = true; app.activate(); try { return app.chooseFile({ withPrompt: a[0], ofType: a.slice(1) }).toString(); } catch (e) { return ''; } }`;
/** The path the user picked, or "" (cancelled). Under a test's or preview's home no real window is put up: the osascript on
 *  the PATH answers. */
export function chooseFile(prompt: string, types: string[]): Promise<string> {
  const bin = process.env.VS_OSASCRIPT ?? (R.realHome() ? "/usr/bin/osascript" : "osascript");
  return new Promise((done) => execFile(bin, ["-l", "JavaScript", "-e", CHOOSE, prompt, ...types], { timeout: 10 * 60_000 }, (e, out) => done(e ? "" : String(out).trim())));
}
