// Email reply skill: "reply to the partner email" from today's to-dos.
//   open → (the user reads it themselves) → "tell them we'll do that" → writes the reply visibly on screen and asks "Send it?" → "send" → sends and returns to the Command Center
//   Aide does not offer summaries or suggestions it wasn't asked for. The user reads the email.
//   Thread address and reply text = mail.json in the drawer (currently the demo drawer. Later a Claude role session will write the reply)
import type { SkillCode } from "./engine.js";
import { briefData } from "./basics.js";

// After opening the email: once told how to answer, it writes the reply
const DRAFT = /\b(tell|reply|respond|answer|write|say)\b|\bwe\s+can\b|\blet'?s\s+do\s+it\b|\bsounds\s+good\b|\bsure\b|\bagree\b/i;
// After showing the reply: send / stop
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
      ctx.show("brief", briefData(ctx)); // Returns to the list with the finished task checked
      ctx.say(m.say?.sent ?? "Sent.");
      await ctx.act("cc", "Command Center · Today", () => ctx.effects.focusCommandCenter(), undefined, "cc");
      return;
    }

    // open: only opens the thread. The reading is the user's.
    ctx.ui({ pack: m.pack ?? null, role: (m as any).role ?? null, list: null, receipt: null });
    ctx.say(m.say?.open ?? "Here's the email.");
    await ctx.act("gmail", `Gmail · ${m.from ?? "email"}`, () => ctx.effects.mailOpen(m.thread!), undefined, "mail-open");
    ctx.state.awaiting = "mail-read";
  },
};
