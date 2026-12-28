// Skill recording stage 2: rec.jsonl → draft list of steps → (user confirms) → saved to ~/.aide/skills/<name>/.
//   Tidying up is one model call (haiku). If it fails, a draft that carries the record over as is, without AI, is used.
//   Design: command-center/docs/skill-recording-design.md sections 4 and 8
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";
import { claudeJson } from "./claude.js";
import { ICONS, siteIcon } from "./icons.js";
import * as pages from "./pages.js";
import { settings } from "./settings.js";

export const ko = () => /^ko/i.test(String((settings() as any).locale ?? ""));
const tr = (en: string, ko_: string) => (ko() ? ko_ : en);

export const KINDS = ["open", "click", "fill", "upload", "path", "judge", "ask", "answer", "confirm"] as const;
export type Kind = (typeof KINDS)[number];
export type DraftStep = {
  kind: Kind;
  text: string; // one line for a person to read (in the user's language)
  target?: string; // open: address / click·fill: name of the button or input field
  selector?: string; // the recorded selector (tried first on replay)
  value?: string; // fill: the value to enter or its source ("me.surname", "paths.resume")
  said?: string; // judge·answer·path: the user's words as said
  by?: "aide" | "user"; // click·fill·upload: who did it during recording (replay is done by Aide)
};
export type Draft = { name: string; slug: string; when: string; triggers: string[]; steps: DraftStep[]; dir: string; ai: boolean };

/** step kind → box icon (same tiles as src/icons.ts) */
export function stepIcon(s: DraftStep): string {
  if (s.kind === "open") return s.target ? siteIcon(s.target) : ICONS.web;
  return (
    { click: ICONS.click, fill: ICONS.type, upload: "sf:paperclip", path: "sf:folder.fill", judge: ICONS.ai, ask: "sf:questionmark.bubble.fill", answer: "sf:text.bubble.fill", confirm: "sf:hand.raised.fill" } as Record<string, string>
  )[s.kind] ?? ICONS.web;
}

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9가-힣]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || `skill-${Date.now()}`;

