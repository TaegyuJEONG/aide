// Pack folders (step 2-3 of the pack split, 2026-12-07; design in docs/packs.md). The core reads a pack only through its
// folder: <aide repo>/packs/<id>/aide-pack.json and the files it names. No pack name is written in the core.
//   - roles:  the role's agent file (agents/<role>.md, a real Claude Code subagent) and the tools it declares
//   - setup:  the answers to the pack's setup questions (the user's own Mac paths) live in its drawer, projects/<id>/setup.json,
//             never in the pack folder. Until the user answers, the answer is read where it was before (default_from).
//   - safety: whatever a pack writes, the core keeps these (safety.ts): a role gets only tools the core has and the pack
//             declared; a pack role writes only in its own drawer inside Aide's memory; sending, submitting and paying are
//             the user's (the hand refuses send and pay buttons, permit refuses sending mail and messages).
// The old way (roles built from prompts.ts for one pack by name) stays behind a switch for a while: VS_PACK_FOLDERS=0.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import * as P from "../aide-paths.js";

export const PACKS_DIR = () => resolve(process.env.AIDE_PACKS_DIR ?? join(new URL("../..", import.meta.url).pathname, "packs"));
/** On by default; VS_PACK_FOLDERS=0 builds roles the old way (prompts.ts). */
export const on = () => process.env.VS_PACK_FOLDERS !== "0";

export type Manifest = {
  id: string; name_ko?: string; name_en?: string; summary_ko?: string; aliases?: string[];
  roles?: { id: string; name: string; does_ko?: string; agent?: string; model?: string; tools?: string[] }[];
  tools?: { id: string }[];
  setup?: { id: string; ko?: string; type?: string; gives?: string; default_from?: { json?: string; key?: string; file?: string } }[];
  memory?: { drawer?: string };
  [k: string]: any;
};

const readJson = <T>(p: string, fallback: T): T => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fallback; } };
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Every pack folder with a readable manifest whose id is its folder name. */
export function manifests(): Manifest[] {
  const d = PACKS_DIR();
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((n) => ID.test(n)).sort()
    .map((n) => { const m = readJson<Manifest | null>(join(d, n, "aide-pack.json"), null); return m && typeof m === "object" && m.id === n ? m : null; })
    .filter((m): m is Manifest => !!m);
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";
/** The manifest of a drawer pack (matched by drawer id, or by its name or alias the way the old code named plugins). */
export function manifestOf(p: { id?: string; name?: string; aliases?: string[] }): Manifest | null {
  const keys = new Set([p.id, p.name, ...(p.aliases ?? [])].filter(Boolean).map((s) => slug(String(s))));
  return manifests().find((m) => keys.has(m.id)) ?? null;
}

/** The pack's drawer in Aide's memory. */
export const drawer = (m: Manifest) => P.projectDir(m.id);

/** "Plugging in": a pack folder with no drawer yet gets one (project.json from its manifest). Never touches a drawer that
 *  exists. Returns the ids it made. */
export function install(): string[] {
  if (P.legacy()) return [];
  const made: string[] = [];
  for (const m of manifests()) {
    const f = join(drawer(m), "project.json");
    if (existsSync(f) || !m.roles?.length) continue;
    if (m.draft && process.env.VS_PACK_DRAFTS !== "1") continue; // a pack still being written is plugged in tests only
    mkdirSync(drawer(m), { recursive: true });
    writeFileSync(f, JSON.stringify({ name: m.name_en ?? m.id, aliases: m.aliases ?? [], summary: m.summary_ko ?? "", roles: m.roles.map((r) => r.name), installed_from: `packs/${m.id}` }, null, 2) + "\n");
    made.push(m.id);
  }
  return made;
}

// ---------------------------------------------------------------- setup answers (the user's Mac paths)

/** A path written with ~ or relative to the drawer, made whole. */
const whole = (v: string, m: Manifest) => {
  const s = String(v ?? "").trim().split(/\s+\(/)[0].trim(); // "path (note)" as in project.json places
  return s.startsWith("~") ? s.replace(/^~(?=\/|$)/, homedir()) : s.startsWith("/") ? s : join(drawer(m), s);
};
function dig(v: any, key: string): any {
  for (const k of key.split(".")) v = Array.isArray(v) ? v[Number(k)] : v && typeof v === "object" ? v[k] : undefined;
  return v;
}
/** id → answer. setup.json in the drawer first (what the user answered), then where the answer lived before. */
export function answers(m: Manifest): Record<string, string> {
  const saved = readJson<any>(join(drawer(m), "setup.json"), {})?.answers ?? {};
  const out: Record<string, string> = {};
  for (const s of m.setup ?? []) {
    let v: any = saved[s.id];
    const from = s.default_from;
    if ((v === undefined || v === "") && from?.file) v = existsSync(join(drawer(m), from.file)) ? from.file : undefined;
    if ((v === undefined || v === "") && from?.json && from.key) v = dig(readJson<any>(join(drawer(m), from.json), {}), from.key);
    if (typeof v === "string" && v.trim()) out[s.id] = (s.type === "file" || s.type === "directory") ? whole(v, m) : v.trim();
  }
  return out;
}
/** Folders the pack's roles work in (setup answers with gives: "repo"). */
export function repos(m: Manifest): string[] {
  const a = answers(m);
  return (m.setup ?? []).filter((s) => s.gives === "repo" && a[s.id]).map((s) => a[s.id]);
}

// ---------------------------------------------------------------- roles

/** The agent file without its front matter (the plugin's own copy is for Claude Code; Aide adds memory after it). */
export function agentBody(m: Manifest, file?: string): string | null {
  if (!file) return null;
  const f = resolve(PACKS_DIR(), m.id, file);
  if (!f.startsWith(resolve(PACKS_DIR(), m.id) + "/")) return null;
  try {
    const t = readFileSync(f, "utf8");
    const body = t.startsWith("---\n") ? t.slice(t.indexOf("\n---\n", 4) + 5) : t;
    return body.replace(/\n+$/, "");
  } catch { return null; }
}
