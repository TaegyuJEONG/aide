// 걸리는 시간, 에이전트 기준 (2026-12-09, 이유: 예상 시간은 사람이 아니라 에이전트 기준으로 말한다).
// 에이전트가 미리 말한 시간은 실제보다 길고 몇 배씩 빗나간다(AgentTime, 2026-10). 고치는 법은 지난 실제 시간을 보여 주는 것과
// 지금까지 걸린 시간을 넣어 주는 것(Monperrus, 2026-09). 그래서 숫자는 모델이 아니라 기록에서 온다.
//
// 읽는 것 (쓰지 않음): AIDE_HOME/tasks.jsonl의 끝 줄(status done, ms, 끊김 없음), AIDE_HOME/work/board/notes.jsonl의 계획(고칠 파일 수).
// 쓰는 것: AIDE_HOME/work/elapsed/<역할 id> (지금까지 걸린 시간을 마지막으로 알린 때, --elapsed 훅만).
// 계산은 읽을 때마다 한다 (1천 줄에 수십 ms). 주마다 따로 돌릴 것이 없다.
//
//   node durations.mjs line [--role coder]   역할별 한 줄 ("기록 기준 코더 일 N번: 보통 M분, 열에 아홉은 K분 안 (가장 길었던 건 L분)")
//   node durations.mjs ratio                 역할이 말한 예상 ÷ 실제 (목표: 가운데 값이 2배 안)
//   node durations.mjs --elapsed             역할의 도구 뒤 훅 (stopguard.ts): 맡은 지 5분마다 한 번 "지금까지 N분"
import { startedDirectly } from "./is-main.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { L } from "../lang.mjs";

export const SCRIPT = fileURLToPath(import.meta.url);
export const aideHome = (env = process.env) => resolve(String(env.AIDE_HOME || join(homedir(), ".aide")).replace(/^~(?=\/|$)/, homedir()));
const MIN = 60_000;
/** 크기(작은/중간/큰)는 한 칸에 이만큼 쌓여야 보인다. 모자라면 역할 한 줄만. */
export const SIZE_MIN = 8;
/** 지금까지 걸린 시간을 알리는 간격 (훅의 셸 검사 find -mmin과 같은 값) */
export const TELL_MIN = 5;

/** "aide:coder", "Coder", "Application Writer", "application-writer" → 같은 열쇠 */
export const roleKey = (s) => String(s ?? "").split(":").pop().toLowerCase().replace(/[^a-z0-9가-힣]/g, "");
const KO = { coder: "코더", designer: "디자이너", pm: "PM", careercoach: "커리어 코치", applicationwriter: "지원서 작성", tutor: "튜터", aide: "에이드", opus: "Opus" };
export const roleLabel = (role) => KO[roleKey(role)] ?? String(role ?? "");

/** 고칠 파일 수 → 크기 */
export const sizeOf = (n) => (n <= 2 ? "small" : n <= 5 ? "medium" : "large");
const SIZE_KO = { small: "작은 일(파일 2개 이하)", medium: "중간 일(3~5개)", large: "큰 일(6개 이상)" };

function jsonl(f) {
  const out = [];
  if (!existsSync(f)) return out;
  for (const l of readFileSync(f, "utf8").split("\n")) { if (!l.trim()) continue; try { const d = JSON.parse(l); if (d) out.push(d); } catch {} }
  return out;
}

/** 끝난 실행 하나 = 한 표본. 이어 부른 일(같은 id, 다시 running)은 실행마다 따로 센다. 끊긴 것, 실패, 시간 없는 것은 뺀다. */
export function runs(h) {
  const plans = new Map();
  for (const n of jsonl(join(h, "work", "board", "notes.jsonl"))) if (n.kind === "plan" && n.task) plans.set(n.task, Array.isArray(n.files) ? n.files.length : 0);
  const seen = new Set(), out = [];
  for (const t of jsonl(join(h, "tasks.jsonl"))) {
    if (t.status !== "done" || t.cut || !(Number(t.ms) > 0) || !t.role) continue;
    const k = `${t.id}|${t.ms}`; if (seen.has(k)) continue; seen.add(k); // 답 기록처럼 같은 끝을 다시 적은 줄
    out.push({ id: t.id, role: t.role, ms: Number(t.ms), at: t.at, ...(plans.has(t.id) ? { files: plans.get(t.id) } : {}), ...(Number(t.estimate_ms) > 0 ? { estimate_ms: Number(t.estimate_ms) } : {}) });
  }
  return out;
}

/** 정렬된 값의 p 분위 (가장 가까운 순위) */
const q = (xs, p) => xs[Math.min(xs.length - 1, Math.max(0, Math.ceil(p * xs.length) - 1))];
export function dist(ms) {
  const xs = [...ms].sort((a, b) => a - b);
  return xs.length ? { n: xs.length, p50: q(xs, 0.5), p75: q(xs, 0.75), p90: q(xs, 0.9), max: xs[xs.length - 1] } : null;
}

