// Aide: 사용자와 화면을 같이 보며 말로 대화하는 동료.
//   npm run coworker            # 음성: 오른쪽 command(F18로 바꾼 키)를 누른 채 말하고 떼면 대답
//   npm run coworker -- --text  # 글자로 대화 (테스트용). 한 줄 입력 = 한 턴
//   VS_MUTE=1                    # 대답을 소리로 읽지 않음
import "./lang-env.js"; // 맨 먼저: 설정의 언어를 VS_LOCALE로
import { english, translate, isEn, needsEn, cached, L, UNAVAILABLE } from "./lang.mjs";
import { enOnly, enOnlyDeep } from "./en-guard.mjs";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Brain } from "./brain.js";
import { startVoice, getSpeed, stop, isSpeaking, enqueue, whenIdle, onSentenceStart, synthLoad } from "./voice.js";
import { planSpeech } from "./speech-plan.js";
import { startWhisper, whisper, whisperReady, type Heard } from "./stt.js";
import { CcVoice } from "./cc/voice.js";
import { rewrite } from "./replacements.js";
import { heardFirst } from "./heard-first.js";
import { setTalkKey } from "./talk-key.js";
import { bus, emit, setMode, keepNewest, shotPath } from "./events.js";
import { Shortcuts, skillLabel } from "./shortcut.js";
import { match as replayMatch } from "./replay.js";
import { boxButtons, keepQuestion } from "./ask-buttons.js"; // 묻는 말에는 상자에 답 버튼 (asks, picks)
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
import * as firstRunButtons from "./first-run-buttons.js";
import { jobNow } from "./first-job.js";
import { row as jobRow } from "./cc/project-cards.js";
import { ensure as ownProject } from "./user-projects.js";
import { frontNow } from "./cc/page.js";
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

// 오른쪽 위 창(헬퍼가 그림)에 상태를 알린다
// 전용 브라우저를 사용자가 끄면 Stagehand 안쪽에서 처리 안 된 오류가 난다 ("Could not find browser context").
// 그 하나로 에이드 전체가 죽지 않게 기록만 하고 계속 돈다. 다음 브라우저 일에서 다시 연결한다.
process.on("unhandledRejection", (e: any) => console.log(`  (처리 안 된 오류, 계속 돌아요: ${String(e?.message ?? e).slice(0, 160)})`));
// Stagehand는 브라우저가 사라진 뒤 온 응답을 처리하다 그 자리에서 예외를 던지기도 한다. 브라우저 연결 오류만 삼킨다.
const BROWSER_GONE = /Could not find browser context|CDP connection closed|CDPConnectionClosed|Target closed|Session closed|Session with given id not found|No target with given id|WebSocket is not open|socket hang up|ECONNREFUSED/i;
process.on("uncaughtException", (e: any) => {
  if (BROWSER_GONE.test(String(e?.message ?? e))) return console.log(`  (전용 브라우저 연결 오류, 계속 돌아요: ${String(e?.message ?? e).slice(0, 120)})`);
  console.error(e);
  process.exit(1);
});

const UI = resolve("data/ui.json");
let spokeToday = false; // 오늘 말을 한 번 걸었다 (아침 정리, morning). 위에 둔다: 켜지는 중의 조용함 확인이 먼저 부른다
let closing: string[] = []; // "닫을까요?"에 걸린 보관 물음
let heard = "";
let tool = ""; // 지금 쓰는 도구 (오른쪽 위 창에 보여준다)
let lastMode = "idle";
let lastReply: string | undefined;
let extra: Record<string, unknown> = {}; // 스킬이 더하는 값: pack, role, list, receipt
// 내 차례의 상자 (2026-12-07, 이유: 손을 뗀 뒤에도 남았다가 에이드가 말하면 접는다): 누른 동안은 "listening", 뗀 뒤 그 말을
// 처리하기 시작할 때까지는 "thinking". 그 사이의 다른 갱신(뒤에서 도는 역할의 단계, 지난 차례의 마무리·멈춤)은 상태와 대답을 바꾸지 못한다.
// 예전에는 뗀 뒤에도 마지막 상태("listening", 또는 지난 대답이 든 "idle")를 다시 써서 상자가 접혔다 펴졌다 했다.
let floor: "listening" | "thinking" | null = null;
const releaseFloor = () => { if (floor === "thinking") floor = null; }; // 그새 다시 누른 것("listening")은 건드리지 않는다
// 사용자의 차례인지 (아래에서 inTurn · userTalking이 생기면 채운다: 상자는 그 전에도 쓰인다)
let userTurn = () => false;
// 상자에 붙일 답 버튼 (src/ask-buttons.ts 한 곳에서 정한다: 상자 앱은 받은 대로 그린다)
// (the first run's own questions are answered in words: no buttons, as designed)
let firstRunLeads = false;
const buttons = () => firstRunLeads ? { asks: false, picks: [] } : boxButtons(lastReply ?? "", qfloor.current(), !(process.env.VS_LOCALE ?? "ko").startsWith("en"));
let shownButtons = "";
function ui(mode: string, reply?: string) {
  if (floor) { mode = floor; reply = ""; }
  if (mode === "idle") tool = "";
  lastMode = mode; // 바라는 모양: 물음이 자리를 비우면 이것으로 다시 쓴다 (아래 answerWatch)
  if (reply !== undefined) lastReply = reply;
  // 물음이 답을 기다리는 동안 뒤에서 온 일(역할의 끝 알림 차례)은 상자를 "생각 중"으로 못 바꾼다: 답 버튼이 남는다 (src/answer-wait.ts)
  const shown = floor ? mode : boxMode(mode, userTurn());
  const b = buttons();
  shownButtons = JSON.stringify(b);
  let json = JSON.stringify({ mode: shown, heard, tool, ...(reply !== undefined ? { reply } : {}), ...b, ...extra });
  if (isEn()) {
    // 영어: 코드에 적혔거나 쌓여 있던 한국어는 보일 때만 바꾼다 (src/lang.mjs). 모르는 글은 받아 온 뒤 다시 쓴다.
    const missing: string[] = [];
    json = JSON.stringify(english(JSON.parse(json), missing, koreanAsked ? ["reply"] : []));
    if (missing.length) void translate(missing).then(() => { if (missing.some((t) => cached(t) !== null)) ui(lastMode, lastReply); });
    // the lock (src/en-guard.mjs): what has no English yet is taken out, never shown in Korean. Kept: ids and paths, the user's
    // own words (heard, draft), and the reply of a turn where the user wrote in Korean
    json = JSON.stringify(enOnlyDeep(JSON.parse(json), ["mode", "state", "id", "key", "task", "hearKey", "url", "icon", "file", "shot", "image", "heard", "draft", ...(koreanAsked ? ["reply"] : [])]));
  }
  try { writeFileSync(UI, json); } catch {}
}
// 사용자가 뜻을 한국어로 물은 차례: 그 대답의 한국어는 그대로 둔다
let koreanAsked = false;
let listAt = 0; // 목록(예: 음악 고르기)을 띄운 시각
function uiPatch(patch: UiPatch) {
  if (patch.list) listAt = Date.now();
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete extra[k];
    else if (v !== undefined) extra[k] = v;
  }
  ui(lastMode, lastReply);
}
// 다시 켜기에서 켜진 것이면 (D59, src/restart-view.ts): 상자 파일을 처음 쓰기 전에 "다시 켜는 중"과 끄기 전의 역할 상자를 넣어 둔다.
// 꺼지지 않고 남은 상자가 그것을 보이는 중이라, 켜지는 동안 단계와 상자가 사라졌다 나타나지 않는다. 상자는 아래 roles에 다시 넣는다.
const BOXES = resolve(memory.AIDE_HOME(), "work", "boxes.json");
const bootRestart = restartBoot(RESTART_DIR());
if (bootRestart) extra.restart = bootRestart;
const keptBoxes = loadBoxes(BOXES, { skip: lastDrained() });
if (keptBoxes.length) extra.roles = keptBoxes;

recorder.onChange((rec) => uiPatch({ rec })); // 녹화 중이면 상자에 녹화 줄
// 브라우저 위 "지원서 채우기" 버튼은 쓰지 않는다 (2026-11-20): 지원서 채우기는 에이드에게 말해서 한다.

// 목소리: Supertonic (한국어 F1, 영어 F4). tts/.venv가 없으면 macOS say로 대신한다.
startVoice((l) => console.log(l));
uiPatch({ speed: getSpeed() } as any); // 에이드 상자의 배속 버튼
uiPatch({ history: settings().showHistory } as any); // 도구 줄을 늘 보일지 (설정)
// Whisper(로컬 받아쓰기)는 Claude Code 받아쓰기를 쓰는 동안 띄우지 않는다 (2026-11-26, 이유: 인터넷이 끊기면 뇌도 못 도니
// 예비 받아쓰기는 의미가 없다). 메모리 2.6GB가 빈다. Claude Code 쪽에서 글이 안 오면 macOS 받아쓰기 결과를 쓴다.
// 다시 켜려면 VS_STT=whisper, Claude Code 받아쓰기를 끄면(VS_CC_VOICE=0) 예전처럼 Whisper가 1순위다.
if (process.env.VS_CC_VOICE === "0" || process.env.VS_STT === "whisper") startWhisper((l) => console.log(l));
else console.log("받아쓰기 예비: macOS (Whisper는 꺼 둠. 켜려면 VS_STT=whisper)");

