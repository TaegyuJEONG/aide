// PreToolUse hook (stopguard.ts, 2026-12-09): nobody, main or role, searches the whole Mac or the home folder.
// Once the main ran `find / -name <something>` from its shell; walking / reached ~/Documents and macOS
// showed "“node” would like to access files in your Documents folder" on the user's screen (node = the coworker, the process
// macOS holds responsible for everything under it). The rule was only in the prompt (에이드 공통 규칙 "홈 폴더나 컴퓨터 전체를
// find, Glob, Grep으로 뒤지지 마"); this holds it in code.
// What counts: a recursive walk (find, grep -r, rg, ag, ack, fd, du, tree, ls -R; the Grep and Glob tools) whose root is /, /Users,
// /Volumes, the home folder, ~/Library itself, or a folder macOS guards (Documents, Desktop, Downloads, Pictures, Music, Movies,
// iCloud Drive) or anything inside those. Reading one file (Read, cat) and a walk inside a repo stay allowed.
// Turned down, not forbidden (same day, 2nd version): the message tells the main to ask the user (what for, which folder, read only)
// and, on the user's yes, to run widegrant.mjs allow <folder>: 10 minutes, 5 walks, that folder, that asker. See widegrant.mjs.
// stdin: Claude Code's hook input. Prints a deny decision or nothing. Any error: no decision.
import { startedDirectly } from "./is-main.mjs";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { noteAsk, passes, SCRIPT as GRANT_SCRIPT, GRANT_MS, GRANT_USES } from "./widegrant.mjs";

const GUARDED = ["Documents", "Desktop", "Downloads", "Pictures", "Music", "Movies", "Library/Mobile Documents"];

/** is a walk from this folder one that reaches the whole Mac, the home folder, or a folder macOS guards? */
export function isWide(p, home = homedir()) {
  const d = resolve(p).replace(/\/+$/, "") || "/";
  if (["/", "/Users", "/Volumes", "/System/Volumes/Data", "/System/Volumes/Data/Users", home, `${home}/Library`].includes(d)) return true;
  return GUARDED.some((g) => d === `${home}/${g}` || d.startsWith(`${home}/${g}/`));
}

