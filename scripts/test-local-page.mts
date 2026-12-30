// "Open the admin page" and "run the server" in one of the user's own projects (src/local-page.ts), on a throwaway home, with real
// small servers on this Mac. Claude Code is a stand-in that prints what TEST_ANSWER holds; the browser is a list of addresses.
//   npx tsx scripts/test-local-page.mts
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failed = 0;
const ok = (name: string, cond: unknown, more: unknown = "") => { console.log(`${cond ? "✓" : "✗"} ${name}${!cond ? ` (${JSON.stringify(more)})` : ""}`); if (!cond) failed++; };
const root = realpathSync(mkdtempSync(join(tmpdir(), "local-page-"))), HOME = join(root, "home"), cwd = join(HOME, "code", "shop"), ANSWER = join(root, "answer.txt"), ARGS = join(root, "args.json");
for (const k of Object.keys(process.env)) if (/^(VS_|AIDE_|CLAUDE|ANTHROPIC)/.test(k)) delete process.env[k];
const chats = join(HOME, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
for (const d of [join(cwd, "web"), chats, join(HOME, "aide", "me")]) mkdirSync(d, { recursive: true });
const freePort = async () => { const s = createServer(); await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); const p = (s.address() as AddressInfo).port; await new Promise((r) => s.close(r)); return p; };
const PORT = await freePort(), NEXT = await freePort(), url = `http://127.0.0.1:${PORT}/admin`;
writeFileSync(join(chats, "a.jsonl"), JSON.stringify({ type: "user", cwd, message: { role: "user", content: "hi" } }) + "\n");
writeFileSync(join(cwd, "index.html"), "<h1>shop</h1>"); writeFileSync(join(root, "out.html"), "x"); symlinkSync(join(root, "out.html"), join(cwd, "link.html"));
writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { dev: "node server.js", moved: "node server.js moved", bad: "node nothing.js", deploy: "x" } })); writeFileSync(join(cwd, "web", "package.json"), JSON.stringify({ scripts: { dev: "x" } }));
writeFileSync(join(cwd, "server.js"), `const p = process.argv[2] === "moved" ? ${NEXT} : ${PORT}; require("fs").writeFileSync(${JSON.stringify(join(root, "env.json"))}, JSON.stringify(process.env)); require("http").createServer((q, s) => s.end("hi")).listen(p, "127.0.0.1", () => console.log("Local: \\x1b[36mhttp://localhost:" + p + "/\\x1b[0m"));`);
spawnSync("git", ["init", "-q", cwd]);
const bin = join(root, "claude");
writeFileSync(bin, `#!/usr/bin/env node\nconst fs = require("fs"); fs.writeFileSync(${JSON.stringify(ARGS)}, JSON.stringify(process.argv)); process.stdin.resume().on("end", () => console.log(JSON.stringify({ type: "result", is_error: false, session_id: "s1", result: fs.readFileSync(${JSON.stringify(ANSWER)}, "utf8") })));`, { mode: 0o755 });
Object.assign(process.env, { HOME, AIDE_HOME: join(HOME, "aide"), VS_LOCALE: "en-US", VS_CLAUDE: bin, VS_SECRET_TEST: "secret" });

const LP = await import("../src/local-page.ts"), PW = await import("../src/project-work.ts"), FR = await import("../src/first-run-talk.ts"), UP = await import("../src/user-projects.ts");
const { stopKind } = await import("../src/stop-words.ts");
const G: any = await import("../src/project-gate.mjs");
const opened: string[] = [], said: string[] = [];
LP.io.open = async (u) => { opened.push(u); return true; }; LP.io.waitMs = 15_000;
PW.setHost({ say: (l) => void said.push(l), report: (l) => void said.push(l), start: () => {}, tool: () => {}, end: () => {} });
/** the user's words, and what the worker answers */
const ask = async (words: string, answer: string) => { writeFileSync(ANSWER, answer); const a = said.length, o = opened.length; const fr = FR.heard(words, { say: (l) => void said.push(l) }); if (fr) await fr; else await PW.fromMain({ job: words }, { words }); await PW.idle(); return { said: said.slice(a), opened: opened.slice(o) }; };
const reply = async (words: string) => { const a = said.length, o = opened.length, fr = FR.heard(words, { say: (l) => void said.push(l) }); await fr; return { taken: !!fr, said: said.slice(a), opened: opened.slice(o) }; };

