// 작업 보드 (2026-12-08, D56): 맡긴 일이 저절로 카드가 되고, 엮임이 보이는 보드. 커맨드 센터의 첫 화면이 이것을 그린다.
// 사용자 결정: 손으로 관리하지 않는 보드. 말로 시킨 일이 카드가 되고, 엮인 일은 기다리고, 진행이 실시간으로 보이는 것.
// 실측 근거: 지난 작업 기록. 섞인 사례 대부분은 이미 끝난 일이 커밋 안 하고 남긴 줄과
// 뒤에 온 일이 겹친 것이었고, 코더는 셸로도 고쳐서 대화 기록만으로는 놓친다. 그래서 엮임의 사실은 저장소의 지금 상태
// (git status)에서 읽고, 누가 고쳤는지는 기록(Edit/Write, 셸의 쓰기 명령)으로 붙인다.
//
// 읽는 것 (쓰지 않음): AIDE_HOME/tasks.jsonl (맡긴 일), 역할의 대화 파일, 프로젝트의 저장소(git), 같은 저장소의 다른 Claude 창 대화.
// 쓰는 것: AIDE_HOME/work/board/ 아래만. notes.jsonl (말함, 계획, 손댐, 기다림, 확인), scan.json (대화 파일 읽은 자리 캐시).
//
//   node workboard.mjs json                       보드 한 장 (커맨드 센터 /api/work-board)
//   node workboard.mjs prompt [--role aide:coder] 역할 지시 위에 붙일 글 (background.mjs가 씀)
//   node workboard.mjs plan --task ID --plan "…" --done "…" [--done "…"] --files "a, b" [--step "…" ×3~8 --role aide:coder]
//                                                 첫 수정 전 계획 (훅이 시킴). --step을 주면 단계 기록(steps.mjs)도 같이
//   node workboard.mjs wait --task ID --on OTHER [--max 100]                               엮인 일이 끝나기를 기다림
//   node workboard.mjs done --task ID --check "기준: 무엇으로 확인했는지"                    끝 기준 확인 한 줄
//   node workboard.mjs turn [--say]               확인 필요 (상자의 숫자, 말로 읽을 글)
//   node workboard.mjs seen --task ID [--how 답]   사용자가 보드에서 넘기거나 확인함: 확인 필요에서 뺀다
//   node workboard.mjs --hook                     역할의 Edit/Write 앞 훅 (stopguard.ts writeStopGuard)
//   node workboard.mjs --stop                     역할이 끝날 때 훅: 커밋 안 하고 남긴 파일은 Coder가 담거나 물음으로 끝냄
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
/** 보드에 올리는 일: 최근 36시간, 또는 커밋 안 한 줄이 남은 7일 안의 일 */
const WINDOW_MS = 36 * HOUR, TAIL_MS = 7 * 24 * HOUR;
/** 하는 중인데 역할의 대화 파일이 이만큼 조용하면 '멈춘 것' (2026-12-09 잰 값: 끝난 일 188건에서 일하는 중 가장 긴 조용함은
 *  가운데 0.3분, 99%가 9.7분, 가장 긴 것 9.9분). 다른 Claude 창이 '지금 고치는 중'인지도 이것으로 가른다. */
export const STALL_MS = 10 * 60_000;
const QUIET_MS = STALL_MS;
/** 셸 명령이 새 파일을 만들었다고 볼 수 있는 끝: 앞에서 도는 명령의 가장 긴 시간 (10분) */
const MADE_WITHIN_MS = 10 * 60_000;
/** 답을 기다리는 물음은 이만큼 '확인 필요'에 남는다. 2026-12-09 기록: 7일로 하면 32개였고, 하루 넘은 30개는 대부분 그 뒤
 *  같은 세션에서 이어진 일(물음의 답으로 맡긴 일)이 있었다. 답 기록(reply)은 12-07부터라 그전 물음은 답해도 안 닫혀 있다. */
const ASK_MS = 24 * HOUR;
/** 런타임 파일: 코드가 아니다 (기록, 캐시, 맥 폴더 표시) */
const NOISE = /(^|\/)\.DS_Store$|\.log$|^data\/|(^|\/)__pycache__\/|\.pyc$/;
/** 문서·시안 파일: 계획을 묻지 않는다. 엮임 선에는 든다 (2026-12-09, 전에는 뺐다). */
const DOC = /^docs\/|\.md$/;
/** 계획을 물을 코드 파일 */
const CODE = /\.(m?[jt]sx?|py|swift|html|css|json|sh|plist|toml|ya?ml)$/;

