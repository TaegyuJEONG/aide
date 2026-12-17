// 바꿔 적기 단어장 (2026-12-07, 이유: 위스퍼 플로우처럼). 주 받아쓰기인 Claude Code 음성 입력은 단어 힌트를 받지 않아서,
// 받아 적은 글을 쓰기 전에 여기서 고친다. 목록은 config/replacements.json(기본)과 ~/.aide/config/replacements.json(내 것): 부를 때마다 읽으므로 고치면 바로 적용된다.
import { readFileSync } from "node:fs";
import { mine, shipped } from "./my-config.js";

type Rule = { from: string; to: string; git?: boolean; not?: string[] };

const last: Record<string, Rule[]> = {};
function read(file: string): Rule[] {
  try {
    const list = JSON.parse(readFileSync(file, "utf8")).rules;
    last[file] = list.filter((r: any) => r && typeof r.from === "string" && r.from && typeof r.to === "string");
  } catch {} // 고치다 깨진 파일: 마지막으로 읽은 목록을 쓴다
  return last[file] ?? [];
}
/** the repo's defaults, then yours; your rule wins for the same "from" */
function rules(): Rule[] {
  const own = read(mine("replacements.json"));
  const taken = new Set(own.map((r) => r.from.toLowerCase()));
  return [...read(shipped("replacements.json")).filter((r) => !taken.has(r.from.toLowerCase())), ...own];
}

// 낱말 뒤에 붙어도 되는 조사·어미 (두 개까지 겹침: "에서는", "한테도"). 이 밖의 글자가 붙으면 다른 낱말이다 ("헤드폰").
const JOSA = "(?:이라고|라고|이라는|라는|이랑|랑|에서|에게|한테|부터|까지|처럼|보다|으로|로|하고|인데|이야|이고|은|는|이|가|을|를|의|에|과|와|도|만|야|아|고|요|들|께)";
// 진짜 git HEAD를 말하는 글
const GIT = /\bgit\b|깃\s|깃에|깃의|checkout|체크아웃|rebase|리베이스|\breset\b|리셋|detached|브랜치|\bbranch\b|커밋|\bcommit\b/i;
// 바꿔 적기 자체를 말하는 글은 건드리지 않는다: 그 낱말은 에이드로 적는다, 다른 낱말로 적힌다
const ASKING = /로\s*(?:바꿔\s*)?(?:적어|써|받아\s*적)/;
const QUOTING = "(?!(?:이)?라고\\s*(?:나오|나와|알아|적|써|인식|받아|듣))";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function pattern(r: Rule): RegExp {
  const not = r.not?.length ? `(?!\\s*(?:${r.not.map(esc).join("|")}))` : "";
  // 앞: 낱말의 시작. 영문은 경로·ref("origin/HEAD", ".git/HEAD")도 뺀다.
  const head = /^[A-Za-z0-9]/.test(r.from) ? "(?<![A-Za-z0-9_/.\\-가-힣])" : "(?<![A-Za-z0-9가-힣])";
  // 뒤: 영문은 영문·숫자·ref 기호("HEAD~1", "HEAD^")가 아니면 된다. 한글은 조사만.
  const tail = /[A-Za-z0-9]$/.test(r.from) ? "(?![A-Za-z0-9_~^@{\\-])" : `(?=${JOSA}{0,2}(?![A-Za-z0-9가-힣]))`;
  return new RegExp(head + esc(r.from) + tail + QUOTING + not, "g");
}

/** 받아 적은 글에 목록을 적용한다. other는 같은 녹음을 macOS가 적은 글(있으면): 거기에 바른 낱말이 있으면 git 이야기여도 바꾼다. */
export function rewrite(text: string, other = ""): string {
  if (!text || ASKING.test(text)) return text;
  let out = text;
  for (const r of rules()) {
    if (r.git && GIT.test(text) && !other.includes(r.to)) continue;
    out = out.replace(pattern(r), () => r.to);
  }
  return out;
}

/** macOS 글에 따라 rewrite 결과가 달라지는 글인가 (git 이야기에 걸리는 낱말이 든 글): 그때만 macOS 결과를 기다린다. */
export function hintMatters(text: string): boolean {
  return rewrite(text, rules().map((r) => r.to).join(" ")) !== rewrite(text);
}
