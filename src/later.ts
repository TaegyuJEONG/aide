// Work decided but handed to no one goes to Command Center's Later column (2026-12-10, docs/spec/10-cc-screens-frame.md 10.45, D85). A yes
// to a role's "…shall I?" whose turn started no role is one Later line with its source (the task id): it is seen, and its "Now"
// hands it to Aide. Same file and shape as command-center cc/later.py (LaterStore). Code only, no model.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { AIDE_ROOT, CC_AIDE_DIR, CC_DIR, FILL_DIR as FILL_DIR_FN } from "./install-root.js";

export type LaterItem = { id: string; title: string; role: string; est: string; source: string; project: string; at: string };

/** CC_DATA, else the real Command Center. An AIDE_HOME other than ~/.aide (tests, trials) keeps its own file under it. */
export const laterFile = (env = process.env) => {
  const abs = (p: string) => resolve(p.replace(/^~(?=\/|$)/, homedir()));
  if (env.CC_DATA) return join(abs(env.CC_DATA), "later.json");
  if (env.AIDE_HOME && abs(env.AIDE_HOME) !== join(homedir(), ".aide")) return join(abs(env.AIDE_HOME), "cc-data", "later.json");
  return join(CC_DIR(), "data", "later.json");
};

const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** The project (Command Center's tab) of a pack, as the work board finds it (workboard.mjs projOfPack). "" when none. */
export function projectOfPack(pack: string | undefined, home = process.env.AIDE_HOME || join(homedir(), ".aide")): string {
  if (!pack) return "";
  const d = join(home.replace(/^~(?=\/|$)/, homedir()), "projects");
  let ids: string[] = [];
  try { ids = readdirSync(d).sort(); } catch { return ""; }
  for (const id of ids) {
    try {
      const p = JSON.parse(readFileSync(join(d, id, "project.json"), "utf8"));
      if (p.name === pack || p.name_ko === pack || id === pack.toLowerCase()) return id;
    } catch {}
  }
  return "";
}

export function readLater(file = laterFile()): LaterItem[] {
  try { const d = JSON.parse(readFileSync(file, "utf8")); return Array.isArray(d) ? d : []; } catch { return []; }
}

/** Add one Later line. The same source with the same title is not added twice. Returns the line (the one there, if so). */
export function keepForLater(x: { title: string; role?: string; source?: string; project?: string }, file = laterFile(), now = new Date()): LaterItem | null {
  const title = String(x.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!title) return null;
  const items = readLater(file);
  const source = String(x.source ?? "").slice(0, 60);
  const was = items.find((i) => i.title === title && i.source === source);
  if (was) return was;
  const item: LaterItem = { id: "l" + randomBytes(4).toString("hex"), title, role: String(x.role ?? "").slice(0, 30), est: "", source, project: String(x.project ?? "").slice(0, 40), at: stamp(now) };
  if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
  const tmp = file.replace(/\.json$/, ".tmp");
  writeFileSync(tmp, JSON.stringify([...items, item], null, 1));
  renameSync(tmp, file);
  return item;
}
