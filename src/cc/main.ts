// Aide as a Claude Code wrapper (VS_ARCH=cc, 2026-11-25; the user asked for this).
//   main  = one Claude Code session (Sonnet) per piece of work, kept open. It hands pack work to "pack:role" subagents
//           by itself (Claude Code's Agent tool), continues one with SendMessage, stops one with TaskStop.
//   role  = a subagent from the pack's plugin (packs.ts). It runs in the background; what it says at the end goes to the main
//           only (design: like LangGraph's supervisor, results return to the orchestrator), and the main tells the
//           user what is new. Its box shows who works, on which model, with which tools; a report that ends on a question
//           keeps its box open with the answer buttons until the user answers (src/asks.ts).
//   hands = tools on Aide's own tool server (/mcp/<key>) and the ab command. Guards live inside the hands.
//   tools = everything Claude Code itself gets (2026-11-26, the user asked for this): its default
//           tools and the user's claude.ai connectors (Gmail, Calendar, Drive, Notion, GitHub …), found with ToolSearch.
//           A tool that is not on the allowed list is asked about at Aide's own permit tool (permit(), below).
//   journal = one line + the path of the conversation when the work changes (v2/sessions.ts keeps it without photos).
//   sent  = after the Application Writer stops, code watches the tab it filled and writes "sent" to the journal when the
//           success screen shows (cc/sent.ts). The user presses the button; no model is asked.
import { held as chromeHeld } from "../chrome-consent.js";
import * as sendYes from "./sendgate.mjs";
import * as P from "../aide-paths.js";
import { spawn, type ChildProcess } from "node:child_process";
import { appliedOn } from "../applied.js";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { bus, emit, forgetShots } from "../events.js";
import { act, ladder } from "../act.js";
import { settings, tourReport, workMode, type WorkMode } from "../settings.js";
import * as mem from "../aide-memory.js";
import * as profile from "../profile.js";
import * as gate from "../memory-gate.js";
import * as instr from "../instr-sources.js";
import { registerMcp, unregisterMcp, type McpResult } from "../aide-mcp.js";
import { CLAUDE_BIN, AIDE_MCP_URL, claudeViaAide } from "../claude.js";
import type { Writable } from "node:stream";
import * as ctx from "../v2/context.js";
import * as sessions from "../v2/sessions.js";
import * as photos from "./photos.js";
import * as flow from "./flow.js";
import * as loaded from "./loaded.js";
import * as writing from "./writing-material.js";
import * as taskLog from "../tasks.js";
import { firstCall } from "./role-owner.js";
// @ts-ignore: a plain .mjs module (also the roles' hook)
import * as took from "./durations.mjs";
// @ts-ignore: a plain .mjs module (also the roles' commit tool)
import { takeStops } from "./autopush.mjs";
// @ts-ignore: a plain .mjs module
import { qaHandoff, smallCommits } from "./verify.mjs";
// @ts-ignore: a plain .mjs module: QA started by code, outside the main (D104)
import { QaRunner, startQaProcess, sessionFileOf, verdictOf } from "./qa-run.mjs";
import * as roleJournal from "./role-journal.js";
import { Requests } from "./request-journal.js";
// @ts-ignore: a plain .mjs module (also the stop guard's): a role's background shell runs outside its session
import * as detach from "./detach.mjs";
// @ts-ignore: plain .mjs shared with the hooks
import { labelOf as stepLabel, stepBrief } from "./steps.mjs";
// @ts-ignore: a plain .mjs module: the user's yes before remember (D-memask, 2026-12-09)
import * as memask from "./memask.mjs";
import { pageBlock, pageKey, readPage, seenApp, LOOK_MAX, PAGE_MAX, type Page } from "./page.js";
import { desktopAsync } from "../desktop.js";
// @ts-ignore plain ESM shared with the tool scripts
import * as tab from "../v2/tab.mjs";
import * as hand from "../v2/ab.js";
import * as browseTool from "./browse.js";
import { recoverTabs } from "../restart-tabs.js";
import * as essayBar from "../essay-bar.js";
import * as essayGrounds from "../essay-grounds.js";
import * as eyes from "../v2/eyes.js";
import * as salary from "./salary.js";
import * as floor from "../floor.js";
import { endsOnMark, holdForAnswer, type Verdict } from "../ask-end.js";
import { keptAsks } from "../box-store.js";
import * as sent from "./sent.js";
import { evalIn as chromeEvalIn } from "../chrome-ae.js";
import { runJxaViaHelper } from "../stage.js";
import * as company from "./company.js";
import { buildPlugins, THINK_MODEL, type RoleInfo } from "./packs.js";
import * as routing from "./routing.js";
import { sendsOut } from "./safety.js";
import { isJudgeAsk, judge, stopJudge } from "./judge.js";
import type { Judged } from "./judge.js";
import * as coach from "./coach-boxes.js";
import { firstUrl } from "./coach-boxes.js";
import { isApplyAsk, applyNow } from "./apply.js";
import { spoken } from "../speech.js";
import { followOf, pickEnded, splitSlip } from "../inbox.js";
import { parseAsk, askBody, isAskLine, isAnswer, isNo, viewAsk, type Ask } from "../asks.js";
import { screenFiles, needsRestart } from "../visual.js";
import { parseShow, isViewLabel, isViewYes, viewMode, reportKind, toldWork, seenAll, asksAgain, withoutViewQuestion, type Show, type Showing } from "../show.js";
import { checkTour, type TourCheck } from "../tour/check.js";
import { settle as settleOne, asksToDo, type Facts as SettleFacts } from "../settled.js";
import { keepForLater, projectOfPack } from "../later.js";
import { NO_AX } from "../cant-see.js";
import { MAIN, MODE, SPEC, MAIN_TOOLS, ROLE_TOOLS, PERMIT_TOOL, HANDED, PASSED, THINK } from "./prompts.js";
import { requestRestart, setSource, cutByRestart, DRAIN_SEEN, type Now as RestartNow } from "../restart.js";
import { AIDE_ROOT } from "../install-root.js";
import { enTitle } from "../en-guard.mjs";
import * as ownWork from "../project-work.js"; // the user's own Claude Code projects
import * as ownCards from "./project-cards.js";

const MAIN_MODEL = process.env.VS_MAIN_MODEL ?? "sonnet";
// When the main's model is busy (529 overloaded), Claude Code answers with this one instead (--fallback-model). 2026-12-07 the
// user: Sonnet was overloaded all morning while Opus answered fine, "make it switch over to Opus". VS_MAIN_FALLBACK="" turns it off.
const MAIN_FALLBACK = process.env.VS_MAIN_FALLBACK ?? "opus";
// Let in without asking. Everything else (the connectors, Claude Code's other tools) goes through permit().
const BUILTIN = ["Agent", "SendMessage", "TaskStop", "Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch", "ToolSearch"];
const PERMIT = "permit";
/** Mail goes out by the user's own press (the main prompt says so); a draft is fine. */
const SENDS_MAIL = /^mcp__[^_].*?(gmail|mail|outlook)[^_]*__(send\w*|reply\w*|forward\w*)$/i;
/** Who may use what (--permission-prompt-tool). Started wide on 2026-11-26: everything Claude Code can use is let in, and
 *  only sending mail is refused. Narrow it here when something goes wrong, not in a prompt. */
