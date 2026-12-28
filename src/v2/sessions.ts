// Where a finished piece of work is kept (design: when a piece of work ends, keep only the journal line and the conversation path; screenshots are deleted).
//   ~/.aide/me/sessions/<MM-DD>-<id8>/main.jsonl            the work session's conversation, photos removed
//                                 /roles/<n>-<who>.jsonl  each role's conversation in that work
// Measured the same day: ~98% of the bytes in Aide's session files were base64 screenshots. And Claude Code deletes its own
// session files after 30 days by default (cleanupPeriodDays), so the journal points here, not into ~/.claude/projects.
import * as P from "../aide-paths.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AIDE_HOME } from "../aide-memory.js";

export const CLAUDE = () => join(homedir(), ".claude", "projects");
export const KEPT = () => P.sessionsDir();
export const PHOTO = "[Screenshot: deleted because the task finished]", FILE = "[File contents: deleted because the task finished]";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export type Part = { id: string; who: string };

/** The session file Claude Code writes for this id (found on disk, not computed). */
export function sessionPath(id: string): string {
  if (!UUID.test(id)) return "";
  try { for (const d of readdirSync(CLAUDE())) { const f = join(CLAUDE(), d, `${id}.jsonl`); if (existsSync(f)) return f; } } catch {}
  return "";
}

// a photo or an attached file sits in the conversation as base64: { type: "image" | "document", source: { type: "base64", data } }
const light = (v: any): any => Array.isArray(v) ? v.map(light)
  : v && typeof v === "object"
    ? (v.type === "image" || (v.source?.type === "base64" && typeof v.source?.data === "string") ? { type: "text", text: v.type === "image" ? PHOTO : FILE }
      : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, light(x)])))
  : v;

/** One session file → its conversation only (what the user, Aide and the tools said), every photo replaced by a note. */
export function slim(file: string): string {
  const out: string[] = [];
  for (const l of readFileSync(file, "utf8").split("\n")) {
    let e: any; try { e = JSON.parse(l); } catch { continue; }
    if (e?.type !== "user" && e?.type !== "assistant") continue; // the rest is Claude Code's bookkeeping (request copies, snapshots)
    delete e.toolUseResult; // Claude Code's second copy of a tool result: the same photos again
    out.push(JSON.stringify(light(e)));
  }
  return out.length ? out.join("\n") + "\n" : "";
}

const safe = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "role";
export function folder(id: string, openedAt: number): string {
  const d = new Date(openedAt);
  return join(KEPT(), `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}-${id.slice(0, 8)}`);
}

/** Write the photo-free copy of a work session and of its roles. Returns the folder, or "" when there is no conversation. */
export function keep(id: string, openedAt: number, parts: Part[]): string {
  const src = sessionPath(id);
  const main = src ? slim(src) : "";
  if (!main) return "";
  const dir = folder(id, openedAt);
  rmSync(join(dir, "roles"), { recursive: true, force: true }); // written twice (at close, and once everything stopped)
  mkdirSync(join(dir, "roles"), { recursive: true });
  writeFileSync(join(dir, "main.jsonl"), main);
  let n = 0;
  const put = (who: string, file: string) => { const t = file ? slim(file) : ""; if (t) writeFileSync(join(dir, "roles", `${++n}-${safe(who)}.jsonl`), t); };
  // roles Claude Code ran as subagents of this session
  const subs = join(src.replace(/\.jsonl$/, ""), "subagents");
  if (existsSync(subs)) for (const f of readdirSync(subs).filter((x) => /^agent-.*\.jsonl$/.test(x)).sort()) {
    let who = "agent"; try { who = JSON.parse(readFileSync(join(subs, f.replace(/\.jsonl$/, ".meta.json")), "utf8")).agentType ?? who; } catch {}
    put(who, join(subs, f));
  }
  // roles Aide ran as sessions of their own during this work
  for (const p of parts) put(p.who, sessionPath(p.id));
  return dir;
}

/** Delete Claude Code's own files of these sessions. Only after keep() wrote the copy. */
export function drop(ids: string[]): number {
  let n = 0;
  for (const id of ids) {
    const f = sessionPath(id);
    if (!f || !f.startsWith(CLAUDE() + "/") || !f.endsWith(`/${id}.jsonl`)) continue;
    rmSync(f, { force: true });
    rmSync(f.replace(/\.jsonl$/, ""), { recursive: true, force: true }); // <id>/subagents, <id>/tool-results
    n++;
  }
  return n;
}

export const size = (p: string): number => { try { const s = statSync(p); return s.isDirectory() ? readdirSync(p).reduce((a, f) => a + size(join(p, f)), 0) : s.size; } catch { return 0; } };
