// Application form tabs stay as they are across a restart (2026-12-09, reason: a restart must not affect work in progress).
// Tab contents are not saved wholesale; only the trail is written down: for each task, which tab (hand name, address) and where the record of filled values is, in one file
// (<AIDE_HOME>/work/restart/tabs.json). Snapshots are stacked in a file on Aide's side, not in the browser.
//  1. saveTabs right before shutdown: writes one line per live hand, and turns a browse hand that looks like an application form into the application's hand (claimBrowse).
//  2. On startup, closeStale (cc/browse.ts) closes only page tabs that were opened briefly to look: application tabs (tabs with filled fields) are not closed.
//  3. recoverTabs after startup: if the tab is alive, it is reconnected as is; if not, the record is checked and it notes whether it can be filled again.
// What cannot be captured: the state of uploaded files (resume etc.) having reached the server, the login, and the application site's server-side progress step. If the tab is gone, these three
// have to be done again (refilling only restores field values).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";
import * as P from "./aide-paths.js";
import * as hand from "./v2/ab.js";
import { L } from "./lang.mjs";

export const TABS_FILE = (home = AIDE_HOME()) => join(home, "work", "restart", "tabs.json");
/** A tab with this many filled fields is an application form (a page with one search box filled is not) */
export const FILLED_MIN = 3;
export const LIMITS = L("올린 파일, 로그인, 사이트 서버의 진행 단계는 다시 채워도 돌아오지 않아요", "uploaded files, sign-ins and the site's own progress do not come back when refilled");

export type TabEntry = {
  hand: string; task?: string; url: string; title: string; where: string;
  /** application: application form tab (not closed). page: a page opened briefly to look (closed on startup) */
  kind: "application" | "page"; filled: number;
  /** Location of the filled-value record (the contents are not stored) */
  record: { runLog?: string; application?: string };
};
export type Gone = { hand: string; task?: string; url: string; title: string; canRefill: boolean; why: string };

/** A read-only expression for the tab: visible input fields that hold a value (excluding search and password fields) */
export const FILLED_JS = `/*aide:read*/(() => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
  const n = [...document.querySelectorAll('input, textarea, select')].filter((e) => vis(e) && !/^(hidden|password|search|submit|button|checkbox|radio|file)$/i.test(e.type || '') && e.getAttribute('role') !== 'searchbox' && String(e.value || '').trim()).length;
  return JSON.stringify({ n, url: location.href.slice(0, 400), title: document.title.slice(0, 160) }); })()`;

export type Probe = (name: string) => Promise<{ n: number; url: string; title: string } | null>;
export const probeTab: Probe = async (name) => {
  const r = await hand.handAb(name, ["eval", FILLED_JS], 15_000).catch(() => null);
  if (!r || r.code !== 0) return null;
  try { let v: any = JSON.parse(r.out.trim()); if (typeof v === "string") v = JSON.parse(v); return Number.isFinite(v?.n) ? v : null; } catch { return null; }
};

