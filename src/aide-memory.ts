// 기억 포트 (읽기): 에이드 기억 서랍을 읽는다. 아키텍처 v0.5 3절·7절.
//   AIDE_HOME (기본 ~/.aide) 아래 (나·팩·일지의 자리는 aide-paths.ts):
//     me/me.json         나 · 취향, 루틴, 말버릇
//     today.json         오늘 브리핑 (나중엔 뒷단이 아침에 만들어 둠)
//     projects/<id>/     팩 카드(project.json) + 공통 기억(shared/) + 역할별 기억(roles/<역할>/)
//     scenario.json      아직 역할 세션이 없을 때 대신 쓰는 판단 대사 (데모 전용, 나중에 없어짐)
//     mail.json          답장할 메일 스레드와 답장 글 (지금은 데모 서랍에만. 나중엔 역할 세션이 글을 씀)
//     pace.json          도구 한 줄이 최소한 걸리는 시간(ms) (데모 서랍에만: 진짜 AI가 일하는 속도처럼 보이게. 없으면 0)
// 파일이 없으면 빈 값을 돌려준다. 모르는 건 에이드가 물어보면 된다.
import { appendFileSync, closeSync, openSync, readSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import * as P from "./aide-paths.js";
import { hidden } from "./user-projects.js";

// 서랍 위치: 환경 변수 AIDE_HOME > config/settings.json의 aideHome > ~/.aide. 파일 하나하나의 자리는 aide-paths.ts
export const AIDE_HOME = P.AIDE_HOME;

export type Taste = { name: string; aliases?: string[]; url?: string; query?: string }; // aliases: 한글로 부르는 이름 (예: "로파이")
export type Me = { name?: string; tastes: Taste[]; showTastes?: number };
export type Memory = { id?: string; text: string; role?: string; at?: string; source?: string; from?: { file: string; h: string } }; // id: 줄 번호, 저장할 때 붙는다 (aide-paths.ts). from: Claude Code 지침에서 옮겨 온 줄의 출처 (instr-sources.ts)
export type Pack = {
  id: string;
  name: string;
  aliases: string[];
  summary?: string;
  stats?: { label: string; value: string }[];
  memories: Memory[];
  places?: Record<string, string>; // 이 팩의 일을 하는 곳 (주소, 실행 명령)
  repos?: string[]; // 역할 세션을 여는 저장소 (첫째가 주 저장소, 나머지는 --add-dir)
  roles?: string[];
};
export type BriefItem = { id?: string; pack: string; text: string; source?: string; blocking?: boolean; mock?: boolean; done?: boolean };
export type Today = { title?: string; items: BriefItem[] };

function read<T>(rel: string, fallback: T): T {
  const p = join(AIDE_HOME(), rel);
  if (!existsSync(p)) return fallback;
  try {
    return { ...fallback, ...JSON.parse(readFileSync(p, "utf8")) };
  } catch {
    return fallback;
  }
}

export const me = (): Me => { try { return { tastes: [], ...JSON.parse(readFileSync(P.meFile(), "utf8")) }; } catch { return { tastes: [] }; } };
export const today = (): Today => read<Today>("today.json", { items: [] });
export const scenario = (): Record<string, any> => read<Record<string, any>>("scenario.json", {});

export type Mail = { id?: string; pack?: string; from?: string; subject?: string; thread?: string; reply?: string; say?: { open?: string; drafting?: string; draft?: string; sent?: string } };
export const mail = (): Mail => read<Mail>("mail.json", {});

/** 연출 속도: 이 이름의 일이 최소한 걸리는 시간(ms). 진짜 서랍엔 없어서 0. */
export const pace = (key?: string): number =>
  process.env.AIDE_PACE === "0" || !key ? 0 : Number(read<Record<string, unknown>>("pace.json", {})[key]) || 0; // AIDE_PACE=0: 점검기처럼 연출 속도 끄기

export function pack(id: string): Pack | null {
  const p = P.loadPack(id) as Partial<Pack> | null;
  return p ? { name: id, ...p, aliases: p.aliases ?? [], memories: p.memories ?? [], id: id.toLowerCase() } : null;
}

export function packs(): Pack[] {
  // the user's own project that is switched off now is not there for anyone (src/user-projects.ts); its files stay
  return P.packIds().map((id) => pack(id)).filter((p): p is Pack => !!p && !hidden(p));
}

/** 기억 찾기: 팩(과 역할)의 기억 중 질문 낱말이 많이 겹치는 줄. 출처(서랍)를 함께 돌려준다. */
export function recall(packId: string, opts: { role?: string; query?: string } = {}): (Memory & { drawer: string })[] {
  const p = pack(packId);
  if (!p) return [];
  const words = (opts.query ?? "").toLowerCase().split(/[^a-z0-9가-힣]+/).filter((w) => w.length > 2);
  return p.memories
    .filter((m) => !opts.role || !m.role || m.role.toLowerCase() === opts.role.toLowerCase())
    .map((m) => ({ m, score: words.filter((w) => m.text.toLowerCase().includes(w)).length }))
    .sort((a, b) => b.score - a.score)
    .map(({ m }) => ({ ...m, drawer: [p.name, m.role].filter(Boolean).join(" · ") }));
}

// ── 기억 포트 (쓰기): 남기기 · 찾기 · 정리 · 고치기 (아키텍처 7절). 속은 파일, 나중에 Hindsight 등으로 바꿔 끼운다.

export type LogEntry = { at: string; pack?: string; role?: string; text: string; url?: string; source?: string; kind?: string };
const now = () => new Date().toISOString();
export function writePack(p: Pack) {
  P.savePack(p.id, p);
}

/** 팩 이름이나 별칭으로 찾기 */
export function findPack(name?: string): Pack | null {
  if (!name) return null;
  const n = name.toLowerCase().trim();
  return packs().find((p) => p.id === n || p.name.toLowerCase() === n || p.aliases.some((a) => a.toLowerCase() === n)) ?? null;
}

/** 일지 한 줄: 있었던 일. 원본이 다른 곳에 있으면 url/source로 가리킨다. */
export function log(e: Omit<LogEntry, "at"> & { at?: string }): LogEntry {
  const entry = { at: e.at ?? now(), ...e } as LogEntry;
  const f = P.journal();
  mkdirSync(join(f, ".."), { recursive: true });
  appendFileSync(f, JSON.stringify(entry) + "\n");
  return entry;
}

/** Change lines of the journal in place (same count and order, so #n stays). Others append to the file at any time (another
 *  process too: Command Center's actions), so what arrives while it is rewritten is read from the old file after the rename
 *  and appended to the new one. `change` returns the new line, or null to leave it. Returns how many lines changed. */
function rewriteJournal(change: (line: string) => string | null): number {
  const f = P.journal();
  if (!existsSync(f)) return 0;
  const fd = openSync(f, "r");
  try {
    const all = readFileSync(fd);
    const cut = all.lastIndexOf(10) + 1; // a line still being written is left to the tail
    let n = 0;
    const out = all.subarray(0, cut).toString("utf8").split("\n").map((l) => {
      let to: string | null = null;
      try { to = l ? change(l) : null; } catch {} // a broken line stays as it is
      if (to === null) return l;
      n++;
      return to;
    });
    if (!n) return 0;
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, out.join("\n"));
    renameSync(tmp, f);
    // a writer that opened the old file just before the rename may not have written yet: give it a moment before reading
    // the tail (without it 1 line in 6000 was lost under four writers, scripts/stress-journal.mts)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    const rest: Buffer[] = [], chunk = Buffer.alloc(65536);
    for (let at = cut, got = 0; (got = readSync(fd, chunk, 0, chunk.length, at)) > 0; at += got) rest.push(Buffer.from(chunk.subarray(0, got)));
    if (rest.length) appendFileSync(f, Buffer.concat(rest));
    return n;
  } finally { closeSync(fd); }
}

