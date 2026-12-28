// Program Apply for real use, on a throwaway home with the made-up sample project and the stand-in for Claude Code: the walk's
// order (project, things, program, form, the form on the sample page in a Chrome with no window), and a press on its Programs
// page after the first run is over, two different programs in a row, the answers kept for each, and Command
// Center's own reader of them. What is not real here: Claude Code. No model runs.
//   npx tsx scripts/test-program-apply.mts      (VERBOSE=1: what was said)
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

let failed = 0, total = 0;
const ok = (name: string, cond: unknown, more: unknown = "") => { total++; console.log(`${cond ? "✓" : "✗"} ${name}${!cond && more !== "" ? ` (${JSON.stringify(more)?.slice(0, 700)})` : ""}`); if (!cond) failed++; };
const REPO = resolve(new URL("..", import.meta.url).pathname);
const root = realpathSync(mkdtempSync(join(tmpdir(), "program-apply-")));
const HOME = join(root, "home"), AIDE = join(HOME, ".aide"), SAMPLE = join(HOME, "projects", "soup-shelf"), ME = join(AIDE, "me");
for (const k of Object.keys(process.env)) if (/^(VS_|AIDE_|CLAUDE|ANTHROPIC)/.test(k) && k !== "VS_CHROME") delete process.env[k];
const standIn = join(root, "claude");
mkdirSync(ME, { recursive: true });
writeFileSync(standIn, `#!/bin/sh\nexec "${process.execPath}" "${join(REPO, "scripts/preview/claude-stand-in.mjs")}" "$@"\n`);
chmodSync(standIn, 0o755);
Object.assign(process.env, { HOME, AIDE_HOME: AIDE, VS_LOCALE: "en-US", VS_CLAUDE: standIn, VS_GH: "/usr/bin/false", VS_FIRST_RUN_PACE: "0.01", GIT_CONFIG_NOSYSTEM: "1" });
cpSync(join(REPO, "scripts/preview/sample-project"), SAMPLE, { recursive: true });
const chats = join(HOME, ".claude", "projects", SAMPLE.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(chats, { recursive: true });
for (const f of readdirSync(join(REPO, "scripts/preview/sample-chats"))) writeFileSync(join(chats, f), readFileSync(join(REPO, "scripts/preview/sample-chats", f), "utf8").replaceAll("__CWD__", SAMPLE));
writeFileSync(join(ME, "first-run.json"), JSON.stringify({ step: "done", done_at: new Date().toISOString() }));

// GitHub connected and nothing shut: what the walk's first screens would have left
writeFileSync(join(ME, "reach.json"), JSON.stringify({ github: true, text: { [SAMPLE]: "First version: 2026-01-08 (January 2026)\nReleases: 4" } }));

const J = await import("../src/first-job.ts");
const C = await import("../src/first-job-core.ts");
const A = await import("../src/first-job-apply.ts");
const TL = await import("../src/tasks.ts");
const T = await import("../src/first-run-talk.ts");
let said: string[] = [];
const d: import("../src/first-job.ts").JobDeps = { say: (l) => { said.push(l); if (process.env.VERBOSE) console.log(`    Aide: ${l}`); }, move: () => {}, openPreview: async () => {},
  job: { start: (j) => void TL.record({ id: j.id, at: new Date().toISOString(), status: "running", pack: j.pack, role: j.role, model: j.model, goal: j.asked, cwd: j.cwd, session_file: "", resume: "", runner: "project", aide: process.pid } as any), tool: () => {}, end: () => {} } };
const wait = async (cond: () => unknown, ms = 8000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 15)); return !!cond(); };
const phase = () => J.jobNow()?.phase ?? "";
/** Command Center's own code, in this home: what the page reads, and what it presses */
const py = (code: string) => { const r = spawnSync("python3", ["-c", `import json,sys\nfrom pathlib import Path\nfrom cc import fundraising as F\nH=Path(${JSON.stringify(AIDE)})\n${code}`], { cwd: join(REPO, "command-center"), encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } }); if (r.status) throw new Error(r.stderr); return JSON.parse(r.stdout); };
const page = () => py("print(json.dumps(F.state(H)))");
const row = (id: string) => page().real.programs.find((p: any) => p.id === id);
const press = (b: object) => py(`print(json.dumps(F.press(H, json.loads(${JSON.stringify(JSON.stringify(b))}))))`);
const kept = (program: string, id: string) => A.answerSets().find((s) => s.program === program)!.answers.find((a) => a.id === id)!;
// as at a normal start (src/coworker.ts), with the first run over
const stop = T.watchJob(d);

