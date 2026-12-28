// "Get your things ready" on a throwaway home: real small PDF and docx files (made here), someone else's CV, an old CV, a
// folder that may not be opened, stand-ins for gh (signed in, signed out, missing) and Claude Code, and a sample LinkedIn page
// with a sign-in wall, read in a Chrome without a window. Command Center's own reader checks what was saved.
// Not real here: Claude Code, gh, LinkedIn, the user's own browser. Never touches the real home.
//   npx tsx scripts/test-first-job-things.mts      (VERBOSE=1: what was said)
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer as tcp } from "node:net";
// @ts-ignore: plain .mjs
import { pdf } from "./preview/sample-things/make-pdf.mjs";

let failed = 0, total = 0;
const ok = (name: string, cond: unknown, more: unknown = "") => { total++; console.log(`${cond ? "✓" : "✗"} ${name}${!cond && more !== "" ? ` (${JSON.stringify(more)?.slice(0, 900)})` : ""}`); if (!cond) failed++; };
const REPO = resolve(new URL("..", import.meta.url).pathname);
const root = realpathSync(mkdtempSync(join(tmpdir(), "things-")));
const HOME = join(root, "home"), AIDE = join(HOME, ".aide"), ME = join(AIDE, "me"), BIN = join(root, "bin"), SAMPLE = join(HOME, "projects", "soup-shelf"), OTHER = join(HOME, "projects", "trip-planner");
const free = () => new Promise<number>((done) => { const s = tcp(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => done(p)); }); });
for (const k of Object.keys(process.env)) if (/^(VS_|AIDE_|CLAUDE|ANTHROPIC|GH_|GITHUB_)/.test(k)) delete process.env[k];
mkdirSync(ME, { recursive: true }); mkdirSync(BIN, { recursive: true });

// ---------------------------------------------------------------- stand-ins
const script = (name: string, body: string) => { const f = join(BIN, name); writeFileSync(f, `#!/bin/sh\n${body}\n`); chmodSync(f, 0o755); return f; };
const claude = script("claude", `case "$*" in *"[first-job:facts]"*) cat > "${root}/asked.txt"; exec "${process.execPath}" "${join(REPO, "scripts/preview/sample-things/claude-facts.mjs")}" "$@" < "${root}/asked.txt";; esac\nexec "${process.execPath}" "${join(REPO, "scripts/preview/claude-stand-in.mjs")}" "$@"`);
const ghState = join(root, "gh-state");
const gh = script("gh", `[ -f "${ghState}" ] || exit 1\ncase "$1 $2" in "auth status") exit 0;; "api user") echo '{"login":"sam-sample","public_repos":8}';; "release list") echo '[{"name":"search by part of a name","tagName":"v2","isDraft":false},{"name":"first","tagName":"v1","isDraft":false}]';; "issue list") echo '[{"number":7,"title":"Search misses accents","url":"https://github.com/sam-sample/soup-shelf/issues/7"}]';; *) exit 1;; esac`);
const picked = join(root, "picked");
script("osascript", `cat "${picked}" 2>/dev/null; echo "$*" >> "${root}/osascript.log"`);
writeFileSync(ghState, "in");

// a LinkedIn that wants a sign-in first
let signedIn = false;
const profilePage = readFileSync(join(REPO, "scripts/preview/sample-things/linkedin.html"), "utf8");
let asksFor: string[] = [];
const web = createServer((req, res) => {
  asksFor.push(req.url ?? "");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.url === "/signed") return res.end(String(signedIn));
  if (!signedIn) return res.end(`<main><h1>Sign in</h1><input type="password"><script>setInterval(async () => { if (await (await fetch("/signed")).text() === "true") location.href = "/feed"; }, 300)</script></main>`);
  res.end(req.url === "/in/me" ? profilePage : "<main><h1>Your feed</h1><p>Posts of other people, which Aide does not want. " + "More of them. ".repeat(20) + "</p></main>");
});
await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
const LINKEDIN = `http://127.0.0.1:${(web.address() as any).port}/in/me`;

