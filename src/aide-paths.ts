// 에이드 기억 파일의 자리: 모든 경로를 여기 한 곳에서 정한다 (Python 쪽 짝: command-center/aide/aidepaths.py).
// Library/Caches/aide, 번들 id, 서명 이름은 macOS 권한 때문에 그대로 둔다.
//
// ~/.aide (또는 AIDE_HOME) 아래, 2026-12-03부터 프로젝트별로:
//   me/me.json                 나: 이름, 취향, 말버릇
//   me/memories.json           "나" 서랍: 모든 프로젝트가 함께 쓰는 기억
//   me/journal.jsonl           일지: 한 일 한 줄씩 (예전 log.jsonl)
//   me/sessions/               닫힌 작업 세션 (일지의 세션 줄이 가리킨다)
//   projects/<id>/project.json             프로젝트(=팩): 이름, 별칭, 요약, 저장소, 역할, 장소
//   projects/<id>/shared/memories.json     모든 역할이 읽는 기억
//   projects/<id>/roles/<역할>/memories.json  한 역할의 기억 (폴더 이름 = 역할 이름 소문자-대시)
//   projects/jobsearch/shared/profile.json, roles/application-writer/{qa.jsonl, appeal.md}, files/, applications/
//   me/memory-ids.json         기억 줄 번호: 머리말(me, 프로젝트 id, 역할)마다 마지막으로 쓴 번호
//
// 아직 옮기지 않은 서랍(맨 위에 profile.json, packs/*.json, log.jsonl이 있는 옛 모양: 밤 서랍, 시험 서랍)도 그대로 돈다:
// legacy()가 서랍 전체로 한 번 정하고, 옛 모양이면 모든 경로가 옛 자리다.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { settings } from "./settings.js";

export const AIDE_HOME = () =>
  resolve((process.env.AIDE_HOME ?? (settings() as any).aideHome ?? join(homedir(), ".aide")).replace(/^~(?=\/|$)/, homedir()));

export const JOBSEARCH = "jobsearch";
export const WRITER = "Application Writer";
export const roleSlug = (name: string) => String(name ?? "").toLowerCase().replace(/[^a-z0-9가-힣]+/g, "-").replace(/^-+|-+$/g, "") || "role";

const H = () => AIDE_HOME();
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
/** 옮긴 서랍인가: projects/나 me/가 있으면 새 모양 */
export const moved = () => isDir(join(H(), "projects")) || isDir(join(H(), "me"));
/** 아직 옛 모양인 서랍인가: 서랍 전체로 한 번 정한다 (파일마다 따로 정하지 않는다). 옮기지 않았고 맨 위에 옛 파일이 있으면 옛 모양.
 *  빈 새 서랍은 새 모양. */
export const legacy = () => !moved() && ["profile.json", "log.jsonl", "packs", "me.json", "qa.jsonl"].some((n) => existsSync(join(H(), n)));
const orOld = (nu: string, old: string) => (legacy() ? old : nu);

export const meDir = () => join(H(), "me");
export const meFile = () => orOld(join(meDir(), "me.json"), join(H(), "me.json"));
export const meMemories = () => orOld(join(meDir(), "memories.json"), join(H(), "packs", "me.json"));
export const journal = () => orOld(join(meDir(), "journal.jsonl"), join(H(), "log.jsonl"));
export const sessionsDir = () => orOld(join(meDir(), "sessions"), join(H(), "sessions"));
/** 기억의 문(memory-gate.ts): Opus의 판단 기록, 그리고 Opus를 못 불러 아직 안 넣은 말 */
export const gateLog = () => join(meDir(), "memory-gate.jsonl");
export const gateHeld = () => join(meDir(), "memory-held.jsonl");
/** 기억 줄 번호의 마지막 값 (아래 '기억 줄 번호') */
export const memoryIds = () => join(meDir(), "memory-ids.json");
/** Claude Code 지침 옮겨 오기(instr-sources.ts): 지침 파일의 문단 지문, 그리고 사용자가 받거나 버릴 제안 */
export const instrSources = () => join(meDir(), "instr-sources.json");
export const instrProposals = () => join(meDir(), "instr-proposals.json");

export const projectsDir = () => join(H(), "projects");
export const projectDir = (id: string) => join(projectsDir(), id.toLowerCase());
export const sharedDir = (id: string) => join(projectDir(id), "shared");
export const roleDir = (id: string, role: string) => join(projectDir(id), "roles", roleSlug(role));

