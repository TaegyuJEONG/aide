import { settings } from "../settings.js";
const tr = (en: string, ko: string) => (/^ko/i.test(String((settings() as any).locale ?? "")) ? ko : en);
// Everyday skills: getting started, music, today's to-dos, deploy, yes/no.
import type { Ctx, SkillCode } from "./engine.js";
import * as memory from "../aide-memory.js";
import { core } from "./utterance.js";

const NUM = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const num = (n: number) => NUM[n] ?? String(n);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9가-힣]+/g, " ").trim();

// "Set up my workspace." → workspace setup: the list of music usually listened to (Me · taste) → once picked, music + Command Center
export const start: SkillCode = {
  async run(ctx) {
    const me = ctx.memory.me();
    const tastes = me.tastes.slice(0, me.showTastes ?? 10);
    ctx.ui({ pack: "General", role: null, list: null, receipt: null }); // Pack: general (work not tied to a specific project)
    void ctx.effects.clearStage(); // Start from an empty screen: the browser appears when needed
    if (!tastes.length) return ctx.say(tr("Good to see you. What music do you like to work to? I'll remember it.", "일할 때 어떤 음악 들으세요? 기억해 둘게요."));
    ctx.say(tr("Setting things up.", "준비할게요."));
    await ctx.act("memory", "Me · music taste", async () => {}, "Me · music taste · 20 picks", "setup");
    ctx.state.tastes = tastes;
    ctx.state.awaiting = "taste";
    ctx.state.setup = true;
    ctx.ui({ list: { title: "Your usual", items: tastes.map((t) => t.name) } });
    ctx.say(tr("What are we listening to?", "뭐 들을까요?"));
  },
};

// "Piano today." → plays the playlist for that taste right away (no searching or clicking)
// The shown list is used only while picking from it. Otherwise the file is reread every time: so that additions and removals made in the Command Center take effect right away
// (2026-12-08: after "good morning", the list from that moment stayed until restart).
const current = (s: Ctx["state"], mem: Ctx["memory"] = memory) => (s.awaiting === "taste" && s.tastes ? s.tastes : mem.me().tastes);
function pickTaste(tastes: memory.Taste[], text: string) {
  const t = norm(text);
  const flat = t.replace(/ /g, "");
  // Aliases (Korean names) are compared as a whole without spaces: "로 파이" = "로파이" ("lo fi" = "lofi")
  const byAlias = tastes.findIndex((x) => [x.name, ...(x.aliases ?? [])].some((n) => { const f = norm(n).replace(/ /g, ""); return f.length >= 2 && flat.includes(f); }));
  if (byAlias >= 0) return byAlias;
  return tastes.findIndex((x) => norm(x.name).split(" ").some((w) => w.length > 2 && new RegExp(`\\b${w}\\b`).test(t)));
}

/** Is the whole utterance in the form of picking that taste or asking to play it? After removing the taste name, only the set words may remain: a mention inside a longer utterance does not count.
 *  needVerb: if the list is not showing, it must go as far as "틀어 줘" ("play it") (for the single word "로파이" ("lo-fi"), the main looks at the meaning). */
