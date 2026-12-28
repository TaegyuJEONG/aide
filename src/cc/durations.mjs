// Time taken, measured by the agent's standard (2026-12-09, reason: estimated time is stated for the agent, not for a person).
// The time an agent states in advance is longer than the real one and misses by several times (AgentTime, 2026-10). The fix is to show past actual times and
// to feed in the time taken so far (Monperrus, 2026-09). So the numbers come from records, not from the model.
//
// Reads (does not write): the last lines of AIDE_HOME/tasks.jsonl (status done, ms, not cut off), the plan (number of files to change) in AIDE_HOME/work/board/notes.jsonl.
// Writes: AIDE_HOME/work/elapsed/<role id> (when the time taken so far was last told, --elapsed hook only).
// The calculation is done on every read (tens of ms for 1,000 lines). Nothing needs to run separately each week.
//
//   node durations.mjs line [--role coder]   one line per role ("기록 기준 코더 일 N번: 보통 M분, 열에 아홉은 K분 안 (가장 길었던 건 L분)", meaning "from records, N coder jobs: usually M min, nine in ten within K min (the longest was L min)")
//   node durations.mjs ratio                 the role's stated estimate ÷ actual (goal: median within 2x)
//   node durations.mjs --elapsed             the role's post-tool hook (stopguard.ts): "N min so far" once every 5 minutes since it took the job
import { startedDirectly } from "./is-main.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { L } from "../lang.mjs";

export const SCRIPT = fileURLToPath(import.meta.url);
export const aideHome = (env = process.env) => resolve(String(env.AIDE_HOME || join(homedir(), ".aide")).replace(/^~(?=\/|$)/, homedir()));
const MIN = 60_000;
/** A size (small/medium/large) shows only once one cell has collected this many. If short, only the one line for the role. */
export const SIZE_MIN = 8;
/** Interval for telling the time taken so far (same value as find -mmin in the hook's shell check) */
export const TELL_MIN = 5;

/** "aide:coder", "Coder", "Application Writer", "application-writer" → the same key */
export const roleKey = (s) => String(s ?? "").split(":").pop().toLowerCase().replace(/[^a-z0-9가-힣]/g, "");
const KO = { coder: "코더", designer: "디자이너", pm: "PM", careercoach: "커리어 코치", applicationwriter: "지원서 작성", tutor: "튜터", aide: "에이드", opus: "Opus" };
export const roleLabel = (role) => KO[roleKey(role)] ?? String(role ?? "");

/** Number of files to change → size */
export const sizeOf = (n) => (n <= 2 ? "small" : n <= 5 ? "medium" : "large");
const SIZE_KO = { small: "small task (2 files or fewer)", medium: "medium task (3-5 files)", large: "large task (6 or more files)" };

function jsonl(f) {
  const out = [];
  if (!existsSync(f)) return out;
  for (const l of readFileSync(f, "utf8").split("\n")) { if (!l.trim()) continue; try { const d = JSON.parse(l); if (d) out.push(d); } catch {} }
  return out;
}

/** One finished run = one sample. A job called again (same id, running again) is counted separately per run. Cut-off ones, failures, and ones with no time are left out. */
export function runs(h) {
  const plans = new Map();
  for (const n of jsonl(join(h, "work", "board", "notes.jsonl"))) if (n.kind === "plan" && n.task) plans.set(n.task, Array.isArray(n.files) ? n.files.length : 0);
  const seen = new Set(), out = [];
  for (const t of jsonl(join(h, "tasks.jsonl"))) {
    if (t.status !== "done" || t.cut || !(Number(t.ms) > 0) || !t.role) continue;
    const k = `${t.id}|${t.ms}`; if (seen.has(k)) continue; seen.add(k); // a line that wrote the same ending again, like an answer record
    out.push({ id: t.id, role: t.role, ms: Number(t.ms), at: t.at, ...(plans.has(t.id) ? { files: plans.get(t.id) } : {}), ...(Number(t.estimate_ms) > 0 ? { estimate_ms: Number(t.estimate_ms) } : {}) });
  }
  return out;
}

/** The p quantile of sorted values (nearest rank) */
const q = (xs, p) => xs[Math.min(xs.length - 1, Math.max(0, Math.ceil(p * xs.length) - 1))];
export function dist(ms) {
  const xs = [...ms].sort((a, b) => a - b);
  return xs.length ? { n: xs.length, p50: q(xs, 0.5), p75: q(xs, 0.75), p90: q(xs, 0.9), max: xs[xs.length - 1] } : null;
}

/** Distribution per role; size cells only for those over SIZE_MIN */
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

/** Minutes text: under 1 minute, 4 minutes, 1 hour 5 minutes */
export function mins(ms) {
  if (ms < MIN) return L("1분 안", "under 1 min");
  const m = Math.round(ms / MIN);
  return m < 60 ? L(`${m}분`, `${m} min`) : L(`${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}`, `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`);
}
const within = (ms) => (ms < MIN ? L("1분 안", "under 1 min") : L(`${mins(ms)} 안`, `within ${mins(ms)}`));

