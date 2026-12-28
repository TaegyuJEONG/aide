// Screen photos out of Aide's Claude Code session files (design: photos pile up, so clear them automatically).
// Every utterance sends the screen as a base64 picture in the user message, and Claude Code writes it to the session file twice
// (the message line and its api-request-blob copy). Measured that day: the open main was 236 MB, 221 MB of it 463 photos.
// The photo cannot stay out of the file (the model sees what the file keeps), so the file is lightened afterwards: every photo
// becomes a short note, every line stays (uuid, parent, order, Claude Code's bookkeeping), so --resume, compaction and the
// running process go on. Tested on copies before use (docs/spec/memory.md, "세션 사진" (session photos)).
//
// Only sessions Aide opened (their lines carry "entrypoint":"aide", set by CLAUDE_CODE_ENTRYPOINT): the user's own Claude Code
// sessions (claude-desktop, cli) are never touched. Off until the user says yes (config/settings.json clearSessionPhotos: 1).
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { appendFile, open, rename, rm, stat, writeFile, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const NOTE = "[Screenshot: removed to save space]", FILE_NOTE = "[Attached file: removed to save space]";
const PROJECTS = () => join(homedir(), ".claude", "projects");
const SETTINGS = () => resolve("config/settings.json");

/** The user's yes (2026-12-07): read from the file every time, so saying yes in Command Center needs no restart. */
export function on(): boolean {
  try { return Number(JSON.parse(readFileSync(SETTINGS(), "utf8")).clearSessionPhotos) === 1; } catch { return false; }
}

// a photo or attached file: { type: "image" | "document", source: { type: "base64", data } }. A Read of a png also keeps a
// second copy in toolUseResult.file.base64 (for the terminal's display only).
const light = (v: any): [any, number] => {
  if (Array.isArray(v)) { let n = 0; const a = v.map((x) => { const [y, k] = light(x); n += k; return y; }); return [n ? a : v, n]; }
  if (!v || typeof v !== "object") return [v, 0];
  if (v.source?.type === "base64" && typeof v.source.data === "string" && v.source.data.length > 200) return [{ type: "text", text: v.type === "image" ? NOTE : FILE_NOTE }, 1];
  if (typeof v.base64 === "string" && v.base64.length > 200) return [{ ...v, base64: "" }, 1];
  let n = 0; const o: any = {};
  for (const [k, x] of Object.entries(v)) { const [y, c] = light(x); o[k] = y; n += c; }
  return [n ? o : v, n];
};

/** One line → the same line without its photos, or null when it has none (that line is copied byte for byte). */
export function lightLine(line: string): { line: string; photos: number } | null {
  if (!line.includes('"base64"')) return null;
  let e: any; try { e = JSON.parse(line); } catch { return null; }
  const [o, n] = light(e);
  return n ? { line: JSON.stringify(o), photos: n } : null;
}

/** Whole lines of a buffer, lightened. The bytes after the last newline (a line still being written) are left for later.
 *  Async: it yields after each photo line, so Aide's voice and box go on while a big file is done (a 236 MB main has ~900). */
async function pass(buf: Buffer): Promise<{ out: Buffer; used: number; photos: number }> {
  const parts: Buffer[] = []; let at = 0, photos = 0;
  for (;;) {
    const nl = buf.indexOf(10, at);
    if (nl < 0) break;
    const raw = buf.subarray(at, nl);
    const l = raw.length > 300 ? lightLine(raw.toString("utf8")) : null;
    if (l) { parts.push(Buffer.from(l.line + "\n", "utf8")); photos += l.photos; await new Promise((r) => setImmediate(r)); }
    else parts.push(buf.subarray(at, nl + 1));
    at = nl + 1;
  }
  return { out: Buffer.concat(parts), used: at, photos };
}

const readFrom = async (fh: FileHandle, from: number, to: number): Promise<Buffer> => {
  const b = Buffer.alloc(Math.max(0, to - from)); let got = 0;
  while (got < b.length) { const { bytesRead } = await fh.read(b, got, b.length - got, from + got); if (!bytesRead) break; got += bytesRead; }
  return b.subarray(0, got);
};

/**
 * Lighten one session file in place. Claude Code appends to the file by its path (no file left open between entries: lsof on a
 * running process, 2026-12-07), so the new file is put in place by rename; a line written meanwhile is caught: the old file is
 * still open here, and whatever it grew by after the copy is appended to the new one (checked again a moment later). Tested
 * the same day on copies: lightened while idle and in the middle of a turn, the turn's lines landed in the new file, every
 * parent uuid was there, and --resume and /compact worked (a real 105 MB main → 6.4 MB, resumed and remembered its last ask).
 */
export async function lighten(file: string): Promise<{ before: number; after: number; photos: number }> {
  const fh = await open(file, "r");
  try {
    const before = (await fh.stat()).size;
    const first = await pass(await readFrom(fh, 0, before));
    if (!first.photos) return { before, after: before, photos: 0 };
    let used = first.used, photos = first.photos;
    const tmp = join(dirname(file), `.${basename(file)}.light-${process.pid}`);
    await writeFile(tmp, first.out, { mode: 0o600 });
    const catchUp = async (target: string) => { // what the old file got after the copy (whole lines; a partial one at the end)
      const now = (await fh.stat()).size;
      if (now <= used) return;
      const p = await pass(await readFrom(fh, used, now));
      if (p.used) { await appendFile(target, p.out); used += p.used; photos += p.photos; }
    };
    await catchUp(tmp);
    // the same file still there (not replaced or deleted while we read): otherwise leave it
    let ino = -1; try { ino = (await stat(file)).ino; } catch {}
    if (ino !== (await fh.stat()).ino) { await rm(tmp, { force: true }); return { before, after: before, photos: 0 }; }
    await catchUp(tmp);
    await rename(tmp, file);
    for (const ms of [300, 1500]) { await new Promise((r) => setTimeout(r, ms)); await catchUp(file); }
    // a partial last line in the old file: copy the rest as it is (it is whole by now)
    const end = (await fh.stat()).size;
    if (end > used) await appendFile(file, await readFrom(fh, used, end));
    return { before, after: (await stat(file)).size, photos };
  } finally { await fh.close(); }
}

/** Was this session file written by Claude Code under Aide (CLAUDE_CODE_ENTRYPOINT=aide)? Read from its first lines. */
export function isAide(file: string): boolean {
  let fd = -1;
  try {
    fd = openSync(file, "r");
    const b = Buffer.alloc(Math.min(fstatSync(fd).size, 2_000_000));
    const head = b.subarray(0, readSync(fd, b, 0, b.length, 0)).toString("utf8");
    const m = head.match(/"entrypoint":"([^"]*)"/);
    return m?.[1] === "aide";
  } catch { return false; } finally { if (fd >= 0) closeSync(fd); }
}