export const profile = () => orOld(join(sharedDir(JOBSEARCH), "profile.json"), join(H(), "profile.json"));
export const qa = () => orOld(join(roleDir(JOBSEARCH, WRITER), "qa.jsonl"), join(H(), "qa.jsonl"));
export const appeal = () => orOld(join(roleDir(JOBSEARCH, WRITER), "appeal.md"), join(H(), "appeal.md"));
export const filesDir = () => orOld(join(projectDir(JOBSEARCH), "files"), join(H(), "files"));
export const applicationsDir = () => orOld(join(projectDir(JOBSEARCH), "applications"), join(H(), "applications"));

const readJson = <T>(p: string, fallback: T): T => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fallback; } };
const writeJson = (p: string, data: unknown) => {
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p + ".tmp", JSON.stringify(data, null, 2) + "\n");
  renameSync(p + ".tmp", p);
};

// ── 기억 줄 번호 (D39): 줄마다 id "<머리말>-<번호>". 머리말은 나 = me, 프로젝트 공통 = 프로젝트 id, 역할 = 역할 폴더 이름.
//   번호는 머리말마다 하나로 센다(두 프로젝트의 Coder도 함께). 마지막 값은 memory-ids.json에 먼저 적고 줄을 쓴다: 지운 번호도
//   다시 안 나온다. 있는 id는 고치기·옮기기에도 그대로. 파이썬 짝: command-center/aide/aidepaths.py (같은 파일, 같은 잠금)
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** 에이드와 커맨드 센터(다른 프로세스)가 같은 번호를 내지 않게. 10초 넘은 잠금은 죽은 것 */
function locked<T>(run: () => T): T {
  const lock = join(meDir(), "memory-ids.lock");
  mkdirSync(meDir(), { recursive: true });
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, "wx")); break; } catch (e: any) {
      if (e?.code !== "EEXIST" || i > 200) throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { force: true }); } catch {}
      sleep(10);
    }
  }
  try { return run(); } finally { rmSync(lock, { force: true }); }
}
const memoryFiles = (): string[] => {
  const ids = isDir(projectsDir()) ? readdirSync(projectsDir()).sort() : [];
  return [join(meDir(), "memories.json"), ...ids.flatMap((id) => {
    const rd = join(projectDir(id), "roles");
    return [join(sharedDir(id), "memories.json"), ...(isDir(rd) ? readdirSync(rd).sort().map((s) => join(rd, s, "memories.json")) : [])];
  })].filter((f) => existsSync(f));
};
const rowsOf = (data: any): any[] => (Array.isArray(data) ? data : Array.isArray(data?.memories) ? data.memories : []);
const numberOf = (id: unknown, prefix: string) => {
  const s = String(id ?? "");
  return s.startsWith(prefix + "-") && /^\d+$/.test(s.slice(prefix.length + 1)) ? Number(s.slice(prefix.length + 1)) : 0;
};
/** 번호 없는 줄에 번호를 붙인다 (그 객체에 바로). 못 붙이면(마지막 값 파일이 깨짐, 잠금 실패) 그냥 둔다: 다음 쓰기가 붙인다.
 *  기억 쓰기는 번호 때문에 실패하지 않는다. */
function assign(rows: { m: any; prefix: string }[]) {
  const need = rows.filter((r) => !r.m.id);
  if (!need.length) return;
  try {
    locked(() => {
      const f = memoryIds();
      let last: Record<string, number> = {};
      if (existsSync(f)) last = JSON.parse(readFileSync(f, "utf8"));
      // 마지막 값 파일이 없으면 모든 서랍에서 센다
      const seen = existsSync(f) ? rows.map((r) => r.m) : [...rows.map((r) => r.m), ...memoryFiles().flatMap((x) => rowsOf(readJson<any>(x, [])))];
      const given = need.map(({ prefix }) => (last[prefix] = Math.max(Number(last[prefix]) || 0, ...seen.map((m) => numberOf(m?.id, prefix))) + 1));
      writeJson(f, last);
      need.forEach(({ m, prefix }, i) => { m.id = `${prefix}-${given[i]}`; });
    });
  } catch (e: any) {
    console.log(`  (기억 번호를 못 붙임: ${String(e?.message ?? e).slice(0, 120)})`);
  }
}

/** 지금 있는 번호 없는 줄 모두에 번호를 붙인다. 기억 파일만 다시 쓰고, 줄에는 id 칸만 더한다. 붙인 수를 돌려준다.
 *  옛 코드가 남긴 줄도 여기서 붙는다 (역할 카드를 만들 때, scripts/number-memories.mts) */