/** One easy-to-read line. "" if there are no records */
export function line(role, st) {
  const s = st?.[roleKey(role)];
  if (!s?.n) return "";
  // three in four (p75) stays only in stats: keep the one line short
  const head = `Based on records, ${roleLabel(s.role)} tasks (count: ${s.n}): typically ${mins(s.p50)}, nine out of ten ${within(s.p90)}${s.max > s.p90 ? ` (the longest took ${mins(s.max)})` : ""}`;
  const sz = Object.entries(s.sizes ?? {}).map(([k, d]) => `${SIZE_KO[k]} typically ${mins(d.p50)} · nine out of ten ${within(d.p90)}`);
  return sz.length ? `${head}. By number of files to change: ${sz.join(", ")}` : head;
}

/** The block attached to the role's instructions (background.mjs). "" if there are no records */
export function promptBlock(h, role, o = {}) {
  const l = line(role, o.stats ?? stats(h));
  if (!l) return "";
  return [
    "[Time taken: just counted by code from the records of delegated tasks. This is the time agents actually ran, not a standard from when people did the work]",
    `- ${l}.`,
    "In your first message when you start the work, check this record and write one line, 'expected N min' (it stays in the finish record and is compared with the actual time). Mention separately anything a person has to do, such as review, login or waiting.",
    "",
  ].join("\n");
}

// ── Time one step takes (steps.mjs) ────────────────────────────────────────────────────────
/** If that role has more than SIZE_MIN finished steps, their median; if short, the median of whole jobs ÷ number of steps. 0 if there are no records.
 *  All numbers come from records (estimates stated by the model are not used). */
export function stepEstimate(h, role, total) {
  const k = roleKey(role);
  const done = jsonl(join(h, "work", "board", "notes.jsonl")).filter((n) => n.kind === "step" && n.state === "done" && Number(n.ms) > 0 && roleKey(n.role) === k).map((n) => Number(n.ms));
  if (done.length >= SIZE_MIN) return dist(done).p50;
  const s = stats(h)[k];
  return s?.n && total > 0 ? Math.round(s.p50 / total) : 0;
}

// ── Estimates the role stated ───────────────────────────────────────────────────────────────────────────
const EST_RX = /예상\s*(?:시간)?\s*[:：]?\s*(?:약|대략)?\s*(\d+(?:\.\d+)?)\s*(?:[~〜-]\s*(\d+(?:\.\d+)?)\s*)?(초|분|시간)/;
const UNIT = { 초: 1000, 분: MIN, 시간: 60 * MIN };
/** The estimated time from one piece of text (the middle if it is a range), or null */
export function estimateOf(text) {
  const m = EST_RX.exec(String(text ?? ""));
  if (!m) return null;
  const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
  return Math.round(((a + b) / 2) * UNIT[m[3]]);
}
/** The first estimate of this run (after since) in the role's conversation file. It is written in the first message of each run. */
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

/** Estimate ÷ actual. Goal: median between 0.5 and 2 (within two times) */
export function ratios(h, o = {}) {
  const rs = (o.runs ?? runs(h)).filter((r) => r.estimate_ms).map((r) => r.estimate_ms / r.ms).sort((a, b) => a - b);
  if (!rs.length) return { n: 0 };
  const median = q(rs, 0.5);
  return { n: rs.length, median: Math.round(median * 100) / 100, within2x: Math.round((rs.filter((r) => r >= 0.5 && r <= 2).length / rs.length) * 100) / 100, ok: median >= 0.5 && median <= 2 };
}
export function ratioLine(r) {
  if (!r.n) return "There are no finished records with an estimate yet.";
  const how = r.median >= 1 ? `${r.median}x longer than the actual time` : `short, at ${r.median}x the actual time`;
  return `Tasks with an estimate: ${r.n}. The median estimate was ${how}, and ${Math.round(r.within2x * 100)}% were within a factor of two. Goal (median within a factor of two): ${r.ok ? "met" : "not met"}.`;
}

/** One line under the final report (main.ts): time taken, estimate, records */
export function endLine(role, ms, estimate, st) {
  const l = line(role, st);
  return [L(`걸린 시간 ${mins(ms)}`, `Took ${mins(ms)}`), estimate ? L(`예상 ${mins(estimate)}`, `estimated ${mins(estimate)}`) : "", l].filter(Boolean).join(" · ");
}

// ── Time taken so far (the role's post-tool hook) ─────────────────────────────────────────────────────────
/** Start and role of this run: the last running line for this id in the record of assigned jobs */
export function startOf(h, id) {
  let at = 0, role = "";
  for (const t of jsonl(join(h, "tasks.jsonl"))) if (t.id === id && t.status === "running") { at = Date.parse(t.at) || at; role = t.role || role; }
  return { at, role };
}
/** The hook's answer: if past TELL_MIN, the time taken so far and the role's one-line record. Otherwise null. Writes down when it told, so the shell check does not start node for 5 minutes. */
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
  return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `[Elapsed time] ${mins(ms)} have passed since you were given this task.${l ? ` ${l}.` : ""}` } };
}

/** Shell check: starts node only when inside a role (agent_id) and nothing was told within TELL_MIN */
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
      for (const r of roles) { const l = line(r, st); console.log(l || `${roleLabel(r)}: no records`); }
    }
  } catch {}
}