let thinking = false;
// 사용자 차례 (2026-12-05, 이유: 사용자가 말할 때는 기다렸다가 그 답이 끝난 뒤에 잇는다):
// 47초를 말하는 동안 Coder의 보고가 그 위로 소리 나기 시작했고, 말은 "예를 들면은 어"에서 끝나 보내졌다. 사용자가 말하는 동안
// (키를 누른 때부터 받아쓴 글이 오기까지)과 그 말에 대답하는 동안은 역할의 말을 미뤄 둔다(held). 대답이 끝나고 조용해지면 그때 말한다.
// 역할이 말하던 중에 사용자가 말을 시작하면 그 말은 끊고, 아직 못 한 문장은 미뤄 뒀다가 이어서 한다.
let talkDown = false;   // 듣는 중 (down ~ up/cancel)
let transcribing = 0;   // 뗀 뒤 받아쓴 글을 기다리는 녹음 수
let inTurn = 0;         // handle()이 사용자의 말을 처리하는 중
type Held = { text: string; by?: string; line?: boolean; stale?: boolean; direct?: boolean; task?: string }; // stale: 지난 말에 대한 Aide의 대답 (새 말이 오면 버린다). direct: 끝난 일 보고를 사용자가 고른 것 (다시 대기열로 보내지 않는다)
let held: Held[] = [];
const userTalking = () => talkDown || transcribing > 0;
userTurn = () => inTurn > 0 || userTalking();
const answerWatch = new AnswerWatch(); // 물음이 자리를 비우면 미뤄 둔 "생각 중"을 그때 보인다 (src/answer-wait.ts)
// 에이드가 아직 일하는 중인가: 이번 말을 처리하는 중일 때만. 맡긴 역할이 뒤에서 일하는 것은 에이드가 바쁜 것이 아니다
// (2026-12-03, 이유: 맡긴 뒤에는 바로 다음 말을 받을 수 있어야 한다).
// 일하는 모습은 역할 상자에만 보인다. 상자가 접혔다 펴지는 것은 헬퍼가 막는다: 도는 역할이 있으면 쉬는 중이어도 접지 않는다.
const stillWorking = () => thinking;
// 대답 전체: 기록한다. spoken=true면 이미 문장 단위로 말하는 중이라 다시 말하지 않는다 (자막은 문장 단위).
// 대답을 소리 조각으로 나누기 (문장, 첫 쉼표, 조각 사이가 비지 않게 앞쪽 조각을 짧게): src/speech-plan.ts
// 이어 듣기 칩: Aide의 마지막 말이 물음이면, 말을 시작할 때 무엇에 대한 대답으로 받는지 상자에 보인다 (src/continuity.ts)
const continuity = new Continuity({ patch: (v) => uiPatch({ continuing: v } as any) });
// 끝난 일 보고의 대기열 (src/inbox.ts, 2026-12-06): 대화 중에 끝난 역할의 보고는 바로 말하지 않고, 대답이 끝나면 한 문장으로
// "지금 들으실래요?"라고 한 번만 묻는다. 상자에는 기다리는 보고가 목록으로, 줄마다 "지금 듣기 · 넘기기"와 함께 보인다.
// 소리 내어 한 물음은 답을 들을 때까지 하나만 나간다 (src/floor.ts): 그동안 대기함과 이어하기는 다음 것을 묻지 않는다
// 둘러보기 (src/show.ts, 2026-12-07): 듣겠다고 한 순간 코드가 그 탭을 띄우고 대본을 튼다. 트는 동안은 다른 것을 묻거나 읽지 않는다.
const tour = new TourPlayer({
  connect: () => ensureMux(),
  raise: () => void runJxaViaHelper('function run() { Application("Google Chrome").activate(); return "ok"; }', "").catch(() => {}),
  log: (l) => console.log(l),
});
// 누가 틀었든 (역할이 직접 틀어도) 투어가 돌고 있다고 알리는 동안은 걸음 사이의 조용함도 말하는 중이다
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
  // 못 들은 끝난 일 보고는 에이드가 다시 켜져도 남는다
  file: resolve(memory.AIDE_HOME(), "work", "inbox.json"),
  speak: (t, by, task) => say(t, false, by, true, task),
  // 사용자가 물은 것의 답이 아직 안 온 동안에는 다른 보고를 말하지 않는다 (2026-12-07)
  answerPending: () => brain.answerPending(),
  patch: (v) => { uiPatch({ inbox: v } as any); syncUnheard(); }, // 보고 대기 상자도 함께 (아래 syncUnheard)
  reportBy: REPORT_BY,
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
  log: (l) => console.log(l),
  // 다시 켠 뒤와 읽기 직전: 지금 상태로 견준다 (src/settled.ts)
  settle: (i) => {
    const r = nowText(i, settleFacts());
    return { text: r.text, why: r.over ? (r.over.why === "followed" ? L(`${r.over.by ?? ""}에게 이어서 맡김`, `handed on to ${r.over.by ?? "another role"}`).trim() : L("그 뒤 다시 켬", "restarted since")) : undefined };
  },
  parentOf: (task) => followsOf().get(task),
});
// 지난번에 하다 끊긴 일 (src/resume.ts, 2026-12-06): 에이드가 켜질 때 한 번 찾아, 상자에 "이어서 하기 · 그만두기"를 보이고 한 문장으로 묻는다.
// 끝난 일 대기열과 서로 끼어들어 묻지 않는다 (서로의 물음을 '대답을 기다리는 중'으로 본다).
const resume = new Resume({
  floorBusy: () => userTalking() || inTurn > 0 || isSpeaking() || held.length > 0 || explaining(),
  speak: (t, by) => say(t, false, by || undefined, true),
  patch: (v) => uiPatch({ resume: v } as any),
  // 다시 켜기 단계의 "끊긴 일 이어 맡기기"는 메인이 맡을 차례를 마치면 체크한다 (src/restart-view.ts resumeHanded)
  continueRoles: (tasks, how) => void brain.resumeCut(tasks, how).finally(() => restarter.progress?.resumeHanded()),
  // 켜지면 끊긴 일은 묻지 않고 바로 이어서 한다 (2026-12-06, 이유: 다시 켜면 말하지 않아도 바로 이어서). 설정 autoResume: false면 예전처럼 묻는다.
  auto: () => (settings() as any).autoResume !== false,
  autoOk: (i) => i.kind !== "role" || brain.canAutoResume(i.task),
  // 메인이 restart 도구로 계획해서 다시 켰다 (src/restart.ts): 정리하고 멈춘 역할은 짧은 사이 반복·개수 제한 없이 모두 이어 한다
  planned: () => !!plannedStart(),
  note: (text, details) => { act(text, { icon: "sf:arrow.clockwise", state: "done", details }); },
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
  log: (l) => console.log(l),
});
// 다시 켜진 뒤 첫 인사 (src/restart-brief.ts, 2026-12-09): 계획해서 다시 켠 뒤에만, 끝난 일 · 이어서 하는 일 · 듣기 대기 수를 한 번 말한다.
// 평소 켜짐에는 하지 않고, 답을 기다리는 물음이 열려 있으면 말하지 않고 기다린다 (상자를 건드리지 않는다).
const restartBrief = new RestartBrief({
  restarted: !!bootRestart && !firstRunCard.step(), // in the first run its own line says "I'm back."
  speak: (t) => say(t, false, BRIEF_BY, true),
  quiet: () => !(userTalking() || inTurn > 0 || isSpeaking() || held.length > 0 || explaining()),
  asking: () => qfloor.open(),
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
});
// 코드가 모델 없이 한 말과 받은 대답 (이유: 코드가 던진 물음에 대한 대답인데 메인이 맥락을 놓쳤다):
// 대기함이 "들으실래요?"라고 묻고, 첫 "네"를 코드가 받아 보고("… 둘러볼까요?")를 읽었다. 메인은 그 물음도, 대답도, 읽은 보고도
// 몰라서 두 번째 "네"에 엉뚱하게 되물었다. 이제 그 사이에 코드가 말하고 받은 것을 다음 차례에 메인에게 함께 준다.
// 기록(history)에도 남긴다: 그때는 코드가 읽은 보고의 "say" 줄이 없어서 무엇이 나갔는지 로그로 알 수 없었다.
const codeTalk = new CodeTalk(); // src/code-talk.ts
const noteCode = (line: string) => codeTalk.note(line);
const takeCodeTalk = () => codeTalk.take();
const CODE_BY: Record<string, string> = { [INBOX_BY]: "끝난 일 대기함이 물음", [RESUME_BY]: "끊긴 일 이어하기가 물음", [REPORT_BY]: "끝난 일 보고를 읽음", [BRIEF_BY]: "다시 켜진 뒤 첫 인사를 함", [LOGIN_BY]: "Claude 로그인이 끝나서 코드가 말함" };
function say(text: string, spoken = false, by?: string, direct = false, task?: string, translated = false) {
  // 영어: 코드에 적힌 한국어 말은 번역을 먼저 받아 온다. 대기함·미룬 말에는 원문이 남고, 영어는 말할 때만 쓴다
  const toEn = isEn() && !(koreanAsked && !by) && needsEn(text);
  if (toEn && !translated && cached(text) === null) { void translate([text]).then(() => say(text, spoken, by, direct, task, true)); return; }
  // 끝난 일 보고가 끊겨 미뤄졌다가 돌아온 것: 바로 말하지 않고 대기열로 (사용자가 고른다). 대기열이 묻던 말은 버린다 (다시 묻지 않는다)
  if (!spoken && !direct && by === REPORT_BY) { inbox.putBack(text); return; }
  if (!spoken && !direct && (by === INBOX_BY || by === RESUME_BY)) return;
  // 사용자 차례에는 말하지 않고 미룬다: 말하는 중이면 누구의 말이든, 사용자의 말에 대답하는 중이면 역할의 말
  if (!spoken && (userTalking() || (by && inTurn > 0))) {
    held.push({ text, by, stale: !by && inTurn > 0, direct, task });
    console.log(`  (사용자 차례라 ${by ? roles.get(by)?.role ?? "역할" : "Aide"}의 말을 미뤄 둠)`);
    return;
  }
  if (!spoken) {
    // 코드가 소리로 낸 말 (대기함·이어하기의 물음, 대기함이 읽은 보고): 메인에게 다음 차례에 알리고, 기록에 남긴다
    if (by && CODE_BY[by] && (by !== REPORT_BY || direct)) {
      noteCode(`${CODE_BY[by]}${task ? ` (일 id: ${task})` : ""}: "${text}"`);
      // "say"가 아니라 "spoken": 보고는 도착할 때 이미 "say"(by aide:report)로 적혀 있다. 이 줄은 그것이 실제로 소리로 나간 때다
      emit({ type: "spoken", text, by, ...(task ? { task } : {}) } as any);
    }
    continuity.said(text, by);
    // 역할 상자의 보고를 소리로 읽었다: 그 상자에 물음이 있으면 그 역할(cc/main.ts listen)이 그 물음을 들은 물음으로 올린다 (src/floor.ts)
    if (task) brain.readAsk(task);
    // 읽는 보고의 카드는 펼친다 (src/box-tidy.ts: 듣는 것만 펼침)
    uiPatch({ reading: task ?? null } as any);
  }
  if (toEn) {
    const known = cached(text);
    // no translation: what is English in it, else one honest sentence (code's own lines never get here, they are written with L)
    text = known !== null && known !== UNAVAILABLE ? known : enOnly(text, "") || "I have something to tell you, but I couldn't put it into English.";
  }
  // the lock (src/en-guard.mjs): a failed translation is never said in Korean; only what is left in English is said
  if (isEn() && !(koreanAsked && !by)) text = enOnly(text, "");
  if (!spoken && !text.trim()) return;
  // 설계: 역할 상자는 작게, 말은 Aide 상자에서. every word is shown in Aide's box. `by` (a role, or REPORT_BY
  // for the main retelling a role's report) still decides when it may be said (held above) and is kept per sentence, so an
  // interrupted report is said later (holdUnspoken).
  console.log(`${by ? roles.get(by)?.role ?? "Aide (역할 보고)" : "Aide"}: ${text}`);
  if (process.env.VS_MUTE) {
    if (!spoken) ui("speaking", text);
    return;
  }
  partial = "";
  // 한 번에 온 대답도 문장으로 나눠 대기열에 넣는다: 글은 전체가 한 번에 보이고(흐리게), 말하는 데까지 진해진다(싱크).
  // 앞에서 말하던 문장을 끊지 않고 이어서 말한다(끊김 방지). 새 말(turn)·멈춤만 말을 끊는다.
  if (!spoken) {
    // a report that comes after the turn's reply was said starts a fresh caption (the box shows the report, not both)
    if (by && !isSpeaking()) { queued = []; queuedBy = []; spokenSoFar = []; }
    for (const sn of planSpeech(text, !queued.length, getSpeed(), synthLoad())) speakLine(sn, by);
    caption();
    whenIdle(() => ui(stillWorking() ? "thinking" : "idle", by ? queued.filter((_, i) => queuedBy[i] === by).join(" ") || text : keepQuestion(queued.filter((_, i) => !queuedBy[i]).join(" "), text)));
  }
  // 문장 단위로 말한 대답: 다 말한 뒤에는 대답 전문을 남긴다 (말하는 동안은 말한 데까지 쌓인다)
  else whenIdle(() => ui(stillWorking() ? "thinking" : "idle", text));
}
// 대답이 생기는 대로 문장 하나씩 바로 말한다. 자막은 "지금 말하고 있는 문장" 하나만 보여준다.
let partial = "";
function sentence(text: string) {
  if (userTalking()) { held.push({ text, line: true, stale: inTurn > 0 }); return; }
  if (process.env.VS_MUTE) return ui("speaking", text);
  speakLine(text);
  caption();
}
// 자막 (2026-11-26, 이유: 전체를 한 번에 보이고 말하는 곳을 따라간다):
// 대답 글은 이미 다 만들어져 있다. 그래서 전체를 한 번에 흐리게 보여 주고, 목소리가 가 있는 데까지 진하게 바꾼다.
// 예전에는 말하기 시작한 문장까지만 한 글자씩 내보냈다 (읽는 사람이 뒤에 뭐가 올지 볼 수 없었다).
//   queued      이번 말에서 말하려고 넣은 문장 (목소리에 넘긴 모양 그대로)
//   spokenSoFar 그중 말하기 시작한 문장
// 상자에는 reply(전체 글)와 함께 said(지금 문장이 시작하는 자리) · sayTo(지금 문장이 끝나는 자리)를 넘긴다.
// 문장마다 누구의 말인지(by: 역할 상자의 작업 번호, 없으면 Aide) 함께 둔다: 말하는 상자의 글만 진해진다.
let queued: string[] = [];
let queuedBy: (string | undefined)[] = [];
let spokenSoFar: string[] = [];
const forVoice = (t: string) => t.replace(/[*_`#]/g, "").trim(); // voice.ts의 enqueue가 하는 손질과 같다
/** The first run's lines: each stands alone on the card, not under the ones said before it */
function sayAlone(l: string) { if (!isSpeaking() && !held.length) { queued = []; queuedBy = []; spokenSoFar = []; } say(l); }
/** Aide's own lines of a phase that is over: the one being said is cut, the waiting ones are dropped (roles keep theirs) */
function quietFirstRun() {
  held = held.filter((h) => h.by);
  if (isSpeaking()) holdUnspoken();
  held = held.filter((h) => h.by);
}
function speakLine(text: string, by?: string) {
  // the lock's last line before the voice (src/en-guard.mjs): every sentence, streamed or whole, passes here
  if (isEn() && !(koreanAsked && !by)) text = enOnly(text, "");
  const c = forVoice(text);
  if (!c) return;
  queued.push(c);
  queuedBy.push(by);
  enqueue(text);
}
function caption() {
  const k = spokenSoFar.length;
  // 말하기 시작한 문장들이 넣은 문장들의 앞부분과 같을 때만 전체를 보여 준다. 다른 길로 들어온 말이 섞였으면 말한 데까지만.
  const whole = queued.length >= k && spokenSoFar.every((x, i) => queued[i] === x);
  const by = whole && k ? queuedBy[k - 1] : whole ? queuedBy[0] : undefined;
  // 지금 말하는 사람의 문장만 모은다 (Aide 상자와 역할 상자가 각자 자기 말만 갖는다)
  const idx = whole ? queued.map((_, i) => i).filter((i) => queuedBy[i] === by) : spokenSoFar.map((_, i) => i);
  const list = idx.map((i) => (whole ? queued : spokenSoFar)[i]);
  const at = Math.max(0, idx.filter((i) => i < k).length); // 이 사람의 문장 중 말하기 시작한 수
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
  extra.sayMs = speechMs || null; // 자막이 이 문장을 이 시간 동안 따라간다 (2026-12-02: 고정 글자 속도는 목소리보다 35% 앞섰다)
  extra.sayAt = startAt; // 소리가 시작할 시각: 글은 그보다 먼저 와서, 줄이 먼저 올라오고 낱말이 소리보다 조금 먼저 진해진다
  caption();
});
const stopSpeaking = () => { stop(); queued = spokenSoFar.slice(); queuedBy = queuedBy.slice(0, queued.length); }; // 끊으면 아직 말하지 않은 문장은 자막에서도 뺀다
/** 사용자가 말을 시작했다: 말을 끊는다. 끊은 말은 다시 하지 않고, 아직 시작도 못 한 다른 사람의 말만 미뤄 둔다
 *  (src/cut-speech.ts). 설정 repeatCut = 1이면 역할이 하던 말을 끊긴 문장부터 다시 한다. Aide 자신의 대답은 새 말이 대신한다. */
function holdUnspoken() {
  if (!isSpeaking()) return stopSpeaking();
  const k = spokenSoFar.length;
  const repeat = settings().repeatCut === 1;
  const from = Math.max(0, k - 1); // 지금 말하던 문장
  const back: Held[] = cutBack(queued, queuedBy, k, repeat);
  if (queued.length - from > 1 && queuedBy.slice(from).includes(REPORT_BY)) brain.readAsk(null); // 보고의 물음까지 못 갔다
  stopSpeaking();
  if (!back.length) return;
  // 다시 할 문장은 자막에서도 뺀다 (상자에 같은 문장이 두 번 쌓이지 않게)
  if (repeat) { spokenSoFar = spokenSoFar.slice(0, from); queued = spokenSoFar.slice(); queuedBy = queuedBy.slice(0, queued.length); }
  held = [...back, ...held];
  console.log(`  (사용자가 말을 시작해서 ${back.map((b) => roles.get(b.by!)?.role ?? "역할").join(", ")}의 남은 말을 미뤄 둠)`);
}
// coworker는 하나만 돌아야 한다. 이미 다른 coworker가 대시보드 포트를 쓰고 있으면 그걸 끄고 넘겨받는다.
// (안 그러면 자동 실행 관리자가 계속 다시 켜고, 포트 충돌로 바로 죽는 루프가 생긴다)
try {
  const other = await (await fetch(`http://127.0.0.1:${DASHBOARD_PORT}/api/info`, { signal: AbortSignal.timeout(1500) })).json();
  if (other?.pid && other.pid !== process.pid) {
    console.log(`이미 돌고 있는 coworker(pid ${other.pid})를 끄고 이어받아요.`);
    try {
      process.kill(other.pid, "SIGTERM");
    } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
} catch {
  // 아무것도 안 돌고 있음
}

// The port can still be held: another Mac user's Aide (it cannot be taken over), or a copy that is slow to end. Wait for it
// instead of crashing (src/port-wait.ts). All of this stands above every timer: they read things declared further down,
// and one that fired during the wait ended Aide ("Cannot access 'busy' before initialization", 2026-12-17).
await waitForPort(DASHBOARD_PORT, (line) => {
  console.log(line);
  if (!process.env.VS_MUTE) spawn("say", [line], { stdio: "ignore" }).on("error", () => {});
});

// 뗌 신호가 끝내 안 오거나 헬퍼의 마이크가 멈추면 (src/press-watch.ts, 2026-12-07: 10분 넘게 "생각 중"으로 굳었다) 상자만 새로 띄운다.
// 상자를 끄면 아래 launchHelper의 exit 처리가 듣기 상태를 풀고 다시 띄운다. 숨은 Claude Code(--claude-pty)는 그대로 둔다.
const pressWatch = new PressWatch({
  log: (l) => console.log(l),
  onLost: () => { void killBox(); },
  onRestart: (what) => { console.log(`  (마이크가 멈춘 상자를 새로 띄워요: ${what})`); void killBox(); },
});
// 사용자의 말도, 그 말에 대한 대답도 끝나고 조용해지면 미뤄 둔 말을 한다
setInterval(() => {
  pressWatch.tick(!userTalking() && inTurn === 0 && !isSpeaking());
  if (!held.length || userTalking() || inTurn > 0 || isSpeaking()) return;
  const next = held; held = [];
  for (const h of next) h.line ? sentence(h.text) : say(h.text, false, h.by, h.direct, h.task);
}, 300);
// 미뤄 둔 말을 다 한 뒤: 끝난 일 보고가 기다리면 한 번 묻는다 (inbox.tick이 조용한지, Aide가 대답을 기다리는지 본다)
// 다시 켜기가 오는 중에는 (src/restart.ts) 대기함과 이어하기가 묻지 않는다: 끄기 직전에 물음이 나가 잘리지 않게. 보고는 파일에 남아 켜진 뒤에 묻는다.
let restartPause = false;
let boxUp = false; // 상자 앱이 "ready"를 보냈다 (그 전에는 받아 둔 말을 처리하지 않는다)
setInterval(() => {
  if (restartPause) return;
  // 딴 얘기로 답을 못 받은 물음은 다시 묻지 않고, 조용해지면 자리를 비운다 (src/floor.ts)
  qfloor.tick(!userTalking() && inTurn === 0 && !isSpeaking() && !held.length && !explaining());
  if (answerWatch.ended(userTurn()) && lastMode !== "idle") ui(lastMode, lastReply);
  else if (JSON.stringify(buttons()) !== shownButtons) ui(lastMode, lastReply); // 모델이 물음이라 판정했거나 물음이 내려갔다
  restartBrief.tick(); resume.tick(); inbox.tick(); morning(); // 첫 인사가 먼저 (대기함·이어하기의 물음은 그 뒤)
  // 대화 정리가 있었던 대화의 일이 끝났으면, 말이 빈 때에 새로 열지 한 번 묻는다 (D40, cc/main.ts offerFresh). 위의 물음이 먼저다
  brain.offerFresh(!busy && !userTalking() && inTurn === 0 && !isSpeaking() && !held.length && !explaining());
}, 300);

// 역할 상자의 열린 물음도 파일에 남긴다: 다시 켜도 상자의 답 버튼과 "네"가 그 물음에 닿는다 (src/box-store.ts, D59)
keepAsks(resolve(memory.AIDE_HOME(), "work", "asks.json"));
const brain = new Brain(say, (l) => console.log(l), sentence, (t, who, o) => inbox.arrive(t, who, o), (i) => { if (i.task) inbox.drop(i.task); showWork(i); });
await brain.init();

// 다시 켜기 (src/restart.ts, 2026-12-07): 메인의 restart 도구가 여기로 온다. 역할 정리 → 말이 끝난 뒤 끄기 → 켜진 뒤 이어 하기를 코드가 한다.
const restarter = new Restarter({
  source: getSource,
  speaking: () => isSpeaking() || held.length > 0,
  userTalking,
  pause: (on) => { restartPause = on; },
  // 코드가 한 말: 기록에 남기고, 메인의 다음 차례에 알린다 ("그래도 켜"가 오면 메인이 force로 다시 부른다)
  say: (text) => { emit({ type: "say", text, by: "aide:restart" } as any); noteCode(`다시 켜기가 말함: "${text}"`); say(text); if (endsOnMark(text)) void holdForAnswer(text, { log: (l) => console.log(l) })?.catch(() => {}); },
  log: (l) => console.log(l),
  build: () => buildApp(resolve(".")),
  killBox,
  // 다시 켜는 단계를 상자에 (src/restart-view.ts, D59)
  view: (v) => uiPatch({ restart: v } as any),
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
});
setRestarter(restarter);
if (bootRestart) restarter.progress?.adopt(bootRestart); // 상자가 뜨면 ("ready") "켜졌어요"로 체크한다
// 다시 켜는 동안 받아 둔 말 (D73): 켜진 뒤(끊긴 일을 이어 맡긴 다음) 또는 중단한 뒤, 조용해지면 한 번에 처리한다
setInterval(() => {
  if (!boxUp || restarter.holding() || restarter.progress?.view?.steps.some((s) => s.key === "resume" && s.state !== "done")) return;
  if (busy || userTalking() || inTurn > 0 || isSpeaking() || held.length) return;
  const text = takeWords();
  if (text) void handle(text, { note: "[이 말은 에이드를 다시 켜는 동안 사용자가 한 말이야. 그동안 받아 뒀다가 지금 전하는 거니 지금 처리해.]" });
}, 500);

// 스킬 먼저: 아는 일은 AI 없이 바로 한다 (skills/<이름>/SKILL.md + src/skills/)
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
  skillsDir(), // D100: 모드·언어와 상관없이 안전한 묶음(skills-real, 말 전체 ^…$). 옛 촬영용 묶음은 AIDE_DEMO_SKILLS=1일 때만
);
brain.skillRunner = (name, text) => skills.run(name, text); // v2 앞단이 고른 스킬도 같은 코드로
console.log(`스킬 ${skills.skills.length}개: ${skills.skills.map((s) => s.name).join(", ")}`);

// 바로가기 표시와 "이건 아니야" (src/shortcut.ts)
let undoChip: any = null;
const shortcuts = new Shortcuts({
  patch: (v) => uiPatch({ shortcut: v } as any),
  stop: () => { stopAll({ roles: false }); }, // "이건 아니야"는 바로가기만 되돌린다: 뒤에서 일하는 역할은 그대로
  idle: async () => { for (let i = 0; busy && i < 60; i++) await new Promise((r) => setTimeout(r, 100)); },
  redo: (text, o) => void handle(text, o),
  chip: (c) => { undoChip = { ...c, state: "done" }; },
  ko: () => !(process.env.VS_LOCALE ?? "ko").startsWith("en"),
  log: (l) => console.log(l),
});


/** 멈추기: 말하기와 앞에서 하던 일(판단, 메인 차례, 스킬 재생)을 끊는다. 뒤에서 일하는 역할은 roles일 때만 멈춘다.
 *  roles: 말로 한 "멈춰"뿐. 상자의 멈추기 버튼과 "이건 아니야"는 역할을 건드리지 않는다: 역할은 제 상자의 멈추기로 멈춘다.
 *  (2026-12-07: 말을 끊으려고 누른 멈추기가 뒤에서 일하던 디자이너까지 멈췄다) */
function stopAll(o: { roles: boolean; /** the spoken stop, bare or not, also stops a restart that is coming (D73) */ restart?: boolean }): boolean {
  if ((o.roles || o.restart) && cancelRestart()) console.log("  (다시 켜기 멈춤)"); // 말로 한 "멈춰"만 오는 중인 다시 켜기도 멈춘다 (D73: 상자의 멈추기와 "이건 아니야"는 아니다)
  cancelReplay(); // 멈춰 있던 스킬 재생도 버린다
  // a stop ends every open send question, so a later "yes" sends nothing; an unused yes is taken back too
  revokeSendYes();
  qfloor.drop((q) => asksToSend(q.text));
  brain.closeSendAsks();
  const frStopped = firstRunTalk.cancel(); // the first run's running task (src/first-run-talk.ts) ends too
  tour.stop(); narration.clear(); // 틀던 둘러보기도 멈춘다
  releaseFloor();
  if (extra.hold) uiPatch({ hold: null });
  const wasBusy = o.roles ? brain.stop() : brain.stopFront();
  const wasSpeaking = isSpeaking();
  stopSpeaking();
  if (!wasBusy) {
    ui("idle", L("멈췄어요.", "Stopped."));
    if (wasSpeaking) emit({ type: "stopped", text: L("말하기 멈춤", "Stopped talking") });
  }
  console.log(o.roles ? "(멈춤: 역할까지)" : "(멈춤: 말과 앞일만, 역할은 그대로)");
  return wasBusy || wasSpeaking || frStopped;
}

// 대시보드 (실시간 화면 + 멈추기 버튼)
// 받아쓰기 1순위: Claude Code의 음성 입력 (숨은 터미널, cc/voice.ts). 아래에서 헬퍼를 띄운 뒤에 켠다.
let ccVoice: CcVoice | null = null;
console.log(`대시보드: ${startDashboard({
  onStop: () => { held = []; return stopAll({ roles: false }); }, // 상자의 멈추기 버튼: 역할은 그대로 (역할은 ?task= 로 하나씩)
  onStopTask: (id) => brain.stopTask(id),
  onCancelRestart: () => cancelRestart(), // 진행 상자의 빨간 중단 버튼
  onOpenTask: (id) => {
    if (id.startsWith("main:")) qfloor.unheard("main"); // 에이드의 버튼으로 답했다
    if (id.startsWith("close:")) return Promise.resolve(closeBox(id.slice(6))); // 상자의 ✕
    if (/^inbox:(now|show|tell)/.test(id) && (isSpeaking() || explaining())) { tour.stop(); narration.clear(); brain.readAsk(null); stopSpeaking(); } // 고른 것을 먼저 읽는다
    if (id.startsWith("inbox:")) return Promise.resolve(inbox.press(id)); // 끝난 일 보고 줄의 "지금 듣기 · 넘기기"
    if (id.startsWith("fr:")) return Promise.resolve(!!firstRunButtons.press(decodeURIComponent(id.slice(3)), { deps: firstRunDeps(), hear: (t) => void handle(t), quiet: quietFirstRun })); // a choice of the first run
    if (id.startsWith("resume:")) return Promise.resolve(resume.press(id)); // 끊긴 일의 "이어서 하기 · 그만두기"
    // 역할 상자의 답 버튼: 읽던 물음은 그만 읽고, 그 앞의 Aide 물음은 대답받은 것으로 본다
    if (id.startsWith("ask:") && isSpeaking()) stopSpeaking();
    return brain.openTask(id);
  },
  onUndoShortcut: () => shortcuts.undo(),
  onContinueOff: () => { continuity.dismiss(); return true; },
  onDictated: (prompt) => ccVoice?.dictated(prompt),
  onSpeed: (speed) => uiPatch({ speed } as any),
  onSettings: (s) => uiPatch({ history: s.showHistory } as any),
  // 지식 지도의 한 걸음: 보드가 그 걸음을 틀 때 그 말을 읽는다 (모델 없이). 사용자가 말하는 중이면 say()가 미뤄 둔다.
  onSay: (text) => { say(text); return true; },
  onTour: (id, state) => narration.beat(id, state),
  // 글자 한마디: 말한 것과 같은 길로 처리한다. 바쁘면 하던 일을 끊고 새 말을 받는다 (끼어들기).
  onHear: (text) => {
    brain.dropPressShot(); // typed words: the screen is taken when they are sent, not at an earlier press
    void handle(text);
    return true;
  },
  // 쓰기 시작(연필): command를 누른 것처럼 말만 멈춘다
  onQuiet: () => {
    const was = isSpeaking();
    stopSpeaking();
    continuity.press(); // the write box opened: same chip as a press
    return was;
  },
  // 리셋: 대화 상태 → 음악 멈춤 → 리허설 장부 되돌리기(통과 기록, 할 일, 보낸 답장) → 브라우저 숨김
  onReset: async () => {
    skills.reset();
    brain.reset();
    uiPatch({ pack: null, role: null, list: null, receipt: null, steps: null });
    emit({ type: "show", view: "close" }); // 커맨드 센터 팝업도 닫는다
    await pauseMedia().catch(() => 0);
    await ensureCommandCenter().catch(() => {}); // 데모 서랍이면 데모용 커맨드 센터(8801)를 띄워 둔다
    const undone = await rollback(undoEffects((l) => console.log(l)), (l) => console.log(l));
    // 늘 듣는 첫 음악을 미리 걸어 둔다: "Some music today" 하면 숨긴 채로 바로 나오게
    const me = memory.me();
    const first = me.tastes[0];
    if (first?.url) await effects.cueMusic(first.url, (me as any).musicVolume ?? 50).catch((e) => console.log(`  (음악 미리 걸기 실패: ${e.message})`));
    await browserWindow("hide").catch((e) => console.log(`  (리셋: 브라우저 숨기기 실패 ${e.message})`));
    console.log(`(처음으로 되돌렸어요${undone.length ? ": " + undone.join(", ") : ""})`);
    return undone;
  },
  // 커맨드 센터의 "다시 켜기": 메인의 restart 도구와 같은 길 (역할 정리, 단계 상자, 켜진 뒤 이어 하기)
  onRestart: ({ force }) => {
    const out = pressRestart({ force });
    console.log(`(커맨드 센터에서 다시 켜기: ${out.restarting ? "시작" : out.asked ? "먼저 물음" : "못 함"})`);
    if (out.restarting) noteCode("사용자가 커맨드 센터의 다시 켜기를 눌러서 코드가 다시 켜는 중이야. restart를 또 부르지 마.");
    return out;
  },
  restarting,
})}`);

// 오른쪽 위 오브에 지금 쓰는 도구를 보여준다
// 활동 상자: 이번 말에서 쓴 도구와 기억. 같은 것은 한 줄로 묶고(×N), 펼치면 상세(주소·경로·미리 보기)가 보인다.
// 비개발자도 알 수 있는 말로 쓰고, 더 깊게는 커맨드 센터의 그 대화에서 본다.
type Note = { pack: string; index: number; text: string; role?: string | null; key?: string | null; title?: string; readonly?: boolean };
/** a row title within 60 characters: a list ("a 1 · b 2") is cut between its parts, not inside a word */
const clipTitle = (t: string) => { if (t.length <= 60) return t; const cut = t.lastIndexOf(" · ", 58); return cut > 20 ? `${t.slice(0, cut)} …` : t.slice(0, 60); };
type Activity = { id: string; kind: "tool" | "memory" | "action" | "ladder"; icon: string; title: string; count: number; details: string[]; link?: string; state: "run" | "done" | "fail"; notes?: Note[] };
let activity: Activity[] = [];
let turnAt = 0;
// 이번 말에서 에이드가 본 화면들 (화면이 바뀌어 다시 찍으면 늘어난다). 상자에서 좌우로 넘겨 본다.
let shots: string[] = [];
// 지금 일하는 머리: 모델과 컴퓨터 유즈. 사다리를 오르면 바뀌고, 상자 왼쪽 위 배지로 보인다.
// 래퍼(VS_ARCH=cc)에서는 말을 받는 머리가 메인 세션이다 (2026-11-25: 배지가 Haiku로 남아 있었다)
const FRONT = process.env.VS_ARCH === "cc" ? (process.env.VS_MAIN_MODEL ?? "sonnet") : (process.env.VS_FRONT_MODEL ?? "haiku");
const modelName = (m: string) => { const x = String(m ?? "").toLowerCase(); return x.includes("opus") ? "Opus" : x.includes("sonnet") ? "Sonnet" : x.includes("haiku") ? "Haiku" : String(m ?? ""); };
let engine = { model: modelName(FRONT), cu: false };
const tilde = (p: string) => String(p ?? "").replace(process.env.HOME ?? "~", "~");
const base = (p: string) => String(p ?? "").split("/").filter(Boolean).pop() ?? "";
const host = (u: string) => { try { return new URL(u).host; } catch { return String(u ?? "").slice(0, 40); } };
function describeTool(e: any): Omit<Activity, "id" | "count" | "state"> {
  const n = String(e.tool ?? "").replace(/^mcp__.*?__/, "");
  const a = e.args ?? {};
  // 래퍼(cc): Claude가 실제로 쓴 도구에 에이드가 붙인 이름을 그대로 보여 준다 (지도 부르기, 칸 채우기 …)
  if (e.label) return { kind: "tool", icon: String(e.icon ?? "sf:wrench.and.screwdriver.fill"), title: clipTitle(String(e.label)), details: Array.isArray(e.details) ? e.details.map(String) : [e.role ? String(e.role) : "", String(e.detail ?? "")].filter(Boolean) };
  if (e.tool === "skill") return { kind: "tool", icon: "sf:bolt.fill", title: String(e.text ?? "").replace(/^코드:\s*/, "").replace(/\s*\(.*\)\s*$/, ""), details: (String(e.text).match(/\((.*)\)\s*$/) ?? [])[1] ? [(String(e.text).match(/\((.*)\)\s*$/) as any)[1]] : [] };
  if (n === "Read") {
    const p = tilde(a.file_path);
    const mine = /^~\/\.aide\/|resume/i.test(p); // 내 기억·자료 서랍이면 기억으로 본다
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
    if (d.count == null) same.count += 1; // 같은 도구를 또 쓰면 ×N
    for (const t of d.details) if (t && !same.details.includes(t)) same.details.push(t);
    same.details = same.details.slice(-8);
    same.state = state;
  } else activity.push({ ...d, id, count: d.count ?? 1, details: d.details.filter(Boolean), state });
  uiPatch({ activity, turnAt } as any);
}
/** 행동 칩: key가 같으면 그 칩을 바꾼다 (도는 중 → 끝남·실패). 다른 칩의 상태는 건드리지 않는다. */
function upsertAction(e: any, kind: "action" | "ladder") {
  const id = `${kind}|${e.id ?? e.text}`;
  const d: Activity = { id, kind, icon: e.icon ?? (kind === "ladder" ? "sf:arrow.up.circle.fill" : "sf:bolt.fill"), title: String(e.text ?? ""), count: 1,
    details: Array.isArray(e.details) ? e.details.map(String).slice(0, 40) : [], state: e.state ?? "done" };
  const i = activity.findIndex((x) => x.id === id);
  if (i >= 0) activity[i] = d; else activity.push(d);
  uiPatch({ activity, turnAt } as any);
}
// 역할 상자: 일하는 역할마다 하나. 작업 번호(task)로 나눈다: 같은 역할이 두 공고를 맡으면 상자도 둘.
type RoleBox = { id: string; pack: string; role: string; title: string; state: "run" | "done" | "fail" | "ask"; steps: Activity[]; reply: string; gather: boolean; open?: string; model?: string; asks?: boolean;
  /** 물음으로 끝난 상자 (src/asks.ts): 상황 설명, 답 버튼 둘, 지금 읽어 준 물음인지, 사용자의 답, 누가 이어받았는지 */
  context?: string; body?: string; yes?: string; no?: string; listening?: boolean; answer?: string; takenBy?: string[]; skipped?: boolean; stale?: boolean;
  /** its end report waits in the inbox, not heard yet: shown "보고 대기", kept until heard (src/inbox.ts waiting) */
  unheard?: boolean;
  /** the waiting report's row id and whether its tour is ready: the card carries "지금 듣기 · 넘기기" (box-tidy) */
  hear?: { key: string; tour: boolean };
  askedAt?: number; since?: number };
const roles = new Map<string, RoleBox>();
/** The first run's played Coder, Designer and Applier (src/first-run-card.ts exampleCards): cards only, nothing works behind them */
const isExample = (id: string) => id.startsWith("example-");
// 카드는 쌓이지 않는다 (2026-12-09, src/box-tidy.ts): 답했거나 바뀐 것은 바로 치우고, 오래 답 없는 물음은 보관함(커맨드 센터의
// 확인 필요)으로 옮긴다.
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
// 못 들은 보고가 있는 역할 상자는 끝난 일로 치지 않는다 (2026-12-07, 이유: 보고를 안 들은 일은 끝난 것으로 보지 않는다). 대기함에 보고가 남아 있는 동안 그 상자는
// "보고 대기"로 남는다: 새 말이 와도 지우지 않고, 에이드가 다시 켜져 상자가 없으면 대기함의 이름과 제목으로 다시 만든다.
// 보고를 들으면(또는 상자에서 답해 대기함에서 빠지면) 보통의 끝난 상자가 되어 다음 말에 치워진다. 사용자는 상자를 직접 접거나 숨길 수 있다.
function syncUnheard() {
  let waiting: ReturnType<Inbox["waiting"]>;
  try { waiting = inbox.waiting(); roles.size; } catch { return; } // 켜지는 중: 상자 목록이 아직 없다 (아래에서 다시 부른다)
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
/** The buttons on the first run's cards: nothing real is behind an example card, and the first request is stopped where it runs */
{
  const stopTask = brain.stopTask.bind(brain), press = inbox.press.bind(inbox);
  brain.stopTask = (id) => isExample(id) ? closeBox(id) : id.startsWith("first-run-") ? firstRunTalk.cancel() : stopTask(id);
  inbox.press = (id) => {
    if (!id.endsWith(`:${firstRunCard.EXAMPLE_ROW}`)) return press(id);
    const s = firstRunCard.step(); // the example Designer's "Tour, Tell me, Skip"
    if (id.startsWith("inbox:tell:")) { if (isSpeaking()) stopSpeaking(); return firstRunTalk.tellMe(firstRunDeps()); }
    return !!s && s.step === "yours" && firstRunCard.move(firstRunCard.keyOf(s), id.startsWith("inbox:skip:") ? "start/pick" : "yours/t1");
  };
}
/** 상자 닫기 = "안 할래" (2026-12-07, 이유: 하지 않겠다고 한 것은 닫을 수 있게). 상자의 ✕와 메인의
 *  question 도구 close가 같은 길이다. 상자, 대기함의 보고, 미뤄 둔 말, 열린 물음에서 빠지고(승인이 아니다), 일하는 중이면 멈춘다.
 *  기록은 남고, 지원서를 채우던 탭은 닫지 않는다. */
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
  if (id.startsWith("prefill:")) closedPrefills.add(id); // 따로 도는 프로세스: 상자만 치운다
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
  const list = [...roles.values()].map((r) => ({ ...r, steps: r.steps.slice(-30) }));
  uiPatch({ roles: list.length ? list : null } as any);
  saveBoxes(BOXES, list.filter((r) => !isExample(r.id))); // 다시 켜도 같은 상자가 같은 순서로 (src/box-store.ts)
}
process.on("exit", () => saveBoxes(BOXES, [...roles.values()].filter((r) => !isExample(r.id)).map((r) => ({ ...r, steps: r.steps.slice(-30) }))));
// 다시 켜졌을 때: 끄기 전의 상자(물음, 끝난 상자, 보고 대기)를 같은 순서로. 일하던 역할은 이어하기가 새 상자로 띄운다
// 기다린 시간은 끄기 전 그대로 (2026-12-09: 켤 때마다 '지금'으로 덮어써서 30분 정리가 다시 0부터 셌다). 물은 시각이 없는 옛 카드는
// 그 일이 끝난 시각 (src/settled.ts)
{
  const ended = new Map<string, number>();
  try { for (const t of taskLog.latest()) ended.set(t.id, Date.parse(t.at) || 0); } catch {}
  for (const b of keptBoxes) {
    const r = b as unknown as RoleBox;
    roles.set(b.id, { ...r, since: r.since ?? Date.now(), ...(r.state === "ask" && !r.askedAt && ended.get(b.id) ? { askedAt: ended.get(b.id) } : {}) });
  }
}
syncUnheard(); // 다시 켜졌을 때: 이어받은 못 들은 보고의 상자
pushParked();
// 끄기 전에 이미 처리된 것은 다시 나오지 않는다 (src/settled.ts): 대기 보고를 지금 상태로 고치고 갈래로 묶은 뒤, 이어서 맡긴 물음과
// 지난 다시 켜기 물음을 닫는다 (닫힌 물음의 카드는 ask_state로 치워진다)
try { inbox.refresh(); brain.settleKnown(settleFacts()); } catch (e: any) { console.log(`(다시 켠 뒤 정리 실패: ${e.message})`); }
/** 오래 답 없는 물음은 보관함으로. 맡긴 일 기록이 있는 것만: 커맨드 센터가 보여 줄 수 있어야 상자에서 뺀다 */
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
  // 커맨드 센터에서 넘긴 것은 보관함에서도 뺀다
  const seen = new Map<string, number>();
  for (const n of readNotes(memory.AIDE_HOME()) as any[]) if (n.kind === "seen") seen.set(n.task, Date.parse(n.at) || 0);
  for (const p of [...archive.items]) if ((seen.get(p.id) ?? 0) > p.at) unpark(p.id);
}
setInterval(() => { try { tidy(); } catch (e: any) { console.log(`(상자 정리 실패: ${e.message})`); } }, 5000).unref();

