// First run (first-version spec 3, 5, 8.5): what Aide's card says while the user walks the welcome page in Command Center
// (command-center cc/welcome.html). The page keeps where the user is in <Aide home>/me/first-run.json; the card follows
// it with one line per step, written only when the step changes, so it never covers a real answer. Spoken lines and
// the two paths' talk are Aide's side of the first run (overnight job J5): they read the same file.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { journal, meDir, projectsDir } from "./aide-paths.js";
import { onProjects } from "./claude-projects.js";

export const stateFile = () => join(meDir(), "first-run.json");

function fresh(): boolean {
  try { if (statSync(journal()).size > 0) return false; } catch {}
  try { return !readdirSync(projectsDir()).some((d) => existsSync(join(projectsDir(), d, "project.json"))); } catch { return true; }
}

/** The welcome page's step, or null when the first run is over (or never was: a home Aide already worked in). */
export function step(): { step: string; path?: string } | null {
  try {
    const s = JSON.parse(readFileSync(stateFile(), "utf8"));
    return s?.step && s.step !== "done" ? s : null;
  } catch { return fresh() ? { step: "welcome" } : null; }
}

/** The card's line for that step. */
export function line(s = step()): string | null {
  if (!s) return null;
  const scratch = s.path ? s.path !== "continue" : !onProjects().length;
  switch (s.step) {
    case "welcome": return "Hi, I'm Aide. I talk to you here. First, let's look at your projects: press Start on the welcome page.";
    case "projects": return "These are the folders Claude Code has worked in. Turn off any you'd rather keep to yourself. All off is fine too: we start fresh.";
    case "ask": return scratch ? "What do you want to build? Hold the right Command key and tell me." : "What do you want to do? Hold the right Command key and tell me.";
    case "see": return "One more step: let me see what you see. The welcome page shows exactly which switch to turn on.";
    default: return null;
  }
}

/** Calls show(line) at start and whenever the step changes, until the first run is done. */
export function follow(show: (line: string) => void, everyMs = 2000): () => void {
  let last = "";
  const tick = () => {
    const s = step();
    const key = s ? `${s.step}/${s.path ?? ""}` : "done";
    if (key === last) return;
    last = key;
    const l = line(s);
    if (l) show(l);
    if (!s) clearInterval(t);
  };
  const t = setInterval(tick, everyMs);
  tick();
  return () => clearInterval(t);
}