Object.assign(process.env, { HOME, AIDE_HOME: AIDE, VS_LOCALE: "en-US", VS_CLAUDE: claude, VS_GH: gh, VS_FIRST_RUN_PACE: "0.01", GIT_CONFIG_NOSYSTEM: "1",
  PATH: `${BIN}:${process.env.PATH}`, AIDE_LINKEDIN_URL: LINKEDIN, AIDE_DEDICATED_CDP: String(await free()), VS_BROWSER_PROFILE: join(root, "chrome") });

// ---------------------------------------------------------------- the user's files
const file = (rel: string, body: string | Buffer, daysAgo = 1) => {
  const f = join(HOME, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body);
  const at = Date.now() / 1000 - daysAgo * 86_400 - 60; utimesSync(f, at, at); return f;
};
const docx = (rel: string, lines: string[], daysAgo: number) => {
  const txt = file("tmp.txt", lines.join("\n")), out = join(HOME, rel); mkdirSync(dirname(out), { recursive: true });
  spawnSync("/usr/bin/textutil", ["-convert", "docx", "-output", out, txt]); rmSync(txt);
  const at = Date.now() / 1000 - daysAgo * 86_400 - 60; utimesSync(out, at, at); return out;
};
const CV = file("Documents/Sam-CV-2026.pdf", pdf(["Sam Sample", "Portugal", "sam.sample@example.com", "+351 912 000 111", "Experience", "Cook, small cafe, three years", "Built the weekly menu planner the cafe still uses", "References", "Maria Cook, cafe owner", "maria.cook@example.org", "+351 933 222 333"]), 12);
docx("Downloads/Sam-resume-old.docx", ["Sam Sample", "Experience", "Cook"], 300);
file("Documents/John-Smith-CV.pdf", pdf(["John Smith", "Experience", "Ten years in a bank"]), 1);
file("Documents/Sam-cover-letter.pdf", pdf(["Sam Sample", "Dear team, my experience"]), 1);
const DECK = file("Documents/work/soup-shelf-pitch.pdf", pdf(["Soup Shelf", "Free up to 50 recipes, then a monthly plan", "No money raised so far"]), 5);
file("Documents/other-startup-deck.pdf", pdf(["Bike Barn", "We rent bikes"]), 2);
for (const p of ["Documents/node_modules/Sam-CV-new.pdf", "Documents/.hidden/Sam-CV-new.pdf", "Documents/Tool.app/Sam-CV-new.pdf", "Documents/a/b/c/d/e/Sam-CV-new.pdf"]) file(p, pdf(["Sam Sample", "Experience"]), 0);
file("Elsewhere/Sam-CV-outside.pdf", pdf(["Sam Sample", "Experience"]), 0);
symlinkSync(join(HOME, "Elsewhere"), join(HOME, "Documents", "link"));
mkdirSync(join(HOME, "Documents", "closed"), { recursive: true }); file("Documents/closed/Sam-CV-closed.pdf", "x"); chmodSync(join(HOME, "Documents", "closed"), 0);

