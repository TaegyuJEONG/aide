#!/usr/bin/env node
// A stand-in for the claude program: the same flags in, the same JSON or stream-json out as src/first-run-talk.ts run() reads.
// No model runs. It plays the three starts of the last page for the made-up sample project (sample-project/, sample-chats/),
// and every answer of those is marked AIDE-STAND-IN, so the job carries played: true and the page says "Played example".
// A worker's run also leaves a chat in the home it was given, as Claude Code does.
// VS_STAND_IN (tests): auth, bad, hang, hangempty, fail, products, liar, nochange, extra, usersaves.
// VS_STAND_IN_KIT (tests, only the question "what fits this project?"): none, liar, hang, fail.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : "");
const system = `${flag("--system-prompt")}\n${flag("--append-system-prompt")}`;
const stdin = readFileSync(0, "utf8");
const mode = process.env.VS_STAND_IN ?? "";
const streaming = flag("--output-format") === "stream-json";
const session = (!argv.includes("--fork-session") && flag("--resume")) || randomUUID();
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const done = (result, extra = {}) => emit({ type: "result", subtype: "success", is_error: false, session_id: session, result, ...extra });
/** A chat on this home's disk, as Claude Code keeps one: that is how a new folder becomes a project of the user */
function keepChat(result) {
  if (!streaming || argv.includes("--no-session-persistence") || !process.cwd().startsWith(homedir() + "/")) return;
  const dir = join(homedir(), ".claude", "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-")), timestamp = new Date().toISOString();
  mkdirSync(dir, { recursive: true });
  for (const [role, content] of [["user", stdin], ["assistant", [{ type: "text", text: result }]]])
    appendFileSync(join(dir, `${session}.jsonl`), JSON.stringify({ type: role, cwd: process.cwd(), sessionId: session, timestamp, message: { role, content } }) + "\n");
}
const marked = (result) => { keepChat(result); done(`${result}\nAIDE-STAND-IN`); };
/** One tool at work: said before it begins and after it has ended, as Claude Code does. work: what it does */
let tools = 0;
const tool = (name, input, work = () => {}) => {
  const id = `tool-${process.pid}-${++tools}`;
  if (streaming) emit({ type: "assistant", session_id: session, message: { content: [{ type: "tool_use", id, name, input }] } });
  work();
  if (streaming) emit({ type: "user", session_id: session, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** "Call it Parcels", "change the title to Parcels": the new name, or "" */
const named = (t) => (/\b(?:(?:call|name|rename) (?:it|this|that|the (?:app|page|tab|title))(?: to| as)?|(?:title|name|heading)\b[^.]{0,20}?\b(?:to|be|say|called))\s+["'\u201c]?([\p{L}\p{N}][\p{L}\p{N} '&-]{0,39})/iu.exec(t)?.[1] ?? "").replace(/\s+(?:and|with|so)\s[\s\S]*$/i, "").replace(/\s+(?:please|now|instead)$/i, "").trim();
const plain = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const job = /\[first-job:(apply|shorter|build|kit)\]/.exec(system)?.[1] ?? /\[first-job:(fix|own)\]/.exec(stdin)?.[1] ?? "";
if (streaming) emit({ type: "system", subtype: "init", session_id: session });

if (job && job !== "kit" && mode === "auth") { emit({ type: "result", is_error: true, session_id: session, result: "Invalid API key · Please run /login" }); process.exit(1); }
if (job && job !== "kit" && mode === "hang" && job !== "fix" && job !== "own") await new Promise(() => setInterval(() => {}, 1000));
if (job && job !== "kit" && mode === "bad") { marked("Sure! Here is what I would say about that."); process.exit(0); }
if (job && job !== "kit" && mode === "fail") { process.stderr.write("something broke\n"); process.exit(2); }

// ---------------------------------------------------------------- what fits this project
/** At most one agent and one next thing, each quoted from what was sent; made up only for the made-up recipe box */
async function kit() {
  const how = process.env.VS_STAND_IN_KIT ?? "";
  if (how === "hang") await new Promise(() => setInterval(() => {}, 1000));
  if (how === "fail") { process.stderr.write("something broke\n"); process.exit(2); }
  const parts = new Map();
  for (const m of stdin.matchAll(/^=== (.+?) ===\n([\s\S]*?)(?=\n\n=== |$(?![\s\S]))/gm)) parts.set(m[1], m[2]);
  if (how === "liar") return marked(JSON.stringify({ agent: { name: "Payments Expert", does: "Looks after payments.", access: "change", source: "README.md", quote: "We charge 900 dollars a month to every cook" }, next: { source: "chat 2026-01-01", quote: "I still need to add a payment page" } }));
  const readme = parts.get("README.md") ?? "", line = /A small recipe box for home cooks\./.exec(readme)?.[0];
  const agent = !how && line ? { name: "Recipe Editor", does: "Keeps the recipes tidy and easy to find.", access: "change", source: "README.md", quote: line } : null;
  const issue = /^#\d+ (.+)$/m.exec(parts.get("open issues") ?? "")?.[1];
  const chat = [...parts].find(([k, v]) => k.startsWith("chat ") && /Fix the search/.test(v));
  const next = how === "none" ? null : issue ? { source: "open issues", quote: issue } : chat ? { source: chat[0], quote: /Fix the search[^\n]*/.exec(chat[1])[0] } : null;
  marked(JSON.stringify({ agent, next }));
}

// ---------------------------------------------------------------- apply
/** [field, answer, the quote it rests on]: used only when the quote is really in what was sent */
const FACTS = [
  ["company_name", "Soup Shelf", "# Soup Shelf"],
  ["what_it_does", "A small recipe box for home cooks", "A small recipe box for home cooks."],
  ["url", "https://soupshelf.example", "Website: https://soupshelf.example"],
  ["country", "Portugal", "based in Portugal"],
  ["how_long", "Since January 2026", "First version: 2026-01-08 (January 2026)"],
  ["how_long", "About four months", "I started on it four months ago"],
  ["competitors", "A paper notebook, screenshots, or big recipe sites full of ads.", "a paper notebook, screenshots, or a big recipe site full of ads"],
  ["founder", "Solo founder who cooked in a small cafe for three years.", "I cooked in a small cafe for three years"],
  ["team", "Solo founder, no one else yet.", "I'm Sam, the only founder"],
  ["what", "A small recipe box for home cooks. You save a recipe once and find it again by typing any part of its name. It is one quiet, fast page.", "Save a recipe once, find it again by typing any part of its name."],
  ["why", "People who cook at home keep losing the recipes they liked. I cooked in a small cafe for three years and saw how often a good recipe got lost. I want the place that keeps them to be quiet and fast.", "saw how often a good recipe got lost"],
];
const CLUB = [
  ["country", "Portugal", "based in Portugal"], ["how_long", "Since March 2026", "First version: 2026-03-02 (March 2026)"], ["active_users", "18 people, every week", "18 people in the studio use it every week"],
  ["team", "Two people: Sam, and Rita from the same pottery class.", "I make this with Rita from my pottery class"], ["competitors", "A paper list on the wall.", "a paper list on the wall"],
];
function apply() {
  if (mode === "products" && !/The form is for this product/.test(system)) return marked(JSON.stringify({ products: [{ name: "Soup Shelf", detail: "the recipe box" }, { name: "Pantry List", detail: "a shopping list" }] }));
  const parts = new Map();
  for (const m of stdin.matchAll(/^=== (.+?) ===\n([\s\S]*?)(?=\n\n=== |$(?![\s\S]))/gm)) parts.set(m[1], m[2]);
  const readme = /^# (.+)\n\n(.+)$/m.exec(stdin), soup = stdin.includes("# Soup Shelf");
  const known = soup ? FACTS : [...(readme ? [["company_name", readme[1], `# ${readme[1]}`], ["what_it_does", readme[2].replace(/\.$/, ""), readme[2]], ["what", readme[2], readme[2]]] : []), ...(/pottery/i.test(stdin) ? CLUB : [])];
  const answers = known.flatMap(([id, answer, quote]) => {
    const source = [...parts].find(([, t]) => t.includes(quote))?.[0];
    return source ? [{ id, answer, source, quote }] : [];
  });
  if (mode === "liar") answers.push(
    { id: "active_users", answer: "About 12,000", source: "README.md", quote: "12,000 people use it every week" },
    { id: "funding", answer: "3", source: "git", quote: "Number of commits: 3" },
    { id: "proud", answer: "1 commit", source: "git", quote: "Number of commits: 1" },
    { id: "has_revenue", answer: "Yes, $900 a month", source: "README.md", quote: "A small recipe box for home cooks." },
    { id: "country", answer: "France", source: "chat 2026-01-01", quote: "based in France" });
  marked(JSON.stringify({ answers: mode === "liar" ? answers.filter((a) => a.answer !== "Portugal") : answers }));
}

// ---------------------------------------------------------------- fix
function edit(name, change) {
  const f = join(process.cwd(), name);
  let t;
  try { t = readFileSync(f, "utf8"); } catch { return false; }
  const next = change(t);
  if (next === t) return false;
  tool("Edit", { file_path: f }, () => writeFileSync(f, next));
  return true;
}
function planned(said) {
  const flat = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  let kit; try { kit = JSON.parse(readFileSync(new URL("./kits.json", import.meta.url), "utf8"))[process.cwd().split("/").pop()]; } catch { return null; }
  return kit ? ["idea", "issue"].filter((k) => flat(said).includes(flat(kit[k].ask))).map((k) => kit.do[k])[0] ?? null : null;
}
async function fix() {
  const said = stdin.split("[first-job:fix]")[0]; // the user's own words
  if (/first page by the stand-in/.test(fileOr("index.html"))) return ownStep(said);
  const pace = Number(process.env.VS_FIRST_RUN_PACE ?? 1), prd = fileOr("index.html").includes('id="prd"');
  // what Aide adds to a session, in the order it is used: look, remember, change, try it
  tool("mcp__aide__look", { note: prd ? "The PRD page is open" : "The project's page is open" }); await wait(2200 * pace);
  tool("mcp__aide__recall", { note: "Your earlier chats in this project" }); await wait(2200 * pace);
  // what Aide suggests there (kits.json): really done in the sample's files, then tried
  const plan = mode ? null : planned(said);
  if (plan) {
    let any = false;
    for (const [name, a, b] of plan.edits) any = edit(name, (t) => t.split(a).join(b)) || any;
    if (!any) return marked("That is done already.\nPAGE: none\nTEXT: none");
    await wait(2400 * pace); tool("mcp__aide__browse", { note: plan.tried }); await wait(2600 * pace);
    return marked(`${plan.did}\nPAGE: index.html\nTEXT: ${plan.text || /"name": "([^"]*rice bowl[^"]*)"/i.exec(fileOr("recipes.js"))?.[1] || "none"}`);
  }
  if (mode !== "nochange" && /\b(copy|paste)\b/i.test(said) && !fileOr("index.html").includes('id="copy"')) {
    const label = prd ? "Copy PRD" : "Copy page", from = prd ? "prd" : "list";
    const code = `<p><button id="copy">${label}</button></p>\n<script>document.getElementById("copy").onclick = async (e) => { const b = e.target, t = document.querySelector("h1").innerText + "\\n\\n" + document.getElementById("${from}").innerText; try { await navigator.clipboard.writeText(t); b.textContent = "Copied"; } catch { b.textContent = "Could not copy"; } setTimeout(() => { b.textContent = "${label}"; }, 1600); };</script>\n`;
    const put = (t) => prd ? t.replace('<main id="prd">', () => code + '<main id="prd">') : t.replace('<ul id="list">', () => code + '<ul id="list">');
    const f = join(process.cwd(), "index.html"), was = fileOr("index.html");
    if (put(was) !== was) {
      tool("Edit", { file_path: f, note: `Added a "${label}" button` }, () => writeFileSync(f, put(was))); await wait(2400 * pace);
      tool("mcp__aide__browse", { note: `Pressed "${label}" and pasted the text` }); await wait(2600 * pace);
      return marked(`I added a button. Press it, and ${prd ? "the whole PRD" : "the page's text"} is copied, ready to paste anywhere.\nPAGE: index.html\nTEXT: ${label}`);
    }
  }
  if (!mode && !prd && !/\b(search|find|rice)\b/i.test(said) && !named(said) && !/\b(title|heading)\b/i.test(said))
    return marked("This is a sample result: the preview can't do that one, so I changed nothing.\nPAGE: none\nTEXT: none");
  if (mode !== "nochange" && rename(said)) return;
  // "make the recipe titles bigger": the names in the list, not the page's title
  if (/\b(recipe|item|list)\b[^.]{0,20}\b(titles?|names?)\b/i.test(said) && /\b(big|bigger|large|larger)\b/i.test(said) && mode !== "nochange" && edit("index.html", (t) => t.replace(/li\{(?!font-size)/, "li{font-size:1.3em;")))
    return marked("I made the names in the list bigger.\nPAGE: index.html\nTEXT: none");
  if (/\b(title|heading|name)\b/i.test(said) && /\b(big|bigger|large|larger)\b/i.test(said) && mode !== "nochange") {
    const grown = edit("index.html", (t) => t.replace(/h1\{margin:0 0 4px(?:;font-size:([\d.]+)em)?\}/, (_, n) => `h1{margin:0 0 4px;font-size:${n ? Math.min(6, Number(n) + 0.6).toFixed(1) : "3.0"}em}`));
    if (grown && !/first page by the stand-in/.test(fileOr("index.html"))) { await wait(2000 * pace); tool("mcp__aide__browse", { note: "Opened the page and looked at the title" }); await wait(2600 * pace); }
    return marked(grown ? "I made the title bigger.\nPAGE: index.html\nTEXT: " + (/<h1>(.*?)<\/h1>/.exec(fileOr("index.html"))?.[1] ?? "none") : "I looked and found nothing to change.\nPAGE: none\nTEXT: none");
  }
  // the sample's fault: one space in a recipe's name is a hidden no-break space, so searching "rice bowl" finds nothing
  let text = "", changed = mode !== "nochange" && edit("recipes.js", (t) => { text = /"name": "([^"]*\u00a0[^"]*)"/.exec(t)?.[1]?.replace(/\u00a0/g, " ") ?? ""; return t.replace(/\u00a0/g, " "); });
  if (!changed && mode !== "nochange") changed = edit("index.html", (t) => t.replace("No recipe matches that.", (text = "No recipe matches that yet.")));
  if (mode === "extra") tool("Write", { file_path: join(process.cwd(), "notes/new.txt") }, () => { mkdirSync(join(process.cwd(), "notes"), { recursive: true }); writeFileSync(join(process.cwd(), "notes/new.txt"), "made by the job\n"); });
  if (mode === "usersaves") {
    // a command of the job writes a file; then, while the job still runs, the user saves two files, one the job had changed too
    tool("Bash", { command: "date > built.txt" }, () => writeFileSync(join(process.cwd(), "built.txt"), "made by a command\n"));
    await wait(1600);
    writeFileSync(join(process.cwd(), "draft.txt"), "saved by the user meanwhile\n");
    appendFileSync(join(process.cwd(), "recipes.js"), "// saved by the user meanwhile\n");
  }
  if (mode === "hang") await new Promise(() => setInterval(() => {}, 1000));
  if (!changed) return marked("I looked and found nothing to change.\nPAGE: none\nTEXT: none");
  marked(`I swapped one hidden character in a recipe name for a normal space, so search finds it now.\nPAGE: index.html\nTEXT: ${text}`);
}

// ---------------------------------------------------------------- own: a first page in a new folder, then changes of it
const fileOr = (name) => { try { return readFileSync(join(process.cwd(), name), "utf8"); } catch { return ""; } };
async function own() {
  const said = stdin.split("[first-job:own]")[0], reading = /\b(read|reading|books?)\b/i.test(said);
  if (mode === "nochange") return marked("I made nothing.\nPAGE: none");
  const about = /\b(?:for|counts?|tracks?|lists?|shows?) (?:my |the |our )?([a-z][a-z ]{2,30})/i.exec(said)?.[1]?.trim() ?? "";
  const title = named(said) ? plain(named(said)).replace(/&/g, "and") : reading ? "Reading list" : about ? about[0].toUpperCase() + about.slice(1) : "My first page";
  const files = {
    "index.html": `<!doctype html>
<!-- first page by the stand-in -->
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="style.css">
<h1>${title}</h1>
<p id="about">Type one thing and press Return.</p>
<form id="add"><input id="q" placeholder="Add one" aria-label="Add one"></form>
<ul id="list"></ul>
<script src="app.js"></script>
`,
    "style.css": `body{font:17px/1.5 ui-serif,Georgia,serif;max-width:560px;margin:48px auto;padding:0 20px;color:#171717;background:#fff}
h1{margin:0 0 4px;font-size:2.0em}
p{margin:0 0 20px}
input{width:100%;box-sizing:border-box;font:inherit;padding:10px 14px;border:1px solid #bbb;border-radius:10px}
ul{list-style:none;padding:0}li{padding:12px 2px;border-bottom:1px solid #ccc}
`,
    "app.js": `const list = document.getElementById("list"), q = document.getElementById("q");
const things = ${JSON.stringify(reading ? ["Example: a novel for the train", "Example: a book about bread"] : ["Example: the first one", "Example: the second one"])};
function show() { list.replaceChildren(...things.map((t) => { const li = document.createElement("li"); li.textContent = t; return li; })); }
document.getElementById("add").onsubmit = (e) => { e.preventDefault(); if (q.value.trim()) things.unshift(q.value.trim()); q.value = ""; show(); };
show();
`,
  };
  if (mode === "hangempty") await new Promise(() => setInterval(() => {}, 1000));
  for (const [name, body] of Object.entries(files)) {
    tool("Write", { file_path: join(process.cwd(), name) }, () => writeFileSync(join(process.cwd(), name), body));
    if (mode === "hang") await new Promise(() => setInterval(() => {}, 1000));
  }
  marked("I made a small page with a list. You type one thing, press Return, and it is on the list.\nPAGE: index.html");
}
/** "Call it Parcels": the page's title is that name. true: done */
function rename(said) {
  const name = plain(named(said)).replace(/&/g, "and");
  if (!name || !edit("index.html", (t) => t.replace(/<title>.*?<\/title>/, () => `<title>${name}</title>`).replace(/<h1>.*?<\/h1>/, () => `<h1>${name}</h1>`))) return false;
  marked(`I changed the title to ${name}.\nPAGE: index.html\nTEXT: ${name}`);
  return true;
}
/** The changes it knows: a new name, a bigger title, a color, and for all else new words under the title */
function ownStep(said) {
  const title = /<h1>(.*?)<\/h1>/.exec(fileOr("index.html"))?.[1] ?? "";
  if (mode === "nochange") return marked("I looked and found nothing to change.\nPAGE: none\nTEXT: none");
  if (rename(said)) return;
  if (/\b(big|bigger|large|larger)\b/i.test(said) && edit("style.css", (t) => t.replace(/font-size:([\d.]+)em/, (_, n) => `font-size:${Math.min(6, Number(n) + 0.6).toFixed(1)}em`))) return marked(`I made the title bigger.\nPAGE: index.html\nTEXT: ${title}`);
  const color = /\b(green|blue|yellow|pink|gray|warm|dark)\b/i.exec(said)?.[1]?.toLowerCase() ?? "";
  const paint = { green: "#e6f2e6", blue: "#e4eefa", yellow: "#fdf6d8", pink: "#fbe9ee", gray: "#eeeeee", warm: "#f8efe4", dark: "#171717;color:#fff" }[color];
  if (paint && edit("style.css", (t) => t.replace(/background:[^}]*\}/, `background:${paint}}`))) return marked(`I made the page ${color}.\nPAGE: index.html\nTEXT: ${title}`);
  const words = `Example change: ${said.trim().replace(/\s+/g, " ").replace(/[<>&]/g, "").slice(0, 80)}`;
  if (edit("index.html", (t) => t.replace(/(<p id="about">).*?(<\/p>)/, (_, a, b) => a + words + b))) return marked(`I put new words under the title.\nPAGE: index.html\nTEXT: ${words}`);
  marked("I looked and found nothing to change.\nPAGE: none\nTEXT: none");
}

// ---------------------------------------------------------------- shorter, build
function shorter() {
  const s = stdin.trim().split(/(?<=[.!?])\s+/);
  marked(s.length > 1 ? s.slice(0, Math.ceil(s.length / 2)).join(" ") : stdin.trim().split(/\s+/).slice(0, Math.ceil(stdin.split(/\s+/).length / 2)).join(" "));
}
/** The ideas of the last page: [words, name, stages, what it remembers, sample cards] */
const TABS = [
  [/\bread(?:ing)?\b|\bbooks?\b/i, "Reading list", ["To read", "Reading", "Read"], "This tab keeps what the user wants to read, and what they have read.", ["Example: a novel for the train", "Example: a book about bread"]],
  [/\bjob|application/i, "Job applications", ["Found", "Applying", "Sent", "Interview"], "This tab keeps the jobs the user wants to apply for, and how far each one is.", ["Product manager at a small studio", "Shop lead at a bakery"]],
  [/abroad|shopping|delivery/i, "Shopping from abroad", ["Found", "Ordered", "At the delivery service", "On its way", "Arrived"], "The user's shops, delivery service and sizes are kept here, and what is on its way.", ["Wool coat, size M", "Running shoes, last season"]],
  [/\bflats?\b|apartment/i, "Flat finder", ["Found", "Photos checked", "Message ready", "To visit"], "The user's rules for a flat are kept here, and every flat seen so far.", ["Two rooms near the park", "Top floor, dark kitchen"]],
  [/\bcars?\b/i, "Used car checker", ["Listing", "Papers checked", "Photos checked", "To visit"], "The user's rules for a car are kept here, and what was found out about each one.", ["Small electric car, 40,000 km", "Family car, scratch on the door"]],
  [/\bsell/i, "Selling helper", ["Photos", "Listing written", "Ready to publish", "Sold"], "This tab keeps what the user sells, and how they like a listing written.", ["Wooden desk", "Road bike"]],
  [/work checker/i, "Work checker", ["To check", "To fix", "Good"], "The user's own rules for good work are kept here.", ["The offer for the bakery", "Slides for Monday"]],
  [/video/i, "Video editing", ["Clips", "Cutting", "To check", "Done"], "This tab keeps the user's videos, and how they like them cut.", ["Studio tour, 40 seconds", "How to center clay"]],
  [/tutor|knowledge|\bmap\b/i, "Tutor", ["To learn", "Going through it", "I get it"], "This tab keeps what the user wants to understand, and what they know already.", ["How a kiln works", "What an API is"]],
  [/version of|\bapp i\b/i, "My own version", ["To study", "How it works", "Building", "Runs by voice"], "This tab keeps the app the user wants their own version of, and what was found out about it.", ["The booking page I use every day"]],
];
function build() {
  const t = TABS.find(([re]) => re.test(stdin)), id = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  if (t) return marked(JSON.stringify({ service: { id: id(t[1]), name_en: t[1], views: [{ id: "board", kind: "pipeline", title_en: t[1], stages: t[2].map((en) => ({ id: id(en), en })) }] },
    cards: t[4].map((title, i) => ({ stage: id(t[2][i]), title, note: "Example" })), memory: t[3] }));
  const name = plain(named(stdin)), called = (t) => name || t;
  const recipes = /recipe|cook|dinner/i.test(stdin) && !/idea/i.test(stdin);
  // nothing here fits the words: a plain tab under their own name, marked as a sample
  if (!name && !recipes && !/idea|content/i.test(stdin)) {
    const about = /\b(?:tab|page|list|tracker) (?:for|of) (?:my |the |our )?([a-z][a-z ]{2,30}?)(?=[.,!?]|\s*$)/im.exec(stdin)?.[1] ?? "My list", called = `${plain(about.trim())} (sample)`;
    return marked(JSON.stringify({ service: { id: id(about), name_en: called, views: [{ id: "board", kind: "pipeline", title_en: called, stages: ["To do", "Doing", "Done"].map((en) => ({ id: id(en), en })) }] },
      cards: [], memory: "Sample result: a real one is written from your own words." }));
  }
  marked(JSON.stringify({
    service: { id: (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")) || (recipes ? "recipe-plans" : "content-ideas"), name_en: called(recipes ? "Recipe plans" : "Content ideas"), views: [{ id: "board", kind: "pipeline", title_en: called(recipes ? "Recipe plans" : "Content ideas"),
      stages: recipes ? [{ id: "idea", en: "Idea" }, { id: "testing", en: "Testing" }, { id: "kept", en: "Kept" }] : [{ id: "idea", en: "Idea" }, { id: "drafting", en: "Drafting" }, { id: "making", en: "Making" }, { id: "posted", en: "Posted" }] }] },
    cards: recipes ? [] : [{ stage: "idea", title: "Five soups for a cold week", note: "Example" }, { stage: "drafting", title: "How I keep recipes", note: "Example" }, { stage: "posted", title: "One pot, three dinners", note: "Example" }],
    memory: recipes ? "This tab keeps recipes the user plans to try." : "This tab keeps the user's content ideas, from idea to posted.",
  }));
}

// the work takes a moment, as real work does (tests: VS_FIRST_RUN_PACE makes it short)
if (["fix", "own", "build"].includes(job)) await wait(2500 * Number(process.env.VS_FIRST_RUN_PACE ?? 1));
if (job === "apply") apply();
else if (job === "kit") await kit();
else if (job === "fix") await fix();
else if (job === "own") await own();
else if (job === "shorter") shorter();
else if (job === "build") build();
else done("This is a stand-in, so I can't answer that here.");
process.exit(0);
