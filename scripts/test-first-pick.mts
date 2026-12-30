// The first run's last page (src/first-pick.ts, cc/firstrun.py picker): what the list reads, what a pick does, and that the
// run is over after it. A throwaway home, a stand-in gh, no model.
//   npx tsx scripts/test-first-pick.mts
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let failed = 0;
const ok = (name: string, cond: boolean, more = "") => { console.log(`${cond ? "✓" : "✗"} ${name}${more && !cond ? ` (${more})` : ""}`); if (!cond) failed++; };
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = realpathSync(mkdtempSync(join(tmpdir(), "first-pick-")));
const HOME = join(root, "home"), AIDE = join(HOME, "aide-home"), NEW = join(HOME, "Aide Projects");
mkdirSync(join(AIDE, "me"), { recursive: true });
Object.assign(process.env, { HOME, AIDE_HOME: AIDE });
delete process.env.VS_NEW_PROJECTS_DIR;
// a gh that is signed in: two repos, and a clone that makes a small folder (or fails, when told to)
const gh = join(root, "gh");
writeFileSync(gh, `#!/bin/sh
if [ "$2" = list ]; then echo '[{"name":"soup-shelf","nameWithOwner":"sam/soup-shelf","isPrivate":true,"updatedAt":"2026-01-02T00:00:00Z"},{"name":"teapot","nameWithOwner":"sam/teapot","isPrivate":false,"updatedAt":"2026-01-01T00:00:00Z"},{"name":"secret","nameWithOwner":"sam/secret","isPrivate":true,"updatedAt":"2026-01-01T00:00:00Z"}]'; exit 0; fi
[ -f "${root}/gh-fails" ] && exit 1
mkdir -p "$4" && git -C "$4" init -q && git -C "$4" remote add origin "https://github.com/$3.git" && echo hello > "$4/README.md"
`);
chmodSync(gh, 0o755);
process.env.VS_GH = gh;
const chat = (name: string, at = join(HOME, "work", name)) => {
  const dir = join(HOME, ".claude", "projects", at.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(at, { recursive: true }); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "11111111-1111-4111-8111-111111111111.jsonl"), JSON.stringify({ type: "user", cwd: at, message: { role: "user", content: "hi" } }) + "\n");
  return { cwd: at, slug: dir.split("/").pop()! };
};
const soup = chat("soup-shelf"), secret = chat("secret");
chat("home", HOME);
writeFileSync(join(AIDE, "me", "claude-projects.json"), JSON.stringify({ projects: [{ slug: secret.slug, cwd: secret.cwd, name: "secret", on: false }] }));

const C = await import("../src/first-run-card.ts"), PK = await import("../src/first-pick.ts"), UP = await import("../src/user-projects.ts"), PW = await import("../src/project-work.ts"), J = await import("../src/first-job.ts");
const atPicker = () => writeFileSync(C.stateFile(), JSON.stringify({ step: "start", view: "pick" }));
const state = () => JSON.parse(readFileSync(C.stateFile(), "utf8"));
const said: string[] = [];
const d = { say: (l: string) => void said.push(l) };

const py = (code: string) => String(spawnSync("python3", ["-c", `import json; from pathlib import Path; from cc import firstrun; ${code}`], { cwd: join(REPO, "command-center"), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, encoding: "utf8" }).stdout);
const list = (g: boolean) => JSON.parse(py(`print(json.dumps(firstrun.picker(Path(${JSON.stringify(AIDE)}), ${g ? "True" : "False"})))`));
const names = (l: any) => l.projects.map((p: any) => `${p.name}:${p.claude ? "cc" : ""}:${p.tag}`).sort().join(" ");
ok("the list: Claude Code projects that are on, without the home folder", names(list(false)) === "soup-shelf:cc:", names(list(false)));
ok("with gh signed in: GitHub's too, one row for one name, a switched-off one stays out", names(list(true)) === "soup-shelf:cc:Private teapot::Public", names(list(true)));
process.env.VS_GH = "";
ok("without gh: nothing about GitHub", list(true).github === false && names(list(true)) === "soup-shelf:cc:", names(list(true)));
process.env.VS_GH = gh;

