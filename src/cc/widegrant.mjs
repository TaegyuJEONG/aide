// The user's yes to a wide search (2026-12-09). widesearch.mjs turns a walk over the whole Mac / home / a folder macOS guards down
// and writes down who was turned down for which folder (pending). The main asks the user (what for, which folder, read only);
// when the user says yes it runs
//   node src/cc/widegrant.mjs allow <folder>
// which writes a grant for THAT folder and THAT asker (the main or one role), good for 10 minutes and 5 walks. A grant is only
// written when the user spoke after the ask (a "heard" line in data/history.jsonl newer than the pending ask), and the hook
// passes a grant only when that same line is still in the history (grant.heardAt): a role that wrote a grant file alone gets
// nothing. A role's own tools may not touch these files or the command (widesearch.mjs, touchesGrant).
// Files: AIDE_HOME/work/wide-ok/pending.json and grants.json. Any error: no grant.
import { startedDirectly } from "./is-main.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const GRANT_MS = 10 * 60_000, GRANT_USES = 5, PENDING_MS = 30 * 60_000;
export const SCRIPT = fileURLToPath(import.meta.url);
const HISTORY = fileURLToPath(new URL("../../data/history.jsonl", import.meta.url));

export const dirOf = (o = {}) => o.dir ?? join(process.env.AIDE_HOME || join(homedir(), ".aide"), "work", "wide-ok");
const read = (f, d) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };
const write = (dir, name, v) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), JSON.stringify(v, null, 1)); };
const inside = (p, scope) => p === scope || p.startsWith(scope === "/" ? "/" : scope + sep);

/** the user's words, newest last (data/history.jsonl "heard" lines) */
export function heardLines(o = {}) {
  try {
    return readFileSync(o.history ?? HISTORY, "utf8").split("\n").filter((l) => l.includes('"heard"'))
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e?.type === "heard" && e.at);
  } catch { return []; }
}

/** a walk was turned down: remember who asked for which folder (the first time stays, so the user's yes comes after it) */
export function noteAsk(root, who, o = {}) {
  const now = o.now ?? Date.now(), dir = dirOf(o);
  const list = read(join(dir, "pending.json"), []).filter((p) => now - p.at < PENDING_MS);
  if (!list.some((p) => p.root === root && p.who === who)) list.push({ root, who, at: now });
  try { write(dir, "pending.json", list); } catch {}
}

/** does a live grant cover this walk? Uses one of its walks. */
export function passes(root, who, o = {}) {
  const now = o.now ?? Date.now(), dir = dirOf(o);
  const grants = read(join(dir, "grants.json"), []);
  if (!grants.length) return false;
  const heard = new Set(heardLines(o).map((e) => e.at));
  const g = grants.find((x) => x.who === who && now < x.exp && x.uses < GRANT_USES && inside(root, x.scope) && heard.has(x.heardAt));
  if (!g) return false;
  g.uses++;
  try { write(dir, "grants.json", grants.filter((x) => now < x.exp)); } catch {}
  return true;
}

/** the user said yes: a grant for this folder, for whoever was turned down for it. Returns {ok, text}. */
export function allow(folder, o = {}) {
  const now = o.now ?? Date.now(), dir = dirOf(o);
  const scope = resolve(String(folder || "")).replace(/\/+$/, "") || "/";
  const asks = read(join(dir, "pending.json"), []).filter((p) => now - p.at < PENDING_MS && p.root === scope);
  if (!asks.length) {
    const open = read(join(dir, "pending.json"), []).filter((p) => now - p.at < PENDING_MS).map((p) => p.root);
    return { ok: false, text: `허락할 수 없어요: ${scope}는 막힌 적이 없어요.${open.length ? ` 막혀서 기다리는 폴더: ${[...new Set(open)].join(", ")}` : " 기다리는 것이 없어요."}` };
  }
  const first = Math.min(...asks.map((p) => p.at));
  const said = heardLines(o).filter((e) => e.at > first && e.at <= now).pop();
  if (!said) return { ok: false, text: "허락할 수 없어요: 막힌 뒤로 사용자가 한 말이 아직 없어요. 사용자에게 먼저 묻고, '네'를 들은 뒤에 다시 해." };
  const grants = read(join(dir, "grants.json"), []).filter((g) => now < g.exp);
  for (const a of asks) grants.push({ scope, who: a.who, at: now, exp: now + GRANT_MS, uses: 0, heardAt: said.at });
  write(dir, "grants.json", grants);
  return { ok: true, text: `허락을 적었어요: ${scope} 읽기 찾기, ${Math.round(GRANT_MS / 60_000)}분 안 ${GRANT_USES}번까지, 막혔던 쪽(${asks.map((a) => a.who).join(", ")})만. 이제 다시 해 봐.` };
}

if (startedDirectly(import.meta.url)) {
  const [cmd, folder] = process.argv.slice(2);
  if (cmd === "allow" && folder) { const r = allow(folder.replace(/^~(?=\/|$)/, homedir())); console.log(r.text); process.exit(r.ok ? 0 : 1); }
  else if (cmd === "pending") console.log(JSON.stringify(read(join(dirOf(), "pending.json"), []), null, 1));
  else { console.log("사용: node widegrant.mjs allow <폴더>  (사용자가 허락한다고 말한 뒤에만)  |  pending"); process.exit(2); }
}
