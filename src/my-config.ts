// Your own words and choices live in ~/.aide/config, never in the public code folder. The repo's config/ holds only
// generic defaults; Aide reads both and writes only yours. (Command Center, the speech server and Aide.app read the same files.)
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { AIDE_HOME } from "./aide-paths.js";

export const mine = (name: string) => join(AIDE_HOME(), "config", name);
export const shipped = (name: string) => resolve("config", name);

export function writeMine(name: string, data: unknown) {
  mkdirSync(dirname(mine(name)), { recursive: true });
  writeFileSync(mine(name), JSON.stringify(data) + "\n");
}
