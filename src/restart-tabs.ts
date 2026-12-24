// 다시 켜도 지원서 탭이 그대로 (2026-12-09, 이유: 다시 켜도 하던 일에 영향이 없어야 한다).
// 탭 내용을 통째로 저장하지 않고 경로만 적는다: 일마다 어느 탭(손 이름, 주소)이고 채운 값 기록이 어디 있는지를 한 파일에
// (<AIDE_HOME>/work/restart/tabs.json). 스냅샷을 쌓는 곳은 브라우저가 아니라 에이드 쪽 파일이다.
//  1. 끄기 직전 saveTabs: 살아 있는 손마다 한 줄을 적고, 지원서로 보이는 browse 손은 지원서의 손으로 바꾼다(claimBrowse).
//  2. 켜질 때 closeStale(cc/browse.ts)이 잠깐 열어 본 페이지 탭만 닫는다: 지원서 탭(채운 칸이 있는 탭)은 닫지 않는다.
//  3. 켜진 뒤 recoverTabs: 탭이 살아 있으면 그대로 잇고, 없으면 기록을 보고 다시 채울 수 있는지 적는다.
// 담지 못하는 것: 올린 파일(이력서 등)이 서버에 들어간 상태, 로그인, 지원 사이트의 서버 쪽 진행 단계. 탭이 사라지면 이 셋은
// 새로 해야 한다(다시 채우기는 칸 값만 되살린다).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";
import * as P from "./aide-paths.js";
import * as hand from "./v2/ab.js";
import { L } from "./lang.mjs";

export const TABS_FILE = (home = AIDE_HOME()) => join(home, "work", "restart", "tabs.json");
/** 채운 칸이 이만큼 있는 탭은 지원서다 (검색창 하나 채운 페이지는 아니다) */
export const FILLED_MIN = 3;
export const LIMITS = L("올린 파일, 로그인, 사이트 서버의 진행 단계는 다시 채워도 돌아오지 않아요", "uploaded files, sign-ins and the site's own progress do not come back when refilled");

export type TabEntry = {
  hand: string; task?: string; url: string; title: string; where: string;
  /** application: 지원서 탭(닫지 않음). page: 잠깐 열어 본 페이지(켜질 때 닫음) */
  kind: "application" | "page"; filled: number;
  /** 채운 값 기록의 자리 (내용은 담지 않는다) */
  record: { runLog?: string; application?: string };
};
export type Gone = { hand: string; task?: string; url: string; title: string; canRefill: boolean; why: string };

/** 탭에서 읽기만 하는 식: 보이는 입력 칸 중 값이 든 것 (검색칸·비밀번호 제외) */
export const FILLED_JS = `/*aide:read*/(() => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
  const n = [...document.querySelectorAll('input, textarea, select')].filter((e) => vis(e) && !/^(hidden|password|search|submit|button|checkbox|radio|file)$/i.test(e.type || '') && e.getAttribute('role') !== 'searchbox' && String(e.value || '').trim()).length;
  return JSON.stringify({ n, url: location.href.slice(0, 400), title: document.title.slice(0, 160) }); })()`;

export type Probe = (name: string) => Promise<{ n: number; url: string; title: string } | null>;
export const probeTab: Probe = async (name) => {
  const r = await hand.handAb(name, ["eval", FILLED_JS], 15_000).catch(() => null);
  if (!r || r.code !== 0) return null;
  try { let v: any = JSON.parse(r.out.trim()); if (typeof v === "string") v = JSON.parse(v); return Number.isFinite(v?.n) ? v : null; } catch { return null; }
};

/** 채운 값 기록의 자리: 지원서 JSON(applications/<키>.json)과 채움 기록(logs/apply-fill.jsonl)에 이 주소가 있는지 */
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

/** 이 손의 탭이 지원서인가: 처음부터 지원서의 손이거나(kind가 browse가 아님), 채운 칸이 있는 탭 */
export async function isApplication(h: hand.Hand, probe: Probe = probeTab): Promise<{ app: boolean; filled: number; url: string; title: string }> {
  if (h.kind !== "browse") return { app: true, filled: 0, url: h.url, title: h.title };
  const p = await probe(h.name);
  return { app: !!p && p.n >= FILLED_MIN, filled: p?.n ?? 0, url: p?.url || h.url, title: p?.title || h.title };
}

/** 끄기 직전: 살아 있는 손마다 적고, 지원서로 보이는 browse 손은 지원서의 손으로 바꾼다. 적은 줄을 돌려준다. */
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

/** 켜진 뒤: 적어 둔 지원서 탭이 살아 있으면 그대로 잇고, 없으면 기록을 보고 다시 채울 수 있는지 적는다 */
export function recoverTabs(d: Deps = {}): { kept: TabEntry[]; gone: Gone[]; lines: string[] } {
  const home = d.home ?? AIDE_HOME(), alive = d.alive ?? hand.handAlive;
  let saved: any; try { saved = JSON.parse(readFileSync(TABS_FILE(home), "utf8")); } catch { return { kept: [], gone: [], lines: [] }; }
  const kept: TabEntry[] = [], gone: Gone[] = [], lines: string[] = [];
  for (const e of (saved.tabs ?? []) as TabEntry[]) {
    if (e.kind !== "application") continue;
    const here = (d.hands ?? hand.hands)().some((h) => h.name === e.hand && h.kind !== "browse");
    if (here && alive(e.hand)) { kept.push(e); lines.push(`  (다시 켜기 뒤: 지원서 탭 ${e.hand} 그대로 이음 · ${e.title.slice(0, 40)})`); continue; }
    const has = !!(e.record?.application || e.record?.runLog), web = /^https?:\/\//.test(e.url) && !/\/\/(localhost|127\.0\.0\.1)[:/]/.test(e.url);
    const canRefill = has && web;
    gone.push({ hand: e.hand, task: e.task, url: e.url, title: e.title, canRefill,
      why: canRefill ? `${L("채운 값 기록이 있어 칸 값은 다시 채울 수 있어요.", "The values are on record, so the fields can be filled again.")} ${LIMITS}` : web ? L("채운 값 기록이 없어 처음부터 채워야 해요", "No record of the values: it has to be filled from the start") : L("열어 둔 주소를 알 수 없어요", "The open address is not known") });
    lines.push(`  (다시 켜기 뒤: 지원서 탭 ${e.hand} 없음 · ${e.title.slice(0, 40)} · ${canRefill ? "기록으로 다시 채울 수 있음" : "기록 없음"})`);
  }
  try { writeFileSync(TABS_FILE(home), JSON.stringify({ ...saved, after: { at: new Date().toISOString(), kept: kept.map((k) => k.hand), gone } }, null, 1)); } catch {}
  return { kept, gone, lines };
}
