// 판단의 근거: "이거 지원할까?" 같은 판단에 실제로 쓴 자료만 보여 준다.
//   자료 = 지원자 프로필 항목(P)과 이력서 조각(R: 경력·프로젝트·학력 단위). 번호 붙인 목록은 profile.judgePrompt가 만든다
//   (판단과 지원서가 같은 프로필을 읽는다: profile.ts).
//   모델은 대답 끝 "§근거" 줄에 쓴 번호와 짧은 제목을 적는다. 그 번호만 에이드 상자에 제목으로 보이고,
//   펼치면 내용을 보고 고친다 (이력서 조각은 읽기만).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as mem from "./aide-memory.js";
import * as profile from "./profile.js";

export type BasisItem = profile.Ground;

const TITLES = () => join(mem.AIDE_HOME(), "basis-titles.json"); // 항목마다 붙인 짧은 제목 (다음 판단에도 같은 제목으로 보이게)
const readJson = (f: string, d: any) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };

/** 전에 붙여 둔 제목을 근거 후보에 단다 */
export function withTitles(items: BasisItem[]): BasisItem[] {
  const titles = readJson(TITLES(), {});
  return items.map((x) => ({ ...x, title: titles[x.key] }));
}

/** "§근거 P12=제목 | R2=제목" 을 읽어 쓴 자료만 돌려준다. 새 제목은 저장해 다음에도 쓴다. */
export function parseBasis(raw: string, items: BasisItem[]): BasisItem[] {
  const m = raw.match(/§\s*근거[:\s]*([^\n]*)/);
  if (!m) return [];
  const byId = new Map(items.map((x) => [x.id, x]));
  const used: BasisItem[] = [];
  for (const part of m[1].split(/[|,]/)) {
    const mm = part.trim().match(/^([PR]\d+)\s*(?:=\s*(.+))?$/);
    const it = mm && byId.get(mm[1]);
    if (!it || used.some((u) => u.id === it.id)) continue;
    used.push({ ...it, title: it.title || mm![2]?.trim() || it.text.slice(0, 24) });
  }
  saveTitles(used);
  return used;
}

function saveTitles(used: BasisItem[]) {
  const titles = readJson(TITLES(), {});
  let changed = false;
  for (const u of used) if (u.key && !titles[u.key] && u.title) { titles[u.key] = u.title; changed = true; }
  if (changed) writeFileSync(TITLES(), JSON.stringify(titles, null, 1));
}

/** 프로필 한 항목 고치기 ("work_preferences.relocation"). 빈 글이면 지운다. */
export function editEntry(key: string, text: string): boolean {
  return profile.setPath(key, text);
}
