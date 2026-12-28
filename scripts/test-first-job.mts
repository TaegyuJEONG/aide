// The last page's three starts (src/first-job*.ts) on a throwaway home with the made-up sample project and the stand-in for
// Claude Code (scripts/preview/claude-stand-in.mjs). What is real here: the engine, the reading of files and chats, the check of
// quotes, the copy and the undo, git, the hooks' settings, Aide's skill step, and Command Center's own reader of services.
// What is not: Claude Code. No model runs, so what a real one answers is not tested here.
//   npx tsx scripts/test-first-job.mts      (VERBOSE=1: what was said)
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

let failed = 0, total = 0, part = "";
const ok = (name: string, cond: unknown, more: unknown = "") => { total++; console.log(`${cond ? "✓" : "✗"} [${part}] ${name}${!cond && more !== "" ? ` (${typeof more === "string" ? more : JSON.stringify(more)})` : ""}`); if (!cond) failed++; };
const REPO = resolve(new URL("..", import.meta.url).pathname);

// ---------------------------------------------------------------- the throwaway home
const root = realpathSync(mkdtempSync(join(tmpdir(), "first-job-")));
const HOME = join(root, "home"), AIDE = join(HOME, ".aide"), SAMPLE = join(HOME, "projects", "soup-shelf"), OTHER = join(HOME, "projects", "secret-notes");
mkdirSync(join(root, "cwd"), { recursive: true });
process.chdir(join(root, "cwd"));
for (const k of Object.keys(process.env)) if (/^(VS_|AIDE_|CLAUDE|ANTHROPIC)/.test(k)) delete process.env[k];
const standIn = join(root, "claude");
writeFileSync(standIn, `#!/bin/sh\nexec "${process.execPath}" "${join(REPO, "scripts/preview/claude-stand-in.mjs")}" "$@"\n`);
chmodSync(standIn, 0o755);
Object.assign(process.env, { HOME, AIDE_HOME: AIDE, CC_DATA: join(HOME, "cc-data"), VS_LOCALE: "en-US", VS_CLAUDE: standIn, VS_GH: "/usr/bin/false", VS_FIRST_RUN_PACE: "0.01", GIT_CONFIG_NOSYSTEM: "1" });

const git = (cwd: string, ...a: string[]) => String(spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).stdout).trim();
const slugOf = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");
const chatsOf = (cwd: string) => join(HOME, ".claude", "projects", slugOf(cwd));
function sample() {
  rmSync(SAMPLE, { recursive: true, force: true });
  cpSync(join(REPO, "scripts/preview/sample-project"), SAMPLE, { recursive: true });
  git(SAMPLE, "init", "-q", "-b", "main"); git(SAMPLE, "add", "-A"); git(SAMPLE, "commit", "-qm", "First", "--date", "2026-01-08T10:00:00Z");
  mkdirSync(chatsOf(SAMPLE), { recursive: true });
  for (const f of readdirSync(join(REPO, "scripts/preview/sample-chats"))) writeFileSync(join(chatsOf(SAMPLE), f), readFileSync(join(REPO, "scripts/preview/sample-chats", f), "utf8").replaceAll("__CWD__", SAMPLE));
}
sample();
mkdirSync(OTHER, { recursive: true }); mkdirSync(chatsOf(OTHER), { recursive: true });
writeFileSync(join(OTHER, "README.md"), "# Secret notes\nSECRET-FILE-WORDS\n");
writeFileSync(join(chatsOf(OTHER), "a.jsonl"), JSON.stringify({ type: "user", cwd: OTHER, timestamp: "2026-05-01T00:00:00Z", message: { role: "user", content: "SECRET-CHAT-WORDS that must never be read" } }) + "\n");
mkdirSync(join(AIDE, "me"), { recursive: true });
writeFileSync(join(AIDE, "me", "claude-projects.json"), JSON.stringify({ projects: [{ slug: slugOf(OTHER), slugs: [slugOf(OTHER)], cwd: OTHER, name: "secret-notes", on: false }] }));
writeFileSync(join(AIDE, "me", "first-run.json"), JSON.stringify({ step: "start", view: "pick" }));