/** 역할마다 분포, 크기 칸은 SIZE_MIN 넘은 것만 */
export function stats(h, o = {}) {
  const all = o.runs ?? runs(h), by = new Map();
  for (const r of all) { const k = roleKey(r.role); if (!by.has(k)) by.set(k, { role: r.role, ms: [], sizes: { small: [], medium: [], large: [] } }); const b = by.get(k); b.ms.push(r.ms); if (r.files != null) b.sizes[sizeOf(r.files)].push(r.ms); }
  const out = {};
  for (const [k, b] of by) {
    const sizes = {};
    for (const [s, ms] of Object.entries(b.sizes)) if (ms.length >= (o.sizeMin ?? SIZE_MIN)) sizes[s] = dist(ms);
    out[k] = { role: b.role, ...dist(b.ms), sizes };
  }
  return out;
}

/** 분 글: 1분 안, 4분, 1시간 5분 */
export function mins(ms) {
  if (ms < MIN) return L("1분 안", "under 1 min");
  const m = Math.round(ms / MIN);
  return m < 60 ? L(`${m}분`, `${m} min`) : L(`${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}`, `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`);
}
const within = (ms) => (ms < MIN ? L("1분 안", "under 1 min") : L(`${mins(ms)} 안`, `within ${mins(ms)}`));

/** 읽기 쉬운 한 줄. 기록이 없으면 "" */
export function line(role, st) {
  const s = st?.[roleKey(role)];
  if (!s?.n) return "";
  // 넷 중 셋(p75)은 stats에만 둔다: 한 줄은 짧게
  const head = `기록 기준 ${roleLabel(s.role)} 일 ${s.n}번: 보통 ${mins(s.p50)}, 열에 아홉은 ${within(s.p90)}${s.max > s.p90 ? ` (가장 길었던 건 ${mins(s.max)})` : ""}`;
  const sz = Object.entries(s.sizes ?? {}).map(([k, d]) => `${SIZE_KO[k]} 보통 ${mins(d.p50)}·열에 아홉 ${within(d.p90)}`);
  return sz.length ? `${head}. 고칠 파일 수로 나누면 ${sz.join(", ")}` : head;
}

/** 역할 지시에 붙는 덩이 (background.mjs). 기록이 없으면 "" */
export function promptBlock(h, role, o = {}) {
  const l = line(role, o.stats ?? stats(h));
  if (!l) return "";
  return [
    "[걸리는 시간: 코드가 맡긴 일 기록에서 방금 셈. 사람이 일하던 시절 기준이 아니라 에이전트가 실제로 돈 시간]",
    `- ${l}.`,
    "일을 시작하는 첫 말에 이 기록을 보고 '예상 N분' 한 줄을 적어 (끝 기록에 남아 실제와 견줘). 검토·로그인·기다림처럼 사람이 할 일은 따로 말해.",
    "",
  ].join("\n");
}

// ── 단계 하나에 걸리는 시간 (steps.mjs) ────────────────────────────────────────────────────────
/** 그 역할의 끝난 단계가 SIZE_MIN개 넘으면 그 가운데 값, 모자라면 일 전체의 가운데 값 ÷ 단계 수. 기록이 없으면 0.
 *  숫자는 모두 기록에서 온다 (모델이 말한 예상은 쓰지 않는다). */
export function stepEstimate(h, role, total) {
  const k = roleKey(role);
  const done = jsonl(join(h, "work", "board", "notes.jsonl")).filter((n) => n.kind === "step" && n.state === "done" && Number(n.ms) > 0 && roleKey(n.role) === k).map((n) => Number(n.ms));
  if (done.length >= SIZE_MIN) return dist(done).p50;
  const s = stats(h)[k];
  return s?.n && total > 0 ? Math.round(s.p50 / total) : 0;
}

// ── 역할이 말한 예상 ───────────────────────────────────────────────────────────────────────────
const EST_RX = /예상\s*(?:시간)?\s*[:：]?\s*(?:약|대략)?\s*(\d+(?:\.\d+)?)\s*(?:[~〜-]\s*(\d+(?:\.\d+)?)\s*)?(초|분|시간)/;
const UNIT = { 초: 1000, 분: MIN, 시간: 60 * MIN };
/** 글 하나에서 예상 시간 (범위면 가운데) 또는 null */
export function estimateOf(text) {
  const m = EST_RX.exec(String(text ?? ""));
  if (!m) return null;
  const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
  return Math.round(((a + b) / 2) * UNIT[m[3]]);
}
/** 역할 대화 파일에서 이번 실행(since 뒤)의 첫 예상. 실행마다 첫 말에 적는다. */
export function estimateIn(sessionFile, since = 0) {
  try {
    for (const raw of readFileSync(sessionFile, "utf8").split("\n")) {
      if (!raw.includes('"type":"assistant"') || !raw.includes("예상")) continue;
      let d; try { d = JSON.parse(raw); } catch { continue; }
      if (since && Date.parse(d.timestamp ?? "") < since) continue;
      for (const c of Array.isArray(d?.message?.content) ? d.message.content : []) {
        if (c?.type !== "text") continue;
        const e = estimateOf(c.text); if (e) return e;
      }
    }
  } catch {}
  return null;
}