/** A work session closed: its journal lines point to the kept folder from now on (the open session's own file is deleted when it
 *  is tidied). Lines carry `work` (the session's id); a role's own file (`record`) is inside that folder as a copy. Returns how
 *  many lines changed. */
export function relinkSession(work: string, to: string): number {
  if (!work || !to) return 0;
  return rewriteJournal((l) => {
    if (!l.includes(work)) return null;
    const e = JSON.parse(l);
    if (e.work !== work || e.session === to) return null;
    e.session = to; delete e.record;
    return JSON.stringify(e);
  });
}

/** A role that already has its end line (it was continued) took more requests: they are added to that line. */
export function addRequests(task: string, ids: string[]): number {
  return rewriteJournal((l) => {
    if (!l.includes(task)) return null;
    const e = JSON.parse(l);
    if (e.task !== task || e.kind !== "role-end" || ids.every((i) => e.requests?.includes(i))) return null;
    e.requests = [...new Set([...(e.requests ?? []), ...ids])];
    return JSON.stringify(e);
  });
}

export function readLog(opts: { pack?: string; since?: string; limit?: number } = {}): LogEntry[] {
  const f = P.journal();
  if (!existsSync(f)) return [];
  const out: LogEntry[] = [];
  for (const l of readFileSync(f, "utf8").split("\n")) {
    try {
      const e = JSON.parse(l) as LogEntry;
      if (opts.pack && (e.pack ?? "").toLowerCase() !== opts.pack.toLowerCase()) continue;
      if (opts.since && e.at < opts.since) continue;
      out.push(e);
    } catch {}
  }
  return out.slice(-(opts.limit ?? 200));
}

