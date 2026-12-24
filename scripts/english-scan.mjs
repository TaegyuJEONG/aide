// The static half of scripts/check-english.mts: Korean string literals that code writes with no English next to them.
// "Next to": the literal's line or the one above picks by language (L(ko, en), L.t, tr, t, ko ?, isEn …). Comments and
// regex literals are not text. What is allowed without a pair is listed here (whole files: prompts to the model, tests,
// files another branch holds) and in english-baseline.json (a hash per literal: text the model reads, parsers of Korean
// speech or pages, log lines). A new literal fails: give it an English twin, or, only if no user sees or hears it, add it
// with `npx tsx scripts/check-english.mts --accept`.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HAN = /[가-힣]/;
const PAIR = /L\.t\(|\btr\(|\bL\d?\(|\bT\(|\bt\(|\bisEn\b|\ben\(\)|\ben \?|\bko\(\)|\bko \?|!ko\b|\bKO\b|\bEN\b|LANG|lang ?[=!]==|locale|VS_LOCALE|\ben:|"en"|'en'|_en\b|\bpick\(/;

export const RULES = {
  aide: {
    baseline: "scripts/english-baseline.json",
    // [pattern, why the whole file is let through]
    skip: [
      [/^scripts\/(test-|english-|measure|check-(live|demo|real|english)|demo-board|stress-|.*-test\.swift$)/, "tests and measurements"],
      [/^(bench-browser|scratch|data|site|docs)\//, "not the product's screens"],
      [/^command-center\//, "the pages: translated when shown (command-center/cc/aide-lang.js), not Aide's voice or box"],
      [/^dashboard\//, "the old dark page on port 8820: to be removed in the coming refactor (its server, src/dashboard.ts, stays and is checked)"],
      [/^src\/tour\/examples\//, "example tours, left out of the release"],
      [/^src\/(cc|v2)\/prompts\.ts$/, "prompts to the model"],
      [/^tts\/sample/, "voice samples"],
    ],
  },
  cc: {
    baseline: "cc/english-baseline.json",
    skip: [
      [/(^|\/)test_[^/]*\.py$|^aide\/(archeval|memeval|judgeeval|fill\/bench)/, "tests and measurements"],
      [/^(docs|design)\//, "drafts, not the running pages"],
    ],
  },
};

/** [line, literal] of every string literal; comments, docstrings and regex literals skipped */
function* literals(src, kind) {
  let i = 0, line = 1, last = "";
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "\n") { line++; i++; continue; }
    if (kind === "py") {
      if (c === "#") { while (i < n && src[i] !== "\n") i++; continue; }
      if (c === '"' || c === "'") {
        const three = src.slice(i, i + 3), q = three === '"""' || three === "'''" ? three : c;
        let j = i + q.length;
        while (j < n && src.slice(j, j + q.length) !== q) j += src[j] === "\\" ? 2 : 1;
        const t = src.slice(i, j + q.length);
        const docstring = q.length === 3 && !src.slice(src.lastIndexOf("\n", i) + 1, i).trim();
        if (!docstring) yield [line, t];
        line += t.split("\n").length - 1; i = j + q.length; continue;
      }
      i++; continue;
    }
    if (src.startsWith("//", i)) { while (i < n && src[i] !== "\n") i++; continue; }
    if (src.startsWith("/*", i)) { let j = src.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; line += src.slice(i, j).split("\n").length - 1; i = j; continue; }
    if (c === "/" && kind === "js" && (last === "" || "(,=:[!&|?{};+-*%<>^~".includes(last) || /\b(return|case|typeof)\s*$/.test(src.slice(Math.max(0, i - 12), i)))) {
      let j = i + 1, cls = false;
      while (j < n && src[j] !== "\n") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "[") cls = true; else if (src[j] === "]") cls = false; else if (src[j] === "/" && !cls) break;
        j++;
      }
      if (j < n && src[j] === "/") { i = j + 1; last = "a"; continue; }
    }
    if (c === '"' || c === "'" || (c === "`" && kind === "js")) {
      let j = i + 1;
      while (j < n && src[j] !== c) { if (src[j] === "\\") { j += 2; continue; } if (c !== "`" && src[j] === "\n") break; j++; }
      const t = src.slice(i, j + 1);
      yield [line, t];
      line += t.split("\n").length - 1; i = j + 1; last = "a"; continue;
    }
    if (!/\s/.test(c)) last = c;
    i++;
  }
}

const hash = (t) => createHash("sha1").update(t).digest("hex").slice(0, 10);

/** every unpaired Korean literal of one repository: {file, line, text, id} */
export function unpaired(root, repo) {
  const files = execFileSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 16e6 }).split("\n");
  const out = [];
  for (const f of files) {
    const kind = /\.py$/.test(f) ? "py" : /\.(ts|mjs|js|mts)$/.test(f) ? "js" : /\.swift$/.test(f) ? "swift" : null;
    if (!kind || !existsSync(join(root, f)) || RULES[repo].skip.some(([re]) => re.test(f))) continue;
    const src = readFileSync(join(root, f), "utf8"), lines = src.split("\n");
    for (const [ln, t] of literals(src, kind)) {
      if (!HAN.test(t) || PAIR.test(lines.slice(Math.max(0, ln - 2), ln).join("\n"))) continue;
      out.push({ file: f, line: ln, text: t.replace(/\s+/g, " ").slice(0, 110), id: hash(t) });
    }
  }
  return out;
}

export function scan(root, repo) {
  const file = join(root, RULES[repo].baseline);
  const known = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  return unpaired(root, repo).filter((x) => !known[x.file]?.includes(x.id));
}

export function accept(root, repo) {
  const all = {};
  for (const x of unpaired(root, repo)) (all[x.file] ??= new Set()).add(x.id);
  const body = Object.keys(all).sort().map((f) => `${JSON.stringify(f)}: ${JSON.stringify([...all[f]].sort())}`);
  writeFileSync(join(root, RULES[repo].baseline), `{\n${body.join(",\n")}\n}\n`);
}