/** 예상 ÷ 실제. 목표: 가운데 값이 0.5~2 (두 배 안) */
export function ratios(h, o = {}) {
  const rs = (o.runs ?? runs(h)).filter((r) => r.estimate_ms).map((r) => r.estimate_ms / r.ms).sort((a, b) => a - b);
  if (!rs.length) return { n: 0 };
  const median = q(rs, 0.5);
  return { n: rs.length, median: Math.round(median * 100) / 100, within2x: Math.round((rs.filter((r) => r >= 0.5 && r <= 2).length / rs.length) * 100) / 100, ok: median >= 0.5 && median <= 2 };
}
export function ratioLine(r) {
  if (!r.n) return "예상을 적은 끝 기록이 아직 없어요.";
  const how = r.median >= 1 ? `실제보다 ${r.median}배 길게` : `실제의 ${r.median}배로 짧게`;
  return `예상을 적은 일 ${r.n}번: 가운데 값은 ${how} 잡았고, 두 배 안에 든 건 ${Math.round(r.within2x * 100)}%. 목표(가운데 값 두 배 안) ${r.ok ? "맞음" : "못 미침"}.`;
}

/** 끝 보고 아래 한 줄 (main.ts): 걸린 시간, 예상, 기록 */
export function endLine(role, ms, estimate, st) {
  const l = line(role, st);
  return [L(`걸린 시간 ${mins(ms)}`, `Took ${mins(ms)}`), estimate ? L(`예상 ${mins(estimate)}`, `estimated ${mins(estimate)}`) : "", l].filter(Boolean).join(" · ");
}

// ── 지금까지 걸린 시간 (역할의 도구 뒤 훅) ─────────────────────────────────────────────────────────
/** 이 실행의 시작과 역할: 맡긴 일 기록에서 이 id의 마지막 running 줄 */
export function startOf(h, id) {
  let at = 0, role = "";
  for (const t of jsonl(join(h, "tasks.jsonl"))) if (t.id === id && t.status === "running") { at = Date.parse(t.at) || at; role = t.role || role; }
  return { at, role };
}
/** 훅의 답: TELL_MIN 넘었으면 지금까지 걸린 시간과 그 역할의 기록 한 줄. 아니면 null. 알린 때를 적어 셸 검사가 5분 동안 node를 안 띄운다. */
export function elapsedDecide(input, o = {}) {
  const id = String(input?.agent_id ?? "").replace(/[^A-Za-z0-9_-]/g, "");
  if (!id) return null;
  const h = o.home ?? aideHome(), now = o.now ?? Date.now();
  const dir = join(h, "work", "elapsed"), f = join(dir, id);
  let seen = null; try { seen = JSON.parse(readFileSync(f, "utf8")); } catch {}
  const rec = startOf(h, id), start = rec.at || seen?.start || now;
  mkdirSync(dir, { recursive: true });
  writeFileSync(f, JSON.stringify({ start, told: now }));
  const ms = now - start;
  if (ms < TELL_MIN * MIN) return null;
  const st = o.stats ?? stats(h), role = rec.role || String(input?.agent_type ?? "");
  const l = role ? line(role, st) : "";
  return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `[걸린 시간] 이 일을 맡은 지 ${mins(ms)} 지났어.${l ? ` ${l}.` : ""}` } };
}

/** 셸 검사: 역할 안(agent_id)이고 TELL_MIN 안에 알린 적이 없을 때만 node를 띄운다 */
export function elapsedCommand(node = process.execPath) {
  return `i=$(cat); case "$i" in *'"agent_id"'*) ;; *) exit 0 ;; esac; id=$(printf '%s' "$i" | sed -n 's/.*"agent_id" *: *"\\([A-Za-z0-9_-]*\\)".*/\\1/p' | head -n 1); [ -n "$id" ] || exit 0; f="\${AIDE_HOME:-$HOME/.aide}/work/elapsed/$id"; [ -e "$f" ] && [ -n "$(find "$f" -mmin -${TELL_MIN})" ] && exit 0; printf '%s' "$i" | exec "${node}" "${SCRIPT}" --elapsed`;
}

if (startedDirectly(import.meta.url)) {
  const a = process.argv.slice(2);
  try {
    if (a[0] === "--elapsed") {
      const out = elapsedDecide(JSON.parse(readFileSync(0, "utf8") || "{}"));
      if (out) process.stdout.write(JSON.stringify(out));
    } else if (a[0] === "ratio") {
      console.log(ratioLine(ratios(aideHome())));
    } else {
      const st = stats(aideHome()), i = a.indexOf("--role");
      const roles = i >= 0 ? [a[i + 1]] : Object.values(st).sort((x, y) => y.n - x.n).map((s) => s.role);
      for (const r of roles) { const l = line(r, st); console.log(l || `${roleLabel(r)}: 기록 없음`); }
    }
  } catch {}
}