/** A session's main file and its roles' files (subagents), Aide's only. */
export function filesOf(main: string): string[] {
  if (!existsSync(main) || !isAide(main)) return [];
  const subs = join(main.replace(/\.jsonl$/, ""), "subagents");
  let roles: string[] = [];
  try { roles = readdirSync(subs).filter((f) => /^agent-.*\.jsonl$/.test(f)).map((f) => join(subs, f)); } catch {}
  return [main, ...roles];
}

/** Every Aide session file under ~/.claude/projects (main files and their roles). */
export function allAide(): string[] {
  const out: string[] = [];
  let dirs: string[] = [];
  try { dirs = readdirSync(PROJECTS()); } catch { return out; }
  for (const d of dirs) {
    let fs: string[] = [];
    try { fs = readdirSync(join(PROJECTS(), d)).filter((f) => /^[0-9a-f-]{36}\.jsonl$/.test(f)); } catch { continue; }
    for (const f of fs) out.push(...filesOf(join(PROJECTS(), d, f)));
  }
  return out;
}

// file → its size when last lightened here: a file that has not changed since is not read again
const seen = new Map<string, number>();
let chain: Promise<unknown> = Promise.resolve(), swept = false;

/** Lighten these files (only when the switch is on). One at a time, after any run still going; a file that fails is left as it was. */
export function clear(files: string[], log?: (s: string) => void): Promise<{ before: number; after: number; photos: number }> {
  const run = async () => {
    const sum = { before: 0, after: 0, photos: 0 };
    if (!on()) return sum;
    for (const f of files) {
      try {
        const size = statSync(f).size;
        if (seen.get(f) === size) continue;
        const r = await lighten(f);
        seen.set(f, r.after);
        sum.before += r.before; sum.after += r.after; sum.photos += r.photos;
      } catch (e: any) { log?.(`  (failed to clear session photos: ${basename(f)} ${e?.message ?? e})`); }
    }
    if (sum.photos) log?.(`  (cleared session photos: ${sum.photos} photos · ${(sum.before / 1e6).toFixed(1)}MB → ${(sum.after / 1e6).toFixed(1)}MB)`);
    return sum;
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

/** Resolves when no lightening is going on: before a session's files are moved or deleted (a rename would bring one back). */
export const idle = (): Promise<unknown> => chain;

/** After a turn of an Aide session (and when it is opened again): its main file and its roles' files. The first time the
 *  switch is found on in this process, every other Aide session left on disk goes too (the ones from before the yes). */
export function afterTurn(sessionFile: string, log?: (s: string) => void): void {
  if (!sessionFile || !on()) return;
  void clear(filesOf(sessionFile), log);
  if (!swept) { swept = true; void clear(allAide().filter((f) => !f.startsWith(sessionFile.replace(/\.jsonl$/, ""))), log); }
}
