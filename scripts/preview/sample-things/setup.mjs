// What the sample walk needs for "Get your things ready": Sam's made-up files, a stand-in gh, the stand-in's answer about the
// documents, a local page that plays LinkedIn, and the switch that lets the walk's own pop-ups stand for the Mac's.
// Called by scripts/preview/run.mts for its throwaway home; never for a real one.
import { chmodSync, existsSync, mkdirSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pdf } from "./make-pdf.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const put = (file, body, daysAgo) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  if (daysAgo !== undefined) { const at = Date.now() / 1000 - daysAgo * 86_400 - 60; utimesSync(file, at, at); }
};
const script = (file, body) => { writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); };

export function setup({ HOME, BIN }) {
  put(join(HOME, "Documents", "Sam-CV-2026.pdf"), pdf(["Sam Sample", "Portugal", "sam.sample@example.com", "+351 912 000 111", "Experience", "Founder, Soup Shelf. 2026 to now", "Cook, small cafe, three years", "Built the weekly menu planner the cafe still uses", "References", "Maria Cook, cafe owner", "maria.cook@example.org", "+351 933 222 333"]), 12);
  put(join(HOME, "Downloads", "Sam-CV.pdf"), pdf(["Sam Sample", "Experience", "Cook, small cafe"]), 210);
  put(join(HOME, "Documents", "soup-shelf-pitch.pdf"), pdf(["Soup Shelf", "A small recipe box for home cooks", "Free up to 50 recipes, then a monthly plan", "No money raised so far"]), 5);
  // not looked at: only the file window shows these
  put(join(HOME, "Movies", "soup-shelf-demo.mov"), "not a real video", 3);
  put(join(HOME, "Desktop", "Sam-portfolio.pdf"), pdf(["Sam Sample", "Portfolio", "Soup Shelf"]), 30);

  script(join(BIN, "gh"), `exec "${process.execPath}" "${join(HERE, "gh.mjs")}" "$@"`);
  const claude = join(BIN, "claude"), walk = join(BIN, "claude-walk");
  if (!existsSync(walk) && existsSync(claude)) renameSync(claude, walk);
  script(claude, `case "$*" in *"[first-job:facts]"*) exec "${process.execPath}" "${join(HERE, "claude-facts.mjs")}" "$@";; esac\nexec "${walk}" "$@"`);
  const soup = join(HOME, "projects", "soup-shelf");
  if (existsSync(join(soup, ".git"))) spawnSync("git", ["-C", soup, "remote", "add", "origin", "https://github.com/sam-sample/soup-shelf.git"], { stdio: "ignore", timeout: 5000 });

  process.env.AIDE_SAMPLE_MAC = "1";
  process.env.AIDE_SAMPLE_CLOSED = join(HOME, "projects", "pottery-club");
  process.env.AIDE_LINKEDIN_URL = pathToFileURL(join(HERE, "linkedin.html")).href;
}