cpSync(join(REPO, "scripts/preview/sample-project"), SAMPLE, { recursive: true });
cpSync(SAMPLE, OTHER, { recursive: true });
const git = (...a: string[]) => spawnSync("git", ["-C", SAMPLE, "-c", "user.name=Sam Sample", "-c", "user.email=s@example.com", "-c", "core.hooksPath=/dev/null", ...a], { stdio: "ignore" });
git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "First", "--date", "2026-01-08T10:00:00Z"); git("remote", "add", "origin", "https://github.com/sam-sample/soup-shelf.git");
for (const cwd of [SAMPLE, OTHER]) {
  const chats = join(HOME, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(chats, { recursive: true });
  for (const f of readdirSync(join(REPO, "scripts/preview/sample-chats"))) writeFileSync(join(chats, f), readFileSync(join(REPO, "scripts/preview/sample-chats", f), "utf8").replaceAll("__CWD__", cwd));
}
writeFileSync(join(ME, "first-run.json"), JSON.stringify({ step: "done", name: "Sam", done_at: new Date().toISOString() }));

// first: the engine's files import each other, and this is the door they are loaded through
const J = await import("../src/first-job.ts");
const F = await import("../src/first-job-files.ts");
const R = await import("../src/first-job-reach.ts");
const LI = await import("../src/first-job-linkedin.ts");
const G = await import("../src/first-job-things.ts");
const N = await import("../src/first-job-form-answers.ts");
const C = await import("../src/first-job-core.ts");

// ---------------------------------------------------------------- the gate, the files
ok("the sample's pop-ups are off without the switch", !R.sample());
process.env.AIDE_SAMPLE_MAC = "1";
ok("the switch works in a throwaway home", R.sample());
process.env.HOME = userInfo().homedir;
ok("and never in the account's own home (Aide.app, --real)", !R.sample() && R.realHome());
process.env.HOME = HOME; delete process.env.AIDE_SAMPLE_MAC;

const docs = (await F.walk("Documents"))!;
ok("hidden, code packages, app bundles, links, too deep and closed folders are not entered", docs.length === 5 && !docs.some((f) => /new|outside|closed/.test(f.name)), docs.map((f) => f.name));
const all = [...docs, ...(await F.walk("Downloads"))!];
const cv = await F.best("cv", all, ["Sam", "Sam Sample"], "soup-shelf");
ok("the user's newest CV, not the newer one with another name, not the cover letter", cv.hit?.path === CV && /An older one is in Downloads/.test(cv.hit.note), cv);
ok("its words are read from the PDF", /Cook, small cafe, three years/.test(cv.hit!.text), cv.hit!.text);
ok("a docx is read too", /Experience/.test(await F.textOf(join(HOME, "Downloads", "Sam-resume-old.docx"))));
ok("only another person's CV: said so", (await F.best("cv", docs.filter((f) => /John/.test(f.name)), ["Sam"], "")).why === "Only one with another name on it");
ok("this project's deck, not a newer one of another", (await F.best("deck", all, ["Sam"], "soup-shelf")).hit?.path === DECK);
ok("no portfolio, no demo: not found", (await F.best("portfolio", all, ["Sam"], "soup-shelf")).why === "Not found" && !(await F.best("demo", all, ["Sam"], "soup-shelf")).hit);
chmodSync(join(HOME, "Downloads"), 0);
ok("a folder that may not be opened is not an empty one", (await F.walk("Downloads")) === null && R.locked(join(HOME, "Downloads")) && !R.locked(SAMPLE));
chmodSync(join(HOME, "Downloads"), 0o755);

// ---------------------------------------------------------------- GitHub
ok("gh signed in: the profile", R.github() && R.profile()?.url === "https://github.com/sam-sample" && R.profile()!.repos === 8);
const hub = R.githubText(SAMPLE);
ok("history, releases and open issues of the project", /First version: 2026-01-08 \(January 2026\)/.test(hub) && /Releases: 2\nLatest release: search by part of a name/.test(hub) && /Open issues: 1\n- Search misses accents/.test(hub), hub);
ok("openIssues", R.openIssues(SAMPLE)[0]?.number === 7 && R.openIssues(OTHER).length === 0);
rmSync(ghState);
ok("gh signed out", !R.github() && R.profile() === null && R.openIssues(SAMPLE).length === 0 && /First version/.test(R.githubText(SAMPLE)));
process.env.VS_GH = join(root, "no-gh");
ok("gh missing", !R.github() && R.profile() === null);
process.env.VS_GH = gh; writeFileSync(ghState, "in");

ok("only a real profile address counts", LI.profileLink("https://www.linkedin.com/in/sam-sample/") === "linkedin.com/in/sam-sample" && !LI.profileLink("https://www.linkedin.com/in/me/") && !LI.profileLink("https://evil.example/linkedin.com/in/x") && !LI.profileLink("https://www.linkedin.com/feed/"));

// ---------------------------------------------------------------- whose email and phone
const take = (id: string, answer: string, lines: string[], source = "your CV") => G.contact({ id, answer, source, quote: answer }, new Map([[source, lines.join("\n")]]), ["Sam", "Sam Sample"])?.answer;
const head = ["Sam Sample", "Product Manager", "sam.sample@example.com | +351 912 000 111", "Experience", "Cook"];
const refs = [...head, "REFERENCES", "Maria Cook", "maria.cook@example.org", "+351 933 222 333"];
ok("their own name, email and phone are taken", take("name", "Sam Sample", refs) === "Sam Sample" && take("email", "sam.sample@example.com", refs) === "sam.sample@example.com" && take("phone", "+351 912 000 111", refs) === "+351 912 000 111");
ok("a referee's are not", !take("name", "Maria Cook", refs) && !take("email", "maria.cook@example.org", refs) && !take("phone", "+351 933 222 333", refs));
ok("also without a heading, beside another person", !take("phone", "+351 933 222 333", ["Sam Sample", "Referee: Maria Cook", "+351 933 222 333"]) && !take("email", "boss@example.org", ["Sam Sample", "Manager: Jo Doe", "boss@example.org"]));
ok("nor far down the page, nor from a deck", !take("phone", "+351 933 222 333", [...head, "a", "b", "c", "d", "Jo Doe +351 933 222 333"]) && !take("email", "info@example.org", ["info@example.org"], "your pitch deck"));

// ---------------------------------------------------------------- the whole step, as the page presses it
let said: string[] = [];
const d: import("../src/first-job.ts").JobDeps = { say: (l) => { said.push(l); if (process.env.VERBOSE) console.log(`    Aide: ${l}`); }, move: () => {}, openPreview: async () => {} };
const wait = async (cond: () => unknown, ms = 30_000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 30)); return !!cond(); };
const phase = () => J.jobNow()?.phase ?? "";
const thing = (id: string) => J.jobNow()!.things!.find((t) => t.id === id)!;
const press = (a: object) => J.doAct(a, d);
const py = (code: string) => { const r = spawnSync("python3", ["-c", `import json\nfrom pathlib import Path\nfrom cc import fundraising as F\nH=Path(${JSON.stringify(AIDE)})\n${code}`], { cwd: join(REPO, "command-center"), encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } }); if (r.status) throw new Error(r.stderr); return JSON.parse(r.stdout); };
const mine = () => py("print(json.dumps(F.state(H)))").mine;
py(`F.seed(H, H/"cc-data"); print("0")`);
const begin = async (cwd: string) => { void press({ do: "start", kind: "apply" }); await wait(() => phase() === "which"); void press({ do: "project", cwd }); };

