// A request to Aide's local server (src/dashboard.ts) never takes Aide down.
// Seen 2026-12-29: http://127.0.0.1:8820/ was opened on an installed copy, which has no dashboard/index.html, and Aide went off.
//   node_modules/.bin/tsx scripts/test-dashboard.mts
// Runs on a free port with a home of its own; the running Aide is not touched.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "aide-dash-"));
const port = await new Promise<number>((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
let bad = 0;
const ok = (c: boolean, what: string) => { console.log(`${c ? "ok  " : "FAIL"} ${what}`); if (!c) bad++; };

// http.request, not fetch: fetch tidies an odd path before it is sent
const get = (path: string) => new Promise<{ code: number; body: string }>((r) => {
  const q = request({ host: "127.0.0.1", port, path, timeout: 5000 }, (s) => { let b = ""; s.on("data", (d) => (b += d)); s.on("end", () => r({ code: s.statusCode ?? 0, body: b })); });
  q.on("error", () => r({ code: 0, body: "" })); q.on("timeout", () => q.destroy()); q.end();
});
const child = (cwd: string) => {
  const c = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e",
    `const { startDashboard } = await import(${JSON.stringify(join(REPO, "src/dashboard.ts"))}); startDashboard({});`],
    { cwd, env: { ...process.env, AIDE_HOME: join(tmp, "home"), AIDE_RUNNING_FILE: join(tmp, "running.json"), VS_DASHBOARD_PORT: String(port), VS_SUPERVISED: "" }, stdio: ["ignore", "ignore", "pipe"] });
  let err = ""; c.stderr.on("data", (d) => (err += d));
  return { c, err: () => err };
};
const up = async () => { for (let i = 0; i < 100; i++) { if ((await get("/api/info")).code === 200) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const down = (c: ReturnType<typeof spawn>) => new Promise<void>((r) => { if (c.exitCode !== null || c.signalCode) return r(); c.once("exit", () => r()); c.kill("SIGKILL"); });

try {
  // each path on a server of its own: one that goes off does not hide the next
  for (const [path, want] of [["/", 404], ["/mcp/%", 500], ["//", 500]] as const) {
    const s = child(tmp);
    if (!(await up())) { ok(false, `the server starts (${s.err().slice(-300)})`); await down(s.c); continue; }
    const got = await get(path);
    ok(got.code === want, `${path} with no page file: ${want} (got ${got.code || "no answer"})`);
    ok((await get("/api/info")).code === 200 && s.c.exitCode === null, `${path}: still running after it`);
    await down(s.c);
  }
  const src = join(tmp, "with-page"); mkdirSync(join(src, "dashboard"), { recursive: true });
  writeFileSync(join(src, "dashboard", "index.html"), "<p>the page</p>");
  const s = child(src);
  await up();
  const page = await get("/");
  ok(page.code === 200 && page.body === "<p>the page</p>", "with the page file, / still shows it");
  await down(s.c);
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);
