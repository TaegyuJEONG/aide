#!/usr/bin/env node
// The personal-data scan of the public repo. Run it before every commit that goes public:
//   node scripts/release/scan.mjs .   → prints each hit; exit 1 when anything is found, 0 when clean.
// In the repo it skips what git does not track (.git, node_modules, .runtime, tts/.venv, the data links) and lets
// README.md, LICENSE.md and the app's Swift sources through.
// It looks at every file, binaries too, for:
//   - the builder: user name, home path, full name, git name and email, the name in ~/.aide/me/me.json (read only),
//     plus words in AIDE_SCAN_EXTRA (comma separated). Nothing here names a person: the words come from the Mac that builds.
//   - any home path (/Users/<name>/), email addresses, LinkedIn cookies (li_at), API keys and private keys
//   - files that must never ship: .env, .git, journals and logs (*.jsonl, *.log), memories, profiles, me.json, sessions,
//     tests, docs and notes (*.md), Python caches, Swift sources
import { readdirSync, readFileSync, lstatSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, userInfo } from "node:os";
import { join, relative, basename } from "node:path";

const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };

/** the builder's own words, read from this Mac. Short or common words are left out (they would match ordinary code). */
export function builderWords() {
  const words = new Set();
  const add = (w) => { w = String(w ?? "").trim(); if (w.length >= 4) words.add(w); };
  const user = userInfo().username;
  add(user); add(homedir());
  const full = sh("id", ["-F"]);
  add(full); for (const part of full.split(/\s+/)) add(part);
  const gname = sh("git", ["config", "--global", "user.name"]);
  add(gname); for (const part of gname.split(/\s+/)) add(part);
  add(sh("git", ["config", "--global", "user.email"]));
  try {
    const me = JSON.parse(readFileSync(join(homedir(), ".aide", "me", "me.json"), "utf8"));
    for (const k of ["name", "name_ko", "name_en", "email", "fullName"]) if (typeof me?.[k] === "string") { add(me[k]); for (const p of me[k].split(/\s+/)) add(p); }
  } catch {}
  for (const w of String(process.env.AIDE_SCAN_EXTRA ?? "").split(",")) add(w);
  return [...words];
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** content rules: [name, regex]. Emails allowed: Apple's plist DTD has none; these are the public addresses code may carry. */
const EMAIL_OK = /^(noreply@anthropic\.com|git@github\.com|aide@this-mac\.local|[a-z0-9._-]+@example\.(com|org)|user@host|you@example\.com)$/i;
export function contentRules(words = builderWords()) {
  const rules = [
    ["home path", /\/Users\/(?!Shared\/)[A-Za-z0-9._-]+\//g],
    ["LinkedIn cookie", /\bli_at\s*[=:]\s*["']?[A-Za-z0-9_-]{20,}/g],
    ["Anthropic key", /sk-ant-[A-Za-z0-9_-]{10,}/g],
    ["OpenAI-style key", /\bsk-[A-Za-z0-9]{32,}/g],
    ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
    ["GitHub token", /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/g],
    ["Slack token", /\bxox[abpr]-[A-Za-z0-9-]{10,}/g],
    ["AWS key", /\bAKIA[0-9A-Z]{16}\b/g],
    ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
    ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  ];
  for (const w of words) rules.push([`builder word "${w}"`, new RegExp(esc(w), "gi")]);
  return rules;
}

/** file rules: a path (relative to the scanned folder) that must not ship */
const FILE_RULES = [
  ["env file", (p, b) => b === ".env" || b.startsWith(".env.")],
  ["git data", (p) => /(^|\/)\.git(\/|$)/.test(p)],
  ["journal or log", (p, b) => /\.(jsonl|log)$/.test(b)],
  ["memories", (p, b) => /memor(y|ies)\.json$/i.test(b) || /(^|\/)memories(\/|$)/.test(p)],
  ["profile or me", (p, b) => ["profile.json", "me.json", "qa.jsonl", "appeal.md"].includes(b)],
  ["sessions", (p) => /(^|\/)sessions\//.test(p)],
  ["aide data folder", (p) => /(^|\/)\.aide(\/|$)/.test(p)],
  ["test", (p, b) => /^test[-_]/.test(b) || /\.(test|spec)\.[cm]?[jt]s$/.test(b) || /(^|\/)(tests?|__tests__|fixtures)\//.test(p)],
  ["docs or notes", (p, b) => (/\.md$/i.test(b) && !/^(README|LICENSE)\.md$/.test(p)) || /(^|\/)docs\//.test(p)],
  ["python cache", (p) => /(^|\/)__pycache__(\/|$)/.test(p) || /\.pyc$/.test(p)],
  ["recording or screenshot", (p, b) => /\.(wav|m4a|mov|mp4)$/i.test(b)],
];

/** node_modules comes from the npm registry, not from the builder: its files are scanned for content but not for file rules
 *  (packages carry their own README.md and test folders). Its emails are package authors, not the builder. */
const isDep = (rel) => /(^|\/)node_modules\//.test(rel);

/** not part of the repo: installed or made by the installer, and ignored by git */
const SKIP = /^(\.git|node_modules|\.runtime|data|browser-data|tts\/\.venv|helper\/\.build|helper\/build)(\/|$)|(^|\/)__pycache__(\/|$)|^config\/settings\.json$|^scripts\/[^/]*\.plist$|^tts\/player$/;

export function scan(root, { words = builderWords(), max = 200 } = {}) {
  const rules = contentRules(words);
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name), rel = relative(root, abs);
      if (SKIP.test(rel)) continue;
      const st = lstatSync(abs);
      if (!isDep(rel)) for (const [why, test] of FILE_RULES) if (test(rel, basename(rel))) hits.push({ file: rel, why });
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { walk(abs); continue; }
      if (st.size > 64 * 1024 * 1024) continue;
      const text = readFileSync(abs).toString("latin1");
      for (const [why, re] of rules) {
        // in packages from npm: authors' emails, their CI machines' paths and sample keys in READMEs are not the builder's
        if (isDep(rel) && ["email", "home path", "private key"].includes(why)) continue;
        re.lastIndex = 0;
        for (const m of text.matchAll(re)) {
          if (why === "email" && (EMAIL_OK.test(m[0]) || /\.(png|jpe?g|gif|svg|webp|js|ts|css)$/i.test(m[0]) || /@\d+x\./.test(m[0]))) continue;
          hits.push({ file: rel, why, text: text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).replace(/[^\x20-\x7e]/g, ".") });
          break;
        }
      }
      if (hits.length >= max) return;
    }
  };
  walk(root);
  return hits;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir || !existsSync(dir)) { console.error("usage: node scripts/release/scan.mjs <folder>"); process.exit(2); }
  const hits = scan(dir);
  for (const h of hits) console.log(`HIT ${h.why}: ${h.file}${h.text ? `  …${h.text}…` : ""}`);
  console.log(hits.length ? `personal-data scan: ${hits.length} hit(s)` : "personal-data scan: 0 hits");
  process.exit(hits.length ? 1 : 0);
}