// ── 쉬운 이름과 영역 ─────────────────────────────────────────────────────────────────────────────
// 줄 위 라벨은 파일 경로가 아니라 쉬운 말이다 (사용자는 비개발자도 상정). 없으면 파일 이름.
const NAMES = [
  [/^cc\/app\.html$/, "커맨드 센터 화면"], [/^cc\/server\.py$/, "커맨드 센터 서버"], [/^cc\/(memmap|memview|memcheck)\.py$/, "기억 지도"],
  [/^services\/[^/]+\/service\.json$/, "화면 메뉴"], [/^cc\/aide\.py$/, "커맨드 센터의 에이드 칸"],
  [/^src\/cc\/main\.ts$/, "메인 두뇌"], [/^src\/cc\/prompts\.ts$/, "지시문"], [/^src\/coworker\.ts$/, "에이드 본체"],
  [/^src\/press-watch\.ts$/, "누름 감지"], [/MicLine\.swift$/, "마이크"], [/^helper\/Sources\/fnhelper\/Look\.swift$/, "상자 모양"],
  [/^helper\//, "상자 앱"], [/^src\/essay-bar\.ts$/, "서술형 버튼 줄"], [/^src\/essay-grounds\.ts$/, "서술형 근거"],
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
// 가로줄 = 영역 (음성, 상자, 기억, 채우기 …). 파일로 먼저, 없으면 말과 설명의 낱말로.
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

// ── 작은 도구 ──────────────────────────────────────────────────────────────────────────────────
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

/** 맡긴 일마다 마지막 상태 (같은 id의 줄을 앞에서부터 합침) */
export function readTasks(h) {
  const f = join(h, "tasks.jsonl"), last = new Map();
  if (!existsSync(f)) return [];
  for (const l of readFileSync(f, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try { const t = JSON.parse(l); if (t?.id) last.set(t.id, { ...last.get(t.id), ...t, first_at: last.get(t.id)?.first_at ?? t.at }); } catch {}
  }
  // 답 기록은 그 물음의 것이다: 같은 일이 이어져 답보다 뒤에 끝나면(새 끝 보고) 옛 답을 떼어, 새 물음이 답한 것으로 읽히지 않게 한다
  for (const t of last.values()) if (t.status === "done" && t.reply && Date.parse(t.reply.at) < Date.parse(t.at) + (Number(t.ms) || 0)) delete t.reply;
  return [...last.values()];
}

/** 프로젝트 (AIDE_HOME/projects/<id>/project.json): 이름과 저장소 */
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

// ── 대화 파일 읽기 (덧붙기만 하는 파일이라 읽은 자리부터만) ──────────────────────────────────────
/**
 * 셸 명령이 실제로 쓰는 파일 (명령에 적힌 글 그대로). 파일 이름이 적혀 있기만 한 것(읽기, 실행, 점검)은 넣지 않는다.
 * 넘겨 쓰기(>, tee), 제자리 고치기(sed -i, perl -i), 옮기기·지우기·되돌리기, 패치, 스크립트 안의 쓰기 호출.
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
  // 스크립트 안의 쓰기: 글자로 적힌 경로는 그대로, 이름(변수)으로 적힌 것은 그 이름에 넣은 글, 그것도 모르면 스크립트에 따옴표로 적힌 경로 모두
  const names = new Set();
  const calls = [
    /(?:writeFileSync|appendFileSync|writeFile|appendFile)\s*\(\s*(?:(["'`])([^"'`\n]+)\1|([A-Za-z_]\w*))/g,
    /\bopen\(\s*(?:(["'])([^"'\n]+)\1|([A-Za-z_]\w*))\s*,\s*(?:mode\s*=\s*)?["'](?:[wax]|r\+)/g,
    /(?:\bPath\(\s*(["'])([^"'\n]+)\1\s*\)|\b([A-Za-z_]\w*))\.write_(?:text|bytes)\s*\(/g,
  ];
  for (const rx of calls) for (const m of cmd.matchAll(rx)) { if (m[2]) add(m[2]); else names.add(m[3]); }
  // 셸 변수로 적힌 대상($f)은 그 변수에 넣은 글 (f=경로, for f in 경로 …)
  for (const t of [...out]) {
    const v = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(t)?.[1];
    if (!v) continue;
    for (const m of cmd.matchAll(new RegExp(`\\bfor\\s+${v}\\s+in\\s+([^;\\n]+)|(?:^|[;&\\s])${v}=("[^"\\n]*"|'[^'\\n]*'|[^\\s;&|]+)`, "g"))) for (const w of words(m[1] ?? m[2])) add(w);
  }
  let unknown = false;
  for (const n of names) {
    const set = [...cmd.matchAll(new RegExp(`(?<![\\w.])${n}\\s*=\\s*(?:(?:pathlib\\.)?Path\\(\\s*)?(["'\`])([^"'\`\\n]+)\\1(?!\\s*[+/])`, "g"))];
    for (const m of set) add(m[2]);
    // 함수의 인자로 받은 경로는 부르는 쪽에 적혀 있다
    if (!set.length || new RegExp(`\\b(?:def|function)\\s+\\w+\\s*\\([^)]*\\b${n}\\b`).test(cmd)) unknown = true;
  }
  if (unknown) for (const m of cmd.matchAll(/(["'`])([^"'`\s]*[\w-]\.\w{1,5})\1/g)) add(m[2]);
  return [...out];
}
/** 커밋하는 명령은 파일을 고치지 않는다 (파일 이름이 적혀 있어도) */
const COMMIT_CMD = /\bgit\s+(-C\s+\S+\s+)?commit\b|commit-mine\.mjs/;
/**
 * 맡긴 지시가 '이 결정으로 처리된다'고 가리키는 물음의 일 id. 확실한 것만: '처리한 물음: id' 줄이 있거나, 그 일의 대화 기록
 * 파일을 승인·제안을 말하는 줄에서 가리킬 때. 참고로만 가리킨 것은 아니다. 코드가 붙인 보드와 최근 대화는 보지 않는다.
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
 * 결정으로 처리된 물음: 아직 답 기록이 없는 물음을, 물은 뒤에 맡긴 일이 가리키면(citesOf) 닫는다. 답 기록이 있는데 보관함에
 * 남은 것도 닫는다. 지우는 것은 없고 notes에 적는다 (seen how "decided", unpark). 이 기능이 처음 돈 때(decide-since) 전의
 * 결정은 건드리지 않는다. 답: 닫힌 일 id의 Set.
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

/** 결정으로 닫힌 일 id (에이드 상자가 그 물음 카드를 치운다: src/box-tidy.ts) */
export const decidedIds = (h) => new Set(readNotes(h).filter((n) => n.kind === "seen" && n.how === "decided").map((n) => n.task));

/** 역할의 대화 줄에서 고른 것: 처음 지시(말 그대로), 고친 파일, 셸이 쓴 파일, 마지막 도구와 그 시각 */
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
        if (f) (acc.edits ??= {})[f] = at; // 파일 → 마지막으로 고친 시각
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
/** 대화 파일을 읽은 자리부터 이어 읽는다. cache: {path: {size, off, acc}} */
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

/** "사용자 말 그대로: "…"" 줄에서 사용자가 한 말 (메인이 지시 첫머리에 적는다: 공통 규칙). 없으면 [] */
export function wordsOf(prompt) {
  const m = String(prompt ?? "").match(/사용자\s*말\s*그대로[^\n:]*:\s*([\s\S]*?)(?:\n\s*\n|$)/);
  if (!m) return [];
  const q = [...m[1].matchAll(/"([^"\n]{2,})"|“([^”]{2,})”/g)].map((x) => x[1] ?? x[2]);
  return q.length ? q : [m[1].trim()].filter(Boolean);
}

// ── 끝 보고의 물음 (src/asks.ts questionIn과 같은 뜻, 모델 없이) ─────────────────────────────────────────
const ASKING = /[?？]|까요|해\s?주세요|눌러\s?주세요/;
const OPEN_Q = /어느|어떤|어떻게|무엇|무슨|뭐|뭘|몇|어디|언제|누구|아니면/;
const YES_NO = /(까요|까|래요|나요|죠|겠어요)\s*[?？]?\s*$/;
/** 보는 법을 묻는 물음 (코드가 붙이는 '둘러보기 / 말로 설명'): 사람이 막는 일이 아니다 */
const VIEW_Q = /둘러\s?볼까요|보여\s?드릴까요|말로\s?설명할까요|or just tell you\?|want a tour\?/i;
const IF_THEN_TELL = /^[^?？]*면[^?？]*(말해|말씀해|알려)\s?주세요[.!]?\s*$/;
/**
 * 끝 보고가 물음으로 끝나면 그 물음: 소리 부분 첫 줄의 마지막 문장(따옴표 속 물음은 아님). '§답 긍정 | 아니요'가 있으면 그 이름.
 * yes가 ""면 네/아니요로 답할 수 없는 열린 물음이다. 없으면 null.
 */
export function askOf(summary) {
  const raw = String(summary ?? ""), head = raw.split("§")[0].split("\n")[0].replace(/\*\*|__|`/g, "").trim();
  const last = (head.split(/(?<=[.?？!。])\s+/).pop() ?? "").trim();
  const u = last.replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’/g, "“”");
  if (!last || !ASKING.test(u) || IF_THEN_TELL.test(u) || VIEW_Q.test(u)) return null;
  const ctx = raw.split("\n").map((l) => /^\s*§\s*맥락[:\s]+(.+)$/.exec(l)?.[1]).filter(Boolean)[0] ?? "";
  const ans = raw.split("\n").map((l) => /^\s*§\s*답[:\s]+([^|\n]+)\|([^|\n]+)$/.exec(l)).filter(Boolean).pop();
  let yes = "", no = "";
  // 둘 중 고르는 물음에는 네 · 아니요를 붙이지 않는다 (src/choice.mjs): 보드는 '보기 · 넘기기'
  const choice = isChoice(head);
  if (ans && !(choice && /^(네|예)$/.test(ans[1].trim())) && !(choice && /^(아니(요|오)?|아뇨)$/.test(ans[2].trim()))) { yes = clip(ans[1], 14); no = clip(ans[2], 14); }
  else if (!choice && YES_NO.test(last) && !OPEN_Q.test(last)) { yes = "네"; no = "아니요"; }
  return { question: last, context: clip(ctx, 200), yes, no };
}

/**
 * 사용자 화면의 줄 (2026-12-09): mine 확인 필요 (need answer = 물음에 답, check = 끝났는데 남긴 줄을 확인) · running 진행 중 ·
 * stuck 멈춘 것 (stall = 오래 조용함, cut = 끊김, limit = 사용 한도) · done 화면에 안 보임.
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

// ── 저장소의 지금 상태 ─────────────────────────────────────────────────────────────────────────
/** 커밋 안 한 파일과 줄 수. 새 파일(추적 안 함)은 줄 수 전체. 런타임 파일은 뺀다. */
export function repoState(repo) {
  const files = new Map(), untrackedDirs = [];
  const st = git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]);
  if (!st && !existsSync(join(repo, ".git"))) return { repo, files, untrackedDirs, ok: false };
  const parts = st.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]; if (!e) continue;
    const code = e.slice(0, 2), rel = e.slice(3);
    if (/^R|^C/.test(code)) i++; // 옮긴 파일은 뒤에 옛 이름이 한 칸 더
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

/** 한 파일이 지금 커밋 안 한 변경인가 (새 폴더 안의 새 파일도) */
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

// ── 보드 ───────────────────────────────────────────────────────────────────────────────────────
/**
 * 보드 한 장. o.now (시험용 시각), o.home (AIDE_HOME), o.claudeProjects (다른 Claude 창의 대화 폴더, 시험용).
 * 카드 열: said 말한 것 · doing 하는 중 · waiting 기다림 · done 끝남.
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

  // 카드: 맡긴 일
  const cards = [];
  for (const t of tasks) {
    const at = Date.parse(t.at ?? t.first_at ?? "") || 0;
    const sc = t.session_file ? scanFile(t.session_file, cache) : null;
    const quietMs = sc?.mtime ? now - sc.mtime : t.runner === "project" && at ? now - at : Infinity; // its chat file comes a moment after its start
    cards.push({ id: t.id, kind: "task", t, sc, at, quietMs });
  }
  // 말한 것: 메인이 맡긴 순간(background.mjs의 said 줄)인데 아직 일로 안 잡힌 것. 2분 지나면 버린다.
  for (const n of notes.filter((x) => x.kind === "said")) {
    const at = Date.parse(n.at) || 0;
    if (now - at > 120_000) continue;
    const started = cards.some((c) => c.kind === "task" && Math.abs(c.at - at) < 120_000 && String(c.t.goal ?? "").startsWith(String(n.desc ?? "").slice(0, 60)));
    if (!started) cards.push({ id: `said-${n.call ?? at}`, kind: "said", n, at, quietMs: now - at });
  }

  // 다른 Claude 창 (데스크톱 세션): 같은 저장소 폴더의 대화 가운데 에이드가 아닌 것. 커밋 안 한 줄을 가진 것만 카드가 된다.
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

  // 새 파일(추적 안 함)은 명령 글만으로 주인을 정하지 않는다: 그 명령 뒤로 파일이 바뀐 적이 없거나, 파일이 명령보다 한참 뒤에
  // 생겼으면 그 명령이 쓴 것이 아니다 (2026-12-10: 시험 코드를 고치는 명령에 적힌 이름이 시험이 남긴 파일에 붙었다)
  const couldWrite = (abs, at) => {
    const r = repoOf(repos, abs), t = Date.parse(at ?? "") || 0; if (!r || !t) return true;
    const st = states.get(r), rel = relative(r, abs);
    if (!st.files.get(rel)?.untracked && !st.untrackedDirs.some((d) => rel.startsWith(d))) return true;
    try { const s = statSync(abs); return s.ctimeMs >= t - 2000 && s.birthtimeMs <= t + MADE_WITHIN_MS; } catch { return true; }
  };
  // 누가 어느 파일을 고쳤나: Edit/Write, 셸 명령이 실제로 쓴 파일(writeTargets). 읽거나 돌리기만 한 것은 아니다. 마지막으로 손댄 시각과 함께.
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
      // 상대 경로는 저장소 뿌리에서 본 이름 그대로인 안 담긴 파일만 (tour.json이 docs/…/tour.json에 걸리지 않게)
      for (const [r, st] of states) if (st.files.has(t) && couldWrite(join(r, t), b.at)) add(join(r, t), "shell", b.at);
    }
    return files;
  };
  const all = [...cards, ...outside];
  for (const c of all) c.files = claim(c);

  // 커밋 안 한 줄의 주인: 지금 커밋 안 한 변경이 있는 파일을, 그 파일의 마지막 커밋보다 뒤에 손댄 일.
  // (전에 고치고 커밋한 일은 주인이 아니다. 남이 그 줄까지 커밋했어도 주인이 아니다.)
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
    if (!e || f.t <= (lastCommit.get(k) ?? 0) + 2000) continue; // 커밋 시각은 초 단위라 2초 여유
    f.dirty = true; f.lines = e.lines;
    if (!owners.has(k)) owners.set(k, []);
    owners.get(k).push(c.id);
  }

  // 계획, 기다림, 확인 (작업 보드 notes)
  const plans = new Map(), waits = new Map(), checks = new Map(), seen = new Set(), seenAt = new Map();
  // 상자에서 "지금 듣기"를 기다리는 보고 (src/inbox.ts의 대기함): 커맨드 센터의 확인 필요 맨 위에 선다
  const unheard = new Map((readJson(join(h, "work", "inbox.json"), []) || []).filter((i) => i?.task).map((i) => [i.task, i.at]));
  // 에이드 상자에서 보관함으로 옮긴 물음 (src/box-tidy.ts): 오래돼도 답할 때까지 확인 필요에 남는다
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

  // push 안 된 commit과 일의 연결: 일이 고친 파일마다 고친 뒤의 첫 commit이 아직 안 올라갔으면 그 일의 것
  const first = Math.min(now, ...all.flatMap((c) => [...c.files.values()].map((f) => f.t).filter(Boolean)));
  // not pushed: what no branch of the remote has (a branch folder has no upstream, D96)
  // a project with no remote has nowhere to send to: nothing of it waits for a push
  const unpushed = new Map(repos.map((r) => [r, new Set((git(r, ["remote"]).trim() ? git(r, ["rev-list", "HEAD", "--not", "--remotes"]) : "").split("\n").filter(Boolean))]));
  const history = new Map(); // repo → [{h, t, files}] 오래된 것부터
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
    // 보드에 올릴지: 최근 일, 지금 일, 커밋 안 한 줄이 남은 일
    const active = status !== "done" || (tail > 0 && !seen.has(c.id) && now - c.at < TAIL_MS);
    if (c.kind === "outside" && !tail) continue;
    const left = status === "done" ? unpushedOf(c) : [];
    if (!active && !left.length && !(now - c.at < WINDOW_MS) && !(tail && now - c.at < TAIL_MS)) continue;
    const areas = files.filter((f) => !f.doc).map((f) => f.area).filter(Boolean);
    const area = mode(areas) || areaOfWords(`${words.join(" ")} ${goal}`) || L("그 밖", "Other");
    const plan = plans.get(c.id);
    const proj = c.kind === "outside" ? projOfRepo(c.repo) : projOfPack(pack);
    // 응답 크기 (2026-12-08, 250KB·한글이라 실제 400KB 넘음): 오래된 끝난 일은 끝 보고를 빼고(칩에 첫 줄), 끝난 일의 파일은 안 담긴 것만
    const stale = status === "done" && !tail && now - c.at > 12 * HOUR;
    const shownFiles = status === "done" ? files.filter((f) => f.dirty) : files;
    // 단계 (steps.mjs): "4/8단계 · 30초째" 가 지금 도구 앞에
    const p = status === "doing" || status === "waiting" ? progress(h, c.id, now) : null;
    if (p && status === "doing" && c.quietMs <= STALL_MS) chip = `${progressLine(h, c.id, now)} · ${chip}`;
    const ln = laneOf({ id: c.id, kind: c.kind, status, why, quietMs: c.quietMs, tail, cut: c.t?.cut, look: !!c.t?.look }, { seen });
    const card = { id: c.id, kind: c.kind, status, why, chip, lane: ln.lane, need: ln.need ?? "", ask, role, pack, project: proj?.id ?? "", model, words: stale ? words.map((w) => clip(w, 200)) : words, goal, title,
      summary: stale ? "" : clip(summary, 800), files_more: files.length - shownFiles.length, at: new Date(c.at || now).toISOString(), quiet_min: Number.isFinite(c.quietMs) ? Math.round(c.quietMs / 60000) : null,
      steps: c.sc?.tools ?? 0, files: shownFiles, tail, area, page: !!c.t?.page, undone: !!c.t?.undone,
      plan: plan ? { plan: plan.plan, done: plan.done ?? [], files: plan.files ?? [], near: plan.near ?? [], specs: plan.specs ?? [], tests: plan.tests ?? [] } : null,
      step: p ? { n: Math.min(p.n, p.total), total: p.total, name: p.name, sec: Math.round(p.elapsedMs / 1000) } : null,
      // 상자에서 보관함으로 옮긴 물음 (box-tidy.ts "park"): 커맨드 센터가 따로 묶어 보여 준다
      parked: parked.has(c.id) ? { at: parked.get(c.id).at, question: parked.get(c.id).ask?.question ?? "", context: parked.get(c.id).ask?.context ?? "" } : null,
      hear: unheard.get(c.id) ?? null,
      unpushed: left.length ? { repos: [...new Set(left.map(([, r]) => r))], commits: left.map(([h]) => h) } : null,
      checks: checks.get(c.id) ?? [], waits_on: why.startsWith("on:") ? why.slice(3) : "",
      session: c.kind === "task" ? (c.t.session ?? "") : c.kind === "outside" ? c.session : "", agent: c.kind === "task" && c.t.session ? c.id : "" };
    out.push(card); byId.set(card.id, card);
  }

  // 엮임: 실선 = 같은 파일에 둘 다 손댔고 그 파일에 커밋 안 한 줄이 있음 (사실), 기다림.
  //       점선 = 계획한 파일이 다른 일의 커밋 안 한 파일이거나, 계획 때 찾은 '부르는 곳'이 다른 일이 고친 파일 (예측).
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
      if (A.lane === "done" || B.lane === "done") continue; // 화면에 없는 일과는 잇지 않는다 (역할 지시 글에는 꼬리로 있음)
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
  // 실선이 있는 쌍의 점선은 지운다
  for (const [k, e] of edges) if (e.kind === "weak" && edges.has(`${e.a}|${e.b}|strong`)) edges.delete(k);

  // 주인 모를 변경: 커밋 안 한 줄인데 어느 카드도 손댄 기록이 없는 것
  const claimed = new Set(owners.keys());
  const unknown = [];
  for (const [r, st] of states) for (const f of st.files.values()) {
    if (claimed.has(`${r}\0${f.rel}`)) continue;
    // 오래 묵은 새 파일(실험 결과, 내려받은 것)은 일이 아니다: 이틀 안에 생긴 것만
    if (f.untracked) { try { if (now - statSync(join(r, f.rel)).mtimeMs > 48 * HOUR) continue; } catch { continue; } }
    unknown.push({ repo: r, rel: f.rel, name: plainName(f.rel), lines: f.lines, doc: DOC.test(f.rel) });
  }

  const done = doneToday(tasks, now);
  try { mkdirSync(boardDir(h), { recursive: true }); const tmp = `${cacheFile}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(cache)); renameSync(tmp, cacheFile); } catch {}
  const order = { said: 0, doing: 1, waiting: 2, done: 3 };
  out.sort((a, b) => order[a.status] - order[b.status] || b.at.localeCompare(a.at));
  return { at: new Date(now).toISOString(), // 커맨드 센터의 프로젝트 탭: 개발 역할(Coder)이 있는 프로젝트는 늘 탭이 있고, 나머지는 보일 것이 있을 때만
    projects: projects.map((p) => ({ id: p.id, name: p.name, name_ko: p.name_ko ?? "", name_en: p.name_en ?? "", repos: p.repos, build: p.roles.includes("Coder") })),
    repos: mains.map((r) => ({ repo: r, name: basename(r), dirty: states.get(r)?.files.size ?? 0 })),
    cards: out, edges: [...edges.values()], unknown, done_today: done.length, done_ids: done };
}
/** 오늘(이 맥의 날짜) 끝난 맡긴 일의 id. 커맨드 센터의 '오늘 끝난 일 N'과 누르면 나오는 목록이 같은 것을 쓴다 */
function doneToday(tasks, now) {
  const day = new Date(now).toDateString();
  return tasks.filter((t) => t.status === "done" && new Date(Date.parse(t.at ?? "") || 0).toDateString() === day).map((t) => t.id);
}

// ── 확인 필요 (상자의 숫자, 말로 "확인할 거 뭐야?") ─────────────────────────────────────────────────────
/** 확인 필요 카드만, 오래된 것부터 (먼저 기다린 것이 위) */
export function myTurn(b) {
  const items = b.cards.filter((c) => c.lane === "mine").sort((x, y) => x.at.localeCompare(y.at))
    .map((c) => ({ id: c.id, role: c.role, need: c.need, question: c.ask?.question ?? "", what: clip(c.goal || c.title || c.words[0] || "", 60), at: c.at }));
  const stuck = b.cards.filter((c) => c.lane === "stuck").length;
  return { n: items.length, items, stuck };
}
/** 소리로 읽을 글 (메인이 그대로 읽는다) */
export function turnSay(t) {
  if (!t.n) return L(`지금 확인할 일은 없어요.${t.stuck ? ` 멈춘 일은 ${t.stuck}개 있어요.` : ""}`, `Nothing needs you right now.${t.stuck ? ` Stopped pieces of work: ${t.stuck}.` : ""}`);
  const out = [L(`확인 필요가 ${t.n}개예요.`, `Things that need you: ${t.n}.`)];
  for (const i of t.items.slice(0, 5)) out.push(i.need === "answer" ? L(`${i.role}가 물어요: ${i.question}`, `${i.role} asks: ${i.question}`) : L(`${i.role}의 '${i.what}'은 끝났는데 확인해 주세요.`, `${i.role}'s "${i.what}" is done; please check it.`));
  if (t.n > 5) out.push(L(`나머지 ${t.n - 5}개는 작업 보드에 있어요.`, `The other ${t.n - 5} are on the work board.`));
  if (t.stuck) out.push(L(`멈춘 일도 ${t.stuck}개 있어요.`, `Stopped pieces of work: ${t.stuck}.`));
  return out.join(" ");
}
const mode = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ""; };

// ── 역할 지시 위에 붙일 보드 ───────────────────────────────────────────────────────────────────
/** 역할의 저장소 (그 역할 파일의 "[이 팩의 저장소]" 줄). 모르면 null = 모든 저장소 */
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
const fileList = (fs, n = 4) => fs.slice(0, n).map((f) => `${f.name}(${f.rel}${f.lines ? ` ${f.lines}줄` : ""})`).join(", ") + (fs.length > n ? ` 외 ${fs.length - n}` : "");
/** 보드의 글 (역할 지시 첫머리). 저장소가 상관없거나 볼 것이 없으면 "" */
export function promptBlock(b, repos = null) {
  const inRepo = (f) => !repos || repos.includes(f.repo);
  const lines = [];
  const act = b.cards.filter((c) => c.status !== "done" && c.kind !== "outside");
  for (const c of act) {
    const fs = c.files.filter((f) => f.dirty && inRepo(f));
    if (repos && !fs.length && !(c.plan?.files ?? []).some((f) => repos.some((r) => f.startsWith(r + "/")))) continue;
    const st = { said: "맡김", doing: "하는 중", waiting: "기다림" }[c.status];
    lines.push(`- ${st} · ${c.role} · ${said(c)}${fs.length ? ` · 고친 파일: ${fileList(fs)}` : ""}${c.plan ? ` · 계획: ${clip(c.plan.plan, 80)}` : ""} (일 id ${c.id})`);
  }
  const left = b.cards.filter((c) => c.status === "done" && c.kind === "task" && c.files.some((f) => f.dirty && inRepo(f)));
  for (const c of left) lines.push(`- 끝났는데 커밋 안 한 줄 · ${c.role} · ${said(c)} · ${fileList(c.files.filter((f) => f.dirty && inRepo(f)))}`);
  for (const c of b.cards.filter((c) => c.kind === "outside")) {
    const fs = c.files.filter((f) => f.dirty && inRepo(f)); if (!fs.length) continue;
    lines.push(`- 에이드 밖 다른 Claude 창${c.status === "doing" ? "(지금 고치는 중)" : ""} · "${clip(c.title, 60)}" · ${fileList(fs, 6)}`);
  }
  const unk = b.unknown.filter((f) => (!repos || repos.includes(f.repo)) && !f.doc);
  if (unk.length) lines.push(`- 누가 고쳤는지 모르는 커밋 안 한 변경: ${unk.slice(0, 8).map((f) => f.rel).join(", ")}${unk.length > 8 ? ` 외 ${unk.length - 8}` : ""}`);
  if (!lines.length) return "";
  return [
    "[지금 작업 보드: 에이드가 맡긴 다른 일과 저장소의 커밋 안 한 변경. 코드가 방금 실제 기록과 git에서 읽었어]",
    ...lines,
    "위 파일의 남의 변경은 되돌리거나 네 커밋에 섞지 마. 하는 중인 일과 같은 파일을 고쳐야 하면 다른 부분부터 하고, 코드를 고치는 일이면 첫 수정 때 훅이 계획과 엮임 확인을 시켜.",
    "",
  ].join("\n");
}

// ── 계획 (첫 수정 전): 부르는 곳, 스펙 약속, 시험, 다른 일과의 엮임 ─────────────────────────────────
const SRC_GLOBS = ["*.ts", "*.mts", "*.mjs", "*.js", "*.py", "*.swift", "*.html"];
/** 이 파일을 부르는 곳 (같은 저장소에서 이름이 낱말로 나오는 코드 파일). 실험·문서 폴더는 뺀다. */
export function callers(repo, rel, n = 10) {
  const base = basename(rel).replace(/\.[^.]+$/, "");
  if (base.length < 3) return [];
  return git(repo, ["grep", "-l", "-w", "-F", "-e", base, "--", ...SRC_GLOBS]).split("\n").filter((f) => f && f !== rel && !/archeval|^docs\/|node_modules/.test(f)).slice(0, n);
}
/** 스펙이 이 파일에 건 약속 (aide 저장소 docs/spec에서 경로가 나오는 줄; 결정 기록이면 그 결정 제목) */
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
/** 돌릴 시험: 이 파일 이름이 나오는 시험 파일 */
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
  // 부르는 곳을 하는 중인 다른 일이 고쳤으면 약한 엮임
  const nearTangled = [];
  for (const p of near) for (const c of b.cards) if (c.id !== me && c.status !== "done" && c.files.some((x) => `${x.repo}/${x.rel}` === p)) nearTangled.push({ c, p });
  note(h, { kind: "plan", task: me, plan: a.plan, done: a.done, files, near: near.slice(0, 20), specs, tests });
  const L = [];
  L.push(`계획을 보드에 적었어 (일 ${me}).`);
  if (tangled.length) {
    L.push("엮임 (순서대로 해야 함): 하는 중인 다른 일이 이 파일에 커밋 안 한 변경을 갖고 있어.");
    for (const { c, f } of tangled) L.push(`- ${f.name} (${f.rel}): ${c.role} · ${said(c)} · 일 id ${c.id}`);
    L.push(`그 파일은 그 일이 끝날 때까지 고치지 말고, 다른 파일부터 해. 기다리려면: node "${SCRIPT}" wait --task ${me} --on <그 일 id> (한 번에 100초, 끝나면 다시 고쳐도 돼).`);
  } else L.push("엮임: 하는 중인 다른 일과 같은 파일은 없어. 동시에 해도 돼.");
  if (left.length) {
    L.push("끝난 일이 커밋 안 하고 남긴 줄이 있는 파일 (네 것이 아님: 되돌리지 말고, 네 커밋에 이 파일을 넣지 말고 끝 보고 §에 적어):");
    for (const { c, f } of left) L.push(`- ${f.name} (${f.rel}, ${f.lines}줄): ${c.role} · ${said(c)}`);
  }
  if (nearTangled.length) { L.push("가까운 일 (약한 엮임, 기다릴 필요는 없음): 이 파일을 부르는 곳을 다른 일이 고치는 중이야."); for (const { c, p } of nearTangled.slice(0, 5)) L.push(`- ${basename(p)}: ${c.role} · ${said(c)}`); }
  if (near.length) L.push(`이 파일을 부르는 곳 (바꾸면 같이 봐): ${near.slice(0, 10).map((p) => relative(repoOf(repos, p) ?? "/", p)).join(", ")}`);
  if (specs.length) { L.push("스펙이 건 약속 (깨지 마):"); for (const s of specs) L.push(`- ${s}`); }
  if (tests.length) L.push(`끝내기 전에 돌릴 기존 시험: ${tests.join(", ")}`);
  L.push(`끝낼 때 끝 기준마다 무엇으로 확인했는지 한 줄씩: node "${SCRIPT}" done --task ${me} --check "기준: 확인한 방법과 결과"`);
  return L.join("\n");
}

