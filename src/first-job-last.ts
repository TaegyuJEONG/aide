// The user's own last request in one project, read from its Claude Code chats: what "Continue a project" begins with. It is a
// fact from the chats (their words, the day they were written), never a guess of what to do next. Read only, on this Mac, and
// only for a folder that is switched on.
import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { found, isOff } from "./claude-projects.js";
import { chatsClosed } from "./user-projects.js";

export type Last = { text: string; day: string };
const READ_MAX = 4_000_000, CHATS_MAX = 12, TEXT_MAX = 400;

const LEAD = String.raw`(?:(?:hey|hi|ok(?:ay)?|so|well|now|next|then|also|and|but|please|just|claude|can you|could you|would you|will you|let'?s|we should|i want you to|i(?:'d| would) like (?:you )?to|i need (?:you )?to|i want to|help me(?: to)?)[\s,:]+)*`;
const DO = "fix|change|add|remove|delete|build|make|create|update|rename|replace|move|write|rewrite|edit|implement|improve|clean|refactor|translate|redesign|style|colou?r|set|put|turn|correct|finish|show|hide|sort|use|try|test|check|speed|split|merge|connect|find out|look into|research|compare";
/** Asked for: a sentence that begins with something to do ("Fix the search", "can you add a filter") ... */
const ASKS = new RegExp(`(?:^|[.!?;\\n]\\s*)${LEAD}(?:${DO})\\b`, "i");
/** ... a wish, something that does not work, or the same in Korean */
const WISH = /\b(?:i (?:want|need)|i(?:'d| would) (?:like|love))\b/i;
const BROKEN = /\b(?:can'?t|cannot|doesn'?t|does not|isn'?t|won'?t|broken|bug|not working|wrong)\b/i;
const KOREAN = /(?:줘|주세요|해봐|하자|고쳐|바꿔|만들어|추가해|지워)[.!?\s]*$/m;
/** An answer to Claude Code, or a word that only steers it: nothing one could carry on with */
const STEERS = /^\W*(?:yes|yeah|yep|no|nope|ok(?:ay)?|sure|thanks?|thank you|good|great|perfect|continue|go on|go ahead|carry on|keep going|stop|undo|revert|keep it|commit|push|send|응|네|아니|좋아|계속)\b.{0,25}$/is;
export const isRequest = (t: string) => t.split(/\s+/).length >= 2 && !STEERS.test(t) && (ASKS.test(t) || WISH.test(t) || BROKEN.test(t) || KOREAN.test(t));

/** What the user typed in one line of a chat, or "": no tool's output, no helper's words, nothing Claude Code or Aide put in */
function typed(r: any): string {
  if (r?.type !== "user" || r.isSidechain || r.isMeta || r.isCompactSummary || r.toolUseResult) return "";
  const c = r.message?.content;
  let t = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x: any) => x?.type === "text").map((x: any) => x.text).join("\n") : "";
  t = t.replace(/<([a-z_-]+)[^>]*>[\s\S]*?<\/\1>/g, " ").split("\n\n[The job in one line")[0].split("\n\n[first-job:")[0].replace(/\[Image[^\]]*\]/g, " ").replace(/```[\s\S]*?(?:```|$)/g, " ").trim();
  return /^(?:Caveat|\[|This session is being|\/)/.test(t) ? "" : t;
}
const cut = (t: string, max: number) => (t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, "")}...`);
const dayOf = (at: unknown) => { const d = new Date(String(at ?? "")); return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** The end of a chat file, whole lines only */
function tail(f: string): string[] {
  const fd = openSync(f, "r");
  try {
    const size = fstatSync(fd).size, len = Math.min(size, READ_MAX), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const l = buf.toString("utf8").split("\n");
    return len < size ? l.slice(1) : l;
  } finally { closeSync(fd); }
}

export function lastAsked(cwd: string, aideHome: string): Last | null {
  if (isOff(cwd) || chatsClosed(cwd)) return null;
  const root = join(homedir(), ".claude", "projects"), files: { f: string; t: number }[] = [];
  for (const slug of found(aideHome).find((p) => p.cwd === cwd)?.slugs ?? []) {
    if (isOff(join(root, slug))) continue;
    try { for (const n of readdirSync(join(root, slug))) if (n.endsWith(".jsonl")) files.push({ f: join(root, slug, n), t: statSync(join(root, slug, n)).mtimeMs }); } catch {}
  }
  let best: { at: number; last: Last } | null = null;
  for (const c of files.sort((a, b) => b.t - a.t).slice(0, CHATS_MAX)) {
    let rows: string[] = [];
    try { rows = tail(c.f); } catch { continue; }
    for (const l of rows) {
      if (!l.includes('"user"')) continue;
      let r: any;
      try { r = JSON.parse(l); } catch { continue; }
      // a chat may have gone on in another folder, or in a part that is switched off
      if (typeof r?.cwd === "string" && ((r.cwd !== cwd && !r.cwd.startsWith(cwd + "/")) || isOff(r.cwd))) continue;
      const at = Date.parse(r?.timestamp) || 0;
      if (best && at < best.at) continue;
      const t = typed(r);
      if (t && isRequest(t)) best = { at, last: { text: cut(t.replace(/\s+/g, " "), TEXT_MAX), day: dayOf(r.timestamp) } };
    }
  }
  return best?.last ?? null;
}

/** How many messages the user typed in this project's Claude Code chats (the newest part of each, a limit on the whole) */
export function asked(cwd: string, aideHome: string): number {
  if (isOff(cwd) || chatsClosed(cwd)) return 0;
  const root = join(homedir(), ".claude", "projects");
  let n = 0, read = 0;
  for (const slug of found(aideHome).find((p) => p.cwd === cwd)?.slugs ?? []) {
    let names: string[] = [];
    try { if (isOff(join(root, slug))) continue; names = readdirSync(join(root, slug)).filter((x) => x.endsWith(".jsonl")); } catch { continue; }
    for (const name of names) {
      if (read > 40_000_000) return n;
      let rows: string[] = [];
      try { rows = tail(join(root, slug, name)); } catch { continue; }
      for (const l of rows) {
        read += l.length;
        if (!l.includes('"user"')) continue;
        let r: any;
        try { r = JSON.parse(l); } catch { continue; }
        if (typeof r?.cwd === "string" && ((r.cwd !== cwd && !r.cwd.startsWith(cwd + "/")) || isOff(r.cwd))) continue;
        if (typed(r)) n++;
      }
    }
  }
  return n;
}

/** How the request is said aloud: its first sentences, without paths. "" when it is not in letters this voice can read. */
export function aloud(text: string): string {
  if ((text.match(/[^\u0000-\u024f\u2000-\u206f]/g) ?? []).length > text.length / 5) return "";
  const t = text.replace(/https?:\/\/\S+/g, "that address").replace(/(?:~|\/[\w.-]+)?(?:\/[\w.-]+)+\/([\w.-]+)/g, "$1").replace(/[`*_#]+/g, "").replace(/\s+/g, " ").trim();
  let out = "";
  for (const s of t.split(/(?<=[.!?])\s+/)) { if (out && (out + s).length > 150) break; out += (out ? " " : "") + s; }
  out = cut(out, 170);
  return /[.!?]$/.test(out) ? out : `${out}.`;
}