export function numberAll(): number {
  if (legacy()) return 0;
  const files = memoryFiles().flatMap((path) => {
    const data = readJson<any>(path, null);
    const [kind, id, , slug] = relative(H(), path).split(sep);
    const prefix = kind === "me" ? "me" : slug && slug !== "memories.json" ? slug : id;
    const rows = rowsOf(data).filter((m) => m && typeof m === "object" && !m.id).map((m) => ({ m, prefix }));
    return rows.length ? [{ path, data, rows }] : [];
  });
  const all = files.flatMap((x) => x.rows);
  assign(all);
  for (const x of files) {
    if (!x.rows.some((r) => r.m.id)) continue;
    const first = (m: any) => (m.id ? { id: m.id, ...m } : m);
    writeJson(x.path, Array.isArray(x.data) ? x.data.map(first) : { ...x.data, memories: x.data.memories.map(first) });
  }
  return all.filter((r) => r.m.id).length;
}

/** 팩 셋업 질문의 답 (projects/<id>/setup.json, 2026-12-07 팩 분리 2단계): 사용자가 커맨드 센터 팩 카드에서 고른 내 맥 경로 */
export const setupAnswers = (id: string): Record<string, string> => readJson<any>(join(projectDir(id), "setup.json"), {})?.answers ?? {};
/** 프로필의 files (이력서 경로 등). 셋업 답(경로)이 있으면 그 칸은 셋업 답이 이긴다. 없으면 빈 값 */
export const profileFiles = (): Record<string, string> => {
  const paths = Object.fromEntries(Object.entries(legacy() ? {} : setupAnswers(JOBSEARCH)).filter(([, v]) => typeof v === "string" && /^[~/]/.test(v)));
  return { ...(readJson<any>(profile(), {}).files ?? {}), ...paths };
};

/** 프로젝트 id 전부, 그 뒤에 "me" */
export function packIds(): string[] {
  if (legacy()) {
    const d = join(H(), "packs");
    return isDir(d) ? readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).sort() : [];
  }
  const ids = isDir(projectsDir()) ? readdirSync(projectsDir()).filter((d) => existsSync(join(projectsDir(), d, "project.json"))).sort() : [];
  return existsSync(meMemories()) ? [...ids, "me"] : ids;
}

/** 팩 하나를 예전 한 파일 모양으로 ({name, aliases, roles, memories: [...]}; 역할 기억엔 role이 붙어 있다). 없으면 null */
export function loadPack(id: string): any | null {
  id = id.toLowerCase();
  if (legacy()) {
    const p = readJson<any>(join(H(), "packs", `${id}.json`), null);
    return p && { name: id, aliases: [], ...p, memories: p.memories ?? [] };
  }
  if (id === "me") {
    const m = readJson<any>(meMemories(), null);
    return m && { name: "me", aliases: [], ...m, memories: m.memories ?? [] };
  }
  const meta = readJson<any>(join(projectDir(id), "project.json"), null);
  if (!meta) return null;
  const mems: any[] = [...readJson<any[]>(join(sharedDir(id), "memories.json"), [])];
  const names = new Map<string, string>((meta.roles ?? []).map((r: string) => [roleSlug(r), r]));
  const rd = join(projectDir(id), "roles");
  const slugs = [...names.keys()];
  if (isDir(rd)) for (const s of readdirSync(rd).sort()) if (isDir(join(rd, s)) && !slugs.includes(s)) slugs.push(s);
  for (const s of slugs) for (const m of readJson<any[]>(join(rd, s, "memories.json"), [])) mems.push({ ...m, role: m.role ?? names.get(s) ?? s });
  return { name: id, aliases: [], ...meta, memories: mems };
}

/** 팩을 다시 쓴다: 메타는 project.json, 기억은 shared/와 roles/<역할>/로 나눠서 */
export function savePack(id: string, pack: any) {
  id = id.toLowerCase();
  const { memories = [], id: _drop, ...meta } = pack ?? {};
  if (legacy()) return writeJson(join(H(), "packs", `${id}.json`), { ...meta, memories });
  assign(memories.map((m: any) => ({ m, prefix: id === "me" ? "me" : m.role ? roleSlug(m.role) : id })));
  if (id === "me") return writeJson(join(meDir(), "memories.json"), { ...meta, memories });
  writeJson(join(projectDir(id), "project.json"), meta);
  writeJson(join(sharedDir(id), "memories.json"), memories.filter((m: any) => !m.role));
  const by = new Map<string, any[]>();
  for (const m of memories) if (m.role) by.set(roleSlug(m.role), [...(by.get(roleSlug(m.role)) ?? []), m]);
  const rd = join(projectDir(id), "roles");
  const had = isDir(rd) ? readdirSync(rd).filter((s) => existsSync(join(rd, s, "memories.json"))) : [];
  for (const s of new Set([...by.keys(), ...had])) writeJson(join(rd, s, "memories.json"), by.get(s) ?? []);
}