// ---------------------------------------------------------------- the first program
ok("before: shortlisted, no answers", row("yc").status === "shortlisted" && row("yc").sets.length === 0);
ok("the page's press is taken, after the first run is over", press({ do: "prepare", id: "yc" }).ok === true);
ok("the program is picked already: it asks for the project", await wait(() => phase() === "which") && J.jobNow()!.program!.id === "yc" && J.jobNow()!.page === true, J.jobNow());
ok("the page sees the same form", page().job.program === "yc" && page().job.projects[0].name === "soup-shelf", page().job);
press({ do: "project", cwd: SAMPLE });
ok("then the first question", await wait(() => phase() === "ask"), J.jobNow());
ok("the answers are kept already now, and the program is being prepared", row("yc").status === "preparing" && row("yc").sets.length === 1, row("yc").status);
ok("a general stop (Aide should stop talking) leaves the waiting form", J.stopJob() === false && phase() === "ask");
const first = J.jobNow()!.ask!.id;
press({ do: "answer", id: first, text: "x".repeat(300) });
ok("an answer that is too long is not cut in silence", await wait(() => /at most/.test(J.jobNow()!.say)) && J.jobNow()!.ask!.id === first && kept("yc", first).answer === "", J.jobNow()!.say);
const asked: string[] = [];
while (phase() === "ask") {
  const q = J.jobNow()!.ask!.id; asked.push(q);
  press({ do: "answer", id: q, text: asked.length === 2 ? "skip" : `Told ${q}` });
  await wait(() => J.jobNow()?.ask?.id !== q);
}
ok("at most five questions, then the check", asked.length <= 5 && phase() === "check", asked);
press({ do: "keep" });
ok("done, and it says where they are and that nothing was sent", await wait(() => phase() === "done") && /ready in Program Apply\. Nothing was sent/.test(J.jobNow()!.say), J.jobNow()!.say);

const set = row("yc").sets[0];
ok("every answer of the form is there", set.answers.length === A.FORM.length && set.project.name === "soup-shelf");
ok("each found one has a source and a quote; each said one says when", set.answers.filter((a: any) => a.answer).every((a: any) => (a.state === "found" ? a.source && a.quote : a.state === "said" && /^you told me on \d{4}-\d\d-\d\d$/.test(a.source))), set.answers);
ok("no answer is over its limit", set.answers.every((a: any) => a.answer.length <= a.most.characters && (!a.most.words || a.answer.split(/\s+/).filter(Boolean).length <= a.most.words)));
const blanks = set.answers.filter((a: any) => !a.answer);
ok("a blank is blank and says what is missing", blanks.length > 0 && blanks.every((a: any) => a.state === "blank" && a.missing && !a.source && !a.quote), blanks);
ok("the skipped one says so", kept("yc", asked[1]).skipped === true && kept("yc", asked[1]).answer === "");