// 아침 정리: 하루의 첫 말 뒤 조용해지면, 하루 넘게 답 없는 물음을 한 번에 묻는다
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
// Claude 로그인이 끝남 (src/login.ts): 코드가 알아보고 묻는다. "네"면 로그인 화면을 열고, 되면 메인과 받아쓰기를 다시 연다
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
    // 로그인 화면은 에이드가 직접 연다: launchd 아래에서 claude가 스스로 연 브라우저는 뜨지 않았다 (2026-12-10).
    // claude는 BROWSER에 적힌 프로그램에 주소를 넘긴다: 그 주소를 파일로 받아 여기서 연다
    const dir = resolve(memory.AIDE_HOME(), "work", "login"), sh = resolve(dir, "browser.sh"), urlFile = resolve(dir, "url");
    mkdirSync(dir, { recursive: true }); try { rmSync(urlFile, { force: true }); } catch {}
    writeFileSync(sh, `#!/bin/sh\nprintf '%s' "$1" > '${urlFile}.tmp' && mv '${urlFile}.tmp' '${urlFile}'\n`, { mode: 0o755 });
    const p = spawn(CLAUDE_BIN, ["auth", "login"], { stdio: ["ignore", "pipe", "pipe"], env: { ...claudeEnv(), BROWSER: sh } });
    const watch = setInterval(() => {
      let url = ""; try { url = readFileSync(urlFile, "utf8").trim(); } catch {}
      if (!/^https:\/\//.test(url)) return;
      clearInterval(watch); try { rmSync(urlFile, { force: true }); } catch {}
      console.log("  (로그인 화면을 브라우저에 엶)");
      // 기본 브라우저로 연다. Chrome이 둘 떠 있으면 (사용자의 것과 에이드 전용) macOS가 응답 없는 쪽에 보내 실패했다 (-1712):
      // 그때는 Chrome 실행 파일에 주소를 넘긴다 (기본 프로필로 떠 있는 사용자의 Chrome이 받아 새 탭으로 연다)
      const o = spawnSync("/usr/bin/open", [url], { encoding: "utf8", timeout: 10_000 });
      if (o.status === 0) return;
      console.log(`  (기본 브라우저로 열기 실패 ${o.status}: ${String(o.stderr).trim().slice(0, 120)})`);
      const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
      if (existsSync(chrome)) { const c = spawn(chrome, [url], { stdio: "ignore", detached: true }); c.on("exit", (code) => {
        console.log(`  (사용자 Chrome에 넘김: ${code})`);
        // 그 Chrome을 앞으로: 전용 Chrome(--user-data-dir)이 아닌 쪽
        const pid = spawnSync("/bin/sh", ["-c", "ps -axo pid=,command= | grep '[G]oogle Chrome.app/Contents/MacOS/Google Chrome' | grep -v -- '--user-data-dir' | grep -v -- '--type=' | awk '{print $1}' | head -1"], { encoding: "utf8" }).stdout.trim();
        if (/^\d+$/.test(pid)) spawnSync("/usr/bin/osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`], { timeout: 5000 });
      }); c.unref(); }
    }, 200);
    p.on("exit", () => clearInterval(watch));
    const seen = (d: unknown) => { const t = String(d).replace(/https?:\/\/\S+/g, (u) => u.split("?")[0] + "?…").trim(); if (t) console.log(`  (로그인 명령: ${t.slice(0, 300)})`); };
    p.stdout!.on("data", seen); p.stderr!.on("data", seen);
    p.on("exit", (c, sig) => console.log(`  (로그인 명령 끝: ${c ?? sig})`));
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
function addRoleStep(r: RoleBox, d: Omit<Activity, "id" | "count" | "state">, state: "run" | "done" = "run") {
  r.steps = r.steps.map((x) => (x.state === "run" ? { ...x, state: "done" as const } : x));
  const id = `${d.kind}|${d.title}`;
  const same = r.steps.find((x) => x.id === id);
  if (same) { same.count += 1; same.state = state; for (const t of d.details) if (t && !same.details.includes(t)) same.details.push(t); same.details = same.details.slice(-8); }
  else r.steps.push({ ...d, id, count: 1, details: d.details.filter(Boolean), state });
  pushRoles();
}
/** The card at a place of the first run (src/first-run-card.ts): the row that says what Aide does now, the Why line, the project
 *  tab, the key hint (the keyboard, at the first ask) and the played role cards. "": the first run is over. */
function dressFirstRun(key: string) {
  const look = firstRunCard.lookOf(key), was = JSON.stringify([...roles.values()].filter((r) => isExample(r.id)));
  firstRunLeads = firstRunTalk.leading();
  activity = activity.filter((x) => x.id !== "first-run" && (x.kind !== "memory" || key === "name/hi"));
  if (["see/", "project/", "project/programs", "change/", "start/pick"].includes(key)) { heard = ""; shots = []; uiPatch({ shot: null, shots: null } as any); } // a new part: the last words and picture go
  if (look) activity.unshift({ id: "first-run", kind: "action", icon: `sf:${look.icon}`, title: look.title, count: 1, details: [], state: look.over ? "done" : "run" });
  for (const id of [...roles.keys()]) if (isExample(id)) roles.delete(id);
  for (const c of firstRunCard.exampleCards(key).reverse()) roles.set(c.id, { ...c, since: Date.now() });
  uiPatch({ activity: activity.length ? activity : null, turnAt, why: look?.why ?? null, keyhint: look?.hint ?? null,
    ...(key === "start/job" || key === "start/end" ? {} : { pack: look?.pack ?? null }) } as any); // at the job the tab is the user's own project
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
    // 새 말: 지난 활동·팩·모자를 치운다 (이번 말에서 다시 정해진다)
    activity = []; turnAt = e.at ?? Date.now(); spokenSoFar = []; queued = []; queuedBy = []; delete extra.said; delete extra.sayTo; delete extra.sayBy; delete extra.reading; delete extra.sayMs; delete extra.sayAt; shots = [];
    // 끝난 역할 상자는 새 말이 오면 치운다 (아직 일하는 역할은 남는다)
    // 단, "열어서 보기"가 달린 지원서 상자는 사용자가 볼 때까지 남는다 (보내면 버튼이 빠지고 그 다음 말에 치운다)
    // 답을 기다리는 상자(물음으로 끝남)도 남는다: 답을 받아 그 역할이 다시 일하면 run이 된다
    // 못 들은 보고가 대기함에 있는 상자(unheard)도 남는다: 보고를 들을 때까지 끝난 일이 아니다
    for (const [id, r] of roles) if (r.state !== "run" && r.state !== "ask" && !r.open && !r.unheard && !isExample(id) && !held.some((h) => h.by === id)) roles.delete(id); // 미뤄 둔 말이 있는 상자는 그 말을 할 때까지 남는다
    pushRoles(); engine = { model: modelName(FRONT), cu: false };
    uiPatch({ activity: null, pack: null, role: null, ask: null, turnAt, shots: null, shot: null, engine } as any);
    if (undoChip) { upsertAction(undoChip, "action"); undoChip = null; }
  }
  // 뒤에서 늦게 끝난 칩(스킬 판단 등)은 그 말이 지났으면 상자에 넣지 않는다 (기록에는 남는다)
  // 역할의 시작 칩은 그 역할의 상자가 대신한다
  if (e.type === "action" && !(e.turn && e.turn !== turnAt) && !String(e.id ?? "").startsWith("role-")) upsertAction(e, "action");
  if (e.type === "role" && e.task) {
    const r = roles.get(e.task);
    const model = e.model ? modelName(e.model) : undefined;
    unpark(String(e.task));
    if (r) { r.state = "run"; r.title = e.title || r.title; r.gather = !!e.gather; r.reply = ""; r.asks = false; r.model = model ?? r.model;
      r.context = r.body = r.yes = r.no = undefined; r.listening = r.skipped = r.stale = false; r.takenBy = undefined; } // answer는 남는다: 이어서 일하는 상자 위의 "답: 네"
    else roles.set(e.task, { id: e.task, pack: e.pack ?? "", role: e.role ?? "Aide", title: e.title ?? "", state: "run", steps: [], reply: "", gather: !!e.gather, model });
    pushRoles(); // 역할이 일을 시작해도 에이드의 상태(듣는 중·쉬는 중)는 그대로 둔다: 일하는 것은 역할 상자에 보인다
  }
  // a role that speaks gets its box text from caption() (see say); role_words is for roles that only write
  // (role_words: no longer shown, 2026-12-05: a role's box carries no words)
  // Aide 자신의 대답에 달린 버튼 (지식 지도). 빈 글이면 뺀다. 역할의 답 버튼은 그 역할 상자에 있다.
  if (e.type === "offer" && e.task) {
    offers.delete(String(e.task));
    if (e.label) offers.set(String(e.task), { task: String(e.task), label: String(e.label), role: String(e.role ?? "") });
    pushOffers();
  }
  // 지원서를 다 채운 Writer의 상자에 버튼 (열어서 보기). 빈 글이면 버튼을 뺀다 (다시 일하거나 보냈을 때)
  if (e.type === "role_open" && e.task) { const r = roles.get(e.task); if (r) { r.open = String(e.open ?? "") || undefined; pushRoles(); } }
  if (e.type === "role_end" && e.task) {
    const r = roles.get(e.task);
    // 물음으로 끝난 역할: "끝남"이 아니라 "답을 기다림" (그 물음이 상자에 보인다). 답을 받아 이어서 일하면 다시 run
    if (r) { r.asks = !!e.asks; r.state = e.status !== "completed" ? "fail" : e.asks ? "ask" : "done"; r.reply = e.asks ? String(e.ask ?? "") : r.reply; r.steps = r.steps.map((x) => ({ ...x, state: x.state === "run" ? "done" : x.state }));
      r.context = e.asks ? String(e.context ?? "") : undefined; r.body = e.asks ? String(e.body ?? "") : undefined; r.yes = e.asks ? String(e.yes ?? "") : undefined; r.no = e.asks ? String(e.no ?? "") : undefined; r.answer = undefined; r.askedAt = e.asks ? Date.now() : undefined; pushRoles(); }
  }
  // 열린 질문의 상태 (cc/main.ts): 듣는 중 → 답함(같은 역할이 이어서 · 다른 역할이 받음) · 건너뜀 · 지난 세션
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
    // 답한 일의 보고가 아직 줄에 있으면 더 묻지 않는다
    if ((e.state === "same" || e.state === "handed" || e.state === "skipped") && e.answer) inbox.drop(String(e.task));
    // 답했거나 건너뛰었거나 바뀐 물음의 카드는 바로 닫는다 (같은 역할이 이어서 하는 "same"은 그 카드가 일한다)
    if (e.state === "same" || e.state === "handed" || e.state === "skipped") unpark(String(e.task));
    const closed = roles.get(String(e.task));
    if (closed && (e.state === "handed" || e.state === "skipped") && gone(closed)) { roles.delete(closed.id); pushRoles(); }
  }
  // 코드가 일이 끝난 것을 봤다 (그 지원서를 사용자가 보냄, cc/main.ts watchSent): 그 보고는 대기에서 스스로 빠진다 (물음은 남는다)
  if (e.type === "work_done" && e.task) inbox.settled(String(e.task), String(e.why ?? ""));
  if (e.type === "work_done" && e.task) { // 보낸 지원서의 카드는 지나간 것
    const r = roles.get(String(e.task));
    if (r && r.state !== "ask") { r.open = undefined; if (gone(r)) { roles.delete(r.id); pushRoles(); } }
  }
  // 화면 위 클릭 (desktop_click): 검은 커서를 그 자리로 (Aide.app이 그린다)
  if (e.type === "pointer") uiPatch({ pointer: { x: e.x, y: e.y, at: e.at } } as any);
  if (e.type === "ladder") {
    engine = { model: modelName(e.model), cu: !!e.cu };
    uiPatch({ engine } as any);
    upsertAction({ id: `ladder-${e.model}-${e.cu}`, text: String(e.text ?? ""), state: "done", icon: e.cu ? "sf:cursorarrow.rays" : "sf:arrow.up.circle.fill",
      details: [`${modelName(e.model)}${e.cu ? " · computer use" : ""}`] }, "ladder");
  }
  // 역할의 모델은 그 역할 상자에 보인다 (2026-12-05): Aide 상자의 배지는 메인의 모델 그대로
  // 에이드가 지원서 칸을 물을 때: 선택지는 목록으로, 없으면 입력칸에 그 칸 이름을 띄운다
  if (e.type === "ask") uiPatch({ list: e.items?.length ? { title: e.title, items: e.items } : null, ask: { field: e.title } } as any);
  // 팩 탭은 Aide 상자에 (그 팩 안에서 일한다). 모자는 역할 상자마다 따로 쓴다: Aide 상자는 Aide 모자 그대로
  if (e.type === "role") uiPatch({ pack: e.pack ?? null, role: e.task ? null : e.role ?? null });
  if (e.type === "memory") {
    // 기억: 출처 한 줄, 펼치면 판단 근거가 된 메모 전부 (그 자리에서 고친다). 메모 목록이 없는 기억(남기기 등)은 본문 한 줄.
    const notes: Note[] | undefined = Array.isArray(e.notes) ? e.notes : undefined;
    const details = notes ? [] : Array.isArray(e.details) && e.details.length ? e.details.map(String) : e.title && e.title !== e.text ? [String(e.text ?? "")] : [];
    addActivity({ kind: "memory", icon: "sf:brain", title: e.title ?? e.text, count: e.count ?? 1, details, notes, link: e.link }, "done");
  }
  // 에이드가 본 화면: 말할 때마다 찍은 것, 그리고 도구(look)가 다시 찍은 것. 카드 오른쪽 아래에 작게 보인다.
  if ((e.type === "shot" || e.type === "result") && e.shot) {
    const p = shotPath(String(e.shot));
    if (!shots.includes(p)) shots = [...shots, p].slice(-8);
    uiPatch({ shot: p, shots } as any);
  }
  if (e.type === "tool") {
    const r = e.task ? roles.get(e.task) : undefined;
    if (r) addRoleStep(r, describeTool(e), e.done ? "done" : "run"); // 역할이 쓴 도구는 그 역할의 상자에 (에이드의 상태는 바꾸지 않는다)
    else if (!movesAide(e)) addActivity(describeTool(e), "done"); // 이미 끝난 줄(들고 온 기억), 주인을 못 찾은 역할의 도구(src/cc/role-owner.ts): 에이드의 상태를 바꾸지 않는다
    else { addActivity(describeTool(e), "run"); ui(lastMode === "speaking" ? "speaking" : "thinking"); }
  }
  if (e.type === "result" || e.type === "think") {
    tool = "";
    settleActivity();
    if (!isSpeaking()) ui("thinking");
  }
  if (e.type === "done" || e.type === "stopped" || e.type === "error") settleActivity();
  // 역할이 말없이 끝났으면 (실패, 멈춤) 여기서 쉬는 중으로 돌아간다
  if (e.type === "done" && lastMode === "thinking" && !stillWorking() && !isSpeaking()) ui("idle");
  if (e.type === "stopped") ui("idle", L("멈췄어요.", "Stopped."));
});