atPicker();
ok("words at the picker: a project's name picks it, a new one is named, the rest is for Aide",
  (PK.said("Open soup shelf.") as any)?.cwd === soup.cwd && (PK.said("New project called tide clock") as any)?.name === "tide clock" && PK.said("A new project.") === "form"
  && PK.said("How do I set up Supabase?") === null && PK.said("Add a dark mode switch to soup shelf") === null && PK.said("secret") === null);
await J.doAct({ do: "pick", cwd: soup.cwd }, { say: d.say } as any);
const entry = UP.entryOf(soup.cwd);
ok("a pick: one of the user's projects, the current one, and the first run is over", !!entry && UP.state().current === soup.cwd && C.step() === null && state().picked === entry.id && said.at(-1) === PK.picked(entry!.name), JSON.stringify([state(), said]));
const meetNow = () => JSON.parse(py(`print(json.dumps(firstrun.meet(Path(${JSON.stringify(AIDE)}))))`)), { splitSentences } = await import("../src/speech-plan.ts");
const shown: string[] = [];
for (const s of splitSentences(PK.picked(entry!.name))) { PK.heard(s); await new Promise((r) => setTimeout(r, 20)); if (meetNow().id === entry!.id) shown.push(meetNow().at); }
ok("then its Memory, Agents and Skills are shown as Aide names them, and a task is asked for", shown.join() === "open,memory,agents,skills,go,go", shown.join());
ok("it has its three agents", entry!.id === UP.entryOf(soup.cwd)!.id && UP.entryOf(soup.cwd)!.workers.filter((w) => w.team).map((w) => w.name).join() === "Coder,Designer,QA");
ok("the main is told once which project is current", /current project is soup-shelf/.test(PW.pickedNote()) && PW.pickedNote() === "" && /current project is soup-shelf/.test(PW.mainBlock()), PW.mainBlock());

atPicker();
for (const bad of ["../..", "..", "---", " / "]) {
  said.length = 0; const before = existsSync(NEW) ? readdirSync(NEW).length : 0;
  await PK.pick({ name: bad }, d);
  ok(`"${bad}" is no name: Aide says so, and nothing is made`, C.step()?.pick?.state === "failed" && /letters or numbers/.test(said.at(-1) ?? "") && (existsSync(NEW) ? readdirSync(NEW).length : 0) === before);
}
atPicker(); said.length = 0;
await PK.pick({ name: "tide clock", chats: false }, d);
const made = join(NEW, "tide clock");
ok("a new project: its folder in Aide Projects, registered although it has no chat yet", existsSync(join(made, ".git")) && UP.folders().some((f) => f.cwd === made) && UP.chatsClosed(made) && UP.state().current === made && C.step() === null, JSON.stringify(UP.folders().map((f) => f.cwd)));
ok("a request with no project named goes to it", await UP.choose("Add a dark mode switch").then((p) => p.kind === "one" && p.folder.cwd === made));

atPicker(); said.length = 0;
writeFileSync(join(root, "gh-fails"), "");
await PK.pick({ repo: "sam/teapot" }, d);
ok("a copy that fails: said plainly, the picker stays, nothing half made", C.step()?.pick?.state === "failed" && /couldn't copy it from GitHub/.test(said.at(-1) ?? "") && !readdirSync(NEW).some((n) => n.includes("teapot")), JSON.stringify([state(), readdirSync(NEW)]));
rmSync(join(root, "gh-fails"));
await PK.pick({ repo: "sam/teapot" }, d);
ok("picked again: copied into Aide Projects and registered", existsSync(join(NEW, "teapot", "README.md")) && UP.state().current === join(NEW, "teapot") && C.step() === null);

writeFileSync(C.stateFile(), JSON.stringify({ step: "start", view: "pick", pick: { state: "busy", key: "sam/x", line: "" } }));
mkdirSync(join(NEW, ".copying-1-x"), { recursive: true });
PK.recover();
ok("a restart in the middle of a copy: the half copy goes, the picker takes a press again", !existsSync(join(NEW, ".copying-1-x")) && !C.step()?.pick);
writeFileSync(C.stateFile(), JSON.stringify({ step: "start", view: "pick", paused_at: new Date().toISOString() }));
await PK.pick({ name: "while paused" }, d);
ok("paused: a press does nothing", !existsSync(join(NEW, "while paused")) && C.step()?.step === "start");

rmSync(root, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