export function asksTaste(tastes: memory.Taste[], text: string, needVerb: boolean) {
  const flat = norm(core(text)).replace(/ /g, "");
  const names = tastes.flatMap((x) => [x.name, ...(x.aliases ?? []), ...norm(x.name).split(" ").filter((w) => w.length > 2)])
    .map((n) => norm(n).replace(/ /g, "")).filter((n) => n.length >= 2);
  const verb = "(?:(?:틀어|틀자|틀래|켜|켜자|켤래|재생해|재생하자|재생|부탁해|부탁)(?:줘|줄래|주라|주세요|봐)?요?)";
  const before = "(?:오늘은|오늘|내|늘듣던|듣던|lets|do|puton|play|the|some)*";
  const after = "(?:음악|노래|플레이리스트|playlist|music)?(?:으로|로)?(?:을|를)?(?:좀|하나|다시|한번|today|please)*";
  const tail = needVerb ? verb : `(?:${verb}|(?:해|할게|갈게|하자|가자)(?:줘|요)?|요)?`;
  const headOk = new RegExp(`^${before}$`), endOk = new RegExp(`^${after}${tail}$`), bareEnd = new RegExp(`^${after}$`);
  return names.some((n) => {
    const i = flat.indexOf(n);
    if (i < 0) return false;
    const head = flat.slice(0, i), end = flat.slice(i + n.length);
    if (!headOk.test(head)) return false;
    // In English the verb comes first ("play lo-fi")
    return endOk.test(end) || (needVerb && /play|puton/.test(head) && bareEnd.test(end));
  });
}
export const music: SkillCode = {
  accepts: (s, text) => {
    if (s.awaiting === "taste" && asksTaste(current(s), text, false)) return "pick";
    return asksTaste(current(s), text, true) ? "play" : null; // "로파이 틀어줘" ("play lo-fi")
  },
  async run(ctx, _intent, text) {
    const tastes = current(ctx.state, ctx.memory);
    const i = pickTaste(tastes, text);
    const taste = tastes[i];
    if (!taste) return ctx.say(tr("Which one? I didn't catch the name.", "어떤 거요? 이름을 못 알아들었어요."));
    ctx.state.awaiting = undefined;
    ctx.ui({ list: { title: "Your usual", items: tastes.map((t) => t.name), selected: i } });
    const url = taste.url ?? `https://www.youtube.com/results?search_query=${encodeURIComponent(taste.query ?? taste.name + " playlist")}`;
    ctx.say(tr(`Playing ${taste.name.toLowerCase()}.`, `${taste.name} 틀게요.`));
    await wait(500);
    ctx.ui({ list: null, receipt: null });
    await ctx.act("youtube", `YouTube · ${taste.name}`, () => ctx.effects.openUrl(url, (u) => u.includes("youtube.com"), { background: true, volume: (ctx.memory.me() as any).musicVolume ?? 50 }), `YouTube · ${taste.name} · playing`, "music"); // Sound only. The volume is musicVolume in the Me drawer
    // If the workspace is being set up: the Command Center fills the screen as the music comes on
    if (ctx.state.setup) {
      ctx.state.setup = false;
      ctx.show("home", {});
      await ctx.act("cc", "Command Center · opening", () => ctx.effects.focusCommandCenter(), "Command Center · ready", "cc");
      await ctx.act("layout", "Command Center | Claude", () => ctx.effects.layout("browser", "Claude"), "Command Center | Claude", "cc"); // Command Center on the left, Claude on the right
      ctx.say(tr("Your workspace is ready.", "준비됐어요."));
    }
  },
};

/** Data for today's briefing popup: finished tasks (state.done) are shown checked */
export function briefData(ctx: Ctx) {
  const t = ctx.memory.today();
  const done = new Set(ctx.state.done ?? []);
  return { title: t.title ?? "Today", items: t.items.map((i) => ({ ...i, done: !!i.id && done.has(i.id) })) };
}

// "What should I do today?" → bring the Command Center to the front + today's briefing
export const today: SkillCode = {
  async run(ctx, intent) {
    // "Open the Command Center" → without AI, Command Center on the left and Claude on the right
    if (intent === "open") {
      await ctx.act("cc", "Command Center · opening", () => ctx.effects.focusCommandCenter(), "Command Center · ready", "cc");
      await ctx.act("layout", "Command Center | Claude", () => ctx.effects.layout("browser", "Claude"), "Command Center | Claude", "cc");
      return ctx.say(tr("Command Center is up.", "열었어요."));
    }
    const t = ctx.memory.today();
    // Draw the briefing popup first and start talking, then bring out the window (so the briefing is already up when the window appears)
    if (t.items.length) ctx.show("brief", briefData(ctx));
    const block = t.items.find((i) => i.blocking);
    ctx.say(!t.items.length ? "Nothing is blocking today." : (t as any).say ?? (block ? `${block.pack}: ${block.text}. The rest can wait.` : `You have ${num(t.items.length)} things today.`));
    await ctx.act("cc", "Command Center · Today", () => ctx.effects.focusCommandCenter(), "Command Center · Today · 4 things", "cc");
  },
};

// "Deploy it." → if there is a card flagged as ambiguous, check that first; otherwise deploy
async function doDeploy(ctx: Ctx) {
  ctx.state.awaiting = undefined;
  const target = process.env.AIDE_DEPLOY_TARGET === "prod" ? "prod" : "local";
  ctx.say("Deploying.");
  ctx.ui({ role: "Coder" });
  const url = await ctx.effects.deploy(target, (steps) => ctx.ui({ steps })); // Steps light up one by one in the box
  ctx.show("result", { title: "Deployed", text: target === "local" ? "Local build" : "Live", link: url });
  ctx.ui({ role: null, receipt: null });
  await ctx.effects.openUrl(url, (u) => u.startsWith(url));
  ctx.say("Deployed. It's up.");
}
export const deploy: SkillCode = {
  async run(ctx) {
    const tricky = ctx.state.notes.find((n) => n.note === "tricky");
    if (tricky) {
      ctx.state.awaiting = "deploy-confirm";
      return ctx.say(`You said ${tricky.card} was tricky. Deploy anyway?`);
    }
    await doDeploy(ctx);
  },
};

// Yes / no: only when Aide has asked something
export const confirm: SkillCode = {
  when: (s) => s.awaiting === "deploy-confirm",
  async run(ctx, intent) {
    if (intent === "no") {
      ctx.state.awaiting = undefined;
      return ctx.say("Okay, holding the deploy.");
    }
    await doDeploy(ctx);
  },
};
