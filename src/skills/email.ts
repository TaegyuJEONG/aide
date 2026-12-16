// 메일 답장 스킬: 오늘 할 일 중 "파트너 메일 답장".
//   열기 → (사용자가 직접 읽음) → "그렇게 해 준다고 해" → 답장을 화면에서 써 보이고 "보낼까요?" → "보내" → 보내고 커맨드 센터로 돌아옴
//   에이드는 묻지 않은 요약이나 제안을 하지 않는다. 메일은 사용자가 읽는다.
//   스레드 주소·답장 글 = 서랍의 mail.json (지금은 데모 서랍. 나중엔 Claude 역할 세션이 답장을 쓴다)
import type { SkillCode } from "./engine.js";
import { briefData } from "./basics.js";

// 메일을 연 뒤: 어떻게 답할지 말하면 답장을 쓴다
const DRAFT = /\b(tell|reply|respond|answer|write|say)\b|\bwe\s+can\b|\blet'?s\s+do\s+it\b|\bsounds\s+good\b|\bsure\b|\bagree\b/i;
// 답장을 보여 준 뒤: 보내기 / 멈추기
const SEND = /\b(send|sent|looks?\s+good|go\s+ahead|ship\s+it|perfect|great|yes|yeah|yep)\b/i;
const HOLD = /\b(wait|hold|don'?t|not\s+yet|change|edit)\b/i;

export const emailReply: SkillCode = {
  accepts: (s, text) => {
    if (s.awaiting === "send-confirm") return HOLD.test(text) ? "hold" : SEND.test(text) ? "send" : null;
    if (s.awaiting === "mail-read") return DRAFT.test(text) ? "draft" : null;
    return null;
  },
  async run(ctx, intent) {
    const m = ctx.memory.mail();
    if (!m.thread) return ctx.say("I can't find that email yet.");

    if (intent === "hold") {
      ctx.state.awaiting = "mail-read";
      return ctx.say("Okay, I won't send it.");
    }

    if (intent === "draft") {
      ctx.say(m.say?.drafting ?? "Writing it now.");
      await ctx.act("ai", "Drafting the reply", async () => {}, "Reply drafted", "draft-think");
      await ctx.act("gmail", "Gmail · writing the reply", () => ctx.effects.mailDraft(m.reply ?? ""), "Gmail · reply ready");
      ctx.state.awaiting = "send-confirm";
      return ctx.say(m.say?.draft ?? "Send it?");
    }

    if (intent === "send") {
      ctx.state.awaiting = undefined;
      await ctx.act("gmail", "Gmail · sending", () => ctx.effects.mailSend(m.thread!, m.reply ?? ""), `Gmail · sent${m.from ? ` to ${m.from}` : ""}`, "send");
      ctx.state.done = [...(ctx.state.done ?? []), m.id ?? "email"];
      ctx.ui({ role: null, receipt: null });
      ctx.show("brief", briefData(ctx)); // 끝낸 일이 체크된 목록으로 돌아온다
      ctx.say(m.say?.sent ?? "Sent.");
      await ctx.act("cc", "Command Center · Today", () => ctx.effects.focusCommandCenter(), undefined, "cc");
      return;
    }

    // open: 스레드만 연다. 읽는 건 사용자.
    ctx.ui({ pack: m.pack ?? null, role: (m as any).role ?? null, list: null, receipt: null });
    ctx.say(m.say?.open ?? "Here's the email.");
    await ctx.act("gmail", `Gmail · ${m.from ?? "email"}`, () => ctx.effects.mailOpen(m.thread!), undefined, "mail-open");
    ctx.state.awaiting = "mail-read";
  },
};
