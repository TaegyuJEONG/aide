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
for (let i = 0; i < 30 && !["program", "failed"].includes(phase()); i++) {
  const p = phase();
  if (p === "things") act({ do: "things", id: "all", text: "no" });
  if (p === "missing") act({ do: "things", id: "all", text: "skip" });
  if (p === "latest") act({ do: "things", id: "all", text: "latest" });
  if (p === "material") act({ do: "material", id: J.jobNow()!.ask!.id, text: "skip the rest" });
  if (p === "material-ready") act({ do: "answer", id: "ready", text: "choose" });
  await wait(() => phase() !== p, 4000);
}
ok("then the program, after the answers are found", phase() === "program" && said.some((l) => /I found \d+ of 14 answers/.test(l)) && said.some((l) => /application material is ready: \d+ of 14/.test(l)), [phase(), said]);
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

// ---------------------------------------------------------------- the application material
const Q = await import("../src/first-job-questions.ts"), N = await import("../src/first-job-form-answers.ts"), G = await import("../src/first-job-things.ts");
const wipe = () => { J.stopJob(true); F.stop(); for (const f of [A.setsFile(), A.answersFile(), Q.materialFile(), G.profileFile()]) rmSync(f, { force: true }); C.clearJob(); said = []; };
const entry = () => Q.entry(J.jobNow()!.project!.cwd, C.work().product ?? "")!;
const item = (id: string) => entry().items.find((x) => x.id === id)!;
const asking = () => J.jobNow()?.ask?.id ?? "";
const say = (text: string) => J.hear(text, d);
const send = async (text: string) => { const q = asking(); await say(text); return q; };
/** From the start to the first stop after the answers are read, the user showing nothing */
const toMaterial = async (cwd = SAMPLE) => {
  act({ do: "start", kind: "apply" }); await wait(() => phase() === "which");
  act({ do: "project", cwd });
  for (let i = 0; i < 20 && !["material", "material-ready", "failed"].includes(phase()); i++) {
    const p = phase();
    if (p === "things") act({ do: "things", id: "all", text: "no" });
    if (p === "missing") act({ do: "things", id: "all", text: "skip" });
    if (p === "latest") act({ do: "things", id: "all", text: "latest" });
    await wait(() => phase() !== p, 4000);
  }
};

