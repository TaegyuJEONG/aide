#!/usr/bin/env node
// The stand-in's answer to the one question first-job-things.ts asks ("[first-job:facts]"), for the made-up user Sam. No model
// runs. A fact is given only when its words are really in what was sent. VS_FACTS_LIAR: also answers nothing carries.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const stdin = readFileSync(0, "utf8");
const parts = new Map();
for (const m of stdin.matchAll(/^=== (.+?) ===\n([\s\S]*?)(?=\n\n=== |$(?![\s\S]))/gm)) parts.set(m[1], m[2]);
const FACTS = [
  ["your CV", "founder", "Cooked in a small cafe for three years, then learned to build apps.", "Cook, small cafe, three years"],
  ["your CV", "proud", "A weekly menu planner that the cafe I cooked in still uses.", "Built the weekly menu planner the cafe still uses"],
  ["your LinkedIn", "country", "Portugal", "Portugal"],
  ["your pitch deck", "money", "A monthly plan for people who save more than 50 recipes.", "Free up to 50 recipes, then a monthly plan"],
  ["your pitch deck", "funding", "No, nothing raised so far.", "No money raised so far"],
];
const answers = FACTS.filter(([source, , , quote]) => parts.get(source)?.includes(quote)).map(([source, id, answer, quote]) => ({ id, answer, source, quote }));
if (process.env.VS_FACTS_LIAR) answers.push(
  { id: "active_users", answer: "About 9,000", source: "your CV", quote: "9,000 people use it" },
  { id: "has_revenue", answer: "Yes", source: "your CV", quote: "Cook, small cafe, three years" });
// the user's own contact details: the first ones on the CV
const cvText = parts.get("your CV") ?? "";
for (const [id, re] of [["name", /^Sam Sample$/m], ["email", /[\w.+-]+@[\w.-]+\.\w+/], ["phone", /\+\d[\d ]{7,}\d/]]) {
  const hit = re.exec(cvText)?.[0];
  if (hit) answers.push({ id, answer: hit, source: "your CV", quote: hit });
}
// and a model that takes the referee's: the code must refuse these
if (process.env.VS_FACTS_LIAR) answers.unshift(
  { id: "name", answer: "Maria Cook", source: "your CV", quote: "Maria Cook, cafe owner" },
  { id: "email", answer: "maria.cook@example.org", source: "your CV", quote: "maria.cook@example.org" },
  { id: "phone", answer: "+351 933 222 333", source: "your CV", quote: "+351 933 222 333" });
const alone = /(I'm Sam, the only founder|I'm the only founder)/;
const found = [...parts].find(([, t]) => alone.test(t));
const cofounders = found ? { answer: "Just you", source: found[0], quote: alone.exec(found[1])[1] } : { answer: "", source: "", quote: "" };
process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: randomUUID(), result: `${JSON.stringify({ answers, cofounders })}\nAIDE-STAND-IN` }) + "\n");
