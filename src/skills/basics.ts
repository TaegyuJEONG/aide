import { settings } from "../settings.js";
const tr = (en: string, ko: string) => (/^ko/i.test(String((settings() as any).locale ?? "")) ? ko : en);
// 매일 쓰는 스킬: 시작하기, 음악, 오늘 할 일, 배포, 예/아니오.
import type { Ctx, SkillCode } from "./engine.js";
import * as memory from "../aide-memory.js";
import { core } from "./utterance.js";

const NUM = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const num = (n: number) => NUM[n] ?? String(n);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9가-힣]+/g, " ").trim();

// "Set up my workspace." → 작업 공간 준비: 늘 듣던 음악 목록 (나 · 취향) → 고르면 음악 + 커맨드 센터
export const start: SkillCode = {
  async run(ctx) {
    const me = ctx.memory.me();
    const tastes = me.tastes.slice(0, me.showTastes ?? 10);
    ctx.ui({ pack: "General", role: null, list: null, receipt: null }); // 팩: 일반 (특정 프로젝트가 아닌 일)
    void ctx.effects.clearStage(); // 빈 화면에서 시작: 브라우저는 필요할 때 나온다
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

// "Piano today." → 그 취향의 재생목록을 바로 튼다 (검색·클릭 없이)
// 보여 준 목록에서 고르는 동안만 그 목록을 쓴다. 그 밖에는 매번 파일을 다시 읽는다: 커맨드 센터에서 더하고 지운 것이 바로 먹게
// (2026-12-08: '좋은 아침' 뒤에는 그때 목록이 다시 켤 때까지 남았다).
const current = (s: Ctx["state"], mem: Ctx["memory"] = memory) => (s.awaiting === "taste" && s.tastes ? s.tastes : mem.me().tastes);
function pickTaste(tastes: memory.Taste[], text: string) {
  const t = norm(text);
  const flat = t.replace(/ /g, "");
  // 별칭(한글 이름)은 띄어쓰기 없이 통째로 비교: "로 파이" = "로파이"
  const byAlias = tastes.findIndex((x) => [x.name, ...(x.aliases ?? [])].some((n) => { const f = norm(n).replace(/ /g, ""); return f.length >= 2 && flat.includes(f); }));
  if (byAlias >= 0) return byAlias;
  return tastes.findIndex((x) => norm(x.name).split(" ").some((w) => w.length > 2 && new RegExp(`\\b${w}\\b`).test(t)));
}

/** 말 전체가 그 취향을 고르거나 틀라는 꼴인가. 취향 이름을 빼고 남는 것이 정해진 말뿐이어야 한다: 긴 말 속 언급은 아니다.
 *  needVerb: 목록이 떠 있지 않으면 "틀어 줘"까지 있어야 한다 ("로파이"라는 한마디는 메인이 뜻을 본다). */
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
    // 영어는 동사가 앞에 온다 ("play lo-fi")
    return endOk.test(end) || (needVerb && /play|puton/.test(head) && bareEnd.test(end));
  });
}
export const music: SkillCode = {
  accepts: (s, text) => {
    if (s.awaiting === "taste" && asksTaste(current(s), text, false)) return "pick";
    return asksTaste(current(s), text, true) ? "play" : null; // "로파이 틀어줘"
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
    await ctx.act("youtube", `YouTube · ${taste.name}`, () => ctx.effects.openUrl(url, (u) => u.includes("youtube.com"), { background: true, volume: (ctx.memory.me() as any).musicVolume ?? 50 }), `YouTube · ${taste.name} · playing`, "music"); // 소리만. 크기는 나 서랍의 musicVolume
    // 작업 공간 준비 중이면: 음악이 나오면서 커맨드 센터가 화면을 채운다
    if (ctx.state.setup) {
      ctx.state.setup = false;
      ctx.show("home", {});
      await ctx.act("cc", "Command Center · opening", () => ctx.effects.focusCommandCenter(), "Command Center · ready", "cc");
      await ctx.act("layout", "Command Center | Claude", () => ctx.effects.layout("browser", "Claude"), "Command Center | Claude", "cc"); // 왼쪽 커맨드 센터, 오른쪽 Claude
      ctx.say(tr("Your workspace is ready.", "준비됐어요."));
    }
  },
};

/** 오늘 브리핑 팝업 데이터: 끝낸 일(state.done)은 체크해서 보여 준다 */
export function briefData(ctx: Ctx) {
  const t = ctx.memory.today();
  const done = new Set(ctx.state.done ?? []);
  return { title: t.title ?? "Today", items: t.items.map((i) => ({ ...i, done: !!i.id && done.has(i.id) })) };
}

// "What should I do today?" → 커맨드 센터를 앞으로 + 오늘 브리핑
export const today: SkillCode = {
  async run(ctx, intent) {
    // "커맨드 센터 열어 줘" → AI 없이 커맨드 센터를 왼쪽, Claude를 오른쪽에
    if (intent === "open") {
      await ctx.act("cc", "Command Center · opening", () => ctx.effects.focusCommandCenter(), "Command Center · ready", "cc");
      await ctx.act("layout", "Command Center | Claude", () => ctx.effects.layout("browser", "Claude"), "Command Center | Claude", "cc");
      return ctx.say(tr("Command Center is up.", "열었어요."));
    }
    const t = ctx.memory.today();
    // 브리핑 팝업을 먼저 그려 두고 말을 시작한 뒤, 창을 꺼낸다 (창이 나올 때 이미 브리핑이 떠 있게)
    if (t.items.length) ctx.show("brief", briefData(ctx));
    const block = t.items.find((i) => i.blocking);
    ctx.say(!t.items.length ? "Nothing is blocking today." : (t as any).say ?? (block ? `${block.pack}: ${block.text}. The rest can wait.` : `You have ${num(t.items.length)} things today.`));
    await ctx.act("cc", "Command Center · Today", () => ctx.effects.focusCommandCenter(), "Command Center · Today · 4 things", "cc");
  },
};

// "Deploy it." → 애매하다고 한 카드가 있으면 먼저 확인, 아니면 배포
async function doDeploy(ctx: Ctx) {
  ctx.state.awaiting = undefined;
  const target = process.env.AIDE_DEPLOY_TARGET === "prod" ? "prod" : "local";
  ctx.say("Deploying.");
  ctx.ui({ role: "Coder" });
  const url = await ctx.effects.deploy(target, (steps) => ctx.ui({ steps })); // 상자에 단계가 하나씩 켜진다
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

// 예 / 아니오: 에이드가 물어본 게 있을 때만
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
