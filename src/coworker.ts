// Aide: a coworker that looks at the screen with the user and talks with them by voice.
//   npm run coworker            # voice: hold the right command key (the key remapped to F18), speak, and release to get an answer
//   npm run coworker -- --text  # chat by text (for testing). One line of input = one turn
//   VS_MUTE=1                    # don't read the answer aloud
import "./lang-env.js"; // Very first: put the language from the settings into VS_LOCALE
import { english, translate, isEn, needsEn, cached, L, UNAVAILABLE } from "./lang.mjs";
import { enOnly, enOnlyDeep } from "./en-guard.mjs";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Brain } from "./brain.js";
import { latinName } from "./latin.js";
import { startVoice, getSpeed, stop, isSpeaking, enqueue, whenIdle, onSentenceStart, synthLoad, prepare, WALK_LEAD } from "./voice.js";
import { planSpeech, splitSentences } from "./speech-plan.js";
import { startWhisper, whisper, whisperReady, type Heard } from "./stt.js";
import { CcVoice } from "./cc/voice.js";
import { rewrite } from "./replacements.js";
import { heardFirst } from "./heard-first.js";
import { setTalkKey } from "./talk-key.js";
import { bus, emit, setMode, keepNewest, shotPath } from "./events.js";
import { Shortcuts, skillLabel } from "./shortcut.js";
import { match as replayMatch } from "./replay.js";
import { boxButtons, keepQuestion } from "./ask-buttons.js"; // For words that ask something, answer buttons in the box (asks, picks)
import { holdForAnswer, endsOnMark } from "./ask-end.js";
import { Continuity } from "./continuity.js";
import * as qfloor from "./floor.js";
import { boxMode, Watch as AnswerWatch } from "./answer-wait.js";
import { Inbox, INBOX_BY } from "./inbox.js";
import { PressWatch } from "./press-watch.js";
import { Narration, present, TourPlayer, type Showing } from "./show.js";
import { ensureMux } from "./v2/ab.js";
import { runJxaViaHelper } from "./stage.js";
import { Resume, RESUME_BY } from "./resume.js";
import { RestartBrief, BRIEF_BY, countDone } from "./restart-brief.js";
import * as taskLog from "./tasks.js";
import { act } from "./act.js";
import { Login, LOGIN_BY } from "./login.js";
import { CLAUDE_BIN } from "./claude.js";
import { REPORT_BY } from "./cc/main.js";
import { movesAide } from "./cc/role-owner.js";
import { startDashboard, DASHBOARD_PORT } from "./dashboard.js";
import { browserWindow, pauseMedia, stageScreen } from "./stage.js";
import { rollback } from "./rehearsal.js";
import * as memory from "./aide-memory.js";
import { settings } from "./settings.js";
import { stopKind } from "./stop-words.js";
import { skillsDir } from "./skills/index.js";
import { cutBack } from "./cut-speech.js";
import { createSkills } from "./skills/index.js";
import * as recorder from "./recorder.js";
import { cancelReplay } from "./skills/replay.js";
import { ensureCommandCenter, liveEffects, undoEffects } from "./skills/live.js";
import type { UiPatch } from "./skills/engine.js";
import { CodeTalk } from "./code-talk.js";
import { Restarter, setRestarter, pressRestart, restarting, cancelRestart, getSource, killBox, buildApp, plannedStart, keepBoxOnExit, lastDrained, holdWords, takeWords, DIR as RESTART_DIR } from "./restart.js";
import { boot as restartBoot } from "./restart-view.js";
import { keepAsks, loadBoxes, saveBoxes } from "./box-store.js";
import { Archive, due, gone } from "./box-tidy.js";
import { followersOf, nowText, type Facts as SettleFacts } from "./settled.js";
import * as firstRunCard from "./first-run-card.js";
import * as firstRunTalk from "./first-run-talk.js";
import { follow as followFormWindow, formWindow } from "./first-run-window.js";
import { pickedNote as projectPicked } from "./project-work.js";
import * as firstPick from "./first-pick.js";
import { entryOf as projectOf, state as projectState } from "./user-projects.js";
import * as firstRunButtons from "./first-run-buttons.js";
import { jobNow } from "./first-job.js";
import { row as jobRow } from "./cc/project-cards.js";
import { ensure as ownProject } from "./user-projects.js";
import { frontNow } from "./cc/page.js";
import * as chromeConsent from "./chrome-consent.js";
import { frontChrome } from "./chrome-consent.js";
import { waitForPort } from "./port-wait.js";
import { asksToSend, revoke as revokeSendYes } from "./cc/sendgate.mjs";
import { launchDedicatedChrome } from "./dedicated.js";
import { aidePoint, evaluate, openTabSafe, waitFor, activate } from "./cdp.js";
import { AIDE_ROOT } from "./install-root.js";
/** when this Aide started: what was asked before it was asked before a restart (src/settled.ts) */
const BOOT_AT = Date.now() - Math.round(process.uptime() * 1000);
/** task id → the task it was started from (tasks.jsonl follows), read fresh: a work started a second ago counts */
function followsOf(): Map<string, string> {
  const m = new Map<string, string>();
  try { for (const t of taskLog.latest()) if (t.follows) m.set(t.id, t.follows); } catch {}
  return m;
}
function settleFacts(): SettleFacts {
  let tasks: taskLog.Task[] = [];
  try { tasks = taskLog.latest(); } catch {}
  const followers = followersOf(tasks);
  // works started before follows was kept in the records: their waiting report still says where they came from
  try { for (const i of inbox.items) if (i.follows && i.task && !followers.has(i.follows)) followers.set(i.follows, { id: i.task, who: i.who[0] ?? "Aide", at: i.at }); } catch {}
  return { bootAt: BOOT_AT, followers, ko: !(process.env.VS_LOCALE ?? "ko").startsWith("en") };
}
// @ts-ignore: plain .mjs shared with the hooks
import { note as boardNote, readNotes } from "./cc/workboard.mjs";

// Report the state to the top-right window (drawn by the helper)
// If the user quits the dedicated browser, an unhandled error arises inside Stagehand ("Could not find browser context").
// So that this one error doesn't kill all of Aide, only log it and keep running. Reconnect at the next browser task.
process.on("unhandledRejection", (e: any) => console.log(`  (unhandled error, still running: ${String(e?.message ?? e).slice(0, 160)})`));
// Stagehand also sometimes throws an exception on the spot while handling a response that arrives after the browser is gone. Swallow only browser connection errors.
const BROWSER_GONE = /Could not find browser context|CDP connection closed|CDPConnectionClosed|Target closed|Session closed|Session with given id not found|No target with given id|WebSocket is not open|socket hang up|ECONNREFUSED/i;
process.on("uncaughtException", (e: any) => {
  if (BROWSER_GONE.test(String(e?.message ?? e))) return console.log(`  (dedicated browser connection error, still running: ${String(e?.message ?? e).slice(0, 120)})`);
  console.error(e);
  process.exit(1);
});

const UI = resolve("data/ui.json");
let spokeToday = false; // Has spoken to the user once today (morning briefing, morning). Kept up here: the quietness check during startup calls it first
let closing: string[] = []; // The pending question about keeping it, attached to "shall I close it?"
let heard = "";
let tool = ""; // The tool in use now (shown in the top-right window)
let lastMode = "idle";
let lastReply: string | undefined;
let extra: Record<string, unknown> = {}; // Values added by skills: pack, role, list, receipt
// The box during my turn (2026-12-07, reason: it stayed after the key was released, then folded when Aide spoke): "listening" while held, and "thinking"
// from release until processing of those words starts. Other updates in between (steps of a role running in the background, the wrap-up or stop of the last turn) can't change the state or the answer.
// Before, the last state ("listening", or "idle" holding the previous answer) was written again after release, so the box kept folding and unfolding.
let floor: "listening" | "thinking" | null = null;
const releaseFloor = () => { if (floor === "thinking") floor = null; }; // Don't touch a press made again in the meantime ("listening")
// Whether it is the user's turn (filled in once inTurn and userTalking exist below: the box is used before then too)
let userTurn = () => false;
// The answer buttons to attach to the box (decided in one place, src/ask-buttons.ts: the box app draws them as received)
// (the first run's own questions are answered in words: no buttons, as designed)
let firstRunLeads = false;
const buttons = () => firstRunLeads ? { asks: false, picks: [] } : boxButtons(lastReply ?? "", qfloor.current(), !(process.env.VS_LOCALE ?? "ko").startsWith("en"));
let shownButtons = "";
function ui(mode: string, reply?: string) {
  if (floor) { mode = floor; reply = ""; }
  if (mode === "idle") tool = "";
  lastMode = mode; // The desired appearance: when the question steps aside, write again with this (answerWatch below)
  if (reply !== undefined) lastReply = reply;
  // While a question is waiting for an answer, work arriving from the background (a turn for a role's finish notice) can't change the box to "thinking": the answer buttons stay (src/answer-wait.ts)
  const shown = floor ? mode : boxMode(mode, userTurn());
  const b = buttons();
  shownButtons = JSON.stringify(b);
  let json = JSON.stringify({ mode: shown, heard, tool, ...(reply !== undefined ? { reply } : {}), ...b, ...extra });
  if (isEn()) {
    // English: Korean written in the code or piled up is converted only when shown (src/lang.mjs). Unknown text is written again after it has been fetched.
    const missing: string[] = [];
    json = JSON.stringify(english(JSON.parse(json), missing, koreanAsked ? ["reply"] : []));
    if (missing.length) void translate(missing).then(() => { if (missing.some((t) => cached(t) !== null)) ui(lastMode, lastReply); });
    // the lock (src/en-guard.mjs): what has no English yet is taken out, never shown in Korean. Kept: ids and paths, the user's
    // own words (heard, draft), and the reply of a turn where the user wrote in Korean
    json = JSON.stringify(enOnlyDeep(JSON.parse(json), ["mode", "state", "id", "key", "task", "hearKey", "url", "icon", "file", "shot", "image", "heard", "draft", ...(koreanAsked ? ["reply"] : [])]));
  }
  try { writeFileSync(UI, json); } catch {}
}
// A turn where the user asked about meaning in Korean: keep the Korean in that answer as is
let koreanAsked = false;
let listAt = 0; // The time a list (e.g. choosing music) was put up
function uiPatch(patch: UiPatch) {
  if (patch.list) listAt = Date.now();
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete extra[k];
    else if (v !== undefined) extra[k] = v;
  }
  ui(lastMode, lastReply);
}
// If started by a restart (D59, src/restart-view.ts): before writing the box file for the first time, put in "restarting" and the role boxes from before shutdown.
// The box that stayed on without closing is showing them, so steps and boxes don't disappear and reappear during startup. The boxes are put into roles below again.
const BOXES = resolve(memory.AIDE_HOME(), "work", "boxes.json");
const bootRestart = restartBoot(RESTART_DIR());
if (bootRestart) extra.restart = bootRestart;
const keptBoxes = loadBoxes(BOXES, { skip: lastDrained() });
if (keptBoxes.length) extra.roles = keptBoxes;

recorder.onChange((rec) => uiPatch({ rec })); // If recording, a recording line in the box
// The "Fill application" button over the browser is not used (2026-11-20): filling an application is done by telling Aide.

// Voice: Supertonic (Korean F1, English F4). If tts/.venv is missing, use macOS say instead.
startVoice((l) => console.log(l));
uiPatch({ speed: getSpeed() } as any); // The playback speed button in the Aide box
uiPatch({ history: settings().showHistory } as any); // Whether to always show the tool line (setting)
// Whisper (local dictation) is not launched while Claude Code dictation is in use (2026-11-26, reason: if the internet drops, the brain can't run either,
// so a backup dictation is pointless). This frees 2.6GB of memory. If no text comes from the Claude Code side, the macOS dictation result is used.
// To turn it on again use VS_STT=whisper; if Claude Code dictation is turned off (VS_CC_VOICE=0), Whisper is first choice as before.
if (process.env.VS_CC_VOICE === "0" || process.env.VS_STT === "whisper") startWhisper((l) => console.log(l));
else console.log("Dictation fallback: macOS (Whisper is off. To turn it on, set VS_STT=whisper)");

