// An executor that goes code-first and falls back to screen-based on failure.
// 1) If there is an Action (selector) saved in the cache, run it right away without AI.
// 2) If there is none or it fails, analyze the screen with observe() to find a new Action, run it, then update the cache.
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

// Stagehand's act() returns "success" even when the click has no effect because another element is covering the target.
// So the result is checked directly with verify(), and it counts as success only if that passes.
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
      console.warn(`  Cached selector failed → searching again from the screen (${err.message?.slice(0, 120)})`);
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
