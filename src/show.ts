// "듣겠다" 한 번이면 바로 화면에서 설명한다 (2026-12-07, 이유: 화면 변경은 말보다 보여 주는 것이 먼저다).
// 둘러보기 1단계 (2026-12-09, 사용자가 승인한 기획안): 볼 것이 있는지는 "점검을 통과한 대본이 있나" 하나로 코드가 정한다.
//  - 보고 종류는 셋: plain(그냥 보고), ready(점검 통과 대본), failed(점검 실패, 한 번 돌려보낸 뒤에도). reportKind()
//  - 줄 버튼, 대기함 물음의 "네", 말, 설정 '화면이 바뀐 일 보고'는 모두 viewMode() 하나로 둘러보기/말로 설명을 정한다.
//  - 대본은 역할이 끝 보고 전에 만든다. 누른 뒤에 역할을 다시 불러 대본을 만드는 길은 없다 (예전 askRole).
//  - 대본 점검은 src/tour/check.ts (cc/main.ts가 역할이 끝날 때 부른다).
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AIDE_HOME } from "./aide-paths.js";
import { isReply } from "./short-reply.js";
import { userChromeAllowed } from "./v2/ab.js";
import { L } from "./lang.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** What a report has to be seen: a tour script to play, or (none) only the role's offer to show it.
 *  more: the scripts after it, played one after another (a role that wrote several, "그림 2, 3, 4").
 *  choice: the user is asked "둘러보기 or 말로 설명" (src/asks.ts viewAsk). pending: not applied yet, a restart comes first.
 *  auto: the setting "바로 둘러보기" (src/settings.ts tourReport): played when its turn comes, without that question.
 *  mode: what the user picked. */
export type Show = { script?: string; more?: string[]; choice?: boolean; pending?: boolean; auto?: boolean; mode?: "show" | "tell";
  /** code ran the script's check (src/tour/check.ts) and every step was found */ ready?: boolean;
  /** the check failed even after the role was sent back once: why (a step not found, the page blocked); the report is told
   *  and only the page is opened ("열어서 보기") */ failed?: string;
  /** the page the script is about (failed: what "열어서 보기" opens) */ url?: string };

/** The one judgement of what a report has to see (2026-12-09): a script that passed code's check, or nothing. */
export type ReportKind = "plain" | "ready" | "failed";
export const reportKind = (s?: Show | null): ReportKind => s?.failed ? "failed" : s?.script && s.ready ? "ready" : "plain";

/** How the user's pick came in: a row's or a box's button (its label, or "now" from a box not rebuilt), the inbox
 *  question's bare yes, words said or typed, or the setting "화면이 바뀐 일 보고" (src/settings.ts tourReport). */
export type Way = { by: "button"; label: string } | { by: "yes" } | { by: "words"; words: string } | { by: "setting"; setting: "ask" | "show" | "tell" };
/** The one function every way of choosing goes through. show: play the script. tell: read the report. ask: put the
 *  question "둘러볼까요, 말로 설명할까요?" (only the setting gives it). null: these words pick nothing (the main has them).
 *  Only a ready report can be shown: a plain or failed one is told whatever came in. */
export function viewMode(kind: ReportKind, way: Way): "show" | "tell" | "ask" | null {
  if (way.by === "words" && kind === "ready") return viewChoice(way.words);
  if (kind !== "ready") return way.by === "words" ? null : "tell";
  if (way.by === "setting") return way.setting;
  if (way.by === "yes") return "show";
  const l = way.by === "button" ? String(way.label ?? "").trim() : "";
  if (l === "tell" || l === tellLabel() || /^(?:말로|explain|tell|read|by voice)/i.test(l)) return "tell";
  // "둘러보기", "show", and "now" from a box not rebuilt yet (its only button was "지금 듣기")
  return "show";
}