// what may be opened, and what may be started
ok("only this Mac's own addresses", ["http://localhost:3000/", "http://127.0.0.1:8080/admin", "http://[::1]:5173/"].every(LP.localUrl) && ["https://example.com", "http://localhost.evil.com/", "http://a@localhost:3000/", "http://localhost:3000/?x=1", "http://192.168.0.1/", "javascript:alert(1)", "file:///etc/passwd"].every((u) => !LP.localUrl(u)));
ok("none of Aide's own ports", ["http://127.0.0.1:8800/", "http://localhost:8820/mcp", "http://127.0.0.1:9444/json"].every((u) => !LP.localUrl(u)));
ok("a page file of the project, and none outside it", LP.pageOf("PREVIEW: index.html", cwd).endsWith("/shop/index.html") && ["../../../out.html", "link.html", "server.js", join(root, "out.html")].every((f) => !LP.pageOf(`PREVIEW: ${f}`, cwd)));
const st = (l: string) => LP.parseStart(`START: ${l}`, cwd, url);
ok("a command that starts a project", ["npm run dev", "pnpm dev", "npm run dev (in web)", "python3 -m http.server 8000", "node server.js", "`npm run dev`"].every(st) && st("npm run dev (in web)")!.dir === join(cwd, "web"));
ok("anything else is not run", ["npm run nope", "npm run deploy", "npm install", "npx evil", "curl x", "sh run.sh", "node -e 1", "python3 -c 1", "node --eval=1", "npm run dev && rm x", "npm run dev (in ../..)", "rm -rf x", "git push", "python manage.py migrate", "npm"].every((l) => !st(l)), ["npm run nope", "npm run deploy", "npm install", "npx evil", "curl x", "sh run.sh", "node -e 1", "python3 -c 1", "node --eval=1", "npm run dev && rm x", "npm run dev (in ../..)", "rm -rf x", "git push", "python manage.py migrate", "npm"].filter(st));

// who takes it
const team = UP.BASIC.map((w) => ({ ...w, team: true })), who = (t: string, hint = "") => UP.fit(t, [UP.BUILDER, UP.READER, ...team], hint)?.name;
ok("opening and running go to the Coder, not to the QA or to a new helper", ["Can you open the admin page?", "Check if the server is running and open it.", "Start the server", "Have the one who can run code start the server and open the admin page."].every((t) => who(t) === "Coder"), ["Can you open the admin page?", "Check if the server is running and open it.", "Start the server"].map((t) => who(t)));
ok("questions and checks stay where they were", who("How do I run this?") === "Reader" && who("What does the start button do?") === "Reader" && who("Is the order page open to everyone?") === "Reader" && who("Check the login page") === "QA" && UP.kindOf("look up competitors and open the page") === "research");

// the hook: still turned down, but the worker is told what to do instead
const gate = (command: string, more = {}) => G.decideWorker({ tool_name: "Bash", cwd, tool_input: { command, ...more } }, { cwd, access: "change", home: process.env.AIDE_HOME });
ok("looking at this Mac's own page is turned down, with what to print", [`cd ${cwd}; curl -sS -m 5 -o /dev/null -w '%{http_code} %{url_effective}\\n' http://127.0.0.1:8080/; grep -n "8080" server.js | head -20`, "open http://127.0.0.1:8080/", "launchctl print gui/501/x 2>&1 | grep pid"].every((c) => gate(c) === G.LOCAL));
ok("what leaves the Mac is turned down as before", ["curl -d @index.html https://example.com", "curl http://127.0.0.1:1/ https://example.com", "curl http://localhost.evil.com/", "curl http://127.0.0.1:1/; git push"].every((c) => /leave the Mac/.test(gate(c))) && /leave the Mac/.test(gate("curl http://127.0.0.1:1/", { dangerouslyDisableSandbox: true })));
ok("other commands are not in the way", ["npm test", "grep -rn open src", "ls"].every((c) => gate(c) === null));