await begin(SAMPLE);
const beside = readFileSync(join(REPO, "command-center/cc/fundraising.js"), "utf8");
ok("it asks first in the guide's own words, and the page names what else is read and that Claude reads it", await wait(() => phase() === "things") && J.jobNow()!.say === "First, let me get your things ready, so I can ask you less later. Can I look in Documents and Downloads, and at your LinkedIn and GitHub?" && ["project's files", "Claude Code chats", "Claude reads the text"].every((w) => beside.includes(w)) && G.choices(J.jobNow()!)[0] === "Yes, look for them", J.jobNow());
ok("nothing is saved before the user says anything", mine() === null);
for (const words of ["can you skip my chats and read only my CV?", "read only my CV, not the chats", "what will you look at"]) {
  await press({ do: "say", text: words });
  ok(`"${words}" is no choice: asked again, nothing read, nothing claimed`, phase() === "things" && /^Say yes and I look for them/.test(J.jobNow()!.say), [phase(), J.jobNow()!.say]);
}
process.env.VS_FACTS_LIAR = "1";
void press({ do: "things", id: "all", text: "yes" });
ok("LinkedIn wants a sign-in: Aide asks the user to do it, and waits", await wait(() => said.some((l) => /wants you to sign in/.test(l))) && phase() === "finding", said);
signedIn = true;
ok("then it goes on to 'are these your latest?'", await wait(() => phase() === "latest"), J.jobNow());
ok("their own profile was read, from /in/me", thing("linkedin").value === "linkedin.com/in/sam-sample" && thing("linkedin").state === "found" && asksFor.filter((u) => u !== "/signed").every((u) => ["/in/me", "/feed", "/favicon.ico"].includes(u)), [thing("linkedin"), asksFor]);
ok("CV, deck, GitHub and co-founders are there", thing("cv").value === "Sam-CV-2026.pdf" && thing("cv").where === "Documents" && thing("deck").where === "Documents / work" && thing("github").value === "github.com/sam-sample" && thing("cofounder").value === "Just you", J.jobNow()!.things);
const asked = readFileSync(join(root, "asked.txt"), "utf8");
ok("only the user's documents and project go to Claude Code", !/John Smith|Bike Barn|cover letter|Dear team/.test(asked) && /=== your CV ===/.test(asked) && /=== your LinkedIn ===/.test(asked));
ok("still nothing saved", mine() === null);
void press({ do: "things", id: "cv", text: "no" });
ok("Not this one: the row offers another and the way back, and the button no longer says all", thing("cv").state === "ask" && thing("cv").can!.includes("choose") && thing("cv").can!.includes("undo") && G.choices(J.jobNow()!)[0] === "Yes, the rest" && phase() === "latest", [thing("cv"), G.choices(J.jobNow()!)]);
await press({ do: "things", id: "cv", text: "undo" });
ok("Undo puts it back", thing("cv").state === "found" && thing("cv").value === "Sam-CV-2026.pdf" && G.choices(J.jobNow()!)[0] === "Yes, all latest", thing("cv"));
void press({ do: "things", id: "all", text: "latest" });
ok("what is missing is asked for", await wait(() => phase() === "missing") && thing("portfolio").can!.includes("choose") && thing("demo").state === "ask", J.jobNow()!.things);
await press({ do: "say", text: "can I do this later?" });
ok("a question at what is missing skips nothing", phase() === "missing" && thing("demo").state === "ask" && thing("portfolio").state === "ask", [phase(), J.jobNow()!.say]);
writeFileSync(picked, "");
await press({ do: "things", id: "demo", text: "choose" });
await new Promise((r) => setTimeout(r, 300));
ok("the Mac's file window, cancelled: the same step", /chooseFile/.test(readFileSync(join(root, "osascript.log"), "utf8")) && phase() === "missing" && thing("demo").state === "ask");
const demo = file("Movies/soup-shelf-demo.mov", "video");
writeFileSync(picked, demo + "\n");
void press({ do: "things", id: "demo", text: "choose" });
ok("a chosen file is kept where it is", await wait(() => thing("demo").state === "kept") && thing("demo").where === "Movies" && thing("demo").path === demo, thing("demo"));
await press({ do: "things", id: "portfolio", text: "/etc/hosts" });
ok("a file from outside is refused", thing("portfolio").state === "ask", J.jobNow()!.say);
void press({ do: "things", id: "portfolio", text: "sam.example/work" });
ok("a typed link is kept, and the step is ready", await wait(() => !!mine()) && thing("portfolio").value === "sam.example/work", J.jobNow());
ok("then it goes on with the form", await wait(() => !["missing", "ready-things", "finding"].includes(phase())), phase());