/** 남기기: 팩(+역할)에 기억 한 줄. 팩이 없으면 만든다. me면 나 서랍. */
export function retain(packName: string, text: string, opts: { role?: string; source?: string } = {}): { drawer: string; memory: Memory } {
  const memory: Memory = { text, at: now().slice(0, 10), ...(opts.role ? { role: opts.role } : {}), ...(opts.source ? { source: opts.source } : {}) };
  let p = findPack(packName);
  if (!p) p = { id: packName.toLowerCase().replace(/[^a-z0-9가-힣]+/g, "-"), name: packName, aliases: [], memories: [] };
  p.memories.push(memory);
  writePack(p);
  return { drawer: [p.name, opts.role].filter(Boolean).join(" · "), memory };
}

/** 찾기: 모든 팩의 기억 + 일지에서 낱말이 겹치는 줄. 최근 것이 먼저. (0토큰, 코드 검색) */
export function search(query: string, opts: { pack?: string; role?: string; limit?: number } = {}) {
  const words = query.toLowerCase().split(/[^a-z0-9가-힣]+/).filter((w) => w.length > 1);
  const score = (t: string) => words.filter((w) => t.toLowerCase().includes(w)).length;
  const mem = packs()
    .filter((p) => !opts.pack || p.id === findPack(opts.pack)?.id)
    .flatMap((p) => p.memories.map((m, i) => ({ kind: "memory" as const, drawer: [p.name, m.role].filter(Boolean).join(" · "), index: i, pack: p.id, ...m })))
    .filter((m) => !opts.role || !m.role || m.role.toLowerCase() === opts.role.toLowerCase());
  const logs = readLog({ pack: opts.pack ? findPack(opts.pack)?.name ?? opts.pack : undefined, limit: 2000 }).map((e) => ({ kind: "log" as const, drawer: "일지", ...e }));
  const all = [...mem, ...logs].map((x) => ({ x, s: score(`${x.text} ${(x as any).source ?? ""} ${(x as any).url ?? ""}`) }));
  const hits = words.length ? all.filter((a) => a.s > 0) : all;
  return hits
    .sort((a, b) => b.s - a.s || String((b.x as any).at ?? "").localeCompare(String((a.x as any).at ?? "")))
    .slice(0, opts.limit ?? 12)
    .map((a) => a.x);
}

/** 고치기: 기억 한 줄 바꾸기(text) 또는 지우기(text=null) */
export function edit(packName: string, index: number, text: string | null): boolean {
  const p = findPack(packName);
  if (!p || !p.memories[index]) return false;
  if (text === null) p.memories.splice(index, 1);
  else {
    // 에이드 쪽에서 고친 줄은 에이드 것: 지침에서 옮겨 온 출처를 떼서 원본이 바뀌어도 덮지 않는다 (15장)
    const rest = { ...p.memories[index] };
    delete (rest as any).from;
    p.memories[index] = { ...rest, text, at: now().slice(0, 10) };
  }
  writePack(p);
  return true;
}

/** 앞단이 늘 들고 있는 작은 목차: 나, 팩 카드 한 줄씩, 최근 일지 */
export function frontContext(): string {
  const m = me() as any;
  const lines = ["[나]", ...(m.name ? [`이름: ${m.name}`] : []), ...((m.notes ?? []) as string[]).map((n) => `- ${n}`)];
  lines.push("[팩] (팩 = 프로젝트 묶음, 역할 = PM/Coder/Designer/Marketer/BD)");
  for (const p of packs()) {
    lines.push(`- ${p.name} (${[p.id, ...p.aliases].join(", ")}): ${p.summary ?? ""}${p.repos?.length ? ` · 저장소 ${p.repos.join(", ")}` : ""}`);
    for (const [k, v] of Object.entries(p.places ?? {})) lines.push(`    ${k}: ${v}`);
    // 팩 공통 기억은 앞단도 안다 (역할에게 넘기기 전에 이미 정해진 걸 다시 묻지 않게)
    for (const m of (p.memories ?? []).filter((m) => !m.role)) lines.push(`    · ${m.text}`);
  }
  const recent = readLog({ limit: 8 });
  if (recent.length) {
    lines.push("[최근 일지]");
    for (const e of recent) lines.push(`- ${e.at.slice(0, 16).replace("T", " ")} ${e.pack ? `[${e.pack}] ` : ""}${e.text}${e.url ? ` → ${e.url}` : ""}`);
  }
  return lines.join("\n");
}