// "멈춰", "그만", "stop" 같은 말이면 멈추기만 한다 (src/stop-words.ts, D100): 맨 "stop"은 에이드가 앞에서 하던 것만,
// "stop the coders", "다 멈춰"처럼 역할을 말했을 때나 "뒤의 코더도 멈출까요?"에 "네"일 때만 역할까지
const runningRoles = () => [...roles.values()].filter((r) => r.state === "run" && !isExample(r.id)).length;
qfloor.own("stoproles", (a) => {
  if (a !== "yes") return L("뒤에서 일하는 역할은 그대로 둬.", "The roles at work go on.");
  stopAll({ roles: true });
  return L("뒤에서 일하던 역할도 멈췄어.", "The roles at work are stopped too.");
});

let busy = false;
/** 사용자의 말 하나. 처리하는 동안(대답까지)은 사용자 차례라 역할의 말은 미뤄 둔다. 새 말이 왔으니 지난 말에 대한 Aide의 대답(미뤄 둔 것)은 버린다. */
async function handle(text: string, o: { plain?: boolean; note?: string } = {}) {
  if (!text.trim()) return;
  // 다시 켜는 중의 말은 차례를 열지 않고 받아 둔다 (D73). "멈춰"는 바로: 다시 켜기를 멈춘다
  if (restarter.holding() && !stopKind(text)) {
    holdWords(text);
    brain.dropPressShot();
    releaseFloor();
    heard = text;
    setMode("idle");
    ui("idle", (process.env.VS_LOCALE ?? "ko").startsWith("en") ? "Got it. I'll handle it after the restart." : "받아 뒀어요. 켜진 뒤에 처리할게요.");
    console.log(`  (다시 켜는 중이라 받아 둠: ${text})`);
    return;
  }
  if (!text.startsWith("[")) koreanAsked = /[가-힣]/.test(text); // the user wrote in Korean: only then may the reply be Korean (src/en-guard.mjs) // "[답] …" 같은 버튼 말은 치지 않는다
  held = held.filter((h) => !h.stale);
  // 고른 보고를 아직 말하기 전에 새 말이 왔다: 새 대답 뒤에 붙어 나오지 않게 줄 맨 앞으로 되돌린다
  for (const h of held.filter((h) => h.direct && h.by === REPORT_BY).reverse()) inbox.putBack(h.text);
  held = held.filter((h) => !(h.direct && h.by === REPORT_BY));
  inTurn++;
  try { await handleTurn(text, o); } finally { inTurn--; releaseFloor(); }
}
async function handleTurn(text: string, o: { plain?: boolean; note?: string } = {}) {
  // "이건 아니야" right after a shortcut is the undo, not new words for the main; other words take the mark away
  if (!o.plain && (await shortcuts.heard(text))) return void releaseFloor();
  if (o.plain) shortcuts.mark(null);
  // what these words continue: a fresh start (✕ on the chip) or a sentence that trails off is told to the main with them
  const cnote = o.plain ? undefined : continuity.take(text);
  if (cnote) o = { ...o, note: [o.note, cnote].filter(Boolean).join("\n") };
  revokeSendYes(); // the user said something new: an unused yes to sending is taken back (cc/main.ts records the next one)
  const sk = stopKind(text);
  if (sk) {
    held = []; // "멈춰"는 미뤄 둔 말도 하지 않는다
    releaseFloor();
    if (sk === "roles") { stopAll({ roles: true }); return; } // "stop the coders", "다 멈춰": 뒤에서 일하는 역할까지
    stopAll({ roles: false, restart: true }); // 맨 "stop": 말·스킬·둘러보기·메인 차례만. 역할 카드는 계속 돈다 (D100)
    const n = runningRoles();
    if (n && !qfloor.open()) {
      const ko = !(process.env.VS_LOCALE ?? "ko").startsWith("en");
      const q = ko ? `멈췄어요. 뒤에서 일하는 역할 ${n}개도 멈출까요?` : `Stopped. Also stop the ${n} background ${n === 1 ? "coder" : "coders"}?`;
      qfloor.asked({ id: `stoproles-${Date.now()}`, kind: "stoproles", text: q, by: "aide:stop", holdMs: qfloor.MAIN_HOLD_MS });
      say(q, false, "aide:stop");
    }
    return;
  }
  // 대기함·이어하기가 물은 것에 맨 "네"/"아니요": 모델 없이 바로, 버튼과 같은 길 (바로가기로 보인다). 다른 말은 메인이
  // 직전 물음 메모와 함께 받는다 (src/floor.ts note, cc/main.ts)
  const fq = o.plain ? null : qfloor.current();
  // These words may answer another open question: a yes to it must not also leave a send (or connect) question waiting
  if (fq && !(fq as { stale?: boolean }).stale) { firstRunTalk.dropSend(); }
  const took = o.plain ? null : qfloor.reply(text);
  if (took && fq) {
    releaseFloor();
    if (isSpeaking()) stopSpeaking();
    emit({ type: "turn", text }); emit({ type: "heard", text });
    const ko = !(process.env.VS_LOCALE ?? "ko").startsWith("en");
    // "새로 열까요?"에는 되돌리는 칩을 달지 않는다: 닫은 대화는 다시 이어지지 않는다. 대신 한 문장으로 답한다
    if (fq.kind === "fresh") say(qfloor.bare(text) === "yes" ? (ko ? "네, 다음 말부터 새 대화예요." : "Okay, your next words start a new conversation.") : (ko ? "네, 이대로 이어 갈게요." : "Okay, we carry on here."));
    else shortcuts.mark({ route: fq.kind, text, label: took.took });
    if (fq.kind === "inbox" && qfloor.bare(text) === "no") say(ko ? "네, 상자에 남겨 둘게요." : "Okay, it stays in the box.");
    noteCode(`사용자 대답: "${text}" → 코드가 받음 (${fq.text}): ${took.took}`);
    emit({ type: "done", text: `${fq.kind}: ${took.took}` });
    return;
  }
  // 끼어들기: 생각·작업 중에 새 말(목소리든 글자든)이 오면 하던 일과 말을 끊고 새 말을 받는다
  // (설계: 커맨드를 다시 누르면 하던 말을 멈추고 새 말을 듣는다) 뒤에서 일하는 역할은 계속하고, 메인의 차례만
  // 끊는다. 메인이 1.5초 안에 멈추지 않으면 메인을 다시 띄운다 (cc/main.ts interrupt). 새 말은 버리지 않는다.
  if (busy) {
    console.log("(끼어들기: 하던 말과 차례를 멈추고 새 말을 받아요)");
    cancelReplay();
    if (extra.hold) uiPatch({ hold: null });
    stopSpeaking();
    await brain.interrupt();
    for (let i = 0; busy && i < 100; i++) await new Promise((r) => setTimeout(r, 100));
    if (busy) return console.log("(아직 멈추는 중이에요. 다시 말해 주세요)");
  }
  if (isSpeaking()) stopSpeaking();
  recorder.note(text); // 녹화 중이면 들은 말도 기록 (켜고 끄는 말은 빠짐)
  busy = true;
  thinking = true;
  heard = text;
  partial = "";
  releaseFloor();
  ui("thinking", "");
  console.log(`사용자: ${text}`);
  const t0 = Date.now();
  try {
    skillReply = [];
    if (extra.steps) uiPatch({ steps: null }); // 지난 작업 단계는 새 말이 오면 치운다
    // First run (src/first-run-talk.ts): while the welcome page is on, its two paths take the words (a task, the answer to
    // a task's question, "where were we?"). On a home where the first run is over this is null at once and nothing changes.
    // The work runs on without holding the turn: the user can talk (to the normal Aide) or say stop while it runs.
    const fr = o.plain ? null : firstRunTalk.heard(text, { ...firstRunDeps(), see: () => brain.snap().then((s) => s?.png ?? null) });
    if (fr) {
      emit({ type: "turn", text });
      emit({ type: "heard", text });
      void fr.catch((e) => console.log(`  (first run: ${e?.message ?? e})`)).finally(() => { if (!isSpeaking() && lastMode === "thinking" && !busy) ui("idle"); emit({ type: "done", text: "Done", ms: Date.now() - t0 }); });
      return;
    }
    const m = o.plain ? null : skills.match(text);
    if (!m && extra.hold) uiPatch({ hold: null }); // 기다리던 대답이 아닌 말이면 상자를 붙잡아 두지 않는다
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
    if (extra.list) uiPatch({ list: null }); // 스킬이 못 받은 말이면 지난 목록(예: 음악 고르기)은 치운다
    // 그 사이 코드가 한 말과 받은 대답 (위 noteCode): 메인에게 가는 말에만 붙인다 (코드가 받은 말이면 다음 차례까지 쌓인다)
    const ctalk = takeCodeTalk();
    if (ctalk) o = { ...o, note: [ctalk, o.note].filter(Boolean).join("\n") };
    await brain.turn(text, o.plain || o.note ? o : undefined);
  } catch (err: any) {
    console.log(`  (오류: ${err.message})`);
    emit({ type: "error", text: err.message });
    say(/^ko/i.test(String(process.env.VS_LOCALE ?? (settings() as any).locale ?? "")) ? `문제가 생겼어요. ${err.message.slice(0, 80)}` : "Sorry, something went wrong there.");
  } finally {
    busy = false;
    thinking = false;
    if (!isSpeaking() && !firstRunTalk.thinkingNow()) ui("idle"); // 맡긴 역할이 뒤에서 일해도 에이드는 다음 말을 받을 준비가 된 상태로
    console.log(`  (${Date.now() - t0}ms)\n`);
  }
}

