// What the practice form is filled from: one project's own files, a few facts from its version history (label "git") and the
// user's own typed words in its Claude Code chats.
// Put together by code, with a size limit, and only for a folder that is switched on. Each piece has a label ("README.md",
// "chat 2026-12-02") so that a quote can be checked against the very text that was sent.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { found, isOff } from "./claude-projects.js";
import { gitFacts } from "./first-job-git.js";
import { chatsClosed } from "./user-projects.js";

export type Sources = Map<string, string>;
const FILE_MAX = 8000, FILES_MAX = 40_000, CHATS_MAX = 60_000, MESSAGE_MAX = 700, CHAT_READ_MAX = 4_000_000;
const SECRET = /^(\.env.*|\.npmrc|\.netrc|credentials.*|id_(rsa|ed25519).*|.*\.(pem|p12|key|keychain)|settings\.local\.json)$/i;
const NOT_DIRS = new Set(["node_modules", "dist", "build", "vendor", "venv", "__pycache__", "target", "out", "coverage"]);

/** A file of the project as text, or "": never a secret, never anything a link points to outside the folder. */
function fileText(cwd: string, rel: string): string {
  try {
    const f = join(cwd, rel), real = realpathSync(f);
    if (!real.startsWith(realpathSync(cwd) + sep) || isOff(real) || isOff(f) || SECRET.test(rel.split("/").pop()!) || SECRET.test(real.split("/").pop()!)) return "";
    if (!statSync(real).isFile() || statSync(real).size > 400_000) return "";
    let t = readFileSync(real, "utf8");
    if (t.includes("\0")) return "";
    if (/\.html?$/i.test(rel)) t = t.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n");
    if (/package\.json$/.test(rel)) { const j = JSON.parse(t); t = JSON.stringify({ name: j.name, description: j.description, homepage: j.homepage, author: j.author }, null, 1); }
    return t.trim().slice(0, FILE_MAX);
  } catch { return ""; }
}
const list = (dir: string) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

function files(cwd: string): [string, string][] {
  const want: string[] = [];
  const top = list(cwd), names = top.filter((e) => !e.isDirectory()).map((e) => e.name);
  want.push(...names.filter((n) => /^readme/i.test(n)), ...names.filter((n) => n === "package.json"), ...names.filter((n) => /^index\.html?$/i.test(n)),
    ...names.filter((n) => /\.(md|markdown|txt)$/i.test(n) && !/^readme|^license|^changelog/i.test(n)).slice(0, 6),
    ...["public/index.html", "src/index.html"].filter((n) => existsSync(join(cwd, n))),
    ...list(join(cwd, "docs")).filter((e) => e.isFile() && /\.md$/i.test(e.name)).slice(0, 4).map((e) => `docs/${e.name}`),
    ...names.filter((n) => /\.html?$/i.test(n) && !/^index\./i.test(n)).slice(0, 4));
  // folders that look like a product of their own, so that several products can be told apart
  for (const e of top.filter((x) => x.isDirectory() && !x.name.startsWith(".") && !NOT_DIRS.has(x.name)).slice(0, 30)) {
    for (const n of ["README.md", "package.json"]) if (existsSync(join(cwd, e.name, n))) want.push(`${e.name}/${n}`);
  }
  const out: [string, string][] = [];
  let total = 0;
  for (const rel of [...new Set(want)].slice(0, 30)) {
    if (total >= FILES_MAX) break;
    const t = fileText(cwd, rel).slice(0, FILES_MAX - total);
    if (t) { out.push([rel, t]); total += t.length; }
  }
  return out;
}

/** The last part of a long chat file (the newest words), without reading it whole. */
function tail(f: string): string {
  const fd = openSync(f, "r");
  try {
    const size = fstatSync(fd).size, len = Math.min(size, CHAT_READ_MAX), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally { closeSync(fd); }
}

/** The user's own typed words in this folder's chats (no tool output, nothing Claude wrote), by day, newest kept. */
function chats(cwd: string, aideHome: string): [string, string][] {
  const row = found(aideHome).find((p) => p.cwd === cwd);
  if (!row || isOff(cwd) || chatsClosed(cwd)) return [];
  const root = join(homedir(), ".claude", "projects");
  const all: { f: string; t: number }[] = [];
  for (const slug of row.slugs) {
    if (isOff(join(root, slug))) continue;
    for (const e of list(join(root, slug))) if (e.name.endsWith(".jsonl")) { try { all.push({ f: join(root, slug, e.name), t: statSync(join(root, slug, e.name)).mtimeMs }); } catch {} }
  }
  const rows: { day: string; at: string; text: string }[] = [], seen = new Set<string>();
  let read = 0;
  for (const c of all.sort((a, b) => b.t - a.t)) {
    if (read > 40_000_000) break;
    let body = "";
    try { body = tail(c.f); } catch { continue; }
    read += body.length;
    for (const l of body.split("\n")) {
      if (!l.includes('"user"')) continue;
      let r: any;
      try { r = JSON.parse(l); } catch { continue; }
      if (r?.type !== "user" || r.isSidechain || r.isMeta || r.toolUseResult) continue;
      if (typeof r.cwd === "string" && r.cwd !== cwd && !r.cwd.startsWith(cwd + "/")) continue;
      const c2 = r.message?.content;
      let t = typeof c2 === "string" ? c2 : Array.isArray(c2) ? c2.filter((x: any) => x?.type === "text").map((x: any) => x.text).join(" ") : "";
      t = t.replace(/<([a-z_-]+)[^>]*>[\s\S]*?<\/\1>/g, " ").split("\n\n[The job in one line")[0].split("\n\n[first-job:")[0].replace(/[ \t]+/g, " ").trim().slice(0, MESSAGE_MAX);
      if (t.length < 25 || /^(Caveat|\[Request|This session is being|\[)/.test(t) || seen.has(t)) continue;
      seen.add(t);
      rows.push({ at: String(r.timestamp ?? ""), day: String(r.timestamp ?? "").slice(0, 10) || "undated", text: t });
    }
  }
  rows.sort((a, b) => a.at.localeCompare(b.at));
  const kept: typeof rows = [];
  for (let i = rows.length - 1, size = 0; i >= 0 && size < CHATS_MAX; i--) { size += rows[i].text.length; kept.unshift(rows[i]); }
  const by = new Map<string, string[]>();
  for (const r of kept) by.set(r.day, [...(by.get(r.day) ?? []), r.text]);
  return [...by].map(([day, texts]) => [`chat ${day}`, texts.join("\n")]);
}

/** Everything sent for one project. Empty when the folder is switched off or there is nothing to read. */
export function material(cwd: string, aideHome: string): Sources {
  if (isOff(cwd)) return new Map();
  const own = [...files(cwd), ...chats(cwd, aideHome)];
  // git alone (dates and file names) is not something to fill a form from
  const git = own.length ? gitFacts(cwd) : "";
  return new Map([...own, ...(git ? [["git", git] as [string, string]] : [])]);
}
/** The material as it is put before Claude Code: each piece under its label. A line that looks like a label is defused. */
export const asText = (s: Sources) => [...s].map(([k, v]) => `=== ${k} ===\n${v.replace(/^===/gm, "= =")}`).join("\n\n");