/** works whose report was told in words just now: their box's answer reads "말로 설명" (cc/main.ts viewed) */
export const toldWork = new Set<string>();
/** the two answers' button names */
// English when the user's language is English (config/settings.json locale -> VS_LOCALE): the card shows these words.
const en = () => String(process.env.VS_LOCALE ?? "ko").toLowerCase().startsWith("en");
export const showLabel = () => en() ? "Tour" : "둘러보기", applyLabel = () => en() ? "Apply and tour" : "적용하고 둘러보기", tellLabel = () => en() ? "Explain by voice" : "말로 설명";
/** the question asked by choiceQuestion (either language): its two answers are the box's buttons */
export const isChoiceQuestion = (q: string) => /말로 설명할까요\?$|or should I explain it by voice\?$/.test(q);
export const isApplyChoice = (q: string) => /적용하고 둘러볼까요, 말로 설명할까요\?$|Apply it and take the tour, or should I explain it by voice\?$/.test(q);
// ready: a tour script is there. Only this is asked first; the report itself is read only for "말로 설명" (2026-12-09, the
// user: "둘러보기가 완성됐습니다. 지금 보시겠어요? 아니면 그냥 말로 들을까요?"). It still ends "말로 설명할까요?", which the
// box app reads to put the two answers under it (helper Overlay.swift QuickAnswers) and the work board reads as no block.
export const choiceQuestion = (pending?: boolean, ready?: boolean) =>
  pending ? L("아직 적용 전이에요. 적용하고 둘러볼까요, 말로 설명할까요?", "It is not applied yet. Apply it and take the tour, or should I explain it by voice?")
  : ready ? L("둘러보기가 준비됐어요. 지금 둘러볼까요, 말로 설명할까요?", "The tour is ready. Want to take it now, or should I explain it by voice?")
  : L("둘러보기로 볼까요, 말로 설명할까요?", "Want to take the tour, or should I explain it by voice?");

const YESWORD = "(?:네|넵|예|응|어|그래|그래요|좋아|좋아요|오케이|ok|okay)";
const TELL = new RegExp(`^(?:${YESWORD}[\\s,.!]*)?(?:그냥\\s*)?(?:(?:말로(?:만)?(?:\\s*설명)?|설명(?:만)?)(?:\\s*(?:으로|해\\s*줘|해\\s*주세요|해|해\\s*줄래|듣기|듣자|들을게|들을래|들려\\s*줘|부탁해))?|들려\\s*줘|들려\\s*주세요|들을게|들을래|말해\\s*줘)[\\s.!~요]*$`, "i");
const TELL_EN = /^(?:(?:yes|yeah|ok|okay|sure)[\s,.!]*)?(?:just\s*)?(?:explain(?:\s+it)?(?:\s+by\s+voice)?|tell\s+me|read\s+it(?:\s+(?:out|aloud))?|by\s+voice|voice)(?:\s+please)?[\s.!~]*$/i;
/** a whole short answer to "둘러보기로 볼까요, 말로 설명할까요?" said aloud */
export function viewChoice(words: string): "show" | "tell" | null {
  if (isReply(TELL, words) || isReply(TELL_EN, words)) return "tell";
  if (isViewYes(words) || isReply(/^(?:apply\s+(?:it\s+)?and\s+)?(?:(?:take\s+|do\s+)?the\s+)?(?:tour|show\s+me)(?:\s+(?:please|now))?[\s.!~]*$/i, words) || isReply(/^(?:적용하고\s*)?(?:둘러\s*보기|화면)(?:로)?(?:\s*(?:해\s*줘|해|볼게|볼래|보자|부탁해))?[\s.!~요]*$/, words)) return "show";
  return null;
}
/** a report without its closing "둘러볼까요?" (code asks its own question) */
export const withoutViewQuestion = (text: string) => String(text ?? "").replace(/(^|(?<=[.!?。？！]\s)|(?<=\n))[^.!?。？！\n]*(둘러\s?볼|둘러보기로|보여\s?드릴|\btour\b|explain it by voice|show it to you)[^.!?。？！\n]*[?？]\s*$/i, "").trim();

/** an answer button that means "show me" */
export const isViewLabel = (label: string) => /둘러\s?보|보여\s?(줘|주)|시안\s?보|화면\s?보|^(?:apply and )?tour$|^show me/i.test(String(label ?? ""));