// ---------------------------------------------------------------- another program right after it
said = [];
press({ do: "prepare", id: "spc" });
ok("the second program does not ask for the project again", await wait(() => phase() === "ask" || phase() === "check") && said.some((l) => /same project as last time/.test(l)) && !said.some((l) => /Which project/.test(l)), said);
const again: string[] = [];
while (phase() === "ask") { const q = J.jobNow()!.ask!.id; again.push(q); press({ do: "answer", id: q, text: `Told ${q}` }); await wait(() => J.jobNow()?.ask?.id !== q); }
ok("no question is asked twice, also not the skipped one", !again.some((q) => asked.includes(q)), { asked, again });
press({ do: "keep" });
await wait(() => phase() === "done");
ok("what was said for the first is in the second", kept("spc", asked[0]).answer === `Told ${asked[0]}` && kept("spc", asked[0]).state === "said");
ok("both programs keep their own answers", row("yc").sets.length === 1 && row("spc").sets.length === 1 && row("spc").status === "preparing" && row("ef").sets.length === 0 && row("ef").status === "shortlisted");
ok("each program knows what it asks itself", row("yc").questions.some((q: any) => q.id === "competitors") && !row("spc").questions.some((q: any) => q.id === "competitors") && row("ef").questions.length === 0);
if (again.length) ok("what was said later fills the same blank of the first", kept("yc", again[0]).answer === `Told ${again[0]}`, kept("yc", again[0]));

// ---------------------------------------------------------------- blanks filled and answers changed on the page
const fill = async (id: string, text: string) => { const was = C.mark(); press({ do: "fill", program: "yc", cwd: SAMPLE, product: "", id, text }); await wait(() => C.mark() !== was); };
await fill(asked[1], "Now I know");
ok("a blank that is filled on the page is filled for the other program too", kept("yc", asked[1]).answer === "Now I know" && kept("spc", asked[1]).answer === "Now I know" && !kept("yc", asked[1]).skipped, kept("spc", asked[1]));
const was = kept("spc", "what").answer;
await fill("what", "My own words");
ok("a changed answer is changed for its program; one that was found stays in the other", kept("yc", "what").answer === "My own words" && kept("spc", "what").answer === was);
await fill("what_it_does", "z".repeat(51));
ok("a change over the limit is not taken", kept("yc", "what_it_does").answer !== "z".repeat(51));

// ---------------------------------------------------------------- what the user picked, stopping, a restart, words that are no press
ok("a status the user picks later stays", py('print(json.dumps(F.set_status(H, "yc", "submitted")))').ok && row("yc").status === "submitted");
ok("a real program's status does not put it into the example's rows", !page().programs.some((p: any) => p.id === "yc"));
press({ do: "prepare", id: "yc", cwd: "" });
ok("another project can be picked", await wait(() => phase() === "which"));
press({ do: "stop" });
ok("Stop on the page stops it, and the kept answers stay", await wait(() => phase() === "failed") && row("yc").sets.length === 1 && row("yc").status === "submitted");
press({ do: "prepare", id: "techstars" });
ok("a passed deadline is said, never shown as open", await wait(() => said.some((l) => /deadline of Techstars has passed/.test(l))) && row("techstars").passed === true && row("techstars").days < 0);
await wait(() => phase() === "ask" || phase() === "check");
press({ do: "stop" }); await wait(() => phase() === "failed");
ok("a press for no program, or no such press, is refused", !press({ do: "prepare", id: "nope" }).ok && !press({ do: "finish" }).ok && !press({ do: ["prepare"] }).ok && !press({ do: "answer", id: "what", text: " " }).ok);
writeFileSync(join(ME, "first-run.json"), JSON.stringify({ step: "project", view: "" }));
ok("in the middle of the welcome it says to finish that first", /welcome page first/.test(press({ do: "prepare", id: "yc" }).error ?? ""));
writeFileSync(join(ME, "first-run.json"), JSON.stringify({ step: "done" }));
stop();
{ // a start of Aide while a form waits for an answer
  const w = J.watchActs(d, 20); press({ do: "prepare", id: "ef" }); await wait(() => phase() === "ask" || phase() === "check"); w();
  const at = phase(), id = J.jobNow()!.id, w2 = J.watchActs(d, 20);
  ok("after a restart the form is where it was", phase() === at && J.jobNow()!.id === id);
  w2();
}
rmSync(A.setsFile()); writeFileSync(A.setsFile(), "{half");
ok("a broken file of answers: the page still opens", row("yc").sets.length === 0 && existsSync(A.setsFile()));