if (process.argv.includes("--text")) {
  const rl = createInterface({ input: process.stdin });
  console.log("글자로 말하세요. (Ctrl-D로 종료)");
  for await (const line of rl) await handle(line);
  process.exit(0);
}

// 음성 모드: fn 헬퍼 앱을 띄우고, 헬퍼가 쓰는 이벤트 파일을 따라 읽는다.
const APP = resolve(process.env.HOME ?? "", "Applications/Aide.app");
if (!existsSync(APP)) {
  console.error("헬퍼 앱이 없어요. 먼저 실행하세요: helper/build-app.sh");
  process.exit(1);
}
// 이전 실행에서 남은 헬퍼가 있으면 정리한다 (둘이 돌면 fn이 두 번 처리된다). 이 홈의 앱만: 다른 홈의 에이드는 건드리지 않는다
const killHelper = () => spawnSync("pkill", ["-f", `${APP}/Contents/MacOS/Aide`]);
// 시험용 (VS_NO_HELPER=1): 상자 앱 없이 켠다. 말은 /api/hear로 넣는다
const NO_HELPER = process.env.VS_NO_HELPER === "1";
if (!NO_HELPER) killHelper();
const EVENTS = resolve("data/fn-events.jsonl");
writeFileSync(EVENTS, "");
// 헬퍼가 죽으면 (예: 오디오 장치 변경) 다시 띄운다. 1분에 5번 넘게 죽으면 포기한다.
let restarts: number[] = [];
function launchHelper() {
  // 상자 글자 언어 (VS_LOCALE > config/settings.json의 locale). open은 환경 변수를 넘기지 않아서 --env로 준다.
  const locale = process.env.VS_LOCALE ?? (settings() as any).locale;
  const envArgs = locale ? ["--env", `VS_LOCALE=${locale}`] : [];
  envArgs.push("--env", `VS_SCREEN=${stageScreen()}`); // 상자를 띄울 무대 화면 (config/settings.json의 screen)
  envArgs.push("--env", `VS_PROJECT=${process.cwd()}`); // 앱이 이 에이드 폴더(config/vocabulary.json)를 찾게: 설치본의 앱은 ~/Applications에 있어 제 위치로 못 찾는다 (16장)
  envArgs.push("--env", `AIDE_HOME=${memory.AIDE_HOME()}`); // 내 낱말 (~/.aide/config/vocabulary.json)
  // the helper writes what macOS allowed into the same Aide home (helper Perms.swift, the welcome page reads it)
  envArgs.push("--env", `AIDE_HOME=${memory.AIDE_HOME()}`);
  const h = spawn("open", ["-n", "-W", ...envArgs, APP, "--stdout", EVENTS, "--stderr", resolve("data/fn-helper.log")], { stdio: "ignore" });
  h.on("exit", () => {
    if (quitting) return;
    restarts = restarts.filter((t) => Date.now() - t < 60_000).concat(Date.now());
    if (restarts.length > 5) {
      console.error("헬퍼가 계속 종료돼요. data/fn-helper.log를 확인하세요.");
      process.exit(1);
    }
    console.error("헬퍼가 종료돼서 다시 띄워요.");
    pressWatch.done();
    ccVoice?.cancel(); // 듣던 중이었으면 Claude Code 쪽 녹음도 끈다
    talkDown = false; transcribing = 0; upAudio.clear(); // 받아쓴 글은 더 오지 않는다: 미뤄 둔 말이 영영 묶이지 않게
    setMode("idle");
    floor = null;
    if (ccPhase !== "off") { ccPhase = "off"; heard = ""; ui("idle"); } // 듣던 자막이 새 상자에 "듣는 중"으로 남지 않게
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
  busy: () => userTalking() || inTurn > 0,
  show: (l) => { if (!floor && lastMode === "idle") ui("idle", l); },
  dress: dressFirstRun,
});
// the presses on the last page and on Program Apply's own page (src/first-job.ts), also after the first run
firstRunTalk.watchJob(firstRunDeps());
qfloor.onAsked(() => { firstRunTalk.dropSend(); });
// the choices of the first run follow the engine: "Which program first?", Allow, Keep or Undo, the ways back
const showChoices = () => {
  const next = firstRunButtons.buttons().filter((b) => b.id !== "stop").map((b) => ({ task: `fr:${encodeURIComponent(b.id)}`, label: b.label, role: "" }));
  if (JSON.stringify(next) === JSON.stringify(firstRunChoices)) return;
  firstRunChoices = next;
  pushOffers();
};
setInterval(() => { try { showChoices(); } catch (e: any) { console.log(`  (first run choices: ${e?.message ?? e})`); } }, 300).unref();
// the real connector list, once at start (about 15 s, in the background)
/** What the first run's work is given: the voice, the card, pages in Aide's own Chrome, role cards */
function firstRunDeps(): firstRunTalk.Deps {
  return { say: sayAlone, quiet: quietFirstRun, speaking: () => isSpeaking() || held.length > 0, card: (l) => ui("thinking", l), openPreview: openInAideChrome, point: pointInAideChrome, front: frontNow, open: async (url: string) => { spawn("open", [url], { stdio: "ignore" }).on("error", () => {}); },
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
// 받아쓰기는 Claude Code의 음성 입력이 먼저다: 구독 로그인으로 Anthropic 서버가 받아쓴다 (Claude 앱의 마이크와 같은 급).
// 글이 안 오면 지금까지처럼 Whisper, 그다음 macOS. 끄려면 VS_CC_VOICE=0.
if (process.env.VS_CC_VOICE !== "0") {
  const lang = String(process.env.VS_STT_LANG ?? process.env.VS_LOCALE ?? (settings() as any).locale ?? "ko").split("-")[0] || "ko";
  uiPatch({ ears: "cc" } as any); // 상자에게: 받아쓰기는 Claude Code가 듣는다 (헬퍼의 마이크가 조용해도 알리지 않는다)
  ccVoice = new CcVoice({ aideHome: memory.AIDE_HOME(), port: DASHBOARD_PORT, language: lang, log: (l) => console.log(l), onPartial: showCcHeard });
  ccVoice.start();
}
process.on("exit", () => {
  quitting = true;
  ccVoice?.stop();
  // 계획한 다시 켜기는 상자 앱을 남긴다: 꺼진 동안 "다시 켜는 중"을 보이고, 새 에이드가 켜질 때 정리하고 새로 띄운다 (D59)
  if (!keepBoxOnExit() && !NO_HELPER) killHelper();
});
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0)); // 정리 작업(헬퍼, 목소리 서버 종료)을 하고 끝낸다
// 이 에이드가 다시 켜기를 restart 도구로 받는다고 적는다: 멈춤 가드가 메인의 직접 재시작 명령을 이리로 돌린다 (src/cc/stopguard.mjs)
restarter.announce();
console.log("오른쪽 command를 누른 채 말하고 떼면 대답해요. 짧게 탭하면 계속 듣고, 다시 탭하면 보내요. (Ctrl-C로 종료)");

// 녹음 하나당 받아쓰기 결과 하나만 쓴다: Whisper가 우선, 실패하거나 비면 macOS 결과
const pendingWhisper = new Map<string, Promise<Heard | null>>();
// 녹음 길이(ms). 긴 말은 macOS 받아쓰기로 넘어가지 않는다: macOS는 쉬었다 말하면 앞의 말을 버려서
// 78초 녹음에서 마지막 한 문장만 돌려줬다 (2026-11-26에 쟀다. 같은 녹음을 Whisper는 5초에 끝까지 받아썼다).
const uttMs = new Map<string, number>();
const LONG_MS = 20_000;
// 같은 녹음을 Claude Code가 받아쓴 글 (없으면 null: 아래의 Whisper·macOS 길로 간다)
const pendingCc = new Map<string, Promise<string | null>>();
// 입력줄의 마이크 버튼으로 켠 녹음: 받아쓴 글을 에이드에게 보내지 않고 입력칸에 넣는다 (보고 고친 뒤 보내기 버튼으로 보낸다)
const draftAudio = new Set<string>();
function toDraft(text: string, notice?: string) {
  console.log(`(입력칸에 넣음: ${text})`);
  brain.dropPressShot();
  releaseFloor();
  heard = ""; // 내 말 칸에 지난 말이 다시 뜨지 않게
  extra.dictated = { text, at: Date.now() };
  setMode("idle");
  ui("idle", notice);
}
// 내 말 칸의 자막은 Claude Code가 들은 낱말이다 (2026-12-05, 이유: Claude Code는 한 단어씩 붙이고 고정하는데, 상자는 macOS 추측을
// 지웠다 다시 쓰고, 뗄 때 마지막 두 글자를 보였다가 전체 문장으로 바꿨다). 숨은 Claude Code 입력칸의 글이 늘어날 때마다 여기로 온다.
// 키를 누르는 동안은 "듣는 중", 뗀 뒤 글이 오기 전까지는 "생각 중"으로 같은 칸을 이어 쓴다. 입력칸에 넣을 말(마이크 버튼)은 뗀 뒤엔 쓰지 않는다.
let ccPhase: "off" | "listening" | "waiting" = "off";
function showCcHeard(text: string) {
  if (ccPhase === "off" || !text) return;
  heard = rewrite(text);
  ui(ccPhase === "listening" ? "listening" : "thinking");
}
// 말하는 동안 상자에 보인 실시간 자막 (헬퍼가 뗄 때 "up"에 실어 보낸다). 긴 말의 받아쓰기가 실패했을 때 들은 데까지를 살린다.
const liveText = new Map<string, string>();
// 뗀 녹음 중 받아쓴 글을 아직 기다리는 것 (사용자 차례가 끝나는 때를 정한다)
const upAudio = new Set<string>();
// Whisper가 무음에서 흔히 지어내는 말 (macOS도 말소리가 없다고 할 때만 버린다)
const WHISPER_SILENCE = /^(감사합니다|고맙습니다|시청해\s*주셔서\s*감사합니다|구독과\s*좋아요.*|네|음+|아+|thank you( for watching)?|thanks( for watching)?|you|bye|okay|ok)[.!?。…~\s]*$/i;

/** 무음에서 Whisper가 지어낸 말로 보이는가: 유튜브 자막 상투구, 같은 소리 반복("아 아 아 아"), 문장부호로 시작 */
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
  // 받아 적은 글은 쓰기 전에 바꿔 적기 단어장을 거친다 (replacements.ts): 메인, 코드 바로가기, 입력칸이 모두 이 글을 본다
  const deliver = (raw: string) => {
    const t = rewrite(raw, ev.text);
    if (t !== raw) console.log(`  (바꿔 적기 전: ${raw})`);
    return draft ? toDraft(t) : void handle(t);
  };
  if (said) {
    pendingWhisper.delete(ev.audio);
    uttMs.delete(ev.audio);
    console.log(`  (Claude Code 받아쓰기${ev.text && ev.text !== said ? ` · macOS: ${ev.text}` : ""})`);
    // macOS보다 먼저 넘길 때는 녹음 파일을 지우지 않는다 (헬퍼가 아직 읽는 중): 그 결과가 온 뒤에 정리한다
    if (!ev.early) keepNewest(resolve(process.env.HOME ?? "", "Library/Caches/aide"), settings().keepRecordings, (f) => /^utt-.*\.(caf|wav)$/.test(f));
    return deliver(said);
  }
  const w = pendingWhisper.get(ev.audio);
  pendingWhisper.delete(ev.audio);
  const long = (uttMs.get(ev.audio) ?? 0) > LONG_MS;
  uttMs.delete(ev.audio);
  let text = "";
  if (w) {
    // 짧은 말: Whisper가 3초 넘게 걸리면 macOS 받아쓰기로 바로 간다 (가끔 Whisper가 10초 넘게 멈춘다).
    // 긴 말: Whisper를 끝까지 기다린다 (macOS 결과는 마지막 문장뿐이라 대신 쓰면 말이 끊긴다).
    const r = ev.text && !long ? await Promise.race([w, new Promise<null>((res) => setTimeout(() => res(null), 3000))]) : await w;
    if (!r && ev.text) console.log(long ? `  (Whisper 실패 → macOS, 긴 말이라 뒷부분만 있을 수 있어요: ${ev.text})` : `  (Whisper 3초 초과 → macOS: ${ev.text})`);
    if (r?.text) {
      text = r.text;
      console.log(`  (Whisper ${r.ms}ms, ${r.lang}${ev.text && ev.text !== r.text ? ` · macOS: ${ev.text}` : ""})`);
    }
  }
  if (!text && ev.text) text = ev.text; // Whisper가 없거나 실패하면 macOS 결과
  // 긴 말인데 Claude Code 받아쓰기가 아무것도 못 줬다: macOS 파일 받아쓰기는 쉬었다 말하면 앞의 말을 버려서 마지막 문장만 남는다
  // (긴 말을 했는데 마지막 한 마디만 보내진 적이 있다). 그 조각을 보내지 않는다. 들은 데까지(실시간 자막과 파일 받아쓰기 중
  // 긴 쪽)를 입력칸에 넣어서, 사용자가 보고 이어서 말하거나 고쳐서 보낸다.
  if (ccVoice && long && (live || text)) {
    const kept = live.length > text.length ? live : text;
    const ko = /^ko/i.test(String(process.env.VS_LOCALE ?? (settings() as any).locale ?? "ko"));
    console.log(`  (긴 말의 받아쓰기가 끊김 → 들은 데까지 입력칸에: 자막 ${live.length}자 · macOS ${text.length}자)`);
    keepNewest(resolve(process.env.HOME ?? "", "Library/Caches/aide"), settings().keepRecordings, (f) => /^utt-.*\.(caf|wav)$/.test(f));
    return toDraft(rewrite(kept, text), ko ? "받아쓰기가 중간에 끊겼어요. 들은 데까지 입력칸에 넣었어요. 이어서 말하거나 고쳐서 보내 주세요." : "Transcription broke off. What I heard is in the input box: keep talking or edit and send it.");
  }
  // 한국어로 쓰는 중: Whisper가 한글 없이 받아썼는데 macOS가 한글로 들었으면 macOS를 믿는다 (예: "그래" → Whisper "Today.")
  if (/^ko/i.test(String((settings() as any).locale ?? "")) && ev.text && /[가-힣]/.test(ev.text) && !/[가-힣]/.test(text)) {
    console.log(`  (Whisper "${text}" 대신 macOS "${ev.text}")`);
    text = ev.text;
  }
  // Whisper는 무음에서 말을 지어낸다 ("!", "감사합니다" 등). 그런 결과는 아무 말도 없던 것으로 본다.
  if (text && !/[\p{L}\p{N}]/u.test(text)) {
    console.log(`  (글자 없는 받아쓰기 버림: "${text}")`);
    text = "";
  }
  const macSilent = !ev.text && /no speech/i.test(ev.error ?? "");
  if (text && macSilent && (WHISPER_SILENCE.test(text.trim()) || whisperMadeUp(text))) {
    console.log(`  (무음에서 지어낸 말 버림: "${text}")`);
    text = "";
  }
  // 내 목소리 녹음은 설정한 개수만 남긴다 (받아쓰기가 끝난 뒤에 정리)
  keepNewest(resolve(process.env.HOME ?? "", "Library/Caches/aide"), settings().keepRecordings, (f) => /^utt-.*\.(caf|wav)$/.test(f));
  if (!text) {
    console.log(`(받아쓰기 실패: ${ev.error ?? "말소리 없음"})`);
    setMode("idle");
    releaseFloor();
    heard = ""; // 듣는 동안 보인 자막을 지운다 (헬퍼는 Claude Code가 들을 때 이 칸을 건드리지 않는다)
    // 말소리가 없었으면 에이드에게 보내지 않고 그렇다고만 알린다
    const silent = !ev.error || /no speech/i.test(ev.error);
    const ko = /^ko/i.test(String(process.env.VS_LOCALE ?? (settings() as any).locale ?? "ko"));
    ui("idle", silent ? (ko ? "입력된 내용이 없어요." : "Nothing was said.") : ko ? "못 알아들었어요." : "Sorry, I didn't catch that.");
    return;
  }
  deliver(text);
}

