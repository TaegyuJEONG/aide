// 저장한 스킬 다시 하기 (녹화 3단계). 부르는 말이 맞으면 AI 없이 단계대로 한다.
// 판단·직접 확인·값을 모르는 입력칸에서는 멈추고 묻는다: "응/계속" → 이어서, "아니/그만" → 멈춤.
// 지원서 제출 같은 confirm 단계는 에이드가 누르지 않는다. 사용자가 직접 하고 "계속"이라고 하면 다음으로 간다.
import * as recorder from "../recorder.js";
import * as replay from "../replay.js";
import * as judge from "../judge.js";
import { ko } from "../skill-draft.js";
import type { Target } from "../cdp.js";
import type { Ctx, SkillCode } from "./engine.js";

const tr = (en: string, k: string) => (ko() ? k : en);
// 멈춰서 물은 것에 대한 예/아니오도 말 전체로 (D55): "아니 그게 아니라 …" 긴 말은 메인이 받는다
const answer = (words: string) => new RegExp(`^(?:(?:${words})(?:요)?(?:[\\s.,!?~]+|$))+$`, "i");
export const YES_RE = answer("응|어|네|예|좋아|그래|계속(?:해)?|진행(?:해)?|해|해\\s*줘|줘|됐어|다\\s*했어|yes|yeah|yep|ok(?:ay)?|go(?: on| ahead)?|continue|sure|done|please");
export const NO_RE = new RegExp(`^(?:아니|아냐|아뇨|그만|멈춰|취소|하지\\s*마|no|nope|stop|cancel|don'?t)(?:요)?(?:[\\s.,!?~]*(?:아니|아냐|그만|멈춰|취소|하지\\s*마|해\\s*줘|해|줘|둬|할래|할게|no|stop)(?:요)?)*[\\s.!?~]*$`, "i");

type Run = { skill: replay.SavedSkill; i: number; tab: Target; waiting?: "yesno" | "ask"; askFor?: string; vars: Record<string, string> };
let run: Run | null = null;

function pause(ctx: Ctx, r: Run, question: string, waiting: "yesno" | "ask" = "yesno") {
  r.waiting = waiting;
  run = r;
  ctx.ui({ hold: true });
  ctx.say(question);
}

