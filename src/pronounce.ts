// Reading pronunciation dictionary (2026-12-09, reason: English is written in Hangul the way it is pronounced and read that way). The Korean voice read 'Claude Code'
// as "클로드 코디" ("Claude Cody"). Only the text handed to the voice is changed; the text in the box and subtitles stays as is. The list is config/pronounce.json (default) and ~/.aide/config/pronounce.json (mine): read on every call.
import { readFileSync } from "node:fs";
import { mine, shipped } from "./my-config.js";

const last: Record<string, Record<string, string>> = {};
function read(file: string): Record<string, string> {
  try {
    const list = Object.entries(JSON.parse(readFileSync(file, "utf8")).words ?? {});
    last[file] = Object.fromEntries(list.filter(([k, v]) => k && typeof v === "string" && v).map(([k, v]) => [k.toLowerCase(), v as string]));
  } catch {} // File broken while being edited: use the last list that was read
  return last[file] ?? {};
}
const words = (): Record<string, string> => ({ ...read(shipped("pronounce.json")), ...read(mine("pronounce.json")) });

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** In sentences that contain Hangul, turns the dictionary's English words into Hangul pronunciation. English sentences without Hangul are read by the English voice, so they are left as is. */
export function pronounce(text: string): string {
  if (!/[가-힣]/.test(text)) return text;
  const dict = words();
  const keys = Object.keys(dict).sort((a, b) => b.length - a.length); // "Claude Code" comes before "Claude"
  if (!keys.length) return text;
  // Whole words only: if Latin letters, digits or an underscore are attached before or after, it is a different word (Mac in "Maccoll", git in "digit"). Korean particles may be attached.
  const re = new RegExp(`(?<![A-Za-z0-9_])(?:${keys.map(esc).join("|")})(?![A-Za-z0-9_])`, "gi");
  return text.replace(re, (m) => dict[m.toLowerCase()] ?? m);
}
