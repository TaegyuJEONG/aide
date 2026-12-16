// 스킬은 똑똑한 모델(Opus)이 쓴다. 한 워크플로우가 문제 없이 끝났을 때만 남기고,
// 그 워크플로우에 결함이 있어 고쳤으면(레시피가 실패 → 뇌가 다시 해냄) 같은 스킬을 고친 순서로 바꾼다.
// 사용자가 한 말을 그대로 열쇠로 남기지 않는다 ("응", "네" 같은 대답, 한 번뿐인 검색은 스킬이 아니다).
// 뒤에서 돈다: 사용자를 기다리게 하지 않는다. 결정은 칩과 일지로 보인다.
import { join } from "node:path";
import { ClaudeSession } from "./claude.js";
import { act, tr } from "./act.js";
import * as mem from "./aide-memory.js";
import * as recipes from "./recipes.js";
import { live } from "./events.js";
import type { RecipeStep } from "./recipes.js";

const MODEL = process.env.VS_SKILL_MODEL ?? process.env.VS_HEAVY_MODEL ?? "opus";

export type Run = { said: string; steps: RecipeStep[]; reply: string; pack?: string; fixed?: { from: RecipeStep[] } | null; context?: string };

export function review(run: Run) {
  if (!run.steps.length) return;
  const chip = act(tr("Opus가 스킬로 남길지 보는 중", "Opus is deciding whether to keep this as a skill"), { icon: "sf:wand.and.stars", turn: live.turn.started });
  const existing = recipes.load().map((r, i) => `${i}. "${r.said}" (${r.uses}번 씀) → ${JSON.stringify(r.steps)}`).join("\n").slice(0, 6000);
  const s = new ClaudeSession({
    model: MODEL,
    cwd: join(mem.AIDE_HOME(), "front"),
    tools: "",
    bare: true,
    label: "skill-writer",
    systemPrompt: [
      "너는 에이드의 스킬 작성자다. 방금 에이드가 브라우저 동작으로 해낸 일을 다음부터 AI 없이 코드로 다시 할 스킬로 남길지 정한다.",
      "남기는 것: 사용자가 다시 시킬 만한 정해진 일 (예: 특정 사이트·화면 열기, 늘 같은 순서의 이동). 열쇠 말(said)은 그 일을 부르는 자연스러운 짧은 말로 다시 쓴다.",
      "남기지 않는 것: 대답 한마디(응, 네, 그래), 한 번뿐인 검색·질문, 앞 대화에 기대는 일, 실패했거나 결과가 확실하지 않은 일, 지원하자·지원해 줘·지원할까 같은 지원 요청 (apply_fill과 사이트 기억이 맡는다).",
      "이미 같은 일의 스킬이 있으면 새로 만들지 말고 그 번호를 고친다 (update). 결함을 고친 실행이면 꼭 update로 고친 순서를 넣는다.",
      '답은 JSON 한 줄만: {"op":"none|create|update","index":번호(update일 때),"said":"열쇠 말","steps":[...그대로 또는 다듬은 단계],"why":"한 문장"}',
    ].join("\n"),
  });
  const ask = [
    `사용자가 한 말: "${run.said}"`,
    run.context ? `앞 대화: ${run.context.slice(0, 600)}` : "",
    `에이드가 한 단계: ${JSON.stringify(run.steps)}`,
    `에이드의 대답: ${run.reply.slice(0, 300)}`,
    run.fixed ? `이 일은 전에 스킬로 하다가 실패했고, 이번에 고친 순서로 해냈다. 실패한 옛 순서: ${JSON.stringify(run.fixed.from)}` : "",
    `지금 있는 스킬:\n${existing || "(없음)"}`,
  ].filter(Boolean).join("\n");
  void s
    .send(ask)
    .then((r) => {
      const line = (r.text ?? "").trim().split("\n").reverse().find((l) => l.trim().startsWith("{"));
      if (r.error || !line) return chip.fail(tr("스킬 판단 실패", "Skill review failed"), [r.error ?? r.text ?? ""]);
      const d = JSON.parse(line);
      if (d.op === "create" && d.said && Array.isArray(d.steps) && d.steps.length) {
        recipes.record(String(d.said), d.steps, run.reply, run.pack);
        chip.done(`${tr("스킬 남김", "Skill saved")}: "${d.said}"`, [d.why ?? "", JSON.stringify(d.steps)]);
        mem.log({ pack: run.pack, text: `스킬 남김 (${MODEL}): "${d.said}" ← "${run.said}" · ${d.why ?? ""}`, source: "aide:skill" });
      } else if (d.op === "update" && Number.isInteger(d.index) && Array.isArray(d.steps)) {
        const ok = recipes.update(d.index, { said: d.said, steps: d.steps, reply: run.reply });
        (ok ? chip.done : chip.fail)(`${tr("스킬 고침", "Skill updated")}: "${d.said ?? ""}"`, [d.why ?? "", JSON.stringify(d.steps)]);
        if (ok) mem.log({ pack: run.pack, text: `스킬 고침 (${MODEL}): "${d.said ?? ""}" · ${d.why ?? ""}`, source: "aide:skill" });
      } else chip.done(tr("스킬로 남기지 않음", "Not kept as a skill"), [d.why ?? ""]);
    })
    .catch((e) => chip.fail(tr("스킬 판단 실패", "Skill review failed"), [String(e?.message ?? e)]))
    .finally(() => s.close());
}

/** 지금 있는 레시피를 Opus가 한 번 훑어 스킬이 아닌 것(대답 한마디, 한 번뿐인 일)을 지운다. 지우기 전 파일은 backups에 둔다. */
export async function tidy(): Promise<{ kept: number; removed: string[] }> {
  const all = recipes.load();
  const s = new ClaudeSession({ model: MODEL, cwd: join(mem.AIDE_HOME(), "front"), tools: "", bare: true, label: "skill-tidy",
    systemPrompt: '에이드의 스킬 목록을 정리한다. 다시 시킬 만한 정해진 일만 남기고, 대답 한마디(응, 네), 한 번뿐인 검색·질문, 앞 대화에 기대는 일은 지운다. 답은 JSON 한 줄: {"keep":[번호...],"rename":{"번호":"더 자연스러운 열쇠 말"}}' });
  try {
    const r = await s.send(all.map((x, i) => `${i}. "${x.said}" (${x.uses}번 씀) → ${JSON.stringify(x.steps)}`).join("\n"));
    const line = (r.text ?? "").trim().split("\n").reverse().find((l) => l.trim().startsWith("{"));
    if (!line) throw new Error(r.error ?? "no answer");
    const d = JSON.parse(line);
    return recipes.keepOnly(new Set((d.keep ?? []).map(Number)), d.rename ?? {});
  } finally {
    s.close();
  }
}
