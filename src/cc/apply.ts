// "Let's apply" by code (2026-11-27), and where the filling happens (2026-12-02, the user):
// - Default: the user's own Chrome, in a background tab of its own (decision: "let's apply" fills in the
//   background, several at once, and the box says when one is ready; "열어서 보기" (Open and view) brings it up and the user presses Send).
//   Code does the checks first (already sent from Command Center? already being filled?), then cc/main.ts opens the
//   posting in a background tab with its own hand (src/v2/ab.ts openHand) and the main hands the work to the Writer.
// - Background switch on (applyBackground, Command Center → Aide → Settings): the old path, a prefill in a new tab of
//   Aide's own Chrome (src/prefill.ts), for filling several out of the user's way. The Job Apply card buttons use it too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bus, emit } from "../events.js";
import { act } from "../act.js";
import * as profile from "../profile.js";
// @ts-ignore plain ESM shared with the tool scripts
import * as tab from "../v2/tab.mjs";
import type { Judged } from "./judge.js";
import { L } from "../lang.mjs";

let triggers: RegExp[] | null = null;

/** Fill in Aide's own Chrome, out of the user's way (the same switch as prefill.ts BACKGROUND). Off by default. */
export function inBackground(): boolean {
  if (process.env.VS_APPLY_BACKGROUND) return process.env.VS_APPLY_BACKGROUND === "1";
  try { return Number(JSON.parse(readFileSync(join(new URL("../..", import.meta.url).pathname, "config", "settings.json"), "utf8")).applyBackground ?? 0) === 1; } catch { return false; }
}

/** "지원하자" (let's apply; the pack's own words). A bare "응" (yes) to the Career Coach's "지원할까요?" (Shall we apply?) comes by the question it answers
 *  (src/floor.ts, cc/main.ts hear → judged), not by any window of time. Pure code. */
export function isApplyAsk(text: string): boolean {
  if (process.env.VS_APPLY_FAST === "0") return false;
  triggers ??= profile.skillTriggers("write");
  return triggers.some((r) => r.test(text.trim()));
}

/** aside: what the main session should know. main: the main session takes the words next (it hands the work to the
 *  Application Writer in the user's tab). null: no posting here, the main takes the words as they are.
 *  posting: the one the words were taken for (its Career Coach boxes close). Not there: nothing was started. */
export type ApplyNow = { aside: string; main: boolean; posting?: { url: string; title: string } };


/** judged: the posting whose "지원할까요?" (Shall we apply?) the user just said yes to (it is that one, even if the tab moved on since) */
export async function applyNow(text: string, say: (t: string, by?: string) => void, log?: (l: string) => void, judged?: Judged): Promise<ApplyNow | null> {
  const t0 = Date.now();
  emit({ type: "turn", text }); emit({ type: "heard", text });
  const front = judged ? null : await tab.info().catch(() => null);
  const url = judged?.url ?? String(front?.url ?? ""), title = judged?.title ?? String(front?.title ?? "");
  if (!url) return null;
  // what was said about this posting just before (the judgement and the user's words): the Writer writes with it
  const note = [judged ? `User: "${judged.ask}"\nCareer Coach: ${judged.said}` : "", `User: "${text}"`].filter(Boolean).join("\n");
  const bg = inBackground();
  const r = profile.applyFast(`${url}\n${title}\n`, note, bg);
  if (!r || r.not_posting) { log?.(`  (apply fast path: ${r?.why ?? "check failed"}, handing over to the main agent)`); return null; }
  const name = String(r.title || title).slice(0, 50);

  // Already sent, or already being filled: code says so and nothing starts (both ways)
  if (r.verdict === "applied" || r.verdict === "running") {
    act(`${name} · ${r.verdict === "applied" ? L("이미 지원함", "already applied") : L("채우는 중", "filling")}`, { icon: "sf:checkmark.seal" }).done();
    if (r.say) say(r.say);
    emit({ type: "done", text: L(`지원하자 빠른 길 끝 (${Date.now() - t0}ms · ${r.verdict})`, `Apply shortcut ended (${Date.now() - t0}ms · ${r.verdict})`) });
    return { aside: `[Aide가 세션 밖에서 처리한 일: '지원하자'는 코드가 확인하고 멈췄어 (${r.verdict}). Application Writer를 부르지 마] 사용자: "${text}" · 공고: ${name} · ${r.url || url}\nAide가 한 말: ${r.say ?? ""}`, main: false, posting: { url, title: name } };
  }

  if (bg) { // background switch on: the prefill in Aide's own Chrome started (applicant.py apply_fast)
    const chip = act(`${name} · ${r.started ? L("전용 크롬에서 채우기 시작", "filling in Aide's Chrome") : L("시작 못 함", "could not start")}`, { icon: r.started ? "sf:square.and.pencil" : "sf:checkmark.seal" });
    if (r.started) chip.done(); else chip.fail();
    if (r.say) say(r.say);
    emit({ type: "done", text: L(`지원하자 빠른 길 끝 (${Date.now() - t0}ms · ${r.started ? "전용 크롬 미리 채우기" : "멈춤"})`, `Apply shortcut ended (${Date.now() - t0}ms · ${r.started ? "filling in Aide's Chrome" : "stopped"})`) });
    return { aside: `[Aide가 세션 밖에서 바로 처리한 일: '지원하자'는 코드가 전용 크롬 미리 채우기로 바로 넘겼어. Application Writer를 부르지 마] 사용자: "${text}" · 공고: ${name} · ${r.url || url}\nAide가 한 말: ${r.say ?? ""}`, main: false, ...(r.started ? { posting: { url, title: name } } : {}) };
  }

  // Default: a background tab of Aide's own Chrome (opened by cc/main.ts from this posting's address, so
  // a bare "응" (yes) works even when the tab in front has moved on).
  log?.(`  (apply fast path: check done in ${Date.now() - t0}ms, Application Writer in a background tab)`);
  return {
    aside: `[코드가 먼저 확인함: 이 공고는 보낸 적도, 지금 채우는 중도 아니야. JobSearch의 Application Writer에게 맡겨: 사용자의 말과 아래 판단 대화를 지시에 그대로 적어 줘. 미리 채우기는 쓰지 마.]\n공고: ${name} · ${r.url || url}\n${note}`,
    main: true, posting: { url, title: name },
  };
}