let m = mine();
const row = (id: string) => mine().materials.find((t: any) => t.id === id);
ok("saving their email and phone is said, without the values", said.some((l) => /I also saved your email and phone, for the forms/.test(l)), said);
ok("Command Center shows the user's own profile", m.materials.length === 7 && m.project === "soup-shelf" && row("cv").value === "Sam-CV-2026.pdf" && row("cv").found && row("demo").value === "soup-shelf-demo.mov", m);
const state = py("print(json.dumps(F.state(H)))");
ok("the made-up example stays apart from it", !JSON.stringify(state.mine).match(/Lena|Kilnbook/) && JSON.stringify(state.profile).includes("Kilnbook"));
ok("facts with their source and words; made-up ones are dropped", m.facts.length === 8 && m.facts.every((f: any) => f.quote && f.label) && !JSON.stringify(m.facts).match(/9,000/) && !m.facts.some((f: any) => f.label === "Revenue"), m.facts);
const val = (id: string) => mine().facts.filter((f: any) => f.id === id).map((f: any) => f.answer).join();
ok("name, email and phone are theirs, with their source, not the referee's", val("name") === "Sam Sample" && val("email") === "sam.sample@example.com" && val("phone") === "+351 912 000 111" && !/maria|933 222/i.test(JSON.stringify(mine().facts)), mine().facts);
const known = N.known(), k = (id: string) => known.find((x) => x.id === id)?.answer;
ok("the form knows them, and the LinkedIn, GitHub and portfolio links", k("name") === "Sam Sample" && k("email") === "sam.sample@example.com" && k("phone") === "+351 912 000 111" && k("linkedin") === "linkedin.com/in/sam-sample" && k("github") === "github.com/sam-sample" && k("portfolio") === "sam.example/work", known);
ok("no spoken line says them", !/912 000|sam\.sample@/.test(said.join(" ")));
ok("facts() and attached() serve the form", G.facts().some((f) => f.id === "founder" && f.source === "your CV") && G.facts().some((f) => f.id === "money" && f.source === "your pitch deck") && G.attached(J.jobNow()!).find((x) => x.id === "cv")!.value === "Sam-CV-2026.pdf", G.facts());
ok("the form used a fact from the CV", await wait(() => (J.jobNow()?.form ?? []).some((f) => f.id === "founder" && f.source === "your CV")), J.jobNow()?.form?.find((f) => f.id === "founder"));
delete process.env.VS_FACTS_LIAR;


