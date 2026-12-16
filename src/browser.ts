// 자동화 전용 Chrome에 연결하는 공통 헬퍼.
//
// Stagehand의 localBrowser.launch()로 띄운 Chrome은 명령이 끝날 때 함께 꺼지고,
// 그때 쿠키(로그인, 동의 상태)가 디스크에 저장되지 않는 문제가 있었다.
// 그래서 자동화 Chrome을 한 번 띄워두고(꺼져 있으면 자동으로 띄움) 매번 연결만 한다.
// 명령이 끝나도 Chrome은 계속 켜져 있다. 음악도 계속 재생된다.
import { launchDedicatedChrome } from "./dedicated.js";
import { resolve } from "node:path";
import { localBrowser, Stagehand } from "@browserbasehq/stagehand";
import { claudeModel } from "./claude.js";
import { newBackgroundTab } from "./cdp.js";

const PORT = Number(process.env.VS_CDP_PORT ?? 9444);
const PROFILE = resolve(process.cwd(), "browser-data");

async function cdpReady(): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok;
  } catch {
    return false;
  }
}

/** 창(탭)이 하나도 없으면 하나 연다. macOS에서는 창을 닫아도 Chrome이 켜진 채 남고, 그 상태에서는 붙을 수 없다. */
async function ensureWindow() {
  try {
    const pages = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as any[]).filter((t) => t.type === "page");
    if (!pages.length) await newBackgroundTab("about:blank", true); // /json/new 는 창을 앞으로 올린다
  } catch {}
}

export async function ensureChrome() {
  // 앞으로 튀어나오지 않게, 창 없이 뒤에서 띄운다 (dedicated.ts)
  if (!(await cdpReady())) await launchDedicatedChrome(PORT, PROFILE);
  return ensureWindow();
}

// 이전 실행이 stagehand.close() 없이 끝나면 Chrome 안의 Stagehand 확장(service worker)에 세션이 남아
// "A Stagehand instance is already initialized"가 난다. 그 워커를 닫으면 Chrome이 새로 띄우며 초기화된다.
async function resetStagehandWorker() {
  const targets: any[] = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const ext = targets.find((t) => t.url.includes("/offscreen/service-worker-heartbeat"))?.url.split("/")[2];
  for (const t of targets) {
    if (ext && t.url.startsWith(`chrome-extension://${ext}/`)) await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`);
  }
  await new Promise((r) => setTimeout(r, 1500));
}

/** Stagehand가 갓 켜진 Chrome에서 오류를 Promise로 돌려주지 않고 멈추는 때가 있다: 제한 시간을 둔다 */
const within = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`browser context: ${what} ${ms}ms 초과`)), ms))]);

export async function openBrowser() {
  // 전용 Chrome이 꺼져 있으면 켠다. 갓 켜진 Chrome은 잠깐 동안 "Could not find browser context"로 붙기를 거절한다:
  // 붙을 때까지 기다렸다 다시 한다 (최대 약 10초).
  await ensureChrome();
  let lastErr: any;
  for (let i = 0; i < 12; i++) {
    try {
      let browser = await within(localBrowser.connect({ cdpUrl: `http://127.0.0.1:${PORT}` }), 8000, "connect");
      let stagehand;
      try {
        stagehand = await within(Stagehand.create({ browser, model: claudeModel as any }), 8000, "Stagehand.create");
      } catch (err: any) {
        if (!String(err.message).includes("already initialized")) throw err;
        await resetStagehandWorker();
        browser = await localBrowser.connect({ cdpUrl: `http://127.0.0.1:${PORT}` });
        stagehand = await Stagehand.create({ browser, model: claudeModel as any });
      }
      const page = (await within(browser.context.activePage(), 8000, "activePage")) ?? (await within(browser.context.newPage(), 8000, "newPage"));
      return { browser, stagehand, page };
    } catch (err: any) {
      lastErr = err;
      if (!/browser context|not initialized|connection closed|ECONNREFUSED|fetch failed|Target closed/i.test(String(err?.message ?? err))) throw err;
      await ensureChrome().catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw lastErr;
}

/** 연결만 끊는다. browser.close()는 연결된 Chrome 자체를 꺼버리므로 부르지 않는다. */
export async function disconnect({ stagehand }: { stagehand: any }) {
  await stagehand.close().catch(() => {});
}