// a program that says Submitted is not applied to twice: the user sets it back first
ok("the status is set back to apply again", py('print(json.dumps(F.set_status(H, "yc", "shortlisted")))').ok);
// ---------------------------------------------------------------- the walk's order: project, things, program, form
rmSync(A.setsFile()); rmSync(A.answersFile(), { force: true }); C.clearJob();
const S = await import("./preview/sample-form/serve.mjs" as string);
const site = createServer((req, res) => { if (S.handle(req, res)) return; res.writeHead(200, { "Content-Type": "text/html" }); res.end(readFileSync(join(REPO, "scripts/preview/sample-form/form.html"))); });
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
Object.assign(process.env, { VS_FORM_HEADLESS: "1", VS_FORM_POLL_MS: "150", VS_FORM_URL: S.formUrl((site.address() as any).port) });
const B = await import("../src/first-job-form-browser.ts"), F = await import("../src/first-job-form.ts");
const act = (a: object) => void J.doAct(a, d);
const order: string[] = [];
const seen = setInterval(() => { const p = phase(); if (p && order.at(-1) !== p) order.push(p); }, 5);
said = [];
act({ do: "start", kind: "apply" });
ok("first the project", await wait(() => phase() === "which"), phase());
act({ do: "project", cwd: SAMPLE });
ok("then the things, before any program", await wait(() => phase() === "things") && !J.jobNow()!.program, phase());
for (let i = 0; i < 20 && !["program", "failed"].includes(phase()); i++) {
  const p = phase();
  if (p === "things") act({ do: "things", id: "all", text: "no" });
  if (p === "missing") act({ do: "things", id: "all", text: "skip" });
  if (p === "latest") act({ do: "things", id: "all", text: "latest" });
  await wait(() => phase() !== p, 4000);
}
ok("then the program, after the answers are found", phase() === "program" && said.some((l) => /of 15 answers/.test(l)), [phase(), said]);
if (phase() === "program" && order.at(-1) !== "program") order.push("program"); // left again in this same moment, before the clock looks
act({ do: "program", id: "yc" });
ok("then the program's form, which wants a sign-in first", await wait(() => phase() === "signin", 20_000) && /sign in first/.test(J.jobNow()!.say), J.jobNow()?.say);
ok("the prepared answers are kept for Program Apply", row("yc").sets.length === 1 && row("yc").sets[0].answers.length === A.FORM.length);
S.press("signin");
for (;;) {
  if (!(await wait(() => ["ask", "ready", "done"].includes(phase()), 20_000)) || phase() !== "ask") break;
  const q = J.jobNow()!.ask!.id; act({ do: "answer", id: q, text: "skip" }); await wait(() => J.jobNow()?.ask?.id !== q);
}
const form = J.jobNow()!.form!;
ok("the job now holds the live page's boxes", form.some((f) => f.label === "First name") && form.some((f) => f.label === "Company name" && f.answer === "Soup Shelf" && !!f.source), form);
ok("it stops before Submit", phase() === "ready" && /press Submit yourself/.test(J.jobNow()!.say), [phase(), J.jobNow()?.say]);
S.press("submit");
ok("the user's Submit is seen", await wait(() => phase() === "done", 20_000) && J.jobNow()!.web!.sent === true, [phase(), J.jobNow()?.say]);
ok("the phases came in that order", order.filter((p) => ["which", "things", "program", "opening", "signin", "filling", "ready", "sent", "done"].includes(p)).join(" ").match(/program opening signin filling.* ready/) !== null, order);
clearInterval(seen);
F.stop(); await B.closeBrowser(); site.closeAllConnections(); site.close();
rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
console.log(failed ? `${failed} of ${total} FAILED` : `all ${total} passed`);
process.exit(failed ? 1 : 0);
