// 켤 때의 커밋을 ~/.aide/work/running.json에 적는다: 커맨드 센터가 지금 HEAD와 견줘 "새 버전이 있어요 · 다시 켜기"를
// 띄운다 (command-center cc/running.py, docs/plans/drift-check.md 1판).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AIDE_HOME } from "./aide-paths.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));

export function recordRunning(name = "aide", repo = REPO, file = process.env.AIDE_RUNNING_FILE ?? join(AIDE_HOME(), "work", "running.json")) {
  try {
    const commit = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5000 }).trim();
    let data: Record<string, unknown> = {};
    try { data = JSON.parse(readFileSync(file, "utf8")); } catch {}
    data[name] = { commit, at: Date.now() / 1000, pid: process.pid };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify(data, null, 2));
    renameSync(`${file}.${process.pid}`, file);
  } catch {} // 적지 못하면 띠가 안 뜰 뿐
}
