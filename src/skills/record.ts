// "Remember from now on" → recording starts, "done" → recording ends → cleanup (1 model call) → review the step list → "save it" / "again" / "discard it".
// Recording is in src/recorder.ts, cleanup and saving in src/skill-draft.ts.
import * as recorder from "../recorder.js";
import * as draft from "../skill-draft.js";
import type { SkillCode } from "./engine.js";
import { core } from "./utterance.js";

const tr = (en: string, ko: string) => (draft.ko() ? ko : en);

// Answers while asking whether to save are also judged on the whole utterance (D55): a "save" or "delete" inside a long utterance does not save or discard
const answer = (words: string) => new RegExp(`^(?:(?:${words})(?:요)?[\\s.,!?~]*)+$`, "i");
const SAVE_RE = answer("응|네|예|좋아|그래|저장(?:해\\s*줘|해\\s*둬|해|하자|할게)?|yes|yeah|yep|ok(?:ay)?|sure|save(?: it| the skill)?|please");
const REDO_RE = answer("아니|다시\\s*(?:녹화|기록)?(?:해\\s*줘|해|하자|할게)?|record (?:it )?again|redo|start over");
const DROP_RE = answer("아니|그냥|그건|이건|버려(?:\\s*줘)?|버리기|지워(?:\\s*줘)?|취소(?:해\\s*줘|해)?|필요\\s*없어?|discard|throw (?:it )?away|cancel|delete it|never ?mind");

let pending: draft.Draft | null = null; // Draft waiting for confirmation
const SHOW_MAX = 8; // Number of steps shown in the box (the rest as "+N")

function boxSteps(d: draft.Draft) {
  const rows = d.steps.slice(0, SHOW_MAX).map((s) => ({ icon: draft.stepIcon(s), text: s.text, state: "done" as const }));
  if (d.steps.length > SHOW_MAX) rows.push({ icon: "sf:ellipsis", text: tr(`+${d.steps.length - SHOW_MAX} more`, `+${d.steps.length - SHOW_MAX}단계 더`), state: "done" });
  return rows;
}

export const record: SkillCode = {
  accepts(_s, text) {
    if (recorder.active()) return recorder.isStop(text) ? "stop" : recorder.isStart(text) ? "already" : null;
    if (pending) {
      const t = core(text);
      if (REDO_RE.test(t) && /다시|again|redo|over/i.test(t)) return "redo"; // "no, again"
      if (DROP_RE.test(t) && /버|지워|취소|필요|discard|throw|cancel|delete|mind/i.test(t)) return "discard";
      if (recorder.isStart(text)) return "redo";
      if (SAVE_RE.test(text.trim().replace(/[.!?~]+$/, ""))) return "save"; // "yes" and "good" are answers, not filler words
    }
    return recorder.isStart(text) ? "start" : null;
  },
  async run(ctx, intent) {
    if (intent === "already") return recorder.silently(() => ctx.say(tr("I'm already recording. Say \"that's it\" when you're done.", "이미 기록 중이에요. 끝나면 '됐어'라고 해 주세요.")));

    if (intent === "start" || intent === "redo") {
      if (pending) ctx.show("recReviewClose", {}), ctx.ui({ steps: null, hold: null });
      pending = null;
      const r = await recorder.start();
      ctx.show("recStart", { id: r.id, at: Date.now() });
      ctx.log(`  Recording started: ${r.dir}`);
      return recorder.silently(() => ctx.say(intent === "redo" ? tr("Okay, recording again.", "다시 기록할게요.") : tr("Recording. Say \"that's it\" when you're done.", "기록 시작할게요. 끝나면 '됐어'라고 해 주세요.")));
    }

    if (intent === "stop") {
      const r = recorder.stop();
      if (!r) return;
      ctx.show("recStop", { id: r.id, count: r.count, ms: r.ms });
      ctx.log(`  Recording ended: ${r.count} steps → ${r.dir}/rec.jsonl`);
      if (!r.count) return recorder.silently(() => ctx.say(tr("Stopped. Nothing was recorded.", "멈췄어요. 기록된 게 없어요.")));
      recorder.silently(() => ctx.say(tr(`Got ${r.count} steps. Let me tidy them up.`, `${r.count}개 기록했어요. 정리해 볼게요.`)));
      const d = await ctx.act("ai", tr("Turning the recording into steps", "기록을 단계로 정리 중"), () => draft.summarize(r.dir), tr("Steps ready", "단계 정리 끝"));
      pending = d;
      ctx.ui({ steps: boxSteps(d), hold: true }); // Keep the list in the box until there is an answer on whether to save
      ctx.show("recReview", { name: d.name, when: d.when, ai: d.ai, steps: d.steps.map((s) => ({ kind: s.kind, text: s.text, said: s.said })) });
      return recorder.silently(() => ctx.say(tr(`"${d.name}", ${d.steps.length} steps. Save it?`, `"${d.name}", ${d.steps.length}단계예요. 저장할까요?`)));
    }

    if (!pending) return;
    const d = pending;
    pending = null;
    ctx.ui({ hold: null });
    if (intent === "discard") {
      ctx.show("recReviewClose", {});
      ctx.ui({ steps: null });
      return recorder.silently(() => ctx.say(tr("Discarded.", "버렸어요.")));
    }
    const out = draft.save(d);
    ctx.log(`  Skill saved: ${out}`);
    ctx.show("recReviewClose", {});
    ctx.show("toast", { text: tr(`Saved skill: ${d.name}`, `스킬 저장: ${d.name}`) });
    recorder.silently(() => ctx.say(tr(`Saved "${d.name}".`, `"${d.name}" 저장했어요.`)));
  },
};
