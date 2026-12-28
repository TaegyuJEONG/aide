// Skills are written by the smart model (Opus). One is kept only when a workflow finished without problems,
// and if that workflow had a flaw that got fixed (recipe failed → the brain did it again), the same skill is replaced with the corrected order.
// What the user said is not kept verbatim as the key (answers like "yes" or "yeah", and one-off searches, are not skills).
// Runs in the background: it does not make the user wait. Decisions show up in chips and the journal.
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
  const existing = recipes.load().map((r, i) => `${i}. "${r.said}" (used ${r.uses} times) → ${JSON.stringify(r.steps)}`).join("\n").slice(0, 6000);
  const s = new ClaudeSession({
    model: MODEL,
    cwd: join(mem.AIDE_HOME(), "front"),
    tools: "",
    bare: true,
    label: "skill-writer",
    systemPrompt: [
      "You are Aide's skill writer. You decide whether the task Aide just completed with browser actions should be kept as a skill that code can rerun from now on without AI.",
      "Keep: fixed tasks the user is likely to ask for again (e.g. opening a particular site or screen, navigation that always follows the same order). Rewrite the key phrase (said) as a natural short phrase, in the user's language, that calls for that task.",
      "Do not keep: one-word replies (yes, yeah, sure), one-off searches or questions, tasks that depend on the earlier conversation, tasks that failed or whose result is uncertain, and requests to apply such as \"let's apply\", \"apply for me\" or \"should I apply\" (apply_fill and site memory handle those).",
      "If a skill for the same task already exists, do not create a new one; revise that number (update). If this run fixed a fault, be sure to use update and put in the corrected order.",
      'Answer with a single line of JSON only: {"op":"none|create|update","index":number (when update),"said":"key phrase","steps":[...the steps as they are or refined],"why":"one sentence"}',
    ].join("\n"),
  });
  const ask = [
    `What the user said: "${run.said}"`,
    run.context ? `Earlier conversation: ${run.context.slice(0, 600)}` : "",
    `Steps Aide took: ${JSON.stringify(run.steps)}`,
    `Aide's reply: ${run.reply.slice(0, 300)}`,
    run.fixed ? `This task was tried as a skill before and failed, and this time it was done with a corrected order. The old order that failed: ${JSON.stringify(run.fixed.from)}` : "",
    `Existing skills:\n${existing || "(none)"}`,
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
        mem.log({ pack: run.pack, text: `Skill saved (${MODEL}): "${d.said}" ← "${run.said}" · ${d.why ?? ""}`, source: "aide:skill" });
      } else if (d.op === "update" && Number.isInteger(d.index) && Array.isArray(d.steps)) {
        const ok = recipes.update(d.index, { said: d.said, steps: d.steps, reply: run.reply });
        (ok ? chip.done : chip.fail)(`${tr("스킬 고침", "Skill updated")}: "${d.said ?? ""}"`, [d.why ?? "", JSON.stringify(d.steps)]);
        if (ok) mem.log({ pack: run.pack, text: `Skill updated (${MODEL}): "${d.said ?? ""}" · ${d.why ?? ""}`, source: "aide:skill" });
      } else chip.done(tr("스킬로 남기지 않음", "Not kept as a skill"), [d.why ?? ""]);
    })
    .catch((e) => chip.fail(tr("스킬 판단 실패", "Skill review failed"), [String(e?.message ?? e)]))
    .finally(() => s.close());
}

/** Opus goes over the existing recipes once and deletes the ones that are not skills (a one-word answer, a one-off task). Files are put in backups before deletion. */
export async function tidy(): Promise<{ kept: number; removed: string[] }> {
  const all = recipes.load();
  const s = new ClaudeSession({ model: MODEL, cwd: join(mem.AIDE_HOME(), "front"), tools: "", bare: true, label: "skill-tidy",
    systemPrompt: 'Tidy up Aide\'s skill list. Keep only fixed tasks that are likely to be asked for again, and delete one-word replies (yes, yeah), one-off searches or questions, and tasks that depend on the earlier conversation. Answer with one line of JSON: {"keep":[numbers...],"rename":{"number":"a more natural key phrase, in the same language as the original"}}' });
  try {
    const r = await s.send(all.map((x, i) => `${i}. "${x.said}" (used ${x.uses} times) → ${JSON.stringify(x.steps)}`).join("\n"));
    const line = (r.text ?? "").trim().split("\n").reverse().find((l) => l.trim().startsWith("{"));
    if (!line) throw new Error(r.error ?? "no answer");
    const d = JSON.parse(line);
    return recipes.keepOnly(new Set((d.keep ?? []).map(Number)), d.rename ?? {});
  } finally {
    s.close();
  }
}
