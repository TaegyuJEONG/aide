// Nothing leaves the Mac without the user's yes (first-version spec 3; 2026-12-16: after "no" and a stray "yes", Aide ran
// a send command on its own and only the QA check stopped it). A PreToolUse rule run by stopguard.mjs, for the main and
// every role: a command that sends is turned down unless code holds a yes for it. Code writes that yes (cc/main.ts) only
// when the user's plain yes, or the box's yes button, answers a send question that is still open. It is used once, and
// the user's next words take it back. It does not depend on the QA record, and no waiver gets past it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const yesFile = () => process.env.AIDE_SEND_YES_FILE ?? fileURLToPath(new URL("../../data/send-yes.json", import.meta.url));
const FRESH_MS = 10 * 60_000;

/** Does the question itself (the last sentence that asks) ask to send something out? */
export function asksToSend(text) {
  const all = String(text ?? "").split(/(?<=[.!?。？])\s+/).filter(Boolean);
  return isSendQuestion(all.filter((x) => /[?？]/.test(x)).at(-1) ?? all.at(-1) ?? "");
}
const isSendQuestion = (text) => /\b(push|pushed|send|sends|sending|deploy|publish|upload|release|pull request|post it)\b|올릴|올려|올리|푸시|보낼|보내|배포|게시/i.test(String(text ?? ""));

export function grant(question, now = Date.now()) {
  const f = yesFile();
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify({ at: now, question: String(question).slice(0, 200) }));
}
export function revoke() { rmSync(yesFile(), { force: true }); }
/** true once for a fresh yes; the yes is gone afterwards */
function take(now = Date.now()) {
  let y = null;
  try { y = JSON.parse(readFileSync(yesFile(), "utf8")); } catch { return false; }
  try { rmSync(yesFile()); } catch { return false; }
  return now - Number(y?.at) >= 0 && now - Number(y.at) < FRESH_MS;
}