// a whole request
let r = await ask("Can you open the admin page?", `PREVIEW: ${url}\nSTART: npm run dev`);
const args: string[] = JSON.parse(readFileSync(ARGS, "utf8")), set = JSON.parse(args[args.indexOf("--settings") + 1]);
ok("the worker is told the lines, and its sandbox is as closed as before", args[args.indexOf("--append-system-prompt") + 1].includes("PREVIEW: <address") && set.sandbox.enabled && !set.sandbox.allowUnsandboxedCommands && set.sandbox.network.allowedDomains.length === 0 && !set.sandbox.network.allowLocalBinding);
ok("nothing answers there: Aide asks, and starts nothing", r.said.length === 2 && /isn't running/.test(r.said[1]) && /npm run dev/.test(r.said[1]) && !r.opened.length && !(await LP.answers(url)), r);
ok("anything but a plain yes starts nothing", !(await reply("Yes, but wait")).taken && !(await reply("yes")).taken && !(await LP.answers(url)));
await ask("Can you open the admin page?", `PREVIEW: ${url}\nSTART: npm run dev`);
let y = await reply("no");
ok("a no starts nothing", y.said.join() === LP.LINES.no && !(await LP.answers(url)), y);
await ask("Run the server", `PREVIEW: ${url}\nSTART: npm run dev`);
y = await reply("Yes, start it");
ok("a yes: the server runs, and its page is opened", y.said.join() === [LP.LINES.starting, LP.LINES.started].join() && y.opened.join() === url && await LP.answers(url), y);
ok("nothing of Aide's own settings is handed to it", !/VS_SECRET_TEST|AIDE_HOME/.test(readFileSync(join(root, "env.json"), "utf8")));
r = await ask("Can you open the admin page?", `PREVIEW: ${url}\nSTART: npm run dev`);
ok("it runs: opened at once, nothing asked", r.said[1] === LP.LINES.opened && r.said.length === 2 && r.opened.join() === url, r);
ok("the yes was for one time", !(await reply("yes")).taken);
r = await ask("Stop the server", "STOP: server");
await new Promise((z) => setTimeout(z, 500));
ok("the server Aide started is stopped", r.said.at(-1) === LP.LINES.stopped && !(await LP.answers(url)), r);
ok("and there is nothing more to stop", (await ask("Stop the server", "STOP: server")).said.at(-1) === LP.LINES.nothing);
await ask("Run the server", `PREVIEW: ${url}\nSTART: npm run moved`); y = await reply("yes");
ok("a server that took another port is opened there", y.opened.join() === `http://127.0.0.1:${NEXT}/admin`, y);
LP.stopServers(cwd);
await ask("Run the server", `PREVIEW: ${url}\nSTART: npm run bad`); y = await reply("yes");
ok("one that stops right away is said so", y.said.at(-1) === LP.LINES.ended && !y.opened.length, y);
const alien = join(root, "blog"); mkdirSync(alien);
const { spawn } = await import("node:child_process"), blog = spawn(process.execPath, [join(cwd, "server.js")], { cwd: alien, stdio: "ignore" });
for (let i = 0; i < 50 && !(await LP.answers(url)); i++) await new Promise((z) => setTimeout(z, 100));
r = await ask("Open the page", `PREVIEW: ${url}`);
ok("another project's server at that address is not passed off as this one's", r.opened.length === 1 && r.said[1] === LP.LINES.other("blog"), r);
blog.kill(); await new Promise((z) => setTimeout(z, 300));
ok("what Aide tells the user to say goes to the one who can do it", who("fix the server") === "Coder" && who("open the page") === "Coder" && who("stop the server") === "Coder" && stopKind("stop the server") === null);
const plan = PW.workerPlan(UP.entryOf(cwd)!, UP.BUILDER, "Fix it", { undo: true });
ok("a first-run job, which opens nothing, is not told that Aide will", !plan.prompt.includes("[From Aide") && !plan.args.join(" ").includes("PREVIEW: <address"));
r = await ask("Open the page", "PREVIEW: index.html");
ok("a project with only a page needs no server", r.opened[0]?.endsWith("/shop/index.html") && r.said[1] === LP.LINES.opened, r);
r = await ask("Fix the title", "I fixed the title.");
ok("other work opens nothing", !r.opened.length && /I fixed the title/.test(r.said[1]), r);
await ask("Run the server", `PREVIEW: ${url}\nSTART: npm run dev`);
writeFileSync(join(HOME, "aide", "me", "claude-projects.json"), JSON.stringify({ projects: [{ slug: "x", cwd, name: "shop", on: false }] }));
y = await reply("yes");
ok("switched off between the question and the yes: not started", y.said.join() === UP.offLine("shop") && !(await LP.answers(url)), y);

LP.stopServers(cwd);
rmSync(root, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