/** a whole short yes to seeing it ("네", "들을게", "보여 줘", "둘러보자"), nothing else asked */
const VIEW_YES_EN = /^(?:(?:yes|yeah|yep|sure|ok|okay|please)[\s,.!]*)+(?:show\s+me)?[\s.!~]*$|^show\s+me[\s.!~]*$/i;
const VIEW_YES = /^(?:(?:네|넵|예|응|어|그래|그래요|좋아|좋아요|오케이|ok|okay)[\s,.!]*)?(?:지금\s*)?(?:(?:네|넵|예|응|어|그래|그래요|좋아|좋아요|오케이|ok|okay|들려\s*줘|들려\s*주세요|들을게|들을래|말해\s*줘|해\s*줘|보여\s*줘|보여\s*주세요|볼게|볼래|보자|같이\s*보자|둘러\s*보자|둘러\s*볼게|둘러\s*볼래|둘러\s*보기))[\s.!~요]*$/i;
export const isViewYes = (words: string) => isReply(VIEW_YES, words) || isReply(VIEW_YES_EN, words);

// "§대본 <path>" (prompts.ts REPORT), one line per script: the only way a report names a tour. A path anywhere else in the
// report is not one (2026-12-10: a PM's details named the tour it was asked about, code took it as the PM's own, and the
// user was shown the same tour a fourth time). Several scripts: several "§대본" lines.
const SCRIPT_LINE = /^[ \t]*(?:[-*][ \t]+)?§[ \t]*대본[ \t:]+[`"']?([^\n`"']+?\.json)(?=[`"'\s),.]|$)/gm;
export const isShowLine = (line: string) => /^[ \t]*§[ \t]*대본[ \t:]/.test(line);

export type TourScript = { url: string; steps: { say?: string }[] };
export function readScript(path: string): TourScript | null {
  try {
    const s = JSON.parse(readFileSync(path, "utf8"));
    return typeof s?.url === "string" && s.url && Array.isArray(s.steps) && s.steps.length ? s : null;
  } catch { return null; }
}

// Scenes already shown, on disk so a restart keeps them (2026-12-10: one tour was offered four times: twice by a Coder that
// re-attached it after each small fix of the same screen, once after a restart that emptied the memory of what was shown,
// once by another work that only named it). A scene is a step: its page, where it points and what it says. Whose work
// it came from does not matter. A script none of whose scenes is new is not offered: the report is told in words, unless
// the user asked to see it again (cc/main.ts consented). The role decides what is new; code only drops what was seen.
const SEEN_DAYS = 30;
export const seenFile = () => join(AIDE_HOME(), "work", "tour-seen.json");
const norm = (x: unknown) => String(x ?? "").replace(/\s+/g, " ").trim();
const sceneKey = (url: string, step: any) => createHash("sha1").update(`${norm(url)}\n${norm(step?.target)}\n${norm(step?.say)}`).digest("hex").slice(0, 20);
const scenes = (script: string): string[] => { const s = readScript(script); return s ? s.steps.map((st) => sceneKey(s.url, st)) : []; };
function readSeen(): Record<string, number> {
  try { const j = JSON.parse(readFileSync(seenFile(), "utf8")); return j && typeof j === "object" ? j.scenes ?? {} : {}; } catch { return {}; }
}
function writeSeen(all: Record<string, number>) {
  const cut = Date.now() - SEEN_DAYS * 86_400_000;
  const keep = Object.fromEntries(Object.entries(all).filter(([, at]) => at >= cut));
  const f = seenFile();
  try { mkdirSync(dirname(f), { recursive: true }); writeFileSync(`${f}.tmp`, JSON.stringify({ scenes: keep })); renameSync(`${f}.tmp`, f); } catch {}
}
/** the scripts' scenes are now seen (play start) or, when the tour never started, not (keys: what markSeen returned) */
export function markSeen(scripts: string[]): string[] {
  const all = readSeen(), at = Date.now(), added: string[] = [];
  for (const k of scripts.flatMap(scenes)) if (!all[k]) { all[k] = at; added.push(k); }
  if (added.length) writeSeen(all);
  return added;
}
export function unmarkSeen(keys: string[]) { if (!keys.length) return; const all = readSeen(); for (const k of keys) delete all[k]; writeSeen(all); }
/** every scene of these scripts was shown before: nothing new to see */
export function seenAll(scripts: string[]): boolean {
  const ks = scripts.flatMap(scenes);
  if (!ks.length) return false;
  const all = readSeen();
  return ks.every((k) => !!all[k]);
}
// "다시 보여 줘": the user asks to see a shown tour again. The role brings back its §대본 and it is played though seen.
export const asksAgain = (words: string) => !/왜/.test(String(words ?? "")) && /(?:다시|한\s*번\s*더)\s*(?:보여|둘러\s*보|틀어|볼래|볼게|보자)/.test(String(words ?? ""));

/** A role's whole end report → the tour script it names, or undefined. A "둘러보기" button with no script is nothing to see
 *  (2026-12-09: it used to ask the role for a script after the press, and the user waited 6 minutes for it). */
export function parseShow(report: string): Show | undefined {
  const r = String(report ?? "");
  const full = (said: string) => said.startsWith("~/") ? resolve(homedir(), said.slice(2)) : isAbsolute(said) ? said : resolve(ROOT, said);
  const ok = (p: string) => existsSync(p) && !!readScript(p);
  const all = [...new Set([...r.matchAll(SCRIPT_LINE)].map((m) => full(m[1].trim())))].filter(ok);
  if (all.length) return { script: all[0], ...(all.length > 1 ? { more: all.slice(1) } : {}) };
  return undefined;
}

type PlayHooks = { /** every step was shown and said */ onSaid?: () => void; /** it never started */ onFail?: (why: string) => void };

/** Plays one tour at a time (src/tour/tour.mjs as its own process). busy(): a step is being shown or said, so nothing else
 *  is asked or read (the tour's own words go through /api/say). Paused, or the user asking something: not busy. */
export class TourPlayer {
  private child: ChildProcess | null = null;
  private talking = false;
  private heardAt = 0;
  private gen = 0;

  constructor(private d: {
    /** Aide's one connection to the Chrome the tour plays in; a string says why it is not there */
    connect?: () => Promise<string | null>;
    /** the user's Chrome in front, when tours play there (Aide's own Chrome is raised by the tour itself) */
    raise?: () => void;
    log?: (l: string) => void;
    /** tests: another tour program, more arguments, no waiting */
    cmd?: string; args?: string[]; startMs?: number;
  } = {}) {}

  /** a step lasts seconds; silence for 90 s means the tour is stuck, and must not hold the floor */
  busy() { return this.talking && Date.now() - this.heardAt < 90_000; }

  async play(script: string, o: PlayHooks = {}): Promise<void> {
    const my = ++this.gen;
    await this.end();
    if (my !== this.gen) return;
    this.talking = true; this.heardAt = Date.now();
    const fail = (why: string) => { if (my !== this.gen) return; this.talking = false; this.d.log?.(`  (둘러보기를 시작하지 못함: ${why})`); o.onFail?.(why); };
    const why = await this.d.connect?.().catch((e) => String(e?.message ?? e));
    if (my !== this.gen) return;
    if (why) return fail(why);
    const c = spawn(process.execPath, [this.d.cmd ?? resolve(ROOT, "src/tour/tour.mjs"), script, "--front", "--open", ...(this.d.args ?? [])], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    this.child = c;
    let started = false, buf = "", err = "";
    const timer = setTimeout(() => { if (!started) { c.kill("SIGTERM"); fail(L("화면이 앞에 오지 않았어요", "The screen did not come to the front")); } }, this.d.startMs ?? 30_000);
    c.stderr?.on("data", (x) => { err = (err + x).slice(-600); });
    c.stdout?.on("data", (x) => {
      buf += x;
      let k;
      while ((k = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        if (my !== this.gen) continue;
        this.heardAt = Date.now();
        const m = /^@tour (busy|idle|said)$/.exec(line);
        if (!m) continue;
        if (m[1] === "busy") { if (!started) { started = true; clearTimeout(timer); if (userChromeAllowed()) this.d.raise?.(); } this.talking = true; }
        else this.talking = false;
        if (m[1] === "said") o.onSaid?.();
      }
    });
    c.on("exit", (code) => {
      clearTimeout(timer);
      if (this.child === c) this.child = null;
      if (my !== this.gen) return;
      this.talking = false;
      if (!started && code !== 0 && code !== null) fail(err.split("\n").find((l) => /Error/.test(l)) ?? `exit ${code}`);
    });
    c.on("error", (e) => { clearTimeout(timer); fail(e.message); });
  }

  /** the user said stop */
  stop() { this.gen++; this.talking = false; void this.end(); }

  private end(): Promise<void> {
    const c = this.child;
    this.child = null;
    if (!c || c.exitCode !== null || c.signalCode !== null) return Promise.resolve();
    return new Promise((res) => {
      const t = setTimeout(() => { c.kill("SIGKILL"); res(); }, 3000);
      c.once("exit", () => { clearTimeout(t); res(); });
      c.kill("SIGTERM");
    });
  }
}

/** Tours that say they are running (tour.mjs → POST /api/tour), whoever started them: a role's own Bash, the main, or
 *  Aide itself. Between two steps nothing sounds, and that gap is not a free floor (2026-12-07: while the
 *  Designer's tour played, the inbox asked "다음 … 들을래요?" in every gap, five times). A tour beats every 2 s while it
 *  shows and says; one that died stops counting after BEAT_MS. */
export const BEAT_MS = 6000;
export class Narration {
  private until = new Map<string, number>();
  constructor(private now: () => number = Date.now) {}
  beat(id: string, state: string) {
    if (state === "busy") this.until.set(String(id), this.now() + BEAT_MS);
    else this.until.delete(String(id));
  }
  busy() {
    for (const [id, t] of this.until) if (t <= this.now()) this.until.delete(id);
    return this.until.size > 0;
  }
  clear() { this.until.clear(); }
}

/** The user said yes to a report with something to see. */
export type Showing = { task?: string; text: string; show: Show };

export function present(i: Showing, d: {
  player: Pick<TourPlayer, "play">;
  /** read words aloud (task: whose report) */
  speak: (text: string, task?: string) => void;
  /** what the main should know with the user's next words */
  note: (line: string) => void;
  /** the role box's "둘러볼까요?" is answered (cc/main.ts viewed) */
  viewed: (task: string) => void;
  /** gone (D66): nothing asks the role for a script after the press. Still accepted from a caller not updated yet */
  askRole?: unknown;
}): void {
  const id = i.task ? ` (일 id: ${i.task})` : "";
  const script = i.show.script;
  // only a checked script is played; anything else is told (nothing asks the role for a script after the press any more)
  const mode = i.show.mode ?? (reportKind(i.show) === "ready" || (script && !i.show.choice) ? "show" : "tell");
  if (mode === "tell" || !script) {
    if (i.task) { toldWork.add(i.task); d.viewed(i.task); }
    // the report without its own "둘러볼까요?". Nothing left: nothing is read (the question is not said a second time)
    const body = withoutViewQuestion(i.text);
    d.note(`사용자가 '말로 설명'을 골랐고 코드가 그 일의 끝 보고를 ${body ? "읽었어" : "읽으려 했지만 읽을 말이 없었어"}${id}: "${i.text}"`);
    if (body) d.speak(body, i.task);
    return;
  }
  // several scripts: one after another, each once its last step was said
  const list = [script, ...(i.show.more ?? [])];
  const keys = markSeen(list);
  if (i.task) d.viewed(i.task);
  d.note(`코드가 둘러보기를 틀었어${list.length > 1 ? ` (대본 ${list.length}개를 차례로)` : ""}${id}. 그 일의 끝 보고: "${i.text}"`);
  const playAt = (k: number) => {
    const last = String(readScript(list[k])?.steps.at(-1)?.say ?? "");
    void d.player.play(list[k], {
      onSaid: () => k + 1 < list.length ? playAt(k + 1) : d.note(`둘러보기를 마쳤어${id}. 마지막으로 한 말: "${last}". 사용자의 다음 말이 이것에 대한 것이면 그 일을 이어서 해.`),
      onFail: () => { if (k > 0) return; unmarkSeen(keys); const body = withoutViewQuestion(i.text) || i.text; d.speak(`${en() ? "I could not open the screen, so I will tell you in words." : "화면을 띄우지 못해서 말로 전할게요."} ${body}`, i.task); },
    });
  };
  playAt(0);
}
