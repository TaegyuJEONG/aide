// 읽는 발음 사전 (2026-12-09, 이유: 영어는 발음대로 한글로 적어 읽는다). 한국어 목소리는 'Claude Code'를
// "클로드 코디"로 읽었다. 목소리에 넘기는 글만 바꾸고 상자와 자막의 글은 그대로다. 목록은 config/pronounce.json(기본)과 ~/.aide/config/pronounce.json(내 것): 부를 때마다 읽는다.
import { readFileSync } from "node:fs";
import { mine, shipped } from "./my-config.js";

const last: Record<string, Record<string, string>> = {};
function read(file: string): Record<string, string> {
  try {
    const list = Object.entries(JSON.parse(readFileSync(file, "utf8")).words ?? {});
    last[file] = Object.fromEntries(list.filter(([k, v]) => k && typeof v === "string" && v).map(([k, v]) => [k.toLowerCase(), v as string]));
  } catch {} // 고치다 깨진 파일: 마지막으로 읽은 목록을 쓴다
  return last[file] ?? {};
}
const words = (): Record<string, string> => ({ ...read(shipped("pronounce.json")), ...read(mine("pronounce.json")) });

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 한글이 섞인 문장에서 사전의 영어 낱말을 한글 발음으로. 한글이 없는 영어 문장은 영어 목소리가 읽으니 그대로 둔다. */
export function pronounce(text: string): string {
  if (!/[가-힣]/.test(text)) return text;
  const dict = words();
  const keys = Object.keys(dict).sort((a, b) => b.length - a.length); // "Claude Code"가 "Claude"보다 먼저
  if (!keys.length) return text;
  // 낱말 전체만: 앞뒤에 영문·숫자·밑줄이 붙으면 다른 낱말이다 ("Maccoll"의 Mac, "digit"의 git). 한글 조사는 붙어도 된다.
  const re = new RegExp(`(?<![A-Za-z0-9_])(?:${keys.map(esc).join("|")})(?![A-Za-z0-9_])`, "gi");
  return text.replace(re, (m) => dict[m.toLowerCase()] ?? m);
}