export function permit(tool: string, input: any): { behavior: "allow"; updatedInput: any } | { behavior: "deny"; message: string } {
  if (SENDS_MAIL.test(tool)) return { behavior: "deny", message: "Aide does not send mail. Leave it as a draft and tell the user, in one sentence, to send it themselves." };
  // the core's safety rule, whatever pack asks (safety.ts): sending, posting, submitting and paying are the user's
  if (sendsOut(tool)) return { behavior: "deny", message: "Aide does not send, post, submit or pay in the user's name. Prepare it (a draft) and tell the user, in one sentence, to do that step themselves." };
  return { behavior: "allow", updatedInput: input ?? {} };
}
const clean = (t: string) => String(t ?? "").replace(/\*\*|__|`/g, "").replace(/^\s*[-*]\s+/gm, "").replace(/\n{2,}/g, "\n").trim();
const ko = () => /^ko/i.test(String(process.env.VS_LOCALE ?? (settings() as any).locale ?? "ko"));
const L = (k: string, e: string) => (ko() ? k : e);
/** The same note the welcome page's "Show me the switch" writes: the helper app (Perms.swift) asks macOS once for it. */
function askSwitch(what: "accessibility" | "screen") {
  const dir = join(mem.AIDE_HOME(), "me");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "permissions-ask.json"), JSON.stringify({ ask: what, at: new Date().toISOString().replace(/\.\d+Z$/, "Z") }));
}
/** `by` for the main's words about a role's report: held while the user talks or is answered, like a role's words, and
 *  shown in Aide's box (coworker.ts say) */
export const REPORT_BY = "aide:report";
const ROLE_MODEL = process.env.VS_ROLE_MODEL ?? "sonnet";
/** The main may wait in front for a role (the old way, before D48). Off: the aide-core hook puts every main Agent call in the
 *  background. VS_MAIN_WAITS=1 brings the old way back (hook and code both read it). */
const MAIN_WAITS = process.env.VS_MAIN_WAITS === "1";
/** How long an interrupt may go unanswered before the main's process is ended (the Claude desktop app's own wait, 1.5 s) */
const INTERRUPT_MS = Number(process.env.VS_INTERRUPT_MS ?? 1500);
/** A user turn still in the main's stdin this long: Claude Code is not reading it (see hear) */
const INPUT_STUCK_MS = Number(process.env.VS_INPUT_STUCK_MS ?? 8000);
/** Command Center, where the Knowledge Map lives */
const CC_URL = () => (process.env.VS_COMMAND_CENTER ?? "http://127.0.0.1:8800").replace(/\/$/, "");
/** Words that mean "next" on the Knowledge Map (only used while a board with a held step is on screen) */
/** The main's Knowledge Map buttons: "Walk me through" (2026-12-06), and the older "지식 지도에 기록" ("record in the Knowledge Map") / "더 깊이" ("deeper") (old sessions). */
const KNOWMAP_OFFER = /walk\s*me\s*through|지식\s*지도|더\s*깊이|깊이/i;
const KNOWMAP_NEXT = /^(다음|다음\s*거|다음\s*걸음|다음\s*스텝|다음\s*단계|다음으로|계속|계속해|이어서|넘어가|넘어가자|응|어|네|그래|좋아|오케이|ok|okay|next)\s*(요|줘|해\s*줘|해요)?[\s.!?~]*$/i;
/** plain: no code shortcut (the user said the shortcut was wrong); note: told to the main with these words */
/** answer: a press on a role box's answer button (the words are "[답] role: label", [답] meaning "answer") */
export type HearOpts = { plain?: boolean; note?: string; answer?: { task: string; label: string } };
/** A role box's question that has not been answered (src/asks.ts). Kept past its work session: a closed one still shows. */
type OpenAsk = Ask & { show?: Show; task: string; who: string; session: string; log?: taskLog.Task };
/** The user's words or press that go to an open question, over one turn of the main. */
type Link = { task: string; answer: string; answers: boolean; no: boolean; started: { id: string; name: string }[]; said?: string; failed?: boolean };

/** Open a page in the user's Chrome (a press of "open and view": the user asked for it, so Chrome may come to the front). */
function openInChrome(url: string) {
  const target = url.startsWith("file://") ? decodeURIComponent(url.slice(7)) : url;
  try { spawn("open", ["-a", "Google Chrome", target], { stdio: "ignore", detached: true }).unref(); } catch {}
}

export type CcDeps = {
  /** by: the role's task id when a role's own words are read (its box speaks), absent for the main */
  say: (text: string, by?: string) => void;
  /** the main's retelling of finished roles' reports (who: the roles): it waits for the user's choice when they are in the
   *  middle of a conversation (src/inbox.ts). Absent: said like the main's words, by REPORT_BY. */
  report?: (text: string, who: string[], o?: { title?: string; answer?: boolean; task?: string; follows?: string; show?: Show; consented?: boolean }) => void;
  /** the user said yes to seeing a role's work: show it now (src/show.ts present) */
  tour?: (i: Showing) => void;
  shot:() => Promise<{ png?: string; where?: string } | null>;
  /** a screenshot taken now (look): the file a role opens with Read */
  freshShot?: () => Promise<{ file: string; why?: string } | null>;
  runTool?: (name: string, args: any) => Promise<McpResult>;
  /** a turn of the main failed (why: the error). true: the reason was told to the user here (src/login.ts) */
  failed?: (why: string) => Promise<boolean>;
  log?: (l: string) => void;
  /** Tests: another judge of whether the main's answer waits for the user's answer (src/ask-end.ts; default: the small model) */
  askEnd?: (text: string) => Verdict | Promise<Verdict>;
  /** Tests: stand-ins for hands that need the user's Chrome (read_posting, ats_map). */
  hands?: Record<string, (a: any) => Promise<McpResult>>;
  /** Tests: another answer from the permission check, to see a refusal hold without touching mail. */
  permit?: typeof permit;
  /** Tests: another ab command (a dry-run script). */
  ab?: string;
  /** Tests: the tab in front, instead of asking the user's Chrome. */
  tabInfo?: () => Promise<{ title?: string; url?: string }>;
  /** Tests: whether a hand's session is up (instead of its pid file). */
  handAlive?: (name: string) => boolean;
  /** The Chrome tab as it was when the talk key went down (cc/page.ts): url, title, text, fields. null: not read. */
  page?: () => Promise<Page | null>;
  /** Tests: the page the salary hand reads (instead of the bound tab) and its research (instead of a web search). */
  salaryPage?: () => Promise<{ url: string; title: string; text: string }>;
  researchSalary?: typeof eyes.researchSalary;
  /** Tests: the watch on the filled tab (instead of the user's Chrome). */
  watchSent?: typeof sent.watch;
  /** Tests: reading a posting's tab for recoverSent (instead of the user's Chrome). false: no recovery timer. */
  evalTab?: (url: string, expr: string) => Promise<string>;
  recoverSent?: false;
  /** Tests: the code checks of "let's apply" (cc/apply.ts), with a posting that is not a real one. */
  applyNow?: typeof applyNow;
  /** Tests: "open and view" without raising anything. */
  show?: (h: hand.Hand) => Promise<{ ok: boolean; send?: string; why?: string }>;
  /** Tests: another check of a role's tour scripts (src/tour/check.ts, a headless Chrome of its own) */
  checkTour?: (scripts: string[]) => Promise<TourCheck>;
  /** Tests: another way to open a page in the user's Chrome ("open and view" of a report whose tour failed its check) */
  openPage?: (url: string) => void;
  /** Tests: another start of a QA run (instead of `claude -p --agent <pack>:qa`, cc/qa-run.mjs). false: QA runs neither start
   *  nor boot (most tests). Absent: the real process, and runs cut by a restart start again a few seconds after Aide starts. */
  qaStart?: false | ((job: any) => any);
};
type Task = { /** the task this one was started from (inbox.ts followOf) */ follows?: string; /** the thinker (THINK): its report is the answer to the user's question */ think?: boolean; /** its button was pressed */ pressed?: boolean; /** screen files it changed in this run (src/visual.ts) */ screens?: Set<string>; /** the user asked it to show its work: what it brings back to see is shown without asking */ viewAsked?: boolean; /** sent back once to fix or write its tour script (src/tour/check.ts) */ tourBack?: number; id: string; who: string; info?: RoleInfo; model?: string; chip: ReturnType<typeof act>; running: boolean; orphan?: boolean; startedAt: number; tools: number; gather: boolean; log?: taskLog.Task;
  /** the Application Writer's hand (one per application, src/v2/ab.ts openHand) */
  hand?: string;
  /** the user (stop button, "stop") or the main (TaskStop) stopped it: its end is not a cut, so it is not picked up again */
  userStop?: boolean;
  /** the user closed its box ("I won't do it"): nothing of it is told or asked any more */
  dismissed?: boolean;
  /** the main's call it was started or continued by (cc/routing.ts) */
  call?: string;
  /** hand commands that put something into its tab (fill, pick, check, upload …), over all its runs: "open and view" only when > 0
   *  (2026-12-07: a Writer asked for a mail draft only got the button over an empty tab) */
  filled?: number;
  /** its tool calls not yet answered, by tool_use id (src/restart.ts: a restart never cuts a role in the middle of a change) */
  inflight?: Map<string, { name: string; input?: any; since: number }>;
  /** told to end for a restart (src/restart.ts drain): its end is a cut by the restart, picked up at the next start */
  drained?: boolean;
  /** the drain reached it: a tool call of it was turned down for the restart (src/restart.ts cutByRestart) */
  drainHit?: boolean };
/** One application being filled in its own background tab (2026-12-03: several at once, the user does other things). */
type HandState = hand.Hand & { task?: string; claimed?: boolean; watch?: { stop: () => void } | null };
/** A user turn written to the main, by the uuid it was written with: an interrupt that cancels it names it (cancel_queued). */
type Waiter = { uuid: string; done: (e: any) => void; words?: string; at?: number };
/** A role that ended and whose report the main has not retold yet. answer: the user is waiting for it (asked the thinker,
 *  or pressed its button). */
type Ended = { follows?: string; who: string; title?: string; text: string; answer: boolean; at: number; task?: string; /** ended for a restart: not read aloud */ drained?: boolean; /** its box was closed: not read aloud */ dismissed?: boolean; /** something to see (src/show.ts) */ show?: Show; consented?: boolean; /** the setting "words only": read without its "shall we look around?" */ plain?: boolean;
  /** its tour script is being checked (src/tour/check.ts): the report waits for it. true when settled: sent back to the role, never read */ check?: Promise<boolean> };
/** How long an ended answer may go untold before other reports stop waiting for it (a retelling that never came). */
const ANSWER_WAIT_MS = 120_000;
/** one piece of work as the journal keeps it, in the fields the journal already has (D41) */
type Entry = { title: string; did: string; not_done: string };
const entry = (title: unknown, did?: unknown, left?: unknown): Entry => {
  const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
  const not = clean(left);
  return { title: clean(title) || L("(정리 없음)", "(no summary)"), did: clean(did), not_done: /^(없음|없어|없다|-|none)\.?$/i.test(not) ? "" : not };
};
type Work = {
  id: string; key: string; cwd: string; p: ChildProcess; openedAt: number;
  /** the role cards as written when this session opened: what each role is started with (cc/loaded.ts) */
  cards?: Record<string, string>;
  /** what the session reads (its stdin) and how it ends: through Aide.app these are a named pipe and a TERM to that Aide */
  input: Writable; end: () => void; turns: number; switchTo: Entry | null;
  /** the main is in a turn the user did not start (a role's report, task-notification): seen from its events until its result */
  active?: boolean;
  /** an interrupt sent and not yet settled: the results it ends are not errors */
  interrupting?: boolean;
  /** answers to control requests (interrupt), by request id */
  ctl?: Map<string, (r: any) => void>;
  /** "retrying" chips while Claude Code retries a failed API call, by who is waiting ("main" or the role's Agent call id) */
  retry?: Map<string, ReturnType<typeof act>>;
  /** "tidying up the conversation" chip while the main's conversation is being compacted */
  compact?: ReturnType<typeof act>;
  /** Claude Code compacted this conversation at least once (kept across restarts) */
  compacted?: boolean;
  /** "shall I open a new one?" was asked: never again in this session (D38, D40; kept across restarts) */
  freshAsked?: boolean;
  /** the main marked the result at hand as finished ("§일끝 title | did | left", §일끝 meaning "work done"): its journal line. New words or a new role clear it */
  done?: Entry;
  /** a yes to "shall I open a new one?" reached the main as a turn: the session closes when that turn ends, with this journal line */
  closeAfter?: Entry;
  /** the model the main fell back to in this turn (--fallback-model), for the model log line at its result */
  fellBack?: string;
  /** the main was switched to MAIN_FALLBACK for the rest of this turn (busy), and goes back at its result */
  onFallback?: boolean;
  /** the page the last turn was given (cc/page.ts pageKey): the same page again is told in one line */
  lastPage?: string;
  tasks: Map<string, Task>; byToolUse: Map<string, Task>; lastText: Map<string, string>; waiters: Waiter[]; roles: Record<string, RoleInfo>;
  /** the main's Agent calls: was each one put in the background (separate) or waited for (gather)? keyed by tool_use id */
  bg: Map<string, boolean>;
  /** which role called a hand tool (seen in the stream as the call is made): the tool server is not told who calls */
  callers: { tool: string; task: string; at: number }[];
  /** the hand named in the main's instruction ("손: <name>", 손 meaning "hand"), by the Agent call's id, until its task starts */
  handByCall: Map<string, string>;
  /** the model the main picked for an Agent call (its model: "opus" / "haiku"), by the call's id */
  modelByCall: Map<string, string>;
  /** the main's Agent and SendMessage calls of the turn at hand, for the routing log (cc/routing.ts) */
  routed?: routing.Call[];
  /** roles the main started in the turn being heard (it must say so in a line) */
  handed: string[];
  /** roles that ended since the main last retold a report: named when it does (the inbox shows who finished) */
  ended: Ended[];
  /** set when new_work closed this session (its screenshots end there); the process lives on until its roles end */
  closedAt?: number; finished?: boolean;
  /** the work mode the main was told (Command Center → Aide → Settings); a change is told on the next turn */
  mode: WorkMode;
  /** shell commands put in the background (task_started that is not a role), until their task_notification: a resumed session
   *  does not get them back, so a restart asks first (src/restart.ts) */
  shells?: Map<string, { what: string; since: number; owner?: string; detached?: string }>;
};

/** How much of a command and of its output the history keeps (the log shows them under the row). */
const CODE_MAX = 20000, OUT_MAX = 6000;

/** A Bash call that drives the browser hand (ab), not a general command. */
const isHand = (cmd: string, ab: string) => cmd.includes(ab) || /(^|\s|\/)ab\s/.test(cmd) || /\/hands\/h[\w-]+\/ab\b/.test(cmd) || /\$\{?AB\}?\b/.test(cmd);

/** A hand command that puts something into the form (not reading, clicking around or screenshots). */
const FILLS = /(?:\$\{?\w+\}?|[^\s;&|]*ab(?:\.py)?)["']?\s+(fill|type|keyboard|pick|select|check|upload)\b/;

/** What a tool call looks like in the Aide box. Only what really ran is shown. */
export function label(name: string, a: any, ab: string): string {
  const n = String(name).split("__").pop()!;
  const cut = (s: any, k = 40) => String(s ?? "").replace(/\s+/g, " ").slice(0, k);
  if (n === "Bash") {
    const cmd = String(a?.command ?? "");
    if (isHand(cmd, ab)) {
      const verbs = [...cmd.matchAll(/(?:\$\{?\w+\}?|[^\s;&|]*ab(?:\.py)?)["']?\s+(fields|snapshot|fill|keyboard|pick|click|check|upload|screenshot|eval|tab|press|wait)\b/g)].map((m) => m[1]);
      if (!verbs.length) return L("손 쓰기", "Using the hand");
      const one = (v: string) => v === "fields" ? L("지원서 읽기", "Read form") : v === "snapshot" ? L("화면 구조 읽기", "Read page structure") : v === "fill" || v === "keyboard" ? L("칸 채우기", "Fill field")
        : v === "pick" ? L("선택지 고르기", "Pick option") : v === "click" ? L("누르기", "Click") : v === "check" ? L("체크하기", "Check box") : v === "upload" ? L("이력서 올리기", "Upload resume")
        : v === "screenshot" ? L("화면 찍기", "Screenshot") : v === "eval" ? L("페이지 확인", "Inspect page") : v === "tab" ? L("탭 따라가기", "Follow tab") : v === "press" ? L("키 누르기", "Press key") : v === "wait" ? L("기다리기", "Wait") : `ab ${v}`;
      const names = [...new Set(verbs.map(one))];
      return names.slice(0, 3).join(", ") + (verbs.length > 1 ? ` (${verbs.length})` : "");
    }
    // what the command is for, in Aide's own words ("first-pass filter by language, years of experience and job role"); the code itself opens under the row
    const why = String(a?.description ?? "").replace(/\s+/g, " ").trim();
    return why ? cut(why, 80) : `${L("명령", "Command")}: ${cut(cmd)}`;
  }
  const conn = /^mcp__claude_ai_(.+?)__(.+)$/.exec(String(name)); // a claude.ai connector: its own names, as they are
  if (conn) { const q = a?.query ?? a?.q ?? a?.title ?? a?.name; return `${conn[1].replace(/_/g, " ")} · ${conn[2].replace(/[_-]/g, " ")}${typeof q === "string" && q ? `: ${cut(q, 24)}` : ""}`; }
  const t: Record<string, () => string> = {
    ToolSearch: () => `${L("도구 찾기", "Find tool")}: ${cut(String(a?.query ?? "").replace(/^select:/, "").replace(/mcp__claude_ai_/g, "").replace(/__/g, " · "), 40)}`,
    ats_map: () => L("지도 부르기", "Load site map"), salary: () => L("연봉 조사", "Salary research"), company: () => `${L("회사 찾기", "Find company")}${a?.name ? `: ${cut(a.name, 24)}` : ""}`, read_posting: () => L("공고 읽기", "Read posting"), program_answer: () => L("확정한 답 쌓기", "Save confirmed answer"), program_row: () => `${L("지원 현황 고치기", "Update applications")}${a?.name || a?.id ? `: ${cut(String(a.name || a.id), 24)}` : ""}`, look: () => `${L("화면 보기", "Look at screen")}${a?.app ? ` · ${cut(String(a.app), 16)}` : ""}${a?.why ? `: ${cut(a.why, 40)}` : ""}`, read_session: () => a?.query ? `${L("지난 대화에서 찾기", "Search past conversation")}: ${cut(a.query, 24)}` : L("지난 대화 읽기", "Read past conversation"),
    recall: () => `${L("일지 찾기", "Search journal")}: ${cut(a?.query ?? a?.day, 24)}`, read_entry: () => L("일지 줄 읽기", "Read journal line"), new_work: () => L("새 일 시작", "New piece of work"), restart: () => a?.kind === "box" ? L("상자 다시 띄우기", "Restart the box") : L("에이드 다시 켜기 (역할 정리 → 말 끝나면)", "Restart Aide (roles wrap up, then after speech)"),
    remember: () => `${L("기억", "Remember")}: ${cut(a?.text, 30)}`, mac_script: () => `${L("Aide 권한으로 맥 조작", "Mac script as Aide")}: ${cut(a?.what ?? "", 30)}`, skill: () => `${L("스킬", "Skill")}: ${cut(a?.name, 20)}`,
    Read: () => `${L("파일 읽기", "Read file")}: ${cut(String(a?.file_path ?? "").split("/").pop(), 30)}`, Write: () => `${L("파일 쓰기", "Write file")}: ${cut(String(a?.file_path ?? "").split("/").pop(), 30)}`,
    Edit: () => `${L("파일 고치기", "Edit file")}: ${cut(String(a?.file_path ?? "").split("/").pop(), 30)}`, Glob: () => `${L("파일 찾기", "Find files")}: ${cut(a?.pattern, 30)}`, Grep: () => `${L("글 찾기", "Search text")}: ${cut(a?.pattern, 30)}`,
    WebSearch: () => `${L("웹 검색", "Web search")}: ${cut(a?.query, 30)}`, WebFetch: () => `${L("웹 읽기", "Read web page")}: ${cut(String(a?.url ?? "").replace(/^https?:\/\//, ""), 30)}`,
    SendMessage: () => L("역할에게 이어서 시킴", "Continue the role"), TaskStop: () => L("역할 멈춤", "Stop the role"), Agent: () => `${L("역할에게 맡김", "Hand to role")}: ${cut(a?.subagent_type, 40)}`,
  };
  return t[n]?.() ?? n;
}

/** The posting a page shows: LinkedIn's list page (search-results?currentJobId=N) is jobs/view/N, any other page itself. */
export function postingOf(url: string): string {
  const job = /linkedin\.com\/jobs\/[^?#]*\?(?:[^#]*&)?currentJobId=(\d+)/i.exec(url)?.[1];
  return job ? `https://www.linkedin.com/jobs/view/${job}/` : url;
}

export class Cc {
  private work: Work | null = null;
  /** Sessions new_work closed while a role was still at work: the role finishes (a half-filled form is worse than a late
   *  one), then the process ends and the session is tidied. */
  private closing = new Set<Work>();
  private get works(): Work[] { return [...(this.work ? [this.work] : []), ...this.closing]; }
  private static running(w: Work) { return [...w.tasks.values()].filter((t) => t.running); }
  private queue: Promise<void> = Promise.resolve();
  private tidy: Promise<unknown> = Promise.resolve();
  private ab: string;
  /** Applications being filled or waiting for the user's send, by hand name. */
  private hands = new Map<string, HandState>();
  /** Salary research started the moment the Writer first read a form with a salary field (2026-11-26, the user's choice):
   *  the search runs while the Writer fills the other fields. salary() takes it when the posting matches. */
  private early: { work: string; task: string; key: string; at: number; result: Promise<any> } | null = null;
  constructor(private d: CcDeps) {
    setSource(this); // src/restart.ts reads the roles at work, their tools in flight and background shells from here
    // hands still connected from before a restart (their tabs are filled forms waiting for the user): known again by name
    // (a role's page hand from browse is not an application: nobody continues it, its tab is closed)
    if (d.recoverSent !== false) void browseTool.closeStale().catch(() => {}).then(() => { for (const l of recoverTabs().lines) this.d.log?.(l); }).catch(() => {});
    for (const h of hand.hands()) if (h.kind !== "browse" && hand.handAlive(h.name)) this.hands.set(h.name, { ...h, claimed: true });
    // their written answers get the bar again (rewrite, less AI, sources: src/essay-bar.ts)
    if (d.recoverSent !== false) for (const h of this.hands.values()) if (/^https?:/.test(h.url) && !/\/\/(localhost|127\.0\.0\.1)[:/]/.test(h.url)) void hand.follow(h).catch(() => "").then(() => essayBar.watchHand(h.target, h.url, h.title)).catch(() => {});
    // what reaching the user's Chrome needs, said when it is needed (src/v2/ab.ts ensureMux): each wait resumes by itself
    hand.setOnNeed((need) => d.say(need === "disk"
      ? L("크롬에 붙으려면 Aide에 '전체 디스크 접근' 권한이 필요해요. 설정 창을 열었어요: 목록에서 Aide를 켜 주세요. 목록에 없으면 + 를 눌러 Finder에 보이는 Aide를 넣어 주세요. 켜시면 바로 이어서 할게요.",
        "To reach Chrome, Aide needs Full Disk Access. I opened Settings: turn Aide on in the list, or press + and add the Aide shown in Finder. I'll go on as soon as it's on.")
      : need === "debugging"
      ? L("크롬의 원격 디버깅이 꺼져 있어요. 크롬에 그 설정 탭을 열었어요: 켜 주시면 바로 이어서 할게요.", "Chrome's remote debugging is off. I opened its page in Chrome: turn it on and I'll go on.")
      : L("크롬에 '원격 디버깅 허용' 창이 뜨면 허용을 눌러 주세요. 크롬을 다시 켜기 전까지는 다시 묻지 않아요.", "Chrome will ask to allow remote debugging: press Allow. It won't ask again until Chrome restarts.")));
    this.ab = d.ab ?? new URL("../v2/bin/ab", import.meta.url).pathname;
    if (d.recoverSent !== false && !d.watchSent) { // presses made while Aide was off or after a watch ended (cc/sent.ts)
      const run = () => { this.recoverSent().catch((e) => this.d.log?.(`  (cc sent recover: ${e?.message ?? e})`)); };
      setTimeout(run, 15_000).unref?.(); setInterval(run, 10 * 60_000).unref?.();
    }
    setTimeout(() => this.instrSync(), 20_000).unref?.(); // at start too, not only when a session opens
    // QA runs by code, outside the main (D104): one per repository, a run cut by the last stop starts again now
    this.qa = new QaRunner({ home: () => mem.AIDE_HOME(), log: (l: string) => this.d.log?.(l),
      start: (job: any) => this.qaLaunch(job), onStart: (job: any) => this.qaStarted(job),
      onTool: (job: any, name: string, input: any) => this.qaTool(job, name, input), onEnd: (job: any, r: any) => this.qaEnded(job, r) });
    if (d.qaStart !== false && d.recoverSent !== false) setTimeout(() => { try { this.qa.boot(); } catch (e: any) { this.d.log?.(`  (QA restart failed: ${e?.message ?? e})`); } }, 8_000).unref?.();
    ownWork.setHost(ownCards.host({ say: (t) => this.d.say(t), report: this.d.report && ((t, who, o) => this.d.report!(t, who, o)), log: this.d.log }));
    if (d.recoverSent !== false) setTimeout(() => { try { ownCards.boot(); } catch (e: any) { this.d.log?.(`  (own projects: ${e?.message ?? e})`); } }, 8_000).unref?.();
    // the main's `question` tool on a role box's question (src/floor.ts act): a yes or an answer goes to the role by the
    // main's own SendMessage (the box closes when the role takes it up); no, skip: the box closes without the role
    floor.own("role", (a, q) => {
      if (!this.asks.has(q.id)) return false;
      if (this.asks.get(q.id)!.choice && (a === "yes" || a === "tell")) { this.pressAsk(q.id, a === "yes"); return a === "yes" ? "Code is starting the look-around." : "Code is reading that task's report aloud."; }
      if (a === "no" || a === "skip") { const toApply = coach.asksToApply(this.asks.get(q.id)!); this.closeAsk(q.id, "skipped", a === "no" ? L("아니요", "No") : L("넘김", "Skipped")); if (toApply && a === "no") this.closeCoach(coach.urlOf(q.id), "no", q.id); return "Closed that role's question. Don't continue that task."; }
      if (a === "later") { this.askState(q.id, "open"); return "Left the question in that role's box."; }
      return `Pass the user's answer to that role as is with SendMessage(to: "${q.id}").`;
    });
    // "shall I open a new one?" (offerFresh): a bare yes/no comes straight from floor.reply, other words through the main's `question`
    // "shall I remember this?" (memask.mjs pump): the yes saves the question's own line, whoever called remember
    floor.own("memory", (a, q, how) => memask.answer(floor, a, q, how, {
      save: (drawer: string, text: string) => void this.keepAsked(drawer, text),
      dropped: () => { if (how !== "main") queueMicrotask(() => this.d.say(L("네, 기억하지 않을게요.", "Okay, I won't keep it."))); },
    }) as any);
    floor.own("fresh", (a, q) => {
      const w = this.work;
      if (!w || q.data?.session !== w.id) return false;
      if (a !== "yes" && a !== "now") return "Carry on with this conversation as it is. Don't ask again whether to start a new one.";
      if (w.waiters.length || w.active) { w.closeAfter = q.data.summary; return "Close this conversation when this turn ends. From the next utterance on it's a new conversation. Answer in one sentence only."; }
      if (!this.freeToClose(w)) return false;
      this.closeWork(w, q.data.summary);
      return L("새 대화 열기", "Start a new conversation");
    });
  }

  /** Closing this session now loses nothing that could still be continued or told: no turn, no role at work, no background
   *  command (it ends with the process), no role's question waiting for its answer (only this session can SendMessage it),
   *  no report still to be told. Finished roles cannot be continued afterwards either: the question says so. */
  private freeToClose(w: Work): boolean {
    return !w.waiters.length && !w.active && !w.compact && !w.switchTo && !Cc.running(w).length && !w.shells?.size && !w.ended.length
      && !this.answerPending() && ![...this.asks.values()].some((q) => q.session === w.id && !(q.choice && !q.choice.then)); // how to see a result needs no role
  }

  /** Once a conversation has been compacted it has grown long (D40): when the result at hand is finished (the main's "§일끝", work done)
   *  and nobody is talking (`quiet`, coworker.ts), code asks once whether to start a new one. Once per session (D38).
   *  A "§일끝" that still names something left is work going on: nothing is asked, and a later one with nothing left may (D52). */
  offerFresh(quiet: boolean): boolean {
    // a line waiting for the user's yes is asked first, by code (memask.mjs, D77)
    if (quiet && memask.pump(floor, (t: string) => this.d.say(t))) return true;
    const w = this.work;
    if (!quiet || !w || !w.compacted || w.freshAsked || !w.done || w.done.not_done || floor.open() || !this.freeToClose(w)) return false;
    w.freshAsked = true;
    this.saveState(w);
    const had = w.tasks.size > 0 || (() => { try { return taskLog.latest().some((t) => t.session === w.id); } catch { return false; } })();
    const text = L(`대화가 길어져서 한 번 정리했어요.${had ? " 새로 열면 여기서 일한 역할은 이어 부르지 않고 새로 맡겨요." : ""} 새로 열까요?`,
      `This conversation got long and was tidied up once.${had ? " In a new one, roles that worked here are started afresh." : ""} Start a new one?`);
    floor.asked({ id: `fresh:${w.id}`, kind: "fresh", text, who: "Aide (you)", data: { session: w.id, summary: w.done } });
    this.d.say(text);
    return true;
  }

  get busy() { return this.works.some((w) => Cc.running(w).length > 0); }

  /** One utterance. Turns run one at a time; roles keep working in the background while the user talks. */
  turn(text: string, o: HearOpts = {}): Promise<void> {
    const run = () => this.hear(text, false, o).catch(async (e) => { if (this.link) this.link.failed = true; const why = String(e?.message ?? e); this.d.log?.(`  (cc error: ${why})`); if (await Promise.resolve(this.d.failed?.(why)).catch(() => false)) return; this.d.say(L("지금 처리하지 못했어요.", "I couldn't handle that just now.")); })
      .then(() => this.settle());
    const p = this.queue.then(run, run);
    this.queue = p;
    return p;
  }

  // ── the Career Coach's boxes of a posting (cc/coach-boxes.ts) ───────────────────────────────────────────────────
  /** Coaches closed because their posting was decided: stopping one is not the user saying "I won't do it" */
  private decided = new Set<string>();

  /** The user decided on this posting ("let's apply" or "no", by words or button): every Career Coach box about it goes
   *  now, with its open question, its report not heard yet and, if still at work, its work. Other postings' stay.
   *  task: that box too, whatever its address. -> the Coaches the main started, now closed. */
  private closeCoach(url: string, how: "apply" | "no", task = ""): string[] {
    const closed: string[] = [];
    for (const id of new Set([...coach.tasksFor(url), ...(task ? [task] : [])])) {
      coach.forget(id);
      if (this.asks.has(id)) this.closeAsk(id, how === "apply" ? "handed" : "skipped", how === "apply" ? L("지원하기", "Apply") : L("아니요", "No"), how === "apply" ? ["Application Writer"] : []);
      if (this.taskById(id)) closed.push(id);
      this.decided.add(id);
      floor.act(id, "close", "code"); // the box itself (coworker.ts closeBox, which calls dismiss)
      floor.answered(id);
    }
    return closed;
  }

  /** The open question of a Coach that asks whether to apply, with its posting: a yes to it is "let's apply" for that posting. */
  private coachApply(task: string): Judged | undefined {
    const q = this.asks.get(task), url = coach.urlOf(task);
    if (!q || !url || !coach.asksToApply(q)) return undefined;
    return { url, title: String(this.taskById(task)?.log?.goal ?? ""), ask: q.context || q.question, said: [q.context, q.question].filter(Boolean).join(" ") };
  }

  // ── questions the role boxes wait on (src/asks.ts) ──────────────────────────────────────────────────────────────
  // kept on disk by Aide, so a restart does not lose the box's question and buttons (src/box-store.ts, D59)
  private asks: Map<string, OpenAsk> = keptAsks<OpenAsk>();
  /** the address in the instruction of a role being started, by the main's call (a Coach's posting) */
  private urlByCall = new Map<string, string>();
  private link: Link | null = null;
  /** the role box whose question the user heard last and has not answered (src/floor.ts) */
  private get listening(): string | null { const q = floor.current(); return q?.kind === "role" ? q.id : null; }

  /** This role's report was just read aloud: if its box asks, that is the question the user hears now (src/floor.ts).
   *  null: the report was cut before its question. */
  listen(task: string | null) {
    const was = this.listening;
    if (!task) { if (was) { floor.unheard("role"); this.askState(was, "open"); } return; }
    const q = this.asks.get(task);
    if (!q) return;
    if (was && was !== task) this.askState(was, "open");
    // heard in a report read aloud: it holds the floor until the user answers, or 60 s of quiet like any question said (D60).
    // It stays in its box after that.
    floor.asked({ id: task, kind: "role", text: q.question, who: q.who, holdMs: floor.MAIN_HOLD_MS, ...(q.choice ? { data: { choice: true } } : {}) });
    this.askState(task, "listening");
  }

  private askState(task: string, state: "open" | "listening" | "pending" | "same" | "handed" | "skipped" | "stale", o: { answer?: string; by?: string[] } = {}) {
    emit({ type: "ask_state", task, state, ...o } as any);
  }

  /** The question is over: its box says how, and the record keeps it (Command Center's handed-off list). */
  private closeAsk(task: string, how: "same" | "handed" | "skipped", answer: string, by: string[] = []) {
    const q = this.asks.get(task);
    if (!q) return;
    this.asks.delete(task);
    floor.answered(task);
    this.askState(task, how, { answer, by });
    if (!q.log || !answer) return;
    const line = how === "skipped" ? L(`답: ${answer} (건너뜀)`, `Answer: ${answer} (skipped)`)
      : by.length ? L(`답: ${answer} → ${by.join(", ")}가 이어서`, `Answer: ${answer} → ${by.join(", ")} takes it`) : L(`답: ${answer}`, `Answer: ${answer}`);
    q.log = { ...q.log, summary: `${q.log.summary ?? ""}\n${line}`.trim(), reply: { question: q.question, answer, how, by, at: new Date().toISOString() } };
    try { taskLog.record(q.log); } catch {}
  }

  /** A stop (spoken, or the box's button): the role boxes that ask to send something out close, so no later yes reaches them. */
  closeSendAsks() {
    for (const [task, q] of [...this.asks]) if (sendYes.asksToSend(q.question)) this.closeAsk(task, "skipped", L("멈춤", "Stopped"));
  }

  /** After the turn that carried an answer: continued by the same role (closed at its start), taken by others, skipped,
   *  or not an answer after all (the box stays, no longer the one being listened to). */
  private settle() {
    const l = this.link;
    this.link = null;
    if (!l || !this.asks.has(l.task)) return;
    const others = [...new Set(l.started.filter((x) => x.id !== l.task).map((x) => x.name))];
    if (!l.answers) return; // other talk: the box was already let go when the words came
    if (l.failed) return this.askState(l.task, "open");
    const toApply = coach.asksToApply(this.asks.get(l.task)!), url = coach.urlOf(l.task);
    if (others.length) { this.closeAsk(l.task, "handed", l.answer, others); if (toApply && others.includes("Application Writer")) this.closeCoach(url, "apply", l.task); return; }
    if (l.no) { this.closeAsk(l.task, "skipped", l.answer); if (toApply) this.closeCoach(url, "no", l.task); return; }
    if (/[?？]|까요/.test(String(l.said ?? "").split("§")[0])) return this.askState(l.task, "open"); // the main asked back
    // a yes to "…할까요?" ("Shall we …?") and no role started (D85): decided work handed to no one goes to Command Center's Later column,
    // where it is seen and its "Now" hands it on. Not written as handed to Aide: no one took it.
    const q = this.asks.get(l.task)!;
    if (asksToDo(q.question)) {
      const goal = String(this.taskById(l.task)?.log?.goal ?? q.log?.goal ?? "").trim();
      let kept = false;
      try { kept = !!keepForLater({ title: `${q.question}${goal ? ` (${q.who} · ${goal})` : ` (${q.who})`}`, role: q.who, source: l.task, project: projectOfPack(q.log?.pack) }); } catch {}
      if (kept) { this.closeAsk(l.task, "handed", l.answer, [L("나중에 칸", "Later")]); return; }
      return this.askState(l.task, "open"); // could not write it down: the question stays where it is seen
    }
    this.closeAsk(l.task, "handed", l.answer, ["Aide"]);
  }

  /** What the main is told with the words: which question they may answer. */
  private askNote(l: Link, pressed: boolean): string {
    const q = this.asks.get(l.task)!;
    const w = this.work;
    const same = !!w && w.tasks.has(q.task);
    const apply = q.choice?.pending && l.answer === q.yes ? "\nThis change hasn't been applied yet (box app). First apply it with the restart tool (kind aide, build yes), and once it's up, have that role do the look-around." : "";
    return `${apply ? `${apply.trim()}\n` : ""}[open question] ${q.who} (task id: ${q.task})\nContext: ${q.context || "(none)"}\nQuestion: ${q.question}\n${pressed ? `The user pressed the "${l.answer}" button in that role's box.` : "This is the question you just read aloud. If what the user says now is a short reply, it's the answer to this question (otherwise ignore this)."} ${same ? `If it's something that role should continue with, pass the answer on as is with SendMessage(to: "${q.task}").` : `It's a role from a past session, so SendMessage can't reach it: if there is something to continue, hand it to the same role anew, and in the instructions include the context and question${q.log?.session_file ? `, and that role's record file (${q.log.session_file})` : ""}.`}`;
  }

  /** A press on a role box's answer button. "no" closes the box without asking a model. */
  private pressAsk(task: string, yes: boolean): boolean {
    const q = this.asks.get(task);
    if (!q || (yes && !q.yes)) return false;
    const label = yes ? q.yes : q.no;
    // "look around / explain in words" (src/asks.ts viewAsk): "explain in words" is an answer, not a no. Code reads it or shows it
    // (src/show.ts present), by the one judgement every way of choosing goes through (viewMode)
    if (q.choice && this.d.tour) {
      const mode = viewMode(reportKind(q.show), { by: "button", label });
      this.d.tour({ task, text: q.choice.tell, show: { ...q.show, mode: mode === "show" ? "show" : "tell" } });
      return true;
    }
    // "look around" with a script ready: code plays it, no model (src/show.ts)
    if (!q.choice && yes && q.show && reportKind(q.show) === "ready" && isViewLabel(q.yes) && this.d.tour) { this.d.tour({ task, text: q.context || q.question, show: q.show }); return true; }
    const writer = this.taskById(task);
    floor.answered(task); // a button answers its own box, whatever was heard last
    if (!yes) sendYes.revoke();
    if (!yes && !q.either) { // "A or B": the second button is an answer too
      this.aside.push(`[open question] The user pressed the "${label}" button on ${q.who}'s question ("${q.question}"): don't continue that task. There's no need to answer or say anything about this.`);
      this.aside = this.aside.slice(-4);
      const toApply = coach.asksToApply(q);
      this.closeAsk(task, "skipped", label);
      if (toApply) this.closeCoach(coach.urlOf(task), "no", task);
      return true;
    }
    if (writer) { writer.pressed = true; writer.viewAsked = isViewLabel(label); } // what it comes back with is what the user asked for
    this.askState(task, "pending", { answer: label }); // the box reacts at once
    void this.turn(L(`[답] ${q.who}: ${label}`, `[answer] ${q.who}: ${label}`), { answer: { task, label } });
    return true;
  }

  /** A button on Command Center's work board (2026-12-09, aide section 10): "board:yes|no|resume|drop:<task id>". The same ways as
   *  the box's buttons: an open question the main holds is pressed as its own box would be. A question from before this start
   *  (none held): yes goes to the main with the question and the role's record to continue, no is written down without a
   *  model. resume = "continue where it left off" of cut work (resumeCut), drop = stop it if at work and do not ask again. */
  boardPress(id: string): boolean {
    const m = /^board:(yes|no|resume|drop):(.+)$/.exec(id);
    if (!m) return false;
    const [, what, task] = m;
    const log = taskLog.latest().find((t) => t.id === task);
    if (what === "yes" || what === "no") {
      if (this.asks.has(task)) return this.pressAsk(task, what === "yes");
      if (!log) return false;
      const q = parseAsk(log.summary ?? "");
      if (!q) return false;
      const label = what === "yes" ? q.yes || L("네", "Yes") : q.no || L("아니요", "No");
      const goes = what === "yes" || !!q.either;
      const reply = { question: q.question, answer: label, how: (goes ? "handed" : "skipped") as "handed" | "skipped", by: goes ? ["Aide"] : [], at: new Date().toISOString() };
      try { taskLog.record({ ...log, summary: `${log.summary ?? ""}\n${L(`답: ${label}${goes ? "" : " (건너뜀)"} (작업 보드)`, `Answer: ${label}${goes ? "" : " (skipped)"} (work board)`)}`.trim(), reply }); } catch {}
      if (!goes) return true;
      const same = !!log.session && log.session === this.work?.id;
      const file = existsSync(log.session_file) ? log.session_file : "";
      const note = `[answer from the work board] The user pressed the "${label}" button on ${log.role}'s question on the work board (task id: ${task}, goal: ${log.goal}).\nContext: ${q.context || "(none)"}\nQuestion: ${q.question}\n${same ? `If it's something that role should continue with, pass the answer on as is with SendMessage(to: "${task}").` : `It's a role from a past session, so SendMessage can't reach it: hand it to the same role anew (run_in_background), and in the instructions include the context, question and answer${file ? `, and that role's record file (${file}, to be read with Read first)` : ""}.`} For anything irreversible (sending, submitting, push, deploying, deleting), have it go only up to the step before. After handing it off, say so in one sentence.`;
      void this.turn(L(`[버튼] 작업 보드: ${log.role}에게 "${label}"`, `[button] Work board: "${label}" to ${log.role}`), { note });
      return true;
    }
    if (what === "resume") {
      if (!log) return false;
      try { taskLog.record({ ...log, answered: "continued" }); } catch {}
      void this.resumeCut([log], "button");
      return true;
    }
    // drop
    const stopped = this.stopTask(task);
    if (log) try { taskLog.record({ ...log, ...(log.status === "running" && !stopped ? { status: "failed" as const } : {}), answered: "dropped", summary: `${log.summary ?? ""}${log.summary ? "\n" : ""}${L("(작업 보드에서 사용자가 그만두기로 했어요)", "(You dropped this on the work board)")}` }); } catch {}
    return stopped || !!log;
  }

  // ── QA by code, outside the main (D104, cc/qa-run.mjs) ────────────────────────────────────────────────────────────
  private qa: InstanceType<typeof QaRunner>;
  /** the box of each QA run at work, by its id */
  private qaBoxes = new Map<string, { chip: ReturnType<typeof act>; tools: number; startedAt: number; log: taskLog.Task }>();

  /** A coder (any role that is not QA) ended with "QA 확인 남음" (QA check remaining) in its report: code starts QA by itself, as a Claude Code process
   *  of its own (2026-12-15, D104: no main turn, nothing said). Not for small fixes (marked no-QA by smallCommits), not for
   *  commits QA already passed, is checking or waits to check, not after the second QA fail (the user decides, prompts.ts QA).
   *  One QA per repository at a time: the next waits (QaRunner). */
  private startQa(_w: Work, t: Task, report: string) {
    const task = t.id, role = String(t.info?.role ?? t.who);
    try { const n = smallCommits(mem.AIDE_HOME(), task).length; if (n) this.d.log?.(`  (small fix: noted that ${n} commit(s) can be pushed without QA)`); } catch {}
    let r: { go: any[]; why?: string };
    try { r = qaHandoff(report, { home: mem.AIDE_HOME(), task, role, since: Date.now() - process.uptime() * 1000 }); } catch (err: any) { this.d.log?.(`  (QA handoff check failed: ${err?.message ?? err})`); return; }
    if (r.why === "failed-twice") { this.d.log?.(`  (QA not auto-started: ${role}'s task has failed QA twice, so the user decides)`); return; }
    if (!r.go.length) { if (r.why) this.d.log?.(`  (QA not auto-started: ${r.why})`); return; }
    if (this.d.qaStart === false) return;
    try {
      const { queued, skipped } = this.qa.add({ coder: task, coderRole: role, go: r.go });
      if (skipped.length) this.d.log?.(`  (QA not auto-started: commit ${skipped.map((s: string) => s.slice(0, 7)).join(", ")} already in QA)`);
      if (queued.length) this.d.log?.(`  (QA auto-started: ${queued.reduce((n: number, j: any) => n + j.shas.length, 0)} commit(s) from ${role}, outside the main)`);
    } catch (err: any) { this.d.log?.(`  (QA auto-start failed: ${err?.message ?? err})`); }
  }

  /** the project (pack) whose QA checks this repository */
  private static qaPack(repo: string): string {
    try { const p = (mem.packs() as any[]).find((x) => (x.repos ?? []).includes(repo) && (x.roles ?? []).some((r: string) => /^qa$/i.test(r))); if (p?.name) return String(p.name); } catch {}
    return "Aide";
  }

  /** the real start of a QA run: its own tool server key (look, browse, mac_script, the permit) and `claude -p --agent` */
  private qaLaunch(job: any) {
    if (typeof this.d.qaStart === "function") return this.d.qaStart(job);
    const key = `qa-${job.id}`;
    const tools = [...ROLE_TOOLS.filter((x) => /^(look|browse|mac_script)$/.test(x.name)), PERMIT_TOOL];
    // the QA's tools do not use the main's session; the main may be closed or not yet open (after a restart)
    registerMcp(key, tools, (name, a) => this.tool(this.work as Work, name, a));
    try {
      return startQaProcess(job, { plugRoot: join(mem.AIDE_HOME(), "plugins"), home: mem.AIDE_HOME(), bin: CLAUDE_BIN,
        mcpUrl: () => `${AIDE_MCP_URL}/${encodeURIComponent(key)}`, addDirs: [Cc.SCRATCH()] });
    } catch (e) { unregisterMcp(key); throw e; }
  }

  /** a QA run started: its box, as a role's (role event, a chip), and its line in tasks.jsonl (Command Center, verify.mjs) */
  private qaStarted(job: any) {
    const pack = Cc.qaPack(job.repo), cwd = String(job.cwd ?? job.tree ?? job.repo);
    const goal = `QA · ${job.coderRole ?? "Coder"} · ${job.shas.map((s: string) => s.slice(0, 7)).join(", ")} ${String(job.subjects?.[0] ?? "").slice(0, 60)}`.slice(0, 120);
    const title = `QA · ${String(job.subjects?.[0] ?? job.shas[0].slice(0, 7)).slice(0, 40)}`;
    const log: taskLog.Task = { id: job.id, session: job.session, at: new Date().toISOString(), status: "running", pack, role: "QA", model: ROLE_MODEL, goal, cwd,
      session_file: sessionFileOf(cwd, job.session), resume: `cd "${cwd}" && claude --resume ${job.session}`, runner: "qa", follows: job.coder };
    try { taskLog.record(log); } catch {}
    const chip = act(title, { icon: "sf:person.fill", key: `role-${job.id}-${Date.now()}` });
    this.qaBoxes.set(job.id, { chip, tools: 0, startedAt: Date.now(), log });
    emit({ type: "role", text: `${pack} · QA`, pack, role: "QA", model: ROLE_MODEL, task: job.id, title: goal.slice(0, 60), gather: false } as any);
  }

  /** a tool call of a QA run: one row in its box, as a role's */
  private qaTool(job: any, name: string, input: any) {
    const b = this.qaBoxes.get(job.id);
    if (b) b.tools++;
    const lb = (name === "Bash" && stepLabel(input?.command, mem.AIDE_HOME())) || label(name, input, this.ab);
    emit({ type: "tool", tool: name, args: input, text: `QA: ${lb}`, role: "QA", task: job.id, label: lb,
      icon: name === "look" ? "sf:eye" : name === "browse" ? "sf:globe" : name === "Bash" ? "sf:terminal" : /^(Read|Grep|Glob)$/.test(name) ? "sf:doc.text" : "sf:wrench.and.screwdriver.fill",
      detail: name === "Bash" ? String(input?.command ?? "").slice(0, 200) : JSON.stringify(input ?? {}).slice(0, 160),
      code: name === "Bash" ? String(input?.command ?? "").slice(0, CODE_MAX) : undefined } as any);
  }

  /** A QA run ended. Its box ends like a role's (its question and buttons), its report goes to the user's inbox as a role's
   *  report does, and its line is written. Then, only when there is something to do, one quiet main turn: after a pass the
   *  branch goes into the local main (no asking, the user's rule 2026-12-15), after a first fail the coder is continued with
   *  QA's words, and when the run could not run at all the main says so in one sentence (D104). */
  private qaEnded(job: any, r: { ok: boolean; report: string; why?: string }) {
    try { unregisterMcp(`qa-${job.id}`); } catch {}
    const b = this.qaBoxes.get(job.id);
    this.qaBoxes.delete(job.id);
    const startedAt = b?.startedAt ?? Date.now(), sec = Math.round((Date.now() - startedAt) / 1000);
    const report = String(r.report ?? ""), [head, ...rest] = report.split("§");
    const sum = clean(report) || String(r.why ?? "");
    const log: taskLog.Task = b?.log ?? { id: job.id, session: job.session, at: new Date().toISOString(), status: "running", pack: Cc.qaPack(job.repo), role: "QA", model: ROLE_MODEL,
      goal: `QA · ${job.shas.map((s: string) => s.slice(0, 7)).join(", ")}`, cwd: String(job.cwd ?? job.repo), session_file: job.session ? sessionFileOf(String(job.cwd ?? job.repo), job.session) : "", resume: "", runner: "qa", follows: job.coder };
    try { taskLog.record({ ...log, status: r.ok ? "done" : "failed", summary: sum.slice(0, 4000), ms: Date.now() - startedAt }); } catch {}
    const more = clean(`§${rest.join("§")}`.split("\n").filter((l) => !isAskLine(l)).join("\n")).split("\n").map((l) => l.trim().replace(/^§\s*/, "").replace(/^자세히[:\s]*/, "")).filter(Boolean);
    if (r.ok) b?.chip.done(`QA · ${b.tools}${L("번", " steps")} · ${sec < 60 ? `${sec}${L("초", "s")}` : `${Math.round(sec / 60)}${L("분", " min")}`}`, more.slice(0, 40));
    else (b?.chip ?? act(`QA · ${job.shas[0].slice(0, 7)}`, { icon: "sf:person.fill", key: `role-${job.id}-${Date.now()}` })).fail(`QA · ${L("돌지 못함", "could not run")}: ${String(r.why ?? "").slice(0, 80)}`);
    const q = r.ok ? parseAsk(report) : null;
    emit({ type: "role_end", task: job.id, status: r.ok ? "completed" : "failed", asks: !!q, ...(q ? { ask: q.question, context: q.context, body: q.choice ? q.choice.tell : askBody(report, q.question), yes: q.yes, no: q.no } : {}) } as any);
    // its question waits in its box; the main cannot SendMessage this run (not its subagent): a yes starts QA anew (askNote)
    if (q) this.asks.set(job.id, { ...q, task: job.id, who: "QA", session: String(job.session ?? job.id), log: { ...log, status: "done", summary: sum.slice(0, 4000), ms: Date.now() - startedAt } });
    if (r.ok) try { roleJournal.noteEnd(log as any, String(job.session ?? job.id), clean(head), true, startedAt); } catch (err: any) { this.d.log?.(`  (could not write the QA end line to the journal: ${err?.message ?? err})`); }
    // the report, as the main's retelling of a role's report would go: the inbox decides when it is said (src/inbox.ts)
    const who = `${log.pack ?? "Aide"} QA`;
    if (r.ok && clean(head)) {
      if (this.d.report) this.d.report(this.speakable(clean(head)), [who], { title: log.goal?.slice(0, 40), task: job.id, follows: job.coder });
      else this.d.say(this.speakable(clean(head)), REPORT_BY);
    }
    emit({ type: "done", text: `${L("QA 끝 (코드가 돌림)", "QA ended (run by code)")}: ${job.id} (${r.ok ? "completed" : "failed"})` });
    const note = this.qaNote(job, r);
    if (note) void this.turn(L("[자동] QA 결과", "[auto] QA result"), { note });
  }

  /** what the main is told after a QA run, or "" when nothing is left for it (the report itself is already in the inbox) */
  private qaNote(job: any, r: { ok: boolean; report: string; why?: string }): string {
    const commits = job.shas.map((s: string) => s.slice(0, 7)).join(", ");
    const by = `${job.coderRole ?? "Coder"} (task id: ${job.coder})`;
    if (!r.ok) return `[QA auto-run failed] The QA that the code started outside the main (task id: ${job.id}) ended without checking commit ${commits} by ${by} (${job.repo}${job.tree ? `, branch folder ${job.tree}` : ""}): ${String(r.why ?? "reason unknown").slice(0, 200)}. Tell the user in just one sentence that QA could not run, so that commit is still waiting to be checked. Do not assign QA again (the user decides).`;
    let v: { verdict?: string; fails: number } = { fails: 0 };
    try { v = verdictOf(mem.AIDE_HOME(), job.id, job.coder); } catch {}
    const told = `The code has already delivered QA's final report to the user (inbox and QA box): do not say it again.`;
    if (v.verdict === "pass") {
      if (!job.tree) return "";
      return `[QA result] The QA that the code ran outside the main (task id: ${job.id}) passed commit ${commits} by ${by}. ${told} Following the user's rule, merge that branch into the local main without asking (do not push): node "${new URL("./branches.mjs", import.meta.url).pathname}" merge "${job.tree}". If the merge stopped, say only the reason in one sentence; if it merged cleanly, say nothing and write only ${PASSED} as your answer.`;
    }
    if (v.verdict === "fail" && v.fails < 2) {
      const same = !!this.work?.tasks.has(job.coder);
      return `[QA result] The QA that the code ran outside the main (task id: ${job.id}) marked commit ${commits} by ${by} as failed (first failure). ${told} Without asking the user, send it back to that coder once: ${same ? `using SendMessage(to: "${job.coder}")` : `it is a role from a past session, so SendMessage cannot reach it; assign a new Coder on the same project (run_in_background), put that coder's record file in the instructions, and`} pass on QA's final report exactly as it is: """${String(r.report).slice(0, 3000)}""" Once it is fixed and committed, the code starts QA again. Say nothing and write only ${PASSED} as your answer.`;
    }
    return ""; // a second fail ("확인 필요", needs checking), "다시 켜야 확인할 수 있음" (can only be checked after a restart), or no verdict: the user decides from the report
  }

  /** pages a report's "open and look" opens, by task id: its tour failed the check twice (src/tour/check.ts) */
  private pages = new Map<string, string>();

  /** The role's tour script failed code's check, or a registered screen changed with no script: the role is sent back once,
   *  through the main (only it can SendMessage), with what failed. Its report is not read meanwhile (Ended.check). */
  private sendBack(w: Work, t: Task, script: string | undefined, r: TourCheck) {
    const what = script
      ? `The code checked the tour script (${script}) in an invisible Chrome and it failed: ${r.why ?? ""}${r.failed.length ? `${r.why ? " · " : ""}steps not found ${r.failed.join(" / ")}` : ""}.`
      : "You changed a registered screen file, but your final report has no tour script (§대본 line).";
    const fix = `Fix the script or write a new one, get it to pass with node ${AIDE_ROOT}/src/tour/tour.mjs <script> --check --open --cdp <invisible Chrome port>, then send the same final report again with the §대본 line. If an outside site is blocked by a verification screen (Cloudflare etc.) so the script can't be matched to it, just send the final report again without a script.`;
    this.d.log?.(`  (tour check failed: sent back once to ${t.who} · ${r.why ?? r.failed.join(" / ")})`);
    void this.turn(L("[자동] 둘러보기 대본 점검 실패: 역할에게 돌려보냄", "[auto] tour script failed its check: sent back"), {
      note: `[Browsing check] Do not pass the final report of ${t.info?.role ?? t.who} (task id: ${t.id}) on to the user yet. ${what} Tell it this with SendMessage(to: "${t.id}"): "${what} ${fix}" Say nothing to the user, and write only ${PASSED} as your answer.`,
    });
  }

  /** It is being shown or told (src/show.ts): the box's "look around" question is answered. Other questions stay open. */
  viewed(task: string) {
    const told = toldWork.delete(task);
    const q = this.asks.get(task);
    if (!q || !(q.choice || isViewLabel(q.yes))) return;
    this.closeAsk(task, "handed", told ? q.no : q.yes, ["Aide"]);
    // what the role itself asked comes back to its box once the work was shown or told
    const then = q.choice?.then;
    if (!then) return;
    this.asks.set(task, { ...then, task, who: q.who, session: q.session, log: q.log });
    emit({ type: "role_end", task, status: "completed", asks: true, ask: then.question, context: then.context, body: q.choice!.tell, yes: then.yes, no: then.no } as any);
  }


  /** The stop button of Aide's box, and "that's not it": what Aide does in front stops (the judging, the main's own turn); roles
   *  at work in the background go on. They stop only by their own box's stop button, the spoken "stop" (stop()), or the main's
   *  TaskStop. Once the user pressed the box's stop to quiet a Career Coach that kept talking, and the Designer at
   *  work in the background was stopped with it (stop() sent stop_task to every role). */
  /** The login changed (src/login.ts): end the main's process; the next words open the same session again (--resume). */
  async reopen() {
    const w = this.work;
    if (!w) return;
    if (Cc.running(w).length) { this.d.log?.("  (not restarting the main because a role is working)"); return; }
    const gone = new Promise<void>((r) => w.p.once("exit", () => r()));
    this.work = null;
    w.end();
    for (const x of w.waiters.splice(0)) x.done({ type: "result", interrupted: true });
    await Promise.race([gone, new Promise<void>((r) => setTimeout(r, 3000))]);
    if (w.p.exitCode === null && w.p.signalCode === null) try { w.p.kill("SIGKILL"); } catch {}
  }

  stopFront(): boolean {
    const judging = stopJudge();
    const turn = this.works.some((w) => w.active || w.waiters.length > 0);
    if (turn) void this.interrupt(); // spare_background_tasks: the main's turn only
    return judging || turn;
  }

  /** A spoken stop that names the roles ("stop the coders", "stop everything") or a yes to "Also stop the N background coders?"
   *  (src/stop-words.ts, D100): every running role stops now, without asking the model. A bare "stop" is stopFront. */
  stop(): boolean {
    const judging = stopJudge();
    let n = 0;
    for (const w of this.works) for (const t of Cc.running(w)) { n++; t.userStop = true; this.write(w, { type: "control_request", request_id: `stop-${Date.now()}-${t.id}`, request: { subtype: "stop_task", task_id: t.id } }); }
    return ownWork.stop() || n > 0 || judging;
  }

  // ── restarts (src/restart.ts Source) ──────────────────────────────────────────────────────────────────────────────
  /** What a restart would cut: running roles and their tools in flight, background shells, the main in a turn. */
  now(): RestartNow {
    const roles = this.works.flatMap((w) => Cc.running(w)).map((t) => ({ id: t.id, who: t.info?.role ?? t.who, goal: t.log?.goal,
      // a shell the stop guard moved outside the role's session (detach.mjs) goes on without the role
      inflight: [...(t.inflight ?? [])].map(([id, f]) => ({ ...f, detached: !!detach.jobDir(id) })) }));
    const shells = this.works.flatMap((w) => [...(w.shells?.entries() ?? [])].map(([id, s]) => ({ id, ...s })));
    const mainBusy = this.works.some((w) => w.active || w.waiters.length > 0);
    return { roles, shells, mainBusy };
  }
  /** These roles end for a restart: the stop guard turns their next tool down (drain.json), and their end is a cut. */
  drain(ids: string[]) { for (const w of this.works) for (const id of ids) { const t = w.tasks.get(id); if (t?.running) t.drained = true; } }
  /** the hands at work and their tasks (src/restart-tabs.ts, written down before a restart) */
  tabs() { return [...this.hands.values()].map((h) => ({ hand: h.name, task: h.task })); }
  /** The restart was called off: roles that ended for it are picked up again now (same as after a restart). */
  undrain() {
    const ended: taskLog.Task[] = [];
    for (const w of this.works) for (const t of w.tasks.values()) {
      if (!t.drained) continue;
      t.drained = false;
      if (!t.running && t.log && !t.userStop) ended.push({ ...t.log, status: "failed", cut: "restart" });
    }
    if (!ended.length) return;
    for (const x of ended) try { taskLog.record({ ...(taskLog.latest().find((y) => y.id === x.id) ?? x), answered: "continued" }); } catch {}
    void this.resumeCut(taskLog.latest().filter((y) => ended.some((x) => x.id === y.id)), "auto");
  }

  /** The answer to something the user asked is still to come: words or a press the main has not answered, the thinker at
   *  work, or its answer not yet retold. Other reports wait for it (src/inbox.ts). */
  answerPending(): boolean {
    return this.works.some((w) => w.waiters.length > 0 || w.ended.some((e) => e.answer && !e.dismissed && Date.now() - e.at < ANSWER_WAIT_MS) || [...w.tasks.values()].some((t) => t.running && t.think && !t.gather && !t.userStop));
  }

  /** Stop one role (its box's stop button). */
  stopTask(id: string): boolean {
    const w = this.works.find((x) => x.tasks.get(id)?.running);
    if (!w) return ownWork.stop(id);
    w.tasks.get(id)!.userStop = true;
    this.write(w, { type: "control_request", request_id: `stop-${Date.now()}-${id}`, request: { subtype: "stop_task", task_id: id } });
    return true;
  }

  /** A newer report of this work replaced the one waiting unheard: its question in the role's box is over, not answered
   *  (a yes to it would run what was overturned). The work itself is not stopped. */
  /** Open questions kept from before a restart, as things stand now (src/settled.ts, 2026-12-09): one a later work was
   *  started from was answered (handed to that work); one asking to restart Aide is past once Aide has started since. The
   *  latter closes without an answer, so a report that still has news keeps waiting (src/inbox.ts refresh). */
  settleKnown(f: SettleFacts): number {
    let n = 0;
    for (const [id, q] of [...this.asks]) {
      const at = Date.parse(q.log?.at ?? "");
      if (!at) continue;
      const v = settleOne({ task: id, text: q.question, at }, f);
      if (v.kind !== "over") continue;
      if (v.why === "followed") this.closeAsk(id, "handed", L("이어서 맡김", "Taken on"), [v.by ?? "Aide"]);
      else this.closeAsk(id, "skipped", "");
      n++;
    }
    return n;
  }

  superseded(id: string) {
    if (this.asks.has(id)) this.closeAsk(id, "skipped", L("바뀜", "Replaced"));
    floor.answered(id);
  }

  /** The user closed a role's box (its ✕, or "I won't do that"): not wanted. Its open question closes unanswered (never a yes),
   *  a report not yet told is not told, and a role still at work is stopped (not picked up again). The record stays; the
   *  tab a Writer filled stays with the user. */
  dismiss(id: string, title = ""): { asked: boolean; stopped: boolean } {
    const t = this.taskById(id);
    if (t) t.dismissed = true;
    for (const w of this.works) for (const x of w.ended) if (x.task === id) x.dismissed = true;
    const q = this.asks.get(id);
    if (q) this.closeAsk(id, "skipped", L("닫음", "Closed"));
    floor.answered(id);
    const stopped = this.stopTask(id);
    if (this.decided.delete(id)) { /* closeCoach: the posting was decided, not "I won't do it" */ }
    else if (q || stopped) {
      this.aside.push(`[closed] The user closed ${q?.who ?? t?.info?.role ?? "role"}'s box (task id: ${id}${title ? `, '${title}'` : ""}): it means they don't want it done. It is not an approval. Don't continue it, and there's no need to mention this task.`);
      this.aside = this.aside.slice(-4);
    }
    return { asked: !!q, stopped };
  }

  /** New words while the main is still at a turn (a press, typed words, or a role's report it is telling): the main's own
   *  turn stops; roles in the background go on (that is "stop"/stop()). Like the Claude desktop app (read in its app.asar
   *  2026-12-06: query.interrupt({cancelQueued}), and when that is not answered within 1.5 s it ends the session process and
   *  the words go to a new one): an interrupt with cancel_queued; no answer in 1.5 s → the process ends and the next words
   *  open it again with --resume. A turn whose result never came (once the main went quiet after a role's
   *  notice and the user's words waited forever) is let go once the interrupt is answered. Resolves when the main is free. */
  async interrupt(): Promise<void> {
    const w = this.work;
    if (!w || (!w.waiters.length && !w.active) || w.interrupting) return;
    w.interrupting = true;
    const id = `int-${Date.now()}`;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      (w.ctl ??= new Map());
      const ack = new Promise<any>((r) => w.ctl!.set(id, r));
      // spare_background_tasks (2026-12-06): without it Claude Code's interrupt also kills the roles at work in the background.
      // Seen once: a short follow-up cut the main's turn, and the Coder at work ended (debug: agent_completion exitPath=cancelled,
      // task_notification status=stopped). A role stops only by its stop button or "stop" (stop/stopTask → stop_task).
      this.write(w, { type: "control_request", request_id: id, request: { subtype: "interrupt", cancel_queued: true, spare_background_tasks: true } });
      const r = await Promise.race([ack, sleep(INTERRUPT_MS).then(() => null)]);
      if (r) {
        // words still in Claude Code's queue were cancelled: no result will come for them
        const cancelled = new Set<string>(Array.isArray(r.response?.cancelled) ? r.response.cancelled : []);
        for (const x of w.waiters.filter((x) => cancelled.has(x.uuid))) { w.waiters.splice(w.waiters.indexOf(x), 1); x.done({ type: "result", interrupted: true }); }
        for (let i = 0; i < INTERRUPT_MS / 100 && w.waiters.length; i++) await sleep(100); // the stopped turn's result
        if (w.waiters.length) this.d.log?.(`  (released main turns whose result never came: ${w.waiters.length})`);
        for (const x of w.waiters.splice(0)) x.done({ type: "result", interrupted: true });
        w.active = false;
        return;
      }
      // not answered: the session process is stuck. End it; the next words open the same session again (--resume).
      w.ctl!.delete(id);
      // but not while roles work in it: ending the process ends them too. The waiting turns are let go and the new words
      // queue in the same process (a user's words must not stop a role).
      if (Cc.running(w).length) {
        this.d.log?.(`  (main did not stop within ${INTERRUPT_MS}ms, but not restarting it because a role is working)`);
        for (const x of w.waiters.splice(0)) x.done({ type: "result", interrupted: true });
        w.active = false;
        return;
      }
      const chip = act(L("메인이 멈춰서 다시 띄우는 중", "Main is stuck: restarting it"), { icon: "sf:arrow.clockwise" });
      this.d.log?.(`  (main did not stop within ${INTERRUPT_MS}ms, restarting it)`);
      const gone = new Promise<void>((r) => w.p.once("exit", () => r()));
      if (this.work === w) this.work = null;
      w.end();
      for (const x of w.waiters.splice(0)) x.done({ type: "result", interrupted: true });
      await Promise.race([gone, sleep(3000)]); // two processes on one session file must not overlap
      if (w.p.exitCode === null && w.p.signalCode === null) try { w.p.kill("SIGKILL"); } catch {}
      chip.done(L("메인을 다시 띄웠어요", "Main restarted"));
    } finally { w.interrupting = false; }
  }

  /** Compares the paragraph fingerprints of the Claude Code instructions (CLAUDE.md·AGENTS.md), asks Opus about only what changed, and collects proposals (section 15). At startup and when a session opens.
   *  It does not wait and says nothing: proposals show only on Command Center's memory map. The test main (recoverSent: false) and VS_INSTR_SYNC=0 do not do this. */
  private instrSync() {
    if (this.d.recoverSent === false || process.env.VS_INSTR_SYNC === "0") return;
    void instr.sync().then((r) => { if (r.files) this.d.log?.(`  (Claude Code instructions: changed files ${r.files}, new suggestions ${r.made}${r.error ? `, couldn't ask: ${r.error}` : ""})`); })
      .catch((e) => this.d.log?.(`  (failed to compare Claude Code instructions: ${e?.message ?? e})`));
  }

  /** Wait until nothing is running (tests). */
  async idle() { await this.queue; while (this.busy) await new Promise((r) => setTimeout(r, 300)); await this.queue; await this.tidy; }

  private static STATE = () => join(mem.AIDE_HOME(), "work", "cc-session.json");
  /** Scratch folder: where the main used to open, and where it keeps its own files. */
  private static SCRATCH = () => join(mem.AIDE_HOME(), "work", "cc");
  /** Where the main session opens (2026-12-04). Claude Code reads its auto memory (~/.claude/projects/<cwd>/memory) only by the
   *  folder it opens in, whatever --setting-sources says (tested 2026-12-02): opened in the scratch folder, Aide knew nothing the
   *  user had told Claude Code ("I don't have permission" while Aide.app holds Accessibility). config/settings.json profiles.<mode>.mainCwd
   *  (or VS_MAIN_CWD) names the repo whose Claude Code memory Aide shares; without it, the scratch folder as before. */
  static mainCwd(): string {
    const want = String(process.env.VS_MAIN_CWD ?? (settings() as any).mainCwd ?? "").replace(/^~(?=\/)/, process.env.HOME ?? "~");
    try { if (want && statSync(want).isDirectory()) return want; } catch {}
    return Cc.SCRATCH();
  }
  private write(w: Work, o: any) { try { w.input.write(JSON.stringify(o) + "\n"); } catch {} }

  /** The open work session; after a restart the last one is opened again. */
  private session(): Work {
    if (this.work) return this.work;
    let id = "", resume = false, openedAt = Date.now(), compacted = false, freshAsked = false;
    const cwd = Cc.mainCwd();
    // --resume finds a session only under the folder it was opened in: one opened elsewhere (before mainCwd moved) starts fresh
    try { const st = JSON.parse(readFileSync(Cc.STATE(), "utf8")); if (st.id && sessions.sessionPath(st.id) && (st.cwd ?? Cc.SCRATCH()) === cwd) { id = st.id; resume = true; openedAt = Date.parse(st.opened) || openedAt; compacted = !!st.compacted; freshAsked = !!st.freshAsked; } } catch {}
    if (!id) id = randomUUID();
    // opened again: the photos of its earlier turns go too (cc/photos.ts, off until the user's yes). Not awaited: Claude Code
    // reads either the old file or the new one, both whole (the swap is a rename)
    if (resume) photos.afterTurn(sessions.sessionPath(id), this.d.log);
    const key = `cc-${id}`;
    const mode = workMode();
    mkdirSync(Cc.SCRATCH(), { recursive: true }); mkdirSync(join(mem.AIDE_HOME(), "logs", "cc"), { recursive: true });
    const plug = buildPlugins(this.ab, join(homedir(), ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), "memory"));
    this.instrSync(); // Claude Code instructions changed since? proposals only, shown in Command Center (section 15)
    const args = ["-p", "--model", MAIN_MODEL, ...(MAIN_FALLBACK && MAIN_FALLBACK !== MAIN_MODEL ? ["--fallback-model", MAIN_FALLBACK] : []), "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--forward-subagent-text",
      // No --tools list and no --strict-mcp-config: either one keeps the user's claude.ai connectors out (measured 2026-11-26,
      // claude 2.1.322: "Because I have no tool to read Gmail"). snapshot off: a resumed work gets the prompt as it is now.
      "--system-prompt", [MAIN, MODE(mode), SPEC(), ownWork.mainBlock()].filter(Boolean).join("\n\n"), "--system-prompt-snapshot", "off", "--setting-sources", "",
      "--mcp-config", JSON.stringify({ mcpServers: { aide: { type: "http", url: `${AIDE_MCP_URL}/${encodeURIComponent(key)}`, alwaysLoad: true } } }),
      "--permission-mode", "default", "--permission-prompt-tool", `mcp__aide__${PERMIT}`, "--plugin-dir", plug.root, ...(resume ? ["--resume", id] : ["--session-id", id]),
      ...[...new Set([...(cwd === Cc.SCRATCH() ? [] : [Cc.SCRATCH()]), ...plug.repos])].flatMap((r) => ["--add-dir", r]), "--allowedTools", "mcp__aide", ...BUILTIN];
    // ~/.aide/work/main-debug exists (or VS_MAIN_DEBUG=1): Claude Code writes its own debug log next to the hand log (2026-12-06, a main that never answered)
    if (process.env.VS_MAIN_DEBUG === "1" || existsSync(join(mem.AIDE_HOME(), "work", "main-debug"))) args.push("--debug-file", join(mem.AIDE_HOME(), "logs", "cc", `${id}-debug.txt`));
    // a clean environment: inside the Claude desktop app every turn got a ~3 s "post turn summary" call (measured 2026-11-25)
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE_|CLAUDECODE)/.test(k))) as Record<string, string>;
    const childEnv = { ...env, CLAUDE_CODE_ENTRYPOINT: "aide", MCP_TOOL_TIMEOUT: "900000", AIDE_HOME: mem.AIDE_HOME(), AIDE_AB_LOG: join(mem.AIDE_HOME(), "logs", "cc", `${id}-ab.jsonl`) };
    // Started by Aide.app, not by node (2026-12-06): the main and its roles run Bash, and macOS asks the permission of whoever is
    // responsible for that Bash. Under node a role's `screencapture` popped "Node would like to record this computer screen and
    // audio"; under Aide it uses Aide's grants (see claudeViaAide). VS_MAIN_DIRECT=1 or no Aide.app: started directly as before.
    // ~/.aide/work/main-direct (2026-12-06): through Aide.app the main's stdin is a named pipe, and a message larger than the pipe
    // (a turn with a screenshot) written while Claude Code already waits on it is never read: every turn hung at "thinking".
    // Reproduced with a 600 KB message 8 s after the start; a small one is read. Until the pipe is fixed, the file switches back.
    const via = process.env.VS_MAIN_DIRECT === "1" || existsSync(join(mem.AIDE_HOME(), "work", "main-direct")) ? null : claudeViaAide(cwd, args, childEnv, id);
    const p = via?.p ?? spawn(CLAUDE_BIN, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: childEnv });
    const input: Writable = via?.stdin ?? p.stdin!;
    const end = via ? () => { try { via.stdin.end(); } catch {} setTimeout(() => via.stop(this.d.log), 800); } : () => { try { p.stdin?.end(); } catch {} setTimeout(() => { try { p.kill(); } catch {} }, 800); };
    const w: Work = { id, key, cwd, p, input, end, openedAt, turns: resume ? 1 : 0, switchTo: null, tasks: new Map(), byToolUse: new Map(), lastText: new Map(), waiters: [], roles: plug.roles, bg: new Map(), callers: [], handByCall: new Map(), modelByCall: new Map(), handed: [], ended: [], mode, compacted, freshAsked };
    w.cards = loaded.cards(plug.root, Object.keys(plug.roles));
    let err = "";
    p.stderr?.on("data", (x) => (err = (err + x).slice(-1500)));
    if (via) p.on("exit", () => (err = via.err().slice(-1500))); // registered before the handler below, so it reads this
    input.on("error", () => {});
    createInterface({ input: via?.stdout ?? p.stdout! }).on("line", (l) => { let e: any; try { e = JSON.parse(l); } catch { return; } try { flow.during(Cc.flowDir(w), () => this.on(w, e)); } catch (x: any) { this.d.log?.(`  (cc event error: ${x?.message ?? x})`); } });
    p.on("exit", (code) => flow.during(Cc.flowDir(w), () => {
      // a role still at work dies with its session (new_work closes it): its box must end too, or it spins as "thinking" forever
      for (const t of w.tasks.values()) if (t.running) {
        t.running = false;
        t.chip.fail(`${t.info?.role ?? t.who} · ${w.switchTo ? L("세션이 바뀌어 멈춤", "stopped: work changed") : L("멈춤", "stopped")}`);
        emit({ type: "role_end", task: t.id, status: "stopped" } as any);
        // its session process died under it (not the user's stop): asked about at Aide's next start (src/resume.ts)
        Cc.logEnd(t, "failed", w.switchTo ? L("세션이 바뀌어 멈췄어요.", "Stopped: the work changed.") : L("멈췄어요.", "Stopped."), t.userStop ? undefined : taskLog.LIMIT_RX.test(err) ? "limit" : "crash");
      }
      for (const r of w.waiters.splice(0)) r.done(w.interrupting ? { type: "result", interrupted: true } : { type: "result", is_error: true, result: `Claude Code ended (${code}) ${err.trim().slice(-200)}` });
      if (this.work === w) this.work = null; // the next utterance opens it again (--resume)
      if (this.closing.has(w)) this.finish(w); // ended on its own while its roles were still at work
      unregisterMcp(key);
      if (!this.work) flow.close(Cc.flowDir(w));
    }));
    registerMcp(key, [...MAIN_TOOLS, ...ROLE_TOOLS, PERMIT_TOOL, ownWork.TOOL], (name, a) => this.tool(w, name, a));
    mkdirSync(join(mem.AIDE_HOME(), "work"), { recursive: true });
    this.work = w;
    this.saveState(w);
    flow.open(Cc.flowDir(w));
    return w;
  }

  /** "Brought memories along" (D44, cc/loaded.ts): what code put in, plus what Claude Code attached, once its record is there. */
  private showLoaded(w: Work, own: ReturnType<typeof loaded.cardParts>, file: string | (() => string), to: { role?: string; task?: string } = {}) {
    try {
      loaded.showWhenAttached(own, typeof file === "string" ? () => file : file, (parts) => flow.during(Cc.flowDir(w), () => loaded.show(parts, to)));
    } catch (e: any) { this.d.log?.(`  (cc failed to show the loaded memories: ${e?.message ?? e})`); } // showing must never stop a turn
  }

  /** where this work's flow record goes (cc/flow.ts): the folder its conversation is copied to when it closes */
  private static flowDir(w: Work) { return sessions.folder(w.id, w.openedAt); }

  private saveState(w: Work) {
    if (this.work !== w) return;
    try { writeFileSync(Cc.STATE(), JSON.stringify({ id: w.id, opened: new Date(w.openedAt).toISOString(), cwd: w.cwd, ...(w.compacted ? { compacted: true } : {}), ...(w.freshAsked ? { freshAsked: true } : {}) })); } catch {}
  }

  /**
   * Claude Code retrying a failed API call (system/api_retry: 529 overloaded, 429 rate limit, network). It waits and tries again,
   * up to max_retries, and says nothing else meanwhile: once the main got ten 529s in a row and the box said
   * "thinking" for 5 minutes, which looked stuck. Now a chip says so and counts; the next event from the same caller closes it.
   * Returns true when the event was the retry itself (nothing else to do with it).
   */
  private static modelLabel = (m: any) => { const x = String(m ?? ""); return /opus/i.test(x) ? "Opus" : /sonnet/i.test(x) ? "Sonnet" : /haiku/i.test(x) ? "Haiku" : x; };
  /**
   * The main's model refused once (529): the rest of this turn runs on MAIN_FALLBACK, and the badge says so. Claude Code's own
   * --fallback-model moves only the one request that was refused three times in a row and goes straight back, so on 2026-12-07
   * the main stayed on Sonnet through an outage, waiting ~10 s per refusal (the model looked stuck on the lower one). set_model on the
   * control channel was measured the same day (claude 2.1.337): answered {model: claude-opus-5-5}, and the next reply came from it.
   */
  private toFallback(w: Work) {
    if (w.onFallback || !MAIN_FALLBACK || MAIN_FALLBACK === MAIN_MODEL) return;
    w.onFallback = true;
    w.fellBack = MAIN_FALLBACK;
    this.write(w, { type: "control_request", request_id: `model-${Date.now()}`, request: { subtype: "set_model", model: MAIN_FALLBACK } });
    ladder({ model: MAIN_FALLBACK, computerUse: false, why: L(`${Cc.modelLabel(MAIN_MODEL)}이 바빠서 이번 일은 ${Cc.modelLabel(MAIN_FALLBACK)}로 해요`, `${Cc.modelLabel(MAIN_MODEL)} is busy: this turn runs on ${Cc.modelLabel(MAIN_FALLBACK)}`) });
  }
  private retryEvent(w: Work, e: any): boolean {
    const ok = L("다시 시도해서 이어 갔어요", "Retried and went on");
    const no = L("다시 시도했지만 서버가 끝내 받지 않았어요", "Retried, but the server never answered");
    const who = e.parent_tool_use_id ? String(e.parent_tool_use_id) : "main";
    if (e.type === "system" && e.subtype === "api_retry") {
      const st = Number(e.error_status) || 0;
      const why = st === 529 ? L("서버가 바빠서", "Server overloaded,") : st === 429 ? L("사용 한도에 걸려서", "Rate limited,")
        : st ? L(`서버 오류 ${st}로`, `Server error ${st},`) : L("연결이 끊겨서", "Connection lost,");
      const role = who === "main" ? null : w.byToolUse.get(who);
      const name = role ? `${role.info?.role ?? role.who} · ` : "";
      const sec = Math.max(1, Math.round((Number(e.retry_delay_ms) || 0) / 1000));
      const text = `${name}${why} ${L("다시 시도 중", "retrying")} (${e.attempt}/${e.max_retries}) · ${sec}${L("초 뒤", "s")}`;
      w.retry ??= new Map();
      const chip = w.retry.get(who);
      if (chip) chip.update(text); else w.retry.set(who, act(text, { icon: "sf:arrow.clockwise" }));
      this.d.log?.(`  (${text})`);
      if (who === "main" && st === 529) this.toFallback(w);
      return true;
    }
    // --fallback-model (MAIN_FALLBACK): after a few 529s Claude Code answers with the other model. Measured 2026-12-07 with
    // claude 2.1.337: api_retry 529 ×2, then system/model_fallback {original_model, fallback_model}, then Opus answers.
    if (e.type === "system" && e.subtype === "model_fallback") {
      const nm = (m: any) => { const s = String(m ?? ""); return /opus/i.test(s) ? "Opus" : /sonnet/i.test(s) ? "Sonnet" : /haiku/i.test(s) ? "Haiku" : s; };
      const text = L(`${nm(e.original_model)}이 바빠서 ${nm(e.fallback_model)}로 넘어갔어요`, `${nm(e.original_model)} busy: switched to ${nm(e.fallback_model)}`);
      const chip = w.retry?.get(who);
      if (chip) { w.retry!.delete(who); chip.done(text); } else act(text, { icon: "sf:arrow.triangle.swap", state: "done" });
      if (who === "main") { w.fellBack = String(e.fallback_model ?? MAIN_FALLBACK); this.toFallback(w); }
      this.d.log?.(`  (${text})`);
      return true;
    }
    // the turn that met a busy server is over: the next one starts on the main's own model again
    if (e.type === "result" && who === "main" && w.onFallback) {
      w.onFallback = false;
      this.write(w, { type: "control_request", request_id: `model-${Date.now()}`, request: { subtype: "set_model", model: MAIN_MODEL } });
      ladder({ model: MAIN_MODEL, computerUse: false, why: L(`다음 일은 다시 ${Cc.modelLabel(MAIN_MODEL)}으로 해요`, `Back to ${Cc.modelLabel(MAIN_MODEL)} for the next turn`) });
    }
    if (e.type === "control_response" || !w.retry?.size) return false;
    // the next word from the same caller: the retry worked (or the turn ended in an error)
    const chip = w.retry.get(who);
    if (chip) { w.retry.delete(who); if (e.type === "result" && e.is_error) chip.fail(no); else chip.done(ok); }
    // a role's retries end with the role too (its end comes as the main's task_notification, not as its own event)
    if (e.type === "system" && e.subtype === "task_notification" && e.tool_use_id) {
      const c = w.retry.get(String(e.tool_use_id));
      if (c) { w.retry.delete(String(e.tool_use_id)); if (e.status === "completed") c.done(ok); else c.fail(no); }
    }
    return false;
  }

  /**
   * The main compacting its conversation is a minute with no tool and no word (about 60 s; it felt like slowness).
   * It gets a running chip like any other work. claude 2.1.337 stream-json, measured the same day: system/status
   * {status:"compacting"}, then {status:null, compact_result} and system/compact_boundary.
   */
  private compactEvent(w: Work, e: any) {
    if (e.parent_tool_use_id) return;
    if (e.type === "system" && e.subtype === "status" && e.status === "compacting") {
      w.compact ??= act(L("대화 정리 중", "Tidying up the conversation"), { icon: "sf:archivebox" });
      return;
    }
    if (e.type === "system" && e.subtype === "compact_boundary" && !w.compacted) { w.compacted = true; this.saveState(w); }
    if (!w.compact || !(e.type === "result" || (e.type === "system" && (e.subtype === "compact_boundary" || (e.subtype === "status" && "compact_result" in e))))) return;
    if (e.compact_result === "failed") w.compact.fail(L("대화 정리를 못 했어요", "Could not tidy up the conversation"));
    else w.compact.done(L("대화 정리함", "Tidied up the conversation"));
    w.compact = undefined;
  }

  /** Everything Claude Code tells us: the main's tools and words, the roles' tools, starts and ends. */
  private on(w: Work, e: any) {
    if (e.type === "control_response") { const id = e.response?.request_id; const r = id && w.ctl?.get(id); if (r) { w.ctl!.delete(id); r(e.response); } return; }
    if (this.retryEvent(w, e)) return;
    this.compactEvent(w, e);
    if (e.type === "assistant" && !e.parent_tool_use_id && !w.waiters.length) w.active = true; // a turn the user did not start
    if (e.type === "system" && e.subtype === "task_started") {
      if (e.task_type && e.task_type !== "local_agent") { // a shell command put in the background is a task too: not a role
        const owner = [...w.tasks.values()].find((t) => t.inflight?.has(String(e.tool_use_id ?? "")));
        // run outside the role's session by the stop guard (detach.mjs): its job folder, and a restart does not wait for it
        const job = String(detach.jobDir(e.tool_use_id) || "") || undefined;
        (w.shells ??= new Map()).set(String(e.task_id), { what: String(e.description ?? e.command ?? e.task_type), since: Date.now(), owner: owner ? owner.info?.role ?? owner.who : undefined, detached: job });
        return;
      }
      const info = w.roles[String(e.subagent_type)];
      let t = w.tasks.get(e.task_id);
      // a helper that is not a pack's role (Claude Code's own "claude", "general-purpose" …) is Aide itself at work: no hat but Aide's
      // English mode: a Korean description never becomes a title (en-guard.mjs; the role-start hook turns most down first)
      const desc = enTitle(e.description, info?.role ?? "Aide");
      const title = `${info?.role ?? "Aide"} · ${desc.slice(0, 40)}`;
      // gather: the main waits for this role (a foreground Agent call) and answers once with every role's result.
      // separate: the role runs in the background and its own words are read when it ends. SendMessage continues in the background.
      const gather = w.bg.get(e.tool_use_id) === false;
      const key = `role-${e.task_id}-${Date.now()}`; // "role-…" chips are drawn as the role's own box, not in Aide's list
      // a role continued (SendMessage) that this Aide never saw start (Aide restarted since): its tools still name the call that
      // first started it, which is not in byToolUse. Measured 2026-12-04 with claude -p: a continued agent's tool_use carries
      // parent_tool_use_id = the original Agent call, not the SendMessage. roleOf() gives it the first unknown parent id it sees.
      const orphan = !t && w.bg.get(e.tool_use_id) === undefined && !w.byToolUse.has(e.tool_use_id);
      const isNew = !t;
      const prev = isNew ? (() => { try { return taskLog.latest().find((x) => x.id === e.task_id); } catch { return undefined; } })() : undefined;
      // the session's model: what the main picked for this call, else what it ran on before (SendMessage keeps it), else the role's.
      // "Before" includes an earlier Aide (2026-12-07: four roles continued after a restart were written down as sonnet; their
      // session files show they went on in opus and haiku, as SendMessage keeps the agent's model): the record's last line says it.
      const before = !t && !w.modelByCall.has(e.tool_use_id) ? (() => { try { return taskLog.latest().find((x) => x.id === e.task_id)?.model; } catch { return undefined; } })() : undefined;
      const model = w.modelByCall.get(e.tool_use_id) ?? t?.model ?? before ?? info?.model ?? (info ? ROLE_MODEL : e.subagent_type === THINK ? THINK_MODEL : "sonnet");
      w.modelByCall.delete(e.tool_use_id);
      if (!t) { t = { id: e.task_id, who: info ? `${info.pack}›${info.role}` : "Aide", info, chip: act(title, { icon: "sf:person.fill", key }), running: true, startedAt: Date.now(), tools: 0, gather, orphan, model, follows: followOf(floor.current()) ?? followOf(floor.lastQuestion()) }; w.tasks.set(e.task_id, t);
        // a run cut by a restart and continued here: the screens it changed before the cut still count (2026-12-09)
        try { const was = taskLog.latest().find((x) => x.id === e.task_id); if (was?.cut && was.screens?.length) t.screens = new Set(was.screens); } catch {}
        // continued after a restart: its tools name the first call in its record (src/cc/role-owner.ts), so its owner is known
        if (prev?.call && !w.byToolUse.has(prev.call)) { w.byToolUse.set(prev.call, t); t.orphan = false; }
      }
      else { t.dismissed = false; t.screens = undefined; t.chip = act(title, { icon: "sf:person.fill", key }); t.running = true; t.model = model; t.startedAt = Date.now(); t.tools = 0; t.gather = gather; } // continued with SendMessage
      w.byToolUse.set(e.tool_use_id, t);
      t.call = e.tool_use_id;
      if (info?.role === "Career Coach") coach.note(t.id, this.urlByCall.get(e.tool_use_id) ?? "");
      this.urlByCall.delete(e.tool_use_id);
      w.done = undefined; // a role at work: the result at hand is not finished
      if (e.subagent_type === THINK) t.think = true;
      { const hn = w.handByCall.get(e.tool_use_id); if (hn) { w.handByCall.delete(e.tool_use_id); this.bindTask(t, hn); } }
      // Command Center's "handed-off work" list reads ~/.aide/tasks.jsonl (one line per start and end)
      const goal = desc.slice(0, 120);
      t.log = { id: e.task_id, session: w.id, at: new Date().toISOString(), status: "running", pack: info?.pack, role: info?.role ?? "Aide",
        model, goal, cwd: w.cwd, call: firstCall(t.log, prev, e.tool_use_id), by: e.tool_use_id,
        session_file: join(taskLog.sessionFile(w.cwd, w.id).replace(/\.jsonl$/, ""), "subagents", `agent-${e.task_id}.jsonl`),
        resume: `cd "${w.cwd}" && claude --resume ${w.id}`, aide: process.pid };
      if (t.screens?.size) t.log.screens = [...t.screens]; // seeded from a cut run above
      if (t.follows && t.follows !== t.id) t.log.follows = t.follows; // a restart still knows that question was answered (src/settled.ts)
      { // the user's requests this work takes (request-journal.ts), also those a cut run before it had taken
        let was: string[] = []; try { const x = taskLog.latest().find((x) => x.id === e.task_id); if (x?.cut) was = x.requests ?? []; } catch {}
        const words = String(w.waiters[0]?.words ?? ""), ids = [...new Set([...was, ...(words ? this.requests.takenBy(words) : [])])];
        if (ids.length) t.log.requests = ids;
      }
      try { taskLog.record(t.log); } catch {}
      this.link?.started.push({ id: t.id, name: info?.role ?? (e.subagent_type === THINK ? Cc.modelLabel(model) : "Aide") });
      // continued: its question is answered (the words that continued it are the answer; none when the main did it by itself)
      if (this.asks.has(t.id)) this.closeAsk(t.id, "same", this.link?.task === t.id ? this.link.answer : w.waiters[0]?.words?.startsWith("[") ? "" : String(w.waiters[0]?.words ?? "").slice(0, 80));
      if (t.hand) { // continued (SendMessage): its hand works again, in the background
        const h = this.hands.get(t.hand);
        if (h) { h.watch?.stop(); h.watch = null; void hand.handAb(h.name, ["tab", "keep", "live"], 15_000); emit({ type: "role_open", task: t.id, open: "" } as any); }
      }
      if (!gather && isNew) w.handed.push(info?.role ?? (e.subagent_type === THINK ? Cc.modelLabel(model) : t.who)); // the main handed work in this turn (said in one line, see result)
      emit({ type: "role", text: info ? `${info.pack} · ${info.role}` : "Aide", pack: info?.pack, role: info?.role, model,
        task: e.task_id, title: desc.slice(0, 60), gather } as any);
      // what this role was started with, as one tool row in its box (D44): its card and what Claude Code attached
      if (isNew) this.showLoaded(w, loaded.cardParts(w.cards?.[String(e.subagent_type)] ?? ""), t.log!.session_file!, { role: info?.role ?? "Aide", task: t.id });
      return;
    }
    if (e.type === "system" && e.subtype === "task_notification") {
      if (w.shells?.delete(String(e.task_id))) return; // a background shell ended
      const t = w.tasks.get(e.task_id); if (!t) return;
      t.running = false;
      t.inflight?.clear();
      routing.note({ kind: "end", session: w.id, call: t.call, task: t.id, who: t.who, model: t.model, status: e.status, ms: Date.now() - t.startedAt, usage: e.usage });
      flow.add({ type: "role_usage", task: t.id, role: t.info?.role ?? t.who, model: t.model, status: e.status, ms: Date.now() - t.startedAt, usage: e.usage });
      const sec = Math.round((Date.now() - t.startedAt) / 1000);
      // the role's end report (prompts.ts REPORT): before "§" is spoken, the "§자세히" (details) part stays on screen only
      const report = String(w.lastText.get(e.tool_use_id) || e.summary || "");
      const [head, ...rest] = report.split("§");
      // marked for a restart's drain but finished its own work before the drain reached it: done, its report read like any other
      if (t.drained && !t.userStop && !cutByRestart({ drained: true, hit: t.drainHit, report, status: e.status })) {
        t.drained = false;
        this.d.log?.(`  (${t.who} finished on its own during restart cleanup: reported as finished work, not interrupted work)`);
      }
      // "§맥락" (context) / "§답" (answer) (the question's own lines, src/asks.ts) are not part of the details
      const more = clean(`§${rest.join("§")}`.split("\n").filter((l) => !isAskLine(l)).join("\n")).split("\n")
        .map((l) => l.trim().replace(/^§\s*/, "").replace(/^자세히[:\s]*/, "")).filter(Boolean);
      // how long it took, the role's own guess, and that role's record (durations.mjs, 2026-12-09): in the box's details and
      // in the end record (estimate_ms beside ms, so the guess can be measured against what happened)
      if (t.log && e.status === "completed") try {
        const est = took.estimateIn(t.log.session_file, t.startedAt);
        if (est) t.log.estimate_ms = est; else delete t.log.estimate_ms;
        more.push(took.endLine(t.log.role, Date.now() - t.startedAt, est, took.stats(mem.AIDE_HOME())));
      } catch {}
      // an auto push that stopped during this work is told by code, whatever the role wrote (autopush.mjs, D72)
      const halted = !t.gather && e.status === "completed" ? takeStops(t.startedAt) : [];
      if (!t.gather) w.ended.push({ who: t.info ? `${t.info.pack} ${t.info.role}` : t.who, title: t.log?.goal?.slice(0, 40), text: [clean(head), ...halted].filter(Boolean).join(" "), answer: !!(t.think || t.pressed) && !t.userStop && !t.drained, at: Date.now(), task: t.id, follows: t.follows, drained: t.drained, dismissed: t.dismissed });
      t.pressed = false;
      if (e.status === "completed") {
        t.chip.done(`${t.info?.role ?? t.who} · ${t.tools}${L("번", " steps")} · ${sec < 60 ? `${sec}${L("초", "s")}` : `${Math.round(sec / 60)}${L("분", " min")}`}`, more.slice(0, 40));
        // the role's words are not read here (2026-12-05): Claude Code hands its result to the main (task-notification), and the
        // main says what is new (result below, by REPORT_BY). The box shows who worked and with what; the words stay in the log.
      } else if (t.dismissed) t.chip.done(`${t.info?.role ?? t.who} · ${L("닫음", "closed")}`);
      else t.chip.fail(`${t.info?.role ?? t.who} · ${e.status}`);
      // a report that asks or asks for something is not done: its box shows the context, the question and the answer buttons
      // (helper roleSlim), and stays unfolded (helper syncFolds). The main relays it; the answer continues the role (SendMessage).
      const whole = e.status === "completed" && !t.drained && !t.dismissed;
      const sum = [clean(head), ...more].filter(Boolean).join("\n") || String(e.status ?? "");
      { // ended by Claude Code's usage limit, not by itself or the user: asked about at Aide's next start (src/resume.ts)
        // stopped, but not by the user or the main (an interrupt once ended the Coder at work): a cut too, picked
        // up at Aide's next start. The user's stop button / "stop" / the main's TaskStop set userStop and are not.
        // ended for a restart (src/restart.ts drain): its words are what it did and what is left, and it is picked up at the next start
        const cut = t.drained && !t.userStop ? "restart" as const : e.status === "completed" ? undefined : taskLog.LIMIT_RX.test(sum) ? "limit" as const
          : /^(stopped|killed|cancell?ed|aborted)$/i.test(String(e.status ?? "")) && !t.userStop ? "crash" as const : undefined;
        Cc.logEnd(t, e.status === "completed" && cut !== "restart" ? "done" : "failed", sum, cut); }
      // one journal line for this end (src/cc/role-journal.ts, 2026-12-09): any project, any role. Not for a restart's cut (the
      // continued role ends again and writes its own) nor for a role that only gathers.
      if (t.log && !t.gather && !(t.drained && !t.userStop)) try {
        roleJournal.noteEnd(t.log, w.id, clean(head), e.status === "completed" && !t.dismissed, t.startedAt);
      } catch (err: any) { this.d.log?.(`  (couldn't write the role's end line to the journal: ${err?.message ?? err})`); }
      if (whole && !t.gather && !t.think) this.startQa(w, t, report);
      // Something to see (Tour step 1, 2026-12-09, src/show.ts reportKind): only a script code has checked. The role wrote it
      // before its report; code checks it now in a Chrome of its own (src/tour/check.ts). Passed: "tour ready". Failed,
      // or a registered screen changed with no script (src/visual.ts): the role is sent back once and its report is not
      // read meanwhile. Failed again: the report is told and only the page is opened ("open and view").
      const told = t.gather ? undefined : w.ended.at(-1);
      // the user asked to see it (its box's tour, a yes to its "Shall I give you a tour?", or "show me again" since it was handed this run)
      const again = this.againAt > 0 && this.againAt >= t.startedAt - 120_000;
      const consented = (!!t.viewAsked || again) && !t.userStop;
      t.viewAsked = false;
      const role0 = whole ? parseAsk(report) : null;
      const viewQ = (x: Ask | null) => !!x && (isViewLabel(x.yes) || /둘러\s?볼|둘러보기로|보여\s?드릴|\btour\b|show it to you/i.test(x.question));
      // the setting "Reporting work that changed a screen" (src/settings.ts tourReport): ask (default) · show · tell
      const how = tourReport();
      let found = whole ? parseShow(report) : undefined;
      const screens = [...(t.screens ?? [])];
      // every scene of its script was shown before (src/show.ts seenAll), by this work or another, before a restart or
      // after: an ordinary report told in words, neither checked nor sent back, unless the user asked to see it again
      const seen = !!found?.script && !consented && seenAll([found.script, ...(found.more ?? [])]);
      if (seen) found = undefined;
      else if (again && found?.script) this.againAt = 0;
      // no script and nothing on a registered screen (or only the box app, which shows after a restart): an ordinary report
      const due = whole && !t.gather && how !== "tell" && !seen && (!!found?.script || (screens.length > 0 && !needsRestart(screens)));
      /** the role box's question, the inbox's report and its kind, once what there is to see is known */
      const settle = (show: Show | undefined) => {
        let q = role0;
        const kind = reportKind(show);
        // a "Shall I give you a tour?" of the role's own is not a question when there is no checked script: nothing asks for one after the press
        if (kind !== "ready" && viewQ(q)) q = null;
        if (kind === "ready" && show && !consented) {
          const mode = viewMode("ready", { by: "setting", setting: how });
          if (mode === "show") { show = { ...show, auto: true }; if (viewQ(q)) q = null; } // tour right away
          else { show = { ...show, choice: true }; q = viewAsk(report, q, false, true); }
        }
        if (how === "tell" && (found || screens.length) && told) told.plain = true; // words only: read without its "Shall I give you a tour?"
        if (show && told) { told.show = show; told.consented = consented && kind === "ready"; }
        emit({ type: "role_end", task: t.id, status: e.status, asks: !!q, ...(q ? { ask: q.question, context: q.context, body: q.choice ? q.choice.tell : askBody(report, q.question), yes: q.yes, no: q.no } : {}) } as any);
        if (kind === "failed" && show?.url) { this.pages.set(t.id, show.url); emit({ type: "role_open", task: t.id, open: L("열어서 보기", "Open to review") } as any); }
        if (q) this.asks.set(t.id, { ...q, ...(show ? { show } : {}), task: t.id, who: t.think ? "고민" : t.info?.role ?? t.who, session: w.id,
          log: t.log ? { ...t.log, status: "done", summary: sum.slice(0, 4000), ms: Date.now() - t.startedAt } : undefined });
        if (q && this.closing.has(w)) this.askState(t.id, "stale"); // a role of an earlier work session asked
        return !!q;
      };
      let asks = !!role0;
      if (!due) asks = settle(undefined);
      else {
        const scripts = found?.script ? [found.script, ...(found.more ?? [])] : [];
        const check = scripts.length ? (this.d.checkTour ?? ((l) => checkTour(l, { log: this.d.log })))(scripts) : Promise.resolve<TourCheck>({ ok: false, failed: [], why: L("대본이 없어요", "there is no tour script") });
        const back = t.tourBack ?? 0;
        const job = check.catch((err): TourCheck => ({ ok: false, failed: [], why: String(err?.message ?? err) })).then((r): boolean => {
          if (r.ok) { t.tourBack = 0; settle({ ...found!, ready: true, ...(r.url ? { url: r.url } : {}) }); return false; }
          if (back < 1 && !t.dismissed && !t.userStop) { t.tourBack = back + 1; this.sendBack(w, t, scripts[0], r); return true; }
          t.tourBack = 0;
          settle(scripts.length ? { failed: r.why ?? r.failed.join(" / "), ...(r.url ? { url: r.url } : {}) } : undefined);
          return false;
        });
        if (told) told.check = job;
      }
      // its tab rests however it ended. The send is watched always; "open and view" shows only when the hand really put
      // something in it and the Writer is not waiting for an answer (an empty tab behind the button was seen once).
      if (Cc.isWriter(t.info) && t.hand) {
        const h = this.hands.get(t.hand);
        if (h) { void hand.handAb(h.name, ["tab", "keep", "throttled"], 15_000);
          // the hand may have left its first tab: what follows reads the tab it is on now
          const moved = hand.follow(h).catch(() => h.target);
          const end = Cc.writerEnd(t.filled ?? 0, asks);
          // the send is watched on every Writer tab, filled or not (2026-12-07, Fabrikam on LinkedIn: Easy Apply came prefilled,
          // the hand typed nothing, the watch never started, and the user's send reached Job Apply only by the mail check)
          if (end.watch) this.watchSent(h, t);
          if (end.open) {
            emit({ type: "role_open", task: t.id, open: L("열어서 보기", "Open to review") } as any);
            void moved.then(() => { void essayBar.watchHand(h.target, h.url, h.title).catch(() => {}); // the bar over its written answers (rewrite, less AI, sources)
              void this.groundMissing(h, t.who); }); // written answers the Writer left without checked grounds get them now (2026-12-07)
          } else { emit({ type: "role_open", task: t.id, open: "" } as any); this.d.log?.(`  (cc no "Open to review" for ${h.name}: ${asks ? "waiting for an answer" : "nothing filled in on the tab"})`); }
          if (e.status === "completed" && !t.drained && !t.dismissed) void moved.then(() => this.userStep(h, t));
        }
      }
      emit({ type: "done", text: L(`cc 역할 끝: ${t.who} (${e.status})`, `Role ended: ${t.who} (${e.status})`) });
      if (this.closing.has(w) && !Cc.running(w).length) this.finish(w); // the closed session's last role ended
      return;
    }
    if (e.type === "assistant") {
      const role = this.roleOf(w, e.parent_tool_use_id);
      for (const c of e.message?.content ?? []) {
        if (c.type === "text" && e.parent_tool_use_id && c.text.trim()) w.lastText.set(e.parent_tool_use_id, c.text);
        if (c.type !== "tool_use") continue;
        const n = String(c.name).split("__").pop()!;
        if (!e.parent_tool_use_id && (n === "Agent" || n === "SendMessage")) this.linkHand(w, c.id, n === "SendMessage" ? String(c.input?.to ?? "") : "", String(c.input?.prompt ?? c.input?.message ?? ""));
        if (!e.parent_tool_use_id && (n === "Agent" || n === "SendMessage")) (w.routed ??= []).push(routing.callOf(c.id, n, c.input));
        if (!e.parent_tool_use_id && n === "TaskStop") { const s = this.taskById(String(c.input?.task_id ?? c.input?.shell_id ?? "")); if (s) s.userStop = true; } // stopped on purpose
        // every Agent call of the main runs in the background (background.mjs, a hook in aide-core, D48): the stream still shows
        // the words the main wrote (run_in_background false or absent), so code does not read them
        if (!e.parent_tool_use_id && n === "Agent") { const u = firstUrl(String(c.input?.prompt ?? "")); if (u) this.urlByCall.set(c.id, u); }
        if (!e.parent_tool_use_id && n === "Agent") { w.bg.set(c.id, MAIN_WAITS ? c.input?.run_in_background === true : true); if (c.input?.model) w.modelByCall.set(c.id, String(c.input.model)); continue; } // shown as the role's box when the task starts
        if (n === PERMIT) continue;
        if (role) role.tools++;
        if (role) for (const f of screenFiles(n, c.input)) (role.screens ??= new Set()).add(f); // src/visual.ts
        if (role?.log && role.screens && role.screens.size !== (role.log.screens?.length ?? 0)) { role.log.screens = [...role.screens]; try { taskLog.record(role.log); } catch {} }
        if (role) (role.inflight ??= new Map()).set(String(c.id), { name: n, input: c.input, since: Date.now() });
        if (role && /^(ats_map|salary|essay_basis|read_posting)$/.test(n)) w.callers.push({ tool: n, task: role.id, at: Date.now() });
        // a step marked (steps.mjs): the box says where the role is, "step 4/8 · …"
        const lb = (n === "Bash" && stepLabel(c.input?.command, mem.AIDE_HOME())) || label(c.name, c.input, this.ab), hand = n === "Bash" && isHand(String(c.input?.command ?? ""), this.ab);
        if (role && hand && FILLS.test(String(c.input?.command ?? ""))) role.filled = (role.filled ?? 0) + 1;
        emit({ type: "tool", tool: n, args: c.input, text: `${role ? `${role.info?.role ?? role.who}: ` : ""}${lb}`, role: role?.info?.role, task: role?.id, label: lb,
          sub: !role && e.parent_tool_use_id ? true : undefined, // a role's tool whose role was not found: not the main's (role-owner.ts)
          icon: hand ? "sf:hand.tap" : n === "ats_map" ? "sf:map" : n === "look" ? "sf:eye" : n === "salary" ? "sf:magnifyingglass" : n === "company" ? "sf:building.2" : /^(read_session|recall|read_entry|remember)$/.test(n) ? "sf:brain" : /^Web/.test(n) ? "sf:globe" : /^mcp__claude_ai_/.test(String(c.name)) ? "sf:link" : n === "ToolSearch" ? "sf:magnifyingglass" : /^(read_posting|Read|Write|Edit)$/.test(n) ? "sf:doc.text" : n === "Bash" ? "sf:terminal" : "sf:wrench.and.screwdriver.fill",
          detail: n === "Bash" ? String(c.input?.command ?? "").slice(0, 200) : JSON.stringify(c.input ?? {}).slice(0, 160),
          id: c.id, code: n === "Bash" ? String(c.input?.command ?? "").slice(0, CODE_MAX) : undefined } as any);
      }
      return;
    }
    if (e.type === "user") this.toolOut(e); // every tool's result, main's and roles', so the row can show what really came back
    if (e.type === "user" && e.parent_tool_use_id) { // a role's tool results: did the Writer just read a form with a salary field?
      const role = this.roleOf(w, e.parent_tool_use_id);
      // the stop guard turned its tool down for a restart (src/restart.ts cutByRestart): its end is a cut
      if (role?.drained) for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
        const body = c?.type === "tool_result" ? (typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x?.text ?? "").join("\n")) : "";
        if (body.includes(DRAIN_SEEN)) role.drainHit = true;
      }
      // a tool result that carries the applicant's profile: shown as memory brought in (D44)
      for (const c of role?.inflight && Array.isArray(e.message?.content) ? e.message.content : []) {
        const tool = c?.type === "tool_result" ? role!.inflight!.get(String(c.tool_use_id))?.name ?? "" : "";
        const body = c?.type === "tool_result" ? (typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x?.text ?? "").join("\n")) : "";
        if (tool === "Bash" && body.includes(writing.APPEAL_HEAD)) { loaded.show(loaded.writingParts(body), { role: role!.info?.role ?? role!.who, task: role!.id }); continue; } // D51: the hand added it
        if (!/^(ats_map|read_posting)$/.test(tool)) continue;
        loaded.show(loaded.profileParts(body), { role: role!.info?.role ?? role!.who, task: role!.id });
      }
      if (role?.inflight) for (const c of Array.isArray(e.message?.content) ? e.message.content : []) if (c?.type === "tool_result") role.inflight.delete(String(c.tool_use_id));
      for (const c of role && Array.isArray(e.message?.content) ? e.message.content : []) { // ats_map's answer names the role's hand
        const out = c?.type === "tool_result" ? (typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x?.text ?? "").join("\n")) : "";
        const m = /^HAND: (h[\w-]+)/m.exec(out);
        if (m && this.hands.has(m[1])) { role!.hand = m[1]; this.hands.get(m[1])!.task = role!.id; Cc.noteHand(role!, m[1]); }
      }
      if (!role || !Cc.isWriter(role.info) || this.early?.task === role.id) return; // once per Writer run
      for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
        if (c.type !== "tool_result") continue;
        const out = typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x?.text ?? "").join("\n");
        // `ab fields` prints one "* Label = value" line per field
        const f = out.split("\n").map((l: string) => (l.match(/^\s*\*\s*(.+?)\s+=\s/) ?? [])[1]).find((l: string | undefined) => l && eyes.isSalary(l));
        if (f) { this.salaryEarly(w, role.id, f); return; }
      }
      return;
    }
    if (e.type === "result") {
      const noted = e.origin?.kind === "task-notification";
      w.active = false;
      // the turn's screenshot is in the model's memory now: on disk it becomes a note (cc/photos.ts, off until the user's yes)
      photos.afterTurn(sessions.sessionPath(w.id), this.d.log);
      // the turn an interrupt ended (error_during_execution): not an error to tell the user, the new words come next
      if (w.interrupting && e.is_error) { if (!noted) w.waiters.shift()?.done({ ...e, interrupted: true }); return; }
      const u = e.usage ?? {};
      // the routing log: these words, and who the main asked in this turn (a turn new_work hands to a new session is logged there)
      const calls = w.routed ?? [], asked = noted ? null : w.waiters[0]?.words;
      w.routed = [];
      if ((asked && !w.switchTo) || calls.length) routing.note({ kind: "turn", session: w.id, words: asked?.slice(0, 300) ?? null, main: MAIN_MODEL, calls,
        ms: e.duration_ms, in: u.input_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens, out: u.output_tokens, costTotalUsd: e.total_cost_usd });
      // the model that answered: the fallback when MAIN_MODEL was busy this turn (model_fallback, see retryEvent)
      const usedModel = w.fellBack ?? MAIN_MODEL; w.fellBack = undefined;
      emit({ type: "model", text: `${usedModel} (cc ${noted ? L("알림", "notice") : L("메인", "main")})`, ms: e.duration_ms, firstMs: e.ttft_ms, tokens: { input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0 } } as any);
      // the main's own buttons: "§버튼 …" (button) lines at the end of its answer (prompts.ts MAIN) go to Aide's box, not into speech
      const [said, ...tail] = String(e.result ?? "").split("§");
      const btns = e.is_error || noted ? [] : [...new Set(tail.map((l) => /^\s*버튼\s+(.{1,16}?)\s*$/.exec(l)?.[1]).filter((x): x is string => !!x))].slice(0, 3);
      if (btns.length) {
        this.clearMainOffers();
        btns.forEach((b, i) => { const id = `main:${Date.now()}:${i}`; this.mainOffers.set(id, b); emit({ type: "offer", task: id, label: b, role: "Aide" } as any); });
      }
      // "§일끝 title | did | left" (work finished) (prompts.ts MAIN): the result at hand is finished. Read by offerFresh, never spoken
      const finished = e.is_error ? undefined : tail.map((l) => /^\s*일끝[:\s]+([^\n]+)/.exec(l)?.[1]?.trim()).filter(Boolean).pop();
      if (finished) { const [title, did, ...left] = finished.split("|"); w.done = entry(title, did, left.join("|")); }
      const drop = (s: string) => clean(s.split(HANDED).join("").split(PASSED).join(""));
      let words = e.is_error ? "" : drop(said);
      // A role's end report that Claude Code slipped into the user's own turn (it hands a finished role's notice to the main
      // between tool calls, seen in the session file 2026-12-06): the main puts it under "§보고" (report) (prompts.ts MAIN), so the
      // answer is said and the report waits like any other (design: answer first, then let the user choose).
      let late = e.is_error || noted ? "" : drop(tail.filter((l) => /^\s*보고(?=[:\s]|$)/.test(l)).map((l) => l.replace(/^\s*보고[:\s]*/, "")).join("\n"));
      // …and when it does not (2026-12-07: the pack report was told as the answer to a question about the box's buttons),
      // code finds the paragraphs that retell the ended role. With nothing else left they are held back only when the turn
      // handed the question to someone: otherwise they may well be what the user asked.
      if (words && !noted && !late) {
        const others = w.ended.filter((x) => !x.answer);
        const s = splitSlip(said.split(HANDED).join("").split(PASSED).join(""), others); // before clean(): it drops blank lines
        if (s.report && (s.own || calls.length)) { words = drop(s.own); late = drop(s.report); this.d.log?.("  (split the finished-work report mixed into the answer off to the queue)"); }
      }
      // one report per call: whose it is, by its own words
      const report = (text: string) => {
        const x = w.ended.length ? w.ended.splice(pickEnded(text, w.ended), 1)[0] : undefined;
        // a role that ended for a restart: what it left is in its record and is picked up after the restart, not read aloud now
        if (x?.drained) {
          this.d.log?.(`  (not reading the report from ${x.who}, wrapped up for the restart)`);
          // the main saw the report and would think it was said (2026-12-09: "but I already said that report just now"): it was not
          this.aside.push(`[not read] The report from ${x.who} was wrapped up for the restart, so it was not read to the user (task id: ${x.task ?? "?"}). The user has not heard it yet: don't treat it as already said.`);
          this.aside = this.aside.slice(-4);
          return;
        }
        if (x?.dismissed) { this.d.log?.(`  (not reading the report from ${x.who}, whose box was closed)`); return; }
        // its tour script is being checked: the report waits; sent back to the role, it is never read (its next report is)
        if (x?.check) {
          const job = x.check; x.check = undefined;
          void job.then((back) => {
            if (!back) { report2(x, text); return; }
            this.d.log?.(`  (not reading the report from ${x.who}, sent back to fix the tour script)`);
            this.aside.push(`[not read] The report from ${x.who} failed the tour script check and was sent back to the role, so it was not read to the user (task id: ${x.task ?? "?"}).`);
            this.aside = this.aside.slice(-4);
          });
          return;
        }
        report2(x, text);
      };
      const report2 = (x: Ended | undefined, text: string) => {
        if (x?.plain) text = withoutViewQuestion(text) || text;
        if (this.d.report) this.d.report(this.speakable(text), x ? [x.who] : [], { title: x?.title, answer: x?.answer, task: x?.task, follows: x?.follows, ...(x?.show ? { show: x.show, consented: x.consented } : {}) });
        else this.d.say(this.speakable(text), REPORT_BY);
      };
      // a role's report retold (noted): the inbox decides when it is said (src/inbox.ts)
      if (words && noted) report(words);
      else if (words) this.d.say(this.speakable(words));
      // never hand work over in silence (design: work is never handed over silently): the main forgot its line, code says it
      else if (!noted && w.handed.length) this.d.say(L(`${[...new Set(w.handed)].join(", ")}에게 맡겼어요.`, `Handed to ${[...new Set(w.handed)].join(", ")}.`));
      else if (!noted && late && calls.length) this.d.say(L("이어서 맡겼어요.", "Handed on."));
      if (late) report(late);
      if (noted && !words) { // nothing new to tell ("(전달됨)", delivered). Something to see still waits for the user's yes.
        const x = w.ended[0];
        if ((x?.show || x?.check) && !x.drained && !x.dismissed) report(x.text); else w.ended.shift();
      }
      // a role that ended before these words were sent has had its turn (or an interrupt cancelled it): nothing waits on it
      if (!noted) { const sent = w.waiters[0]?.at; if (sent) w.ended = w.ended.filter((x) => x.at >= sent); }
      if (!noted) w.handed = [];
      // the main's answer ends on a question or an offer: that is the question the user hears now (src/floor.ts). A role's when the
      // main relays the question of a role it waited for (gather), else the main's own. Its own: an offer without "?" waits
      // for an answer too ("If you like, I'll hand it to the Coder."), judged by a small model while it is said (src/ask-end.ts, 2026-12-09)
      if (!noted && words.trim()) {
        const g = endsOnMark(words) ? [...w.tasks.values()].filter((t) => t.gather && this.asks.has(t.id) && t.startedAt >= (w.waiters[0]?.at ?? Infinity)) : [];
        if (g.length === 1) this.listen(g[0].id);
        else void holdForAnswer(words, { log: this.d.log, judge: this.d.askEnd })?.catch(() => {});
      }
      if (!noted) w.waiters.shift()?.done(e);
      // A turn the user did not start (a role's report) ends here, with no turn() to emit its "done". Its tool calls had put
      // Aide's box on "Thinking"; without this the ring stayed on after it ended, while nothing ran (2026-12-15, the user:
      // "occupied more than maybe 15 seconds", the reports had gone to the queue, unspoken). coworker.ts goes back to idle.
      if (noted) emit({ type: "done", text: L(`cc 알림 차례 끝 (${e.duration_ms ?? 0}ms)`, `Notice turn ended (${e.duration_ms ?? 0}ms)`) });
    }
  }

  /** Tool results go to the history next to their call (by id): the log can open a row and show the real output. */
  /** Words to be spoken lose their paths, commands, links and ids (src/speech.ts); those go to a chip the user can open. */
  private speakable(words: string, who?: string): string {
    const r = spoken(words);
    if (r.refs.length) act(who ? L(`${who} · 말에서 뺀 파일·명령·링크`, `${who} · files, commands, links kept out of speech`) : L("말에서 뺀 파일·명령·링크", "Files, commands, links kept out of speech"),
      { icon: "sf:link", state: "done", details: r.refs.slice(0, 20) });
    return r.say || words;
  }

  /** The role a tool call belongs to. An unknown parent id goes to the one running role whose start this Aide did not see
   *  (see orphan above); with two such roles it is not guessed. */
  private roleOf(w: Work, parent: string | null | undefined): Task | null {
    if (!parent) return null;
    const t = w.byToolUse.get(parent);
    if (t) return t;
    const orphans = [...w.tasks.values()].filter((x) => x.running && x.orphan);
    if (orphans.length !== 1) return null;
    orphans[0].orphan = false;
    w.byToolUse.set(parent, orphans[0]);
    return orphans[0];
  }

  private toolOut(e: any) {
    for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (c?.type !== "tool_result" || !c.tool_use_id) continue;
      const out = typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x?.text ?? "").filter(Boolean).join("\n");
      emit({ type: "tool_out", id: c.tool_use_id, text: out.length > OUT_MAX ? out.slice(0, OUT_MAX) : out, full: out.length, error: c.is_error === true || undefined } as any);
    }
  }

  /** A JXA script run as Aide.app (2026-12-04): Accessibility and Chrome control are granted to Aide, not to the session's own
   *  Bash, so osascript from Bash fails with -1728 where this works. A missing grant opens its Settings page and says so. */
  static async macScript(script: string, arg: string, confirm = false): Promise<string> {
    if (!script.trim()) return "Error: script is empty.";
    const pane = (p: string) => { try { spawn("open", [`x-apple.systempreferences:com.apple.preference.security?${p}`], { stdio: "ignore", detached: true }).unref(); } catch {} };
    // An app Aide has never scripted raises macOS's "allow Aide to control …?" dialog. Asked first, without the dialog: reading
    // needs none (look), and doing needs the user told before the dialog comes (2026-12-04: a role scripted TextEdit to count
    // what look had already read, and the dialog came up unannounced)
    if (!confirm) {
      const apps = [...new Set([...script.matchAll(/Application\(\s*["'`]([^"'`]+)["'`]\s*\)/g)].map((m) => m[1]))];
      for (const app of apps) {
        // Application("com.apple.Notes") names the app by its id
        const c = await desktopAsync({ op: "consent", ...(/^[\w-]+(\.[\w-]+)+$/.test(app) ? { bundle: app } : { app }) }, 10000).catch(() => null);
        // macOS could not tell (the app did not start in time, or no answer): the dialog may come, the same as asking
        if (c?.consent === "ask" || c?.consent === "not_running" || !c) return `PERMISSION_NEEDED ask: Aide has never controlled ${app}, so running this script will make macOS show an "Allow" dialog. If you are reading text on that app's screen, read it with look(app: "${app}", and for a long document all: "yes"): no dialog appears. If you really have to operate the app, first tell the user in one sentence, 'Working with ${app} will bring up a permission dialog; if you allow it, I'll carry on', and when they agree, call again with confirm: "yes".`;
      }
    }
    try {
      return (await runJxaViaHelper(script, arg)) || "(no result)";
    } catch (e: any) {
      const m = String(e?.message ?? e);
      if (m === "ACCESS") {
        // nothing is asked or opened on its own; "confirm" is the user saying so, and then the helper app asks macOS once
        if (!confirm) return `PERMISSION_NEEDED accessibility: ${NO_AX()} No dialog or window was opened. Tell the user that in one sentence. Only when the user says they will turn it on, call the same script again with confirm: "yes".`;
        askSwitch("accessibility"); pane("Privacy_Accessibility");
        return "PERMISSION_NEEDED accessibility: asked macOS once and opened the Accessibility settings screen. Tell the user in one sentence, 'Please turn Aide on, and once you do I'll carry on', and when they answer that it is on, call the same script again."; }
      if (/-1743|not authori[sz]ed to send Apple events/i.test(m)) { pane("Privacy_Automation");
        return `PERMISSION_NEEDED automation: Aide doesn't have permission to control that app (${m.slice(0, 120)}). The settings screen (Automation) has been opened. Tell the user in one sentence, 'Please turn that app on under Aide', and when they answer that it is on, call again.`; }
      return `Error: ${m.slice(0, 400)}`;
    }
  }

  private async tool(w: Work, name: string, a: any): Promise<McpResult> {
    if (name === PERMIT) {
      const r = (this.d.permit ?? permit)(String(a?.tool_name ?? ""), a?.input);
      this.d.log?.(`  (cc permit: ${r.behavior === "deny" ? "refused" : "let in"} ${a?.tool_name})`);
      return { text: JSON.stringify(r) };
    }
    if (this.d.hands?.[name]) return this.d.hands[name](a);
    if (name === "project_work") {
      const said = String(w.waiters[0]?.words ?? "");
      return { text: await ownWork.fromMain(a ?? {}, { words: said.startsWith("[") ? "" : said, front: async () => { const p = (await this.seen)?.[1], app = seenApp(p); return p ? { app: app?.app ?? p.front, window: app?.window, url: app ? undefined : p.url } : null; } }) };
    }
    if (name === "recall") return { text: ctx.recall(a.query, a.day, new Date(), /^(yes|true|1|네|응)$/i.test(String(a.conversation ?? ""))) };
    if (name === "read_entry") return { text: ctx.readEntry(a.id) };
    if (name === "read_session") return { text: ctx.readSession(String(a.path ?? ""), String(a.query ?? "")) };
    if (name === "new_work") {
      if (!w.turns) return { text: "This session is itself the new one just opened with what was just said. Handle it here without new_work." };
      w.switchTo = entry(a.title ?? a.summary, a.did, a.not_done);
      return { text: `This session is being closed, and a new session will take what was just said. Answer only "${PASSED}" and finish.` };
    }
    // the one way the main restarts Aide or the box (src/restart.ts): drain, wait for the speech, pick up after. A role never
    // gets here: the stop guard turns its call down (stopguard.mjs).
    if (name === "question") return { text: floor.act(String(a?.id ?? ""), String(a?.action ?? ""), "main", String(a?.which ?? "")) };
    if (name === "restart") return { text: requestRestart({ kind: a?.kind === "box" ? "box" : "aide", build: /^(yes|true|1)$/i.test(String(a?.build ?? "")), force: /^(yes|true|1)$/i.test(String(a?.force ?? "")), why: String(a?.why ?? "") }) };
    if (name === "remember") return { text: await this.remember(w,String(a.drawer ?? ""), String(a.text ?? "")) };
    if (name === "mac_script") return { text: await Cc.macScript(String(a?.script ?? ""), String(a?.arg ?? ""), /^(yes|true|1)$/i.test(String(a?.confirm ?? ""))) };
    if (name === "look") {
      // what the user sees now: the page or the app window as a person reads it (look.ts) and a picture taken now (2026-12-04).
      // Another app: the window the user was looking at when they spoke (by then Aide's own box may be in front), unless the
      // role names an app; "Chrome": the front tab.
      const want = String(a?.app ?? "").trim(), whole = /^(yes|true|1|네|응)$/i.test(String(a?.all ?? "")) ? { scope: "all" as const } : {};
      const appOpt = /chrome|크롬/i.test(want) ? false as const : want ? { app: want, ...whole } : this.pressApp ? { ...this.pressApp, ...whole } : whole;
      const fail = (e: any) => ({ front: "", error: String(e?.message ?? e), ms: 0 } as Page);
      const [pg0, sh] = await Promise.all([readPage(PAGE_MAX, { app: appOpt }).catch(fail), this.d.freshShot ? this.d.freshShot().catch(() => null) : Promise.resolve(null)]);
      // the press-time window is gone (closed, or the app quit): what is in front now
      const pg = !want && this.pressApp && pg0.app && !pg0.app.ok && !(pg0.app as any).skipped ? await readPage(PAGE_MAX, { app: whole }).catch(fail) : pg0;
      const head = sh?.file ? `[Screenshot: ${sh.file} (taken just now). If you need to see how it looks, open it with Read.]` : sh?.why ? `[${sh.why}]` : "[화면 사진을 찍지 못했어]";
      return { text: `${head}\n${pageBlock(pg, false, LOOK_MAX)}` };
    }
    // every role's browser rungs (cc/browse.ts, section 03 'ladder'): a background tab in Aide's Chrome, or the user's signed-in one
    if (name === "browse") return { text: await browseTool.browse(a) };
    return { text: `Error: unknown tool ${name}` };
  }

  /** essay_basis: what a written answer rests on, checked in code (grounds check) and kept with the
   *  application: a posting quote must be on the page, a profile or resume fact must be a real entry, research needs its URL.
   *  The bar's "grounds" button shows them later (src/essay-bar.ts). */
  private async essayBasis(a: any, task?: string): Promise<string> {
    const h = this.handFor(task, String(a?.hand ?? "").trim() || undefined);
    if (!h) return "Error: I don't know which hand this application belongs to. Call again with hand set to the hand name (HAND) that ats_map gave.";
    const question = String(a?.question ?? "").trim(), answer = String(a?.answer ?? "").trim();
    if (!question || !answer) return "Error: question and answer (exactly as entered in the field) are required.";
    const [page, form, fields] = await Promise.all([hand.evalTab(h.target, "(document.body ? document.body.innerText : '').slice(0, 40000)"), hand.evalTab(h.target, "location.href"),
      // fields inside the page's own shadow roots too (SmartRecruiters, 2026-12-08: the check said "not in the form" for a filled one)
      hand.evalTab(h.target, "(() => { const all = (r, o = []) => { o.push(...r.querySelectorAll('textarea, input')); for (const x of r.querySelectorAll('*')) if (x.shadowRoot) all(x.shadowRoot, o); return o; }; return all(document).map((e) => e.value || '').filter((v) => v.length > 40); })()")]);
    // the posting as read at ats_map is added by grounds.py (work/postings), so a quote from it holds on any site
    const input = { question, answer, grounds: Array.isArray(a?.grounds) ? a.grounds : [], page: String(page?.value ?? ""), posting_url: h.url, form_url: String(form?.value ?? h.url), title: h.title, by: "ai" };
    const r = await essayGrounds.grounds("check", input, 120_000);
    if (!r) return "Error: couldn't save the grounds. Leave this answer as it is and move on to the next one.";
    const sq = (x: string) => x.replace(/\s+/g, " ").trim();
    const inField = Array.isArray(fields?.value) ? (fields!.value as string[]).some((v) => sq(v) === sq(answer)) : true;
    const dropped = (r.dropped ?? []).map((d: any) => `- ${d.kind} "${String(d.quote ?? d.text ?? d.ref ?? "").slice(0, 80)}" (under "${String(d.sentence ?? "").slice(0, 60)}"): ${d.why}`).join("\n");
    const bare = (r.unsupported ?? []).map((s: string) => `- "${s.slice(0, 120)}"`).join("\n");
    return `${r.grounds.length} grounds passed the check and were saved with this answer (only the ones that passed are kept).`
      + (inField ? "" : `\nNo field in the form has text identical to this answer: call again with answer set to exactly the text you put in the field.`)
      + (dropped ? `\nDropped grounds (fix them and call again: posting sentences must be copied letter for letter from JOB POSTING, P/R are the numbers in APPLICANT FACTS):\n${dropped}` : "")
      + (bare ? `\nSentences with no grounds at all: give grounds, or fix or remove the sentence in the field, then call again:\n${bare}` : "");
  }

  /** The posting in a hand's tab, read once per hand (src/essay-grounds.ts): folded parts opened, kept for every later check. */
  private postings = new Map<string, string>();
  private async postingFor(h: { name: string; target: string; url: string }): Promise<string> {
    const had = this.postings.get(h.name);
    if (had) return had;
    const run = async (js: string) => { const r = await hand.evalTab(h.target, js, 20_000); return r && !r.error ? r.value : undefined; };
    const form = String(await run("location.href") ?? h.url);
    const p = await essayGrounds.readPosting(run, h.url, form).catch(() => null);
    this.d.log?.(`  (cc read posting: ${p ? `${p.chars} chars${p.opened ? `, expanded ${p.opened} collapsed sections` : ""}${p.ats ? ", added job site data" : ""}` : "failed"})`);
    if (p?.text && p.chars >= 300) this.postings.set(h.name, p.text);
    return p?.text ?? "";
  }

  /** A Writer ended: written answers on its form without checked grounds get them now, as the bar's "grounds" makes them. */
  private async groundMissing(h: { target: string; url: string; title: string }, who: string) {
    const run = async (js: string) => { const r = await hand.evalTab(h.target, js, 20_000); return r && !r.error ? r.value : undefined; };
    const lines = await essayGrounds.groundMissing(run, h.url, h.title).catch(() => [] as string[]);
    if (lines.some((l) => /made now|could not/.test(l))) act(L(`${who} · 서술형 근거 확인`, `${who} · written answer sources`), { icon: "sf:doc.text.magnifyingglass", state: "done", details: lines });
  }

  /** The resume as it is today (profile.json files.resume_json), for judging where the applicant sits in a pay range. */
  static resumeText(): string {
    try {
      const f = String(JSON.parse(readFileSync(P.profile(), "utf8")).files?.resume_json ?? "");
      return f ? readFileSync(f.replace(/^~(?=\/)/, process.env.HOME ?? ""), "utf8") : "";
    } catch { return ""; }
  }

  /** The end of a handed-off role, for Command Center's list (same id: the last line wins). */
  private static logEnd(t: Task, status: taskLog.TaskStatus, summary: string, cut?: taskLog.Cut) {
    if (!t.log) return;
    try { taskLog.record({ ...t.log, status, summary: summary.slice(0, 4000), ms: Date.now() - t.startedAt, ...(cut ? { cut } : {}) }); } catch {}
  }

  /** The Writer's hand goes into its record line, so a Writer cut by a restart can be continued on the same tab. */
  private static noteHand(t: Task, name: string) {
    if (!t.log || t.log.hand === name) return;
    t.log.hand = name;
    if (t.running) try { taskLog.record({ ...t.log }); } catch {}
  }

  /** May this cut role be continued at Aide's start without asking (src/resume.ts auto)? An Application Writer only on its own
   *  form tab, still connected (a new Writer without it would take whatever tab is in front, cc ats_map); any other role yes. */
  canAutoResume(t: taskLog.Task): boolean {
    if (!(t.pack && /job\s*search/i.test(t.pack) && /writer/i.test(t.role))) return true;
    return !!t.hand && this.hands.has(t.hand) && hand.handAlive(t.hand);
  }

  /** "Continue" on work cut off before Aide started (src/resume.ts): the main continues each role, the same one when it
   *  can (SendMessage in this same session), else the same role anew, told to read the cut role's own record first.
   *  how "auto": Aide picked it up by itself at its start (2026-12-06, the user asked for this). */
  resumeCut(cut: taskLog.Task[], how: "button" | "auto" | string = "button"): Promise<void> {
    const now = (() => { try { return String(JSON.parse(readFileSync(Cc.STATE(), "utf8")).id ?? ""); } catch { return ""; } })();
    const why = (c?: taskLog.Cut) => c === "limit" ? "cut off by the token (usage) limit" : c === "crash" ? "cut off because the session process died or was stopped by something other than the user" : "cut off when Aide restarted";
    const lines = cut.map((t) => {
      const same = !!t.session && t.session === (this.work?.id ?? now);
      const file = existsSync(t.session_file) ? t.session_file : "";
      const h = t.hand && this.hands.has(t.hand) ? t.hand : "";
      // its background shells ran outside its session (detach.mjs): what became of each one it never got the result of
      const jobs: string[] = (() => { try { return detach.jobBrief(t.id); } catch { return []; } })();
      // finished steps, what each left, and the step it was in (steps.mjs): instead of reading the whole record again
      const steps: string[] = (() => { try { return stepBrief(mem.AIDE_HOME(), t.id); } catch { return []; } })();
      return `- ${t.pack ? `${t.pack} › ` : ""}${t.role} · goal: ${t.goal} · ${why(t.cut)} · cut off at ${t.at}
  role id: ${t.id} · ${same ? "Same session as the current main one: call it again with SendMessage(to: this id)." : "This role belongs to a different (past) session, so SendMessage cannot reach it: assign the same role anew."}
  ${file ? `That role's record file (it has all the instructions and what was done): ${file}` : "That role's record file has been deleted: continue from the goal and the summary below."}${h ? `\n  The hand (back tab) for this application: write "손: ${h}" exactly as is in the instructions. It continues filling in the application that was being filled in that tab.` : ""}${t.summary ? `\n  Remaining summary: ${t.summary.slice(0, 600)}` : ""}${steps.map((j) => `\n  ${j}`).join("")}${jobs.map((j) => `\n  ${j}`).join("")}`;
    }).join("\n");
    const who = how === "auto" ? "it was decided to continue automatically without asking the user (what the user wanted: when Aide is turned off and on again, cut-off work continues right away without having to ask)"
      : `${how === "button" ? "the user pressed 'Resume'" : `the user said "${how}", so it was decided to continue`}`;
    const note = `[Resume cut-off work] When Aide started, it found work that was cut off last time, and ${who}. For each role below, assign it to continue from where it was cut off (with run_in_background). If SendMessage does not work (no such id, error), assign the same role anew with Agent, and in the first line of the instructions write "Resuming cut-off work: first read this record file with Read (from the end if it is long), do not redo what has already been done, and do what remains" along with that file path. If there is no record file, give the goal and summary and have it start from the beginning, checking as it goes. If there are "단계 기록" (step record) lines under a role, do not have it read the whole record file; copy those lines into the instructions as they are: it does not redo finished steps, starts from the step marked "하던 중" (in progress), and looks at the end of the record file only for what is missing. If there is a "뒤 명령" (background command) line under a role, copy that line into the instructions as it is: that command runs outside the role, so it was not cut off by the restart, and its result is in that output file. If the record ends with a tool call that has no result, have it first check whether that call finished, and make sure no old process is still alive before running it again. Also write in the instructions: "Do not do anything irreversible such as sending or submitting applications, sending mail or messages, git push, deploying, or deleting; go only as far as the step before it (filling in, drafting)". Assign each role only once: do not split the same work between two roles. After assigning, say in one sentence who you handed what to. Do not assign a role whose record already ends with a final report and has nothing left to continue; the user has not heard that report yet, so pass on only what is new in one or two sentences.\n${lines}`;
    return this.turn(how === "auto" ? L("[자동] Aide: 끊긴 일 이어서 하기", "[auto] Aide: resume cut-off work") : L("[버튼] Aide: 이어서 하기", "[button] Aide: resume"), { note })
      .finally(() => { bus.emit("resume_turn", cut.map((t) => t.id)); }); // src/resume.ts: what has not started by now is not picked up
  }

  /** What a Writer's tab gets when the Writer ends: the send watch always (the send is the user's whatever the hand typed,
   *  and a watch only reads the page), "open and view" only when the hand put something in and no answer is awaited. */
  static writerEnd(filled: number, asks: boolean): { watch: boolean; open: boolean } {
    return { watch: true, open: filled > 0 && !asks };
  }

  private static isWriter(info?: RoleInfo) { return !!info && /job\s*search/i.test(info.pack) && /writer/i.test(info.role); }

  /** The main names the application's hand in its instruction to the Writer ("손: <name>", hand; see hear()). That links the
   *  Writer's box to its tab for "open and view", for a new Writer and for one continued with SendMessage (whose stream
   *  events may carry an id this session never saw, e.g. after Aide restarted). */
  private linkHand(w: Work, callId: string, to: string, text: string) {
    const name = /손:\s*(h[\w-]+)/.exec(text)?.[1];
    if (!name || !this.hands.has(name)) return;
    const t = to ? this.taskById(to) : undefined;
    if (t) this.bindTask(t, name); else w.handByCall.set(callId, name);
  }
  private bindTask(t: Task, name: string) {
    const h = this.hands.get(name); if (!h) return;
    for (const o of this.hands.values()) if (o !== h && o.task === t.id) o.task = undefined; // a Writer has one hand
    t.hand = name; h.task = t.id; h.claimed = true;
    Cc.noteHand(t, name);
    this.d.log?.(`  (cc hand ${name} ↔ ${t.info?.role ?? t.who} ${t.id.slice(0, 8)})`);
  }

  private taskById(id: string): Task | undefined { for (const w of this.works) { const t = w.tasks.get(id); if (t) return t; } return undefined; }

  /** Which role made this tool call. The stream shows the call (with its role) about when the tool server gets it. */
  private async callerTask(w: Work, tool: string): Promise<string | undefined> {
    for (let i = 0; i < 20; i++) {
      // every session's stream: one tool server serves them all, so the call may come from a role in a closed session
      for (const x of [w, ...this.works.filter((y) => y !== w)]) {
        const k = x.callers.findIndex((c) => c.tool === tool && Date.now() - c.at < 60_000);
        if (k >= 0) return x.callers.splice(k, 1)[0].task;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return undefined;
  }

  /** The hand a role works with: its own, else the one named, else the only one. */
  private handFor(task?: string, name?: string): HandState | undefined {
    const named = name ? this.takeNamed(name, task) : undefined;
    if (named) return named;
    const t = task ? this.taskById(task) : undefined;
    const own = (t?.hand && this.hands.get(t.hand)) || [...this.hands.values()].find((h) => task && h.task === task);
    if (own) return own;
    if (name && this.hands.has(name)) return this.hands.get(name);
    return this.hands.size === 1 ? [...this.hands.values()][0] : undefined;
  }

  /** The hand a Writer names is the tab its form is in: that hand becomes the task's (2026-12-09, Initech in Aide's Chrome).
   *  The Writer had opened the form with browse, a page hand the main did not know; the salary tool and ats_map took the
   *  task's first hand (the LinkedIn posting's) instead, so the grounds went with that tab and the bar, put on the task's
   *  hand when the Writer ends, never reached the form. Another running Writer's hand is not taken. */
  private takeNamed(name: string, task?: string): HandState | undefined {
    let h = this.hands.get(name);
    if (!h) {
      const b = hand.hands().find((x) => x.name === name && x.kind === "browse");
      if (!b || !(this.d.handAlive ?? hand.handAlive)(name)) return undefined;
      h = { ...(hand.claimBrowse(name) ?? b), claimed: true };
      this.hands.set(name, h);
      this.d.log?.(`  (cc hand ${name}: the application tab the role opened with browse is now this application's hand)`);
    }
    if (!task || h.task === task) return h;
    const other = h.task;
    if (other && this.works.some((x) => Cc.running(x).some((y) => y.id === other))) return undefined;
    const t = this.taskById(task);
    const old = t?.hand && t.hand !== name ? this.hands.get(t.hand) : undefined;
    if (old?.task === task) old.task = undefined;
    h.task = task;
    if (t) { t.hand = name; Cc.noteHand(t, name); }
    return h;
  }

  /** A posting in its own background tab with a hand on it (src/v2/ab.ts). LinkedIn's list page shows the posting by
   *  its id: the tab opens the posting's own page, so the copy is the same posting. */
  private async openHand(url: string, title: string): Promise<{ ok: true; hand: HandState } | { ok: false; why: string }> {
    const posting = postingOf(url);
    const o = await hand.openHand(posting, title);
    if (!o.ok) return o;
    // the posting the tab opened, not the list page: its grounds (salary, written answers) and the bar key on it. With
    // the list's address every posting from one LinkedIn search shared one grounds file (2026-12-09, Initech's salary)
    const h: HandState = { ...o.hand, url: posting, title };
    this.hands.set(h.name, h);
    this.d.log?.(`  (cc hand ${h.name}: ${title.slice(0, 50)} · back tab)`);
    return { ok: true, hand: h };
  }

  /** "Open and view" in a Writer's box: its tab comes to the front with the send button marked. Also a role box's answer
   *  buttons ("ask:yes:<task>", "ask:no:<task>") and the buttons under the main's own answer. */
  async openTask(id: string): Promise<boolean> {
    const a = /^ask:(yes|no):(.+)$/.exec(id);
    if (a) return this.pressAsk(a[2], a[1] === "yes");
    if (id.startsWith("board:")) return this.boardPress(id);
    if (this.mainOffers.has(id)) { // a button under the main's own answer
      const label = this.mainOffers.get(id)!;
      this.clearMainOffers();
      // the Knowledge Map comes up at once (the Tutor draws on it a moment later)
      if (KNOWMAP_OFFER.test(label)) void this.openKnowmap();
      void this.turn(L(`[버튼] Aide: ${label}`, `[button] Aide: ${label}`));
      return true;
    }
    // a report whose tour failed its check: "open and view" only opens the page, in the user's Chrome
    const page = this.pages.get(id);
    if (page) { (this.d.openPage ?? openInChrome)(page); this.d.log?.(`  (Open to view: ${page})`); return true; }
    const h = [...this.hands.values()].find((x) => x.task === id) ?? (() => { const t = this.taskById(id); return t?.hand ? this.hands.get(t.hand) : undefined; })();
    if (!h) return false;
    const r = await (this.d.show ?? hand.show)(h);
    this.d.log?.(`  (cc Open to view ${h.name}: ${r.ok ? `Send button ${r.send || "not found"}${(r as any).window ? ` · window brought back (${(r as any).window})` : ""}` : r.why})`);
    // the tab is gone (Aide's Chrome was quit or the Mac restarted): Chrome keeps no typed values over a quit (measured
    // 2026-12-07, even with session restore), so the only way is to fill it again
    if (!r.ok && (r as any).gone) {
      emit({ type: "role_open", task: id, open: "" } as any);
      this.d.say(L(`${h.title.slice(0, 30)} 지원서 탭이 크롬이 꺼지면서 사라졌어요. 다시 채울까요?`, `The ${h.title.slice(0, 30)} application tab closed with Chrome. Fill it again?`));
      this.hands.delete(h.name); void hand.closeHand(h.name);
    }
    return r.ok;
  }

  /** What the user must do themselves on a tab: "login" (a sign-in page: a password field, a sign-in address, or only
   *  "sign in with …" buttons), "check" (a security check or a captcha to tick), or "" (nothing). Read only. */
  static readonly USER_STEP_JS = `(() => { const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const q = (s) => [...document.querySelectorAll(s)].filter(vis);
    const words = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ');
    const btns = q('button, a, [role=button], input[type=submit]').map(words).filter((t) => t && t.length < 50);
    const head = (document.title + ' ' + q('h1, h2, [role=dialog] h1, [role=dialog] h2, [role=heading]').map(words).join(' ')).slice(0, 400);
    const pw = q('input[type=password]').length > 0;
    const addr = /\\/(log-?in|sign-?in|sign_in|signin|authentication|auth|session\\/new|account\\/login)(\\/|\\?|$)/i.test(location.pathname);
    const only = btns.some((t) => /^(sign in|log in|continue) with (email|google|apple|linkedin|microsoft)/i.test(t)) && !q('input:not([type=hidden]):not([type=search]), textarea').some((e) => !/email|search/i.test(e.type + e.name + e.id));
    const check = /security check|verify you are human|are you a robot|checking your browser|just a moment/i.test(head)
      || q('iframe').some((f) => /recaptcha\\/(api2|enterprise)\\/anchor|hcaptcha\\.com.*checkbox|challenges\\.cloudflare\\.com/i.test(f.src || '') && f.getBoundingClientRect().height > 40);
    const login = pw || addr || only || /^(sign in|log in|se connecter|anmelden|connexion)\\b/i.test(head.trim());
    return JSON.stringify({ need: check ? 'check' : login ? 'login' : '', host: location.host.replace(/^www\\./, ''), url: location.href.slice(0, 200) });
  })()`;
  /** Writers waiting for the user to sign in or pass a check in their tab: task id -> stop */
  private signIn = new Map<string, () => void>();

  /** A Writer stopped at a sign-in or a security check (2026-12-07, applying moved to Aide's own Chrome, where the user is not
   *  signed in everywhere). Its box gets "Log in" (the tab comes up, as with "open and view"), Aide says it once, and when the page
   *  no longer asks (read every 3 s, 15 minutes at most) the same Writer is continued on the same tab. Passwords and captchas
   *  are the user's: Aide never types them. */
  private async userStep(h: HandState, t: Task) {
    const read = async () => { const r = await hand.evalTab(h.target, Cc.USER_STEP_JS, 10_000); try { return r && !r.error ? JSON.parse(String(r.value)) : null; } catch { return null; } };
    const first = await read();
    if (!first?.need) return;
    this.signIn.get(t.id)?.();
    const login = first.need === "login";
    const site = String(first.host ?? "");
    emit({ type: "role_open", task: t.id, open: login ? L("로그인하기", "Sign in") : L("확인하기", "Check") } as any);
    this.d.say(login ? L(`${site}에 로그인이 필요해요. 상자의 로그인하기를 눌러 직접 로그인해 주시면 이어서 채울게요.`, `${site} needs you to sign in. Press Sign in in the box and sign in yourself; I'll carry on after.`)
      : L(`${site}에서 사람 확인이 필요해요. 상자의 확인하기를 눌러 직접 해 주시면 이어서 채울게요.`, `${site} wants a human check. Press Check in the box and do it yourself; I'll carry on after.`));
    const chip = act(`${login ? L("로그인 기다리는 중", "Waiting for your sign-in") : L("사람 확인 기다리는 중", "Waiting for your check")} · ${site}`, { icon: "sf:person.badge.key" });
    this.d.log?.(`  (cc ${h.name}: ${first.need} needed · ${first.url})`);
    let off = false;
    this.signIn.set(t.id, () => { off = true; });
    let clear = 0;
    const until = Date.now() + 15 * 60_000;
    while (!off && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 3000));
      if (off) break;
      const now = await read();
      if (!now) { off = true; chip.done(L("탭이 닫혀서 그만 기다려요", "The tab closed")); break; } // the tab or Aide's Chrome is gone
      clear = now.need ? 0 : clear + 1;
      if (clear < 2) continue; // two reads in a row without it: the page moved on
      this.signIn.delete(t.id);
      chip.done(`${login ? L("로그인 됨", "Signed in") : L("확인 됨", "Checked")} · ${site}`);
      emit({ type: "role_open", task: t.id, open: "" } as any);
      if (this.asks.has(t.id)) this.closeAsk(t.id, "same", login ? L("로그인함", "signed in") : L("확인함", "checked"));
      void this.turn(L("[자동] 로그인 끝: 이어서 채우기", "[auto] signed in: continue filling"), { note: `[Sign-in done] The user finished the ${login ? "sign-in" : "human check"} themselves on the ${site} tab in Aide's Chrome. Continue the Application Writer (role id: ${t.id}) with SendMessage(to: this id) (with run_in_background): "The user has finished the ${login ? "sign-in" : "check"}. Carry on filling in that tab with the same hand. Don't press Send." If SendMessage doesn't work, hand the work to the same role anew and write "손: ${h.name}" (손 means hand) on the first line of the instructions. To the user, say only "I'll carry on filling it in."` });
      return;
    }
    if (this.signIn.get(t.id)) { this.signIn.delete(t.id); if (!off) { chip.done(L("15분 지나 그만 기다려요", "Stopped waiting after 15 minutes")); emit({ type: "role_open", task: t.id, open: L("열어서 보기", "Open to review") } as any); } }
  }

  /** The Writer stopped before the send button, so sending is the user's. Aide keeps looking at the tab it filled
   *  (cc/sent.ts) and writes one journal line per press: "send-failed" (the form said no, with the fields), "sent" (the
   *  success screen), or "send-pressed" (neither: counted as sent, not confirmed). The posting is also kept in
   *  work/sent-watch.json, so recoverSent() can read a press made after this watch ended (a restart, a send next morning).
   *  Nothing is said aloud: the chip shows it, and Command Center's Job Apply reads the line. */
  private watchSent(h: HandState, t: Task) {
    const info = t.info!, at = { url: h.url, title: h.title };
    h.watch?.stop();
    let off = false;
    const mine = { stop: () => { off = true; } };
    h.watch = mine;
    Cc.keepWatched({ url: at.url, title: at.title, pack: info.pack, role: info.role, at: new Date().toISOString() });
    const chip = act(`${L("보내는지 지켜보는 중", "Watching for the send")} · ${at.title.slice(0, 40)}`, { icon: "sf:eye" });
    (this.d.watchSent ?? sent.watch)({ ab: (a) => hand.handAb(h.name, a), stopped: () => off,
      onPress: (label) => chip.update(`${L("보내기 누름", "Send pressed")} · ${label}`),
      // the press led to a sign-in or another form: nothing is recorded, the watch goes on
      onStep: () => chip.update(`${L("보내는지 지켜보는 중", "Watching for the send")} · ${at.title.slice(0, 40)}`),
      onEvent: (e) => {
        Cc.sentLine(info, at, e, false);
        // the application is out: the Writer's report waiting unread in the inbox is about finished work (src/inbox.ts settled).
        // Not while the Writer waits for an answer: that question is never dropped unasked. Nor, without a success screen,
        // while it waits for the user to sign in: that Writer is still to be continued.
        if (e.kind !== "failed" && !this.asks.has(t.id) && (e.kind === "sent" || !this.signIn.has(t.id))) emit({ type: "work_done", task: t.id, why: L("지원서를 보냄", "application sent") } as any);
        if (e.kind === "sent") chip.done(`${L("보냄으로 기록", "Recorded as sent")} · ${at.title.slice(0, 40)}`, [e.phrase.slice(0, 120), e.url]);
        else if (e.kind === "failed") chip.update(`${L("보내기가 막혔어요", "The form said no")} · ${e.errors.slice(0, 2).join(", ").slice(0, 60)}`);
        else chip.update(`${L("보냄으로 기록 (확인 전)", "Recorded as sent, not confirmed")} · ${at.title.slice(0, 40)}`);
      } }).then((r) => {
      if (h.watch === mine) h.watch = null;
      // the watch is over (sent, tab gone, time up): the hand goes, the tab stays with the user. A Writer still waiting for an
      // answer keeps its hand unless the form was sent: the answer continues on that tab.
      if (r.why !== "stopped" && (r.sent || (!this.asks.has(t.id) && !this.signIn.has(t.id)))) {
        if (r.sent) emit({ type: "role_open", task: t.id, open: "" } as any);
        this.hands.delete(h.name); void hand.closeHand(h.name);
      }
      if (r.sent) return; // the chip already says so
      const lastKind = r.events.at(-1)?.kind;
      chip.done(r.why === "stopped" ? L("지켜보기 끝", "Stopped watching")
        : lastKind === "pressed" ? L("보냄으로 기록 (성공 화면은 못 봄)", "Recorded as sent (no success screen seen)")
        : lastKind === "failed" ? L("보내기가 막힌 채 끝났어요", "Ended with the form saying no")
        : L("보낸 것을 보지 못했어요", "No send seen"));
    }).catch((e) => { chip.fail(L("지켜보지 못했어요", "Could not watch")); this.d.log?.(`  (cc sent watch: ${e?.message ?? e})`); });
  }

  /** One journal line for one press. `pressedAt` is the press's own time (the mark in the page): Command Center dates
   *  the event by it and keeps one line per posting and press, so a recovered press is not counted twice. */
  private static sentLine(info: { pack: string; role: string }, at: { url: string; title: string }, e: sent.SendEvent, recovered: boolean) {
    const kind = e.kind === "sent" ? "sent" : e.kind === "failed" ? "send-failed" : "send-pressed";
    const text = e.kind === "sent" ? `${L("보낸 것을 확인했어요", "Seen as sent")}: "${e.phrase.slice(0, 160)}"`
      : e.kind === "failed" ? L(`보내기("${e.label}")를 눌렀지만 지원서가 막았어요: ${e.errors.slice(0, 6).join(" · ")}`, `Send ("${e.label}") was pressed, but the form said no: ${e.errors.slice(0, 6).join(" · ")}`)
      : L(`보내기("${e.label}")를 눌렀어요. 성공 화면은 보지 못했어요`, `Send ("${e.label}") was pressed. No success screen was seen`);
    mem.log({ pack: info.pack, role: info.role, source: "aide:cc", kind, url: at.url, text, title: at.title,
      seen: { url: e.url, phrase: e.phrase, pressed: e.label, pressedAt: new Date(e.at).toISOString(), errors: e.errors, recovered } } as any);
  }

  private static WATCHED = () => join(mem.AIDE_HOME(), "work", "sent-watch.json");
  private static watched(): { url: string; title: string; pack: string; role: string; at: string }[] {
    try { const l = JSON.parse(readFileSync(Cc.WATCHED(), "utf8")); return Array.isArray(l) ? l : []; } catch { return []; }
  }
  /** Filled postings, newest first, for 14 days; one whose send was confirmed is skipped by recoverSent. */
  private static keepWatched(x: { url: string; title: string; pack: string; role: string; at: string }) {
    const cut = Date.now() - 14 * 86400_000;
    const l = [x, ...Cc.watched().filter((y) => y.url !== x.url && Date.parse(y.at) > cut)].slice(0, 60);
    mkdirSync(join(mem.AIDE_HOME(), "work"), { recursive: true });
    writeFileSync(Cc.WATCHED(), JSON.stringify(l, null, 1));
  }

  /** Presses the live watch did not see: read the mark each filled posting's tab still holds (user's Chrome, Apple Events,
   *  read only; the tab is not brought forward), and write the line the watch would have written. Runs when Aide starts
   *  and every 10 minutes. A press already in the journal (same posting, same press time) is skipped. */
  async recoverSent(evalTab: (url: string, expr: string) => Promise<string> = this.d.evalTab
    ?? (async (url, expr) => (await hand.evalOwnByUrl(url, expr)) ?? chromeEvalIn(url, expr))): Promise<number> { // Aide's own Chrome first (applications are filled there since 2026-12-07)
    const list = Cc.watched(); if (!list.length) return 0;
    const done = new Set<string>();
    try {
      for (const l of readFileSync(P.journal(), "utf8").split("\n")) {
        if (!l.includes('"aide:cc"') || !l.includes("pressedAt")) continue;
        try { const r = JSON.parse(l); if (r.seen?.pressedAt) done.add(`${r.url}|${r.seen.pressedAt}`); if (r.kind === "sent") done.add(`sent|${r.url}`); } catch {}
      }
    } catch {}
    let n = 0;
    const confirmed = new Set([...done].filter((k) => k.startsWith("sent|")).map((k) => k.slice(5)));
    for (const w of list) {
      if (confirmed.has(w.url)) continue; // sent and confirmed: nothing more to look for
      if ([...this.hands.values()].some((h) => h.watch && h.url === w.url)) continue; // a live watch has this one
      // only: Chrome answers from the tab in front when the posting's tab is closed; that page is left untouched
      const s = sent.seen(await evalTab(w.url, sent.LOOK(false, sent.placeOf(w.url))).catch(() => ""));
      if (!s?.pressed || sent.placeOf(s.url) !== sent.placeOf(w.url)) continue; // no press, or another tab answered
      if (Date.now() - s.pressed.at < 30_000) continue; // pressed just now: let the page answer first
      if (done.has(`${w.url}|${new Date(s.pressed.at).toISOString()}`)) continue;
      const j = sent.judge(s, s.pressed, { errors: new Set() });
      if (!j && sent.wentOn(s, s.pressed)) continue; // a step, not the send
      const e: sent.SendEvent = { kind: j?.kind ?? "pressed", at: s.pressed.at, label: s.pressed.label, phrase: j?.phrase ?? "", errors: j?.errors ?? [], url: s.url, title: s.title };
      Cc.sentLine(w, w, e, true); n++;
      this.d.log?.(`  (cc sent recovered: ${e.kind} · ${w.title.slice(0, 40)})`);
    }
    return n;
  }

  /** The Writer met a salary field (2026-12-07, the user asked for this). The number is
   *  researched, its grounds are written and checked, and only then may the hand enter it; the Writer's report says what it
   *  put in. A number of the user's own ("no, make it 40,000") goes in when the user really said it. See cc/salary.ts. */
  private async salary(w: Work, a: any, task?: string): Promise<string> {
    const last = (o: string) => o.trim().split("\n").pop()?.trim() ?? "";
    const h = this.handFor(task, a?.hand);
    if (!h && !this.d.salaryPage) return "ERROR: which application this is could not be told (no hand). Leave the salary field empty and say so.";
    const page = await (this.d.salaryPage ? this.d.salaryPage()
      : (async () => ({ url: last((await hand.handAb(h!.name, ["get", "url"])).out), title: last((await hand.handAb(h!.name, ["get", "title"])).out), text: "" }))()).catch(() => null);
    if (!page?.url || !/^(https?|file):/.test(page.url)) return "ERROR: the tab could not be read. Leave the salary field empty and say so.";
    const at = { posting_url: h?.url ?? page.url, form_url: page.url, title: h?.title ?? page.title };
    const ab = h?.wrapper ?? this.ab;
    const mine = salary.entered(page.url, w.id);
    const fillNow = (value: string, unit: string | undefined, more = "") => `FILL NOW: ${value}${unit ? ` (${unit})` : ""}. Put it in the salary field with \`${ab} fill @<ref> "${value}"\` (a dropdown: \`${ab} pick\`; the hand enters this number and no other), check it with \`${ab} fields\`, then go on with the rest of the form. Do not ask the user about it.${more}
In your report include this sentence as it is: "${L(`연봉은 ${salary.amount(value, unit)}로 입력했어요.`, `I entered ${salary.amount(value, unit)} as the salary.`)}"`;
    const empty = (why: string, sentence: string) => `NOT ENTERED: ${why} Leave the salary field empty, go on with the rest, and include this sentence in your report as it is: "${sentence}"`;

    const asked = String(a?.value ?? "").trim();
    if (asked) { // the user's own number
      const n = salary.numbersIn(asked)[0];
      if (!n || !salary.saidByUser(n, this.saidAmounts())) return `REFUSED: "${asked}" is not an amount the user said. value takes only the user's own number. Leave the salary field as it is and say so.`;
      const unit = mine?.unit;
      await essayGrounds.grounds("salary", { ...at, user_value: n, unit: unit ?? "" }, 30_000);
      salary.allow(page.url, w.id, { value: n, unit, by: "user" }, task);
      act(L("연봉 바꿈 (말한 금액)", "Salary changed (your number)"), { icon: "sf:checkmark.circle" }).done(`${L("연봉", "Salary")} · ${salary.amount(n, unit)}`);
      return fillNow(n, unit, " The field may already hold another number: replace it.");
    }
    const fix = String(a?.correction ?? "").trim();
    if (mine && !fix) return fillNow(mine.value, mine.unit);

    const note = fix ? `${String(a?.note ?? "")}\nTHE APPLICANT CORRECTED YOUR LAST READING (overrides your reading of the resume): "${fix}".${mine ? ` Last number: ${mine.value} ${mine.unit ?? ""}.` : ""}` : a?.note;
    const early = !fix && this.early?.work === w.id && this.early.key === salary.postKey(page.url) ? this.early : null;
    if (early) this.d.log?.(`  (cc salary: research started early, ${Math.round((Date.now() - early.at) / 1000)} s ago)`);
    if (mine) salary.withdraw(page.url); // a new judgment: the old number is no longer the one to enter
    let sr: any = early ? await early.result : await this.research(page, h, { ...a, note });
    if (early && sr?.error) sr = await this.research(page, h, a); // the early one failed (tab moved, no page): look again now
    const value = String(sr?.value ?? "").trim();
    if (!value) return empty("no single number could be researched.", L("연봉 칸은 넣을 숫자를 찾지 못해 비워 뒀어요.", "I left the salary field empty because I found no number to enter."));
    const floor = salary.underFloor({ value, unit: sr.unit, eur_per_year: sr.eur_per_year, floor_rule: sr.floor_rule });
    if (floor !== null) return empty(`the researched ${value} ${sr.unit ?? ""} is under the user's floor of ${floor} EUR a year.`,
      L(`연봉 칸은 조사값 ${salary.amount(value, sr.unit)}가 정해 둔 하한(연 ${floor.toLocaleString("en-US")} EUR)보다 낮아 비워 뒀어요.`,
        `I left the salary field empty: the number I found, ${salary.amount(value, sr.unit)}, is below your minimum of ${floor.toLocaleString("en-US")} EUR a year.`));
    // the grounds first: a number whose grounds could not be written does not go in
    const posting = h ? await this.postingFor(h).catch(() => "") : "";
    const kept = await essayGrounds.grounds("salary", { ...at, page: `${posting}\n${page.text}`, record: { field: String(a?.field ?? ""), value, unit: sr.unit, basis: sr.basis, range: sr.range, position: sr.position, why: sr.why, note: sr.note, links: sr.links, requirements: sr.requirements } }, 60_000);
    if (!kept?.salary) return empty("its grounds could not be written.", L("연봉 칸은 근거를 남기지 못해 비워 뒀어요.", "I left the salary field empty because I could not save the sources for the number."));
    salary.allow(page.url, w.id, { value, unit: sr.unit, by: "research" }, task);
    const g = kept.salary;
    act(L("연봉 근거 남김", "Salary sources kept"), { icon: "sf:doc.text.magnifyingglass", state: "done", details: [
      `${salary.amount(value, sr.unit)} · ${g.basis}${g.range ? ` · ${L("범위", "range")} ${g.range}` : ""}`,
      ...(g.links ?? []).map((x: any) => `${x.site}: ${x.url}`),
      ...(g.requirements ?? []).map((x: any) => `${L("공고", "Posting")} "${x.quote}" · ${x.note}`), ...(g.why ? [g.why] : []),
      ...(kept.dropped ?? []).map((x: any) => `${L("뺌", "Dropped")}: ${String(x.quote ?? "").slice(0, 60)} (${x.why})`)] });
    return fillNow(value, sr.unit, ` Basis: ${g.basis}${g.range ? `, range ${g.range}` : ""}; the grounds are kept with the application and shown when the user clicks the field.`);
  }

  /** Start the salary research as soon as the Writer's first look at a form shows a salary field. Read only: nothing is
   *  written or filled until the Writer calls the salary tool. */
  private salaryEarly(w: Work, task: string, field: string) {
    const at = Date.now();
    const h = this.handFor(task);
    const result = (async () => {
      const last = (o: string) => o.trim().split("\n").pop()?.trim() ?? "";
      if (!h && !this.d.salaryPage) throw new Error("no hand");
      const page = this.d.salaryPage ? await this.d.salaryPage() : { url: last((await hand.handAb(h!.name, ["get", "url"])).out), title: last((await hand.handAb(h!.name, ["get", "title"])).out), text: "" };
      if (!/^https?:/.test(page.url)) throw new Error("no page");
      if (this.early?.at === at) this.early.key = salary.postKey(page.url);
      return this.research(page, h, { field });
    })().catch((e: any) => ({ value: "", say: "", error: String(e?.message ?? e) }));
    this.early = { work: w.id, task, key: "", at, result };
    act(L("연봉 조사 시작 (폼에 연봉 칸)", "Salary research started (salary field on the form)"), { icon: "sf:magnifyingglass" }).done();
  }

  /** The research itself: the company card read in code, then a web search (v2/eyes.ts). */
  private async research(page: { url: string; title: string; text: string }, h: HandState | undefined, a: any): Promise<any> {
    const hab = (x: string[]) => h && !this.d.salaryPage ? hand.handAb(h.name, x) : Promise.resolve({ code: 1, out: "", ms: 0 });
    // the posting as read when the Writer started (folded parts opened), then the form's page now
    const text = this.d.salaryPage ? page.text : `${h ? await this.postingFor(h).catch(() => "") : ""}\n${(await hab(["eval", "document.body.innerText.slice(0, 3000)"])).out}`;
    // Who the company is and which role this is come from the posting, read in code (cc/company.ts), not from the tab title:
    // the title went in as company and job title with no place, and the search missed the company's own pay.
    const card = this.d.salaryPage ? null : await (async () => {
      const raw = (await hab(["eval", "JSON.stringify([...new Set([...document.querySelectorAll('a[href]')].map((x) => x.href).filter((h) => /^https?:/.test(h)))].slice(0, 400))"])).out.trim();
      let links: any = raw; for (let i = 0; i < 2 && typeof links === "string"; i++) { try { links = JSON.parse(links); } catch { break; } }
      return eyes.salaryCard(await company.find({ url: page.url, title: page.title, links: Array.isArray(links) ? links : [] }), page.title, page.url);
    })().catch(() => null);
    const sr: any = await (this.d.researchSalary ?? eyes.researchSalary)({ company: card?.company || page.title, title: card?.title || page.title, location: card?.location ?? "",
      domain: card?.domain, about: card?.about, pay: card?.pay, url: h?.url ?? page.url, posting: `${String(a?.note ?? "")}\n${text}`,
      field: `${String(a?.field ?? "salary field")} (page: ${page.url})`, facts: ctx.applicantFacts(essayGrounds.numberedFacts() || profile.memory()), resume: Cc.resumeText() }).catch((e: any) => ({ value: "", say: "", error: String(e?.message ?? e) }));
    return sr;
  }

  /** What the tab shows now, so the Writer's next call acts instead of looking: the fields, and the click that opens the form. */
  private pageNow(page: { fields: string; ways: hand.Way[] } | null, ab = this.ab): string {
    if (!page) return `PAGE NOW: could not be read. Look with \`${ab} fields\` and \`${ab} snapshot -i\`.`;
    const fields = page.fields ? page.fields.slice(0, 3000).split("\n").map((l) => `  ${l}`).join("\n") : "  (none)";
    const ways = page.ways.map((w) => `- \`${ab} click "[data-aide-enter='${w.n}']"\` → ${w.kind} "${w.label}"${w.to ? `, leads to ${w.to}` : ""}${w.newTab ? ` (a new-tab link: it opens in this same tab)` : ""}`);
    return `PAGE NOW (read in code as you called ats_map; do not look again before acting):
- Fields on the page:
${fields}
- Way into the application${ways.length ? " (if the fields above are not the application form yet, your next command is the first click):" : ": no apply button found on the page. If the fields above are not the form, look with a screenshot."}${ways.length ? `\n${ways.join("\n")}` : ""}`;
  }

  /** What the Application Writer gets when it starts on a form: the tab, what it shows now, the map learned on this ATS, the resume, the facts. */
  private application(info: { url: string; title?: string }, page: { fields: string; ways: hand.Way[] } | null = null, ab = this.ab, posting = ""): string {
    const mapsDir = new URL("../v2/maps/", import.meta.url).pathname;
    const host = (() => { try { return new URL(info.url).host; } catch { return ""; } })();
    const maps: { map: string; host: string }[] = (() => { try { return JSON.parse(readFileSync(join(mapsDir, "index.json"), "utf8")); } catch { return []; } })();
    const hit = maps.find((m) => new RegExp(m.host, "i").test(host));
    const map = hit ? readFileSync(join(mapsDir, hit.map), "utf8") : "";
    const files: Record<string, string> = P.profileFiles(); // the profile's files, a pack setup answer (the user's own path) first
    const abs = (x: string) => String(x ?? "").replace(/^~(?=\/)/, process.env.HOME ?? "");
    return `TAB: ${info.title ?? ""} · ${info.url}
${this.pageNow(page, ab)}
RESUME FILE: ${abs(files.resume_pdf)}${files.resume_pdf_fr ? ` (French-language posting: ${abs(files.resume_pdf_fr)})` : ""}
${map ? `SITE MAP: ${hit!.map.replace(/\.md$/, "")} (learned on this ATS; trust the page if it differs)\n${map}` : `SITE MAP: none for this site. Once the form is open, read it with \`${ab} fields\` and \`${ab} snapshot -i\`.`}
JOB POSTING (read in code from this tab as ats_map was called, folded parts opened; written answers answer to it, and J quotes are copied from it):
${posting.trim() ? posting : "(not captured: read the posting yourself before writing any written answer)"}
APPLICANT FACTS (numbered: cite P… and R… in essay_basis):
${ctx.applicantFacts(essayGrounds.numberedFacts() || profile.memory())}${writing.forForm(page?.fields ?? "", ab)}`; // D51: writing guide + confirmed answers, when a written answer is there
  }

  /** The user said yes to "Shall I remember this?": through the Opus gate, and the outcome is said (the main hears it next turn). */
  private async keepAsked(drawer: string, text: string) {
    const r = await gate.keep({ drawer, text, said: `Asked whether to remember "${text}", and the user said yes`, source: "cc remember" })
      .catch((e: any) => ({ status: "failed", text: String(e?.message ?? e) }));
    this.aside.push(`[Memory] The user approved remembering "${text}". Result: ${r.text}`);
    this.aside = this.aside.slice(-4);
    this.d.say(r.status === "saved" ? L("기억해 뒀어요.", "Saved.")
      : r.status === "same" ? L("이미 기억하고 있어요.", "I already have that.")
      : r.status === "code" ? L("이건 기억이 아니라 코드로 만들 일이라 저장하지 않았어요.", "That's something to build, not to remember, so I didn't save it.")
      : r.status === "held" ? L("지금은 저장 확인을 못 해서 대기해 뒀어요.", "I couldn't check it just now, so it's waiting.")
      : r.status === "skip" ? L("남길 내용이 아니라서 저장하지 않았어요.", "There was nothing to keep, so I didn't save it.")
      : L("저장하지 못했어요.", "I couldn't save it."));
  }

  /** Every write needs the user's yes first (memask.mjs: "remember this" said, or asked by code and answered yes), then goes through Opus
   *  (memory-gate.ts), whoever asks (2026-12-09, reason: always ask the user before remembering). */
  private async remember(w: Work, drawer: string, text: string): Promise<string> {
    const ok = memask.check(drawer, text);
    if (!ok.ok) { this.d.log?.(`  (remember held: code asks the user) ${text.slice(0, 60)}`); return ok.text; }
    return (await gate.keep({ drawer, text, said: w.waiters[0]?.words, source: "cc remember" })).text;
  }

  /** What happened outside the session (the "should I apply?" fast path): told to the main with the next utterance. */
  private aside: string[] = [];

  /** Buttons the main put under its own answer ("§버튼 지식 지도에 기록" (§button: record in the Knowledge Map), prompts.ts MAIN): id → label. They go when the user
   *  speaks again or presses one. A press is the user's answer: the main hears "[버튼] Aide: <label>" ([버튼] means [button]). */
  private mainOffers = new Map<string, string>();
  private clearMainOffers() {
    for (const id of this.mainOffers.keys()) emit({ type: "offer", task: id, label: "" } as any);
    this.mainOffers.clear();
  }

  /** The Knowledge Map's "다음" ("next") said aloud (2026-12-06, 다음 ("next") / 응 ("yes") / 계속 ("continue") are handled so that it goes "straight to the next step without a model call"): when the
   *  board is on screen with a step held, code shows the next one and the board says it. Otherwise the main gets the words. */
  private async knowmapNext(text: string): Promise<boolean> {
    if (!KNOWMAP_NEXT.test(text.trim())) return false;
    const r = await fetch(`${CC_URL()}/api/knowmap/next`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ only_if_held: true }), signal: AbortSignal.timeout(1500) })
      .then((x) => x.json()).catch(() => null) as { advanced?: boolean; where?: string; say?: string } | null;
    if (!r?.advanced) return false;
    emit({ type: "shortcut", route: "knowmap-next", text, label: L(`지식 지도 ${r.where || "다음 스텝"}`, `Knowledge Map ${r.where || "next step"}`) } as any);
    act(`${L("지식 지도 다음 스텝", "Knowledge Map next step")}${r.where ? ` · ${r.where}` : ""}`, { icon: "sf:forward.fill", state: "done" });
    this.aside.push(`[Knowledge Map] The user said "${text}", so the code moved the board to the next step (${r.where || "?"}), and the board read this aloud: "${String(r.say ?? "").slice(0, 300)}"`);
    this.aside = this.aside.slice(-4);
    return true;
  }

  /** The board in front: the user's Chrome shows Command Center's Knowledge Map (a tab already on it is reused). */
  /** The user said yes to the main's Knowledge Map button out loud ("yes", "let's look at it together", "tell me in detail"): the same as pressing
   *  it (2026-12-06). Returns the button's label, or null when the words are not an answer to that button. */
  private spokenOffer(text: string): string | null {
    const labels = [...this.mainOffers.values()].filter((l) => KNOWMAP_OFFER.test(l));
    if (!labels.length) return null;
    const t = text.trim();
    const walk = labels.find((l) => /walk/i.test(l));
    if (walk && (/같이\s*보|walk|자세히|더 알|설명해|알려\s*줘|깊이|파보|파 보|기록|그려/i.test(t)
      || /^(네|넵|예|응|어|그래|그래요|좋아|좋아요|오케이|ok|okay|해\s*줘|해줘|하자|가자|보자)[\s.!?~]*$/i.test(t))) return walk;
    const deep = labels.find((l) => /깊이/.test(l)), rec = labels.find((l) => /기록/.test(l));
    if (rec && /기록|저장|남겨|적어/.test(t) && !/깊이|파보|파 보/.test(t)) return rec;
    if (deep && /깊이|파보|파 보|자세히|더 알|더 설명|설명해|알려\s*줘/.test(t)) return deep;
    if (/^(네|넵|예|응|어|그래|그래요|좋아|좋아요|오케이|ok|okay|해\s*줘|해줘|하자|가자)[\s.!?~]*$/i.test(t)) return deep ?? labels[0];
    return null;
  }

  private async openKnowmap(): Promise<void> {
    const js = `function run(argv) {
  const c = Application("Google Chrome"), want = argv[0];
  const wins = c.windows();
  if (!wins.length) { c.openLocation(want); c.activate(); return "opened"; }
  let hit = null;
  wins.forEach((w) => w.tabs().forEach((t, i) => { if (!hit && /^https?:\\/\\/(127\\.0\\.0\\.1|localhost):8800\\//.test(String(t.url()))) hit = { w, t, i }; }));
  if (hit) { hit.t.url = want; delay(0.3); if (String(hit.t.url()) !== want) hit.t.url = want; hit.t.reload(); hit.w.activeTabIndex = hit.i + 1; hit.w.index = 1; }
  else { const w = wins[0]; w.tabs.push(c.Tab({ url: want })); w.activeTabIndex = w.tabs().length; }
  c.activate();
  return hit ? "reused" : "new tab";
}`;
    if (await chromeHeld()) { spawn("open", [`${CC_URL()}/#svc=knowmap`], { stdio: "ignore" }); return; }
    const out = await runJxaViaHelper(js, `${CC_URL()}/#svc=knowmap`).catch((e) => `error: ${e?.message ?? e}`);
    this.d.log?.(`  (open Knowledge Map: ${out})`);
  }

  /** Amounts the user said lately: the only numbers of their own a Writer may put in a salary field (cc/salary.ts). */
  private amounts: { n: string; at: number }[] = [];
  private saidAmounts(): string[] { this.amounts = this.amounts.filter((a) => Date.now() - a.at < 6 * 3600_000).slice(-30); return this.amounts.map((a) => a.n); }

  /** the user's requests written to the journal this run (cc/request-journal.ts) */
  private requests = new Requests();
  /** the screenshot and page of the utterance being heard (see hear) */
  private seen: Promise<[{ png?: string; where?: string } | null, Page | null]> | null = null;
  /** the app window (not Chrome) the user was looking at when they last spoke: the look tool reads it again */
  private pressApp: { pid: number; title?: string } | null = null;
  /** when the user last asked to see a shown tour again ("show me again", src/show.ts asksAgain): a role ending after it plays its tour */
  private againAt = 0;
  private async hear(text: string, again = false, o: HearOpts = {}): Promise<void> {
    if (!again) this.seen = null;
    if (!again && !text.startsWith("[") && asksAgain(text)) this.againAt = Date.now();
    const t0 = Date.now();
    // Whose question do these words answer? A press names it; spoken or typed words go to the one read aloud last. Words
    // of code's own ("[자동]" ([auto]), "[버튼] Aide: …" ([button])) answer nothing.
    // (src/floor.ts: coworker.ts gave the words to floor.reply first; taken() says what they answered)
    const took = again || o.answer || o.plain || text.startsWith("[") ? null : floor.taken(text);
    // Nothing is sent without this (cc/sendgate.mjs): a plain yes, or the box's yes button, to a send question still open.
    // Any other words of the user take an unused yes back.
    if (!again && o.answer) {
      const q = this.asks.get(o.answer.task);
      sendYes.revoke();
      if (q && q.yes === o.answer.label && sendYes.asksToSend(q.question)) sendYes.grant(q.question);
    } else if (!again && !text.startsWith("[")) {
      sendYes.revoke();
      if (took?.fresh && took.answer === "yes" && sendYes.asksToSend(took.q.text)) sendYes.grant(took.q.text);
    }
    if (!again && !o.answer && !text.startsWith("[")) for (const n of salary.numbersIn(text)) this.amounts.push({ n, at: t0 });
    if (!again) {
      this.link = null;
      const pressed = o.answer && this.asks.get(o.answer.task);
      const heard = took?.q.kind === "role" && took.fresh ? this.asks.get(took.q.id) : undefined; // after other words: the main's (floor.note)
      if (pressed) this.link = { task: pressed.task, answer: o.answer!.label, answers: true, no: false, started: [] };
      else if (heard) this.link = { task: heard.task, answer: text.trim().slice(0, 80), answers: !!took!.answer || isAnswer(text, heard), no: took!.answer === "no" || isNo(text), started: [] };
      if (heard) this.askState(heard.task, this.link!.answers ? "pending" : "open", this.link!.answers ? { answer: this.link!.answer } : {});
    }
    // a bare "아니" ("no") to a Coach's "Shall we apply?": the same as its "No" button, now
    if (!again && !o.answer && took?.q.kind === "role" && took.fresh && took.answer === "no" && this.coachApply(took.q.id)) { this.link = null; this.pressAsk(took.q.id, false); }
    const answering = !!this.link?.answers;
    // "둘러보기" ("take a tour") or "말로 설명" ("explain in words") said aloud to the box's question just heard: code does it, as its button would
    if (!again && !o.answer && took?.q.kind === "role" && took.fresh) {
      const q = this.asks.get(took.q.id), pick = q?.choice ? viewMode(reportKind(q.show), { by: "words", words: text }) : null;
      if (q && (pick === "show" || pick === "tell") && this.d.tour) {
        this.link = null;
        floor.answered(q.task);
        emit({ type: "turn", text }); emit({ type: "heard", text });
        this.pressAsk(q.task, pick === "show");
        emit({ type: "done", text: `${pick === "show" ? L("둘러보기", "Tour") : L("말로 설명", "Explain by voice")} (${Date.now() - t0}ms)` });
        return;
      }
    }
    // a yes to "Shall we take a tour?" said aloud: with a script, code plays it now; without one, what the role brings back is shown at once
    if (!again && !o.answer && answering && !this.link!.no) {
      const q = this.asks.get(this.link!.task);
      if (q && isViewLabel(q.yes) && isViewYes(text)) {
        if (q.show && reportKind(q.show) === "ready" && this.d.tour) {
          this.link = null;
          emit({ type: "turn", text }); emit({ type: "heard", text });
          this.d.tour({ task: q.task, text: q.context || q.question, show: q.show });
          emit({ type: "done", text: `${L("둘러보기", "Tour")} (${Date.now() - t0}ms)` });
          return;
        }
        const t = this.taskById(q.task); if (t) t.viewAsked = true;
      }
    }
    if (!again && o.note) { this.aside.push(o.note); this.aside = this.aside.slice(-4); }
    const fast = !again && !o.plain && !o.answer; // "that's not it" on a shortcut sends the same words again with plain: the main decides
    // A yes to the main's buttons said aloud takes the button's road: the board comes to the front now, and the main hears the press.
    const yes = !again ? this.spokenOffer(text) : null;
    if (!again) this.clearMainOffers(); // the user spoke: the buttons under the last answer are no longer the question
    if (yes) void this.openKnowmap();
    if (fast && !yes && !answering && (await this.knowmapNext(text))) return;
    // '지원할까?' ("should I apply?") goes straight to the judging skill by code (cc/judge.ts); a tab that is not a posting comes back here.
    // The box marks it as a shortcut (no model chose it) with a button to undo it (2026-12-04).
    if (fast && isJudgeAsk(text)) {
      emit({ type: "shortcut", route: "judge", text, label: L("공고 판단하기", "Check the posting") } as any);
      // the screen is read once for the utterance: the judge uses the press-time picture and page, and if it hands the
      // words back the main gets the same ones (hear(again) reuses this.seen)
      this.seen = Promise.all([this.d.shot().catch(() => null), this.d.page ? this.d.page().catch(() => null) : Promise.resolve(null)]);
      const note = await judge(text, (t, by) => this.d.say(t, by), this.d.log, this.seen as any).catch((e) => { this.d.log?.(`  (judge fast path error: ${e?.message ?? e})`); return null; });
      if (typeof note === "string") { this.aside.push(note); this.aside = this.aside.slice(-4); return; }
      if (note?.back) { this.aside.push(note.back); this.aside = this.aside.slice(-4); }
      emit({ type: "shortcut", off: true, text } as any); // not a posting: the main takes it, so no shortcut ran
      return this.hear(text, true); // (the words were already shown as heard)
    }
    // "let's apply": code checks first (cc/apply.ts). By default the main then hands it to the Application Writer in the
    // user's own tab; with the background switch on, it goes to the prefill in Aide's own Chrome and the main is not asked.
    // ... or a bare yes to the Career Coach's "Shall we apply?" when that is the question the user heard last (src/floor.ts)
    const judged: Judged | undefined = took?.q.kind === "judge" ? took.q.data : undefined;
    // ... or a yes, by words or by its button, to the question of a Coach the main started ("Do you still want to apply?")
    const asker = again || o.plain ? "" : o.answer ? (this.asks.get(o.answer.task)?.yes === o.answer.label || this.asks.get(o.answer.task)?.either ? o.answer.task : "")
      : took?.q.kind === "role" && took.fresh && took.answer === "yes" ? took.q.id : "";
    const coachYes = asker ? this.coachApply(asker) : undefined;
    if (fast && judged && took!.answer === "no") this.closeCoach(judged.url, "no"); // "No" to the judging's own question
    if (coachYes || (fast && ((judged && took!.answer === "yes") || isApplyAsk(text)))) {
      if (!o.answer) emit({ type: "shortcut", route: "apply", text, label: L("Applier 부르기", "Call Applier") } as any); // a button press is no shortcut
      const r = await (this.d.applyNow ?? applyNow)(text, (t, by) => this.d.say(t, by), this.d.log, coachYes ?? judged).catch((e) => { this.d.log?.(`  (apply fast path error: ${e?.message ?? e})`); return null; });
      // Taken for this posting: the Coach's boxes and questions about it close now, before the tab is opened
      if (r?.posting) {
        const closed = this.closeCoach(r.posting.url, "apply", asker);
        if (this.link && closed.includes(this.link.task)) this.link = null;
        if (closed.length) r.aside += `\n[The code has closed the Career Coach's questions and boxes for this posting (task id: ${closed.join(", ")}): don't call or ask that Coach again.]`;
      }
      // The application gets its own background tab and hand now, by code: the Writer fills it there, other Writers fill
      // theirs at the same time, and the user goes on with other things (2026-12-03).
      if (r?.main && r.posting) {
        const o = await this.openHand(r.posting.url, r.posting.title);
        if (o.ok) {
          r.aside += `\n[손: ${o.hand.name}] (손 = hand) Fill this application not in the tab the user is looking at, but in the separate tab Aide opened in the background. When you hand it to the Application Writer, write "손: ${o.hand.name}" exactly as is on the first line of the instructions. Hand it over now, without waiting, even if another application's Writer is working.`;
          this.d.say(L("뒤에서 채울게요. 다 되면 말씀드릴게요.", "I'll fill it in the background and tell you when it's ready."));
        } else r.aside += `\n[Couldn't open a background tab (${o.why}). The Writer should reopen it in the current tab from ats_map.]`;
      }
      if (!r) emit({ type: "shortcut", off: true, text } as any); // not a posting: the main takes it
      if (r) { this.aside.push(r.aside); this.aside = this.aside.slice(-4); }
      if (r && !r.main) return;
      return this.hear(text, true);
    }
    if (!again) { emit({ type: "turn", text }); emit({ type: "heard", text }); }
    const w = this.session(); // before the screenshot: the work's first screenshot belongs to it (and goes with it)
    // what the user asks for is on the journal now, whether or not a role ever takes it (cc/request-journal.ts)
    if (!o.answer && !yes) this.requests.note(text, w);
    // what the user saw when they spoke: taken once per utterance. Sent again (a new session took the words) it is the same
    // picture and page, not a later look: the press-time ones are used up by then (2026-12-04, found by test S5)
    if (!again || !this.seen) this.seen = Promise.all([this.d.shot().catch(() => null), this.d.page ? this.d.page().catch(() => null) : Promise.resolve(null)]);
    const [s, pg] = await this.seen;
    const pa = seenApp(pg);
    this.pressApp = pa?.ok && pa.pid ? { pid: pa.pid, ...(pa.window ? { title: pa.window } : {}) } : null; // look reads this window again
    let where = "";
    if (!pg?.url) try { const i = await (this.d.tabInfo ? this.d.tabInfo() : tab.info()); where = `Chrome tab: ${String(i.title ?? "").slice(0, 80)} · ${String(i.url ?? "").slice(0, 120)}`; } catch {}
    const pk = pageKey(pg), samePage = !!pk && pk === w.lastPage;
    if (pk) w.lastPage = pk;
    if (s?.where && !where) where = s.where;
    const running = [...Cc.running(w).map((t) => t.who), ...[...this.closing].flatMap((x) => Cc.running(x).map((t) => `${t.who} (earlier work, continuing until it finishes)`))].join(", ") || "none";
    const content: any[] = [];
    const opening = !w.turns ? `[New session] This session was opened by what was just said. The journal is the work of past sessions.\n\n${ctx.meCard()}\n\n${ctx.packCatalog()}\n\n${ctx.journalDays(Number((settings() as any).journalDays) || 7)}` : "";
    if (opening) content.push({ type: "text", text: opening });
    const wm = workMode(); // chosen in Command Center while this session was open: told once, from this turn on
    if (wm !== w.mode) { content.push({ type: "text", text: `[Mode changed: the user chose it in Command Center. Follow it from this turn on.]\n${MODE(wm)}` }); w.mode = wm; }
    if (s?.png) content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: s.png } });
    if (pg) content.push({ type: "text", text: pageBlock(pg, samePage) });
    if (this.aside.length) content.push({ type: "text", text: this.aside.join("\n\n") }); // cleared once a session has kept it (below)
    if (this.link && this.asks.has(this.link.task)) content.push({ type: "text", text: this.askNote(this.link, !!o.answer) });
    else if (took) content.push({ type: "text", text: floor.note() }); // the question the user heard last (the main's own, an inbox's, …)
    else if (!o.answer && floor.bare(text) && this.asks.size) content.push({ type: "text", text: `[No question heard] This is a short answer, but there is no question the user heard last. The code has not approved anything. Questions waiting: ${[...this.asks.values()].map((q) => `${q.who}(${q.task}): ${q.question}`).join(" / ")}. Ask once which one this answers.` });
    content.push({ type: "text", text: `[Now · roles working: ${running}${where ? " · " + where : ""}${s?.png ? "" : " · no screenshot"}]\n${yes ? `${L("[버튼]", "[button]")} Aide: ${yes} (the user pressed it by voice instead of the button: "${text}")` : text}` });
    // the main is busy with something the user did not start (a role's report): the user goes first, as in the desktop app
    if (w.active && !w.waiters.length) { await this.interrupt(); if (this.work !== w) return this.hear(text, true); }
    // new words: whether the result at hand is finished is for this turn to say again
    w.done = undefined;
    const uuid = randomUUID();
    const done = new Promise<any>((r) => w.waiters.push({ uuid, done: r, words: text, at: Date.now() }));
    this.write(w, { type: "user", uuid, message: { role: "user", content } });
    flow.add({ type: "sent", uuid }); // which message of the main chat holds the words just heard (Command Center's Agent tree)
    if (opening) this.showLoaded(w, loaded.mainParts(opening), () => sessions.sessionPath(w.id) || "");
    // The words must leave for Claude Code. Still in the pipe after INPUT_STUCK_MS: Claude Code is not reading its stdin
    // (once 577 KB stayed there, the turn waited forever and "stop" went down the same pipe). Let the turn go
    // and say so, instead of "thinking" with no end; the next words open the main again when no role works in it.
    const clog = setTimeout(() => {
      if (!w.input.writableLength || !w.waiters.some((x) => x.uuid === uuid)) return;
      this.d.log?.(`  (main input pipe is stuck: ${w.input.writableLength} bytes still left after more than ${INPUT_STUCK_MS}ms)`);
      w.waiters.splice(w.waiters.findIndex((x) => x.uuid === uuid), 1);
      if (!Cc.running(w).length) { if (this.work === w) this.work = null; w.end(); }
      w.active = false;
      emit({ type: "error", text: "main stdin stuck" } as any);
      this.d.say(L("메인에 말이 전달되지 않았어요. 다시 말해 주세요.", "My words didn't reach the main. Please say that again."));
      // ends as an interrupted turn: the user heard why, nothing waits on it
      resolveStuck?.({ type: "result", interrupted: true, stuck: true });
    }, INPUT_STUCK_MS);
    let resolveStuck: ((e: any) => void) | undefined; // set at once below, used only when the timer fires
    const e = await Promise.race([done, new Promise<any>((r) => (resolveStuck = r))]);
    clearTimeout(clog);
    w.turns++;
    if (this.link) { this.link.said = String(e.result ?? ""); this.link.failed = !!(e.interrupted || e.is_error); }
    if (e.interrupted) { emit({ type: "done", text: L(`cc 차례 끊김 (${Date.now() - t0}ms)`, `Turn cut off (${Date.now() - t0}ms)`) }); return; } // new words came: they are the next turn
    if (e.is_error) throw new Error(String(e.result ?? "error"));
    // the new session gets the aside too, and these words go into its flow record as well (they were heard before it opened)
    if (w.switchTo) { this.closeWork(w, w.switchTo); flow.add({ type: "heard", text }); return this.hear(text, true); }
    this.aside = [];
    const close = w.closeAfter;
    w.closeAfter = undefined;
    if (close && this.work === w && this.freeToClose(w)) this.closeWork(w, close);
    emit({ type: "done", text: L(`cc 차례 끝 (${Date.now() - t0}ms)`, `Turn ended (${Date.now() - t0}ms)`) });
  }

  /** The work changed. What stays: one journal line + the conversation (main and roles) without photos, under
   *  ~/.aide/me/sessions. What goes: Claude Code's own session files and this work's screenshots. A role still at work
   *  keeps working: the process ends, and the session is tidied, when its last role ends (finish). */
  private closeWork(w: Work, done: Entry) {
    w.closedAt = Date.now();
    if (this.work === w) this.work = null;
    flow.close(Cc.flowDir(w));
    floor.answered(`fresh:${w.id}`);
    // its unanswered questions fold into one line in the box (the one these words answer stays: the new session takes it)
    for (const q of this.asks.values()) if (q.session === w.id && q.task !== this.link?.task) { floor.answered(q.task); this.askState(q.task, "stale"); }
    try { writeFileSync(Cc.STATE(), "{}"); } catch {}
    let kept = "";
    try { kept = sessions.keep(w.id, w.openedAt, []); } catch (e: any) { this.d.log?.(`  (failed to move the cc conversation, recording the original path: ${e?.message ?? e})`); }
    const left = Cc.running(w);
    // a role still at work is not finished work, whatever the main wrote: code adds it to what is left
    const line = { title: done.title, ...(done.did ? { did: done.did } : {}),
      ...(done.not_done || left.length ? { not_done: [done.not_done, ...(left.length ? [`Roles still working at close: ${left.map((t) => `${t.info?.role ?? t.who}(${t.log?.goal?.slice(0, 40) ?? ""})`).join(", ")}`] : [])].filter(Boolean).join(", ") } : {}) };
    mem.log({ pack: undefined, role: undefined, ...line, text: ctx.lineText(line as any), session: kept || sessions.sessionPath(w.id) || undefined, source: "aide:cc", kind: "session" } as any);
    // the role lines of this work pointed at its open session's file: they point at the kept folder now
    if (kept) try { mem.relinkSession(w.id, kept); } catch {}
    if (!left.length) return this.finish(w);
    this.closing.add(w);
    this.d.log?.(`  (cc session closed: will wrap up when the work of ${left.map((t) => t.who).join(", ")} finishes)`);
  }

  /** End a closed session's process and tidy it: keep the conversation, drop Claude Code's files and the photos. */
  private finish(w: Work) {
    if (w.finished) return;
    w.finished = true;
    this.closing.delete(w);
    const closedAt = w.closedAt ?? Date.now();
    w.end();
    this.tidy = new Promise((r) => setTimeout(r, 2500)).then(() => photos.idle()).then(() => {
      const dir = sessions.keep(w.id, w.openedAt, []);
      if (dir) try { mem.relinkSession(w.id, dir); } catch {} // lines written after the close (a role that ended later)
      const gone = dir ? sessions.drop([w.id]) : 0;
      const shots = forgetShots(w.openedAt, closedAt);
      this.d.log?.(`  (cc job cleanup: ${dir || L("대화 없음", "no conversation")} · ${Math.round(sessions.size(dir) / 1024)}KB kept · deleted ${gone} original session(s) and ${shots} photo(s))`);
    }).catch((e) => this.d.log?.(`  (cc job cleanup failed: ${e?.message ?? e})`));
  }
}
