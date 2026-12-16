// "지금부터 기억해 줘" → 녹화 시작, "됐어" → 녹화 끝 → 정리(모델 1번) → 단계 목록 확인 → "저장해" / "다시" / "버려".
// 기록은 src/recorder.ts, 정리·저장은 src/skill-draft.ts.
import * as recorder from "../recorder.js";
import * as draft from "../skill-draft.js";
import type { SkillCode } from "./engine.js";
import { core } from "./utterance.js";

const tr = (en: string, ko: string) => (draft.ko() ? ko : en);

// 저장할지 묻는 동안의 대답도 말 전체로 (D55): 긴 말 속의 "저장", "지워"에 저장하거나 버리지 않는다
const answer = (words: string) => new RegExp(`^(?:(?:${words})(?:요)?[\\s.,!?~]*)+$`, "i");
const SAVE_RE = answer("응|네|예|좋아|그래|저장(?:해\\s*줘|해\\s*둬|해|하자|할게)?|yes|yeah|yep|ok(?:ay)?|sure|save(?: it| the skill)?|please");
const REDO_RE = answer("아니|다시\\s*(?:녹화|기록)?(?:해\\s*줘|해|하자|할게)?|record (?:it )?again|redo|start over");
const DROP_RE = answer("아니|그냥|그건|이건|버려(?:\\s*줘)?|버리기|지워(?:\\s*줘)?|취소(?:해\\s*줘|해)?|필요\\s*없어?|discard|throw (?:it )?away|cancel|delete it|never ?mind");

let pending: draft.Draft | null = null; // 확인을 기다리는 초안
const SHOW_MAX = 8; // 상자에 보이는 단계 수 (나머지는 "+N")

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
      if (REDO_RE.test(t) && /다시|again|redo|over/i.test(t)) return "redo"; // "아니 다시"
      if (DROP_RE.test(t) && /버|지워|취소|필요|discard|throw|cancel|delete|mind/i.test(t)) return "discard";
      if (recorder.isStart(text)) return "redo";
      if (SAVE_RE.test(text.trim().replace(/[.!?~]+$/, ""))) return "save"; // "네", "좋아"는 군말이 아니라 대답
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
      ctx.log(`  녹화 시작: ${r.dir}`);
      return recorder.silently(() => ctx.say(intent === "redo" ? tr("Okay, recording again.", "다시 기록할게요.") : tr("Recording. Say \"that's it\" when you're done.", "기록 시작할게요. 끝나면 '됐어'라고 해 주세요.")));
    }

    if (intent === "stop") {
      const r = recorder.stop();
      if (!r) return;
      ctx.show("recStop", { id: r.id, count: r.count, ms: r.ms });
      ctx.log(`  녹화 끝: ${r.count}개 → ${r.dir}/rec.jsonl`);
      if (!r.count) return recorder.silently(() => ctx.say(tr("Stopped. Nothing was recorded.", "멈췄어요. 기록된 게 없어요.")));
      recorder.silently(() => ctx.say(tr(`Got ${r.count} steps. Let me tidy them up.`, `${r.count}개 기록했어요. 정리해 볼게요.`)));
      const d = await ctx.act("ai", tr("Turning the recording into steps", "기록을 단계로 정리 중"), () => draft.summarize(r.dir), tr("Steps ready", "단계 정리 끝"));
      pending = d;
      ctx.ui({ steps: boxSteps(d), hold: true }); // 저장할지 대답할 때까지 상자에 목록을 남긴다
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
    ctx.log(`  스킬 저장: ${out}`);
    ctx.show("recReviewClose", {});
    ctx.show("toast", { text: tr(`Saved skill: ${d.name}`, `스킬 저장: ${d.name}`) });
    recorder.silently(() => ctx.say(tr(`Saved "${d.name}".`, `"${d.name}" 저장했어요.`)));
  },
};