// ---------------------------------------------------------------- a later form
J.stopJob(true); said = [];
await begin(SAMPLE);
ok("the next form for the same project does not ask again", await wait(() => said.some((l) => /from last time/.test(l))) && !said.some((l) => /Can I look/.test(l)), said);
J.stopJob(true); said = [];
const had = asksFor.length;
void press({ do: "start", kind: "apply" }); await wait(() => phase() === "which"); void press({ do: "project", cwd: OTHER });
ok("another project asks only for its own things", await wait(() => phase() === "latest" || phase() === "missing") && thing("cv").state === "kept" && ["ask", "found"].includes(thing("deck").state) && asksFor.length === had, J.jobNow()?.things);
J.stopJob(true);

// ---------------------------------------------------------------- changing it on the page
const change = (b: object) => py(`print(json.dumps(F.press(H, json.loads(${JSON.stringify(JSON.stringify(b))}))))`);
ok("the page's presses are taken", change({ do: "things", id: "cv", text: "remove" }).ok);
C.clearJob();
await press({ do: "things", id: "deck", text: "remove", cwd: SAMPLE });
await press({ do: "things", id: "cv", text: "remove" });
const deckRow = () => JSON.parse(readFileSync(G.profileFile(), "utf8")).company[SAMPLE].items.deck;
ok("Remove takes it out, and the facts read from it", !deckRow() && row("cv").value === "" && !mine().facts.some((f: any) => f.from === "cv" || f.from === "deck"), mine());
ok("the file itself stays", existsSync(CV) && existsSync(DECK));
writeFileSync(picked, CV);
void press({ do: "things", id: "cv", text: "choose" });
ok("Choose another puts it back, with its facts", await wait(() => row("cv").value === "Sam-CV-2026.pdf" && mine().facts.some((f: any) => f.from === "cv")), mine());
await press({ do: "things", id: "github", text: "not a link" });
ok("a wrong link is not taken", row("github").value === "github.com/sam-sample", J.jobNow() ?? "");
await press({ do: "things", id: "github", text: "https://github.com/sam-other" });
ok("a link is changed", row("github").value === "github.com/sam-other");
ok("Remove on the phone is taken by the page", change({ do: "things", id: "fact:phone", text: "remove" }).ok);
C.clearJob();
await press({ do: "things", id: "fact:phone", text: "remove" });
ok("the phone is gone, the rest stays", !val("phone") && val("email") === "sam.sample@example.com" && !/912 000/.test(readFileSync(G.profileFile(), "utf8")), mine().facts);
rmSync(demo);
ok("a file that was moved is said so", row("demo").gone === true);