wipe(); await toMaterial();
ok("after the things it asks, and does not go to a program", phase() === "material" && !J.jobNow()!.program && !said.some((l) => /Which program/.test(l)), [phase(), said]);
ok("it says what it found, then asks one question, with a short line under it", /^I found \d+ of 14 answers, and I kept where each one came from\. Now a few I couldn't find\. Skip any you like\. /.test(J.jobNow()!.say) && !!J.jobNow()!.ask!.help && J.jobNow()!.say.endsWith(J.jobNow()!.ask!.question), J.jobNow());
ok("the material is written for the page, box by box", entry().items.filter((x) => x.common).length === 14 && item("company_name").answer === "Soup Shelf" && item("company_name").source === "README.md" && page().material.items.length >= 14);
ok("the queue holds what is blank first, then what needs a look", asking() === "active_users" && C.work().queue!.indexOf("active_users") < C.work().queue!.indexOf("team"), C.work().queue);
ok("a team read from a chat says Please check, and no form gets it", item("team").check === true && item("team").source.startsWith("your chat") && !N.known().some((k) => k.id === "team"), item("team"));
ok("an answer the project's README says is taken as it is", !item("what_it_does").check && !item("url").check);
const q1 = asking();
await say("what do you mean?");
ok("a question is no answer: the same box is still open", asking() === q1 && /say skip/.test(J.jobNow()!.say) && !item(q1).answer, J.jobNow()!.say);
await say("play morning coffee");
ok("another wish is answered plainly and not kept", asking() === q1 && /can't do that/.test(J.jobNow()!.say) && !item(q1).answer, J.jobNow()!.say);
await say("18 people in the studio use it");
ok("a spoken or typed answer is kept, and the next question comes", await wait(() => asking() && asking() !== q1) && item(q1).answer === "18 people in the studio use it" && item(q1).state === "said" && A.saved().products?.[A.productKey(SAMPLE, "")]?.[q1]?.answer === "18 people in the studio use it", item(q1));
const q2 = await send("skip");
ok("Skip leaves it blank and does not ask it again", await wait(() => asking() !== q2) && !item(q2).answer && item(q2).skipped === true, item(q2));
{ // a start of Aide in the middle
  const at = asking(), id = J.jobNow()!.id, w = J.watchActs(d, 20);
  ok("after a restart the same question is open, with the answers kept", phase() === "material" && asking() === at && J.jobNow()!.id === id && item(q1).answer.startsWith("18 people") && page().job.ask.id === at);
  w();
}
// drawer: a change of another box while a question is open
act({ do: "material", id: "country", text: "Iceland", cwd: SAMPLE });
ok("a box can be changed on the page while another is asked", await wait(() => item("country").answer === "Iceland") && item("country").state === "said", item("country"));
while (phase() === "material" && !J.jobNow()!.ask!.check) { const q = await send("skip"); await wait(() => asking() !== q); }
ok("then the ones to look at, as a question about them", phase() === "material" && J.jobNow()!.ask!.check === true && /not sure of/.test(J.jobNow()!.say), J.jobNow()?.say);
const c1 = asking(), had = item(c1).answer;
await say("yes, that's right");
ok("yes: it is theirs now, with where it was found", await wait(() => asking() !== c1) && !item(c1).check && item(c1).answer === had && /and you said it is right/.test(item(c1).source) && N.known().some((k) => k.id === c1), item(c1));
if (phase() === "material") {
  const c2 = asking();
  await say("no");
  ok("no: it is taken out and asked plainly", asking() === c2 && !J.jobNow()!.ask!.check && !item(c2).answer && /took it out/.test(J.jobNow()!.say), [J.jobNow()?.say, item(c2)]);
}
await say("that's enough");
ok("enough: ready, how many of how many, and no program is pushed", await wait(() => phase() === "material-ready") && /Your application material is ready: \d+ of 14\./.test(J.jobNow()!.say) && /Thank you\. I'll remember/.test(J.jobNow()!.say) && !J.jobNow()!.program, J.jobNow()?.say);
await say("what happens now?");
ok("a question at ready chooses nothing", phase() === "material-ready" && /Say choose a program, or say later/.test(J.jobNow()!.say));
await say("later");
ok("Later ends it, and nothing more is asked", await wait(() => phase() === "done") && /keep your answers for later/.test(J.jobNow()!.say), J.jobNow()?.say);
ok("the answers stay after the job: the page still has them", page().material.items.find((x: any) => x.id === q1).answer.startsWith("18 people"));

// a second time for the same project: only what is still open and not skipped
J.stopJob(true); C.clearJob(); said = []; await toMaterial();
ok("the next time, what was said and what was skipped are not asked again", !(C.work().queue ?? []).includes(q1) && !(C.work().queue ?? []).includes(q2), [phase(), C.work().queue]);

// stop in the middle
wipe(); await toMaterial(); await say("18 people"); await wait(() => asking() !== "active_users");
await say("stop");
ok("stop in the middle: it stops, and what was said is kept", phase() === "failed" && A.saved().products?.[A.productKey(SAMPLE, "")]?.active_users?.answer === "18 people" && page().material.items.find((x: any) => x.id === "active_users").answer === "18 people", phase());

// a restart while the answers are being read
wipe(); await toMaterial();
{ const id = J.jobNow()!.id; C.patch(id, { phase: "reading", ask: null }); said = []; J.recover(d);
  ok("a restart while reading reads again, and asks on", await wait(() => phase() === "material", 20_000) && J.jobNow()!.id === id && said.some((l) => /couldn't find/.test(l)), [phase(), said]); }

// none of the projects: the two first questions, then the material, all on its page
wipe();
act({ do: "start", kind: "apply" }); await wait(() => phase() === "which"); act({ do: "none" });
ok("none of these: the first question is in the material", await wait(() => phase() === "ask") && page().material.items[0].id === "company_name", J.jobNow());
act({ do: "material", id: "company_name", text: "Kettle Club", cwd: "told" });
ok("... its answer is taken from there", await wait(() => asking() === "what"), J.jobNow());
act({ do: "material", id: "what", text: "A shared calendar for pottery studios", cwd: "told" });
ok("... then the questions, with nothing to read", await wait(() => phase() === "material") && page().material.items.find((x: any) => x.id === "what").answer === "A shared calendar for pottery studios", [phase(), J.jobNow()?.say]);

// everything found: nothing is asked
wipe();
writeFileSync(A.answersFile(), JSON.stringify({ me: Object.fromEntries(A.FORM.map((m) => [m.id, { answer: "Told before", at: "2026-12-01" }])), products: { [A.productKey(SAMPLE, "")]: Object.fromEntries(A.FORM.map((m) => [m.id, { answer: "Told before", at: "2026-12-01" }])) } }));
await toMaterial();
ok("everything there: ready at once, no question", phase() === "material-ready" && /ready: 14 of 14\./.test(J.jobNow()!.say) && !said.some((l) => /couldn't find/.test(l)), [phase(), said.at(-1)]);
act({ do: "answer", id: "ready", text: "choose" });
ok("Choose a program goes to the programs", await wait(() => phase() === "program"), phase());

// a project with nothing to read
wipe();
const EMPTY = join(HOME, "projects", "empty-one");
(await import("node:fs")).mkdirSync(EMPTY, { recursive: true });
const ec = join(HOME, ".claude", "projects", EMPTY.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(ec, { recursive: true });
writeFileSync(join(ec, "a.jsonl"), JSON.stringify({ type: "user", cwd: EMPTY, timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: "hi there" } }) + "\n");
await toMaterial(EMPTY);
ok("nothing to read: it does not fail, it asks from the first box", phase() === "material" && asking() === "company_name" && /couldn't find an answer/.test(J.jobNow()!.say), [phase(), J.jobNow()?.say]);

// ---------------------------------------------------------------- what counts as proven
ok("a working note does not prove a team, an address or a competitor", A.weak("team", "DESIGN-remote-service.md", "사용자가 늘어나도 혼자 운영한다") && A.weak("url", "docs/social-tab-prompt.md", "ftja.space") && A.weak("competitors", "docs/social-sources.md", "참고로 JobBoardPage는 일주일에") && A.weak("team", "README.md", "one person runs the service"));
ok("the CV, the README and the user's own words do", !A.weak("country", "your CV", "Paris, France") && !A.weak("url", "README.md", "x.example") && !A.weak("team", "README.md", "I'm the only founder") && !A.weak("why", "DESIGN.md", "people lose recipes") && !A.weak("team", "you told me on 2026-12-01", "just me"));
wipe();

F.stop(); await B.closeBrowser(); site.closeAllConnections(); site.close();
rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
console.log(failed ? `${failed} of ${total} FAILED` : `all ${total} passed`);
process.exit(failed ? 1 : 0);
