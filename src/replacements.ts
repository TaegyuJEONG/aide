// Rewrite word list (2026-12-07, reason: like Wispr Flow). Claude Code voice input, the main dictation, does not take word hints,
// so the transcribed text is corrected here before it is used. The list is config/replacements.json (default) and ~/.aide/config/replacements.json (mine): it is read on every call, so edits apply immediately.
import { readFileSync } from "node:fs";
import { mine, shipped } from "./my-config.js";

type Rule = { from: string; to: string; git?: boolean; not?: string[] };

const last: Record<string, Rule[]> = {};
function read(file: string): Rule[] {
  try {
    const list = JSON.parse(readFileSync(file, "utf8")).rules;
    last[file] = list.filter((r: any) => r && typeof r.from === "string" && r.from && typeof r.to === "string");
  } catch {} // File broken while being edited: use the last list that was read
  return last[file] ?? [];
}
/** the repo's defaults, then yours; your rule wins for the same "from" */
function rules(): Rule[] {
  const own = read(mine("replacements.json"));
  const taken = new Set(own.map((r) => r.from.toLowerCase()));
  return [...read(shipped("replacements.json")).filter((r) => !taken.has(r.from.toLowerCase())), ...own];
}

// Particles and endings that may follow a word (up to two stacked: "에서는" (from/at + topic marker), "한테도" (to + also)). If any other characters are attached, it is a different word ("헤드폰", headphones).
const JOSA = "(?:이라고|라고|이라는|라는|이랑|랑|에서|에게|한테|부터|까지|처럼|보다|으로|로|하고|인데|이야|이고|은|는|이|가|을|를|의|에|과|와|도|만|야|아|고|요|들|께)";
// Text that talks about the actual git HEAD
const GIT = /\bgit\b|깃\s|깃에|깃의|checkout|체크아웃|rebase|리베이스|\breset\b|리셋|detached|브랜치|\bbranch\b|커밋|\bcommit\b/i;
// Text that talks about rewriting itself is left alone: "write that word as 에이드 (Aide)" (적는다), "it gets written as a different word" (적힌다)
const ASKING = /로\s*(?:바꿔\s*)?(?:적어|써|받아\s*적)/;
const QUOTING = "(?!(?:이)?라고\\s*(?:나오|나와|알아|적|써|인식|받아|듣))";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function pattern(r: Rule): RegExp {
  const not = r.not?.length ? `(?!\\s*(?:${r.not.map(esc).join("|")}))` : "";
  // Front: the start of the word. For English, paths and refs ("origin/HEAD", ".git/HEAD") are excluded too.
  const head = /^[A-Za-z0-9]/.test(r.from) ? "(?<![A-Za-z0-9_/.\\-가-힣])" : "(?<![A-Za-z0-9가-힣])";
  // Back: for English, anything other than letters, digits and ref symbols ("HEAD~1", "HEAD^") is fine. For Korean, only particles.
  const tail = /[A-Za-z0-9]$/.test(r.from) ? "(?![A-Za-z0-9_~^@{\\-])" : `(?=${JOSA}{0,2}(?![A-Za-z0-9가-힣]))`;
  return new RegExp(head + esc(r.from) + tail + QUOTING + not, "g");
}

/** Applies the list to transcribed text. other is macOS's transcription of the same recording (if any): if the correct word is there, replace it even when the talk is about git. */
export function rewrite(text: string, other = ""): string {
  if (!text || ASKING.test(text)) return text;
  let out = text;
  for (const r of rules()) {
    if (r.git && GIT.test(text) && !other.includes(r.to)) continue;
    out = out.replace(pattern(r), () => r.to);
  }
  return out;
}

/** Whether this is text whose rewrite result depends on the macOS text (text containing a word caught by the git-talk check): only then wait for the macOS result. */
export function hintMatters(text: string): boolean {
  return rewrite(text, rules().map((r) => r.to).join(" ")) !== rewrite(text);
}