// a list of programs of the test's own: made-up ones, one of them over
const LIST = join(root, "program-list.json"), TODAY = new Date(), plus = (n: number) => { const x = new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
const goodList = { checked: "2026-12-20", programs: [
  { id: "past", name: "Lantern Program", deadline: plus(-1), url: "https://lantern.example/", sign_in: true, sources: { deadline: "https://lantern.example/dates" } },
  { id: "harbor", name: "Harbor Accelerator (Spring)", deadline: plus(0), terms: "$1", url: "https://harbor.example/", form_url: "javascript:alert(1)", sign_in: false },
  { id: "open-sea", name: "Open Sea", deadline: null }, { id: "../x", name: "Bad id" }, { id: "noname" }, { id: "odd", name: "Odd Date", deadline: "2026-02-31" } ],
  questions: [{ id: "funding", question: "Raised?", asked_by: ["harbor", "past"] }, { id: "proud", question: "Proud?", asked_by: ["open-sea"] }, { id: "progress", question: "How far?", asked_by: ["harbor", "past", "open-sea"] }] };
writeFileSync(LIST, JSON.stringify(goodList)); process.env.VS_PROGRAM_LIST = LIST;

const J = await import("../src/first-job.ts");
const C = await import("../src/first-job-core.ts");
const A = await import("../src/first-job-apply.ts");
const F = await import("../src/first-job-fix.ts");
const U = await import("../src/first-job-undo.ts");
const B = await import("../src/first-job-build.ts");
const S = await import("../src/first-job-skill.ts");
const M = await import("../src/first-job-material.ts");
const R = await import("../src/first-job-reach.ts");
const G = await import("../src/first-job-git.ts");
const L = await import("../src/first-job-programs.ts");
const TL = await import("../src/tasks.ts");
const PW = await import("../src/project-work.ts");
const UP = await import("../src/user-projects.ts");
const SK = await import("../src/skills/index.ts");
const P = await import("../src/aide-paths.ts");

/** the job's card, written down as Aide does (src/coworker.ts firstJob) */
const lines = new Map<string, any>();
const board = (id = job()?.id) => TL.latest().find((t) => t.id === id) as any;
let said: string[] = [], moves: string[] = [], opened: string[] = [], pointed: any[] = [];
const d: import("../src/first-job.ts").JobDeps = {
  say: (l) => { said.push(l); if (process.env.VERBOSE) console.log(`    Aide: ${l}`); },
  move: (v) => void moves.push(v),
  openPreview: async (u) => void opened.push(u),
  point: async (o) => { pointed.push(o); return true; },
  job: {
    start: (j) => { const t = { id: j.id, at: new Date().toISOString(), status: "running", pack: j.pack, role: j.role, model: j.model, goal: j.asked, cwd: j.cwd, session_file: "", resume: "", runner: "project", aide: process.pid }; lines.set(j.id, t); TL.record(t as any); },
    tool: () => {},
    end: (j, o) => { const t = lines.get(j.id); TL.record({ ...t, status: o.ok ? "done" : "failed", summary: o.ok ? o.text : "Stopped", ...(o.look ? { look: true } : {}) }); },
  },
};
const clear = () => { said = []; moves = []; opened = []; pointed = []; };
const job = () => J.jobNow()!;
const field = (id: string) => job().form!.find((f) => f.id === id)!;
const press = (a: Record<string, unknown>) => J.doAct(a, d);
const wait = async (cond: () => unknown, ms = 8000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 20)); return !!cond(); };
// Apply in the walk goes: project, the user's things (lane "things": only its phase names are relied on), the program, the form in
// the browser (lane "form"). The form itself (its answers, check, keep) is tested by "Prepare my answers" on Program Apply's page.
const FORMS = ["ask", "product", "check", "done", "failed", "signin", "ready"];
/** From "which project?" or "your things" to the program question or past it, showing no things; pid: the program to pick there */
async function onward(pid: string | null, cwd = "") {
  if (cwd) await press({ do: "project", cwd });
  const end = Date.now() + 15_000;
  while (Date.now() < end) {
    const p = J.jobNow()?.phase ?? "";
    if (p === "things") await press({ do: "things", id: "all", text: "no" });
    else if (p === "latest" || p === "missing") await press({ do: "things", id: "all", text: "skip" });
    else if (p === "material") await press({ do: "material", id: J.jobNow()!.ask!.id, text: "skip the rest" });
    else if (p === "material-ready") await press({ do: "answer", id: "ready", text: "choose" });
    else if (p === "program") { if (pid !== null) await press({ do: "program", id: pid }); return; }
    else if (FORMS.includes(p)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}
/** Lane "things"/"form" may still ask for GitHub or the Mac's folders here: go on without */
async function without() {
  for (let k = 0; k < 2; k++) { const p = J.jobNow()?.phase; if (p === "allow" || p === "connect") await press({ do: "reach", id: p === "allow" ? "files" : "github", text: "shut" }); }
}
const applyTo = async (pid = "") => { await press({ do: "prepare", id: pid || "harbor", cwd: SAMPLE }); await without(); };
const mode = (m: string) => { if (m) process.env.VS_STAND_IN = m; else delete process.env.VS_STAND_IN; };

// ---------------------------------------------------------------- words and projects
part = "words";
ok("the last page takes words only at the start step", J.wants("Let's apply to a program.") && !J.wants("  "));
ok("what each sentence starts", J.kindIn("Let's apply to a program.") === "apply" && J.kindIn("Search can't find it.") === "fix" && J.kindIn("Make me a tab for my ideas.") === "build" && J.kindIn("what is the weather") === null);
for (const [t, k] of [["Let's continue a project.", "fix"], ["Make the title bigger", "fix"], ["Change the tab title", "fix"], ["Add a new button to the page", "fix"], ["one small next step", "fix"], ["Make a small change", "fix"],
  ["Start something new", "build"], ["Let's start something new.", "build"], ["Make me a tab for my ideas.", "build"], ["a new project", "build"], ["Let's apply to a program.", "apply"], ["hello there", null]] as const)
  ok(`"${t}" starts ${k ?? "nothing"}`, J.kindIn(t) === k, J.kindIn(t));
ok("a switched-off project is not offered", J.offered().map((p) => p.name).join() === "soup-shelf", J.offered());
const mat = M.material(SAMPLE, AIDE), all = M.asText(mat);
ok("the material has the files and the user's own words", /=== README.md ===/.test(all) && /=== chat 2026-05-02 ===/.test(all) && /based in Portugal/.test(all), [...mat.keys()]);
ok("... and nothing Claude wrote", !/I kept the page to one search box/.test(all));
ok("a switched-off project gives nothing", M.material(OTHER, AIDE).size === 0 && !all.includes("SECRET"));
writeFileSync(join(SAMPLE, ".env"), "KEY=SECRET-ENV\n"); symlinkSync(join(OTHER, "README.md"), join(SAMPLE, "linked.md"));
ok("no secret file, and no link that leads out of the project", !M.asText(M.material(SAMPLE, AIDE)).includes("SECRET"));
sample();

// ---------------------------------------------------------------- apply
part = "apply";
clear();
// through the file the page writes, as in real use
const stopWatch = J.watchActs(d, 30);
C.act({ do: "start", kind: "apply" });
ok("the walk asks which project first", await wait(() => J.jobNow()?.phase === "which") && job().projects!.length === 1 && job().checked === "2026-12-20" && moves[0] === "job", J.jobNow());
await onward(null, SAMPLE);
ok("... then the user's things, then which program", await wait(() => J.jobNow()?.phase === "program") && job().programs!.length === 4 && job().project!.cwd === SAMPLE, J.jobNow());
ok("the open ones come first, a passed one says so, today is not passed", job().programs!.map((p) => `${p.id}:${p.passed}`).join() === "harbor:false,open-sea:null,odd:null,past:true", job().programs);
ok("a row without an id or a name is left out, a link that is no web address and a date that does not exist are unknown", job().programs!.find((p) => p.id === "harbor")!.form_url === null && job().programs!.find((p) => p.id === "odd")!.deadline === null);
C.act({ do: "program", id: "harbor" });
ok("... then the form for it", await wait(() => FORMS.includes(J.jobNow()?.phase ?? ""), 12_000) && job().program!.name === "Harbor Accelerator (Spring)" && !!job().form?.length, J.jobNow());
await press({ do: "again" });
rmSync(A.answersFile(), { force: true }); clear();
C.act({ do: "prepare", id: "harbor", cwd: SAMPLE });
await wait(() => ["ask", "connect", "allow"].includes(J.jobNow()?.phase ?? "")); await without();
ok("Prepare my answers: fills the form and asks", await wait(() => J.jobNow()?.phase === "ask") && job().program!.id === "harbor", J.jobNow());
ok("every field of the form, marked as played", job().form!.length === A.FORM.length && job().played === true);
ok("every filled answer has a source and a quote that is really there", job().form!.filter((f) => f.state === "filled").every((f) => {
  const label = f.source.startsWith("your chat, ") ? `chat ${f.source.slice(11)}` : f.source;
  // the history and releases as Aide words them (first-job-reach.ts)
  const text = f.source === "GitHub" ? R.githubText(SAMPLE) : M.material(SAMPLE, AIDE).get(label);
  return f.quote && text?.includes(f.quote);
}), job().form);
ok("ten are filled", job().form!.filter((f) => f.state === "filled").length === 10, job().form!.map((f) => `${f.id}:${f.state}`));
// tolerant (lane "form" decides which source wins): the version history or the user's own chat
ok("when it began comes from the version history or the chats", /January 2026|four months/.test(field("how_long").answer) && !!field("how_long").source, field("how_long"));
ok("asks what only the user knows, one at a time", job().ask!.id === "active_users" && field("has_revenue").state !== "filled" && field("money").state !== "filled", [job().ask, field("money")]);
C.act({ do: "answer", id: "active_users", text: "About 40" });
ok("then the next", await wait(() => J.jobNow()?.ask?.id === "has_revenue"));
C.act({ do: "answer", id: "active_users", text: "Late words for the question before" });
ok("words for a question that is answered already are not put under the next one", await wait(() => /answered already/.test(job().say)) && field("active_users").answer === "About 40" && job().ask!.id === "has_revenue", job().say);
await J.hear("What do you mean?", d);
ok("a question back is no answer", job().ask!.id === "has_revenue" && field("has_revenue").answer === "" && /need your answer/.test(job().say), job().say);
await J.hear("Not yet", d);
ok("the most asked question of the programs comes next", await wait(() => job().ask?.id === "funding"), C.work().queue);
await J.hear("No", d);
// however many questions lane "form" still has
for (let k = 0; k < 8 && job().phase !== "check"; k++) { await wait(() => !!job().ask || job().phase === "check", 2000); if (job().ask) await press({ do: "answer", id: job().ask!.id, text: "A recipe page my friends use" }); await new Promise((r) => setTimeout(r, 50)); }
ok("a spoken answer counts; then the check", job().phase === "check" && field("has_revenue").state === "said" && job().check === "why" && /Keep it, or make it shorter/.test(job().say), job().say);
const long = field("why").answer;
await J.hear("make it shorter", d);
ok("Make it shorter really shortens", field("why").answer.split(" ").length < long.split(" ").length && field("why").answer.length < long.length && job().phase === "check", field("why").answer);
C.act({ do: "keep", id: "why" });
ok("Keep it ends it; nothing is sent, and it says so", await wait(() => J.jobNow()?.phase === "done") && field("why").state === "kept" && /nothing was sent/i.test(job().say) && moves.includes("end"));
ok("the picked program is there to the end, and named", job().program!.id === "harbor" && /Harbor Accelerator/.test(job().say), job().say);
ok("the work board has it as a finished job of Program Apply, where the Applier is listed, waiting for a look", board().status === "done" && board().look === true && board().pack === "Program Apply" && /Harbor Accelerator.*Nothing was sent/.test(board().summary), board());
stopWatch();
clear();
await J.hear("Let's apply to a program.", d);
ok("said aloud: which project", job().phase === "which", job());
await press({ do: "prepare", id: "open-sea", cwd: SAMPLE }); await without();
await wait(() => job().phase === "check" || (job().phase === "ask" && !!job().ask));
ok("a second form, for another program, asks nothing again, only what is still blank", job().program!.id === "open-sea" && field("proud").state === "said" && field("active_users").answer === "About 40" && field("active_users").state === "said" && !said.some((l) => /How many people|making money/.test(l)), [job().phase, said]);

part = "apply: checks";
ok("a shorter text may not add a number or grow", A.reallyShorter("We help many cooks keep recipes.", "We help 500 cooks.") === "" && A.reallyShorter("Short one here.", "A much longer one than before, sorry.") === "");
rmSync(A.answersFile(), { force: true });
mode("liar");
await applyTo();
ok("an invented quote is not shown", field("active_users").answer === "" , field("active_users"));
ok("a number the quote does not have is not shown", field("has_revenue").answer === "", field("has_revenue"));
ok("a source that was never sent is not shown", field("country").answer === "", field("country"));
ok("nothing about money or people rests on the version history", field("funding").answer === "" && field("proud").answer === "", [field("funding"), field("proud")]);
ok("... they become a few questions", C.work().queue!.length >= 1 && C.work().queue!.length <= 5 && job().phase === "ask", C.work().queue);
const asked = C.work().queue!.length;
for (let k = 0; k < 8 && job().phase === "ask"; k++) { await J.hear("skip", d); await new Promise((r) => setTimeout(r, 50)); }
{ const s = JSON.parse(readFileSync(A.answersFile(), "utf8")), all = [...Object.values(s.me ?? {}), ...Object.values(s.products ?? {}).flatMap((x: any) => Object.values(x))] as any[];
  ok("skipped questions stay blank: only the skip is kept, so they are not asked again", job().phase !== "ask" && all.length === asked && all.every((x) => x.answer === ""), s); }
rmSync(A.answersFile());
mode("products");
await applyTo();
ok("two products: it asks which", job().phase === "product" && job().products!.length === 2 && job().ask!.id === "product", job());
await press({ do: "answer", id: "product", text: "Soup Shelf" });
ok("then fills for that one", job().phase === "ask" && C.work().product === "Soup Shelf", job().phase);

part = "apply: programs";
mode("");
const programs = async () => { await press({ do: "start", kind: "apply" }); await onward(null, SAMPLE); await wait(() => job().phase === "program"); };
clear(); await programs();
await press({ do: "program", id: "past" });
ok("a passed deadline is said, and it can still be prepared", await wait(() => FORMS.includes(job().phase)) && job().program!.id === "past", [job().phase, job().program]);
await programs(); await press({ do: "program", id: "nope" });
ok("a program that is not on the list: says so, the list stays", job().phase === "program" && /isn't on my list/.test(job().say) && job().programs!.length === 4, job().say);
await J.hear("something about cheese", d);
ok("words that name none: the list stays and it says what to do", job().phase === "program" && !!job().say, job().say);
await J.hear("go back", d); await J.hear("Let's apply to Harbor Accelerator", d);
ok("a start that names the program keeps it, and asks the project", job().phase === "which" && job().program!.id === "harbor", job());
for (const [what, make] of [["missing", () => rmSync(LIST)], ["broken", () => writeFileSync(LIST, "{not json")], ["empty", () => writeFileSync(LIST, '{"programs":[]}')]] as const) {
  make(); await programs();
  ok(`a ${what} list: no program is made up, and Aide says something`, job().programs?.length === 0 && !!job().say, [job().phase, job().say]);
}
writeFileSync(LIST, JSON.stringify(goodList));
delete process.env.VS_PROGRAM_LIST;
const real = L.programList();
ok("the list that comes with Aide loads, each row with its official pages", !real.problem && real.programs.length >= 5 && real.programs.every((p) => p.url && Object.keys(p.sources).length > 0) && real.questions.length > 0, real.problem);
ok("every common question the form uses is in that list", A.FORM.every((f) => !f.asks || real.questions.some((q) => q.id === f.asks)));
process.env.VS_PROGRAM_LIST = LIST;
ok("words that name two programs name none", L.programIn("Harbor or Open Sea", real.programs) === null);
ok("the most asked questions come first", A.askFirst(real.questions)[0] === "active_users" && A.askFirst(real.questions)[1] === "has_revenue", A.askFirst(real.questions));

part = "git facts";
ok("a public address, never a name or a token in it", G.publicRemote("https://user:ghp_SECRET" + "@github.com/some/thing.git?x=SECRET") === "https://github.com/some/thing" && G.publicRemote("git@gitlab.com:a/b/c.git") === "https://gitlab.com/a/b/c" && G.publicRemote("ssh://git@github.com/a/b") === "https://github.com/a/b");
ok("no other remote is told", ["https://git.company.example/a/b", "/Users/x/repo", "file:///x/y", "git@my-alias:a/b", "https://github.com.evil.example/a/b", "https://github.com/a", ""].every((x) => G.publicRemote(x) === ""));
git(SAMPLE, "remote", "add", "origin", "https://me:ghp_SECRETTOKEN" + "@github.com/sample/soup-shelf.git");
const facts = M.material(SAMPLE, AIDE).get("git") ?? "";
ok("address, first commit, number of commits, languages, names", ["Remote address: https://github.com/sample/soup-shelf", "First commit: 2026-01-08 (January 2026)", "Number of commits: 1", "JavaScript", "recipes.js"].every((x) => facts.includes(x)) && !/SECRET|me:/.test(facts), facts);
mkdirSync(join(SAMPLE, "inner"));
ok("a folder inside another project has no facts of its own", G.gitFacts(join(SAMPLE, "inner")) === "" && G.gitFacts(OTHER) === "");
rmSync(join(SAMPLE, ".git"), { recursive: true });
ok("no version history: the material has none", !M.material(SAMPLE, AIDE).has("git"));
sample();

// ---------------------------------------------------------------- failures
part = "failures";
// lane "things": the made-up reach of today says GitHub is connected, so no question stands before the form's reading
writeFileSync(join(AIDE, "me", "reach.json"), JSON.stringify({ github: true }));
for (const [m, expect] of [["auth", /log in/i], ["bad", /couldn't read/i], ["fail", /couldn't finish/i]] as const) {
  mode(m); await applyTo();
  ok(`${m}: failed, in plain words`, job().phase === "failed" && expect.test(job().error), job().error || job().phase);
}
mode("hang"); process.env.VS_FIRST_JOB_TIMEOUT_MS = "600";
await applyTo();
ok("a time-out ends it", job().phase === "failed" && /too long/.test(job().error), job().error);
delete process.env.VS_FIRST_JOB_TIMEOUT_MS;
let run = press({ do: "prepare", id: "harbor", cwd: SAMPLE });
await wait(() => J.jobNow()?.phase === "reading"); await new Promise((r) => setTimeout(r, 200));
ok("Stop in the middle", J.stopJob() === true && job().phase === "failed" && /stopped/i.test(job().say));
await run;
ok("... and what comes back late changes nothing", job().phase === "failed" && !J.stopJob());
ok("... and the board says it was stopped", board().status === "failed", board());
run = press({ do: "prepare", id: "harbor", cwd: SAMPLE });
await new Promise((r) => setTimeout(r, 200));
await press({ do: "start", kind: "build" });
await run;
ok("another start in the middle takes over", job().kind === "build" && job().phase === "words");
process.env.VS_CLAUDE = join(root, "no-such-claude"); mode("");
await press({ do: "start", kind: "build" }); await J.hear("Make me a tab for my ideas", d);
ok("no Claude Code at all: says how to fix it", job().phase === "failed" && /can't start Claude Code/.test(job().error), job().error);
process.env.VS_CLAUDE = standIn;
await J.hear("Let's apply to a program", d);
ok("after a failure another start works", job().phase === "which");
await press({ do: "again" });
ok("again: back to the pick", J.jobNow() === null && moves.at(-1) === "pick");
const phase = (kind: "apply" | "build", p: string) => { const j = C.begin(kind, p); J.recover(d); return J.jobNow()!; };
ok("a restart while reading or making does not hang", phase("apply", "reading").phase === "failed" && phase("build", "making").phase === "failed");
ok("a restart at a question keeps the question", (() => { const x = C.begin("apply", "ask", { ask: { id: "url", question: "Q?" } }); J.recover(d); return job().id === x.id && job().phase === "ask" && job().ask!.id === "url"; })());
ok("a restart between two questions asks the next one", (() => { C.begin("apply", "ask", { ask: null, form: A.FORM.map((f) => ({ id: f.id, label: f.label, long: !!f.long, answer: "", source: "", quote: "", state: "empty" as const })) }); C.keepWork({ queue: ["funding"] }); J.recover(d); return job().ask?.id === "funding"; })());
await press({ do: "finish" });
ok("finish: the job is gone and the first run is told", J.jobNow() === null && moves.at(-1) === "done");

// ---------------------------------------------------------------- none of the projects, the counts, and the voice first
part = "told once";
{
  rmSync(A.answersFile(), { force: true }); rmSync(A.setsFile(), { force: true });
  P.savePack("fundraising", { name: "Program Apply", aliases: [], roles: ["Applier"], repos: [], summary: "Example", memories: [] });
  // the questions are asked by "Prepare my answers": the walk fills a form in the browser instead (lane "form")
  const go = async () => { await press({ do: "prepare", id: "harbor" }); };
  await go(); await press({ do: "none" });
  await J.hear("Mina's Candles", d); await J.hear("I sell handmade candles", d);
  await wait(() => job().phase === "program"); await onward("harbor");
  await wait(() => job().phase === "ask" && !!job().ask);
  const first = job().ask!.id; await J.hear("About 40 a month", d);
  const rows = () => readFileSync(join(AIDE, "projects", "fundraising", "shared", "told.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  ok("what the user told is in Memory, under Program Apply", rows().length === 3 && rows().every((r: any) => r.about === "Mina's Candles") && P.loadPack("fundraising").memory_files?.some((f: any) => f.id === "told" && f.path === "shared/told.jsonl"), rows());
  await press({ do: "stop" });
  await press({ do: "start", kind: "apply" });
  ok("the next form offers it beside the projects", job().phase === "which" && job().projects!.some((p) => p.name === "Mina's Candles") && job().projects!.some((p) => p.cwd === SAMPLE), job().projects);
  await J.hear("Mina's candles", d); await wait(() => job().phase === "program"); await onward("harbor"); await go(); await wait(() => job().phase === "ask" && !!job().ask);
  ok("... and asks neither its name, nor what it is, nor the answer again", !["company_name", "what", first].includes(job().ask!.id) && field("company_name").answer === "Mina's Candles" && field("what").answer === "I sell handmade candles" && field(first).answer === "About 40 a month", job().ask);
  await go(); await press({ do: "none" }); await J.hear("mina's candles", d); await wait(() => job().phase === "program"); await onward("harbor"); await go(); await wait(() => job().phase === "ask" && !!job().ask && !job().told);
  ok("... also when None of these is pressed and the same name is said", job().ask!.id !== "what" && field("what").answer === "I sell handmade candles", job().ask);
  await press({ do: "again" });
  rmSync(A.answersFile(), { force: true }); rmSync(A.setsFile(), { force: true });
}
part = "an app's name and page";
{
  const O2 = await import("../src/first-job-own.ts"), opened: string[] = [], d2 = { ...d, open: async (u: string) => { opened.push(u); } };
  await press({ do: "start", kind: "build" }); await J.hear("An app of its own that counts my candle stock", d2);
  await wait(() => job().phase === "made" || job().phase === "failed");
  const j = job(), t = TL.latest().find((x) => x.id === j.id)!, id = UP.entryOf(j.project!.cwd)!.id;
  ok("it has a name people would give it, the card too", j.project!.name === "Candle stock" && t.pack === "Candle stock" && /candle-stock$/.test(j.project!.cwd), [j.project, t.pack]);
  ok("its card and its place in Memory have a page to open", t.page === true && P.loadPack(id).memory_files?.[0]?.id === "app" && existsSync(P.setupAnswers(id).app), P.loadPack(id));
  await J.doAct({ do: "open", project: id }, d2);
  ok("Open brings that page to the front", opened.length === 1 && /candle-stock\/index\.html$/.test(opened[0]), opened);
  for (const x of ["", "fundraising", "../etc", "nothing"]) await O2.open(d2, x);
  ok("... and nothing that is not a project of the user's own", opened.length === 1, opened);
  await press({ do: "again" });
}
part = "continue: where the names come from";
{
  await press({ do: "start", kind: "fix" });
  ok("the question says the projects were found in the Claude Code chats", /Claude Code/.test(job().say) && !!job().projects!.length, job().say);
  await press({ do: "again" });
}
part = "none of these";
{
  rmSync(A.answersFile(), { force: true }); rmSync(A.setsFile(), { force: true });
  const three = (line: string) => { const NUM = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen"], n = (re: RegExp) => { const w = re.exec(line)?.[1]?.toLowerCase() ?? ""; return Number(w) || Math.max(0, NUM.indexOf(w)); }; return n(/^(\d+) of 16/) + n(/ask you (\w+)/) + n(/(\w+) stays? blank/); };
  clear(); await applyTo("harbor"); await wait(() => said.some((l) => /of 16/.test(l)));
  const counts = said.find((l) => /of 16/.test(l)) ?? "";
  ok("filled, asked and blank add up to the whole form", three(counts) === 16, counts);
  await press({ do: "again" });

  // lane "form": what follows "none of these" is its flow; only that nothing but the user's own words goes in is held here
  clear(); await press({ do: "start", kind: "apply" });
  await press({ do: "none" });
  ok("None of these: it asks for the name", job().phase === "ask" && job().ask!.id === "company_name" && /What is it called/.test(job().say), job());
  await press({ do: "answer", id: "company_name", text: "My online shop." });
  ok("... then for one sentence", job().ask!.id === "what" && /one sentence/i.test(job().say) && job().project!.name === "My online shop", job());
  await press({ do: "answer", id: "what", text: "I sell handmade mugs." });
  await onward("harbor");
  await wait(() => FORMS.includes(job().phase));
  const own = job().form!.filter((f) => f.answer);
  ok("only the user's own words are in the form", own.map((f) => `${f.id}=${f.answer}`).join() === "company_name=My online shop,what=I sell handmade mugs." && own.every((f) => f.state === "said"), own);
  await press({ do: "again" });
  clear(); await press({ do: "prepare", id: "open-sea" }); await without();
  ok("the next program does not ask again what it is called", await wait(() => job().phase !== "program") && !said.some((l) => /is it called/.test(l)), said);
  await press({ do: "stop" });

  await press({ do: "start", kind: "apply" });
  await J.hear("My flower stand", d);
  ok("a name no project has is taken as none of these", job().phase === "ask" && job().ask!.id === "what" && field("company_name").answer === "My flower stand" && /don't see that one/.test(job().say), job());
  await press({ do: "start", kind: "apply" }); await J.hear("Start something new", d);
  ok("... another start is still heard there", job().kind === "build", job());
  await press({ do: "start", kind: "fix" }); await J.hear("My flower stand", d);
  ok("Continue: no such project is said, with the way to something new", job().kind === "fix" && job().phase === "which" && /don't see a project with that name.*something new/.test(job().say), job().say);
  await J.hear("None of these", d);
  ok("... none of these goes to something new", job().kind === "build" && job().phase === "words" && /^Okay, none of these/.test(job().say), job());
  mode("");

  // a voice that takes time: a line begins, and only then the page shows it
  let until = 0; const began: [string, number][] = [];
  const v: typeof d = { ...d, speaking: () => Date.now() < until, quiet: () => { until = 0; }, say: (l) => { began.push([l, Date.now()]); until = Date.now() + 700; } };
  const go = (a: Record<string, unknown>) => J.doAct(a, v);
  rmSync(A.answersFile(), { force: true });
  const early: string[] = [], look = setInterval(() => { const s = J.jobNow()?.say; if (s && !began.some(([l]) => l === s)) early.push(s); }, 5);
  void go({ do: "prepare", id: "harbor", cwd: SAMPLE });
  ok("the first question is shown when it is asked", await wait(() => job().ask?.id === "active_users"));
  clearInterval(look);
  const at = (re: RegExp) => began.find(([l]) => re.test(l))?.[1] ?? 0;
  ok("... no line is on the page before Aide begins it", !early.length, early);
  ok("... and no line begins over the one before", at(/of 16/) - at(/reading that project/) >= 690 && at(/How many people/) - at(/of 16/) >= 690, began);
  rmSync(A.answersFile(), { force: true });
  await go({ do: "again" }); void go({ do: "prepare", id: "harbor", cwd: SAMPLE });
  await wait(() => /of 16/.test(job().say));
  await J.hear("Two hundred people", v);
  ok("words said before the question came are no answer to it: it is asked", job().ask?.id === "active_users" && !field("active_users").answer && began.at(-1)![0] === job().ask!.question, [job().ask, began.at(-1)]);
  await go({ do: "again" }); C.clearJob(); clear();
}

// ---------------------------------------------------------------- every press and every sentence is answered
// The first time a project is picked, its agents are suggested (tested in "continue" below). Here the answer is "not now", once
await press({ do: "start", kind: "fix" }); await press({ do: "project", cwd: SAMPLE }); await press({ do: "say", text: "Not now" });
await press({ do: "again" });
part = "no dead press";
{
  const form = A.FORM.map((f) => ({ id: f.id, label: f.label, long: !!f.long, answer: "x", source: "README.md", quote: "x", state: "filled" as const }));
  const at: ["apply" | "fix" | "build", string, any][] = [["apply", "program", { programs: L.programList().programs }], ["apply", "which", { projects: J.offered() }], ["apply", "product", { project: { cwd: SAMPLE, name: "soup-shelf" }, products: [], ask: { id: "product", question: "Which?" } }], ["apply", "ask", { form, project: { cwd: SAMPLE, name: "soup-shelf" }, ask: { id: "url", question: "Q?" } }], ["apply", "check", { form, project: { cwd: SAMPLE, name: "soup-shelf" }, check: "why" }],
    ["apply", "done", { form }], ["fix", "which", { projects: [] }], ["fix", "words", { project: { cwd: SAMPLE, name: "soup-shelf" } }], ["fix", "next", { project: { cwd: SAMPLE, name: "soup-shelf" }, steps: [] }], ["build", "where", { ask: { id: "where", question: "?" }, choices: [] }], ["build", "next", { where: "own", project: { cwd: SAMPLE, name: "soup-shelf" } }], ["fix", "look", { project: { cwd: SAMPLE, name: "soup-shelf" }, change: { summary: "s", url: "", text: "", before: "", after: "" } }], ["fix", "failed", {}], ["build", "words", {}], ["build", "making", {}], ["build", "add", { parts: { tab: "t", memory: "m", skill: "New idea" } }], ["build", "done", {}]];
  const acts: [string, () => Promise<void>][] = [["nonsense words", () => J.hear("purple monkey dishwasher", d)], ["a late project press", () => press({ do: "project", cwd: "/nowhere" })], ["a late answer", () => press({ do: "answer", id: "zzz", text: "hello" })], ["a late program press", () => press({ do: "program", id: "zzz" })],
    ["a late undo", () => press({ do: "undo" })], ["a late shorter", () => press({ do: "shorter", id: "zzz" })], ["again", () => press({ do: "again" })]];
  const dead: string[] = [];
  mode("bad");
  for (const [k, ph, more] of at) for (const [name, go] of acts) {
    C.begin(k, ph, more);
    const was = C.mark();
    await new Promise((r) => setTimeout(r, 2));
    const p = go(), now = C.mark(); // at once, not when Claude Code has answered
    if (now === was) dead.push(`${k}/${ph}: ${name}`);
    J.stopJob(); await p; await F.idle();
  }
  ok("in every phase each press and each sentence changes what the page reads, at once", !dead.length, dead);
  const later = () => { try { return JSON.parse(readFileSync(join(HOME, "cc-data", "later.json"), "utf8")); } catch { return []; } };
  C.clearJob(); await J.hear("purple monkey dishwasher", d);
  ok("... also at the three starts, where there is no job", J.jobNow() === null && /^I heard you\. Here I can start one of these three/.test(JSON.parse(C.mark()).say) && !later().length, C.mark());
  clear(); await J.hear("Help me answer customer emails about late parcels", d);
  ok("something to do that cannot start here: it is on the board's Later list, and that is said, once", JSON.parse(C.mark()).heard === "Help me answer customer emails about late parcels" && /on your Later list/.test(JSON.parse(C.mark()).say) && said.length === 1 && later().map((x: any) => x.title).join() === "Help me answer customer emails about late parcels", [C.mark(), said, later()]);
  await J.hear("Help me answer customer emails about late parcels", d);
  ok("... said twice it is there once", later().length === 1, later());
  // Command Center takes a line off its list when Aide has heard it (cc/later.py now)
  { const was = later(); writeFileSync(join(HOME, "cc-data", "later.json"), "[]");
    clear(); await J.hear(`Do this job from my Later list now: ${was[0].title}. Only do what can be undone. Do not push, send, delete, pay or sign in.`, d);
    ok("... Now pressed during the welcome: it stays on the list under its own words, and that is said", later().length === 1 && later()[0].title === was[0].title && /stays on your Later list/.test(said.join()), [later(), said]); }
  await J.hear("How much does this cost me each month?", d);
  ok("a question is no job: it is not put on the list", later().length === 1 && /ask me for anything else/.test(JSON.parse(C.mark()).say), later());
  C.clearJob();
  { const x = C.begin("fix", "done"); await J.hear("What is the weather", d); ok("... also after a job is over", job().id === x.id && job().heard === "What is the weather" && /start one of these three/.test(job().say), job()); await press({ do: "start", kind: "fix" }); ok("... and gone with the next start", !job().heard && job().phase === "which"); await press({ do: "again" }); ok("... at the three starts too", !JSON.parse(C.mark()).heard); }
  mode("");
  rmSync(A.answersFile(), { force: true });
  await applyTo();
  await wait(() => job().phase === "ask");
  rmSync(A.answersFile(), { force: true });
  await press({ do: "answer", id: job().ask!.id, text: "stop" });
  ok("the typed word stop stops, and is not saved as an answer", job().phase === "failed" && !existsSync(A.answersFile()), job().phase);
  await applyTo();
  await press({ do: "answer", id: job().ask!.id, text: "go back" });
  ok("... and go back goes back", J.jobNow() === null && moves.at(-1) === "pick");
  await press({ do: "start", kind: "apply" }); await press({ do: "start", kind: "apply" }); await press({ do: "again" }); await press({ do: "start", kind: "fix" });
  ok("pressing twice, going back, another start", job().kind === "fix" && job().phase === "which");
  await J.hear("Start something new", d);
  ok("at which project, another start is heard", job().kind === "build" && job().phase === "words", job());
  await J.hear("Let's continue a project", d);
  ok("at the words of a new tab, too", job().kind === "fix" && job().phase === "which", job());
  await press({ do: "again" });
  await J.hear("continue soup shelf", d);
  ok("a start that names the project goes on to the next step", job().phase === "words" && job().project!.cwd === SAMPLE, job());
  await J.hear("fix something", d);
  ok("a next step that says nothing is asked again", job().phase === "words" && /one small next step/.test(job().say), job().say);
  // the presses of a time when Aide was away
  await press({ do: "again" });
  appendFileSync(C.actFile(), JSON.stringify({ at: new Date(Date.now() - 120_000).toISOString(), do: "start", kind: "build" }) + "\n");
  const w = J.watchActs(d, 20); await new Promise((r) => setTimeout(r, 100));
  ok("a press from two minutes ago is not done at Aide's start", J.jobNow() === null, J.jobNow());
  C.act({ do: "start", kind: "build" });
  ok("... a new one is", await wait(() => J.jobNow()?.kind === "build"));
  w();
  await press({ do: "finish" });
}

// ---------------------------------------------------------------- fix
part = "fix";
ok("nothing of Aide's own cuts a line that is being said: only the user's words and presses do", (() => { let cuts = 0; const d2 = { ...d, quiet: () => { cuts++; } }; const x = C.begin("build", "making"); C.say(d2, x.id, "Making it now.", {}); C.say(d2, x.id, "Here it is.", { phase: "made" }); C.say(d2, x.id, "It has a skill.", { phase: "add" }); return cuts === 0; })());
C.clearJob();
const RECIPES = join(SAMPLE, "recipes.js");
const tree = () => {
  const out: Record<string, string> = {};
  const go = (rel: string) => { for (const e of readdirSync(join(SAMPLE, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name, f = join(SAMPLE, r);
    if (e.name === ".git") continue;
    if (e.isDirectory()) { out[`${r}/`] = ""; go(r); } else out[r] = e.isSymbolicLink() ? `-> ${readlinkSync(f)}` : `${lstatSync(f).mode & 0o777} ${readFileSync(f).toString("base64")}`;
  } };
  go("");
  return out;
};
/** the user's own unsaved work: a change not saved, one staged, a new file and an ignored one */
function dirty() {
  sample();
  writeFileSync(RECIPES, readFileSync(RECIPES, "utf8") + "// my own unsaved note\n");
  appendFileSync(join(SAMPLE, "README.md"), "my staged line\n"); git(SAMPLE, "add", "README.md");
  writeFileSync(join(SAMPLE, "draft.txt"), "not saved yet\n");
  writeFileSync(join(SAMPLE, ".gitignore"), "local.txt\n"); writeFileSync(join(SAMPLE, "local.txt"), "ignored by git\n");
}
const fixIt = async () => { clear(); await press({ do: "start", kind: "fix" }); await press({ do: "project", cwd: SAMPLE }); await J.hear("Search can't find rice bowl", d); await F.idle(); };
mode("");
dirty();
let was = tree(), status = git(SAMPLE, "status", "--porcelain");
await fixIt();
ok("the change is made and shown", job().phase === "look" && !readFileSync(RECIPES, "utf8").includes("\u00a0"), job());
ok("the page is opened and the words pointed at", opened[0]?.endsWith("/soup-shelf/index.html") && pointed[0]?.text === "Rice bowl with greens", [opened, pointed]);
ok("before and after are kept", job().change!.before.includes("Rice[hidden space]bowl") && job().change!.after.includes("Rice bowl with greens"), job().change);
ok("played", job().played === true);
ok("on the board it waits for the user", board().status === "done" && board().look === true && board().pack === "soup-shelf" && board().role === "Builder", board());
await press({ do: "again" }); await press({ do: "start", kind: "build" });
ok("nothing else begins before keep or undo", job().kind === "fix" && job().phase === "look" && /keep it, or undo it/i.test(job().say), job());
J.stopJob();
ok("... stop does not take it away", job().phase === "look");
await press({ do: "undo" });
ok("Undo: every file is exactly as before, unsaved work included", job().phase === "next" && /put it back.*What's next/.test(job().say) && JSON.stringify(tree()) === JSON.stringify(was), [job().say, tree()]);
ok("... and git sees what it saw before", git(SAMPLE, "status", "--porcelain") === status, git(SAMPLE, "status", "--porcelain"));

ok("the job names the board card of its step", job().card === job().id, job().card);
ok("on the board it is taken back", board().look === false && /took it back/.test(board().summary), board());

const INDEX = join(SAMPLE, "index.html");
mode(""); dirty(); was = tree();
const change = async () => { clear(); await press({ do: "again" }); await J.hear("In soup shelf, make the title bigger", d); await F.idle(); };
await change();
ok("a change, not a bug: said in one sentence with the project, it is made", job().phase === "look" && /font-size:3/.test(readFileSync(INDEX, "utf8")), job());
ok("before and after are not the same words", job().change!.before !== job().change!.after && /font-size/.test(job().change!.after), job().change);
ok("the title is pointed at", pointed[0]?.text === "Soup Shelf", pointed);
await J.hear("undo", d);
ok("Undo of a change: every file as before", JSON.stringify(tree()) === JSON.stringify(was));
await change(); await press({ do: "keep" });
ok("a kept change is checked: nothing waits on the board, and it says kept", board().look === false && /You kept it/.test(board().summary) && job().card === job().id, board());
await press({ do: "undo" });
ok("... taken back after that, the board says so", board().look === false && /then took it back/.test(board().summary) && JSON.stringify(tree()) === JSON.stringify(was), board());
await change();
await press({ do: "finish" });
ok("leaving with a change that waits keeps it, and it is written down", /font-size:3/.test(readFileSync(INDEX, "utf8")) && J.jobNow() === null && TL.latest().some((t) => /made the title bigger\..*You left it as it is/.test(t.summary ?? "")) && !readdirSync(join(C.jobDir(), "undo")).length, TL.latest().at(-1));

mode("extra"); dirty(); was = tree();
await fixIt();
ok("a job that also makes a file in a new folder", existsSync(join(SAMPLE, "notes/new.txt")));
writeFileSync(join(SAMPLE, "draft.txt"), "typed while looking\n");
await J.hear("undo it", d);
ok("Undo takes the file and its folder away", !existsSync(join(SAMPLE, "notes")) && readFileSync(RECIPES, "utf8").includes("\u00a0"));
ok("... and leaves what the user changed meanwhile", readFileSync(join(SAMPLE, "draft.txt"), "utf8") === "typed while looking\n");

mode(""); dirty();
await fixIt();
appendFileSync(RECIPES, "// typed after the fix\n");
await J.hear("undo", d);
ok("a file the user changed after the job is left, and said", readFileSync(RECIPES, "utf8").endsWith("// typed after the fix\n") && /except recipes.js/.test(job().say), job().say);

dirty();
await fixIt();
await J.hear("keep it", d);
ok("Keep it: the change stays, and Aide asks what is next", job().phase === "next" && job().say === "Kept. What's next?" && !readFileSync(RECIPES, "utf8").includes("\u00a0"), job());
await press({ do: "again" });
ok("... and its copy is removed when the job is left", !readdirSync(join(C.jobDir(), "undo")).length);

mode("nochange"); sample(); was = tree();
await fixIt();
ok("nothing changed: says so, asks what is next", job().phase === "next" && /didn't change anything/.test(job().say), job().say);

mode("hang"); dirty(); was = tree(); clear();
await press({ do: "start", kind: "fix" }); await press({ do: "project", cwd: SAMPLE });
run = J.hear("Search can't find rice bowl", d);
await wait(() => !readFileSync(RECIPES, "utf8").includes("\u00a0"));
J.stopJob(); await run;
ok("Stop in the middle of a fix puts the files back", JSON.stringify(tree()) === JSON.stringify(was) && job().phase === "next" && /stopped/.test(job().say), job());

process.env.VS_FIRST_JOB_FIX_TIMEOUT_MS = "800"; dirty(); was = tree();
await fixIt();
ok("a time-out in the middle of a fix puts the files back", JSON.stringify(tree()) === JSON.stringify(was) && /too long.*back/.test(job().say), job().say);
delete process.env.VS_FIRST_JOB_FIX_TIMEOUT_MS;

// a restart in the middle: the copy is there, the job says working, a file is half changed
mode(""); dirty(); was = tree();
let j = C.begin("fix", "working", { project: { cwd: SAMPLE, name: "soup-shelf" } });
U.snapshot(SAMPLE, join(C.jobDir(), "undo", j.id, "1"));
writeFileSync(RECIPES, "half");
C.keepWork({ bash: true });
J.recover(d);
ok("after a restart in the middle: keep or undo, not a hang", job().phase === "look" && /restarted/.test(job().say), job());
await press({ do: "undo" });
ok("... and Undo restores", JSON.stringify(tree()) === JSON.stringify(was));

part = "fix: one step after another";
{
  const L1 = await import("../src/first-job-last.ts");
  const chat = (name: string, rows: [string, string, any?][], cwd = SAMPLE) => writeFileSync(join(chatsOf(cwd), name), rows.map(([at, content, more]) => JSON.stringify({ type: "user", cwd, timestamp: at, message: { role: "user", content }, ...(more ?? {}) })).join("\n") + "\n");
  mode(""); sample();
  for (const f of readdirSync(chatsOf(SAMPLE))) if (!/^\d{8}-/.test(f)) rmSync(join(chatsOf(SAMPLE), f));
  UP.patch({ sessions: {} });
  await press({ do: "finish" }); clear(); await press({ do: "start", kind: "fix" }); await press({ do: "project", cwd: SAMPLE });
  ok("the user's own last request is told as a fact, with its day", job().last?.text === "Fix the search. It can't find the rice bowl recipe." && job().last?.day === "2026-05-04" && /Last time, you asked: Fix the search\..*What's next\?/.test(job().say), job());
  await J.hear("Carry on with that", d); await F.idle();
  ok("carry on with that: that request is done", job().phase === "look" && board().goal === "Fix the search. It can't find the rice bowl recipe." && !readFileSync(RECIPES, "utf8").includes("\u00a0"), job());
  await J.hear("undo", d);
  ok("... and when it is over, it is not offered again", !job().last && job().phase === "next");
  await press({ do: "finish" });
  // what counts as a request
  for (const [t, want] of [["Make the list shorter", true], ["can you add a filter by time", true], ["The button doesn't work", true], ["I want bigger pictures", true], ["Yes, do it", false], ["Thanks, looks good", false], ["I cooked in a small cafe for three years", false], ["What does this file do?", false], ["commit", false]] as const) ok(`"${t}" is ${want ? "a" : "no"} request`, L1.isRequest(t) === want);
  for (const f of readdirSync(chatsOf(SAMPLE))) rmSync(join(chatsOf(SAMPLE), f));
  chat("z.jsonl", [["2026-06-01T10:00:00Z", "Add a picture to each recipe"], ["2026-06-02T10:00:00Z", "Remove the footer", { isSidechain: true }], ["2026-06-03T10:00:00Z", "[Request interrupted] fix it"], ["2026-06-04T10:00:00Z", "Make it blue\n\n[first-job:fix] This is one small next step"], ["2026-06-05T10:00:00Z", "<system-reminder>Fix the thing</system-reminder>"], ["2026-06-06T10:00:00Z", "ok thanks"]]);
  ok("only what the user typed, without what Aide or Claude Code put there", L1.lastAsked(SAMPLE, AIDE)?.text === "Make it blue", L1.lastAsked(SAMPLE, AIDE));
  ok("a switched-off project's last request is not read", (chat("z.jsonl", [["2026-06-01T10:00:00Z", "Fix SECRET things now"]], OTHER), L1.lastAsked(OTHER, AIDE) === null));
  chat("z.jsonl", [["2026-06-01T10:00:00Z", "I like soup"]]);
  await press({ do: "start", kind: "fix" }); await press({ do: "project", cwd: SAMPLE });
  ok("no request in the chats: none is made up", !job().last && /What do you want to do first/.test(job().say), job().say);
  await J.hear("Carry on with that", d);
  ok("... and carry on has nothing to go on with", job().phase === "words", job());
  ok("a long request is said short, without paths; one in other letters is not read out", L1.aloud("Fix /Users/x/y/app.js. " + "And this too. ".repeat(40)).length <= 171 && !L1.aloud("Fix /Users/x/y/app.js").includes("/") && L1.aloud("검색을 고쳐줘") === "");
  // "no chats": nothing reads or resumes the past conversations of that project; picking it again is a yes again
  chat("z.jsonl", [["2026-06-01T10:00:00Z", "Make the soup list shorter please, it is long"]]);
  const talk = () => [...M.material(SAMPLE, AIDE).keys()].filter((k) => k.startsWith("chat "));
  ok("picked without a word, its chats are read", talk().length === 1 && L1.asked(SAMPLE, AIDE) === 1);
  await press({ do: "finish" }); clear(); await press({ do: "start", kind: "fix" });
  await J.hear("don't read my chats", d);
  ok("said at the choice, the choice is asked again", job().phase === "which" && /won't read your past chats/.test(job().say), job());
  await press({ do: "project", cwd: SAMPLE });
  ok("... and then no chat of it is read", talk().length === 0 && L1.lastAsked(SAMPLE, AIDE) === null && L1.asked(SAMPLE, AIDE) === 0 && !job().last, job());
  ok("... and a worker does not go on from the user's chat", !PW.workerPlan(UP.entryOf(SAMPLE)!, { ...UP.BUILDER, name: "Nobody yet" }, "x").args.includes("--resume"));
  await press({ do: "finish" }); clear(); await press({ do: "start", kind: "fix" }); await press({ do: "project", cwd: SAMPLE, chats: true });
  ok("picked again, that is a yes again", talk().length === 1);

  // three steps in a row, then back one by one
  dirty(); const t0 = tree();
  const go = async (t: string) => { await J.hear(t, d); await F.idle(); };
  await go("Search can't find rice bowl"); const id = job().id; await J.hear("keep it", d); const t1 = tree();
  await go("Make the title bigger"); await J.hear("keep it", d); const t2 = tree();
  await go("Make the title bigger"); await J.hear("undo it", d);
  ok("the third is undone alone", JSON.stringify(tree()) === JSON.stringify(t2) && job().id === id && job().steps!.map((x) => x.state).join() === "kept,kept,undone", job().steps);
  ok("each step has a card of its own on the board", TL.latest().filter((t) => t.id.startsWith(id)).length === 3, TL.latest().map((t) => t.id));
  await J.hear("no", d);
  ok("no to What's next? ends it and takes nothing back", job().phase === "done" && /2 changes are kept/.test(job().say) && JSON.stringify(tree()) === JSON.stringify(t2), job().say);
  await J.hear("undo", d);
  ok("undo after the end: the latest kept one", job().phase === "next" && JSON.stringify(tree()) === JSON.stringify(t1), job());
  await press({ do: "undo" });
  ok("... then the one before: everything as it was, the user's unsaved work included", JSON.stringify(tree()) === JSON.stringify(t0) && job().steps!.every((x) => x.state === "undone"), job().steps);
  await press({ do: "undo" });
  ok("... then there is nothing left to undo", /nothing left to undo/.test(job().say) && JSON.stringify(tree()) === JSON.stringify(t0));
  await go("Make the title bigger"); await J.hear("keep it", d);
  appendFileSync(join(SAMPLE, "index.html"), "<!-- mine -->\n"); const mineNow = tree();
  await J.hear("undo", d);
  ok("a kept step in a file the user went on with is left, and said", JSON.stringify(tree()) === JSON.stringify(mineNow) && /except index.html/.test(job().say) && /Left as it is: index.html/.test(job().steps!.at(-1)!.summary), job());
  await J.hear("Make me a tab for my content ideas", d);
  ok("a new tab asked for after a change is a new tab, not another change", job().kind === "build" && job().where === "inside" && job().phase === "add" && JSON.stringify(tree()) === JSON.stringify(mineNow), job());
  for (const x of ["Add a tab to the page", "Make a tab here for soups"]) { await press({ do: "again" }); await press({ do: "start", kind: "fix" }); await press({ do: "project", cwd: SAMPLE }); await go(x); ok(`"${x}" is a change of the project`, job().kind === "fix", job()); if (job().phase === "look") await press({ do: "undo" }); }
  rmSync(join(AIDE, "services"), { recursive: true, force: true }); rmSync(join(AIDE, "skills"), { recursive: true, force: true }); rmSync(P.projectDir("content-ideas"), { recursive: true, force: true });

  // the user saves files while the step is made
  await press({ do: "again" }); mode("usersaves"); dirty(); await fixIt();
  ok("a file the user saved meanwhile is not taken for the job's", job().phase === "look" && existsSync(join(SAMPLE, "built.txt")), job());
  await J.hear("undo", d);
  ok("undo leaves it as the user saved it", readFileSync(join(SAMPLE, "draft.txt"), "utf8") === "saved by the user meanwhile\n");
  ok("a file both changed is left, and named", readFileSync(RECIPES, "utf8").endsWith("// saved by the user meanwhile\n") && /except recipes\.js/.test(job().say), job().say);
  ok("... while what a command of the job made is gone", !existsSync(join(SAMPLE, "built.txt")));
  mode("auth"); await press({ do: "again" }); sample(); await fixIt();
  ok("no Claude Code at the first step: it ends", job().phase === "failed" && /log in/.test(job().say), job());
  mode("");
}

part = "undo";
dirty();
writeFileSync(join(SAMPLE, "run.sh"), "#!/bin/sh\n"); chmodSync(join(SAMPLE, "run.sh"), 0o755);
symlinkSync("draft.txt", join(SAMPLE, "link"));
mkdirSync(join(SAMPLE, "empty"));
was = tree(); status = git(SAMPLE, "status", "--porcelain");
const store = join(root, "store"), snap = U.snapshot(SAMPLE, store);
writeFileSync(join(SAMPLE, "local.txt"), "job");            // a file git ignores
rmSync(join(SAMPLE, "draft.txt"));                          // a file never saved
chmodSync(join(SAMPLE, "run.sh"), 0o644);                   // only the mode
rmSync(join(SAMPLE, "link")); writeFileSync(join(SAMPLE, "link"), "not a link now");
rmSync(join(SAMPLE, "app.js")); mkdirSync(join(SAMPLE, "app.js")); writeFileSync(join(SAMPLE, "app.js/x"), "a folder now");
mkdirSync(join(SAMPLE, "a/b"), { recursive: true }); writeFileSync(join(SAMPLE, "a/b/c"), "new");
git(SAMPLE, "add", "-A");
const list = U.changes(snap);
const back = U.restore(store, list);
ok("changed, deleted, created, mode, link and folder-for-file all come back", JSON.stringify(tree()) === JSON.stringify(was) && !back.kept.length, [back, tree()]);
ok("... and the staged list too", git(SAMPLE, "status", "--porcelain") === status, git(SAMPLE, "status", "--porcelain"));
ok("without commands, only the files the editing tools named are the job's", (() => {
  const s2 = U.snapshot(SAMPLE, store); writeFileSync(join(SAMPLE, "draft.txt"), "user"); writeFileSync(RECIPES, "job");
  const l = U.changes(s2, [RECIPES]); return l.length === 1 && l[0].rel === "recipes.js";
})());
ok("a path through a link that leads out is never written", (() => {
  sample(); mkdirSync(join(SAMPLE, "sub")); writeFileSync(join(SAMPLE, "sub/f"), "in");
  const s3 = U.snapshot(SAMPLE, store); rmSync(join(SAMPLE, "sub"), { recursive: true }); mkdirSync(join(root, "outside"), { recursive: true }); symlinkSync(join(root, "outside"), join(SAMPLE, "sub"));
  U.restore(store, U.changes(s3).sort((a, b) => Number(a.kind === "created")));
  return !existsSync(join(root, "outside", "f")) && readFileSync(join(SAMPLE, "sub/f"), "utf8") === "in" && !lstatSync(join(SAMPLE, "sub")).isSymbolicLink();
})());
sample();
ok("a page is only a file inside the project or a local address", (await F.pageFor(SAMPLE, "../../.aide/me/first-run.json", [])).url === "" && (await F.pageFor(SAMPLE, "https://example.com", [])).url === "" && (await F.pageFor(SAMPLE, "none", ["notes.md"])).url === "");

// ---------------------------------------------------------------- build
part = "build";
mode(""); clear();
await J.hear("Make me a tab for my content ideas", d);
ok("made: a tab, a memory and a skill", job().phase === "add" && job().parts!.skill === "New idea" && !!job().parts!.tab && !!job().parts!.memory && job().played, job());
ok("the board has it under the new project, waiting for a look", board().status === "done" && board().look === true && board().pack === "Content ideas", board());
const service = job().tab!.service, records = () => readFileSync(join(AIDE, "services", service, "records.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
ok("the two files are in the Aide home", existsSync(join(AIDE, "services", service, "service.json")) && records().length === 3);
ok("the memory is the new project's", P.loadPack(service)?.memories[0]?.text.includes("content ideas"), P.loadPack(service));
const py = () => spawnSync("python3", ["-c", `import json\nfrom cc import services as s\nm=[x for x in s.manifests() if x['id']=='${service}']\np=s.pipeline('${service}','board')\nprint(json.dumps([len(m), [i['title'] for i in p['items']], [x['id'] for x in p['stages']]]))`], { cwd: join(REPO, "command-center"), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, encoding: "utf8" });
let seen = py();
ok("Command Center's own reader shows the tab", seen.status === 0 && JSON.parse(seen.stdout)[0] === 1, seen.stderr.slice(-400));
await J.hear("New idea: a video about glaze tests.", d);
ok("New idea on the page adds a card to the first stage", job().phase === "done" && records().at(-1).title === "A video about glaze tests" && records().at(-1).stage === "idea", records().at(-1));
await J.hear("add Dune by Frank Herbert", d);
ok("ordinary words add one more card", job().phase === "done" && records().at(-1).title === "Dune by Frank Herbert", records().at(-1));
for (const [t, want] of [["add Dune by Frank Herbert", "Dune by Frank Herbert"], ["put Dune on my reading list", "Dune"], ["Dune by Frank Herbert", "Dune by Frank Herbert"], ["make the title bigger", ""], ["what can I add?", ""], ["inside Aide", ""], ["yes", ""]] as const) ok(`"${t}" as a card: "${want}"`, B.cardTitle(t) === want, B.cardTitle(t));
let spoke: string[] = [];
const skills = SK.createSkills({ say: (t) => spoke.push(t), ui: () => {}, show: () => {}, effects: {} as any, log: () => {} }, join(root, "no-skill-folder"));
ok("the saved skill loads in Aide, with no skill folder at all", skills.match("New idea, mugs with a thumb rest") === "new-card:add" && skills.match("New ideas are hard to find") === null);
await skills.handle("Aide, new idea mugs with a thumb rest");
ok("... and runs there", records().at(-1).title === "Mugs with a thumb rest" && /Content ideas/.test(spoke[0]), [records().at(-1), spoke]);
seen = py();
ok("... and Command Center shows the card", JSON.parse(seen.stdout)[1].includes("Mugs with a thumb rest"), seen.stdout);
const before = readFileSync(join(AIDE, "services", service, "service.json"), "utf8");
await press({ do: "start", kind: "build" }); await J.hear("Make me a tab for my content ideas", d);
ok("a second one does not write over the first", job().tab!.service === `${service}-2` && readFileSync(join(AIDE, "services", service, "service.json"), "utf8") === before && job().parts!.skill === "New idea for Content ideas", job());

part = "build: checks";
const good = { service: { id: "x-tab", name_en: "X", views: [{ id: "board", kind: "pipeline", title_en: "X", stages: [{ id: "a", en: "A" }, { id: "b", en: "B" }] }] }, cards: [], memory: "m" };
const bad = (change: (g: any) => void) => { const g = JSON.parse(JSON.stringify(good)); change(g); return typeof B.validate(JSON.stringify(g)) === "string"; };
ok("a good one passes", typeof B.validate(JSON.stringify(good)) === "object");
ok("a path in the id is refused", bad((g) => (g.service.id = "../../x")) && bad((g) => (g.service.id = "a/b")));
ok("a screen of its own is refused", bad((g) => (g.service.views[0].kind = "frame")) && bad((g) => g.service.views.push(g.service.views[0])));
ok("bad stages are refused", bad((g) => (g.service.views[0].stages = [{ id: "a", en: "A" }])) && bad((g) => (g.service.views[0].stages[1].id = "a")));
ok("too much is refused", bad((g) => (g.memory = "x".repeat(30_000))));
ok("an existing or built-in name is not taken", (() => { const id = B.install({ ...(B.validate(JSON.stringify(good)) as any), id: "fundraising" }, join(root, "staging")); return id === "fundraising-2"; })());
const extra = B.validate(JSON.stringify({ ...good, service: { ...good.service, views: [{ ...good.service.views[0], provider: "x.py", sync: { module: "x.py" } }] } })) as any;
ok("code a tab asks for is dropped", !readFileSync(join(AIDE, "services", B.install(extra, join(root, "staging")), "service.json"), "utf8").includes(".py"));

// ---------------------------------------------------------------- an app of its own
part = "build: its own app";
{
  const O = await import("../src/first-job-own.ts"), NEWROOT = join(HOME, "Aide Projects");
  process.env.VS_NEW_PROJECTS_DIR = NEWROOT; mode("");
  for (const [t, w] of [["Make me a tab for my content ideas", "inside"], ["a tab for my app ideas", "inside"], ["Build me a website for my bakery", "own"], ["a website with two tabs", "own"], ["an app for my reading list", "own"], ["Something to follow my reading", null], ["a habit tracker", null], ["a tool in Command Center for my website", "inside"], ["a memory game", "own"], ["a place for recipes, as an app of its own", "own"]] as const) ok(`"${t}" lives ${w ?? "somewhere: ask"}`, O.whereIn(t) === w, O.whereIn(t));
  for (const [t, w] of [["inside", "inside"], ["own", "own"], ["An app of its own.", "own"], ["Inside Aide, please", "inside"], ["the second one", "own"], ["you choose", "inside"], ["purple", null]] as const) ok(`answered "${t}": ${w}`, O.answer(t) === w, O.answer(t));
  ok("an app is something new", J.kindIn("an app for my reading list") === "build" && J.kindIn("Build me a website for my bakery") === "build" && J.kindIn("Make the website bigger") === "fix");
  await press({ do: "finish" }); clear();
  await press({ do: "start", kind: "build" });
  ok("Build on top of Aide asks what, with no question about where", job().phase === "words" && job().where === "inside" && /on top of me/.test(job().say) && !job().choices, job());
  await J.hear("a reading list app of its own inside Aide", d);
  ok("words that name both places: built on top of Aide, with no question", job().where === "inside" && job().phase !== "where" && !job().choices, job());
  await press({ do: "again" }); await press({ do: "start", kind: "build" }); await J.hear("An app of its own for my reading list", d);
  const cwd = job().project!.cwd;
  ok("a new folder in the new projects folder, with a page and a history", job().phase === "made" && cwd.startsWith(NEWROOT + "/") && existsSync(join(cwd, "index.html")) && git(cwd, "log", "--oneline").split("\n").length === 1 && git(cwd, "status", "--porcelain") === "", job());
  ok("the page is opened, and all three parts are there", opened.at(-1)!.endsWith("/index.html") && job().own!.page === opened.at(-1) && job().own!.saved && job().own!.folder === `Aide Projects/${cwd.split("/").pop()}` && job().played, job().own);
  ok("it is one of the user's projects now", J.offered().some((p) => p.cwd === cwd), J.offered());
  ok("... and on the board, waiting for a look", board().status === "done" && board().look === true && board().pack === UP.entryOf(cwd)!.name, board());
  const page = () => ["index.html", "style.css", "app.js"].map((f) => readFileSync(join(cwd, f), "utf8")).join("|"), p0 = page();
  await J.hear("Make the title bigger", d); await F.idle();
  ok("a change of it: made, shown, keep or undo", job().phase === "look" && job().kind === "build" && page() !== p0 && pointed.at(-1)?.text === "Reading list", [job(), pointed]);
  await press({ do: "again" });
  ok("... nothing else begins before that", job().phase === "look");
  await press({ do: "keep" }); const p1 = page();
  ok("kept, and in its history", job().phase === "next" && git(cwd, "log", "--oneline").split("\n").length === 2 && git(cwd, "status", "--porcelain") === "", git(cwd, "log", "--oneline"));
  await J.hear("Call it Parcels", d); await F.idle();
  ok("a new name is the page's title", /<h1>Parcels<\/h1>/.test(page()) && pointed.at(-1)?.text === "Parcels", job().say); await J.hear("undo it", d);
  await J.hear("Make it green", d); await F.idle(); await J.hear("undo it", d);
  ok("the next one undone alone", page() === p1 && job().phase === "next");
  await J.hear("undo", d);
  ok("and the kept one after it", page() === p0 && git(cwd, "status", "--porcelain") === "", job().say);
  await J.hear("That's all", d);
  ok("that's all: it is in the projects", job().phase === "done" && /is in your projects/.test(job().say), job().say);
  ok("nothing of it was sent anywhere: it has no remote", git(cwd, "remote") === "");

  const args = PW.workerPlan(UP.entryOf(cwd)!, UP.BUILDER, "x", { fresh: true }).args, set = JSON.parse(args[args.indexOf("--settings") + 1]);
  ok("a worker in the new folder has the same limits: sandbox, no network, a gate on every tool", set.sandbox.enabled && !set.sandbox.allowUnsandboxedCommands && !set.sandbox.network.allowedDomains.length && /project-gate/.test(JSON.stringify(set.hooks)), set);
  await press({ do: "again" }); await J.hear("Make me a website", d);
  ok("where is said but not what: it asks what for", job().phase === "words" && /What do you want to make/.test(job().say), job());
  await J.hear("my soup photos", d);
  ok("... then it is built there, in another folder", job().where === "own" && job().phase === "made" && job().project!.cwd !== cwd, job());
  await J.hear("Make me a tab for my content ideas", d);
  ok("a tab asked for while an app is open is a new tab", job().where === "inside" && job().phase === "add", job());
  await press({ do: "start", kind: "build" }); await J.hear("Something for my reading", d); await J.hear("inside Aide", d);
  ok("inside Aide: a tab, a memory and a skill, as before", job().where === "inside" && job().phase === "add" && !!job().parts!.skill, job());

  const folders = () => readdirSync(NEWROOT).sort().join(), f0 = folders(), n0 = P.packIds().length;
  for (const [m, expect] of [["auth", /log in.*Nothing was made/], ["fail", /couldn't finish.*Nothing was made/], ["nochange", /didn't make anything.*Nothing was made/]] as const) {
    mode(m); await press({ do: "start", kind: "build" }); await J.hear("an app of its own for my plants", d);
    ok(`${m}: said plainly, no empty folder and no empty project stays`, job().phase === "failed" && expect.test(job().say) && folders() === f0 && P.packIds().length === n0, [job().say, folders()]);
  }
  mode("hangempty"); await press({ do: "start", kind: "build" }); let go = J.hear("an app of its own for my plants", d);
  await wait(() => !!C.work().pid); J.stopJob(); await go;
  ok("Stop before anything is there: nothing stays", job().phase === "failed" && /stopped.*Nothing was made/.test(job().say) && folders() === f0, job().say);
  mode("hang"); await press({ do: "start", kind: "build" }); go = J.hear("an app of its own for my plants", d);
  await wait(() => !!job().project && existsSync(join(job().project!.cwd, "index.html"))); J.stopJob(); await go;
  ok("Stop half way: what was begun is kept, and said", job().phase === "failed" && /What was begun is in your projects/.test(job().say) && folders() !== f0, job().say);
  mode("");
  const half = join(NEWROOT, "half-done"); mkdirSync(half); writeFileSync(join(half, "index.html"), "x");
  C.begin("build", "making", { where: "own", project: { cwd: realpathSync(half), name: "half-done" } }); J.recover(d);
  ok("after a restart in the middle: no hang, what is there stays", job().phase === "failed" && /restarted.*half-done/.test(job().say) && existsSync(half), job().say);
  writeFileSync(join(AIDE, "me", "claude-projects.json"), JSON.stringify({ projects: [{ slug: slugOf(OTHER), slugs: [slugOf(OTHER)], cwd: OTHER, name: "secret-notes", on: false }, { slug: "x", slugs: ["x"], cwd: NEWROOT, name: "Aide Projects", on: false }] }));
  await press({ do: "start", kind: "build" }); await J.hear("an app of its own for my plants", d);
  ok("a switched-off new projects folder is not written in", job().phase === "failed" && /switched off/.test(job().say), job().say);
  writeFileSync(join(AIDE, "me", "claude-projects.json"), JSON.stringify({ projects: [{ slug: slugOf(OTHER), slugs: [slugOf(OTHER)], cwd: OTHER, name: "secret-notes", on: false }] }));
  await press({ do: "finish" });
}

// ---------------------------------------------------------------- the user's own saved skills
part = "saved skills";
mkdirSync(join(SAMPLE, ".claude/skills/weekly-note"), { recursive: true });
writeFileSync(join(SAMPLE, ".claude/skills/weekly-note/SKILL.md"), "---\nname: weekly-note\ndescription: Writes the Friday note\n---\nSteps.\n");
const card = PW.projectSays(SAMPLE);
ok("a worker is told the project's saved skills", /weekly-note: Writes the Friday note \(.*SKILL\.md\)/.test(card), card.slice(-300));
const e = UP.ensure(SAMPLE)!;
ok("... in the command it is started with", PW.workerPlan(e, UP.BUILDER, "do the note", { fresh: true }).args.join("\n").includes("weekly-note"));
ok("a switched-off project's are not", !PW.projectSays(OTHER).includes("SKILL"));

// ---------------------------------------------------------------- continue: real reading, suggestions with proof, agents that last
part = "continue: read and suggest";
const AG = await import("../src/first-job-agents.ts");
const own = (name: string, files: Record<string, string>, said: string[], repo = false) => {
  const at = join(HOME, "projects", name);
  mkdirSync(at, { recursive: true });
  for (const [f, body] of Object.entries(files)) writeFileSync(join(at, f), body);
  mkdirSync(chatsOf(at), { recursive: true });
  writeFileSync(join(chatsOf(at), "a.jsonl"), said.map((content, k) => JSON.stringify({ type: "user", cwd: at, timestamp: `2026-06-0${k + 1}T10:00:00Z`, message: { role: "user", content } })).join("\n") + "\n");
  if (repo) { git(at, "init", "-q", "-b", "main"); git(at, "add", "-A"); git(at, "commit", "-qm", "Start the box"); git(at, "remote", "add", "origin", `https://github.com/sample/${name}.git`); }
  return realpathSync(at);
};
const gh = join(root, "gh");
writeFileSync(gh, `#!/bin/sh\necho '[{"number":3,"title":"The search misses accents","url":"https://github.example/i/3"}]'\n`);
chmodSync(gh, 0o755);
process.env.VS_GH = gh;
mode("");
const BOX = "# Recipe box\n\nA small recipe box for home cooks.\n";
const box = own("recipe-box", { "README.md": BOX, "index.html": "<!doctype html>\n<style>h1{margin:0 0 4px}</style>\n<h1>Recipes</h1>\n" }, ["Please keep the page quiet and simple", "I still need to add a filter by cooking time"], true);
const open = async (cwd: string) => { await press({ do: "again" }); await press({ do: "start", kind: "fix" }); await press({ do: "project", cwd }); };
clear();
await open(box);
ok("the project is one of Aide's from the pick on", job().project!.id === "recipe-box" && UP.entryOf(box)?.ours === true, job().project);
ok("what was read is said: messages, files, saved versions, open issues", job().phase === "suggest" && job().sources!.map((s) => s.note).join(" | ") === "2 messages of yours | README read, 1 saved version | 1 open issue", job().sources);
const special = job().suggest!.filter((a) => !a.kit);
ok("at most one agent of its own, with the words it rests on", special.length === 1 && special[0].name === "Recipe Editor" && /^Your README says: .A small recipe box for home cooks\./.test(special[0].why!), special);
ok("at most one next thing: the open issue", job().ideas!.length === 1 && /issue 3: The search misses accents/.test(job().ideas![0].ask), job().ideas);
ok("nothing is made before the yes", UP.entryOf(box)!.workers.map((w) => w.name).join() === "Builder,Reader");
// only a clear yes is a yes
for (const unclear of ["hmm maybe, do I need all that for a recipe site?", "Do I need all that?", "what are agents?", "maybe", "I'm not sure", "ok but what would they cost me", "can I still use the terminal?", "why three", "sure?", "I don't know", "yes but what do they do"]) {
  await J.hear(unclear, d);
  ok(`"${unclear}" creates nothing, and asks again`, job().phase === "suggest" && UP.entryOf(box)!.workers.length === 2 && /Shall I create them\?/.test(said.at(-1)!), [job().phase, said.at(-1)]);
}
for (const [t, w] of [["yes", "yes"], ["Yes, create them please.", "yes"], ["sounds good", "yes"], ["do it", "yes"], ["not now", "no"], ["no thanks", "no"], ["skip", "no"], ["no idea what this is", "unclear"], ["yes?", "ask"], ["should I?", "ask"]] as const) ok(`answer "${t}": ${w}`, C.answerOf(t) === w, C.answerOf(t));
await J.hear("Create them", d);
const saved = () => UP.entryOf(box)!.workers;
ok("they are saved as workers of the project", saved().map((w) => w.name).join() === "Builder,Reader,Coder,Designer,QA,Recipe Editor" && job().phase === "words" && /Issue 3 is still open/.test(job().say), [saved(), job().say]);
ok("a later request is really given to them", UP.fit("Make the title bigger", saved())?.name === "Designer" && UP.fit("Add a filter by time", saved())?.name === "Coder" && UP.fit("Check what could break", saved())?.name === "QA" && UP.fit("How does it work?", saved())?.name === "Reader", saved().map((w) => [w.name, w.words]));
ok("... also by the engine of later requests, with no model", (await PW.workerFor(UP.entryOf(box)!, "Make the title bigger")).worker.name === "Designer");
await J.hear("Make the title bigger", d); await F.idle();
ok("the first request is that agent's, and the board says so", board().role === "Designer" && job().who === "Designer", [board(), job()]);
ok("... and waits for keep or undo, with the page opened", job().phase === "look" && opened.at(-1)!.endsWith("/recipe-box/index.html"), job());
await press({ do: "keep" });
await open(box);
ok("a second visit asks nothing again", job().phase === "words" && job().team!.length === 4 && /agents are here already/.test(job().say), job());

const views = () => { const r = spawnSync("python3", ["-I", "-c", "import json,sys,pathlib\nsys.path.insert(0, sys.argv[1])\nfrom cc import ownprojects\nprint(json.dumps(ownprojects.projects(pathlib.Path(sys.argv[2]))))", join(REPO, "command-center"), AIDE], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, encoding: "utf8" }); return r.status === 0 ? JSON.parse(r.stdout) as any[] : (console.log(r.stderr.slice(-600)), []); };
const mem = join(chatsOf(box), "memory");
mkdirSync(mem, { recursive: true });
writeFileSync(join(mem, "MEMORY.md"), "- [Quiet](quiet.md)\n");
writeFileSync(join(mem, "quiet.md"), "---\nname: quiet-page\ndescription: The page stays quiet\n---\nNo pop-ups.\n");
mkdirSync(join(box, ".claude/skills/tidy"), { recursive: true });
writeFileSync(join(box, ".claude/skills/tidy/SKILL.md"), "---\nname: tidy\ndescription: Tidies the recipes\n---\n");
let row = views().find((r) => r.id === "recipe-box");
ok("Command Center has its agents after a restart", row?.agents.map((a: any) => a.name).join() === "Coder,Designer,QA,Recipe Editor" && /README/.test(row.agents[3].why), row);
ok("... what Claude Code remembers, the index left out", row?.claude.length === 1 && row.claude[0].title === "Quiet page" && row.claude[0].text === "The page stays quiet", row?.claude);
ok("... its skills, and what was done there with Aide", row?.skills.map((s: any) => s.name).join() === "tidy" && row.learned.some((l: any) => /bigger/i.test(l.title)), [row?.skills, row?.learned]);
ok("a switched-off project has no tab", !views().some((r) => r.name === "secret-notes"));

part = "continue: no proof, no suggestion";
const plain = own("notes", { "README.md": BOX }, ["I like soup a lot, truly a lot"]);
process.env.VS_GH = join(root, "no-gh");
for (const [how, expect] of [["liar", /^I read it\. Agents are helpers/], ["fail", /couldn't look any closer/], ["hang", /couldn't look any closer/]] as const) {
  process.env.VS_STAND_IN_KIT = how; if (how === "hang") process.env.VS_FIRST_JOB_KIT_TIMEOUT_MS = "600";
  rmSync(P.projectDir("notes"), { recursive: true, force: true });
  await open(plain);
  ok(`${how}: the basic three are offered, nothing made up`, job().phase === "suggest" && job().suggest!.map((a) => a.name).join() === "Coder,Designer,QA" && !job().ideas!.length && expect.test(job().say), [job().say, job().suggest, job().ideas]);
}
ok("no git, no gh: said plainly", job().sources!.map((s) => s.note).join(" | ") === "1 message of yours | README read, no version history | Not connected", job().sources);
delete process.env.VS_FIRST_JOB_KIT_TIMEOUT_MS; process.env.VS_STAND_IN_KIT = "hang";
rmSync(P.projectDir("notes"), { recursive: true, force: true });
await press({ do: "again" }); await press({ do: "start", kind: "fix" });
run = press({ do: "project", cwd: plain });
await wait(() => job().sources?.[2]?.state === "done"); J.stopJob(); await run;
ok("Stop while it reads", job().phase === "failed" && /stopped/i.test(job().say), job());
delete process.env.VS_STAND_IN_KIT;
rmSync(P.projectDir("notes"), { recursive: true, force: true });
await open(plain);
await J.hear("Only the basic three", d);
ok("only the basic three", UP.entryOf(plain)!.workers.length === 5 && views().find((r) => r.id === "notes")?.agents.length === 3, UP.entryOf(plain)!.workers);

part = "continue: a project with no page";
const tool = own("tool", { "README.md": "# Tool\n\nIt counts words.\n", "recipes.js": "const a = \"Rice\u00a0bowl\";\n" }, ["Count the words in my notes please"]);
await open(tool); await J.hear("not now", d);
ok("not now: no agents, in the walk and in Command Center", job().phase === "words" && UP.entryOf(tool)!.workers.length === 2 && views().find((r) => r.id === "tool")?.agents.length === 0, views().find((r) => r.id === "tool"));
clear(); await J.hear("Search can't find rice bowl", d); await F.idle();
ok("no page: it says what changed, and opens nothing", job().phase === "look" && !job().change!.url && !opened.length && /no page I can open/.test(job().say), job());
await press({ do: "undo" });
ok("... and Undo works with no git", readFileSync(join(tool, "recipes.js"), "utf8").includes("\u00a0"));
const vite = own("vite-app", { "index.html": '<div id="root"></div>\n<script type="module" src="/src/main.jsx"></script>\n' }, ["Make the header blue"]);
ok("a page that needs its server is not opened as a file, and no port is guessed", (await F.pageFor(vite, "index.html", ["index.html"])).url === "" && (await F.pageFor(vite, "http://localhost:1/x", [])).url === "");

// the sample walk can show GitHub's sign-in (R.canConnect); a real Mac cannot, and is not asked
process.env.AIDE_SAMPLE_MAC = "1"; process.env.VS_GH = "/usr/bin/false";
const hub = own("hub-ask", { "README.md": "# Hub\n\nA list of hubs.\n" }, ["Make the list shorter"]);
await open(hub);
ok("not connected, where Aide can ask: it asks first", job().phase === "connect", [job().phase, job().say]);
await J.hear("skip", d); await wait(() => job().phase === "suggest");
ok("... skip: it goes on, and GitHub is not read", job().phase === "suggest" && job().sources!.find((s) => s.id === "github")!.state === "off", job().sources);
delete process.env.AIDE_SAMPLE_MAC; process.env.VS_GH = gh;

// ---------------------------------------------------------------- build on top of Aide
part = "build on top of Aide";
mode(""); await press({ do: "finish" }); clear();
await press({ do: "start", kind: "build" });
await J.hear("A tab for my recipe plans", d);
const id = job().tab!.service, project = () => views().find((r) => r.id === id);
ok("a project of its own, with the same agents, memory and skills", project()?.kind === "tab" && project()!.agents.map((a: any) => a.name).join() === "Coder,Designer,QA" && project()!.learned.length === 1 && project()!.skills.length === 1, project());
ok("... its agents are real roles of the project", P.loadPack(id).roles.join() === "Coder,Designer,QA" && P.loadPack(id).made_from === "aide-tab", P.loadPack(id));
const first = job().tab!;
await J.hear("Add a tab for recipes I gave away", d);
const manifest = () => JSON.parse(readFileSync(join(AIDE, "services", id, "service.json"), "utf8"));
ok("asked for one more tab: it goes into the same project", job().tab!.service === id && job().tab!.view !== first.view && manifest().views.length === 2 && project()!.skills.length === 2, [job(), manifest()]);
const shown = (view: string) => { const r = spawnSync("python3", ["-c", `import json\nfrom cc import services as s\nprint(json.dumps([i['title'] for i in s.pipeline('${id}','${view}')['items']]))`], { cwd: join(REPO, "command-center"), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, encoding: "utf8" }); return r.status === 0 ? JSON.parse(r.stdout) as string[] : []; };
await J.hear(`${job().parts!.skill}: a lent cookbook`, d);
ok("each tab shows its own cards only", shown(job().tab!.view).includes("A lent cookbook") && !shown(first.view).includes("A lent cookbook"), [shown(first.view), shown(job().tab!.view)]);
const removed = () => { const r = spawnSync("python3", ["-c", `from cc import services as s\nk=next(i['key'] for i in s.pipeline('${id}','${job().tab!.view}')['items'] if i['title']=='A lent cookbook')\ns.pipeline_write('${id}','${job().tab!.view}',{'key':k,'remove':True})`], { cwd: join(REPO, "command-center"), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, encoding: "utf8" }); return r.status; };
ok("a card can be deleted", removed() === 0 && !shown(job().tab!.view).includes("A lent cookbook"), shown(job().tab!.view));
await press({ do: "finish" });

C.halt();
rmSync(root, { recursive: true, force: true });
console.log(failed ? `\n${failed} of ${total} failed` : `\nall ${total} passed`);
process.exit(failed ? 1 : 0);
