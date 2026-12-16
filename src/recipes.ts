// 레시피: 뇌가 화면을 보며(컴퓨터 사용) 한 번 해낸 일을, 다음부터 AI 없이 코드로 다시 하는 순서 (실행 사다리 L4 → L1).
//   언제 생기나: 앞단 턴이 브라우저 동작(열기·이동·클릭)으로 끝났고, 오류·차단·되돌리기 어려운 동작이 없으면 자동으로 남는다.
//   언제 쓰나:  다음에 같은(비슷한) 말을 하면 뇌를 부르기 전에 코드로 그대로 다시 한다.
//   깨지면:    한 단계라도 실패하면(버튼 이름이 바뀜 등) 뇌에게 넘기고, 뇌가 다시 해내면 새 순서로 덮어쓴다.
//   정리:      90일 동안 안 쓴 레시피는 지운다.
// 클릭은 화면 위치나 번호가 아니라 버튼 이름(글자·툴팁)으로 남는다. 그래서 목록 순서가 바뀌어도 된다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";

export type RecipeStep = { tool: "open"; url: string; new_tab?: boolean } | { tool: "go"; query: string; new_tab?: boolean } | { tool: "click"; label: string };
export type Recipe = { said: string; words: string[]; pack?: string; steps: RecipeStep[]; reply: string; created: string; lastUsed: string; uses: number; fails: number };

const FILE = () => join(AIDE_HOME(), "recipes.json");
const KEEP_DAYS = 90;
const STOP = new Set(["좀", "줘", "해줘", "해", "주세요", "please", "the", "a", "저", "그", "이"]);

export const words = (s: string) =>
  s.toLowerCase().replace(/[.,!?。]/g, " ").split(/\s+/).map((w) => w.replace(/(해\s*줘|해줘|줘|요)$/, "")).filter((w) => w && !STOP.has(w));

export function load(): Recipe[] {
  if (!existsSync(FILE())) return [];
  try {
    const all = JSON.parse(readFileSync(FILE(), "utf8")) as Recipe[];
    const cut = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString();
    const kept = all.filter((r) => r.lastUsed >= cut);
    if (kept.length !== all.length) save(kept);
    return kept;
  } catch {
    return [];
  }
}

function save(all: Recipe[]) {
  mkdirSync(AIDE_HOME(), { recursive: true });
  writeFileSync(FILE(), JSON.stringify(all, null, 2) + "\n");
}

/** 같은 말이거나, 낱말이 거의 겹치면(80% 이상) 같은 일로 본다 */
export function match(said: string): Recipe | null {
  const w = new Set(words(said));
  if (!w.size) return null;
  let best: Recipe | null = null;
  let score = 0;
  for (const r of load()) {
    const rw = new Set(r.words);
    const inter = [...w].filter((x) => rw.has(x)).length;
    const s = inter / Math.max(w.size, rw.size);
    if (s > score) (score = s), (best = r);
  }
  return score >= 0.8 ? best : null;
}

export function record(said: string, steps: RecipeStep[], reply: string, pack?: string) {
  const all = load();
  const key = words(said).join(" ");
  const now = new Date().toISOString();
  const old = all.find((r) => r.words.join(" ") === key);
  if (old) Object.assign(old, { steps, reply, pack: pack ?? old.pack, lastUsed: now, fails: 0 });
  else all.push({ said, words: words(said), pack, steps, reply, created: now, lastUsed: now, uses: 0, fails: 0 });
  save(all);
}

export function used(r: Recipe, ok: boolean) {
  const all = load();
  const x = all.find((y) => y.words.join(" ") === r.words.join(" "));
  if (!x) return;
  if (ok) (x.uses += 1), (x.lastUsed = new Date().toISOString());
  else x.fails += 1;
  save(all);
}

/** 스킬 작성자(Opus)가 고친 순서로 바꾼다 */
export function update(index: number, d: { said?: string; steps: RecipeStep[]; reply?: string }): boolean {
  const all = load();
  const x = all[index];
  if (!x || !d.steps.length) return false;
  if (d.said) (x.said = d.said), (x.words = words(d.said));
  Object.assign(x, { steps: d.steps, reply: d.reply ?? x.reply, lastUsed: new Date().toISOString(), fails: 0 });
  save(all);
  return true;
}

/** 정리: 고른 번호만 남긴다. 지우기 전 파일은 backups/recipes-<시각>.json에 둔다. */
export function keepOnly(keep: Set<number>, rename: Record<string, string> = {}): { kept: number; removed: string[] } {
  const all = load();
  const dir = join(AIDE_HOME(), "backups");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `recipes-${new Date().toISOString().replace(/[:.]/g, "-")}.json`), JSON.stringify(all, null, 2) + "\n");
  const removed = all.filter((_, i) => !keep.has(i)).map((r) => r.said);
  const kept = all.filter((_, i) => keep.has(i)).map((r, _j, arr) => r);
  for (const [i, said] of Object.entries(rename)) {
    const r = all[Number(i)];
    if (r && keep.has(Number(i)) && said) (r.said = said), (r.words = words(said));
  }
  save(kept);
  return { kept: kept.length, removed };
}
