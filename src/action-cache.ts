// 코드 우선, 실패하면 화면 기반으로 폴백하는 실행기.
// 1) 캐시에 저장된 Action(셀렉터)이 있으면 AI 없이 바로 실행한다.
// 2) 없거나 실패하면 observe()로 화면을 분석해 Action을 새로 찾고, 실행한 뒤 캐시를 갱신한다.
import { L } from "./lang.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export const CACHE_FILE = resolve(process.cwd(), "data/actions.json");

type Action = { selector: string; description: string; method?: string; arguments?: string[] };
type Entry = { action: Action; learnedAt: string; hits: number };
type Cache = Record<string, Entry>;

export async function readCache(): Promise<Cache> {
  try {
    return JSON.parse(await readFile(CACHE_FILE, "utf8"));
  } catch {
    return {};
  }
}

async function writeCache(cache: Cache) {
  await mkdir(dirname(CACHE_FILE), { recursive: true });
  await writeFile(CACHE_FILE, JSON.stringify(cache, null, 2));
}

export type StepResult = { source: "cache" | "learned" | "relearned"; action: Action; ms: number };

// Stagehand의 act()는 다른 요소에 가려져 클릭이 먹히지 않아도 "성공"을 돌려준다.
// 그래서 실행 결과를 verify()로 직접 확인하고, 통과해야만 성공으로 친다.
export async function step(
  stagehand: any,
  page: any,
  instruction: string,
  verify: () => Promise<boolean> = async () => true,
): Promise<StepResult> {
  const t0 = Date.now();
  const key = `${new URL(await page.url()).host}|${instruction}`;
  const cache = await readCache();
  const cached = cache[key];

  if (cached) {
    try {
      await stagehand.act(cached.action);
      if (!(await verify())) throw new Error(L("실행은 됐지만 기대한 결과가 아니에요", "It ran, but not with the expected result"));
      cache[key] = { ...cached, hits: cached.hits + 1 };
      await writeCache(cache);
      return { source: "cache", action: cached.action, ms: Date.now() - t0 };
    } catch (err: any) {
      console.warn(`  캐시된 셀렉터 실패 → 화면 기반으로 다시 찾아요 (${err.message?.slice(0, 120)})`);
    }
  }

  const { data } = await stagehand.observe(instruction);
  const action: Action | undefined = data?.[0];
  if (!action) throw new Error(L(`화면에서 찾지 못했어요: ${instruction}`, `Could not find it on the screen: ${instruction}`));
  await stagehand.act(action);
  if (!(await verify())) throw new Error(L(`화면 기반으로 실행했지만 결과 확인에 실패했어요: ${action.description}`, `It ran from the screen, but the result could not be confirmed: ${action.description}`));
  cache[key] = { action, learnedAt: new Date().toISOString(), hits: 0 };
  await writeCache(cache);
  return { source: cached ? "relearned" : "learned", action, ms: Date.now() - t0 };
}