// ---------------------------------------------------------------- no, refused, no gh, no LinkedIn
rmSync(G.profileFile(), { force: true }); C.clearJob(); rmSync(ghState);
chmodSync(join(HOME, "Downloads"), 0); chmodSync(join(HOME, "Documents"), 0);
delete process.env.AIDE_LINKEDIN_URL; // a throwaway home has no LinkedIn then: no browser is opened
said = [];
await begin(SAMPLE); await wait(() => phase() === "things");
void press({ do: "things", id: "all", text: "yes" });
// the co-founder is still known from the project's chats
ok("what can still be told is shown", await wait(() => phase() === "latest") && thing("cofounder").state === "found", J.jobNow()?.things);
void press({ do: "things", id: "all", text: "latest" });
ok("both folders refused, LinkedIn unreadable, gh signed out: all asked, nothing is a dead end", await wait(() => phase() === "missing") && thing("cv").note === "I can't look there" && thing("linkedin").can!.includes("open") && thing("linkedin").can!.includes("link") && !thing("github").can!.includes("connect"), J.jobNow());
ok("it says it could not look", said.some((l) => /I can't look in Documents and Downloads/.test(l)), said);
await press({ do: "things", id: "linkedin", text: "https://www.linkedin.com/in/sam-sample/" });
await press({ do: "things", id: "github", text: "github.com/sam-sample" });
ok("typed links are kept", thing("linkedin").value === "linkedin.com/in/sam-sample" && thing("github").state === "kept", J.jobNow()!.things);
await press({ do: "things", id: "cv", text: "skip" });
void press({ do: "things", id: "all", text: "skip" });
ok("the rest is skipped and the form goes on", await wait(() => !["missing", "ready-things"].includes(phase())) && row("cv").value === "" && row("linkedin").value === "linkedin.com/in/sam-sample", phase());
J.stopJob(true); chmodSync(join(HOME, "Downloads"), 0o755); chmodSync(join(HOME, "Documents"), 0o755);

// Save to PDF: the new file in Downloads is picked up
rmSync(G.profileFile(), { force: true }); C.clearJob(); process.env.VS_LINKEDIN_PDF_MS = "200";
file("Downloads/Profile.pdf", pdf(["Sam Other", "www.linkedin.com/in/an-old-one"]), 30);
await begin(SAMPLE); await wait(() => phase() === "things");
void press({ do: "things", id: "all", text: "yes" });
await wait(() => phase() === "latest"); void press({ do: "things", id: "all", text: "latest" }); await wait(() => phase() === "missing");
await new Promise((r) => setTimeout(r, 600));
ok("an older PDF is not taken for theirs", thing("linkedin").state === "ask", thing("linkedin"));
file("Downloads/Profile (1).pdf", pdf(["Sam Sample", "www.linkedin.com/in/sam-from-pdf", "Portugal"]), -0.001);
ok("the saved PDF is picked up", await wait(() => thing("linkedin").state === "kept") && thing("linkedin").value === "linkedin.com/in/sam-from-pdf", thing("linkedin"));
J.stopJob(true);

// ---------------------------------------------------------------- "I'll show you myself": nothing was looked for, and nothing says it was
rmSync(G.profileFile(), { force: true }); C.clearJob();
await begin(SAMPLE); await wait(() => phase() === "things");
await press({ do: "say", text: "I'll show you myself" });
ok("with no look, no 'only these are missing'", await wait(() => phase() === "missing") && J.jobNow()!.looked === false && /Show me what you have/.test(J.jobNow()!.say) && !/missing/i.test(J.jobNow()!.say), [phase(), J.jobNow()!.say]);
ok("Back from there goes to the projects", J.backTo() === "projects");
await press({ do: "back" });
ok("... and it does", await wait(() => phase() === "which") && J.backTo() === "starts", [phase()]);
J.stopJob(true);

// ---------------------------------------------------------------- the sample walk's pop-ups
rmSync(G.profileFile(), { force: true }); C.clearJob(); process.env.AIDE_SAMPLE_MAC = "1";
const pop = () => { try { return JSON.parse(readFileSync(join(ME, "permissions-ask.json"), "utf8")).ask; } catch { return ""; } };
await begin(SAMPLE); await wait(() => phase() === "things");
void press({ do: "things", id: "all", text: "yes" });
ok("Documents is asked by the walk's pop-up", await wait(() => pop() === "folder:Documents"), pop());
await press({ do: "reach", id: "folder:Documents", text: "shut" });
ok("then Downloads", await wait(() => pop() === "folder:Downloads"), pop());
await press({ do: "reach", id: "folder:Downloads", text: "open" });
ok("then GitHub, signed out", await wait(() => pop() === "github"), pop());
writeFileSync(ghState, "in");
await press({ do: "reach", id: "github", text: "open" });
ok("a refused folder is said, the other one is searched", await wait(() => phase() === "latest") && /can't look in Documents/.test(thing("deck").note) && thing("github").value === "github.com/sam-sample", J.jobNow()!.things);
await press({ do: "things", id: "all", text: "latest" });
await wait(() => phase() === "missing");
void press({ do: "things", id: "deck", text: "choose" });
ok("Choose file is the walk's stand-in window", await wait(() => pop() === "choose:deck"), pop());
chmodSync(join(HOME, "Documents", "closed"), 0o755);

LI.closeOwn();
web.close();
await new Promise((r) => setTimeout(r, 800)); // the browser lets go of its folder
rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
console.log(failed ? `${failed} of ${total} FAILED` : `all ${total} passed`);
process.exit(failed ? 1 : 0);