// 녹음마다 한 번 넘긴다: Claude Code 글이 오면 바로, 못 주면 헬퍼의 "text"(macOS)가 온 뒤에 (heard-first.ts)
const hearing = heardFirst(
  (ev) => {
    // handle()은 부르는 순간 inTurn을 올리므로, 여기서 내려도 대답이 끝나기 전에 미뤄 둔 말이 끼어들지 않는다
    const mine = upAudio.delete(ev.audio);
    void onHeard(ev).finally(() => { if (mine) transcribing = Math.max(0, transcribing - 1); });
  },
  (ev) => {
    if (ev.text) console.log(`  (뒤늦은 macOS: ${ev.text})`);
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
      // 오래된 목록은 치운다: 목록은 방금 루틴이 물었을 때만 보인다
      if (extra.list && Date.now() - listAt > 60_000) {
        uiPatch({ list: null });
        if (skills.state.awaiting === "taste") skills.state.awaiting = undefined;
      }
      setMode("listening");
      firstRunCard.keyHeld(true); // the welcome page lights "Listening" (a no-op after the first run)
      if (extra.keyhint) uiPatch({ keyhint: null } as any); // the hint did its work
      talkDown = true;
      pressWatch.down(); // 뗌 신호가 끝내 안 오면 듣기를 끝낸다
      floor = "listening";
      holdUnspoken(); // 사용자 말이 먼저: 말을 끊고, 역할이 하던 말은 대답 뒤로 미룬다
      heard = ""; // 지난 말이 새 자막 자리에 남지 않게
      ccPhase = ccVoice ? "listening" : "off";
      ccVoice?.down();
      brain.shotAtPress(); // 지금 화면: 사용자가 가리키는 것은 누른 순간의 화면이다
      continuity.press(); // "이어서: …" 칩
      console.log("(듣는 중…)");
    } else if (ev.event === "mic_stuck") {
      pressWatch.micStuck(ev.what);
    } else if (ev.event === "mic_back") {
      pressWatch.micBack();
    } else if (ev.event === "mic_quiet") {
      console.log(`  (헬퍼의 마이크가 조용해요: ${ev.error ?? ""}. 듣기는 그대로 둬요)`);
    } else if (ev.event === "setup") {
      console.log(ev.need ? `권한이 필요해요: ${ev.need} (열린 설정 화면에서 Aide를 허용하세요)` : `권한 허용됨: ${ev.granted}`);
    } else if (ev.event === "ready") {
      console.log("준비됐어요.");
      boxUp = true;
      pressWatch.ready();
      // 지난번에 하다 끊긴 일: 켜질 때 한 번 (상자가 뜬 뒤에 묻는다). 다시 켜기 단계의 "끊긴 일 N개 이어 맡기기" N은 실제로 찾은, 묻지 않고 이어 맡길 일 수
      void resume.scan().then(() => {
        const auto = resume.autoItems;
        restarter.progress?.resumeFound(auto.length);
        try { restartBrief.arm({ done: countDone(taskLog.latest(), bootRestart?.at ?? 0), resuming: auto.length, waiting: inbox.waiting().length }); } catch {}
        if (auto.length && !auto.some((i) => i.kind === "role")) setTimeout(() => restarter.progress?.resumeHanded(), 5000); // 따로 도는 일만이면 메인이 맡지 않는다
      });
      qfloor.reset(); inbox.restarted(); void login.boot(); // 상자가 (다시) 떴다: 아직 한 번도 안 물은 끝난 일 보고만 조용해지면 묻는다
      restarter.progress?.ready(); // 다시 켜기로 켜졌으면 "켜졌어요"를 체크하고 끊긴 일 이어 맡기기로 넘어간다 (D59)
    } else if (ev.event === "cancel") {
      firstRunCard.keyHeld(false);
      setMode("idle"); // 너무 짧게 눌러서 취소됨 · 글을 쓰기 시작해서 말하기 모드가 꺼짐 · 마이크가 죽음
      talkDown = false;
      pressWatch.done();
      ccPhase = "off";
      ccVoice?.cancel();
      brain.dropPressShot();
      floor = null;
      // 상자 파일에 "듣는 중"이 남지 않게. 듣다가 글을 보낸 것("sent")이면 쓰지 않는다: 곧 그 글의 "생각 중"이 온다
      if (ev.reason !== "sent") { heard = ""; ui("idle", ""); }
      if (ev.reason === "mic_dead") console.log(`(마이크에서 소리가 안 들어와서 듣기를 껐어요: ${ev.error ?? ""})`);
    } else if (ev.event === "up") {
      firstRunCard.keyHeld(false);
      // 녹음이 끝나는 즉시 Whisper 받아쓰기를 시작한다 (macOS 받아쓰기는 예비)
      // 기다리는 시간은 녹음 길이에 맞춘다 (78초 녹음에 5초 걸렸다: 길이의 30% + 20초면 넉넉하다)
      uttMs.set(ev.audio, Number(ev.ms) || 0);
      pressWatch.done();
      // 손은 뗐지만 받아쓴 글이 와서 대답이 시작되기까지는 아직 사용자 차례다
      talkDown = false;
      if (!upAudio.has(ev.audio)) {
        upAudio.add(ev.audio); transcribing++;
        const a = ev.audio; // 받아쓴 글이 끝내 안 와도 미뤄 둔 말이 영영 묶이지 않게
        setTimeout(() => { if (upAudio.delete(a)) { transcribing = Math.max(0, transcribing - 1); releaseFloor(); } }, 180_000).unref?.();
      }
      if (ev.draft) draftAudio.add(ev.audio);
      if (ev.live) liveText.set(ev.audio, String(ev.live));
      ccPhase = ccVoice && !ev.draft ? "waiting" : "off";
      // 뗀 순간부터 상자는 "생각 중"에 내 말 그대로 (자막이 아직 없으면 헬퍼가 보이는 것과 같은 "받아쓰는 중…")
      floor = ev.draft ? null : "thinking";
      if (!heard) heard = (process.env.VS_LOCALE ?? "ko").startsWith("en") ? "Transcribing…" : "받아쓰는 중…";
      ui(ev.draft ? "idle" : "thinking", "");
      if (ccVoice) {
        const said = ccVoice.up();
        pendingCc.set(ev.audio, said);
        // 마지막 낱말까지 든 글이 오는 대로 같은 칸에 채운다 (보내는 것은 아래 "text"에서 예전 그대로)
        if (!ev.draft) void said.then((t) => { if (t && floor === "thinking") { heard = rewrite(t); ui("thinking"); } });
        hearing.up(ev.audio, said);
      }
      // noAudio: 헬퍼의 녹음이 없다 (켠 뒤 첫 누름에 마이크가 늦게 켜짐). Claude Code가 들은 것만 쓴다.
      if (whisperReady() && !ev.noAudio) pendingWhisper.set(ev.audio, whisper(ev.audio, 20_000 + Math.round((Number(ev.ms) || 0) * 0.3)));
    } else if (ev.event === "text") {
      hearing.mac(ev);
    }
  }
}, 30); // 누른 것을 빨리 알아야 Claude Code 쪽 녹음도 빨리 켜진다 (100ms마다 보면 첫 낱말이 잘릴 수 있다)
