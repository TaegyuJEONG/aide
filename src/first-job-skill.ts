// A saved skill that adds a card to a tab: "New idea: a video about glazes". One file each, <Aide home>/skills/<name>/card.json,
// read at every sentence, so a skill made a moment ago works at once. It runs as code, with no model, in Aide's skill step
// (src/skills/index.ts) and on the last page of the first run (src/first-job.ts).
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as P from "./aide-paths.js";
import type { SkillCode } from "./skills/engine.js";

export type CardSkill = { name: string; service: string; view: string; stage: string; tab: string };
const root = () => join(P.AIDE_HOME(), "skills");
export const BUILTIN_SERVICES = () => join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "command-center", "services");

export function cardSkills(): CardSkill[] {
  let dirs: string[] = [];
  try { dirs = readdirSync(root()); } catch { return []; }
  return dirs.flatMap((d) => {
    try {
      const s = JSON.parse(readFileSync(join(root(), d, "card.json"), "utf8"));
      // a skill whose tab was removed is not a skill any more
      return s?.name && s.service && s.stage && /^[a-z0-9-]+$/.test(s.service) && existsSync(join(P.AIDE_HOME(), "services", s.service, "service.json")) ? [s as CardSkill] : [];
    } catch { return []; }
  });
}
export function saveCardSkill(slug: string, s: CardSkill): string {
  let dir = slug;
  for (let i = 2; existsSync(join(root(), dir)); i++) dir = `${slug}-${i}`;
  mkdirSync(join(root(), dir), { recursive: true });
  writeFileSync(join(root(), dir, "card.json"), JSON.stringify(s, null, 2) + "\n");
  return join(root(), dir);
}
/** The words that start a skill are its name, at the start of the sentence; what follows is the card's title. */
export function cardMatch(text: string): { skill: CardSkill; title: string } | null {
  const t = text.trim().replace(/^(?:(?:hey|ok|okay),?\s+)?(?:aide[,.]?\s+)?/i, "");
  for (const skill of cardSkills().sort((a, b) => b.name.length - a.name.length)) {
    const m = new RegExp(`^${skill.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\\w'])[\\s,:;.\\-]*([\\s\\S]*)$`, "i").exec(t);
    if (m) return { skill, title: m[1].replace(/\s+/g, " ").replace(/[\s.]+$/, "").trim().slice(0, 120) };
  }
  return null;
}
export function addCard(s: CardSkill, title: string): string {
  const t = title.charAt(0).toUpperCase() + title.slice(1);
  appendFileSync(join(P.AIDE_HOME(), "services", s.service, "records.jsonl"),
    JSON.stringify({ key: `manual:${Date.now()}`, at: new Date().toISOString(), by: "user", stage: s.stage, title: t }) + "\n");
  return `Added to ${s.tab}: ${t}.`;
}

export const newCardSkill: SkillCode = {
  accepts: (_state, text) => (cardMatch(text) ? "add" : null),
  async run(ctx, _intent, text) {
    const m = cardMatch(text);
    if (!m) return;
    ctx.say(m.title ? addCard(m.skill, m.title) : `Say: ${m.skill.name}, and then what it is.`);
  },
};