let thinking = false;
// The user's turn (2026-12-05, reason: while the user is talking, wait, and continue after the answer to it is done):
// while the user spoke for 47 seconds, the Coder's report started sounding over it, and the words ended at "for example, uh" ("예를 들면은 어") and were sent. While the user is talking
// (from the key press until the dictated text arrives) and while those words are being answered, a role's speech is put off (held). It is spoken once the answer is done and it is quiet.
// If the user starts talking while a role is speaking, that speech is cut off, and the sentences not yet said are put off and then continued.
let talkDown = false;   // Listening (down ~ up/cancel)
let transcribing = 0;   // Number of recordings waiting for dictated text after release
let inTurn = 0;         // handle() is processing the user's words
type Held = { text: string; by?: string; line?: boolean; stale?: boolean; direct?: boolean; task?: string }; // stale: Aide's answer to earlier words (discarded when new words come). direct: a finished-work report the user chose (not sent back to the queue)
let held: Held[] = [];
const userTalking = () => talkDown || transcribing > 0;
userTurn = () => inTurn > 0 || userTalking();
const answerWatch = new AnswerWatch(); // When the question steps aside, show the deferred "thinking" then (src/answer-wait.ts)
// Is Aide still working: only while it is processing these words. A delegated role working in the background does not make Aide busy
// (2026-12-03, reason: right after delegating, it must be able to take the next words).
// The working state shows only in the role boxes. The helper prevents the box from folding and unfolding: if there is a running role, it doesn't fold even while idle.
const stillWorking = () => thinking;
// The whole answer: record it. If spoken=true it is already being spoken sentence by sentence, so don't say it again (captions are per sentence).
// Splitting the answer into sound chunks (sentences, first comma, shorter chunks at the front so there are no gaps between chunks): src/speech-plan.ts
// Continue-listening chip: if Aide's last words were a question, show in the box, when the user starts talking, what the words will be taken as an answer to (src/continuity.ts)
const continuity = new Continuity({ patch: (v) => uiPatch({ continuing: v } as any) });
// Queue of finished-work reports (src/inbox.ts, 2026-12-06): a report from a role that finishes during a conversation isn't said right away; once the answer is over, it asks in one sentence
// "Do you want to hear it now?" just once. The box shows the waiting reports as a list, each line with "Listen now · Skip".
// Only one question spoken aloud goes out until its answer is heard (src/floor.ts): meanwhile the inbox and resume don't ask the next one
// Tour (src/show.ts, 2026-12-07): the moment the user says they'll listen, the code brings up that tab and plays the script. While it plays, nothing else is asked or read.
const tour = new TourPlayer({
  connect: () => ensureMux(),
  raise: () => void frontChrome(),
  log: (l) => console.log(l),
});
// No matter who started it (even if a role started it directly), while the tour is reported as running, the quiet between steps also counts as speaking
const narration = new Narration();
const explaining = () => tour.busy() || narration.busy();
function showWork(i: Showing) {
  if (isSpeaking()) stopSpeaking();
  present(i, {
    player: tour,
    speak: (t, task) => say(t, false, REPORT_BY, true, task),
    note: (l) => noteCode(l),
    viewed: (task) => { brain.viewed(task); inbox.drop(task); },
  });
}
const inbox = new Inbox({
  replaced: (task) => { brain.superseded(task); dropCard(task); },
  followed: (old, task) => overtaken(old, task),
  show: (i) => showWork(i),
  floorBusy: () => userTalking() || inTurn > 0 || isSpeaking() || held.length > 0 || explaining(),
  // Unheard finished-work reports remain even after Aide is restarted
  file: resolve(memory.AIDE_HOME(), "work", "inbox.json"),
  speak: (t, by, task) => say(t, false, by, true, task),
  // While the answer to something the user asked hasn't arrived yet, no other report is said (2026-12-07)
  answerPending: () => brain.answerPending(),
  patch: (v) => { uiPatch({ inbox: v } as any); syncUnheard(); }, // The waiting-reports box too (syncUnheard below)
  reportBy: REPORT_BY,
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
  log: (l) => console.log(l),
  // After a restart and right before reading: compare against the current state (src/settled.ts)
  settle: (i) => {
    const r = nowText(i, settleFacts());
    return { text: r.text, why: r.over ? (r.over.why === "followed" ? L(`${r.over.by ?? ""}에게 이어서 맡김`, `handed on to ${r.over.by ?? "another role"}`).trim() : L("그 뒤 다시 켬", "restarted since")) : undefined };
  },
  parentOf: (task) => followsOf().get(task),
});
// Work cut off partway last time (src/resume.ts, 2026-12-06): looked for once when Aide starts up, showing "Continue · Stop" in the box and asking in one sentence.
// It and the finished-work queue don't cut in on each other with questions (each treats the other's question as 'waiting for an answer').
const resume = new Resume({
  floorBusy: () => userTalking() || inTurn > 0 || isSpeaking() || held.length > 0 || explaining(),
  speak: (t, by) => say(t, false, by || undefined, true),
  patch: (v) => uiPatch({ resume: v } as any),
  // The "hand over interrupted work to continue" item in the restart steps is checked once the main agent finishes its handing-over turn (src/restart-view.ts resumeHanded)
  continueRoles: (tasks, how) => void brain.resumeCut(tasks, how).finally(() => restarter.progress?.resumeHanded()),
  // On startup, interrupted work is continued right away without asking (2026-12-06, reason: after a restart it should continue right away without being told). With the setting autoResume: false, it asks as before.
  auto: () => (settings() as any).autoResume !== false,
  autoOk: (i) => i.kind !== "role" || brain.canAutoResume(i.task),
  // The main agent restarted by plan with the restart tool (src/restart.ts): roles that were wrapped up and stopped are all continued, without the short-interval repeat and count limits
  planned: () => !!plannedStart(),
  note: (text, details) => { act(text, { icon: "sf:arrow.clockwise", state: "done", details }); },
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
  log: (l) => console.log(l),
});
// First greeting after a restart (src/restart-brief.ts, 2026-12-09): only after a planned restart, it says once what work finished, what is being continued, and how many are waiting to be heard.
// It isn't done on an ordinary startup, and if a question waiting for an answer is open, it waits without speaking (it doesn't touch the box).
const restartBrief = new RestartBrief({
  restarted: !!bootRestart && !firstRunCard.step(), // in the first run its own line says "I'm back."
  speak: (t) => say(t, false, BRIEF_BY, true),
  quiet: () => !(userTalking() || inTurn > 0 || isSpeaking() || held.length > 0 || explaining()),
  asking: () => qfloor.open(),
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
});
// What the code said without the model and the answer it got (reason: it was an answer to a question the code asked, but the main agent missed the context):
// the inbox asked "Do you want to hear it?", and the code took the first "yes" and read the report ("… shall we take a look?"). The main agent knew nothing of that question,
// answer, or the report that was read, so on the second "yes" it asked back something off the mark. Now what the code said and received in between is given to the main agent with its next turn.
// It is also kept in the history: back then there was no "say" line for the report the code read, so the log couldn't show what had gone out.
const codeTalk = new CodeTalk(); // src/code-talk.ts
const noteCode = (line: string) => codeTalk.note(line);
const takeCodeTalk = () => codeTalk.take();
const CODE_BY: Record<string, string> = { [INBOX_BY]: "The finished-work inbox asked", [RESUME_BY]: "The resume-interrupted-work prompt asked", [REPORT_BY]: "Read out a finished-work report", [BRIEF_BY]: "Gave the first greeting after restarting", [LOGIN_BY]: "The code spoke because the Claude login finished" };
function say(text: string, spoken = false, by?: string, direct = false, task?: string, translated = false) {
  // English: for Korean speech written in the code, the translation is fetched first. The original stays in the inbox and deferred speech, and English is used only when speaking
  const toEn = isEn() && !(koreanAsked && !by) && needsEn(text);
  if (toEn && !translated && cached(text) === null) { void translate([text]).then(() => say(text, spoken, by, direct, task, true)); return; }
  // A finished-work report that was cut off, deferred, and came back: not said right away but put in the queue (the user chooses). The question the queue was asking is dropped (not asked again)
  if (!spoken && !direct && by === REPORT_BY) { inbox.putBack(text); return; }
  if (!spoken && !direct && (by === INBOX_BY || by === RESUME_BY)) return;
  // Not said during the user's turn but deferred: anyone's speech while the user is talking, and a role's speech while answering the user's words
  if (!spoken && (userTalking() || (by && inTurn > 0))) {
    held.push({ text, by, stale: !by && inTurn > 0, direct, task });
    console.log(`  (it's the user's turn, so holding what ${by ? roles.get(by)?.role ?? "a role" : "Aide"} has to say)`);
    return;
  }
  if (!spoken) {
    // Speech the code said aloud (inbox and resume questions, reports the inbox read): told to the main agent on its next turn and kept in the history
    if (by && CODE_BY[by] && (by !== REPORT_BY || direct)) {
      noteCode(`${CODE_BY[by]}${task ? ` (task id: ${task})` : ""}: "${text}"`);
      // "spoken", not "say": the report is already written as "say" (by aide:report) when it arrives. This line is when it actually went out as sound
      emit({ type: "spoken", text, by, ...(task ? { task } : {}) } as any);
    }
    continuity.said(text, by);
    // A report in a role's box was read aloud: if that box has a question, the role (cc/main.ts listen) raises it as a question that has been heard (src/floor.ts)
    if (task) brain.readAsk(task);
    // The card of the report being read is expanded (src/box-tidy.ts: only what is being listened to is expanded)
    uiPatch({ reading: task ?? null } as any);
  }
  if (toEn) {
    const known = cached(text);
    // no translation: what is English in it, else one honest sentence (code's own lines never get here, they are written with L)
    text = known !== null && known !== UNAVAILABLE ? known : enOnly(text, "") || "I have something to tell you, but I couldn't put it into English.";
  }
  // the lock (src/en-guard.mjs): a failed translation is never said in Korean; only what is left in English is said
  if (isEn() && !(koreanAsked && !by)) text = enOnly(withLatinName(text), "");
  if (!spoken && !text.trim()) return;
  // Design: role boxes stay small and speech happens in Aide's box. every word is shown in Aide's box. `by` (a role, or REPORT_BY
  // for the main retelling a role's report) still decides when it may be said (held above) and is kept per sentence, so an
  // interrupted report is said later (holdUnspoken).
  console.log(`${by ? roles.get(by)?.role ?? "Aide (role report)" : "Aide"}: ${text}`);
  if (process.env.VS_MUTE) {
    if (!spoken) ui("speaking", text);
    return;
  }
  partial = "";
  // Even an answer that arrives all at once is split into sentences and queued: the whole text is visible at once (dimmed) and turns solid up to where it has been spoken (sync).
  // It continues speaking without cutting off the sentence being spoken before (prevents interruption). Only new speech (turn) or stop cuts speech off.
  if (!spoken) {
    // a report that comes after the turn's reply was said starts a fresh caption (the box shows the report, not both)
    if (by && !isSpeaking()) { queued = []; queuedBy = []; spokenSoFar = []; }
    for (const sn of planSpeech(text, !queued.length && !wholeSentences, getSpeed(), synthLoad())) speakLine(sn, by);
    caption();
    whenIdle(() => ui(stillWorking() ? "thinking" : "idle", by ? queued.filter((_, i) => queuedBy[i] === by).join(" ") || text : keepQuestion(queued.filter((_, i) => !queuedBy[i]).join(" "), text)));
  }
  // An answer spoken sentence by sentence: after it has all been said, the full text of the answer is left (while speaking, it builds up to where it has been said)
  else whenIdle(() => ui(stillWorking() ? "thinking" : "idle", text));
}
// As the answer is generated, it is spoken right away one sentence at a time. The caption shows only the one "sentence being spoken now".
let partial = "";
function sentence(text: string) {
  if (userTalking()) { held.push({ text, line: true, stale: inTurn > 0 }); return; }
  if (process.env.VS_MUTE) return ui("speaking", text);
  speakLine(text);
  caption();
}
// Captions (2026-11-26, reason: show everything at once and follow where the speaking is):
// The answer text has already been fully generated. So the whole thing is shown dimmed at once, and it turns solid as far as the voice has reached.
// Previously, text was sent out one character at a time only up to the sentence that had started being spoken (the reader couldn't see what was coming next).
//   queued      sentences put in to be said in this utterance (in exactly the form handed to the voice)
//   spokenSoFar those of them that have started being spoken
// Along with reply (the whole text), the box is given said (where the current sentence starts) · sayTo (where the current sentence ends).
// Each sentence also keeps whose speech it is (by: the role box's task number, or Aide if absent): only the text in the speaking box turns solid.
let queued: string[] = [];
let queuedBy: (string | undefined)[] = [];
let spokenSoFar: string[] = [];
const forVoice = (t: string) => t.replace(/[*_`#]/g, "").trim(); // Same cleanup as enqueue in voice.ts does
/** A name typed in another script is in Aide's lines in Latin letters, not taken out of them by the English lock */
function withLatinName(t: string): string {
  const name = firstRunCard.step()?.name, as = name ? latinName(name) : null;
  return name && as && as !== name ? t.split(name).join(as) : t;
}
/** The first run's lines: each stands alone on the card, not under the ones said before it */
function sayAlone(l: string) {
  if (!isSpeaking() && !held.length) { queued = []; queuedBy = []; spokenSoFar = []; }
  // a line of the walk is spoken by whole sentences: cut at its commas for an earlier first sound, the pieces left 350 to
  // 600 ms silences inside a sentence (the user's run, 2026-12-28)
  wholeSentences = true;
  try { say(l); } finally { wholeSentences = false; }
}
let wholeSentences = false;
/** Aide's own lines of a phase that is over: the one being said is cut, the waiting ones are dropped (roles keep theirs) */
/** What a job of the last step had to say while the walk was paused: said on Resume */
let pausedSay = "";
function sayWalk(l: string) { if (firstRunCard.step()?.paused_at) pausedSay = l; else sayAlone(l); }
setInterval(() => { if (pausedSay && !firstRunCard.step()?.paused_at) { const l = pausedSay; pausedSay = ""; sayAlone(l); } }, 500).unref();
function quietFirstRun() {
  held = held.filter((h) => h.by);
  if (isSpeaking()) holdUnspoken();
  held = held.filter((h) => h.by);
}
function speakLine(text: string, by?: string) {
  // the lock's last line before the voice (src/en-guard.mjs): every sentence, streamed or whole, passes here
  if (isEn() && !(koreanAsked && !by)) text = enOnly(withLatinName(text), "");
  const c = forVoice(text);
  if (!c) return;
  queued.push(c);
  queuedBy.push(by);
  enqueue(text, { korean: koreanAsked && !by, ...(wholeSentences ? { lead: WALK_LEAD } : {}) });
}
function caption() {
  const k = spokenSoFar.length;
  // The whole text is shown only when the sentences that have started being spoken match the beginning of the queued sentences. If speech that came in another way is mixed in, only up to what has been said.
  const whole = queued.length >= k && spokenSoFar.every((x, i) => queued[i] === x);
  const by = whole && k ? queuedBy[k - 1] : whole ? queuedBy[0] : undefined;
  // Collect only the sentences of whoever is speaking now (Aide's box and role boxes each hold only their own speech)
  const idx = whole ? queued.map((_, i) => i).filter((i) => queuedBy[i] === by) : spokenSoFar.map((_, i) => i);
  const list = idx.map((i) => (whole ? queued : spokenSoFar)[i]);
  const at = Math.max(0, idx.filter((i) => i < k).length); // Number of this speaker's sentences that have started being spoken
  const said = at > 1 ? list.slice(0, at - 1).join(" ").length + 1 : 0;
  extra.said = said;
  extra.sayTo = at ? said + list[at - 1].length : 0;
  extra.sayBy = null; // every word is in Aide's box now (role boxes carry no words)
  ui("speaking", list.join(" "));
}
/** The first run: when the sound of its line said last began, and how long it lasts if it is one piece (null: not yet) */
let lineSound: { at: number; ms?: number } | null = null, lineText = "";
onSentenceStart((text, speechMs, startAt) => {
  lineSound ??= { at: startAt, ms: text === lineText && speechMs ? speechMs : undefined };
  spokenSoFar.push(text);
  firstPick.heard(text, startAt);
  extra.sayMs = speechMs || null; // The caption follows this sentence over this duration (2026-12-02: a fixed character speed ran 35% ahead of the voice)
  extra.sayAt = startAt; // The time the sound will start: the text arrives before that, so the line comes up first and words turn solid slightly ahead of the sound
  caption();
});
const stopSpeaking = () => { stop(); queued = spokenSoFar.slice(); queuedBy = queuedBy.slice(0, queued.length); }; // When cut off, sentences not yet spoken are removed from the captions too
/** The user started talking: speech is cut off. Speech that was cut off is not repeated; only other speakers' speech that hadn't even started is deferred
 *  (src/cut-speech.ts). With the setting repeatCut = 1, what a role was saying is repeated from the cut-off sentence. Aide's own answer is replaced by the new speech. */
function holdUnspoken() {
  if (!isSpeaking()) return stopSpeaking();
  const k = spokenSoFar.length;
  const repeat = settings().repeatCut === 1;
  const from = Math.max(0, k - 1); // The sentence that was being spoken
  const back: Held[] = cutBack(queued, queuedBy, k, repeat);
  if (queued.length - from > 1 && queuedBy.slice(from).includes(REPORT_BY)) brain.readAsk(null); // Didn't get as far as the report's question
  stopSpeaking();
  if (!back.length) return;
  // Sentences to be repeated are also removed from the captions (so the same sentence doesn't pile up twice in the box)
  if (repeat) { spokenSoFar = spokenSoFar.slice(0, from); queued = spokenSoFar.slice(); queuedBy = queuedBy.slice(0, queued.length); }
  held = [...back, ...held];
  console.log(`  (the user started talking, so holding the rest of what ${back.map((b) => roles.get(b.by!)?.role ?? "a role").join(", ")} had to say)`);
}
// Only one coworker must be running. If another coworker is already using the dashboard port, shut it down and take over.
// (Otherwise the auto-launch manager keeps restarting it, creating a loop where it dies right away from the port conflict)
try {
  const other = await (await fetch(`http://127.0.0.1:${DASHBOARD_PORT}/api/info`, { signal: AbortSignal.timeout(1500) })).json();
  if (other?.pid && other.pid !== process.pid) {
    console.log(`Shutting down the coworker that is already running (pid ${other.pid}) and taking over.`);
    try {
      process.kill(other.pid, "SIGTERM");
    } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
} catch {
  // Nothing is running
}

// The port can still be held: another Mac user's Aide (it cannot be taken over), or a copy that is slow to end. Wait for it
// instead of crashing (src/port-wait.ts). All of this stands above every timer: they read things declared further down,
// and one that fired during the wait ended Aide ("Cannot access 'busy' before initialization", 2026-12-17).
await waitForPort(DASHBOARD_PORT, (line) => {
  console.log(line);
  if (!process.env.VS_MUTE) spawn("say", [line], { stdio: "ignore" }).on("error", () => {});
});

// If the release signal never arrives or the helper's microphone stops (src/press-watch.ts, 2026-12-07: it stayed stuck on "thinking" for over 10 minutes), only the box is relaunched.
// When the box is shut down, the exit handling in launchHelper below releases the listening state and relaunches it. The hidden Claude Code (--claude-pty) is left as is.
const pressWatch = new PressWatch({
  log: (l) => console.log(l),
  onLost: () => { void killBox(); },
  onRestart: (what) => { console.log(`  (starting a new box because the mic stopped: ${what})`); void killBox(); },
});
// Once both the user's speech and the answer to it are over and it goes quiet, say the deferred speech
setInterval(() => {
  pressWatch.tick(!userTalking() && inTurn === 0 && !isSpeaking());
  if (!held.length || userTalking() || inTurn > 0 || isSpeaking()) return;
  const next = held; held = [];
  for (const h of next) h.line ? sentence(h.text) : say(h.text, false, h.by, h.direct, h.task);
}, 300);
// After all the deferred speech has been said: if finished-work reports are waiting, ask once (inbox.tick checks whether it's quiet and whether Aide is waiting for an answer)
// While a restart is on the way (src/restart.ts), the inbox and resume don't ask: so a question doesn't go out right before shutdown and get cut off. Reports stay in a file and are asked about after startup.
let restartPause = false;
let boxUp = false; // The box app sent "ready" (before that, speech received and held is not processed)
setInterval(() => {
  if (restartPause) return;
  // A question left unanswered because the talk moved to something else is not asked again, and gives up its place once it goes quiet (src/floor.ts)
  qfloor.tick(!userTalking() && inTurn === 0 && !isSpeaking() && !held.length && !explaining());
  if (answerWatch.ended(userTurn()) && lastMode !== "idle") ui(lastMode, lastReply);
  else if (JSON.stringify(buttons()) !== shownButtons) ui(lastMode, lastReply); // The model judged it to be a question, or the question was taken down
  restartBrief.tick(); resume.tick(); inbox.tick(); morning(); // The first greeting comes first (inbox and resume questions after it)
  // When the work of a conversation that had a conversation cleanup is done, ask once, during a gap in speech, whether to open a new one (D40, cc/main.ts offerFresh). The questions above come first
  brain.offerFresh(!busy && !userTalking() && inTurn === 0 && !isSpeaking() && !held.length && !explaining());
}, 300);

// Open questions in role boxes are also saved to a file: even after a restart, the box's answer buttons and "yes" reach that question (src/box-store.ts, D59)
keepAsks(resolve(memory.AIDE_HOME(), "work", "asks.json"));
const brain = new Brain(say, (l) => console.log(l), sentence, (t, who, o) => inbox.arrive(t, who, o), (i) => { if (i.task) inbox.drop(i.task); showWork(i); });
await brain.init();

// Restart (src/restart.ts, 2026-12-07): the main agent's restart tool comes here. Code does the role wrap-up → shutdown after speech ends → continuing after startup.
const restarter = new Restarter({
  source: getSource,
  speaking: () => isSpeaking() || held.length > 0,
  userTalking,
  pause: (on) => { restartPause = on; },
  // Speech the code said: kept in the history and told to the main agent on its next turn (if "restart anyway" comes, the main agent calls again with force)
  say: (text) => { emit({ type: "say", text, by: "aide:restart" } as any); noteCode(`The restart flow said: "${text}"`); say(text); if (endsOnMark(text)) void holdForAnswer(text, { log: (l) => console.log(l) })?.catch(() => {}); },
  log: (l) => console.log(l),
  build: () => buildApp(resolve(".")),
  killBox,
  // The restart steps in the box (src/restart-view.ts, D59)
  view: (v) => uiPatch({ restart: v } as any),
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
});
setRestarter(restarter);
if (bootRestart) restarter.progress?.adopt(bootRestart); // When the box comes up ("ready"), check it off as "I'm on"
// Speech received and held during a restart (D73): processed all at once when it goes quiet, after startup (after the interrupted work has been handed over to continue) or after the restart is aborted
setInterval(() => {
  if (!boxUp || restarter.holding() || restarter.progress?.view?.steps.some((s) => s.key === "resume" && s.state !== "done")) return;
  if (busy || userTalking() || inTurn > 0 || isSpeaking() || held.length) return;
  const text = takeWords();
  if (text) void handle(text, { note: "[The user said this while Aide was restarting. It was held during that time and is being passed on now, so handle it now.]" });
}, 500);

// Skills first: tasks it already knows are done right away without AI (skills/<name>/SKILL.md + src/skills/)
let skillReply: string[] = [];
const effects = liveEffects((fn) => brain.withBrowser(fn), (l) => console.log(l));
const skills = createSkills(
  {
  say: (text) => {
    skillReply.push(text);
    emit({ type: "say", text });
    say(text);
  },
  ui: uiPatch,
  show: (view, data) => emit({ type: "show", view, data }),
  effects,
  log: (l) => console.log(l),
  },
  skillsDir(), // D100: the set that is safe regardless of mode or language (skills-real, the whole utterance ^…$). The old filming set only when AIDE_DEMO_SKILLS=1
);
brain.skillRunner = (name, text) => skills.run(name, text); // Skills picked by the v2 front stage use the same code too
console.log(`${skills.skills.length} skills: ${skills.skills.map((s) => s.name).join(", ")}`);

// Shortcut indicator and "that's not it" (src/shortcut.ts)
let undoChip: any = null;
const shortcuts = new Shortcuts({
  patch: (v) => uiPatch({ shortcut: v } as any),
  stop: () => { stopAll({ roles: false }); }, // "That's not it" undoes only the shortcut: roles working in the background are left as they are
  idle: async () => { for (let i = 0; busy && i < 60; i++) await new Promise((r) => setTimeout(r, 100)); },
  redo: (text, o) => void handle(text, o),
  chip: (c) => { undoChip = { ...c, state: "done" }; },
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
  log: (l) => console.log(l),
});


/** Stop: cuts off speech and whatever was being done in front (judgment, the main turn, skill replay). Roles working in the background are stopped only when roles is set.
 *  roles: only a spoken "stop". The box's stop button and "that's not it" do not touch roles: a role is stopped with the stop button on its own box.
 *  (2026-12-07: a stop pressed to cut off speech also stopped the designer working in the background) */
function stopAll(o: { roles: boolean; /** the spoken stop, bare or not, also stops a restart that is coming (D73) */ restart?: boolean }): boolean {
  if ((o.roles || o.restart) && cancelRestart()) console.log("  (restart canceled)"); // Only a spoken "stop" also stops a restart that is on the way (D73: the box's stop and "that's not it" do not)
  cancelReplay(); // Discard the paused skill replay too
  // a stop ends every open send question, so a later "yes" sends nothing; an unused yes is taken back too
  revokeSendYes();
  qfloor.drop((q) => asksToSend(q.text));
  brain.closeSendAsks();
  const frStopped = firstRunTalk.cancel(); // the first run's running task (src/first-run-talk.ts) ends too
  tour.stop(); narration.clear(); // Also stop the tour that was playing
  releaseFloor();
  if (extra.hold) uiPatch({ hold: null });
  const wasBusy = o.roles ? brain.stop() : brain.stopFront();
  const wasSpeaking = isSpeaking();
  stopSpeaking();
  if (!wasBusy) {
    ui("idle", L("멈췄어요.", "Stopped."));
    if (wasSpeaking) emit({ type: "stopped", text: L("말하기 멈춤", "Stopped talking") });
  }
  console.log(o.roles ? "(Stopped: including roles)" : "(Stopped: only speech and foreground work, roles carry on)");
  return wasBusy || wasSpeaking || frStopped;
}

// Dashboard (live view + stop button)
// First choice for dictation: Claude Code's voice input (hidden terminal, cc/voice.ts). Turned on below, after the helper is launched.
let ccVoice: CcVoice | null = null;
console.log(`Dashboard: ${startDashboard({
  onStop: () => { held = []; return stopAll({ roles: false }); }, // The box's stop button: roles are left as they are (roles are stopped one at a time with ?task=)
  onStopTask: (id) => brain.stopTask(id),
  onCancelRestart: () => cancelRestart(), // The red abort button on the progress box
  onOpenTask: (id) => {
    if (id.startsWith("main:")) qfloor.unheard("main"); // Answered with Aide's button
    if (id.startsWith("close:")) return Promise.resolve(closeBox(id.slice(6))); // The box's ✕
    if (/^inbox:(now|show|tell)/.test(id) && (isSpeaking() || explaining())) { tour.stop(); narration.clear(); brain.readAsk(null); stopSpeaking(); } // Read the chosen one first
    if (id.startsWith("inbox:")) return Promise.resolve(inbox.press(id)); // "Listen now · Skip" on the finished-work report line
    if (id.startsWith("fr:")) return Promise.resolve(!!firstRunButtons.press(decodeURIComponent(id.slice(3)), { deps: firstRunDeps(), hear: (t) => void handle(t), quiet: quietFirstRun })); // a choice of the first run
    if (id.startsWith("resume:")) return Promise.resolve(resume.press(id)); // "Resume · Quit" for interrupted work
    // The answer button on a role box: stop reading the question that was being read, and treat the Aide question before it as answered
    if (id.startsWith("ask:") && isSpeaking()) stopSpeaking();
    return brain.openTask(id);
  },
  onUndoShortcut: () => shortcuts.undo(),
  onContinueOff: () => { continuity.dismiss(); return true; },
  onDictated: (prompt) => ccVoice?.dictated(prompt),
  onSpeed: (speed) => uiPatch({ speed } as any),
  onSettings: (s) => uiPatch({ history: s.showHistory } as any),
  // One step of the knowledge map: when the board plays that step, read its words (without a model). If the user is speaking, say() holds it back.
  onSay: (text) => { say(text); return true; },
  onTour: (id, state) => narration.beat(id, state),
  // A typed line: handled the same way as a spoken one. If busy, cut off the current work and take the new words (barge-in).
  onHear: (text) => {
    brain.dropPressShot(); // typed words: the screen is taken when they are sent, not at an earlier press
    void handle(text, { typed: true });
    return true;
  },
  // Starting to write (pencil): only stop speaking, as when command is pressed
  onQuiet: () => {
    const was = isSpeaking();
    stopSpeaking();
    continuity.press(); // the write box opened: same chip as a press
    return was;
  },
  // Reset: conversation state → stop music → roll back the rehearsal ledger (pass records, to-dos, sent replies) → hide the browser
  onReset: async () => {
    skills.reset();
    brain.reset();
    uiPatch({ pack: null, role: null, list: null, receipt: null, steps: null });
    emit({ type: "show", view: "close" }); // Close the Command Center popup too
    await pauseMedia().catch(() => 0);
    await ensureCommandCenter().catch(() => {}); // For the demo drawer, have the demo Command Center (8801) up
    const undone = await rollback(undoEffects((l) => console.log(l)), (l) => console.log(l));
    // Queue up the usual first music in advance: so that "Some music today" plays it right away while still hidden
    const me = memory.me();
    const first = me.tastes[0];
    if (first?.url) await effects.cueMusic(first.url, (me as any).musicVolume ?? 50).catch((e) => console.log(`  (음악 미리 걸기 실패: ${e.message})`));
    await browserWindow("hide").catch((e) => console.log(`  (리셋: 브라우저 숨기기 실패 ${e.message})`));
    console.log(`(처음으로 되돌렸어요${undone.length ? ": " + undone.join(", ") : ""})`);
    return undone;
  },
  // The Command Center's "Restart": same path as the main session's restart tool (wrapping up roles, step box, resuming after it starts up)
  onRestart: ({ force }) => {
    const out = pressRestart({ force });
    console.log(`(커맨드 센터에서 다시 켜기: ${out.restarting ? "시작" : out.asked ? "먼저 물음" : "못 함"})`);
    if (out.restarting) noteCode("사용자가 커맨드 센터의 다시 켜기를 눌러서 코드가 다시 켜는 중이야. restart를 또 부르지 마.");
    return out;
  },
  restarting,
})}`);

// Show the tool in use now on the orb at the top right
// Activity box: the tools and memories used for this utterance. Identical ones are merged into one line (×N), and expanding shows the details (address, path, preview).
// Written in words non-developers can understand; for more depth, see that conversation in the Command Center.
type Note = { pack: string; index: number; text: string; role?: string | null; key?: string | null; title?: string; readonly?: boolean };
/** a row title within 60 characters: a list ("a 1 · b 2") is cut between its parts, not inside a word */
const clipTitle = (t: string) => { if (t.length <= 60) return t; const cut = t.lastIndexOf(" · ", 58); return cut > 20 ? `${t.slice(0, cut)} …` : t.slice(0, 60); };
type Activity = { id: string; kind: "tool" | "memory" | "action" | "ladder"; icon: string; title: string; count: number; details: string[]; link?: string; state: "run" | "done" | "fail"; notes?: Note[] };
let activity: Activity[] = [];
let turnAt = 0;
// Screens Aide saw during this utterance (the list grows when the screen changes and it captures again). Flip through them left and right in the box.
let shots: string[] = [];
// The brain working now: model and computer use. It changes as it climbs the ladder, and shows as a badge at the top left of the box.
// In the wrapper (VS_ARCH=cc), the brain that receives the words is the main session (2026-11-25: the badge stayed on Haiku)
const FRONT = process.env.VS_ARCH === "cc" ? (process.env.VS_MAIN_MODEL ?? "sonnet") : (process.env.VS_FRONT_MODEL ?? "haiku");
const modelName = (m: string) => { const x = String(m ?? "").toLowerCase(); return x.includes("opus") ? "Opus" : x.includes("sonnet") ? "Sonnet" : x.includes("haiku") ? "Haiku" : String(m ?? ""); };
let engine = { model: modelName(FRONT), cu: false };
const tilde = (p: string) => String(p ?? "").replace(process.env.HOME ?? "~", "~");
const base = (p: string) => String(p ?? "").split("/").filter(Boolean).pop() ?? "";
const host = (u: string) => { try { return new URL(u).host; } catch { return String(u ?? "").slice(0, 40); } };
function describeTool(e: any): Omit<Activity, "id" | "count" | "state"> {
  const n = String(e.tool ?? "").replace(/^mcp__.*?__/, "");
  const a = e.args ?? {};
  // Wrapper (cc): show as is the name Aide gave to the tool Claude actually used (calling up the map, filling in fields …)
  if (e.label) return { kind: "tool", icon: String(e.icon ?? "sf:wrench.and.screwdriver.fill"), title: clipTitle(String(e.label)), details: Array.isArray(e.details) ? e.details.map(String) : [e.role ? String(e.role) : "", String(e.detail ?? "")].filter(Boolean) };
  if (e.tool === "skill") return { kind: "tool", icon: "sf:bolt.fill", title: String(e.text ?? "").replace(/^코드:\s*/, "").replace(/\s*\(.*\)\s*$/, ""), details: (String(e.text).match(/\((.*)\)\s*$/) ?? [])[1] ? [(String(e.text).match(/\((.*)\)\s*$/) as any)[1]] : [] };
  if (n === "Read") {
    const p = tilde(a.file_path);
    const mine = /^~\/\.aide\/|resume/i.test(p); // If it's the drawer of my memories and materials, treat it as memory
    return { kind: mine ? "memory" : "tool", icon: mine ? "sf:brain" : "sf:doc.text", title: `${mine ? L("자료", "My files") : L("파일 읽기", "Read file")} · ${base(p)}`, details: [p], link: String(a.file_path ?? "") };
  }
  if (n === "Grep" || n === "Glob") return { kind: "tool", icon: "sf:magnifyingglass", title: L("파일 찾기", "Find files"), details: [String(a.pattern ?? "")] };
  if (n === "WebFetch") return { kind: "tool", icon: "sf:globe", title: L(`웹 읽기 · ${host(a.url)}`, `Read web page · ${host(a.url)}`), details: [String(a.url ?? "")], link: String(a.url ?? "") };
  if (n === "WebSearch") return { kind: "tool", icon: "sf:globe", title: L("웹 검색", "Web search"), details: [String(a.query ?? "")] };
  if (n === "recall") return { kind: "memory", icon: "sf:brain", title: L(`기억 찾기${a.pack ? ` · ${a.pack}` : ""}`, `Search memory${a.pack ? ` · ${a.pack}` : ""}`), details: [String(a.query ?? "")] };
  if (n === "remember") return { kind: "memory", icon: "sf:square.and.pencil", title: L(`기억 남기기 · ${a.pack ?? ""}${a.role ? ` › ${a.role}` : ""}`, `Remember · ${a.pack ?? ""}${a.role ? ` › ${a.role}` : ""}`), details: [String(a.text ?? "").slice(0, 120)] };
  if (n === "page_text") return { kind: "tool", icon: "sf:safari", title: L("브라우저 탭 읽기", "Read browser tab"), details: [] };
  if (n === "look") return { kind: "tool", icon: "sf:eye", title: L("화면 보기", "Look at screen"), details: [] };
  if (n === "open") return { kind: "tool", icon: "sf:safari", title: L(`열기 · ${host(a.url)}`, `Open · ${host(a.url)}`), details: [String(a.url ?? "")], link: String(a.url ?? "") };
  if (e.tool === "source") return { kind: "tool", icon: "sf:link", title: L(`출처 · ${String(a.title || host(a.url)).slice(0, 40)}`, `Source · ${String(a.title || host(a.url)).slice(0, 40)}`), details: [String(a.url ?? "")], link: String(a.url ?? "") };
  if (n === "tab_run") return { kind: "tool", icon: "sf:chevron.left.forwardslash.chevron.right", title: L("탭에서 코드 실행", "Run code in tab"), details: [String(a.why ?? ""), String(a.code ?? "").slice(0, 300)] };
  if (n === "salary_lookup") return { kind: "tool", icon: "sf:magnifyingglass", title: L("연봉 찾기", "Find salary"), details: [] };
  if (n === "apply_fill") return { kind: "tool", icon: "sf:square.and.pencil", title: L("지원서 채우기", "Fill application"), details: a.url ? [String(a.url)] : [] };
  if (n === "Bash") return { kind: "tool", icon: "sf:terminal", title: L("명령 실행", "Run command"), details: [String(a.command ?? "").slice(0, 160)] };
  return { kind: "tool", icon: "sf:wrench.and.screwdriver.fill", title: String(e.text ?? n).replace(/:.*$/, "").slice(0, 60), details: e.text ? [String(e.text).slice(0, 160)] : [] };
}
function addActivity(d: Omit<Activity, "id" | "count" | "state"> & { count?: number }, state: "run" | "done") {
  activity = activity.map((x) => (x.kind === "action" ? x : { ...x, state: "done" as const }));
  const id = `${d.kind}|${d.title}`;
  const same = activity.find((x) => x.id === id);
  if (same) {
    if (d.count == null) same.count += 1; // ×N if the same tool is used again
    for (const t of d.details) if (t && !same.details.includes(t)) same.details.push(t);
    same.details = same.details.slice(-8);
    same.state = state;
  } else activity.push({ ...d, id, count: d.count ?? 1, details: d.details.filter(Boolean), state });
  uiPatch({ activity, turnAt } as any);
}
/** Action chip: if the key is the same, replace that chip (running → done or failed). The state of other chips is not touched. */
function upsertAction(e: any, kind: "action" | "ladder") {
  const id = `${kind}|${e.id ?? e.text}`;
  const d: Activity = { id, kind, icon: e.icon ?? (kind === "ladder" ? "sf:arrow.up.circle.fill" : "sf:bolt.fill"), title: String(e.text ?? ""), count: 1,
    details: Array.isArray(e.details) ? e.details.map(String).slice(0, 40) : [], state: e.state ?? "done" };
  const i = activity.findIndex((x) => x.id === id);
  if (i >= 0) activity[i] = d; else activity.push(d);
  uiPatch({ activity, turnAt } as any);
}
// Role boxes: one for each working role. Separated by task number (task): if the same role takes on two job postings, there are two boxes.
type RoleBox = { id: string; pack: string; role: string; title: string; state: "run" | "done" | "fail" | "ask"; steps: Activity[]; reply: string; gather: boolean; open?: string; model?: string; asks?: boolean;
  /** A box that ended with a question (src/asks.ts): situation explanation, two answer buttons, whether it is the question just read out, the user's answer, who took it over */
  context?: string; body?: string; yes?: string; no?: string; listening?: boolean; answer?: string; takenBy?: string[]; skipped?: boolean; stale?: boolean;
  /** its end report waits in the inbox, not heard yet: shown "report pending", kept until heard (src/inbox.ts waiting) */
  unheard?: boolean;
  /** the waiting report's row id and whether its tour is ready: the card carries "Listen now · Skip" (box-tidy) */
  hear?: { key: string; tour: boolean };
  askedAt?: number; since?: number };
const roles = new Map<string, RoleBox>();
/** The first run's played Coder, Designer and Applier (src/first-run-card.ts exampleCards): cards only, nothing works behind them */
const isExample = (id: string) => id.startsWith("example-");
// Cards do not pile up (2026-12-09, src/box-tidy.ts): answered or changed ones are cleared right away, and questions left unanswered for a long time are moved to the archive (the Command Center's
// Needs review).
const archive = new Archive(resolve(memory.AIDE_HOME(), "work", "parked.json"));
function dropCard(task: string) {
  const r = roles.get(task);
  if (r && r.state !== "run" && !r.open) { roles.delete(task); pushRoles(); }
}
/** a work started from an older card's question now asks its own, as the same role: the older question is overtaken */
function overtaken(old: string, task?: string) {
  const a = roles.get(old), b = task ? roles.get(task) : undefined;
  const who = a ? `${a.pack} ${a.role}` : archive.get(old)?.who;
  if (b?.state === "ask" && who === `${b.pack} ${b.role}` && (a?.state === "ask" || archive.has(old))) brain.superseded(old);
}
function unpark(task: string) {
  if (!archive.remove(task)) return;
  try { boardNote(memory.AIDE_HOME(), { kind: "unpark", task }); } catch {}
  pushParked();
}
const pushParked = () => uiPatch({ parked: archive.items.length || null } as any);
// A role box with an unheard report is not counted as finished work (2026-12-07, reason: work whose report has not been heard is not considered finished). While the report remains in the inbox, that box
// stays as "report pending": it is not removed when new words come in, and if Aide restarts and the box is gone, it is rebuilt from the name and title in the inbox.
// Once the report is heard (or it leaves the inbox because it was answered in the box), it becomes an ordinary finished box and is cleared at the next utterance. The user can collapse or hide boxes directly.
function syncUnheard() {
  let waiting: ReturnType<Inbox["waiting"]>;
  try { waiting = inbox.waiting(); roles.size; } catch { return; } // Starting up: there is no box list yet (called again below)
  const ids = new Set(waiting.map((w) => w.id));
  let changed = false;
  for (const w of waiting) {
    const r = roles.get(w.id);
    const hear = inbox.hearOf(w.id);
    if (r) { if (!r.unheard || r.hear?.key !== hear?.key) { r.unheard = true; r.hear = hear; changed = true; } continue; }
    const sp = w.who.indexOf(" ");
    roles.set(w.id, { id: w.id, pack: sp > 0 ? w.who.slice(0, sp) : "", role: sp > 0 ? w.who.slice(sp + 1) : w.who || "Aide", title: w.title, state: "done", steps: [], reply: "", gather: false, unheard: true, hear });
    changed = true;
  }
  for (const r of roles.values()) if (r.unheard && !ids.has(r.id) && !isExample(r.id)) { r.unheard = false; r.hear = undefined; changed = true; }
  if (changed) pushRoles();
}
/** An example card whose report was heard or skipped loses its buttons, also when its step draws it again */
const heardExamples = new Map<string, string>();
function heardExample(r: { role: string; reply: string; unheard?: boolean; hear?: unknown }) {
  const after = heardExamples.get(r.role);
  if (after && r.hear) { r.hear = undefined; r.unheard = false; r.reply = after; }
}
/** The buttons on the first run's cards: nothing real is behind an example card, and the first request is stopped where it runs */
{
  const stopTask = brain.stopTask.bind(brain), press = inbox.press.bind(inbox);
  brain.stopTask = (id) => isExample(id) ? closeBox(id) : id.startsWith("first-run-") ? firstRunTalk.cancel() : stopTask(id);
  inbox.press = (id) => {
    const m = new RegExp(`^inbox:(now|show|tell|skip):${firstRunCard.EXAMPLE_ROW}-(coder|designer)$`).exec(id);
    if (!m) return press(id);
    const role = m[2] === "coder" ? "Coder" : "Designer";
    const after = firstRunButtons.pressCard(m[1] as "now" | "show" | "tell" | "skip", role, { deps: firstRunDeps(), quiet: quietFirstRun });
    if (after === null) return false;
    const r = roles.get(`example-${m[2]}`);
    if (after) { heardExamples.set(role, after); if (r) { heardExample(r); pushRoles(); } }
    return true;
  };
}
/** Closing a box = "I won't do it" (2026-12-07, reason: so that things the user said they would not do can be closed). The box's ✕ and the main session's
 *  question tool close follow the same path. It is removed from the box, the reports in the inbox, held-back words and open questions (this is not approval), and if it is working, it is stopped.
 *  Records remain, and the tab where the application was being filled in is not closed. */
const closedPrefills = new Set<string>();
function closeBox(id: string): boolean {
  const r = roles.get(id);
  if (!r) return false;
  if (isExample(id)) { roles.delete(id); pushRoles(); return true; }
  brain.dismiss(id, r.title);
  inbox.close(id);
  held = held.filter((h) => h.by !== id && h.task !== id);
  qfloor.answered(id);
  unpark(id);
  if (offers.delete(id)) pushOffers();
  if (id.startsWith("prefill:")) closedPrefills.add(id); // A process running separately: only clear the box
  roles.delete(id);
  pushRoles();
  emit({ type: "role_dismiss", task: id, role: r.role, pack: r.pack, title: r.title, was: r.state } as any);
  return true;
}
qfloor.own("box", (_a, q) => (closeBox(q.id) ? "그 상자를 닫았어. 그 일은 하지 않기로 한 거야: 이어서 하지 마." : false));
type Offer = { task: string; label: string; role: string };
const offers = new Map<string, Offer>();
/** The first run's choices on the card (src/first-run-buttons.ts): while there are any, they are the card's buttons */
let firstRunChoices: Offer[] = [];
function pushOffers() { const l = firstRunChoices.length ? firstRunChoices : [...offers.values()].slice(-3); uiPatch({ offers: l.length ? l : null } as any); }
function pushRoles() {
  const list = [...roles.values()].map((r) => ({ ...r, steps: shownSteps(r.steps) }));
  uiPatch({ roles: list.length ? list : null } as any);
  saveBoxes(BOXES, list.filter((r) => !isExample(r.id))); // The same boxes in the same order even after a restart (src/box-store.ts)
}
process.on("exit", () => saveBoxes(BOXES, [...roles.values()].filter((r) => !isExample(r.id)).map((r) => ({ ...r, steps: shownSteps(r.steps) }))));
// On restart: the boxes from before shutdown (questions, finished boxes, pending reports) in the same order. Roles that were working are brought up in new boxes by the resume step
// Waiting time stays as it was before shutdown (2026-12-09: it was overwritten with 'now' at every startup, so the 30-minute cleanup counted from 0 again). Old cards with no time of asking use
// the time that work ended (src/settled.ts)
{
  const ended = new Map<string, number>();
  try { for (const t of taskLog.latest()) ended.set(t.id, Date.parse(t.at) || 0); } catch {}
  for (const b of keptBoxes) {
    const r = b as unknown as RoleBox;
    roles.set(b.id, { ...r, since: r.since ?? Date.now(), ...(r.state === "ask" && !r.askedAt && ended.get(b.id) ? { askedAt: ended.get(b.id) } : {}) });
  }
}
syncUnheard(); // On restart: boxes for the inherited unheard reports
pushParked();
// What was already handled before shutdown does not come up again (src/settled.ts): after fixing the pending reports to their current state and grouping them into threads, close the questions that were handed on
// and past restart questions (cards for closed questions are cleared by ask_state)
try { inbox.refresh(); brain.settleKnown(settleFacts()); } catch (e: any) { console.log(`(cleanup after restart failed: ${e.message})`); }
/** Questions unanswered for a long time go to the archive. Only those with a record of delegated work: the Command Center must be able to show it before it is taken out of the box */
function tidy(now = Date.now()) {
  const old = [...roles.values()].filter((r) => !isExample(r.id) && due(r, now) && !held.some((h) => h.by === r.id));
  if (old.length) {
    const kept = new Set(taskLog.latest().filter((t) => t.status === "done").map((t) => t.id));
    let moved = false;
    for (const r of old) {
      if (!kept.has(r.id)) continue;
      try { boardNote(memory.AIDE_HOME(), { kind: "park", task: r.id, askedAt: r.askedAt, ask: { question: r.reply || r.title, context: r.context ?? "", yes: r.yes ?? "", no: r.no ?? "" } }); } catch { continue; }
      archive.add({ id: r.id, who: `${r.pack} ${r.role}`, title: r.title, question: r.reply, at: r.askedAt ?? now });
      qfloor.answered(r.id);
      roles.delete(r.id); moved = true;
    }
    if (moved) { pushRoles(); pushParked(); }
  }
  if (!archive.items.length) return;
  // What was skipped from the Command Center is removed from the archive too
  const seen = new Map<string, number>();
  for (const n of readNotes(memory.AIDE_HOME()) as any[]) if (n.kind === "seen") seen.set(n.task, Date.parse(n.at) || 0);
  for (const p of [...archive.items]) if ((seen.get(p.id) ?? 0) > p.at) unpark(p.id);
}
setInterval(() => { try { tidy(); } catch (e: any) { console.log(`(box cleanup failed: ${e.message})`); } }, 5000).unref();

// Morning cleanup: when things go quiet after the first utterance of the day, ask all at once about questions unanswered for more than a day
function morning() {
  if (!spokeToday || floor || inTurn > 0 || isSpeaking() || held.length || explaining() || qfloor.open() || inbox.waiting().length) return;
  spokeToday = false;
  const old = archive.morning();
  if (!old.length) return;
  closing = old.map((p) => p.id);
  const ko = !(process.env.VS_LOCALE ?? "ko").startsWith("en");
  const q = ko ? `하루 넘게 답이 없는 물음이 ${old.length}개 있어요. 닫을까요?` : `${old.length} questions have waited more than a day. Close them?`;
  qfloor.asked({ id: "cleanup", kind: "cleanup", text: q, by: "aide:cleanup", holdMs: qfloor.MAIN_HOLD_MS });
  say(q, false, "aide:cleanup");
}
qfloor.own("cleanup", (a) => {
  if (a !== "yes") return L("보관함의 물음은 커맨드 센터의 확인 필요에 그대로 뒀어.", "The old questions stay under Needs review in Command Center.");
  const ids = closing; closing = [];
  for (const id of ids) {
    brain.dismiss(id, archive.get(id)?.title);
    inbox.close(id);
    try { boardNote(memory.AIDE_HOME(), { kind: "seen", task: id, how: "cleanup" }); } catch {}
    unpark(id);
  }
  return L(`${ids.length}개를 닫았어. 기록에는 남아 있어.`, `Closed ${ids.length}. They are still in the record.`);
});
// Claude login has expired (src/login.ts): the code detects it and asks. On "yes", open the login screen, and once it succeeds, reopen the main session and dictation
const claudeEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CLAUDE_"))) as Record<string, string>;
const login = new Login({
  status: () => new Promise((done) => {
    let out = "";
    try {
      const p = spawn(CLAUDE_BIN, ["auth", "status", "--json"], { stdio: ["ignore", "pipe", "ignore"], env: claudeEnv() });
      const t = setTimeout(() => { try { p.kill(); } catch {} }, 15_000);
      p.stdout!.on("data", (d) => { out += String(d); });
      p.on("error", () => { clearTimeout(t); done(null); });
      p.on("exit", () => { clearTimeout(t); try { const v = JSON.parse(out.slice(out.indexOf("{"))).loggedIn; done(typeof v === "boolean" ? v : null); } catch { done(null); } });
    } catch { done(null); }
  }),
  open: () => {
    // Aide opens the login screen itself: under launchd, the browser that claude opened on its own did not appear (2026-12-10).
    // claude passes the address to the program named in BROWSER: receive that address as a file and open it here
    const dir = resolve(memory.AIDE_HOME(), "work", "login"), sh = resolve(dir, "browser.sh"), urlFile = resolve(dir, "url");
    mkdirSync(dir, { recursive: true }); try { rmSync(urlFile, { force: true }); } catch {}
    writeFileSync(sh, `#!/bin/sh\nprintf '%s' "$1" > '${urlFile}.tmp' && mv '${urlFile}.tmp' '${urlFile}'\n`, { mode: 0o755 });
    const p = spawn(CLAUDE_BIN, ["auth", "login"], { stdio: ["ignore", "pipe", "pipe"], env: { ...claudeEnv(), BROWSER: sh } });
    const watch = setInterval(() => {
      let url = ""; try { url = readFileSync(urlFile, "utf8").trim(); } catch {}
      if (!/^https:\/\//.test(url)) return;
      clearInterval(watch); try { rmSync(urlFile, { force: true }); } catch {}
      console.log("  (Opened the login screen in the browser)");
      // Open with the default browser. When two Chromes were running (the user's and the Aide-only one), macOS sent it to the unresponsive one and it failed (-1712):
      // in that case, pass the address to the Chrome executable (the user's Chrome, running with the default profile, receives it and opens it in a new tab)
      const o = spawnSync("/usr/bin/open", [url], { encoding: "utf8", timeout: 10_000 });
      if (o.status === 0) return;
      console.log(`  (Failed to open in the default browser ${o.status}: ${String(o.stderr).trim().slice(0, 120)})`);
      const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
      if (existsSync(chrome)) { const c = spawn(chrome, [url], { stdio: "ignore", detached: true }); c.on("exit", (code) => {
        console.log(`  (Passed to the user's Chrome: ${code})`);
        // Bring that Chrome to the front: the one that is not the dedicated Chrome (--user-data-dir)
        const pid = spawnSync("/bin/sh", ["-c", "ps -axo pid=,command= | grep '[G]oogle Chrome.app/Contents/MacOS/Google Chrome' | grep -v -- '--user-data-dir' | grep -v -- '--type=' | awk '{print $1}' | head -1"], { encoding: "utf8" }).stdout.trim();
        if (/^\d+$/.test(pid)) spawnSync("/usr/bin/osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`], { timeout: 5000 });
      }); c.unref(); }
    }, 200);
    p.on("exit", () => clearInterval(watch));
    const seen = (d: unknown) => { const t = String(d).replace(/https?:\/\/\S+/g, (u) => u.split("?")[0] + "?…").trim(); if (t) console.log(`  (Login command: ${t.slice(0, 300)})`); };
    p.stdout!.on("data", seen); p.stderr!.on("data", seen);
    p.on("exit", (c, sig) => console.log(`  (Login command ended: ${c ?? sig})`));
    const done = new Promise<void>((r) => { p.on("exit", () => r()); p.on("error", () => r()); });
    return { done, stop: () => { try { p.kill(); } catch {} } };
  },
  ask: (q) => { qfloor.asked({ id: "login", kind: "login", text: q, by: LOGIN_BY }); say(q, false, LOGIN_BY); },
  speak: (t) => say(t, false, LOGIN_BY),
  reopen: async () => { await brain.reopenMain(); ccVoice?.restart(); },
  chip: (t) => act(t, { icon: "sf:person.badge.key" }),
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
  log: (l) => console.log(l),
});
qfloor.own("login", (a) => login.answer(a === "yes"));
brain.onFailed = (why) => login.failed(why);
process.on("exit", () => login.stop());
// Prefills running in Aide's own Chrome (src/prefill.ts) are separate processes: each writes its state to
// <AIDE_HOME>/work/prefill/jobs/<job>.json, and gets a role box here like a role Aide started. A blocked one (sign-in,
// fields left for the user) shows as "fail" with what it needs; it waits in Command Center's Job Apply until the user has
// time. A finished one stays for a minute.
import("node:fs").then(({ readdirSync, readFileSync }) => {
  const dir = resolve(memory.AIDE_HOME(), "work", "prefill", "jobs");
  let last = "";
  const told = new Set<string>(); // blocked states already said aloud (job@at)
  setInterval(() => {
    let files: string[] = []; try { files = readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return; }
    const now = Date.now(), seen = new Set<string>();
    for (const f of files) {
      let j: any; try { j = JSON.parse(readFileSync(resolve(dir, f), "utf8")); } catch { continue; }
      const id = `prefill:${j.job}`;
      // A blocked fill waits up to 15 minutes for the user (prefill.ts waitSignIn), so its box stays that long. It went away
      // after a minute and Aide looked switched off while the sign-in page waited (2026-12-01).
      const keep = j.state === "run" ? Infinity : j.state === "blocked" ? 16 * 60_000 : 60_000;
      if (!j.job || closedPrefills.has(id) || now - Number(j.at ?? 0) > keep) continue;
      seen.add(id);
      const step = { kind: "action", title: String(j.text ?? ""), details: [] as string[] } as any;
      roles.set(id, { id, pack: "JobSearch", role: "Application Writer", title: String(j.title ?? "").slice(0, 60), state: j.state === "run" ? "run" : j.state === "done" ? "done" : "fail",
        steps: [{ ...step, id: "prefill", count: 1, state: j.state === "run" ? "run" : "done" }], reply: String(j.need ?? ""), gather: false,
        open: j.open && j.tab ? String(j.open) : undefined }); // a button in the box: brings the tab up (/api/role/open)
      // What the user has to do (sign in…) is said aloud once, not left for them to find in the box
      const mark = `${j.job}@${j.at}`;
      if (j.state === "blocked" && j.need && !told.has(mark) && now - Number(j.at ?? 0) < 60_000) { told.add(mark); say(String(j.need), false, id); }
    }
    for (const id of [...roles.keys()]) if (id.startsWith("prefill:") && !seen.has(id)) roles.delete(id);
    const mark = JSON.stringify([...roles.entries()].filter(([k]) => k.startsWith("prefill:")));
    if (mark !== last) { last = mark; pushRoles(); }
  }, 3000);
}).catch(() => {});
/** a card's lines: the last 30, and every memory line (brought in at the start, it must not fall off a long job's list) */
function shownSteps(steps: Activity[]) { return steps.filter((x, i) => i >= steps.length - 30 || x.kind === "memory" || x.icon === "sf:brain"); }
function addRoleStep(r: RoleBox, d: Omit<Activity, "id" | "count" | "state">, state: "run" | "done" = "run") {
  r.steps = r.steps.map((x) => (x.state === "run" ? { ...x, state: "done" as const } : x));
  const id = `${d.kind}|${d.title}`;
  const same = r.steps.find((x) => x.id === id);
  if (same) { same.count += 1; same.state = state; for (const t of d.details) if (t && !same.details.includes(t)) same.details.push(t); same.details = same.details.slice(-8); }
  else r.steps.push({ ...d, id, count: 1, details: d.details.filter(Boolean), state });
  pushRoles();
}
/** The project picked at the end of the first run, on Aide's card once the run is over ("": no run has ended just now) */
const currentProject = () => { if (firstRunCard.step()) return null; const c = projectState().current; return c ? projectOf(c)?.name ?? null : null; };
/** The card at a place of the first run (src/first-run-card.ts): the row that says what Aide does now, the Why line, the project
 *  tab, the key hint (the keyboard, at the first ask) and the played role cards. "": the first run is over. */
/** the black fish step: "What Aide saw" stays open there, and goes when the step is left */
let showingSaw = false;
function dressFirstRun(key: string) {
  const saw = key === "see/fish" || key === "see/sodo";
  if (saw !== showingSaw) {
    showingSaw = saw;
    if (!saw) shots = [];
    uiPatch({ shotKeep: saw || null, ...(saw ? {} : { shot: null, shots: null }) } as any);
  }
  const look = firstRunCard.lookOf(key), was = JSON.stringify([...roles.values()].filter((r) => isExample(r.id)));
  firstRunLeads = firstRunTalk.leading();
  activity = activity.filter((x) => x.id !== "first-run" && (x.kind !== "memory" || key === "name/hi"));
  if (["see/", "project/", "project/programs", "change/", "start/pick"].includes(key)) { heard = ""; shots = []; uiPatch({ shot: null, shots: null } as any); } // a new part: the last words and picture go
  if (look) activity.unshift({ id: "first-run", kind: "action", icon: `sf:${look.icon}`, title: look.title, count: 1, details: [], state: look.over ? "done" : "run" });
  for (const id of [...roles.keys()]) if (isExample(id)) roles.delete(id);
  for (const c of firstRunCard.exampleCards(key).reverse()) { const r = { ...c, since: Date.now() }; heardExample(r); roles.set(c.id, r); }
  uiPatch({ activity: activity.length ? activity : null, turnAt, why: look?.why ?? null, keyhint: look?.hint ?? null,
    ...(key === "start/job" || key === "start/end" ? {} : { pack: look?.pack ?? currentProject() }) } as any); // at the job the tab is the user's own project
  if (was !== JSON.stringify([...roles.values()].filter((r) => isExample(r.id)))) pushRoles();
}
/** The card of the user's first request (src/first-run-talk.ts doTask), the same as any role's: in Aide's box and, by its line
 *  in tasks.jsonl, on the work board under its own project */
const firstLines = new Map<string, taskLog.Task>();
const noteJob = (t: taskLog.Task) => { try { taskLog.record(t); } catch (e: any) { console.log(`  (first request: no task line: ${e?.message ?? e})`); } };
const firstJob: firstRunTalk.Deps["job"] = {
  start: (j) => {
    let pack = j.pack;
    if (!j.known) try { pack = ownProject(j.cwd)?.name ?? pack; } catch {} // a new folder becomes a project now, so the board has a tab for it
    const t: taskLog.Task = { id: j.id, at: new Date().toISOString(), status: "running", pack, role: j.role, model: j.model, goal: j.asked.slice(0, 120), words: j.asked, cwd: j.cwd, session_file: "", resume: "", runner: "project", aide: process.pid };
    firstLines.set(j.id, t); noteJob(t);
    emit({ type: "role", text: `${j.pack} · ${j.role}`, pack: j.pack, role: j.role, model: j.model, task: j.id, title: j.title, gather: false } as any);
  },
  chat: (j, session) => { const t = firstLines.get(j.id); if (!t) return;
    Object.assign(t, { session, session_file: taskLog.sessionFile(j.cwd, session), resume: `cd "${j.cwd}" && claude --resume ${session}` }); noteJob(t); },
  tool: (j, name, input) => { const label = jobRow(name, input); emit({ type: "tool", tool: name, args: input, text: `${j.role}: ${label}`, role: j.role, task: j.id, label } as any); },
  end: (j, o) => {
    const t = firstLines.get(j.id); firstLines.delete(j.id);
    if (t) noteJob({ ...t, status: o.ok ? "done" : "failed", ms: Date.now() - Date.parse(t.at), summary: (o.ok ? o.text || "It's done." : o.stopped ? "Stopped by the user." : "Stopped before the end.").slice(0, 4000), ...(o.look ? { look: true } : {}),
      ...(o.session ? { session: o.session, session_file: taskLog.sessionFile(j.cwd, o.session), resume: `cd "${j.cwd}" && claude --resume ${o.session}` } : {}) });
    emit({ type: "role_end", task: j.id, status: o.ok ? "completed" : o.stopped ? "stopped" : "failed", asks: false } as any);
  },
};
function settleActivity() {
  if (!activity.some((x) => x.state === "run" && x.kind !== "action")) return;
  activity = activity.map((x) => (x.kind === "action" ? x : { ...x, state: "done" as const }));
  uiPatch({ activity, turnAt } as any);
}
bus.on("event", (e: any) => {
  if (e.type === "shortcut") shortcuts.onEvent(e);
  if (e.type === "turn") {
    spokeToday = true;
    // New utterance: clear the previous activity, pack and hat (they are decided again during this utterance)
    activity = []; turnAt = e.at ?? Date.now(); spokenSoFar = []; queued = []; queuedBy = []; delete extra.said; delete extra.sayTo; delete extra.sayBy; delete extra.reading; delete extra.sayMs; delete extra.sayAt; shots = [];
    // Finished role boxes are cleared when new words come in (roles still working remain)
    // However, an application box with "Open to view" stays until the user has looked (once sent, the button goes away and it is cleared at the utterance after that)
    // Boxes waiting for an answer (ended with a question) also remain: when the answer arrives and the role works again, it becomes run
    // Boxes with an unheard report in the inbox (unheard) also remain: it is not finished work until the report is heard
    for (const [id, r] of roles) if (r.state !== "run" && r.state !== "ask" && !r.open && !r.unheard && !isExample(id) && !held.some((h) => h.by === id)) roles.delete(id); // A box with held-back words stays until those words are spoken
    pushRoles(); engine = { model: modelName(FRONT), cu: false };
    uiPatch({ activity: null, pack: null, role: null, ask: null, turnAt, shots: null, shot: null, engine } as any);
    if (undoChip) { upsertAction(undoChip, "action"); undoChip = null; }
  }
  // Chips that finished late in the background (skill judgment etc.) are not put in the box if that utterance has passed (they remain in the log)
  // A role's start chip is replaced by that role's box
  if (e.type === "action" && !(e.turn && e.turn !== turnAt) && !String(e.id ?? "").startsWith("role-")) upsertAction(e, "action");
  if (e.type === "role" && e.task) {
    const r = roles.get(e.task);
    const model = e.model ? modelName(e.model) : undefined;
    unpark(String(e.task));
    if (r) { r.state = "run"; r.title = e.title || r.title; r.gather = !!e.gather; r.reply = ""; r.asks = false; r.model = model ?? r.model;
      r.context = r.body = r.yes = r.no = undefined; r.listening = r.skipped = r.stale = false; r.takenBy = undefined; } // answer remains: the "Answer: yes" on top of the box that continues working
    else roles.set(e.task, { id: e.task, pack: e.pack ?? "", role: e.role ?? "Aide", title: e.title ?? "", state: "run", steps: [], reply: "", gather: !!e.gather, model });
    pushRoles(); // Even when a role starts working, leave Aide's state (listening or resting) as it is: the work shows in the role box
  }
  // a role that speaks gets its box text from caption() (see say); role_words is for roles that only write
  // (role_words: no longer shown, 2026-12-05: a role's box carries no words)
  // A button on Aide's own answer (the knowledge map). An empty string removes it. A role's answer button is in that role's box.
  if (e.type === "offer" && e.task) {
    offers.delete(String(e.task));
    if (e.label) offers.set(String(e.task), { task: String(e.task), label: String(e.label), role: String(e.role ?? "") });
    pushOffers();
  }
  // A button on the box of the Writer that has finished filling in an application (open and view). An empty string removes the button (when it works again or the application has been sent)
  if (e.type === "role_open" && e.task) { const r = roles.get(e.task); if (r) { r.open = String(e.open ?? "") || undefined; pushRoles(); } }
  if (e.type === "role_end" && e.task) {
    const r = roles.get(e.task);
    // A role that ended with a question: not "done" but "waiting for an answer" (the question shows in its box). Once it gets the answer and continues working, it is run again
    if (r) { r.asks = !!e.asks; r.state = e.status !== "completed" ? "fail" : e.asks ? "ask" : "done"; r.reply = e.asks ? String(e.ask ?? "") : r.reply; r.steps = r.steps.map((x) => ({ ...x, state: x.state === "run" ? "done" : x.state }));
      r.context = e.asks ? String(e.context ?? "") : undefined; r.body = e.asks ? String(e.body ?? "") : undefined; r.yes = e.asks ? String(e.yes ?? "") : undefined; r.no = e.asks ? String(e.no ?? "") : undefined; r.answer = undefined; r.askedAt = e.asks ? Date.now() : undefined; pushRoles(); }
  }
  // State of an open question (cc/main.ts): listening → answered (the same role continues · another role takes it) · skipped · past session
  if (e.type === "ask_state" && e.task) {
    const r = roles.get(e.task);
    if (r) {
      const answer = String(e.answer ?? "") || undefined;
      r.listening = e.state === "listening";
      if (e.state === "open" || e.state === "listening") r.answer = undefined;
      if (e.state === "pending") r.answer = answer;
      if (e.state === "stale") r.stale = true;
      if (e.state === "same") { r.answer = answer; r.asks = false; }
      if (e.state === "handed" || e.state === "skipped") {
        r.state = "done"; r.asks = false; r.stale = false; r.answer = answer; r.skipped = e.state === "skipped";
        r.takenBy = e.state === "handed" && Array.isArray(e.by) ? e.by.map(String) : undefined;
      }
      pushRoles();
    }
    // If the report of the answered work is still in the queue, do not ask further
    if ((e.state === "same" || e.state === "handed" || e.state === "skipped") && e.answer) inbox.drop(String(e.task));
    // The card of a question that was answered, skipped or replaced is closed right away (for "same", where the same role continues, that card does the work)
    if (e.state === "same" || e.state === "handed" || e.state === "skipped") unpark(String(e.task));
    const closed = roles.get(String(e.task));
    if (closed && (e.state === "handed" || e.state === "skipped") && gone(closed)) { roles.delete(closed.id); pushRoles(); }
  }
  // The code saw that the work is finished (the user sent that application, cc/main.ts watchSent): that report drops out of the pending list by itself (questions stay)
  if (e.type === "work_done" && e.task) inbox.settled(String(e.task), String(e.why ?? ""));
  if (e.type === "work_done" && e.task) { // The card of a sent application is a thing of the past
    const r = roles.get(String(e.task));
    if (r && r.state !== "ask") { r.open = undefined; if (gone(r)) { roles.delete(r.id); pushRoles(); } }
  }
  // A click on the screen (desktop_click): move the black cursor to that spot (Aide.app draws it)
  if (e.type === "pointer") uiPatch({ pointer: { x: e.x, y: e.y, at: e.at } } as any);
  if (e.type === "ladder") {
    engine = { model: modelName(e.model), cu: !!e.cu };
    uiPatch({ engine } as any);
    upsertAction({ id: `ladder-${e.model}-${e.cu}`, text: String(e.text ?? ""), state: "done", icon: e.cu ? "sf:cursorarrow.rays" : "sf:arrow.up.circle.fill",
      details: [`${modelName(e.model)}${e.cu ? " · computer use" : ""}`] }, "ladder");
  }
  // A role's model shows in that role's box (2026-12-05): the badge on the Aide box stays the main's model
  // When Aide asks about an application field: choices appear as a list; if there are none, the input field shows that field's name
  if (e.type === "ask") uiPatch({ list: e.items?.length ? { title: e.title, items: e.items } : null, ask: { field: e.title } } as any);
  // The pack tab goes on the Aide box (it works inside that pack). Hats are worn separately on each role box: the Aide box keeps the Aide hat
  if (e.type === "role") uiPatch({ pack: e.pack ?? null, role: e.task ? null : e.role ?? null });
  if (e.type === "memory") {
    // Memory: one line for the source; expanding it shows all the notes the judgment was based on (editable right there). A memory with no list of notes (such as a saved one) is one line of body text.
    const notes: Note[] | undefined = Array.isArray(e.notes) ? e.notes : undefined;
    const details = notes ? [] : Array.isArray(e.details) && e.details.length ? e.details.map(String) : e.title && e.title !== e.text ? [String(e.text ?? "")] : [];
    addActivity({ kind: "memory", icon: "sf:brain", title: e.title ?? e.text, count: e.count ?? 1, details, notes, link: e.link }, "done");
  }
  // The screen Aide saw: what was captured each time the user spoke, and what the tool (look) captured again. It shows small at the bottom right of the card.
  if ((e.type === "shot" || e.type === "result") && e.shot) {
    const p = shotPath(String(e.shot));
    if (!shots.includes(p)) shots = [...shots, p].slice(-8);
    uiPatch({ shot: p, shots } as any);
  }
  if (e.type === "tool") {
    const r = e.task ? roles.get(e.task) : undefined;
    if (r) addRoleStep(r, describeTool(e), e.done ? "done" : "run"); // A tool used by a role goes in that role's box (Aide's state is not changed)
    else if (!movesAide(e)) addActivity(describeTool(e), "done"); // A line that has already ended (brought-in memory), or a tool of a role whose owner was not found (src/cc/role-owner.ts): Aide's state is not changed
    else { addActivity(describeTool(e), "run"); ui(lastMode === "speaking" ? "speaking" : "thinking"); }
  }
  if (e.type === "result" || e.type === "think") {
    tool = "";
    settleActivity();
    if (!isSpeaking()) ui("thinking");
  }
  if (e.type === "done" || e.type === "stopped" || e.type === "error") settleActivity();
  // If a role ended without saying anything (failed, stopped), go back to resting here
  if (e.type === "done" && lastMode === "thinking" && !stillWorking() && !isSpeaking()) ui("idle");
  if (e.type === "stopped") ui("idle", L("멈췄어요.", "Stopped."));
});

// Words like "멈춰" (stop), "그만" (enough) or "stop" only stop things (src/stop-words.ts, D100): a bare "stop" stops only what Aide was doing in the foreground;
// roles are included only when the user names them, as in "stop the coders" or "다 멈춰" (stop everything), or answers "네" (yes) to "Should I stop the coder in the background too?"
const runningRoles = () => [...roles.values()].filter((r) => r.state === "run" && !isExample(r.id)).length;
qfloor.own("stoproles", (a) => {
  if (a !== "yes") return L("뒤에서 일하는 역할은 그대로 둬.", "The roles at work go on.");
  stopAll({ roles: true });
  return L("뒤에서 일하던 역할도 멈췄어.", "The roles at work are stopped too.");
});

let busy = false;
/** One utterance from the user. While it is being handled (up to the reply), it is the user's turn, so what roles say is held back. A new utterance has arrived, so Aide's reply to the previous one (the held one) is discarded. */
async function handle(text: string, o: { plain?: boolean; note?: string; typed?: boolean; alt?: string } = {}) {
  if (!text.trim()) return;
  // Words spoken during a restart are kept without opening a turn (D73). "멈춰" (stop) acts right away: it stops the restart
  if (restarter.holding() && !stopKind(text)) {
    holdWords(text);
    brain.dropPressShot();
    releaseFloor();
    heard = text;
    setMode("idle");
    ui("idle", (process.env.VS_LOCALE ?? "ko").startsWith("en") ? "Got it. I'll handle it after the restart." : "받아 뒀어요. 켜진 뒤에 처리할게요.");
    console.log(`  (Restarting, so holding on to this: ${text})`);
    return;
  }
  // the user wrote in Korean: only then may the reply be Korean (src/en-guard.mjs). In English, a Korean name or word inside an
  // English sentence is not that ("I'm 태그", dictation's writing of a name, turned the voice Korean), nor is anything in the walk
  if (!text.startsWith("[")) koreanAsked = /[가-힣]/.test(text) && (!isEn() || (!firstRunTalk.leading() && (text.match(/[가-힣]/g)?.length ?? 0) > (text.match(/[A-Za-z]/g)?.length ?? 0))); // Button messages such as "[답] …" ([answer] …) do not count
  held = held.filter((h) => !h.stale);
  // A new utterance arrived before the chosen report was spoken: put it back at the front of the queue so it does not come out tacked onto the new reply
  for (const h of held.filter((h) => h.direct && h.by === REPORT_BY).reverse()) inbox.putBack(h.text);
  held = held.filter((h) => !(h.direct && h.by === REPORT_BY));
  inTurn++;
  try { await handleTurn(text, o); } finally { inTurn--; releaseFloor(); }
}
async function handleTurn(text: string, o: { plain?: boolean; note?: string; typed?: boolean; alt?: string } = {}) {
  // "이건 아니야" (not this) right after a shortcut is the undo, not new words for the main; other words take the mark away
  if (!o.plain && (await shortcuts.heard(text))) return void releaseFloor();
  if (o.plain) shortcuts.mark(null);
  // what these words continue: a fresh start (✕ on the chip) or a sentence that trails off is told to the main with them
  const cnote = o.plain ? undefined : continuity.take(text);
  if (cnote) o = { ...o, note: [o.note, cnote].filter(Boolean).join("\n") };
  revokeSendYes(); // the user said something new: an unused yes to sending is taken back (cc/main.ts records the next one)
  const sk = stopKind(text);
  if (sk) {
    held = []; // "멈춰" (stop) also drops the held-back speech
    releaseFloor();
    if (sk === "roles") { stopAll({ roles: true }); return; } // "stop the coders", "다 멈춰" (stop everything): includes the roles working in the background
    stopAll({ roles: false, restart: true }); // A bare "stop": only speech, skills, looking around and the main's turn. Role cards keep running (D100)
    const n = runningRoles();
    if (n && !qfloor.open()) {
      const ko = !(process.env.VS_LOCALE ?? "ko").startsWith("en");
      const q = ko ? `멈췄어요. 뒤에서 일하는 역할 ${n}개도 멈출까요?` : `Stopped. Also stop the ${n} background ${n === 1 ? "coder" : "coders"}?`;
      qfloor.asked({ id: `stoproles-${Date.now()}`, kind: "stoproles", text: q, by: "aide:stop", holdMs: qfloor.MAIN_HOLD_MS });
      say(q, false, "aide:stop");
    }
    return;
  }
  // A bare "네" (yes) / "아니요" (no) to what the inbox or resume asked: handled right away without the model, by the same path as the button (shown as a shortcut). The main receives other words
  // together with a note of the last question (src/floor.ts note, cc/main.ts)
  const fq = o.plain ? null : qfloor.current();
  // These words may answer another open question: a yes to it must not also leave a send (or connect) question waiting
  if (fq && !(fq as { stale?: boolean }).stale) { firstRunTalk.dropSend(); }
  const took = o.plain ? null : qfloor.reply(text);
  if (took && fq) {
    releaseFloor();
    if (isSpeaking()) stopSpeaking();
    emit({ type: "turn", text }); emit({ type: "heard", text });
    const ko = !(process.env.VS_LOCALE ?? "ko").startsWith("en");
    // No undo chip on "Open a new one?": a closed conversation is not resumed again. Instead, answer in one sentence
    if (fq.kind === "fresh") say(qfloor.bare(text) === "yes" ? (ko ? "네, 다음 말부터 새 대화예요." : "Okay, your next words start a new conversation.") : (ko ? "네, 이대로 이어 갈게요." : "Okay, we carry on here."));
    else shortcuts.mark({ route: fq.kind, text, label: took.took });
    if (fq.kind === "inbox" && qfloor.bare(text) === "no") say(ko ? "네, 상자에 남겨 둘게요." : "Okay, it stays in the box.");
    noteCode(`User's answer: "${text}" → handled by code (${fq.text}): ${took.took}`);
    emit({ type: "done", text: `${fq.kind}: ${took.took}` });
    return;
  }
  // Barge-in: when new words (voice or text) arrive during thinking or working, cut off the current work and speech and take the new words
  // (design: pressing Command again stops the speech and listens to the new words). Roles working in the background continue; only the main's turn
  // is cut off. If the main does not stop within 1.5 seconds, the main is relaunched (cc/main.ts interrupt). The new words are not discarded.
  if (busy) {
    console.log("(Barge-in: stopping the current speech and turn to take the new request)");
    cancelReplay();
    if (extra.hold) uiPatch({ hold: null });
    stopSpeaking();
    await brain.interrupt();
    for (let i = 0; busy && i < 100; i++) await new Promise((r) => setTimeout(r, 100));
    if (busy) return console.log("(Still stopping. Please say it again)");
  }
  if (isSpeaking()) stopSpeaking();
  recorder.note(text); // While recording, also log the words heard (the words that turn it on and off are left out)
  busy = true;
  thinking = true;
  heard = text;
  partial = "";
  releaseFloor();
  ui("thinking", "");
  console.log(`User: ${text}`);
  const t0 = Date.now();
  try {
    skillReply = [];
    if (extra.steps) uiPatch({ steps: null }); // Clear away past work steps when new words arrive
    // First run (src/first-run-talk.ts): while the welcome page is on, its two paths take the words (a task, the answer to
    // a task's question, "where were we?"). On a home where the first run is over this is null at once and nothing changes.
    // The work runs on without holding the turn: the user can talk (to the normal Aide) or say stop while it runs.
    const fr = o.plain ? null : firstRunTalk.heard(text, { ...firstRunDeps(), typed: o.typed, alt: o.alt, see: () => brain.snap().then((s) => s?.png ?? null) });
    if (fr) {
      emit({ type: "turn", text });
      emit({ type: "heard", text });
      void fr.catch((e) => console.log(`  (first run: ${e?.message ?? e})`)).finally(() => { if (!isSpeaking() && lastMode === "thinking" && !busy) ui("idle"); emit({ type: "done", text: "Done", ms: Date.now() - t0 }); });
      return;
    }
    const m = o.plain ? null : skills.match(text);
    if (!m && extra.hold) uiPatch({ hold: null }); // If the words are not the awaited answer, do not keep holding the box
    if (m) {
      void brain.snap();
      emit({ type: "turn", text });
      emit({ type: "heard", text });
      emit({ type: "tool", tool: "skill", text: `Skill ${m}` });
      const saved = m.startsWith("replay:") ? replayMatch(text)?.name : undefined; // a recorded skill: its own name
      shortcuts.mark({ route: "skill", text, label: skillLabel(m.split(":")[0], !(process.env.VS_LOCALE ?? "ko").startsWith("en"), saved) });
      let failed: any = null;
      try { await skills.handle(text); } catch (e) { failed = e; }
      if (!failed) {
        brain.note(text, skillReply.join(" "));
        emit({ type: "done", text: `Skill ${m} · 0 AI calls`, ms: Date.now() - t0 });
        return;
      }
      // a skill that failed must not swallow the request: the main session gets the words instead
      emit({ type: "error", text: `Skill ${m}: ${failed?.message ?? failed}` });
      shortcuts.mark(null);
      const ct = takeCodeTalk();
      await brain.turn(text, ct ? { note: ct } : undefined);
      return;
    }
    if (extra.list) uiPatch({ list: null }); // If no skill took the words, clear away the previous list (e.g. picking music)
    // What the code said in the meantime and the answers it got (noteCode above): attached only to words going to the main (if the code took the words, they pile up until the next turn)
    const ctalk = [takeCodeTalk(), o.plain ? "" : projectPicked()].filter(Boolean).join("\n");
    if (ctalk) o = { ...o, note: [ctalk, o.note].filter(Boolean).join("\n") };
    await brain.turn(text, o.plain || o.note ? { plain: o.plain, note: o.note } : undefined);
  } catch (err: any) {
    console.log(`  (Error: ${err.message})`);
    emit({ type: "error", text: err.message });
    say(/^ko/i.test(String(process.env.VS_LOCALE ?? (settings() as any).locale ?? "")) ? `문제가 생겼어요. ${err.message.slice(0, 80)}` : "Sorry, something went wrong there.");
  } finally {
    busy = false;
    thinking = false;
    if (!isSpeaking() && !firstRunTalk.thinkingNow()) ui("idle"); // Even while a delegated role works in the background, Aide stays ready to take the next words
    console.log(`  (${Date.now() - t0}ms)\n`);
  }
}

if (process.argv.includes("--text")) {
  const rl = createInterface({ input: process.stdin });
  console.log("Type what you want to say. (Ctrl-D to quit)");
  for await (const line of rl) await handle(line);
  process.exit(0);
}

// Voice mode: launch the fn helper app, and follow and read the event file the helper writes.
const APP = resolve(process.env.HOME ?? "", "Applications/Aide.app");
if (!existsSync(APP)) {
  console.error("The helper app is missing. Run this first: helper/build-app.sh");
  process.exit(1);
}
// Clean up any helper left over from a previous run (if two run, fn is handled twice). Only this home's app: an Aide in another home is left alone
const killHelper = () => spawnSync("pkill", ["-f", `${APP}/Contents/MacOS/Aide`]);
// For testing (VS_NO_HELPER=1): start without the box app. Words are fed in through /api/hear
const NO_HELPER = process.env.VS_NO_HELPER === "1";
if (!NO_HELPER) killHelper();
const EVENTS = resolve("data/fn-events.jsonl");
writeFileSync(EVENTS, "");
// If the helper dies (e.g. an audio device change), launch it again. Give up if it dies more than 5 times in 1 minute.
let restarts: number[] = [];
function launchHelper() {
  // Language of the box text (VS_LOCALE > locale in config/settings.json). open does not pass environment variables, so it is given with --env.
  const locale = process.env.VS_LOCALE ?? (settings() as any).locale;
  const envArgs = locale ? ["--env", `VS_LOCALE=${locale}`] : [];
  envArgs.push("--env", `VS_SCREEN=${stageScreen()}`); // The stage screen to show the box on (screen in config/settings.json)
  envArgs.push("--env", `VS_PROJECT=${process.cwd()}`); // So the app can find this Aide folder (config/vocabulary.json): the installed app is in ~/Applications and cannot find it from its own location (section 16)
  envArgs.push("--env", `AIDE_HOME=${memory.AIDE_HOME()}`); // My words (~/.aide/config/vocabulary.json)
  // the helper writes what macOS allowed into the same Aide home (helper Perms.swift, the welcome page reads it)
  envArgs.push("--env", `AIDE_HOME=${memory.AIDE_HOME()}`);
  const h = spawn("open", ["-n", "-W", ...envArgs, APP, "--stdout", EVENTS, "--stderr", resolve("data/fn-helper.log")], { stdio: "ignore" });
  h.on("exit", () => {
    if (quitting) return;
    restarts = restarts.filter((t) => Date.now() - t < 60_000).concat(Date.now());
    if (restarts.length > 5) {
      console.error("The helper keeps quitting. Check data/fn-helper.log.");
      process.exit(1);
    }
    console.error("The helper quit, so starting it again.");
    pressWatch.done();
    ccVoice?.cancel(); // If it was listening, also turn off the recording on the Claude Code side
    talkDown = false; transcribing = 0; upAudio.clear(); // No more transcribed text will come: so that held-back speech is not stuck forever
    setMode("idle");
    floor = null;
    if (ccPhase !== "off") { ccPhase = "off"; heard = ""; ui("idle"); } // So the caption being heard does not stay on the new box as "listening"
    setTimeout(launchHelper, 500);
  });
}
let quitting = false;
setTalkKey(); // right Command is the talk key (installed Aide only)
if (!NO_HELPER) launchHelper();
// First run (src/first-run-talk.ts): Aide leads the nine steps. It says each place's line once and moves on; the card shows
// what it does now, why, the key to hold, and the played role cards. Only while the first run is on: elsewhere it stops at once.
firstRunLeads = firstRunTalk.leading();
firstRunTalk.watch((l) => { lineSound = null; lineText = forVoice(l); sayAlone(l); }, 100, {
  away: (on) => uiPatch({ away: on || null } as any),
  speaking: () => isSpeaking() || held.length > 0,
  sound: () => lineSound,
  // the walk's coming lines, cut and cleaned as say() and speakLine will, so their sound is ready when their turn comes
  ahead: (lines) => prepare(lines.flatMap((l) => splitSentences(isEn() ? enOnly(withLatinName(l), "") : l))),
  busy: () => userTalking() || inTurn > 0,
  show: (l) => { if (!floor && lastMode === "idle") ui("idle", l); },
  dress: dressFirstRun,
  hush: quietFirstRun,
});
// the presses on the last page and on Program Apply's own page (src/first-job.ts), also after the first run
firstRunTalk.watchJob(firstRunDeps());
// the practice form has a window of Aide's own browser; Command Center keeps its tab
followFormWindow();
qfloor.onAsked(() => { firstRunTalk.dropSend(); });
// the choices of the first run follow the engine: "Which program first?", Allow, Keep or Undo, the ways back
const showChoices = () => {
  const next = firstRunCard.halted() ? [] : firstRunButtons.buttons().filter((b) => b.id !== "stop").map((b) => ({ task: `fr:${encodeURIComponent(b.id)}`, label: b.label, role: "" }));
  if (JSON.stringify(next) === JSON.stringify(firstRunChoices)) return;
  firstRunChoices = next;
  pushOffers();
};
setInterval(() => { try { showChoices(); } catch (e: any) { console.log(`  (first run choices: ${e?.message ?? e})`); } }, 300).unref();
// the real connector list, once at start (about 15 s, in the background)
/** What the first run's work is given: the voice, the card, pages in Aide's own Chrome, role cards */
/** Tour in the first run, as in the live tour (src/show.ts): the screen comes to the front first. The walk's tab is picked
 *  only once macOS has an answer about Chrome (src/chrome-consent.ts); without it Chrome is only brought forward */
function raiseWalk(): void {
  void chromeConsent.held().then((held) => held ? frontChrome() : runJxaViaHelper(`function run() {
  const c = Application("Google Chrome"); if (!c.running()) return "off";
  try {
    for (const w of c.windows()) { const i = w.tabs().findIndex((t) => /^https?:\\/\\/(127\\.0\\.0\\.1|localhost):\\d+\\/welcome/.test(t.url()));
      if (i >= 0) { w.activeTabIndex = i + 1; w.index = 1; c.activate(); return "ok"; } }
    return "no tab";
  } catch (e) { c.activate(); return "front"; }
}`, "")).catch(() => {});
}
function firstRunDeps(): firstRunTalk.Deps {
  return { say: sayWalk, quiet: quietFirstRun, speaking: () => isSpeaking() || held.length > 0, card: (l) => ui("thinking", l), openPreview: openInAideChrome, point: pointInAideChrome, front: frontNow, raise: () => { if (!formWindow()) raiseWalk(); }, open: async (url: string) => { spawn("open", [url], { stdio: "ignore" }).on("error", () => {}); },
    see: () => brain.snap().then((s) => s?.png ?? null), remembered: (l) => emit({ type: "memory", title: l, text: l } as any), job: firstJob };
}
/** A page of the last step, in Aide's own Chrome, with Aide's pointer on the words named. false: they were not found. */
async function pointInAideChrome({ url, text }: { url: string; text?: string }): Promise<boolean> {
  try {
    const tab = await openInAideChrome(url);
    // a change in the user's own project waits for Keep or Undo: they have to see it, so this once it comes to the front
    if (jobNow()?.kind === "fix") await activate(tab);
    if (!text) return true;
    const el = `[...document.querySelectorAll("body *")].reverse().find((e) => e.innerText && e.innerText.includes(${JSON.stringify(text)}))`;
    if (!(await waitFor(tab, `!!(${el})`, 8000))) return false;
    await evaluate(tab, `(${el}).style.outline = "3px solid #111"`);
    return await aidePoint(tab, el);
  } catch (e: any) { console.log(`  (first run: could not point: ${e?.message ?? e})`); return false; }
}
/** Path A's first page, in a background tab of Aide's own Chrome (spec 8.5: never the user's browser, nothing comes forward) */
async function openInAideChrome(url: string) {
  await launchDedicatedChrome(Number(process.env.VS_CDP_PORT ?? 9444), process.env.VS_BROWSER_PROFILE ?? resolve(AIDE_ROOT, "browser-data"));
  return openTabSafe(url);
}
// For dictation, Claude Code's voice input comes first: Anthropic's servers transcribe it using the subscription login (the same class as the Claude app's microphone).
// If no text comes, use Whisper as before, then macOS. To turn it off, set VS_CC_VOICE=0.
if (process.env.VS_CC_VOICE !== "0") {
  const lang = String(process.env.VS_STT_LANG ?? process.env.VS_LOCALE ?? (settings() as any).locale ?? "ko").split("-")[0] || "ko";
  uiPatch({ ears: "cc" } as any); // To the box: Claude Code is listening for dictation (no notice even if the helper's microphone is quiet)
  ccVoice = new CcVoice({ aideHome: memory.AIDE_HOME(), port: DASHBOARD_PORT, language: lang, log: (l) => console.log(l), onPartial: showCcHeard });
  ccVoice.start();
}
process.on("exit", () => {
  quitting = true;
  ccVoice?.stop();
  // A planned restart leaves the box app running: it shows "restarting" while Aide is off, and the new Aide cleans it up and launches a new one when it starts (D59)
  if (!keepBoxOnExit() && !NO_HELPER) killHelper();
});
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0)); // Do the cleanup (shut down the helper and the voice server) and exit
// Record that this Aide takes restarts through the restart tool: the stop guard redirects the main's direct restart commands here (src/cc/stopguard.mjs)
restarter.announce();
console.log("Hold the right command key while you speak and release it to get an answer. Tap briefly to keep listening, and tap again to send. (Ctrl-C to quit)");

// Use only one transcription result per recording: Whisper first; if it fails or is empty, the macOS result
const pendingWhisper = new Map<string, Promise<Heard | null>>();
// Recording length (ms). Long speech does not fall back to macOS dictation: macOS drops the earlier words when you pause and speak again, so
// for a 78-second recording it returned only the last sentence (measured on 2026-11-26. Whisper transcribed the same recording to the end in 5 seconds).
const uttMs = new Map<string, number>();
const LONG_MS = 20_000;
// The text Claude Code transcribed from the same recording (null if none: go the Whisper / macOS route below)
const pendingCc = new Map<string, Promise<string | null>>();
// A recording started with the microphone button on the input line: the transcribed text is not sent to Aide but put in the input field (review and edit it, then send it with the send button)
const draftAudio = new Set<string>();
function toDraft(text: string, notice?: string) {
  console.log(`(Put in the input box: ${text})`);
  brain.dropPressShot();
  releaseFloor();
  heard = ""; // So the previous words do not reappear in the my-words field
  extra.dictated = { text, at: Date.now() };
  setMode("idle");
  ui("idle", notice);
}
// The caption in the my-words field is the words Claude Code heard (2026-12-05, reason: Claude Code appends and fixes one word at a time, while the box erased and rewrote the macOS
// guess, and on release showed the last two characters and then replaced them with the whole sentence). It comes here every time the text in the hidden Claude Code input field grows.
// The same field is reused: "listening" while the key is held, and "thinking" after release until the text arrives. Words meant for the input field (microphone button) do not use it after release.
let ccPhase: "off" | "listening" | "waiting" = "off";
function showCcHeard(text: string) {
  if (ccPhase === "off" || !text) return;
  heard = rewrite(text);
  ui(ccPhase === "listening" ? "listening" : "thinking");
}
// The live caption shown on the box while speaking (the helper sends it along in "up" on release). When transcription of long speech fails, it saves what was heard up to that point.
const liveText = new Map<string, string>();
// Released recordings still waiting for their transcribed text (determines when the user's turn ends)
const upAudio = new Set<string>();
// Phrases Whisper often makes up from silence (discarded only when macOS also says there is no speech)
const WHISPER_SILENCE = /^(감사합니다|고맙습니다|시청해\s*주셔서\s*감사합니다|구독과\s*좋아요.*|네|음+|아+|thank you( for watching)?|thanks( for watching)?|you|bye|okay|ok)[.!?。…~\s]*$/i;

/** Does this look like speech Whisper made up out of silence: stock YouTube subtitle phrases, the same sound repeated ("uh uh uh uh"), starting with punctuation */
function whisperMadeUp(text: string): boolean {
  const t = text.trim();
  if (/다음\s*영상|영상에서\s*만나|시청(해|하여)\s*주셔서|구독|좋아요|자막|MBC|thanks? for watching|see you (in the )?next|subscribe/i.test(t)) return true;
  const words = t.toLowerCase().split(/[\s,.!?…~]+/).filter(Boolean);
  for (let i = 0, run = 1; i < words.length; i++) {
    run = i && words[i] === words[i - 1] ? run + 1 : 1;
    if (run >= 4) return true;
  }
  return /^[!?.…~,]/.test(t);
}

async function onHeard(ev: { audio: string; text?: string; error?: string; early?: boolean }) {
  const cc = pendingCc.get(ev.audio);
  pendingCc.delete(ev.audio);
  const said = cc ? await cc : null;
  ccPhase = "off";
  const live = liveText.get(ev.audio) ?? "";
  liveText.delete(ev.audio);
  const draft = draftAudio.delete(ev.audio);
  // Transcribed text goes through the replacement word list (replacements.ts) before use: the main, code shortcuts and the input field all see this text
  const deliver = (raw: string) => {
    const t = rewrite(raw, ev.text);
    if (t !== raw) console.log(`  (Before replacements: ${raw})`);
    return draft ? toDraft(t) : void handle(t, { alt: ev.text });
  };
  if (said) {
    pendingWhisper.delete(ev.audio);
    uttMs.delete(ev.audio);
    console.log(`  (Claude Code transcription${ev.text && ev.text !== said ? ` · macOS: ${ev.text}` : ""})`);
    // When handing off before macOS, don't delete the recording file (the helper is still reading it): clean it up after that result arrives
    if (!ev.early) keepNewest(resolve(process.env.HOME ?? "", "Library/Caches/aide"), settings().keepRecordings, (f) => /^utt-.*\.(caf|wav)$/.test(f));
    return deliver(said);
  }
  const w = pendingWhisper.get(ev.audio);
  pendingWhisper.delete(ev.audio);
  const long = (uttMs.get(ev.audio) ?? 0) > LONG_MS;
  uttMs.delete(ev.audio);
  let text = "";
  if (w) {
    // Short speech: if Whisper takes more than 3 seconds, go straight to macOS dictation (now and then Whisper stalls for more than 10 seconds).
    // Long speech: wait for Whisper to the end (the macOS result is only the last sentence, so using it instead cuts off the speech).
    const r = ev.text && !long ? await Promise.race([w, new Promise<null>((res) => setTimeout(() => res(null), 3000))]) : await w;
    if (!r && ev.text) console.log(long ? `  (Whisper failed → macOS, it was a long utterance so this may be only the last part: ${ev.text})` : `  (Whisper took over 3s → macOS: ${ev.text})`);
    if (r?.text) {
      text = r.text;
      console.log(`  (Whisper ${r.ms}ms, ${r.lang}${ev.text && ev.text !== r.text ? ` · macOS: ${ev.text}` : ""})`);
    }
  }
  if (!text && ev.text) text = ev.text; // The macOS result if Whisper is missing or fails
  // It was long speech but Claude Code dictation gave nothing: macOS file dictation drops the earlier words when you pause and speak again, so only the last sentence remains
  // (there was a time when long speech was said and only the last phrase got sent). Don't send that fragment. Put as much as was heard (the longer of the live captions
  // and the file dictation) into the input field, so the user can see it and keep talking, or fix it and send.
  if (ccVoice && long && (live || text)) {
    const kept = live.length > text.length ? live : text;
    const ko = /^ko/i.test(String(process.env.VS_LOCALE ?? (settings() as any).locale ?? "ko"));
    console.log(`  (Dictation of a long utterance cut off → putting what was heard into the input box: captions ${live.length} chars · macOS ${text.length} chars)`);
    keepNewest(resolve(process.env.HOME ?? "", "Library/Caches/aide"), settings().keepRecordings, (f) => /^utt-.*\.(caf|wav)$/.test(f));
    return toDraft(rewrite(kept, text), ko ? "받아쓰기가 중간에 끊겼어요. 들은 데까지 입력칸에 넣었어요. 이어서 말하거나 고쳐서 보내 주세요." : "Transcription broke off. What I heard is in the input box: keep talking or edit and send it.");
  }
  // While using Korean: if Whisper transcribed with no Hangul but macOS heard Hangul, trust macOS (e.g. "okay" said in Korean → Whisper "Today.")
  if (/^ko/i.test(String((settings() as any).locale ?? "")) && ev.text && /[가-힣]/.test(ev.text) && !/[가-힣]/.test(text)) {
    console.log(`  (Using macOS "${ev.text}" instead of Whisper "${text}")`);
    text = ev.text;
  }
  // Whisper makes up speech out of silence ("!", "thank you", etc.). Treat such a result as if nothing was said.
  if (text && !/[\p{L}\p{N}]/u.test(text)) {
    console.log(`  (Discarded a transcription with no letters: "${text}")`);
    text = "";
  }
  const macSilent = !ev.text && /no speech/i.test(ev.error ?? "");
  if (text && macSilent && (WHISPER_SILENCE.test(text.trim()) || whisperMadeUp(text))) {
    console.log(`  (Discarded words made up from silence: "${text}")`);
    text = "";
  }
  // Keep only the configured number of recordings of my voice (clean up after dictation is done)
  keepNewest(resolve(process.env.HOME ?? "", "Library/Caches/aide"), settings().keepRecordings, (f) => /^utt-.*\.(caf|wav)$/.test(f));
  if (!text) {
    console.log(`(Transcription failed: ${ev.error ?? "no speech"})`);
    setMode("idle");
    releaseFloor();
    heard = ""; // Clear the captions shown while listening (the helper doesn't touch this field when Claude Code is listening)
    // If there was no speech, don't send it to Aide; just say so
    const silent = !ev.error || /no speech/i.test(ev.error);
    const ko = /^ko/i.test(String(process.env.VS_LOCALE ?? (settings() as any).locale ?? "ko"));
    ui("idle", silent ? (ko ? "입력된 내용이 없어요." : "Nothing was said.") : ko ? "못 알아들었어요." : "Sorry, I didn't catch that.");
    return;
  }
  deliver(text);
}

// Handed off once per recording: right away when the Claude Code text arrives, or, if it can't provide one, after the helper's "text" (macOS) arrives (heard-first.ts)
const hearing = heardFirst(
  (ev) => {
    // handle() raises inTurn the moment it is called, so even if it is lowered here, deferred speech doesn't cut in before the answer is finished
    const mine = upAudio.delete(ev.audio);
    void onHeard(ev).finally(() => { if (mine) transcribing = Math.max(0, transcribing - 1); });
  },
  (ev) => {
    if (ev.text) console.log(`  (Late macOS result: ${ev.text})`);
    keepNewest(resolve(process.env.HOME ?? "", "Library/Caches/aide"), settings().keepRecordings, (f) => /^utt-.*\.(caf|wav)$/.test(f));
  },
);

const fd = openSync(EVENTS, "r");
let pos = 0;
let pending = "";
setInterval(() => {
  const size = statSync(EVENTS).size;
  if (size <= pos) return;
  const buf = Buffer.alloc(size - pos);
  readSync(fd, buf, 0, buf.length, pos);
  pos = size;
  pending += buf.toString("utf8");
  let i;
  while ((i = pending.indexOf("\n")) >= 0) {
    const line = pending.slice(0, i);
    pending = pending.slice(i + 1);
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.event === "down") {
      // Put away old lists: a list is shown only when a routine has just asked
      if (extra.list && Date.now() - listAt > 60_000) {
        uiPatch({ list: null });
        if (skills.state.awaiting === "taste") skills.state.awaiting = undefined;
      }
      setMode("listening");
      firstRunCard.keyHeld(true); // the welcome page lights "Listening" (a no-op after the first run)
      if (extra.keyhint) uiPatch({ keyhint: null } as any); // the hint did its work
      talkDown = true;
      pressWatch.down(); // If the release signal never arrives, end listening
      floor = "listening";
      holdUnspoken(); // The user's speech comes first: cut off the speaking, and defer what a role was saying until after the answer
      // first run, "close me and bring me back": the press is the whole step (its own line is not said again)
      if (firstRunTalk.cameBack()) held = held.filter((h) => !!h.by);
      heard = ""; // So that past speech doesn't linger where the new captions go
      ccPhase = ccVoice ? "listening" : "off";
      ccVoice?.down();
      brain.shotAtPress(); // The current screen: what the user is pointing at is the screen at the moment of pressing
      continuity.press(); // The "Continuing: …" chip
      console.log("(Listening…)");
    } else if (ev.event === "closed") {
      firstRunTalk.cardClosed();
    } else if (ev.event === "opened") {
      firstRunTalk.cameBack();
    } else if (ev.event === "mic_stuck") {
      pressWatch.micStuck(ev.what);
    } else if (ev.event === "mic_back") {
      pressWatch.micBack();
    } else if (ev.event === "mic_quiet") {
      console.log(`  (The helper's microphone is quiet: ${ev.error ?? ""}. Still listening)`);
    } else if (ev.event === "setup") {
      console.log(ev.need ? `Permission needed: ${ev.need} (allow Aide in the settings screen that opened)` : `Permission granted: ${ev.granted}`);
    } else if (ev.event === "ready") {
      console.log("Ready.");
      boxUp = true;
      pressWatch.ready();
      // Work cut off last time: once at startup (asks after the box appears). The N in the restart step "hand N interrupted tasks back to continue" is the number of tasks actually found that will be handed back without asking
      void resume.scan().then(() => {
        const auto = resume.autoItems;
        restarter.progress?.resumeFound(auto.length);
        try { restartBrief.arm({ done: countDone(taskLog.latest(), bootRestart?.at ?? 0), resuming: auto.length, waiting: inbox.waiting().length }); } catch {}
        if (auto.length && !auto.some((i) => i.kind === "role")) setTimeout(() => restarter.progress?.resumeHanded(), 5000); // If it is only work running separately, the main doesn't take it on
      });
      qfloor.reset(); inbox.restarted(); void login.boot(); // The box appeared (again): ask, once things are quiet, only about finished-work reports that have never been asked about
      restarter.progress?.ready(); // If started by a restart, check off "I'm on" and move on to handing interrupted work back to continue (D59)
    } else if (ev.event === "cancel") {
      firstRunCard.keyHeld(false);
      setMode("idle"); // Canceled because the press was too short · talk mode turned off because typing started · the mic died
      talkDown = false;
      pressWatch.done();
      ccPhase = "off";
      ccVoice?.cancel();
      brain.dropPressShot();
      floor = null;
      // So that "listening" doesn't linger in the box file. If text was sent while listening ("sent"), don't write it: that text's "thinking" is coming soon
      if (ev.reason !== "sent") { heard = ""; ui("idle", ""); }
      if (ev.reason === "mic_dead") console.log(`(Stopped listening because no sound was coming from the microphone: ${ev.error ?? ""})`);
    } else if (ev.event === "up") {
      firstRunCard.keyHeld(false);
      // Start Whisper dictation as soon as recording ends (macOS dictation is the backup)
      // Fit the waiting time to the recording length (a 78-second recording took 5 seconds: 30% of the length + 20 seconds is plenty)
      uttMs.set(ev.audio, Number(ev.ms) || 0);
      pressWatch.done();
      // The key is released, but it is still the user's turn until the transcribed text arrives and the answer starts
      talkDown = false;
      if (!upAudio.has(ev.audio)) {
        upAudio.add(ev.audio); transcribing++;
        const a = ev.audio; // So that deferred speech isn't held forever even if the transcribed text never arrives
        setTimeout(() => { if (upAudio.delete(a)) { transcribing = Math.max(0, transcribing - 1); releaseFloor(); } }, 180_000).unref?.();
      }
      if (ev.draft) draftAudio.add(ev.audio);
      if (ev.live) liveText.set(ev.audio, String(ev.live));
      ccPhase = ccVoice && !ev.draft ? "waiting" : "off";
      // From the moment of release the box shows "thinking" with my words as they are (if there are no captions yet, the same "transcribing…" the helper shows)
      floor = ev.draft ? null : "thinking";
      if (!heard) heard = (process.env.VS_LOCALE ?? "ko").startsWith("en") ? "Transcribing…" : "받아쓰는 중…";
      ui(ev.draft ? "idle" : "thinking", "");
      if (ccVoice) {
        const said = ccVoice.up();
        pendingCc.set(ev.audio, said);
        // Fill the same field as soon as the text that includes the last word arrives (sending is done as before, in "text" below)
        if (!ev.draft) void said.then((t) => { if (t && floor === "thinking") { heard = rewrite(t); ui("thinking"); } });
        hearing.up(ev.audio, said);
      }
      // noAudio: there is no recording from the helper (the mic turned on late on the first press after startup). Use only what Claude Code heard.
      if (whisperReady() && !ev.noAudio) pendingWhisper.set(ev.audio, whisper(ev.audio, 20_000 + Math.round((Number(ev.ms) || 0) * 0.3)));
    } else if (ev.event === "text") {
      hearing.mac(ev);
    }
  }
}, 30); // The press has to be noticed quickly so that recording on the Claude Code side also starts quickly (checking every 100ms can clip the first word)
