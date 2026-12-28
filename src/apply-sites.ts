// How to open the application, learned per site (~/.aide/apply-sites.json).
// When the lower layer (code) can't find it and it goes up to Opus + computer use and gets solved, the method is written here. Next time code uses this first and doesn't climb the ladder.
// If a written method is used and fails, fails goes up, and a method that has failed twice is not used (it climbs again and gets replaced with a fixed method).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { AIDE_HOME } from "./aide-memory.js";
import { dirname, join } from "node:path";

export type SiteWay = {
  /** iframe: the form is inside an iframe of this host · click: clicking the button with this text opens the form · url: the form is at this address */
  kind: "iframe" | "click" | "url";
  value: string;
  how: string; // One sentence a person can read (why and how)
  by: string; // Model that learned it
  at: string;
  hits: number;
  fails: number;
  from?: string; // kind=url: valid only for this job posting address
};

const FILE = () => join(AIDE_HOME(), "apply-sites.json");
export const sitesFile = FILE;

function load(): Record<string, SiteWay> {
  try {
    return JSON.parse(readFileSync(FILE(), "utf8"));
  } catch {
    return {};
  }
}
function save(all: Record<string, SiteWay>) {
  mkdirSync(dirname(FILE()), { recursive: true });
  writeFileSync(FILE(), JSON.stringify(all, null, 2) + "\n");
}
export const hostOf = (u: string) => {
  try {
    return new URL(u).host.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** A method usable for this job posting site (a method that has failed two or more times counts as nonexistent) */
export function wayFor(url: string): SiteWay | null {
  const w = load()[hostOf(url)];
  if (!w || w.fails >= 2) return null;
  if (w.kind === "url" && w.from && w.from.split(/[?#]/)[0] !== url.split(/[?#]/)[0]) return null;
  return w;
}

export function learn(url: string, w: Omit<SiteWay, "at" | "hits" | "fails">) {
  const all = load();
  all[hostOf(url)] = { ...w, at: new Date().toISOString(), hits: 0, fails: 0 };
  save(all);
}

export function used(url: string, ok: boolean) {
  const all = load();
  const w = all[hostOf(url)];
  if (!w) return;
  if (ok) (w.hits += 1), (w.fails = 0);
  else w.fails += 1;
  save(all);
}

export const exists = () => existsSync(FILE());
