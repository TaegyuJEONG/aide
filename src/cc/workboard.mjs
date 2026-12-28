// Work board (2026-12-08, D56): a board where handed-off work turns into cards by itself and the entanglements show. The first screen of the command center draws this.
// User's decision: a board nobody manages by hand. Work asked for by voice becomes a card, entangled work waits, and progress shows in real time.
// Measured basis: past work records. Most of the mixed-up cases were lines that already finished work had left uncommitted
// overlapping with work that came later, and the coder also edits through the shell, so conversation records alone miss things. So the fact of entanglement is read from the repository's current state
// (git status), and who made the edit is attached from the records (Edit/Write, shell write commands).
//
// Reads (never writes): AIDE_HOME/tasks.jsonl (handed-off tasks), the roles' conversation files, the project's repository (git), conversations of other Claude windows on the same repository.
// Writes: only under AIDE_HOME/work/board/. notes.jsonl (said, plan, touched, waiting, check), scan.json (cache of how far each conversation file has been read).
//
//   node workboard.mjs json                       one sheet of the board (command center /api/work-board)
//   node workboard.mjs prompt [--role aide:coder] text to put on top of a role's instructions (used by background.mjs)
//   node workboard.mjs plan --task ID --plan "…" --done "…" [--done "…"] --files "a, b" [--step "…" ×3~8 --role aide:coder]
//                                                 plan before the first edit (the hook asks for it). With --step, the step record (steps.mjs) is written too
//   node workboard.mjs wait --task ID --on OTHER [--max 100]                               wait for the entangled task to finish
//   node workboard.mjs done --task ID --check "criterion: what it was checked with"         one line confirming a done criterion
//   node workboard.mjs turn [--say]               needs checking (the number on the box, text to read aloud)
//   node workboard.mjs seen --task ID [--how 답]   the user skipped or checked it on the board: remove it from needs checking
//   node workboard.mjs --hook                     hook before a role's Edit/Write (stopguard.ts writeStopGuard)
//   node workboard.mjs --stop                     hook when a role finishes: for files left uncommitted, the Coder commits them or ends with a question
import { startedDirectly } from "./is-main.mjs";
import { execFileSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { branchTrees, treeOf } from "./branches.mjs";
import { gate, progress, progressLine, setSteps, MIN_STEPS, MAX_STEPS } from "./steps.mjs";
import { isChoice } from "../choice.mjs";
import { L } from "../lang.mjs";

export const SCRIPT = fileURLToPath(import.meta.url);
export const aideHome = (env = process.env) => resolve(String(env.AIDE_HOME || join(homedir(), ".aide")).replace(/^~(?=\/|$)/, homedir()));
const boardDir = (h) => join(h, "work", "board");
const HOUR = 3600_000;
/** Tasks that go on the board: those from the last 36 hours, or from within 7 days that still have uncommitted lines */
const WINDOW_MS = 36 * HOUR, TAIL_MS = 7 * 24 * HOUR;
/** In progress, but if the role's conversation file is quiet for this long it is 'stalled' (values measured 2026-12-09: across 188 finished tasks, the longest quiet spell while working had
 *  a median of 0.3 min, 99% at 9.7 min, and a maximum of 9.9 min). This also decides whether another Claude window is 'editing right now'. */
export const STALL_MS = 10 * 60_000;
const QUIET_MS = STALL_MS;
/** The limit for considering that a shell command created a new file: the longest time a foreground command runs (10 minutes) */
const MADE_WITHIN_MS = 10 * 60_000;
/** A question waiting for an answer stays under 'needs checking' this long. Records of 2026-12-09: with 7 days there were 32, and most of the 30 that were over a day old had
 *  work continued later in the same session (work handed off as the answer to the question). Answer records (reply) start on 12-07, so earlier questions are not closed even if answered. */
const ASK_MS = 24 * HOUR;
/** Runtime files: not code (records, caches, Mac folder metadata) */
const NOISE = /(^|\/)\.DS_Store$|\.log$|^data\/|(^|\/)__pycache__\/|\.pyc$/;
/** Document and mockup files: no plan is asked for. They do count for entanglement lines (2026-12-09, previously they were left out). */
const DOC = /^docs\/|\.md$/;
/** Code files that a plan is asked for */
const CODE = /\.(m?[jt]sx?|py|swift|html|css|json|sh|plist|toml|ya?ml)$/;

// ── Plain names and areas ─────────────────────────────────────────────────────────────────────────────
// The label on a line is not a file path but plain words (users are assumed to include non-developers). If there is none, the file name.
const NAMES = [
  [/^cc\/app\.html$/, "Command Center screen"], [/^cc\/server\.py$/, "Command Center server"], [/^cc\/(memmap|memview|memcheck)\.py$/, "Memory map"],
  [/^services\/[^/]+\/service\.json$/, "Screen menu"], [/^cc\/aide\.py$/, "Aide panel in Command Center"],
  [/^src\/cc\/main\.ts$/, "Main brain"], [/^src\/cc\/prompts\.ts$/, "Instructions"], [/^src\/coworker\.ts$/, "Aide core"],
  [/^src\/press-watch\.ts$/, "Press detection"], [/MicLine\.swift$/, "Microphone"], [/^helper\/Sources\/fnhelper\/Look\.swift$/, "Box appearance"],
  [/^helper\//, "Box app"], [/^src\/essay-bar\.ts$/, "서술형 버튼 줄"], [/^src\/essay-grounds\.ts$/, "서술형 근거"],
  [/^src\/inbox\.ts$/, "끝난 일 대기함"], [/^src\/v2\/(ab\.ts|cdpmux\.mjs|bin\/ab)$/, "브라우저 손"], [/^src\/speech-plan\.ts$/, "말 쪼개기"],
  [/^src\/voice\.ts$/, "목소리"], [/^tts\//, "목소리 합성"], [/^src\/stt\.ts$/, "받아쓰기"], [/^src\/cc\/workboard\.mjs$/, "작업 보드"],
  [/^src\/cc\/(stopguard|background|guard|sidedoor)\.(mjs|ts)$/, "안전 훅"], [/^src\/cc\/sent\.ts$/, "보냄 판정"],
  [/^src\/asks\.ts$/, "물음과 답"], [/^src\/show\.ts$/, "둘러보기"], [/^src\/tour\//, "둘러보기"], [/^src\/restart\.ts$/, "다시 켜기"],
  [/^docs\/spec\//, "스펙 문서"], [/^scripts\/test-/, "시험"],
];
const NAMES_EN = {
  "커맨드 센터 화면": "Command Center screen", "커맨드 센터 서버": "Command Center server", "기억 지도": "memory map", "화면 메뉴": "screen menu",
  "커맨드 센터의 에이드 칸": "Aide tab of Command Center", "메인 두뇌": "main brain", "지시문": "instructions", "에이드 본체": "Aide core",
  "누름 감지": "key press watch", "마이크": "microphone", "상자 모양": "box look", "상자 앱": "box app", "서술형 버튼 줄": "essay button bar",
  "서술형 근거": "essay sources", "끝난 일 대기함": "finished-work inbox", "브라우저 손": "browser hand", "말 쪼개기": "speech splitting",
  "목소리": "voice", "목소리 합성": "voice synthesis", "받아쓰기": "dictation", "작업 보드": "work board", "안전 훅": "safety hooks",
  "보냄 판정": "sent check", "물음과 답": "questions and answers", "둘러보기": "tour", "다시 켜기": "restart", "스펙 문서": "spec docs", "시험": "tests",
};
export function plainName(rel) {
  for (const [rx, n] of NAMES) if (rx.test(rel)) return L(n, NAMES_EN[n] ?? basename(rel).replace(/\.[^.]+$/, ""));
  return basename(rel).replace(/\.[^.]+$/, "");
}
// Horizontal row = area (voice, box, memory, filling …). By file first; if there is none, by words in what was said and the description.
const AREA_BY_FILE = [
  [/^helper\//, "상자"],
  [/^src\/(voice|stt|speech|speech-plan|press-watch|cut-speech|recorder|short-reply)\.ts$|^tts\//, "음성"],
  [/^src\/(aide-memory|memory|memory-gate|aide-paths|continuity|profile)\.ts$|^src\/cc\/(loaded|packfolder)\.ts$|^cc\/(memmap|memview|memcheck)\.py$/, "기억"],
  [/^src\/(essay-bar|essay-grounds|apply-[\w-]+|prefill|greenhouse|sapsf|applied)\.ts$|^src\/v2\/|^src\/cc\/(apply|sent|writing-material|salary|company|judge)\.ts$|^fill\//, "채우기"],
  [/^cc\/|^services\//, "커맨드 센터"],
  [/^src\/|^scripts\//, "두뇌"],
];
const AREA_BY_WORDS = [
  [/목소리|음성|받아쓰|마이크|소리|말하기|읽어\s*주|TTS|STT/i, "음성"], [/상자|헬퍼|동그라미|자막/, "상자"],
  [/기억|메모리|일지/, "기억"], [/지원서|채우|폼|이력서|서술형|자기소개/, "채우기"], [/커맨드\s*센터|보드|화면|시안|디자인/, "커맨드 센터"],
];
const AREA_EN = { 상자: "box", 음성: "voice", 기억: "memory", 채우기: "forms", "커맨드 센터": "Command Center", 두뇌: "brain" };
const areaName = (a) => L(a, AREA_EN[a] ?? a);
export function areaOfFile(rel) { for (const [rx, a] of AREA_BY_FILE) if (rx.test(rel)) return areaName(a); return ""; }
export function areaOfWords(s) { for (const [rx, a] of AREA_BY_WORDS) if (rx.test(String(s ?? ""))) return areaName(a); return ""; }

// ── Small tools ──────────────────────────────────────────────────────────────────────────────────
const readJson = (p, d) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return d; } };
const git = (repo, args, timeout = 8000) => { try { return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 << 20 }); } catch { return ""; } };
const alive = (pid) => { if (!pid) return false; try { process.kill(Number(pid), 0); return true; } catch (e) { return e?.code === "EPERM"; } };
const slug = (p) => String(p).replace(/[^A-Za-z0-9]/g, "-");
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

export function readNotes(h) {
  const f = join(boardDir(h), "notes.jsonl"), out = [];
  if (!existsSync(f)) return out;
  for (const l of readFileSync(f, "utf8").split("\n")) { if (!l.trim()) continue; try { const n = JSON.parse(l); if (n?.kind) out.push(n); } catch {} }
  return out;
}
export function note(h, n) {
  mkdirSync(boardDir(h), { recursive: true });
  appendFileSync(join(boardDir(h), "notes.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...n }) + "\n");
}

/** The latest state of each handed-off task (lines with the same id merged from the first one on) */
export function readTasks(h) {
  const f = join(h, "tasks.jsonl"), last = new Map();
  if (!existsSync(f)) return [];
  for (const l of readFileSync(f, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try { const t = JSON.parse(l); if (t?.id) last.set(t.id, { ...last.get(t.id), ...t, first_at: last.get(t.id)?.first_at ?? t.at }); } catch {}
  }
  // An answer record belongs to its question: if the same task continues and finishes after the answer (a new end report), the old answer is detached, so the new question is not read as answered
  for (const t of last.values()) if (t.status === "done" && t.reply && Date.parse(t.reply.at) < Date.parse(t.at) + (Number(t.ms) || 0)) delete t.reply;
  return [...last.values()];
}

/** Project (AIDE_HOME/projects/<id>/project.json): name and repository */
export function readProjects(h) {
  const d = join(h, "projects"), out = [];
  let ids = [];
  try { ids = readdirSync(d).sort(); } catch { return out; }
  for (const id of ids) {
    const p = readJson(join(d, id, "project.json"), null);
    if (p) out.push({ id, name: String(p.name ?? id), name_ko: p.name_ko, name_en: p.name_en, roles: Array.isArray(p.roles) ? p.roles : [], repos: (Array.isArray(p.repos) ? p.repos : []).map((r) => resolve(String(r).replace(/^~(?=\/|$)/, homedir()))) });
  }
  return out;
}

// ── Reading conversation files (they are append-only, so only from where reading left off) ──────────────────────────────────────
/**
 * The files a shell command actually writes (the text exactly as written in the command). A file name that is merely mentioned (reading, running, checking) is not included.
 * Redirected writes (>, tee), in-place edits (sed -i, perl -i), moving, deleting, restoring, patches, write calls inside scripts.
 */
export function writeTargets(command) {
  const cmd = String(command ?? ""), out = new Set();
  const add = (w) => { const t = String(w ?? "").replace(/^\.\//, ""); if (t && !t.startsWith("-") && !t.startsWith("&") && t !== "/dev/null") out.add(t); };
  const WORD = /"([^"\n]*)"|'([^'\n]*)'|([^\s;&|<>()"']+)/g;
  const words = (s) => [...s.matchAll(WORD)].map((m) => m[1] ?? m[2] ?? m[3]);
  for (const m of cmd.matchAll(/(?<![<>=\-&])(?:\d|&)?>{1,2}\|?[ \t]*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|<>()"']+))/g)) add(m[1] ?? m[2] ?? m[3]);
  for (const part of cmd.split(/\n|;|&&|\|\||\|/)) {
    const w = words(part.replace(/\d?>{1,2}.*$/, ""));
    while (w.length && (/^(sudo|env|command|nohup|then|do|else)$/.test(w[0]) || /^\w+=/.test(w[0]))) w.shift();
    let [verb, ...rest] = w;
    if (verb === "git") { while (rest[0] === "-C" || rest[0] === "-c") rest = rest.slice(2); [verb, ...rest] = rest; if (!/^(apply|checkout|restore|stash|mv|rm)$/.test(verb ?? "")) continue; }
    else if (verb === "sed" || verb === "perl") { if (!rest.some((a) => /^-[a-zA-Z]*i|^--in-place/.test(a))) continue; }
    else if (!/^(tee|rm|mv|cp|ditto|rsync|patch)$/.test(verb ?? "")) continue;
    for (const a of /^(cp|ditto|rsync)$/.test(verb) ? rest.slice(-1) : rest) add(a);
  }
  for (const m of cmd.matchAll(/^(?:\+\+\+ (?:b\/)?|\*\*\* (?:Update|Add|Delete) File: )(\S+)/gm)) add(m[1]);
  // Writes inside a script: a path written out literally is taken as is; one written as a name (variable) is the text put into that name; if even that is unknown, every quoted path in the script
  const names = new Set();
  const calls = [
    /(?:writeFileSync|appendFileSync|writeFile|appendFile)\s*\(\s*(?:(["'`])([^"'`\n]+)\1|([A-Za-z_]\w*))/g,
    /\bopen\(\s*(?:(["'])([^"'\n]+)\1|([A-Za-z_]\w*))\s*,\s*(?:mode\s*=\s*)?["'](?:[wax]|r\+)/g,
    /(?:\bPath\(\s*(["'])([^"'\n]+)\1\s*\)|\b([A-Za-z_]\w*))\.write_(?:text|bytes)\s*\(/g,
  ];
  for (const rx of calls) for (const m of cmd.matchAll(rx)) { if (m[2]) add(m[2]); else names.add(m[3]); }
  // A target written as a shell variable ($f) is the text put into that variable (f=path, for f in path …)
  for (const t of [...out]) {
    const v = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(t)?.[1];
    if (!v) continue;
    for (const m of cmd.matchAll(new RegExp(`\\bfor\\s+${v}\\s+in\\s+([^;\\n]+)|(?:^|[;&\\s])${v}=("[^"\\n]*"|'[^'\\n]*'|[^\\s;&|]+)`, "g"))) for (const w of words(m[1] ?? m[2])) add(w);
  }
  let unknown = false;
  for (const n of names) {
    const set = [...cmd.matchAll(new RegExp(`(?<![\\w.])${n}\\s*=\\s*(?:(?:pathlib\\.)?Path\\(\\s*)?(["'\`])([^"'\`\\n]+)\\1(?!\\s*[+/])`, "g"))];
    for (const m of set) add(m[2]);
    // A path received as a function argument is written at the calling site
    if (!set.length || new RegExp(`\\b(?:def|function)\\s+\\w+\\s*\\([^)]*\\b${n}\\b`).test(cmd)) unknown = true;
  }
  if (unknown) for (const m of cmd.matchAll(/(["'`])([^"'`\s]*[\w-]\.\w{1,5})\1/g)) add(m[2]);
  return [...out];
}
/** A committing command does not modify files (even if file names are written in it) */
const COMMIT_CMD = /\bgit\s+(-C\s+\S+\s+)?commit\b|commit-mine\.mjs/;
/**
 * The task ids of the questions that a handed-off instruction points to as 'handled by this decision'. Only certain cases: there is a '처리한 물음: id' (handled question: id) line, or the task's conversation record
 * file is pointed to in a line that speaks of approval or a proposal. A mere reference does not count. The board and recent conversation attached by code are not looked at.
 */
export function citesOf(prompt) {
  const text = String(prompt ?? "").replace(/\[지금 작업 보드[\s\S]*?(?:계획과 엮임 확인을 시켜\.|\n\n)/, "").split("\n[최근 대화 원문")[0];
  const out = new Set();
  for (const m of text.matchAll(/^\s*(?:§\s*)?처리한 물음\s*[::]\s*(.+)$/gm)) for (const id of m[1].match(/\ba[0-9a-f]{16}\b/g) ?? []) out.add(id);
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/agent-(a[0-9a-f]{16})\.jsonl/g)) {
      const near = `${lines[i - 1] ?? ""}\n${line.slice(0, m.index)}`.slice(-400);
      if (/승인|제안은|제안(한)?\s?대로|추천(이야|대로|한 대로)|말한 것처럼/.test(near) && !/승인\s?(전|안|없)|아직\s?(답|승인)/.test(near)) out.add(m[1]);
    }
  });
  return [...out];
}

/**
 * Questions handled by a decision: a question that has no answer record yet is closed when a task handed off after it was asked points to it (citesOf). Ones that have an answer record but
 * are still in the holding box are closed too. Nothing is deleted; it is written to notes (seen how "decided", unpark). Decisions from before this feature first ran (decide-since)
 * are not touched. Returns: a Set of the closed task ids.
 */
function decide(h, cards, notes, now) {
  let since = Date.parse(notes.find((n) => n.kind === "decide-since")?.at ?? "");
  if (!since) { since = now; note(h, { kind: "decide-since", at: new Date(now).toISOString() }); }
  const tasks = cards.filter((c) => c.kind === "task"), out = new Set(), parked = new Set();
  for (const n of notes) { if (n.kind === "park") parked.add(n.task); if (n.kind === "unpark") parked.delete(n.task); }
  for (const q of tasks) {
    const t = q.t;
    if (t.status !== "done") continue;
    const asked = (Date.parse(t.at ?? "") || 0) + (Number(t.ms) || 0);
    let by = "";
    if (t.reply) { if (parked.has(t.id) && Date.parse(t.reply.at ?? "") >= since) by = "reply"; }
    else if (askOf(t.summary) || parked.has(t.id)) {
      by = tasks.find((c) => {
        const first = Date.parse(c.t.first_at ?? c.t.at ?? "") || 0;
        const dropped = c.t.status === "failed" && (c.t.answered === "dropped" || !c.t.cut);
        return c.id !== t.id && !dropped && first > asked && first >= since && c.sc?.cites?.includes(t.id);
      })?.id ?? "";
    }
    if (!by) continue;
    out.add(t.id);
    if (!notes.some((n) => n.kind === "seen" && n.task === t.id && n.how === "decided" && Date.parse(n.at) >= asked)) {
      note(h, { kind: "seen", task: t.id, how: "decided", by, at: new Date(now).toISOString() });
    }
    if (parked.has(t.id)) note(h, { kind: "unpark", task: t.id });
  }
  return out;
}

/** Task ids closed by a decision (the Aide box clears those question cards: src/box-tidy.ts) */
export const decidedIds = (h) => new Set(readNotes(h).filter((n) => n.kind === "seen" && n.how === "decided").map((n) => n.task));

/** What is picked out of a role's conversation lines: the first instruction (verbatim), edited files, files written by the shell, the last tool and its time */
export function scanLines(text, acc) {
  for (const raw of text.split("\n")) {
    if (!raw) continue;
    const isUser = raw.includes('"type":"user"'), isAsst = raw.includes('"type":"assistant"'), isTitle = raw.includes('"ai-title"');
    if (!isUser && !isAsst && !isTitle) continue;
    if (isUser && acc.prompt && !acc.title_from_user) continue;
    let d; try { d = JSON.parse(raw); } catch { continue; }
    if (d.type === "ai-title" && d.aiTitle) { acc.title = String(d.aiTitle); continue; }
    const m = d.message ?? {}, at = d.timestamp;
    if (d.type === "user" && !acc.prompt) {
      const c = typeof m.content === "string" ? m.content : (Array.isArray(m.content) ? m.content.filter((x) => x?.type === "text").map((x) => x.text).join("\n") : "");
      if (c && !c.startsWith("<")) { acc.prompt = c.slice(0, 6000); acc.cites = citesOf(c); acc.first_at = at; }
      continue;
    }
    if (d.type !== "assistant" || !Array.isArray(m.content)) continue;
    for (const c of m.content) {
      if (c?.type !== "tool_use") continue;
      const i = c.input ?? {}, name = String(c.name ?? "");
      acc.tools = (acc.tools ?? 0) + 1;
      acc.last = { name, label: toolLabel(name, i), at };
      if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) {
        const f = String(i.file_path ?? i.notebook_path ?? "");
        if (f) (acc.edits ??= {})[f] = at; // file → time of the last edit
      } else if (name === "Bash" && !COMMIT_CMD.test(String(i.command ?? ""))) {
        const targets = writeTargets(i.command);
        if (targets.length) (acc.bash ??= []).push({ targets: targets.slice(0, 40), at });
        if (acc.bash?.length > 200) acc.bash.shift();
      }
    }
  }
  return acc;
}
function toolLabel(name, i) {
  const f = String(i.file_path ?? i.notebook_path ?? "");
  if (name === "Bash") return clip(i.description || i.command, 70);
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return `${L("고치는 중", "Editing")} · ${basename(f)}`;
  if (name === "Read") return `${L("읽는 중", "Reading")} · ${basename(f)}`;
  if (name === "Grep" || name === "Glob") return L("찾는 중", "Searching");
  if (name === "WebSearch") return clip(`${L("웹 검색", "Web search")} · ${i.query ?? ""}`, 70);
  if (name === "WebFetch") return L("웹 페이지 읽는 중", "Reading a web page");
  if (/look$/.test(name)) return L("화면 보는 중", "Looking at the screen");
  if (/mac_script$/.test(name)) return clip(i.what || L("맥 앱 다루는 중", "Working in a Mac app"), 70);
  if (/read_session$/.test(name)) return L("지난 대화 읽는 중", "Reading a past conversation");
  return clip(name.replace(/^mcp__[^_]+__/, ""), 40);
}

const SCAN_V = 7;
/** Continues reading a conversation file from where reading left off. cache: {path: {size, off, acc}} */
export function scanFile(path, cache) {
  let st; try { st = statSync(path); } catch { return null; }
  let c = cache[path];
  if (!c || c.v !== SCAN_V || st.size < c.off) c = cache[path] = { v: SCAN_V, size: 0, off: 0, acc: {} };
  c.mtime = st.mtimeMs;
  if (st.size > c.off) {
    const fd = openSync(path, "r");
    try {
      const len = st.size - c.off, buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, c.off);
      const lastNl = buf.lastIndexOf(10);
      if (lastNl >= 0) { scanLines(buf.subarray(0, lastNl + 1).toString("utf8"), c.acc); c.off += lastNl + 1; }
    } finally { closeSync(fd); }
    c.size = st.size;
  }
  return { ...c.acc, mtime: st.mtimeMs };
}

/** What the user said, from the "사용자 말 그대로: "…"" (the user's words verbatim: "…") line (the main agent writes it at the top of the instruction: common rules). [] if none */
export function wordsOf(prompt) {
  const m = String(prompt ?? "").match(/사용자\s*말\s*그대로[^\n:]*:\s*([\s\S]*?)(?:\n\s*\n|$)/);
  if (!m) return [];
  const q = [...m[1].matchAll(/"([^"\n]{2,})"|“([^”]{2,})”/g)].map((x) => x[1] ?? x[2]);
  return q.length ? q : [m[1].trim()].filter(Boolean);
}

// ── Questions in end reports (same meaning as questionIn in src/asks.ts, without a model) ─────────────────────────────────────────
const ASKING = /[?？]|까요|해\s?주세요|눌러\s?주세요/;
const OPEN_Q = /어느|어떤|어떻게|무엇|무슨|뭐|뭘|몇|어디|언제|누구|아니면/;
const YES_NO = /(까요|까|래요|나요|죠|겠어요)\s*[?？]?\s*$/;
/** A question asking how to view it ('Look around / Explain out loud', attached by code): not something a person is blocking */
const VIEW_Q = /둘러\s?볼까요|보여\s?드릴까요|말로\s?설명할까요|or just tell you\?|want a tour\?/i;
const IF_THEN_TELL = /^[^?？]*면[^?？]*(말해|말씀해|알려)\s?주세요[.!]?\s*$/;
/**
 * If the end report ends with a question, that question: the last sentence of the first line of the spoken part (not a question inside quotes). If there is '§답 긍정 | 아니요' (§answer affirmative | no), those names.
 * If yes is "", it is an open question that cannot be answered with yes/no. null if there is none.
 */
export function askOf(summary) {
  const raw = String(summary ?? ""), head = raw.split("§")[0].split("\n")[0].replace(/\*\*|__|`/g, "").trim();
  const last = (head.split(/(?<=[.?？!。])\s+/).pop() ?? "").trim();
  const u = last.replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’/g, "“”");
  if (!last || !ASKING.test(u) || IF_THEN_TELL.test(u) || VIEW_Q.test(u)) return null;
  const ctx = raw.split("\n").map((l) => /^\s*§\s*맥락[:\s]+(.+)$/.exec(l)?.[1]).filter(Boolean)[0] ?? "";
  const ans = raw.split("\n").map((l) => /^\s*§\s*답[:\s]+([^|\n]+)\|([^|\n]+)$/.exec(l)).filter(Boolean).pop();
  let yes = "", no = "";
  // A question that picks between two does not get Yes · No attached (src/choice.mjs): the board shows 'View · Skip'
  const choice = isChoice(head);
  if (ans && !(choice && /^(네|예)$/.test(ans[1].trim())) && !(choice && /^(아니(요|오)?|아뇨)$/.test(ans[2].trim()))) { yes = clip(ans[1], 14); no = clip(ans[2], 14); }
  else if (!choice && YES_NO.test(last) && !OPEN_Q.test(last)) { yes = "네"; no = "아니요"; }
  return { question: last, context: clip(ctx, 200), yes, no };
}

/**
 * Lines on the user's screen (2026-12-09): mine needs checking (need answer = answer a question, check = check the lines left after it finished) · running in progress ·
 * stuck stopped (stall = quiet for a long time, cut = cut off, limit = usage limit) · done not shown on screen.
 */
export function laneOf(c, o = {}) {
  const seen = o.seen ?? new Set();
  if (c.kind === "outside") return { lane: c.status === "doing" ? "running" : "done" };
  if (c.why === "cut") return { lane: "stuck", need: c.cut === "limit" ? "limit" : "cut" };
  if (c.status === "doing" && c.quietMs > STALL_MS) return { lane: "stuck", need: "stall" };
  if (c.status === "said" || c.status === "doing" || (c.status === "waiting" && c.why.startsWith("on:"))) return { lane: "running" };
  if (seen.has(c.id)) return { lane: "done" };
  if (c.status === "waiting" && c.why === "answer") return { lane: "mine", need: "answer" };
  if (c.status === "done" && c.why !== "stopped" && c.tail > 0 && c.kind === "task") return { lane: "mine", need: "check" };
  // Aide saved a new project's first version by itself: nothing is unsaved, but the user has not looked yet
  if (c.status === "done" && c.why !== "stopped" && c.look && c.kind === "task") return { lane: "mine", need: "check" };
  return { lane: "done" };
}

// ── Current state of the repository ─────────────────────────────────────────────────────────────────────────
/** Uncommitted files and line counts. A new (untracked) file counts all its lines. Runtime files are excluded. */
export function repoState(repo) {
  const files = new Map(), untrackedDirs = [];
  const st = git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]);
  if (!st && !existsSync(join(repo, ".git"))) return { repo, files, untrackedDirs, ok: false };
  const parts = st.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]; if (!e) continue;
    const code = e.slice(0, 2), rel = e.slice(3);
    if (/^R|^C/.test(code)) i++; // A renamed file has the old name one more field after it
    if (code === "??" && rel.endsWith("/")) { untrackedDirs.push(rel); continue; }
    if (NOISE.test(rel)) continue;
    files.set(rel, { rel, code: code.trim() || code, lines: 0, untracked: code === "??" });
  }
  for (const l of git(repo, ["diff", "HEAD", "--numstat"]).split("\n")) {
    const [a, d, rel] = l.split("\t");
    if (rel && files.has(rel)) files.get(rel).lines = (Number(a) || 0) + (Number(d) || 0);
  }
  for (const f of files.values()) if (f.untracked) f.lines = countLines(join(repo, f.rel));
  return { repo, files, untrackedDirs, ok: true };
}
const countLines = (p) => { try { const s = statSync(p); if (s.size > 4 << 20) return 0; return readFileSync(p, "utf8").split("\n").length; } catch { return 0; } };
const repoOf = (repos, abs) => repos.filter((r) => abs === r || abs.startsWith(r + "/")).sort((a, b) => b.length - a.length)[0];

/** Whether a file is currently an uncommitted change (including new files inside new folders) */
function dirtyEntry(state, rel, abs) {
  const f = state.files.get(rel);
  if (f) return f;
  if (state.untrackedDirs.some((d) => rel.startsWith(d)) && existsSync(abs) && !NOISE.test(rel)) {
    const e = { rel, code: "??", lines: countLines(abs), untracked: true };
    state.files.set(rel, e);
    return e;
  }
  return null;
}

// ── Board ───────────────────────────────────────────────────────────────────────────────────────
/**
 * One sheet of the board. o.now (time for testing), o.home (AIDE_HOME), o.claudeProjects (conversation folder of other Claude windows, for testing).
 * Card columns: said what was said · doing in progress · waiting waiting · done finished.
 */
export function board(o = {}) {
  const h = o.home ?? aideHome(), now = o.now ?? Date.now();
  const cacheFile = join(boardDir(h), "scan.json");
  const cache = readJson(cacheFile, {});
  const projects = readProjects(h);
  const mains = [...new Set(projects.flatMap((p) => p.repos))].filter((r) => existsSync(r));
  // a coder job's branch folder (D96) is a repository of its own here: its files and commits belong to that job's card
  const repos = [...mains, ...mains.flatMap((r) => branchTrees(r).map((t) => t.path))];
  const states = new Map(repos.map((r) => [r, repoState(r)]));
  const notes = readNotes(h);
  const tasks = readTasks(h);
  const projOfPack = (pack) => projects.find((p) => p.name === pack || p.name_ko === pack || p.id === String(pack ?? "").toLowerCase());
  const projOfRepo = (r) => projects.find((p) => p.repos.includes(r));

  // Cards: handed-off tasks
  const cards = [];
  for (const t of tasks) {
    const at = Date.parse(t.at ?? t.first_at ?? "") || 0;
    const sc = t.session_file ? scanFile(t.session_file, cache) : null;
    const quietMs = sc?.mtime ? now - sc.mtime : t.runner === "project" && at ? now - at : Infinity; // its chat file comes a moment after its start
    cards.push({ id: t.id, kind: "task", t, sc, at, quietMs });
  }
  // What was said: the moment the main agent handed it off (the said line in background.mjs), not yet picked up as a task. Dropped after 2 minutes.
  for (const n of notes.filter((x) => x.kind === "said")) {
    const at = Date.parse(n.at) || 0;
    if (now - at > 120_000) continue;
    const started = cards.some((c) => c.kind === "task" && Math.abs(c.at - at) < 120_000 && String(c.t.goal ?? "").startsWith(String(n.desc ?? "").slice(0, 60)));
    if (!started) cards.push({ id: `said-${n.call ?? at}`, kind: "said", n, at, quietMs: now - at });
  }

  // Other Claude windows (desktop sessions): conversations in the same repository folder that are not Aide's. Only those holding uncommitted lines become cards.
  const aideSessions = new Set(tasks.map((t) => t.session).filter(Boolean));
  const ccs = readJson(join(h, "work", "cc-session.json"), null); if (ccs?.id) aideSessions.add(String(ccs.id));
  const cp = o.claudeProjects ?? join(homedir(), ".claude", "projects");
  const outside = [];
  for (const r of repos) {
    const d = join(cp, slug(r));
    let fs = []; try { fs = readdirSync(d).filter((f) => f.endsWith(".jsonl")); } catch {}
    for (const f of fs) {
      const id = f.slice(0, -6);
      if (aideSessions.has(id)) continue;
      const p = join(d, f);
      let st; try { st = statSync(p); } catch { continue; }
      if (now - st.mtimeMs > 48 * HOUR) continue;
      const sc = scanFile(p, cache);
      if (sc && (Object.keys(sc.edits ?? {}).length || sc.bash?.length)) outside.push({ id: `x-${id.slice(0, 8)}`, kind: "outside", session: id, repo: r, sc, at: Date.parse(sc.first_at ?? "") || st.mtimeMs, quietMs: now - st.mtimeMs, path: p });
    }
  }

  // For new (untracked) files, the command text alone does not decide the owner: if the file has not changed since that command, or appeared long after
  // the command, then that command did not write it (2026-12-10: a name written in a command that fixed test code got attached to a file a test had left behind)
  const couldWrite = (abs, at) => {
    const r = repoOf(repos, abs), t = Date.parse(at ?? "") || 0; if (!r || !t) return true;
    const st = states.get(r), rel = relative(r, abs);
    if (!st.files.get(rel)?.untracked && !st.untrackedDirs.some((d) => rel.startsWith(d))) return true;
    try { const s = statSync(abs); return s.ctimeMs >= t - 2000 && s.birthtimeMs <= t + MADE_WITHIN_MS; } catch { return true; }
  };
  // Who edited which file: Edit/Write, and files a shell command actually wrote (writeTargets). Only reading or running them does not count. Recorded with the last time they were touched.
  const claim = (c) => {
    const files = new Map();
    const add = (abs, how, at) => {
      const r = repoOf(repos, abs); if (!r) return;
      const rel = relative(r, abs); if (NOISE.test(rel)) return;
      const k = `${r}\0${rel}`, t = Date.parse(at ?? "") || 0, f = files.get(k);
      if (!f) files.set(k, { repo: r, rel, how, t });
      else if (t > f.t) f.t = t;
    };
    for (const [e, at] of Object.entries(c.sc?.edits ?? {})) add(resolve(String(e).replace(/^~(?=\/|$)/, homedir())), "edit", at);
    for (const n of notes) if (n.kind === "touch" && n.task === c.id && n.file) add(n.file, "edit", n.at);
    for (const b of c.sc?.bash ?? []) for (const w of b.targets ?? []) {
      const t = w.replace(/^~(?=\/|$)/, homedir());
      if (t.startsWith("/")) { if (couldWrite(resolve(t), b.at)) add(resolve(t), "shell", b.at); continue; }
      // For relative paths, only untracked files whose name matches as seen from the repository root (so that tour.json does not match docs/…/tour.json)
      for (const [r, st] of states) if (st.files.has(t) && couldWrite(join(r, t), b.at)) add(join(r, t), "shell", b.at);
    }
    return files;
  };
  const all = [...cards, ...outside];
  for (const c of all) c.files = claim(c);

  // Owner of uncommitted lines: a task that touched a file that now has uncommitted changes, later than that file's last commit.
  // (A task that edited and committed earlier is not the owner. Even if someone else committed up to those lines, it is not the owner.)
  const lastCommit = new Map(); // repo\0rel → ms
  for (const r of repos) {
    let t = 0;
    for (const l of git(r, ["log", `--since=${Math.ceil(TAIL_MS / HOUR) + 24}.hours`, "--format=@%ct", "--name-only"]).split("\n")) {
      if (l.startsWith("@")) t = Number(l.slice(1)) * 1000;
      else if (l && !lastCommit.has(`${r}\0${l}`)) lastCommit.set(`${r}\0${l}`, t);
    }
  }
  const owners = new Map(); // repo\0rel → [card ids]
  for (const c of all) for (const [k, f] of c.files) {
    const st = states.get(f.repo); if (!st) continue;
    const e = dirtyEntry(st, f.rel, join(f.repo, f.rel));
    if (!e || f.t <= (lastCommit.get(k) ?? 0) + 2000) continue; // Commit times are in seconds, so allow 2 seconds of slack
    f.dirty = true; f.lines = e.lines;
    if (!owners.has(k)) owners.set(k, []);
    owners.get(k).push(c.id);
  }

  // Plans, waiting, confirmation (workboard notes)
  const plans = new Map(), waits = new Map(), checks = new Map(), seen = new Set(), seenAt = new Map();
  // Reports waiting for "listen now" in the box (the waiting tray in src/inbox.ts): they sit at the top of the command center's "needs your check"
  const unheard = new Map((readJson(join(h, "work", "inbox.json"), []) || []).filter((i) => i?.task).map((i) => [i.task, i.at]));
  // Questions moved from the Aide box to the archive (src/box-tidy.ts): however old, they stay in "needs your check" until answered
  const parked = new Map();
  for (const n of notes) {
    if (n.kind === "seen" && n.task && n.how !== "decided") { seen.add(n.task); seenAt.set(n.task, Date.parse(n.at) || 0); }
    if (n.kind === "park" && n.task) { parked.set(n.task, n); if (n.askedAt && n.askedAt > (seenAt.get(n.task) ?? Infinity)) seen.delete(n.task); }
    if (n.kind === "unpark") parked.delete(n.task);
    if (n.kind === "plan") plans.set(n.task, n);
    else if (n.kind === "wait") waits.set(n.task, n);
    else if (n.kind === "resume" && waits.get(n.task)?.on === n.on) waits.delete(n.task);
    else if (n.kind === "check") { if (!checks.has(n.task)) checks.set(n.task, []); checks.get(n.task).push(n.check); }
  }

  const decided = decide(h, cards, notes, now);
  for (const id of decided) parked.delete(id);

  // Linking unpushed commits to tasks: for each file a task edited, if the first commit after the edit has not been pushed yet, it belongs to that task
  const first = Math.min(now, ...all.flatMap((c) => [...c.files.values()].map((f) => f.t).filter(Boolean)));
  // not pushed: what no branch of the remote has (a branch folder has no upstream, D96)
  // a project with no remote has nowhere to send to: nothing of it waits for a push
  const unpushed = new Map(repos.map((r) => [r, new Set((git(r, ["remote"]).trim() ? git(r, ["rev-list", "HEAD", "--not", "--remotes"]) : "").split("\n").filter(Boolean))]));
  const history = new Map(); // repo → [{h, t, files}] oldest first
  for (const r of repos) {
    if (!unpushed.get(r).size) continue;
    const log = git(r, ["-c", "core.quotepath=false", "log", `--since=@${Math.floor(first / 1000) - 60}`, "--format=%x01%H %ct", "--name-only"]);
    history.set(r, log.split("\x01").slice(1).map((b) => { const [head, ...files] = b.split("\n"); const [h, ct] = head.split(" "); return { h, t: Number(ct), files: new Set(files.filter(Boolean)) }; }).reverse());
  }
  const unpushedOf = (c) => {
    const found = new Map();
    if (c.kind !== "task") return [];
    for (const f of c.files.values()) {
      if (f.dirty || !f.t) continue;
      const x = history.get(f.repo)?.find((k) => k.t >= Math.floor(f.t / 1000) && k.files.has(f.rel));
      if (x && unpushed.get(f.repo).has(x.h)) found.set(x.h, f.repo);
    }
    return [...found];
  };

  const out = [];
  const byId = new Map();
  for (const c of all) {
    let status, why = "", chip = "", role = "", pack = "", model = "", words = [], goal = "", summary = "", title = "", ask = null;
    if (c.kind === "task") {
      const t = c.t;
      role = t.role ?? "Aide"; pack = t.pack ?? ""; model = t.model ?? ""; goal = t.goal ?? "";
      words = t.words ? [String(t.words)] : wordsOf(c.sc?.prompt);
      summary = String(t.summary ?? "");
      const pidAlive = t.aide ? alive(t.aide) : true;
      if (t.status === "running" && !pidAlive) { status = "said"; why = "cut"; chip = L("끊겼어요 · 에이드가 꺼졌을 때", "Cut off · Aide was turned off"); }
      else if (t.status === "running") {
        const w = waits.get(t.id);
        const blocker = w && tasks.find((x) => x.id === w.on);
        if (w && (blocker?.status === "running" || String(w.on).startsWith("x-"))) { status = "waiting"; why = `on:${w.on}`; chip = L("앞 일이 끝나면 시작", "Starts when the earlier work ends"); }
        // work in the user's own project is written down only when its Claude Code has started: nothing is ahead of it
        else if (!(c.sc?.tools > 0) && t.runner !== "project") { status = "said"; chip = L("맡기는 중", "Handing over"); }
        else { status = "doing"; chip = c.sc?.last?.label || L("하는 중", "Working"); if (c.quietMs > STALL_MS) chip = L(`${Math.round(c.quietMs / 60000)}분째 조용해요 · 마지막: ${chip}`, `Quiet for ${Math.round(c.quietMs / 60000)} min · last: ${chip}`); }
      } else if (t.status === "failed") {
        if (t.cut && !t.answered) { status = "said"; why = "cut"; chip = t.cut === "limit" ? L("사용 한도로 끊겼어요", "Cut off by the usage limit") : t.cut === "crash" ? L("도중에 멈췄어요", "Stopped partway") : L("끊겼어요 · 에이드가 다시 켜질 때", "Cut off · Aide restarted"); }
        else { status = "done"; why = "stopped"; chip = L("멈췄어요", "Stopped"); }
      } else {
        const head = summary.split("\n")[0].trim();
        const kept = t.reply ? null : parked.get(t.id)?.ask;
        ask = t.reply || decided.has(t.id) ? null : askOf(summary) ?? kept ?? null;
        if (ask && (kept || now - c.at < ASK_MS)) { status = "waiting"; why = "answer"; chip = ask.question; }
        else { status = "done"; chip = clip(head, 90); }
      }
      if (!words.length && goal) title = goal;
    } else if (c.kind === "said") {
      role = c.n.role ?? ""; pack = c.n.pack ?? ""; goal = c.n.desc ?? ""; words = c.n.words ?? []; status = "said"; chip = L("맡기는 중", "Handing over");
    } else {
      role = L("다른 Claude 창", "Other Claude window"); status = c.quietMs < QUIET_MS ? "doing" : "done"; title = c.sc.title || clip(c.sc.prompt, 80);
      chip = status === "doing" ? (c.sc.last?.label || L("하는 중", "Working")) : L("에이드 밖에서 고친 것", "Changed outside Aide");
      words = c.sc.prompt && !c.sc.prompt.startsWith("<") ? [clip(c.sc.prompt, 160)] : [];
    }
    const files = [...c.files.values()].map((f) => ({ repo: f.repo, rel: f.rel, name: plainName(f.rel), area: areaOfFile(f.rel), dirty: !!f.dirty, lines: f.lines ?? 0, how: f.how, doc: DOC.test(f.rel) }));
    const tail = files.filter((f) => f.dirty).reduce((a, f) => a + f.lines, 0);
    // Whether to put it on the board: recent tasks, current tasks, tasks with uncommitted lines left
    const active = status !== "done" || (tail > 0 && !seen.has(c.id) && now - c.at < TAIL_MS);
    if (c.kind === "outside" && !tail) continue;
    const left = status === "done" ? unpushedOf(c) : [];
    if (!active && !left.length && !(now - c.at < WINDOW_MS) && !(tail && now - c.at < TAIL_MS)) continue;
    const areas = files.filter((f) => !f.doc).map((f) => f.area).filter(Boolean);
    const area = mode(areas) || areaOfWords(`${words.join(" ")} ${goal}`) || L("그 밖", "Other");
    const plan = plans.get(c.id);
    const proj = c.kind === "outside" ? projOfRepo(c.repo) : projOfPack(pack);
    // Response size (2026-12-08, 250KB, and actually over 400KB because it is Korean): old finished tasks drop the final report (first line on the chip), and finished tasks keep only their untracked files
    const stale = status === "done" && !tail && now - c.at > 12 * HOUR;
    const shownFiles = status === "done" ? files.filter((f) => f.dirty) : files;
    // Steps (steps.mjs): "step 4/8 · 30 seconds" goes in front of the current tool
    const p = status === "doing" || status === "waiting" ? progress(h, c.id, now) : null;
    if (p && status === "doing" && c.quietMs <= STALL_MS) chip = `${progressLine(h, c.id, now)} · ${chip}`;
    const ln = laneOf({ id: c.id, kind: c.kind, status, why, quietMs: c.quietMs, tail, cut: c.t?.cut, look: !!c.t?.look }, { seen });
    const card = { id: c.id, kind: c.kind, status, why, chip, lane: ln.lane, need: ln.need ?? "", ask, role, pack, project: proj?.id ?? "", model, words: stale ? words.map((w) => clip(w, 200)) : words, goal, title,
      summary: stale ? "" : clip(summary, 800), files_more: files.length - shownFiles.length, at: new Date(c.at || now).toISOString(), quiet_min: Number.isFinite(c.quietMs) ? Math.round(c.quietMs / 60000) : null,
      steps: c.sc?.tools ?? 0, files: shownFiles, tail, area, page: !!c.t?.page, undone: !!c.t?.undone,
      plan: plan ? { plan: plan.plan, done: plan.done ?? [], files: plan.files ?? [], near: plan.near ?? [], specs: plan.specs ?? [], tests: plan.tests ?? [] } : null,
      step: p ? { n: Math.min(p.n, p.total), total: p.total, name: p.name, sec: Math.round(p.elapsedMs / 1000) } : null,
      // Questions moved from the box to the archive (box-tidy.ts "park"): the command center shows them grouped separately
      parked: parked.has(c.id) ? { at: parked.get(c.id).at, question: parked.get(c.id).ask?.question ?? "", context: parked.get(c.id).ask?.context ?? "" } : null,
      hear: unheard.get(c.id) ?? null,
      unpushed: left.length ? { repos: [...new Set(left.map(([, r]) => r))], commits: left.map(([h]) => h) } : null,
      checks: checks.get(c.id) ?? [], waits_on: why.startsWith("on:") ? why.slice(3) : "",
      session: c.kind === "task" ? (c.t.session ?? "") : c.kind === "outside" ? c.session : "", agent: c.kind === "task" && c.t.session ? c.id : "" };
    out.push(card); byId.set(card.id, card);
  }

  // Links: solid line = both touched the same file and that file has uncommitted lines (fact), or waiting.
  //       dotted line = a planned file is another task's uncommitted file, or a "caller" found during planning is a file another task edited (prediction).
  const edges = new Map();
  const edge = (a, b, kind, label, file) => {
    if (!byId.has(a) || !byId.has(b) || a === b) return;
    const [x, y] = a < b ? [a, b] : [b, a], k = `${x}|${y}|${kind}`;
    const e = edges.get(k) ?? { a: x, b: y, kind, labels: [], files: [] };
    if (label && !e.labels.includes(label)) e.labels.push(label);
    if (file && !e.files.includes(file)) e.files.push(file);
    edges.set(k, e);
  };
  for (const [k, ids] of owners) {
    const rel = k.split("\0")[1];
    const live = ids.filter((id) => byId.has(id));
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const A = byId.get(live[i]), B = byId.get(live[j]);
      if (A.lane === "done" || B.lane === "done") continue; // Do not link to tasks that are not on screen (they are in the role instruction text as a tail)
      edge(live[i], live[j], "strong", plainName(rel), k.replace("\0", "/"));
    }
  }
  for (const c of out) if (c.waits_on && byId.has(c.waits_on)) edge(c.id, c.waits_on, "strong", L("기다림", "waiting"), "");
  const dirtyOwner = (repoRel) => owners.get(repoRel) ?? [];
  for (const c of out) {
    if (!c.plan || c.status === "done") continue;
    for (const f of c.plan.files) {
      const abs = resolve(f), r = repoOf(repos, abs); if (!r) continue;
      const rel = relative(r, abs);
      for (const id of dirtyOwner(`${r}\0${rel}`)) if (id !== c.id) edge(c.id, id, "weak", plainName(rel), `${r}/${rel}`);
    }
    for (const f of c.plan.near) {
      for (const d of out) if (d.id !== c.id && d.status !== "done" && d.files.some((x) => `${x.repo}/${x.rel}` === f)) edge(c.id, d.id, "weak", L(`${plainName(relative(repoOf(repos, f) ?? "/", f))}을(를) 부름`, `calls ${plainName(relative(repoOf(repos, f) ?? "/", f))}`), f);
    }
  }
  // Remove the dotted line for pairs that have a solid line
  for (const [k, e] of edges) if (e.kind === "weak" && edges.has(`${e.a}|${e.b}|strong`)) edges.delete(k);

  // Changes with unknown owner: uncommitted lines that no card has any record of touching
  const claimed = new Set(owners.keys());
  const unknown = [];
  for (const [r, st] of states) for (const f of st.files.values()) {
    if (claimed.has(`${r}\0${f.rel}`)) continue;
    // Long-stale new files (experiment results, downloads) are not tasks: only ones created within two days
    if (f.untracked) { try { if (now - statSync(join(r, f.rel)).mtimeMs > 48 * HOUR) continue; } catch { continue; } }
    unknown.push({ repo: r, rel: f.rel, name: plainName(f.rel), lines: f.lines, doc: DOC.test(f.rel) });
  }

  const done = doneToday(tasks, now);
  try { mkdirSync(boardDir(h), { recursive: true }); const tmp = `${cacheFile}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(cache)); renameSync(tmp, cacheFile); } catch {}
  const order = { said: 0, doing: 1, waiting: 2, done: 3 };
  out.sort((a, b) => order[a.status] - order[b.status] || b.at.localeCompare(a.at));
  return { at: new Date(now).toISOString(), // Project tabs in the command center: projects with a development role (Coder) always have a tab, the rest only when there is something to show
    projects: projects.map((p) => ({ id: p.id, name: p.name, name_ko: p.name_ko ?? "", name_en: p.name_en ?? "", repos: p.repos, build: p.roles.includes("Coder") })),
    repos: mains.map((r) => ({ repo: r, name: basename(r), dirty: states.get(r)?.files.size ?? 0 })),
    cards: out, edges: [...edges.values()], unknown, done_today: done.length, done_ids: done };
}
/** ids of delegated tasks that finished today (this Mac's date). The command center's "N tasks finished today" and the list shown on clicking it use the same thing */
function doneToday(tasks, now) {
  const day = new Date(now).toDateString();
  return tasks.filter((t) => t.status === "done" && new Date(Date.parse(t.at ?? "") || 0).toDateString() === day).map((t) => t.id);
}

// ── Needs your check (the number on the box, asking aloud "what do I need to check?") ─────────────────────────────────────────────────────
/** Only the "needs your check" cards, oldest first (the one that has waited longest is on top) */
export function myTurn(b) {
  const items = b.cards.filter((c) => c.lane === "mine").sort((x, y) => x.at.localeCompare(y.at))
    .map((c) => ({ id: c.id, role: c.role, need: c.need, question: c.ask?.question ?? "", what: clip(c.goal || c.title || c.words[0] || "", 60), at: c.at }));
  const stuck = b.cards.filter((c) => c.lane === "stuck").length;
  return { n: items.length, items, stuck };
}
/** Text to be read aloud (the main agent reads it as is) */
export function turnSay(t) {
  if (!t.n) return L(`지금 확인할 일은 없어요.${t.stuck ? ` 멈춘 일은 ${t.stuck}개 있어요.` : ""}`, `Nothing needs you right now.${t.stuck ? ` Stopped pieces of work: ${t.stuck}.` : ""}`);
  const out = [L(`확인 필요가 ${t.n}개예요.`, `Things that need you: ${t.n}.`)];
  for (const i of t.items.slice(0, 5)) out.push(i.need === "answer" ? L(`${i.role}가 물어요: ${i.question}`, `${i.role} asks: ${i.question}`) : L(`${i.role}의 '${i.what}'은 끝났는데 확인해 주세요.`, `${i.role}'s "${i.what}" is done; please check it.`));
  if (t.n > 5) out.push(L(`나머지 ${t.n - 5}개는 작업 보드에 있어요.`, `The other ${t.n - 5} are on the work board.`));
  if (t.stuck) out.push(L(`멈춘 일도 ${t.stuck}개 있어요.`, `Stopped pieces of work: ${t.stuck}.`));
  return out.join(" ");
}
const mode = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ""; };

// ── The board to attach above the role instructions ───────────────────────────────────────────────────────────────────
/** The role's repository (the "[이 팩의 저장소]" (this pack's repository) line in that role file). null if unknown = all repositories */
export function roleRepos(h, agentType) {
  const [plugin, role] = String(agentType ?? "").split(":");
  if (!plugin || !role) return null;
  try {
    const t = readFileSync(join(h, "plugins", plugin, "agents", `${role}.md`), "utf8");
    const m = t.match(/\[이 팩의 저장소\]\s*([^\n]+)/);
    return m ? m[1].split(/,\s*/).map((s) => resolve(s.trim().replace(/^~(?=\/|$)/, homedir()))).filter(Boolean) : [];
  } catch { return null; }
}
const said = (c) => c.words.length ? `"${clip(c.words.join(" / "), 90)}"` : clip(c.title || c.goal, 90);
const fileList = (fs, n = 4) => fs.slice(0, n).map((f) => `${f.name}(${f.rel}${f.lines ? ` ${f.lines} lines` : ""})`).join(", ") + (fs.length > n ? ` +${fs.length - n} more` : "");
/** The board text (at the head of the role instructions). "" if the repository is irrelevant or there is nothing to see */
export function promptBlock(b, repos = null) {
  const inRepo = (f) => !repos || repos.includes(f.repo);
  const lines = [];
  const act = b.cards.filter((c) => c.status !== "done" && c.kind !== "outside");
  for (const c of act) {
    const fs = c.files.filter((f) => f.dirty && inRepo(f));
    if (repos && !fs.length && !(c.plan?.files ?? []).some((f) => repos.some((r) => f.startsWith(r + "/")))) continue;
    const st = { said: "맡김", doing: "하는 중", waiting: "waiting" }[c.status];
    lines.push(`- ${st} · ${c.role} · ${said(c)}${fs.length ? ` · files changed: ${fileList(fs)}` : ""}${c.plan ? ` · plan: ${clip(c.plan.plan, 80)}` : ""} (task id ${c.id})`);
  }
  const left = b.cards.filter((c) => c.status === "done" && c.kind === "task" && c.files.some((f) => f.dirty && inRepo(f)));
  for (const c of left) lines.push(`- Finished but not committed · ${c.role} · ${said(c)} · ${fileList(c.files.filter((f) => f.dirty && inRepo(f)))}`);
  for (const c of b.cards.filter((c) => c.kind === "outside")) {
    const fs = c.files.filter((f) => f.dirty && inRepo(f)); if (!fs.length) continue;
    lines.push(`- Another Claude window outside Aide${c.status === "doing" ? " (editing now)" : ""} · "${clip(c.title, 60)}" · ${fileList(fs, 6)}`);
  }
  const unk = b.unknown.filter((f) => (!repos || repos.includes(f.repo)) && !f.doc);
  if (unk.length) lines.push(`- Uncommitted changes by an unknown author: ${unk.slice(0, 8).map((f) => f.rel).join(", ")}${unk.length > 8 ? ` +${unk.length - 8} more` : ""}`);
  if (!lines.length) return "";
  return [
    "[Current work board: other tasks Aide has delegated and uncommitted changes in the repository. The code just read this from the actual records and git]",
    ...lines,
    "Don't revert other people's changes in the files above or mix them into your commit. If you have to edit the same file as a task in progress, do the other parts first. If your job involves changing code, a hook will have you do the plan and overlap check at your first edit.",
    "",
  ].join("\n");
}

// ── Plan (before the first edit): callers, spec promises, tests, links with other tasks ─────────────────────────────────
const SRC_GLOBS = ["*.ts", "*.mts", "*.mjs", "*.js", "*.py", "*.swift", "*.html"];
/** Places that call this file (code files in the same repository where its name appears as a word). Experiment and documentation folders are excluded. */
export function callers(repo, rel, n = 10) {
  const base = basename(rel).replace(/\.[^.]+$/, "");
  if (base.length < 3) return [];
  return git(repo, ["grep", "-l", "-w", "-F", "-e", base, "--", ...SRC_GLOBS]).split("\n").filter((f) => f && f !== rel && !/archeval|^docs\/|node_modules/.test(f)).slice(0, n);
}
/** Promises the spec makes about this file (lines in docs/spec of the aide repository where the path appears; for a decision record, that decision's title) */
export function specPromises(aideRepo, repoName, rel, n = 6) {
  if (!aideRepo || !existsSync(join(aideRepo, "docs", "spec"))) return [];
  const pat = `${repoName}:${rel}`;
  const hits = git(aideRepo, ["grep", "-n", "-F", "-e", pat, "-e", `\`${rel}`, "--", "docs/spec"]).split("\n").filter(Boolean);
  const out = [];
  for (const h of hits) {
    const [file, ln] = h.split(":");
    let text = h.slice(file.length + ln.length + 2);
    if (/09-decisions/.test(file)) {
      const lines = readFileSync(join(aideRepo, file), "utf8").split("\n");
      for (let i = Number(ln) - 1; i >= 0; i--) if (lines[i].startsWith("### D")) { text = lines[i].replace(/^###\s*/, ""); break; }
    }
    const s = `${basename(file, ".md")}: ${clip(text.replace(/^[-|\s]+/, ""), 140)}`;
    if (!out.includes(s)) out.push(s);
    if (out.length >= n) break;
  }
  return out;
}
/** Tests to run: test files where this file's name appears */
export function testsFor(repo, rel, n = 5) {
  const base = basename(rel).replace(/\.[^.]+$/, "");
  if (base.length < 3) return [];
  return git(repo, ["grep", "-l", "-F", "-e", base, "--", "scripts/test-*", "test*", "tests/*", "*_test.py", "*.test.*"]).split("\n").filter((f) => f && f !== rel && !/archeval/.test(f)).slice(0, n);
}

export function plan(h, a, o = {}) {
  const projects = readProjects(h);
  const repos = [...new Set(projects.flatMap((p) => p.repos))];
  const aideRepo = o.aideRepo ?? resolve(dirname(SCRIPT), "..", "..");
  const files = a.files.map((f) => resolve(String(f).trim().replace(/^~(?=\/|$)/, homedir()))).filter(Boolean);
  const b = board({ home: h, now: o.now, claudeProjects: o.claudeProjects });
  const me = a.task;
  const near = [], specs = [], tests = [], tangled = [], left = [];
  for (const abs of files) {
    const r = (repoOf(repos, abs) && treeOf(abs)) || repoOf(repos, abs); if (!r) continue;
    const rel = relative(r, abs);
    for (const c of callers(r, rel)) { const p = join(r, c); if (!near.includes(p) && !files.includes(p)) near.push(p); }
    for (const s of specPromises(aideRepo, basename(repoOf(repos, abs)), rel)) if (!specs.includes(s)) specs.push(s);
    for (const t of testsFor(r, rel)) if (!tests.includes(`${basename(r)}/${t}`)) tests.push(`${basename(r)}/${t}`);
    if (DOC.test(rel)) continue;
    for (const c of b.cards) {
      if (c.id === me) continue;
      const f = c.files.find((x) => x.repo === r && x.rel === rel && x.dirty);
      if (!f) continue;
      (c.status === "doing" || c.status === "waiting" || c.status === "said" ? tangled : left).push({ c, f });
    }
  }
  // Weak link if another task in progress edited a caller
  const nearTangled = [];
  for (const p of near) for (const c of b.cards) if (c.id !== me && c.status !== "done" && c.files.some((x) => `${x.repo}/${x.rel}` === p)) nearTangled.push({ c, p });
  note(h, { kind: "plan", task: me, plan: a.plan, done: a.done, files, near: near.slice(0, 20), specs, tests });
  const L = [];
  L.push(`Your plan is written on the board (task ${me}).`);
  if (tangled.length) {
    L.push("Overlap (must be done in order): another task in progress has uncommitted changes in these files.");
    for (const { c, f } of tangled) L.push(`- ${f.name} (${f.rel}): ${c.role} · ${said(c)} · task id ${c.id}`);
    L.push(`Don't edit those files until that task is finished; work on other files first. To wait: node "${SCRIPT}" wait --task ${me} --on <that task id> (100 seconds at a time; once it's finished you can edit them).`);
  } else L.push("Overlap: no task in progress shares these files. You can work at the same time.");
  if (left.length) {
    L.push("Files with lines that a finished task left uncommitted (not yours: don't revert them, don't put these files in your commit, and note it in the § of your final report):");
    for (const { c, f } of left) L.push(`- ${f.name} (${f.rel}, ${f.lines} lines): ${c.role} · ${said(c)}`);
  }
  if (nearTangled.length) { L.push("Nearby tasks (weak overlap, no need to wait): another task is editing a place that calls these files."); for (const { c, p } of nearTangled.slice(0, 5)) L.push(`- ${basename(p)}: ${c.role} · ${said(c)}`); }
  if (near.length) L.push(`Places that call these files (check them too if you change something): ${near.slice(0, 10).map((p) => relative(repoOf(repos, p) ?? "/", p)).join(", ")}`);
  if (specs.length) { L.push("Promises made by the specs (don't break them):"); for (const s of specs) L.push(`- ${s}`); }
  if (tests.length) L.push(`Existing tests to run before you finish: ${tests.join(", ")}`);
  L.push(`When you finish, give one line per done criterion saying how you verified it: node "${SCRIPT}" done --task ${me} --check "criterion: how you verified it and the result"`);
  return L.join("\n");
}

/** Waits for the linked task to finish (up to max seconds at a time). When it finishes, writes "resume". */
export async function waitFor(h, a, o = {}) {
  const max = Math.min(Number(a.max ?? 100), 540) * 1000, step = o.step ?? 5000, t0 = Date.now();
  note(h, { kind: "wait", task: a.task, on: a.on });
  const running = () => { const t = readTasks(h).find((x) => x.id === a.on); return t ? t.status === "running" && (!t.aide || alive(t.aide)) : false; };
  while (running()) {
    if (Date.now() - t0 >= max) return `Still in progress (${a.on}). Work on another part, or wait again with the same command.`;
    await new Promise((r) => setTimeout(r, step));
  }
  note(h, { kind: "resume", task: a.task, on: a.on });
  return `It's finished (${a.on}). You can edit those files now: before editing, check with git status whether the changes that task left have been committed.`;
}

// ── Hook: before a role's Edit/Write ───────────────────────────────────────────────────────────────────
/** The hook's answer (with a reason if deny), otherwise null. Any error gives null (it does not block the work). */
export function hookDecide(input, o = {}) {
  try {
    if (!input?.agent_id) return null; // The main agent is left alone
    if (!/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(String(input.tool_name ?? ""))) return null;
    const h = o.home ?? aideHome();
    const raw = String(input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? "");
    if (!raw) return null;
    // Steps (steps.mjs): non-code files right here, code files after asking for a plan
    const steps = () => gate(input, { home: h });
    const abs = resolve(String(input.cwd ?? h), raw.replace(/^~(?=\/|$)/, homedir()));
    if (abs === h || abs.startsWith(h + "/")) return null; // Aide memory and work folders
    const repos = [...new Set(readProjects(h).flatMap((p) => p.repos))];
    const r = (repoOf(repos, abs) && treeOf(abs)) || repoOf(repos, abs); if (!r) return steps(); // Outside the project repository (a branch folder is itself a repository, D96)
    const rel = relative(r, abs);
    if (DOC.test(rel) || NOISE.test(rel) || !CODE.test(rel)) return steps(); // Documents, draft text, and logs are not asked for a plan
    if (isIgnored(r, rel)) return steps(); // Files git ignores (build output, logs)
    const me = String(input.agent_id), notes = readNotes(h);
    const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
    if (!notes.some((n) => n.kind === "plan" && n.task === me)) {
      return deny(`Aide workboard: before your first code edit, write down your plan once. One Bash call: node "${SCRIPT}" plan --task ${me} --plan "what and how (one line)" --done "criterion for calling it done 1" --done "criterion 2 (if any)" --files "full paths of the files you'll touch, comma-separated"${progress(h, me) ? "" : ` --role ${input.agent_type ?? "aide:coder"} --step "first step" --step "second" --step "third" (this task in ${MIN_STEPS}~${MAX_STEPS} steps)`}. The result shows the places that call those files, the promises in the specs, the tests to run, and any overlap with other tasks. Read it, then send the same edit again.`);
    }
    // Link: this file has uncommitted changes, and there is no record of this task touching it
    const st = repoState(r);
    const dirty = dirtyEntry(st, rel, abs);
    const mine = notes.some((n) => n.kind === "touch" && n.task === me && n.file === abs);
    if (dirty && !mine) {
      const b = board({ home: h, now: o.now, claudeProjects: o.claudeProjects });
      const meCard = b.cards.find((c) => c.id === me);
      const iTouched = meCard?.files.some((f) => f.repo === r && f.rel === rel && f.dirty);
      if (!iTouched) {
        const others = b.cards.filter((c) => c.id !== me && c.files.some((f) => f.repo === r && f.rel === rel && f.dirty));
        const busy = others.filter((c) => c.status === "doing" || c.status === "waiting" || c.status === "said");
        if (busy.length) {
          const c = busy[0];
          note(h, { kind: "blocked", task: me, on: c.id, file: abs });
          return deny(`Aide workboard: overlap. ${plainName(rel)}(${rel}) has uncommitted changes from another task that is in progress (${c.role} · ${said(c)}, task id ${c.id}). Edit this file after that task is finished: do other parts first, or to wait, run node "${SCRIPT}" wait --task ${me} --on ${c.id}`);
        }
        if (!notes.some((n) => n.kind === "ack" && n.task === me && n.file === abs)) {
          note(h, { kind: "ack", task: me, file: abs });
          const who = others.length ? `a finished task (${others[0].role} · ${said(others[0])})` : "someone (possibly outside Aide)";
          return deny(`Aide work board: ${plainName(rel)}(${rel}) has ${dirty.lines} changed lines left uncommitted by ${who}. Don't revert those lines; only add your own changes. Don't include this file in your commit, and note it in the § part of your final report. Once you've understood this, send the same edit again (it will go through this time).`);
        }
      }
    }
    const wait = steps();
    if (wait) return wait;
    note(h, { kind: "touch", task: me, file: abs });
    return null;
  } catch { return null; }
}
// ── When a role finishes: files left uncommitted are not just left there ───────────────────────────────────
/**
 * When Coder is about to finish and there are untracked files it edited, send it back once. If it can commit them itself, it commits without asking,
 * and if the user has to decide, it ends the final report with a question (that question appears in the Aide box with answer buttons).
 * For files that another finished task also has, commit them including the overlapping lines. Files overlapping with tasks that are in progress, waiting for an answer, or cut off are left for when that task finishes.
 * Answer: { decision: "block", reason } or null. Any error gives null.
 */
export function stopDecide(input, o = {}) {
  try {
    if (!input?.agent_id || input.stop_hook_active || !/(^|:)coder$/i.test(String(input.agent_type ?? ""))) return null;
    const msg = String(input.last_assistant_message ?? "");
    if (askOf(msg) || /다시 켜기 전에 여기까지/.test(msg)) return null;
    const h = o.home ?? aideHome(), me = String(input.agent_id);
    const b = board({ home: h, now: o.now, claudeProjects: o.claudeProjects });
    const mine = b.cards.find((c) => c.id === me);
    const own = [], shared = [];
    for (const f of mine?.files ?? []) {
      if (!f.dirty) continue;
      const others = b.cards.filter((c) => c.id !== me && c.files.some((x) => x.repo === f.repo && x.rel === f.rel && x.dirty));
      if (!others.length) own.push({ f, others });
      else if (others.every((c) => c.kind === "task" && c.status === "done" && c.why !== "stopped")) shared.push({ f, others });
    }
    // Each file only once (handoff line)
    const handed = new Set(readNotes(h).filter((n) => n.kind === "handoff" && n.task === me).map((n) => n.file));
    const todo = [...shared, ...own].filter(({ f }) => !handed.has(join(f.repo, f.rel)));
    if (!todo.length) return null;
    for (const { f } of todo) note(h, { kind: "handoff", task: me, file: join(f.repo, f.rel) });
    const commit = join(dirname(SCRIPT), "..", "..", "scripts", "commit-mine.mjs");
    return { decision: "block", reason: [
      "Aide work board: files you edited are still uncommitted. Don't finish and leave them like that:",
      ...todo.map(({ f, others }) => `- ${join(f.repo, f.rel)}${others.length ? ` (lines from other finished tasks overlap: ${others.map((c) => `${c.role} · ${said(c)}`).join(" / ")})` : ""}`),
      `1) If you can finish this yourself, do it without asking the user: read the lines with git diff, fix any failing tests, and once they pass, run node ${commit} -m "what you changed" file … in that repository's folder. If the lines from overlapping tasks are also complete, include them and say so in the commit message. If it's a temporary file you made, clean it up.`,
      "2) Only if the user has to decide (lines of unknown origin are mixed in, someone else's lines are unfinished, an instruction forbids committing, or you don't know whether to discard or keep them), end the first part of your final report with what is left, why, and your question, then write the §맥락 (context) and §답 (answer) lines: the Aide box will show that question.",
      "Don't touch any file you didn't edit; just note it in one line in your final report §. Don't revert anyone else's lines.",
    ].join("\n") };
  } catch { return null; }
}
const isIgnored = (r, rel) => { try { execFileSync("git", ["-C", r, "check-ignore", "-q", rel], { stdio: "ignore", timeout: 3000 }); return true; } catch { return false; } };

// ── Command line ────────────────────────────────────────────────────────────────────────────────────
function args(argv) {
  const a = { done: [], files: [], step: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith("--")) continue;
    const v = argv[i + 1] ?? ""; i++;
    const key = k.slice(2);
    if (key === "done") a.done.push(v);
    else if (key === "step") a.step.push(v);
    else if (key === "files") a.files.push(...v.split(",").map((s) => s.trim()).filter(Boolean));
    else a[key] = v;
  }
  return a;
}

if (startedDirectly(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const h = aideHome();
  if (cmd === "--hook") {
    try { const out = hookDecide(JSON.parse(readFileSync(0, "utf8") || "{}")); if (out) process.stdout.write(JSON.stringify(out)); } catch {}
  } else if (cmd === "--stop") {
    try { const out = stopDecide(JSON.parse(readFileSync(0, "utf8") || "{}")); if (out) process.stdout.write(JSON.stringify(out)); } catch {}
  } else if (cmd === "json") {
    process.stdout.write(JSON.stringify(board({ home: h })));
  } else if (cmd === "prompt") {
    const a = args(rest);
    process.stdout.write(promptBlock(board({ home: h }), a.role ? roleRepos(h, a.role) : null));
  } else if (cmd === "plan") {
    const a = args(rest);
    if (!a.task || !a.plan || !a.done.length || !a.files.length) { console.error('Required: --task ID --plan "one line" --done "criterion" --files "path, path"'); process.exit(1); }
    if (a.step.length) {
      if (a.step.length < MIN_STEPS || a.step.length > MAX_STEPS) { console.error(`There must be ${MIN_STEPS}~${MAX_STEPS} steps: write --step "…" that many times.`); process.exit(1); }
      setSteps(h, a.task, a.role ?? "", a.step);
      console.log(`Recorded ${a.step.length} steps. Each time you finish one: node "${join(dirname(SCRIPT), "steps.mjs")}" done --task ${a.task} --n <number>`);
    }
    console.log(plan(h, a));
  } else if (cmd === "wait") {
    const a = args(rest);
    if (!a.task || !a.on) { console.error("Required: --task ID --on ID of that task"); process.exit(1); }
    console.log(await waitFor(h, a));
  } else if (cmd === "turn") {
    const t = myTurn(board({ home: h }));
    process.stdout.write(rest.includes("--say") ? turnSay(t) + "\n" : JSON.stringify(t));
  } else if (cmd === "seen") {
    const a = args(rest);
    if (!a.task) { console.error("Required: --task ID [--how 답 (answer)]"); process.exit(1); }
    note(h, { kind: "seen", task: a.task, how: a.how ?? "" });
    console.log("Recorded on the board.");
  } else if (cmd === "done") {
    const a = args(rest);
    if (!a.task || !a.check) { console.error('Required: --task ID --check "criterion: how you verified it"'); process.exit(1); }
    note(h, { kind: "check", task: a.task, check: a.check });
    console.log("Recorded on the board.");
  } else {
    console.error("json | turn [--say] | seen --task ID | prompt | plan | wait | done | --hook");
    process.exit(1);
  }
}
