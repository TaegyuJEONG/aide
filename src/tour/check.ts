// Code checks a role's tour script before anyone is asked about it (2026-12-09, tour stage 1). The role writes the script
// before its end report; when it ends, cc/main.ts runs this. Passed: the report is "tour ready". Failed: the role is
// sent back once with the steps that failed; failed again: the report is told and only the page is opened.
// Where: a Chrome of its own, headless, with an empty profile (never the user's Chrome, never in front). A local page
// (file, localhost) is checked as it will be played; an outside site may block a headless Chrome (2026-12-09, a
// Cloudflare check page): that fails here, and checking it in the user's Chrome is the next stage of the plan.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readScript } from "../show.js";
import { tourKorean } from "../en-guard.mjs";
import { L } from "../lang.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CHROME = process.env.AIDE_CHECK_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export type TourCheck = { ok: boolean; url?: string; /** the steps not found: "3 'title': why" */ failed: string[]; /** it could not run at all */ why?: string };

/** what one line of tour.mjs --check's last JSON says */
export function readCheck(out: string, url?: string): TourCheck {
  // the last JSON block tour.mjs prints (finish()); "tour" is left out when the script has no title
  const m = /^\{\n (?:"tour"|"steps")[\s\S]*?\n\}$/m.exec(out);
  if (!m) return { ok: false, url, failed: [], why: L("점검 결과가 나오지 않았어요", "The check gave no result") };
  try {
    const steps: { step: number; title?: string; found: boolean; why?: string }[] = JSON.parse(m[0]).steps ?? [];
    const failed = steps.filter((s) => !s.found).map((s) => `${s.step} '${s.title ?? ""}'${s.why ? `: ${s.why}` : ""}`);
    return steps.length ? { ok: !failed.length, url, failed } : { ok: false, url, failed: [], why: L("스텝이 하나도 돌지 않았어요", "Not one step ran") };
  } catch { return { ok: false, url, failed: [], why: L("점검 결과를 읽지 못했어요", "Could not read the check result") }; }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Check one script (and the ones after it) in a headless Chrome of its own. Never throws. */
export async function checkTour(scripts: string[], o: { timeoutMs?: number; log?: (l: string) => void } = {}): Promise<TourCheck> {
  const first = readScript(scripts[0]);
  const url = first?.url;
  if (!first) return { ok: false, url, failed: [], why: L("대본 파일을 읽지 못했어요", "Could not read the tour script") };
  // English mode: a script with Korean in what it shows or says fails, and the role is sent back to write it in English (en-guard.mjs)
  for (const s of scripts) {
    let ko: string[] = []; try { ko = tourKorean(JSON.parse(readFileSync(s, "utf8"))); } catch {}
    if (ko.length) return { ok: false, url, failed: ko.map((k) => `${scripts.length > 1 ? `${s.split("/").pop()} ` : ""}${k}: Korean letters in English mode. Write the tour text in English`) };
  }
  if (!existsSync(CHROME)) return { ok: false, url, failed: [], why: L("점검용 크롬이 없어요", "There is no Chrome for the check") };
  const dir = mkdtempSync(join(tmpdir(), "aide-tourcheck-"));
  const chrome = spawn(CHROME, ["--headless=new", "--mute-audio", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
  try {
    let port = "";
    for (let i = 0; i < 50 && !port; i++) { await sleep(100); try { port = readFileSync(join(dir, "DevToolsActivePort"), "utf8").split("\n")[0].trim(); } catch {} }
    if (!port) return { ok: false, url, failed: [], why: L("점검용 크롬이 켜지지 않았어요", "The Chrome for the check did not start") };
    const all: TourCheck = { ok: true, url, failed: [] };
    for (const s of scripts) {
      const r = await runOne(s, port, o.timeoutMs ?? 60_000);
      o.log?.(`  (tour check ${s}: ${r.ok ? "passed" : r.why ?? r.failed.join(" / ")})`);
      if (!r.ok) return { ...r, url: r.url ?? url, failed: r.failed.map((f) => (scripts.length > 1 ? `${s.split("/").pop()} ${f}` : f)) };
    }
    return all;
  } finally {
    chrome.kill("SIGKILL");
    setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} }, 500);
  }
}

function runOne(script: string, port: string, timeoutMs: number): Promise<TourCheck> {
  const url = readScript(script)?.url;
  return new Promise((res) => {
    const c = spawn(process.execPath, [resolve(ROOT, "src/tour/tour.mjs"), script, "--check", "--open", "--front", "--cdp", port], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const t = setTimeout(() => { c.kill("SIGKILL"); res({ ok: false, url, failed: [], why: L("점검이 시간 안에 끝나지 않았어요 (페이지가 막혔거나 안 보임)", "The check did not finish in time (the page is blocked or hidden)") }); }, timeoutMs);
    c.stdout.on("data", (x) => { out += x; });
    c.stderr.on("data", (x) => { err = (err + x).slice(-600); });
    c.on("exit", () => {
      clearTimeout(t);
      const r = readCheck(out, url);
      if (process.env.AIDE_CHECK_DEBUG) console.log(out.slice(-1500), err);
      res(r.why && err ? { ...r, why: `${r.why}: ${err.split("\n").find((l) => /Error/.test(l)) ?? err.trim().split("\n").pop()}` } : r);
    });
  });
}