async function advance(ctx: Ctx, r: Run) {
  const steps = r.skill.steps;
  for (; r.i < steps.length; r.i++) {
    const s = steps[r.i];
    if (s.kind === "open" && s.target) {
      await ctx.act("web", s.text, () => replay.doOpen(r.tab, s.target!));
      continue;
    }
    // 값 고르기: "ask:웹사이트"면 아까 물어본 대답, 그 밖의 출처(me.*, paths.*)는 아직 모르면 멈춘다
    const value = s.value?.startsWith("ask:") ? r.vars[s.value.slice(4)] : s.value;
    if (s.kind === "upload") {
      const path = s.value === "paths.resume" || !s.value ? judge.resumePath() : undefined;
      if (path) {
        try {
          await ctx.act("type", s.text, async () => {
            const o = await replay.doUpload(r.tab, s, path);
            if (!o.ok) throw new Error(o.reason);
          });
          continue;
        } catch {}
      }
    }
    if (s.kind === "click" || (s.kind === "fill" && value && !/^(me|paths)\./.test(value))) {
      try {
        await ctx.act(s.kind === "click" ? "click" : "type", s.text, async () => {
          const o = await replay.doStep(r.tab, s, value);
          if (!o.ok) throw new Error(o.reason);
        });
      } catch {
        run = null;
        ctx.ui({ hold: null });
        return ctx.say(tr(`I couldn't find "${s.target}" on this page, so I stopped here.`, `이 페이지에서 "${s.target}"을 못 찾아서 여기서 멈췄어요.`));
      }
      continue;
    }
    // 판단: Career Coach가 공고 + 이력서로 정한다. 추천이면 이어서, 보류·비추천이면 이유를 말하고 멈춘다.
    if (s.kind === "judge") {
      const next = () => (r.i++, r); // 멈출 때만 다음 단계로 넘겨 둔다 (계속하면 for가 넘긴다)
      const res = judge.readResume();
      if (!res.ok) {
        if (res.reason === "blocked") return pause(ctx, next(), tr(`I can't open your resume: macOS blocked access (EPERM) to ${res.path}. Allow it or move the file, then say "continue" to go on without my judgement.`, `이력서를 못 열었어요. 맥이 접근을 막았어요(EPERM, 허용 필요): ${res.path}. 허용하거나 파일을 옮겨 주세요. 지금은 '계속'이라고 하시면 판단 없이 이어서 할게요.`));
        return pause(ctx, next(), tr(`I don't know where your resume is, so I can't judge "${s.said ?? s.text}". Go on anyway?`, `이력서 위치를 몰라서 판단을 못 했어요: "${s.said ?? s.text}". 그래도 계속할까요?`));
      }
      ctx.ui({ pack: "JobSearch", role: "Career Coach" });
      let j: judge.Judgement;
      try {
        j = await ctx.act("ai", tr("Reading the posting and your resume", "공고와 이력서 읽는 중"), () => judge.judge(r.tab, s.said ?? s.text, res.text), tr("Judged", "판단 끝"));
      } catch {
        return pause(ctx, next(), tr(`I couldn't judge this one. Go on anyway?`, `이번엔 판단을 못 했어요. 그래도 계속할까요?`));
      }
      ctx.show("fit", j);
      if (j.verdict === "recommend") {
        ctx.say(j.summary);
        continue;
      }
      return pause(ctx, next(), `${j.summary} ${tr("Go on anyway?", "그래도 계속할까요?")}`);
    }
    // 여기부터는 멈추고 묻는 단계: 대답하면 다음 단계(i+1)부터
    r.i++;
    if (s.kind === "ask") {
      r.askFor = s.target ?? s.text;
      return pause(ctx, r, s.text, "ask");
    }
    if (s.kind === "confirm") return pause(ctx, r, tr(`${s.text}. Do it yourself, then say "continue".`, `${s.text}. 이건 직접 해 주시고 '계속'이라고 해 주세요.`));
    if (s.kind === "fill") return pause(ctx, r, tr(`Please fill "${s.target}" yourself, then say "continue".`, `"${s.target}" 칸은 직접 넣어 주세요. 다 되면 '계속'이라고 해 주세요.`));
    return pause(ctx, r, tr(`I can't do "${s.text}" yet. Do it yourself, then say "continue".`, `"${s.text}"는 아직 제가 못 해요. 직접 하시고 '계속'이라고 해 주세요.`));
  }
  run = null;
  ctx.ui({ hold: null });
  ctx.say(tr(`Done: "${r.skill.name}".`, `"${r.skill.name}" 끝까지 했어요.`));
}

/** "멈춰/그만"(모든 일 멈추기)이 오면 멈춰 있던 재생도 버린다 */
export const cancelReplay = () => void (run = null);

export const replaySkill: SkillCode = {
  accepts(_s, text) {
    if (run?.waiting === "ask") return NO_RE.test(text) ? "stop" : "answer"; // 물어본 것에 대한 대답은 무엇이든
    if (run) return NO_RE.test(text) ? "stop" : YES_RE.test(text) ? "continue" : null;
    if (recorder.active()) return null;
    return replay.match(text) ? "run" : null;
  },
  async run(ctx, intent, text) {
    if (intent === "stop") {
      run = null;
      ctx.ui({ hold: null });
      return ctx.say(tr("Stopped.", "멈췄어요."));
    }
    if (intent === "answer" && run) {
      run.vars[run.askFor ?? ""] = text.trim();
      run.waiting = undefined;
      ctx.ui({ hold: null });
      return advance(ctx, run);
    }
    if (intent === "continue" && run) {
      ctx.ui({ hold: null });
      return advance(ctx, run);
    }
    const skill = replay.match(text);
    if (!skill) return;
    const tab = await replay.currentTab().catch(() => null);
    if (!tab) return ctx.say(tr("I can't see a browser tab to work in.", "작업할 브라우저 탭이 안 보여요."));
    ctx.say(tr(`Running "${skill.name}".`, `"${skill.name}" 할게요.`));
    return advance(ctx, { skill, i: 0, tab, vars: {} });
  },
};