function readRec(dir: string): any[] {
  return readFileSync(join(dir, "rec.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

/** Without AI: one line of the record = one step. Spoken words are kept as judge steps. */
function plain(dir: string, rec: any[]): Draft {
  const steps: DraftStep[] = [];
  for (const e of rec) {
    const el = e.el ?? {};
    const name = el.name || el.nameAttr || el.tag || "";
    if (e.t === "page") steps.push({ kind: "open", target: e.url, text: tr(`Open ${new URL(e.url).host}`, `${new URL(e.url).host} 열기`) });
    if (e.t === "click") steps.push({ kind: "click", target: name, selector: el.selector, text: tr(`Click ${name}`, `${name} 누르기`) });
    if (e.t === "fill" && e.secret) steps.push({ kind: "confirm", target: name, selector: el.selector, text: tr(`You type ${name || "the password"}`, `${name || "비밀번호"}는 직접 입력`) });
    else if (e.t === "fill") steps.push({ kind: el.type === "file" ? "upload" : "fill", target: name, selector: el.selector, value: e.value ?? "", text: tr(`Fill ${name}`, `${name} 입력`) });
    if (e.t === "say") steps.push({ kind: "judge", said: e.text, text: e.text });
    if (e.t === "aide" && /\?\s*$/.test(String(e.text))) steps.push({ kind: "ask", text: e.text });
  }
  const host = (() => { try { return new URL(rec.find((e) => e.url)?.url).host.replace(/^www\./, ""); } catch { return ""; } })();
  const name = tr(`Recorded skill ${host}`.trim(), `Recorded skill ${host}`.trim());
  return { name, slug: slugify(name), when: "", triggers: [], steps, dir, ai: false };
}

const SCHEMA = {
  type: "object",
  required: ["name", "when", "triggers", "steps"],
  properties: {
    triggers: { type: "array", items: { type: "string" }, description: "3 to 5 short phrases the user would likely say to run this skill again" },
    name: { type: "string", description: "Short skill name (3 to 6 words)" },
    when: { type: "string", description: "One sentence on when to use it" },
    steps: {
      type: "array",
      items: {
        type: "object",
        required: ["kind", "text"],
        properties: {
          kind: { type: "string", enum: [...KINDS] },
          text: { type: "string" },
          target: { type: "string" },
          selector: { type: "string" },
          value: { type: "string" },
          said: { type: "string" },
          by: { type: "string", enum: ["aide", "user"] },
        },
      },
    },
  },
};

const SYSTEM = () => `You turn a recorded working session into a reusable skill. The user said "start recording" and then worked together with Aide, their voice assistant, in the browser. The recording is the whole collaboration in order:
- {t:"say"}: what the user said to Aide (requests, questions, decisions, answers).
- {t:"aide"}: what Aide answered or asked back.
- {t:"aideTool"}: a tool Aide used (look at the screen, read the page, open, click, type, delegate to a role such as Career Coach).
- {t:"click"|"fill"|"page"}: what happened in the browser. by:"aide" = Aide did it, by:"user" = the user did it by hand.
Turn it into a short ordered step list that Aide can run next time, doing the parts Aide did and the parts the user did by hand. Rules:
- Step kinds:
  open (go to a page; target = URL),
  click (target = button name, keep its selector),
  fill (target = field name, keep selector; value = a literal value, a source like "me.surname", "me.email", "paths.resume", "paths.portfolio" when it is the user's own info, or "ask:<target>" when it comes from an ask step),
  upload (file input; value = source such as "paths.resume"),
  path (remember a folder/file location the user gave),
  judge (the user asked Aide for a decision, e.g. "should I apply to this?", and Aide judged: put the user's words in "said"; the steps after it run only if the judgement is positive),
  ask (Aide must ask the user something here because the answer can differ each time, e.g. Aide asked "do you have a website?" and the user answered; text = the question, target = what is asked; later fills use value "ask:<target>"),
  answer (Aide writes an answer to a form question from the user's portfolio; said = the user's instruction, e.g. "use my portfolio for this"),
  confirm (the user must do or approve it themself: passwords, the final submit/send/pay).
- One exchange becomes one step: the user's request + Aide's reply + the action that follows are a single step, not three. E.g. "should I apply to this?" → Aide judges → "yes, apply" → Aide clicks Easy Apply = judge step, then click step (by aide).
- When the user simply approves Aide's recommendation ("yes", "apply"), fold it into the judge step. Make a separate confirm step only when the user explicitly wants to be asked every time.
- Spoken instructions are the most important part: never drop them. Put each one where it happened.
- Drop noise: small talk, Aide's status chatter ("I'll do it", "I opened it"), screen looks, tabs only passing through, duplicate clicks, clicks on plain text.
- Only the click that actually sends something (Submit application, Send, Pay, Post) becomes a confirm step. Buttons that open or continue a form (Apply, Easy Apply, Next, Review, …more) stay click steps.
- Never include passwords or secrets.
- "triggers": 3-5 short things the user would say to run this again, in the user's language plus one English. Each must name what this skill is about (the company, site or task, e.g. "open the Acme application"). Never a phrase that fits any page, like "should I apply to this", "apply for me" or "should I apply": those would run this skill on every posting. No questions.
- "text" is one short line for the user to read, in ${ko() ? "Korean (short noun phrases like 'Easy Apply 누르기')" : "English (short imperative like 'Click Easy Apply')"}. "name" and "when" are in the same language.
- Button names, page titles and the user's words are quoted as recorded; do not translate them.`;

/** Recording folder → draft. One model call; if it fails, a draft that carries the recording over as is. */
export async function summarize(dir: string): Promise<Draft> {
  const rec = readRec(dir).filter((e) => e.t !== "start" && e.t !== "stop");
  const base = plain(dir, rec);
  if (!rec.length) return base;
  const compact = rec.slice(0, 200).map((e) => {
    const el = e.el ?? {};
    if (e.t === "page") return { t: "page", url: e.url };
    if (e.t === "say") return { t: "say", text: e.text };
    if (e.t === "aide") return { t: "aide", text: String(e.text).slice(0, 400) };
    if (e.t === "aideTool") return { t: "aideTool", tool: e.tool, text: e.text };
    return { t: e.t, by: e.by, name: el.name || el.nameAttr, role: el.role || el.tag, type: el.type, selector: el.selector, value: e.secret ? undefined : e.value, secret: e.secret || undefined, page: e.title };
  });
  try {
    const out = await claudeJson(SYSTEM(), `Recorded session (in order):\n${JSON.stringify(compact, null, 1)}`, SCHEMA, "haiku", 90_000);
    const steps = (out.steps as DraftStep[]).filter((s) => KINDS.includes(s.kind) && s.text).slice(0, 30);
    if (!steps.length) return base;
    const name = String(out.name || base.name).slice(0, 60);
    const triggers = (Array.isArray(out.triggers) ? out.triggers : []).map(String).filter(Boolean).slice(0, 6);
    return { name, slug: slugify(name), when: String(out.when || ""), triggers, steps, dir, ai: true };
  } catch {
    return base;
  }
}

/** Saves the confirmed draft: SKILL.md (read by people) + steps.json (read by the player) + rec.jsonl (original) */
export function save(d: Draft): string {
  let slug = d.slug;
  const root = join(AIDE_HOME(), "skills");
  for (let i = 2; existsSync(join(root, slug)); i++) slug = `${d.slug}-${i}`;
  const out = join(root, slug);
  mkdirSync(out, { recursive: true });
  const md = [
    "---",
    `name: ${slug}`,
    `description: ${(d.when || d.name).replace(/\n/g, " ")}`,
    `triggers: ${JSON.stringify(d.triggers)}`,
    `recorded: ${new Date().toISOString().slice(0, 10)}`,
    "source: aide-recording",
    "---",
    `# ${d.name}`,
    "",
    d.when,
    "",
    ...d.steps.map((s, i) => `${i + 1}. [${s.kind}] ${s.text}${s.said ? ` — "${s.said}"` : ""}`),
    "",
  ].join("\n");
  writeFileSync(join(out, "SKILL.md"), md);
  writeFileSync(join(out, "steps.json"), JSON.stringify({ name: d.name, when: d.when, triggers: d.triggers, steps: d.steps }, null, 2) + "\n");
  copyFileSync(join(d.dir, "rec.jsonl"), join(out, "rec.jsonl"));
  // Page frame seed: writes the selectors of recorded clicks and inputs into that page's frame (the player uses these first)
  for (const e of readRec(d.dir)) {
    const el = e.el ?? {};
    const name = el.name || el.nameAttr;
    if ((e.t === "click" || e.t === "fill") && name && e.url && !e.secret) pages.learn(e.url, name, { selector: el.selector, role: el.role || el.tag, how: "rec" });
  }
  return out;
}