/** a path word as the shell would see it: ~ and $HOME opened, made absolute, cut before the first glob */
export function pathOf(w, cwd, home = homedir()) {
  let s = String(w).replace(/^~(?=\/|$)/, home).replace(/^\$\{?HOME\}?(?=\/|$)/, home);
  const g = s.search(/[*?[{]/);
  if (g >= 0) s = s.slice(0, g).replace(/[^/]*$/, "") || ".";
  return resolve(cwd, s || ".");
}

/** words of a shell fragment, quotes taken off */
function words(s) {
  const out = []; let cur = "", q = "";
  for (const ch of s) {
    if (q) { if (ch === q) q = ""; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (/\s/.test(ch)) { if (cur) out.push(cur), (cur = ""); continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const PREFIX = /^(sudo|exec|nohup|command|env|xargs|time|nice|caffeinate)$/;
const GREPS = /^(grep|egrep|fgrep|ggrep|rg|ag|ack|fd|fdfind)$/;

/** the folder a shell command walks too widely, or "" */
export function wideInShell(command, cwd, home = homedir()) {
  let here = cwd;
  for (const seg of String(command).split(/\$\(|[;&|\n`()]/)) {
    let w = words(seg.trim());
    while (w.length && (/^[A-Za-z_]\w*=/.test(w[0]) || PREFIX.test(w[0]) || (w[0].startsWith("-") && w.length > 1))) w = w.slice(1);
    if (w[0] === "timeout" || w[0] === "gtimeout") w = w.slice(2);
    if (!w.length) continue;
    const verb = basename(w[0]), args = w.slice(1);
    if (verb === "cd") { here = pathOf(args[0] ?? home, here, home); continue; }
    let roots = null;
    if (verb === "find") {
      roots = [];
      for (const a of args) { if (/^[-(!]/.test(a)) break; roots.push(a); }
    } else if (GREPS.test(verb)) {
      const recursive = /^(rg|ag|ack|fd|fdfind)$/.test(verb) || args.some((a) => /^-[a-zA-Z]*[rR]/.test(a) || /^--(dereference-)?recursive$/.test(a));
      if (!recursive) continue;
      const given = args.some((a) => /^(-e|-f|--regexp|--file)$/.test(a) || /^--(regexp|file)=/.test(a));
      const plain = args.filter((a) => !a.startsWith("-"));
      roots = given ? plain : plain.slice(1);
    } else if (verb === "du" || verb === "tree" || (verb === "ls" && args.some((a) => /^-[a-zA-Z]*R/.test(a)))) {
      roots = args.filter((a) => !a.startsWith("-"));
    } else continue;
    if (!roots.length) roots = ["."];
    for (const r of roots) { const p = pathOf(r, here, home); if (isWide(p, home)) return p; }
  }
  return "";
}

const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
const say = (p, home) => (p === home ? "~ (홈 폴더 전체)" : p === "/" ? "/ (컴퓨터 전체)" : p.replace(home, "~"));

/** a role reaching for the user's yes: the grant files (wide-ok; mem-ok = the asks before remember, memask.mjs), the command that
 *  writes them, or the history the yes is checked against */
export function touchesGrant(tool, ti) {
  const text = String(ti?.command ?? ti?.script ?? "");
  if (tool === "Bash" || /mac_script$/.test(tool)) {
    if (/\/work\/(wide|mem)-ok\b|(wide|mem)-ok\/|widegrant\.mjs["']?\s+allow/.test(text)) return true;
    return /history\.jsonl/.test(text) && /(>|\btee\b|\bsed\s+-i|\bmv\b|\bcp\b|\btruncate\b|open\(|writeFile|appendFile|\bdd\b)/.test(text);
  }
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return /\/work\/(wide|mem)-ok\/|(^|\/)history\.jsonl$/.test(String(ti?.file_path ?? ti?.notebook_path ?? ""));
  return false;
}

/** the decision for one hook input, or null. o: home, dir (grant files), history, now (tests) */
export function decide(input, o = {}) {
  const home = o.home ?? homedir();
  const tool = String(input?.tool_name ?? ""), ti = input?.tool_input ?? {}, cwd = String(input?.cwd ?? process.cwd());
  const who = input?.agent_id ? String(input.agent_id) : "main";
  if (input?.agent_id && touchesGrant(tool, ti)) {
    return deny("Aide: 넓은 폴더 찾기와 기억 저장의 허락은 사용자의 말에서만 와요. 역할은 허락 기록과 그 명령, 대화 기록 파일을 쓰지 못해요. 허락이 필요하면 사용자에게 묻는 말을 끝 보고에 적고 끝내.");
  }
  let p = "";
  if (tool === "Bash") p = wideInShell(String(ti.command ?? ""), cwd, home);
  else if (tool === "Grep" || tool === "Glob") {
    const roots = [ti.path ? pathOf(ti.path, cwd, home) : cwd];
    if (tool === "Glob" && /^(\/|~|\$HOME)/.test(String(ti.pattern ?? ""))) roots.push(pathOf(ti.pattern, cwd, home));
    p = roots.find((r) => isWide(r, home)) ?? "";
  }
  if (!p) return null;
  if (passes(p, who, o)) return null; // the user said yes to this folder for this asker (widegrant.mjs)
  noteAsk(p, who, o);
  const shown = say(p, home), min = Math.round(GRANT_MS / 60_000);
  return deny(`Aide: ${shown}를 통째로 뒤지면 macOS가 문서·데스크톱·사진 같은 폴더의 허가 창을 사용자 화면에 띄울 수 있어요 (2026-12-09 find /). 사용자에게 먼저 물어봐야 해요. `
    + `물을 때 한 문장에 (1) 무엇을 찾으려고 하는지 (왜 필요한지), (2) 정확히 어느 폴더(${shown})를 훑는지, (3) 읽기만 하고 아무것도 바꾸지 않는다는 것, 그리고 macOS 허가 창이 뜰 수 있다는 것을 넣어 `
    + `(예: "<찾는 것>을 찾으려고 ${shown} 안을 통째로 읽어서 훑어도 될까요? 읽기만 하고 바꾸지 않아요. 맥이 접근 허가 창을 띄울 수 있어요."). `
    + (input?.agent_id
      ? `너는 역할이니 직접 묻지 말고 이 물음을 끝 보고에 적고 끝내 (메인이 사용자에게 묻고, 허락하면 너를 이어서 시킨다). 허락을 네가 적을 수는 없어. `
      : `사용자가 허락한다고 말하면(그 말을 들은 뒤에만) 바로 이 명령으로 허락을 적어: node ${GRANT_SCRIPT} allow ${p} . `)
    + `허락은 그 폴더, 지금 막힌 쪽만, ${min}분 안 ${GRANT_USES}번까지예요. 저장소, ~/.aide, 지시나 도구가 준 폴더 안에서 찾을 수 있으면 묻지 말고 거기서 찾아.`
    + (input?.agent_id ? "" : ` (역할이 막힌 거라면 메인이 사용자 '네'를 들은 뒤 같은 명령으로 그 폴더를 허락하면 그 역할의 다음 시도가 통과해요.)`));
}

if (startedDirectly(import.meta.url)) {
  try { const d = decide(JSON.parse(readFileSync(0, "utf8") || "{}")); if (d) process.stdout.write(JSON.stringify(d)); } catch {}
}
