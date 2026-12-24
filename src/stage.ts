// 무대: 사용자가 일하는(촬영하는) 화면. 자동화 Chrome 창을 숨기거나, 무대 화면으로 꺼내 꽉 채운다.
//   화면 고르기 (config/settings.json의 "screen" 또는 VS_SCREEN): external(기본, 맥북이 아닌 첫 화면), 이름 일부(예: dell), cursor
// 창 조작은 Aide가 대신 실행한다: 손쉬운 사용 권한이 고정 서명된 Aide에 붙어 있어서,
// Aide가 자동 실행(launchd)으로 돌아도 한 번만 허용하면 된다.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { settings } from "./settings.js";
import { L } from "./lang.mjs";

const PROFILE = resolve(process.cwd(), "browser-data");
const HELPER = resolve(process.env.HOME ?? "", "Applications/Aide.app");
const CACHE = resolve(process.env.HOME ?? "", "Library/Caches/aide");

export const stageScreen = (): string => process.env.VS_SCREEN ?? (settings() as any).screen ?? "external";

export function automationChromePid(): number {
  try {
    return Number(execFileSync("pgrep", ["-o", "-f", `user-data-dir=${PROFILE}`]).toString().trim());
  } catch {
    throw new Error(L("자동화 Chrome이 꺼져 있어요.", "The automation Chrome is off."));
  }
}

/** JXA 스크립트를 Aide로 실행하고 결과(out)를 돌려준다. */
export async function runJxaViaHelper(script: string, arg: string): Promise<string> {
  mkdirSync(CACHE, { recursive: true });
  const id = `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;
  const file = resolve(CACHE, `jxa-${id}.js`);
  const log = resolve(CACHE, `jxa-${id}.json`);
  writeFileSync(file, script);
  try {
    await new Promise<void>((res, rej) =>
      execFile("open", ["-n", "-W", HELPER, "--stdout", log, "--stderr", log, "--args", "--osascript", file, arg], { timeout: 20_000 }, (err) =>
        err ? rej(err) : res(),
      ),
    );
    const line = readFileSync(log, "utf8").split("\n").find((l) => l.includes('"osascript"')) ?? "{}";
    const ev = JSON.parse(line);
    if (ev.error === "accessibility_permission") throw new Error("ACCESS");
    if (ev.error || ev.code !== 0) throw new Error(ev.err || ev.error || L("실패", "failed"));
    return ev.out;
  } finally {
    rmSync(file, { force: true });
    rmSync(log, { force: true });
  }
}

/** JXA 안에서 쓰는 화면 고르기: want = external | cursor | 이름 일부. 못 찾으면 메뉴 막대가 있는 화면. */
export const PICK_SCREEN_JS = `
function pickScreen(want) {
  const screens = $.NSScreen.screens, m = $.NSEvent.mouseLocation;
  let s = $.NSScreen.mainScreen;
  for (let i = 0; i < screens.count; i++) {
    const c = screens.objectAtIndex(i), cf = c.frame;
    const name = ObjC.unwrap(c.localizedName).toLowerCase();
    if (want === "external") { if (!name.includes("built-in")) { s = c; break; } continue; }
    if (want && want !== "cursor") { if (name.includes(want.toLowerCase())) { s = c; break; } continue; }
    if (m.x >= cf.origin.x && m.x < cf.origin.x + cf.size.width && m.y >= cf.origin.y && m.y < cf.origin.y + cf.size.height) s = c;
  }
  // Cocoa 좌표는 첫 번째 화면의 아래 기준, System Events 좌표는 첫 번째 화면의 위 기준
  const v = s.visibleFrame, primaryH = screens.objectAtIndex(0).frame.size.height;
  return { x: v.origin.x, y: primaryH - (v.origin.y + v.size.height), w: v.size.width, h: v.size.height, name: ObjC.unwrap(s.localizedName) };
}`;

const BROWSER_JS = `
ObjC.import("AppKit");
${PICK_SCREEN_JS}
function run(argv) {
  const [pid, action, want] = JSON.parse(argv[0]);
  const se = Application("System Events");
  const ps = se.processes.whose({ unixId: pid });
  if (ps.length === 0) throw new Error(L("자동화 Chrome이 실행 중이 아님", "The automation Chrome is not running"));
  const p = ps[0];
  if (action === "hide") { p.visible = false; return JSON.stringify({ hidden: true }); }
  if (action === "state") {
    const w = p.windows.length ? p.windows[0] : null;
    return JSON.stringify({ visible: p.visible(), frontmost: p.frontmost(), position: w ? w.position() : null, size: w ? w.size() : null, screen: pickScreen(want) });
  }
  // show: 숨김을 풀고 무대 화면에 띄운 뒤 맨 앞으로. 전체 화면으로 채우지 않는다:
  // 오른쪽 위 에이드 상자를 가리지 않게 왼쪽에 적당한 크기로 둔다 (사용자가 이미 줄여 둔 창은 그대로).
  p.visible = true;
  const s = pickScreen(want);
  const tw = Math.min(1280, Math.round(s.w * 0.66)), th = Math.round(s.h * 0.9);
  for (let i = 0; i < p.windows.length; i++) {
    const w = p.windows[i];
    const [x, y] = w.position(), [cw, ch] = w.size();
    const onStage = x >= s.x && y >= s.y && x + cw <= s.x + s.w + 1 && y + ch <= s.y + s.h + 1;
    const tooBig = cw > s.w * 0.9 || ch > s.h * 0.97;
    if (!onStage || tooBig) {
      w.size = [tw, th];
      w.position = [s.x + 24, s.y + Math.round((s.h - th) / 2)];
    }
  }
  p.frontmost = true;
  return JSON.stringify({ shown: true, screen: s.name });
}`;

export type BrowserState = { visible: boolean; frontmost: boolean; position: number[] | null; size: number[] | null; screen: { x: number; y: number; w: number; h: number; name: string } };

/** 자동화 Chrome 창: hide(숨김) · show(무대 화면 왼쪽에 적당한 크기로 맨 앞으로) · state(지금 상태) */
export async function browserWindow(action: "hide" | "show" | "state"): Promise<any> {
  return JSON.parse(await runJxaViaHelper(BROWSER_JS, JSON.stringify([automationChromePid(), action, stageScreen()])));
}

/** 자동화 Chrome의 모든 탭에서 재생 중인 소리·영상을 멈춘다 (리셋: 처음 상태로). CDP로 직접, AI 없이. */
export async function pauseMedia(port = Number(process.env.VS_CDP_PORT ?? 9444)): Promise<number> {
  const pages = ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[]).filter((t) => t.type === "page");
  let paused = 0;
  await Promise.all(
    pages.map(
      (t) =>
        new Promise<void>((res) => {
          const ws = new WebSocket(t.webSocketDebuggerUrl);
          const done = () => (clearTimeout(timer), ws.close(), res());
          const timer = setTimeout(done, 3000);
          ws.onopen = () =>
            ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `[...document.querySelectorAll("video,audio")].filter(m => !m.paused).map(m => m.pause()).length`, returnByValue: true } }));
          ws.onmessage = (m) => ((paused += Number(JSON.parse(String(m.data)).result?.result?.value ?? 0)), done());
          ws.onerror = done;
        }),
    ),
  );
  return paused;
}