/** Location of the filled-value record: whether this address is in the application JSON (applications/<키>.json, where 키 = key) or the fill log (logs/apply-fill.jsonl) */
const keyOf = (u: string) => { const job = /linkedin\.com\/jobs\/[^?#]*\?(?:[^#]*&)?currentJobId=(\d+)/i.exec(u)?.[1]; if (job) return `www.linkedin.com_jobs_view_${job}`;
  try { const x = new URL(u); return (x.host + x.pathname).replace(/\/+$/, "").replace(/[^\w.-]+/g, "_"); } catch { return u.replace(/\W+/g, "_"); } };
const bare = (u: string) => { try { const x = new URL(u); return (x.host.replace(/^www\./, "") + x.pathname).replace(/\/+$/, ""); } catch { return u; } };
export function recordsOf(url: string, home = AIDE_HOME()): TabEntry["record"] {
  const out: TabEntry["record"] = {};
  try { const f = join(P.applicationsDir(), `${keyOf(url)}.json`); if (existsSync(f)) out.application = f; } catch {}
  try {
    const f = process.env.AIDE_LOG_DIR ? join(process.env.AIDE_LOG_DIR, "apply-fill.jsonl") : join(home, "logs", "apply-fill.jsonl");
    if (existsSync(f) && readFileSync(f, "utf8").split("\n").some((l) => l.includes('"url"') && l.includes(bare(url)))) out.runLog = f;
  } catch {}
  return out;
}

export type Deps = { home?: string; probe?: Probe; hands?: () => hand.Hand[]; alive?: (n: string) => boolean; claim?: (n: string) => unknown; tasks?: () => { hand: string; task?: string }[] };

/** Whether this hand's tab is an application form: it was an application's hand from the start (kind is not browse), or the tab has filled fields */
export async function isApplication(h: hand.Hand, probe: Probe = probeTab): Promise<{ app: boolean; filled: number; url: string; title: string }> {
  if (h.kind !== "browse") return { app: true, filled: 0, url: h.url, title: h.title };
  const p = await probe(h.name);
  return { app: !!p && p.n >= FILLED_MIN, filled: p?.n ?? 0, url: p?.url || h.url, title: p?.title || h.title };
}

/** Right before shutdown: writes down each live hand, and turns a browse hand that looks like an application form into the application's hand. Returns the lines written. */
export async function saveTabs(d: Deps = {}): Promise<TabEntry[]> {
  const home = d.home ?? AIDE_HOME(), alive = d.alive ?? hand.handAlive, probe = d.probe ?? probeTab, tasks = d.tasks?.() ?? [];
  const rows: TabEntry[] = [];
  for (const h of (d.hands ?? hand.hands)()) {
    if (!alive(h.name)) continue;
    const a = await isApplication(h, probe), task = tasks.find((t) => t.hand === h.name)?.task;
    if (a.app && h.kind === "browse") (d.claim ?? hand.claimBrowse)(h.name);
    rows.push({ hand: h.name, ...(task ? { task } : {}), url: a.url, title: a.title, where: h.where ?? "?",
      kind: a.app ? "application" : "page", filled: a.filled, record: recordsOf(a.url, home) });
  }
  mkdirSync(join(home, "work", "restart"), { recursive: true });
  writeFileSync(TABS_FILE(home), JSON.stringify({ at: new Date().toISOString(), tabs: rows }, null, 1));
  return rows;
}

/** After startup: if a recorded application tab is alive, reconnects it as is; if not, checks the record and notes whether it can be filled again */
export function recoverTabs(d: Deps = {}): { kept: TabEntry[]; gone: Gone[]; lines: string[] } {
  const home = d.home ?? AIDE_HOME(), alive = d.alive ?? hand.handAlive;
  let saved: any; try { saved = JSON.parse(readFileSync(TABS_FILE(home), "utf8")); } catch { return { kept: [], gone: [], lines: [] }; }
  const kept: TabEntry[] = [], gone: Gone[] = [], lines: string[] = [];
  for (const e of (saved.tabs ?? []) as TabEntry[]) {
    if (e.kind !== "application") continue;
    const here = (d.hands ?? hand.hands)().some((h) => h.name === e.hand && h.kind !== "browse");
    if (here && alive(e.hand)) { kept.push(e); lines.push(`  (after restart: application tab ${e.hand} carried over as is · ${e.title.slice(0, 40)})`); continue; }
    const has = !!(e.record?.application || e.record?.runLog), web = /^https?:\/\//.test(e.url) && !/\/\/(localhost|127\.0\.0\.1)[:/]/.test(e.url);
    const canRefill = has && web;
    gone.push({ hand: e.hand, task: e.task, url: e.url, title: e.title, canRefill,
      why: canRefill ? `${L("채운 값 기록이 있어 칸 값은 다시 채울 수 있어요.", "The values are on record, so the fields can be filled again.")} ${LIMITS}` : web ? L("채운 값 기록이 없어 처음부터 채워야 해요", "No record of the values: it has to be filled from the start") : L("열어 둔 주소를 알 수 없어요", "The open address is not known") });
    lines.push(`  (after restart: application tab ${e.hand} is gone · ${e.title.slice(0, 40)} · ${canRefill ? "can be filled again from the record" : "no record"})`);
  }
  try { writeFileSync(TABS_FILE(home), JSON.stringify({ ...saved, after: { at: new Date().toISOString(), kept: kept.map((k) => k.hand), gone } }, null, 1)); } catch {}
  return { kept, gone, lines };
}