/** 엮인 일이 끝나기를 기다린다 (한 번에 max초). 끝나면 "resume"을 적는다. */
export async function waitFor(h, a, o = {}) {
  const max = Math.min(Number(a.max ?? 100), 540) * 1000, step = o.step ?? 5000, t0 = Date.now();
  note(h, { kind: "wait", task: a.task, on: a.on });
  const running = () => { const t = readTasks(h).find((x) => x.id === a.on); return t ? t.status === "running" && (!t.aide || alive(t.aide)) : false; };
  while (running()) {
    if (Date.now() - t0 >= max) return `아직 하는 중이야 (${a.on}). 다른 부분을 하거나 같은 명령으로 다시 기다려.`;
    await new Promise((r) => setTimeout(r, step));
  }
  note(h, { kind: "resume", task: a.task, on: a.on });
  return `끝났어 (${a.on}). 이제 그 파일을 고쳐도 돼: 고치기 전에 그 일이 남긴 변경이 커밋됐는지 git status로 봐.`;
}

// ── 훅: 역할의 Edit/Write 앞 ───────────────────────────────────────────────────────────────────
/** 훅의 답 (deny면 이유와 함께), 아니면 null. 어떤 오류든 null (일을 막지 않는다). */
export function hookDecide(input, o = {}) {
  try {
    if (!input?.agent_id) return null; // 메인은 손대지 않는다
    if (!/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(String(input.tool_name ?? ""))) return null;
    const h = o.home ?? aideHome();
    const raw = String(input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? "");
    if (!raw) return null;
    // 단계 (steps.mjs): 코드가 아닌 파일은 여기서 바로, 코드 파일은 계획을 물은 뒤에
    const steps = () => gate(input, { home: h });
    const abs = resolve(String(input.cwd ?? h), raw.replace(/^~(?=\/|$)/, homedir()));
    if (abs === h || abs.startsWith(h + "/")) return null; // 에이드 기억과 작업 폴더
    const repos = [...new Set(readProjects(h).flatMap((p) => p.repos))];
    const r = (repoOf(repos, abs) && treeOf(abs)) || repoOf(repos, abs); if (!r) return steps(); // 프로젝트 저장소 밖 (가지 폴더는 그 자체가 저장소, D96)
    const rel = relative(r, abs);
    if (DOC.test(rel) || NOISE.test(rel) || !CODE.test(rel)) return steps(); // 문서, 시안 글, 기록은 계획을 묻지 않는다
    if (isIgnored(r, rel)) return steps(); // git이 무시하는 파일 (빌드 결과, 기록)
    const me = String(input.agent_id), notes = readNotes(h);
    const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
    if (!notes.some((n) => n.kind === "plan" && n.task === me)) {
      return deny(`에이드 작업 보드: 코드를 처음 고치기 전에 계획을 한 번 적어 줘. Bash 한 번: node "${SCRIPT}" plan --task ${me} --plan "무엇을 어떻게 (한 줄)" --done "끝났다고 볼 기준 1" --done "기준 2 (있으면)" --files "건드릴 파일의 전체 경로, 쉼표로"${progress(h, me) ? "" : ` --role ${input.agent_type ?? "aide:coder"} --step "첫 단계" --step "둘째" --step "셋째" (이 일을 ${MIN_STEPS}~${MAX_STEPS}단계로)`}. 결과로 그 파일을 부르는 곳, 스펙의 약속, 돌릴 시험, 다른 일과의 엮임이 나와. 읽고 나서 같은 고치기를 다시 보내.`);
    }
    // 엮임: 이 파일에 커밋 안 한 변경이 있는데 이 일이 손댄 기록이 없다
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
          return deny(`에이드 작업 보드: 엮임. ${plainName(rel)}(${rel})에는 지금 하는 중인 다른 일(${c.role} · ${said(c)}, 일 id ${c.id})의 커밋 안 한 변경이 있어. 이 파일은 그 일이 끝난 뒤에 고쳐: 다른 부분부터 하거나, 기다리려면 node "${SCRIPT}" wait --task ${me} --on ${c.id}`);
        }
        if (!notes.some((n) => n.kind === "ack" && n.task === me && n.file === abs)) {
          note(h, { kind: "ack", task: me, file: abs });
          const who = others.length ? `끝난 일(${others[0].role} · ${said(others[0])})이` : "누군가(에이드 밖일 수 있음)";
          return deny(`에이드 작업 보드: ${plainName(rel)}(${rel})에는 ${who} 커밋 안 하고 남긴 변경 ${dirty.lines}줄이 있어. 그 줄은 되돌리지 말고 네 변경만 더해. 이 파일은 네 커밋에 넣지 말고 끝 보고 §에 적어. 알았으면 같은 고치기를 다시 보내 (이번엔 통과해).`);
        }
      }
    }
    const wait = steps();
    if (wait) return wait;
    note(h, { kind: "touch", task: me, file: abs });
    return null;
  } catch { return null; }
}
// ── 역할이 끝날 때: 커밋 안 하고 남긴 파일은 그냥 두지 않는다 ───────────────────────────────────
/**
 * Coder가 끝내려는데 자기가 고친 안 담긴 파일이 있으면 한 번 돌려보낸다. 스스로 담을 수 있으면 묻지 않고 commit하고,
 * 사용자가 정해야 하면 끝 보고를 물음으로 끝낸다 (그 물음은 에이드 상자에 답 버튼과 함께 뜬다).
 * 끝난 다른 일도 갖고 있는 파일은 겹친 줄까지 담는다. 하는 중·답을 기다리는·끊긴 일과 겹친 파일은 그 일이 끝날 때의 몫.
 * 답: { decision: "block", reason } 또는 null. 어떤 오류든 null.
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
    // 한 파일은 한 번만 (handoff 줄)
    const handed = new Set(readNotes(h).filter((n) => n.kind === "handoff" && n.task === me).map((n) => n.file));
    const todo = [...shared, ...own].filter(({ f }) => !handed.has(join(f.repo, f.rel)));
    if (!todo.length) return null;
    for (const { f } of todo) note(h, { kind: "handoff", task: me, file: join(f.repo, f.rel) });
    const commit = join(dirname(SCRIPT), "..", "..", "scripts", "commit-mine.mjs");
    return { decision: "block", reason: [
      "에이드 작업 보드: 네가 고친 파일이 커밋 안 된 채 남아 있어. 남겨 두고 끝내지 마:",
      ...todo.map(({ f, others }) => `- ${join(f.repo, f.rel)}${others.length ? ` (끝난 다른 일의 줄이 겹침: ${others.map((c) => `${c.role} · ${said(c)}`).join(" / ")})` : ""}`),
      `1) 스스로 끝낼 수 있으면 사용자에게 묻지 말고 끝내: git diff로 줄을 읽고, 시험이 실패하면 고치고, 통과하면 그 저장소 폴더에서 node ${commit} -m "무엇을 바꿨는지" 파일 …. 겹친 일의 줄도 다 만든 것이면 함께 담고 커밋 말에 그렇다고 적어. 네가 만든 임시 파일이면 치워.`,
      "2) 사용자가 정해야만 하면(누가 남겼는지 모르는 줄이 섞임, 덜 만든 남의 줄, 지시가 커밋을 막음, 버릴지 남길지 모름) 끝 보고 첫 부분을 무엇이 왜 남았는지와 물음으로 끝내고 §맥락, §답 줄을 적어: 에이드 상자가 그 물음을 띄워.",
      "네가 고친 파일이 아니면 건드리지 말고 끝 보고 §에 한 줄만 적어. 남의 줄은 되돌리지 마.",
    ].join("\n") };
  } catch { return null; }
}
const isIgnored = (r, rel) => { try { execFileSync("git", ["-C", r, "check-ignore", "-q", rel], { stdio: "ignore", timeout: 3000 }); return true; } catch { return false; } };

// ── 명령 줄 ────────────────────────────────────────────────────────────────────────────────────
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
    if (!a.task || !a.plan || !a.done.length || !a.files.length) { console.error('필요한 것: --task ID --plan "한 줄" --done "기준" --files "경로, 경로"'); process.exit(1); }
    if (a.step.length) {
      if (a.step.length < MIN_STEPS || a.step.length > MAX_STEPS) { console.error(`단계는 ${MIN_STEPS}~${MAX_STEPS}개: --step "…"를 그만큼 적어.`); process.exit(1); }
      setSteps(h, a.task, a.role ?? "", a.step);
      console.log(`${a.step.length}단계를 적었어. 하나 끝낼 때마다: node "${join(dirname(SCRIPT), "steps.mjs")}" done --task ${a.task} --n <번호>`);
    }
    console.log(plan(h, a));
  } else if (cmd === "wait") {
    const a = args(rest);
    if (!a.task || !a.on) { console.error("필요한 것: --task ID --on 그 일 ID"); process.exit(1); }
    console.log(await waitFor(h, a));
  } else if (cmd === "turn") {
    const t = myTurn(board({ home: h }));
    process.stdout.write(rest.includes("--say") ? turnSay(t) + "\n" : JSON.stringify(t));
  } else if (cmd === "seen") {
    const a = args(rest);
    if (!a.task) { console.error("필요한 것: --task ID [--how 답]"); process.exit(1); }
    note(h, { kind: "seen", task: a.task, how: a.how ?? "" });
    console.log("보드에 적었어.");
  } else if (cmd === "done") {
    const a = args(rest);
    if (!a.task || !a.check) { console.error('필요한 것: --task ID --check "기준: 확인한 방법"'); process.exit(1); }
    note(h, { kind: "check", task: a.task, check: a.check });
    console.log("보드에 적었어.");
  } else {
    console.error("json | turn [--say] | seen --task ID | prompt | plan | wait | done | --hook");
    process.exit(1);
  }
}