// Fail safe: a send command is caught wherever it stands, not only at the start of a command. Wrappers (timeout, nice, env,
// xargs, sudo), "!", if/while, pipes and subshells need no list of their own. A send that is only mentioned (echo "git push")
// is turned down too; only the text of a commit message is left out.
const ANY = String.raw`(?<![\w.-])`;
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s;&|]+)`;
const SENDS = [
  // git, its global options, then the sending verb (or a verb handed over in a variable)
  String.raw`git(?:\s+(?:(?:-[Cc]|--git-dir|--work-tree|--namespace|--exec-path)(?:\s+|=)${VALUE}|(?!-[Cc](?![\w-]))--?[\w-]+(?:=${VALUE})?))*\s+(?:(?:push|send-pack|send-email)(?![\w.-])|["']?\$)`,
  String.raw`git-(?:push|send-pack|send-email)(?![\w.-])`,
  // xargs hands git its verb from the input
  String.raw`xargs\b[^;&|\n]*?(?<![\w.-])git\s*(?=$|[;&|\n)])`,
  String.raw`(?:autopush\.mjs["']?\s+--push|branches\.mjs["']?\s+ship)`,
  String.raw`gh\s+(?:pr\s+(?:create|merge|comment|review)|release\s+create|repo\s+create|issue\s+(?:create|comment)|gist\s+create|api\b[^;&|\n]*(?:-X|--method|-f|-F|--field|--input)\b)`,
  String.raw`(?:npm|pnpm|yarn|bun)\s+publish\b`,
  String.raw`(?:vercel|netlify|wrangler|firebase|flyctl|fly|railway)\b(?=[^;&|\n]*(?:\bdeploy\b|--prod\b|\bpublish\b))`,
  String.raw`supabase\s+(?:functions\s+deploy|db\s+push)`,
  String.raw`(?:scp|sftp)\s`,
  String.raw`rsync\b[^;&|\n]*\s[\w.@-]+:`,
  String.raw`curl\b[^;&|\n]*\s(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--request\s+(?:POST|PUT|PATCH|DELETE)|-d|--data(?:-\w+)?|-F|--form(?:-string)?|-T|--upload-file)(?![\w-])(?![^;&|\n]*\/\/(?:127\.0\.0\.1|localhost)\b)`,
].map((s) => new RegExp(ANY + s));

// A commit message is words, not a command: 'git commit -m "block git push"' sends nothing. A message the shell would run
// something in ($( ) or backticks inside double quotes) stays in, except the usual $(cat <<'EOF' … EOF).
const COMMITS = String.raw`(?:(?<![\w.-])git\b(?:[^;&|\n"']|"[^"\n]*"|'[^'\n]*')*?(?<![\w.-])(?:commit|tag|merge)(?![\w.-])|commit-mine\.mjs["']?)`;
const MESSAGE = new RegExp(String.raw`(${COMMITS}(?:[^;&|\n"']|"(?:\\[\s\S]|[^"\\])*"|'[^']*')*?\s(?:-[a-zA-Z]*m|--message|--no-qa)(?:\s+|=)?)`
  + String.raw`(?:"\$\(cat <<-?\s*(["'])(\w+)\2\n[\s\S]*?\n[ \t]*\3[ \t]*\n\s*\)"|'[^']+'|"(?:\\[\s\S]|\$(?!\()|[^"\\$\u0060])+")`, "g");
function noMessages(text) {
  let t = String(text).replace(/\\\n/g, " ");
  for (let was = ""; was !== t;) { was = t; t = t.replace(MESSAGE, "$1\"\""); }
  return t;
}
function bare(text) {
  const t = noMessages(text);
  // "git" 'push' and g\it are the same words to the shell
  return t.replace(/(["'])([\w./-]+)\1/g, "$2").replace(/\\(?=[a-zA-Z])/g, "");
}
export const sends = (text, cwd) => { const t = bare(text); return SENDS.some((re) => re.test(t)) || aliasSends(noMessages(text), cwd); };

// git aliases (2026-12-17: `git -c alias.p=push p origin main` passed): the verb after git may be another name for push,
// given on the command line (-c alias.x=…, git config alias.x …) or kept in a git config. Asked of git itself.
const SEND_VERB = /(?<![\w.-])(?:push|send-pack|send-email)(?![\w.-])/;
/** the shell's words, one list per command (split at ; & | newline and brackets); quotes are taken off */
function commands(text) {
  const out = [[]];
  let word = null;
  const end = () => { if (word !== null) out.at(-1).push(word); word = null; };
  const t = String(text).replace(/\\\n/g, " ");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "'") { const j = t.indexOf("'", i + 1); word = (word ?? "") + t.slice(i + 1, j < 0 ? t.length : j); i = j < 0 ? t.length : j; }
    else if (c === '"') { word ??= ""; for (i++; i < t.length && t[i] !== '"'; i++) { if (t[i] === "\\" && /["\\$`]/.test(t[i + 1] ?? "")) i++; word += t[i]; } }
    else if (c === "\\") word = (word ?? "") + (t[++i] ?? "");
    else if (/[;&|\n()`]/.test(c)) { end(); out.push([]); }
    else if (/\s/.test(c)) end();
    else word = (word ?? "") + c;
  }
  end();
  return out.filter((w) => w.length);
}
const expand = (p, cwd) => resolve(cwd, String(p).replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, process.env.HOME ?? "~"));
function configAlias(name, dirs, cwd) {
  const r = spawnSync("git", [...dirs, "config", "--get", `alias.${name}`], { cwd: existsSync(cwd) ? cwd : process.cwd(), encoding: "utf8", timeout: 5000 });
  return r.status === 0 ? r.stdout.trim() : "";
}
function aliasSends(text, cwd = process.cwd(), inline = new Map(), depth = 0) {
  if (depth > 5) return true; // an alias that goes round in circles: not worth a guess
  let here = cwd;
  const list = commands(text);
  // names this same command defines: git config alias.p push && git p
  for (const w of list) {
    const c = w.indexOf("config");
    if (c < 0) continue;
    const k = w.findIndex((x, i) => i > c && /^alias\./i.test(x));
    if (k > 0 && w[k + 1] !== undefined) inline.set(w[k].slice(6).toLowerCase(), w[k + 1]);
  }
  for (const w of list) {
    if (w[0] === "cd" && w[1]) { here = expand(w[1], here); continue; }
    // a command handed to a shell as one word: sh -c '…'
    if (w.some((x) => /\s/.test(x) && /\bgit\b/.test(x) && x !== text && aliasSends(x, here, new Map(inline), depth + 1))) return true;
    for (let i = 0; i < w.length; i++) {
      if (!/(^|\/)git$/.test(w[i])) continue;
      const names = new Map(inline), dirs = [];
      // the same settings handed over in the environment
      for (const x of w.slice(0, i)) if (/^GIT_CONFIG_(PARAMETERS|KEY_\d+)=.*alias\./i.test(x) && SEND_VERB.test(text)) return true;
      let j = i + 1, dir = here;
      for (; j < w.length && w[j].startsWith("-"); j++) {
        const [flag, ...rest] = w[j].split("=");
        const taken = () => (rest.length ? rest.join("=") : w[++j] ?? "");
        if (flag === "-C") dir = expand(taken(), dir);
        else if (flag === "-c") { const m = /^alias\.([^=]+)=([\s\S]*)$/i.exec(taken()); if (m) names.set(m[1].toLowerCase(), m[2]); }
        else if (flag === "--config-env") { const m = /^alias\.([^=]+)=/i.exec(taken()); if (m) names.set(m[1].toLowerCase(), "$"); } // the value is not in sight
        else if (flag === "--git-dir" || flag === "--work-tree") dirs.push(`${flag}=${expand(taken(), dir)}`);
      }
      const verb = w[j];
      if (!verb || !/^[\w-]+$/.test(verb)) continue;
      const value = names.get(verb.toLowerCase()) ?? configAlias(verb, dirs, dir);
      if (!value) continue;
      const line = value.startsWith("!") ? value.slice(1) : `git ${value}`;
      const t = bare(line);
      if (value === "$" || /^\s*\$/.test(value) || (value.startsWith("!") && SEND_VERB.test(t)) || SENDS.some((re) => re.test(t)) || aliasSends(line, dir, names, depth + 1)) return true;
    }
  }
  return false;
}

const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });

/** The decision for one hook input, or null. texts(command, cwd): the command plus the shell scripts it runs. */
export function sendGate(input, texts = (c) => [c]) {
  const ti = input?.tool_input ?? {};
  const command = String(ti.command ?? ti.script ?? "");
  if (!command) return null;
  if (/send-yes\.json/.test(command) && /(>|\btee\b|\bcp\b|\bmv\b|\brm\b|\bln\b|writeFile|open\()/.test(command))
    return deny("Aide: only Aide's own code records the user's yes. Do not write or change that file.");
  const all = ti.command ? texts(command, String(input.cwd ?? process.cwd())) : [command];
  if (!all.some((t) => sends(t, String(input.cwd ?? process.cwd())))) return null;
  if (take()) return null;
  return deny("Aide: nothing leaves this Mac without the user's yes, and there is no yes for this command. Do not try another way "
    + "and do not offer to skip any check. " + (input.agent_id
      ? "End your report with one short question that says what would be sent and where, using the word send or push; the command runs only after the user's plain yes."
      : "Ask the user one short question that says what would be sent and where, using the word send or push, and end your turn. Run it only after their plain yes to that question."));
}
export const isYesFileEdit = (input) => /(^|\/)send-yes\.json$/.test(String(input?.tool_input?.file_path ?? ""));
