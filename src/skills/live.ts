// 스킬이 실제 세상에 닿는 곳: 자동화 Chrome 탭, 커맨드 센터 할 일, Gmail, 데모 배포 단계.
// 점검기(scripts/check-demo.ts)는 이걸 쓰지 않고 기록만 하는 가짜를 쓴다.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Effects } from "./engine.js";
import { AIDE_HOME, pace } from "../aide-memory.js";
import { icon } from "../icons.js";
import { browserWindow } from "../stage.js";
import { activate, aideClick, CLICK_JS, evaluate, findTarget, newBackgroundTab, openInBackground, send, targets, trustedClick, typeSlowly, waitFor, type Target } from "../cdp.js";
import { launchDedicatedChrome } from "../dedicated.js";
import { markerOf, noteMail, noteTask, purgeMailOn, type Undo } from "../rehearsal.js";
import { AIDE_ROOT } from "../install-root.js";
import { L } from "../lang.mjs";

// 커맨드 센터 주소: VS_COMMAND_CENTER > 서랍의 cc.json (데모 서랍은 8801 가짜 데이터) > 8800
function ccConfig(): { url: string; start?: string } {
  try {
    const c = JSON.parse(readFileSync(join(AIDE_HOME(), "cc.json"), "utf8"));
    if (c.url) return c;
  } catch {}
  return { url: "http://127.0.0.1:8800" };
}
const ccUrl = () => process.env.VS_COMMAND_CENTER ?? ccConfig().url;
/** 서랍에 띄우는 방법(start)이 있는 커맨드 센터가 꺼져 있으면 띄운다 (데모용 8801) */
export async function ensureCommandCenter() {
  const { url, start } = ccConfig();
  const up = async () => fetch(`${url}/api/overview`, { signal: AbortSignal.timeout(800) }).then((r) => r.ok).catch(() => false);
  if (!start || (await up())) return;
  spawn("bash", ["-lc", start], { detached: true, stdio: "ignore" }).unref();
  for (let i = 0; i < 40 && !(await up()); i++) await wait(250);
}
const isGmail = (u: string) => u.startsWith("https://mail.google.com/");
const isYouTube = (u: string) => /^https:\/\/(www\.)?youtube\.com\//.test(u);

/** 유튜브 플레이어 소리 크기(0~100). 플레이어가 뜰 때까지 기다렸다가 맞춘다. 유튜브가 기억해서 다음에도 그대로. */
/** 에이드 전용 Chrome(browse·손이 쓰는 그 Chrome)에서 영상을 소리만 튼다. 사용자 Chrome과 Apple Events는 쓰지 않는다.
 *  같은 영상 탭이 있으면 그 탭에서 처음부터 다시, 없으면 뒤에서 새 창 하나(앞으로 꺼내지 않는다, 포커스도 안 뺏는다).
 *  새 창이어야 하는 까닭: 다른 창의 뒤 탭은 document.hidden이라 Chrome·유튜브가 영상을 불러오지 않는다
 *  (readyState 0, 플레이어 상태 -1에서 멈춤: "재생이 시작되지 않았어요"). 자기 창의 앞 탭이면 보이는 탭이라 바로 나온다.
 *  옛 사용자 Chrome 길은 같은 까닭으로 새 탭을 잠깐 앞 탭으로 만들었다. 탭 활성화(Target.activateTarget)는 창을 앞으로 꺼내서 쓰지 않는다. */
const frontPid = () => String(spawnSync("sh", ["-c", "lsappinfo info -only pid $(lsappinfo front) | tr -dc 0-9"], { encoding: "utf8" }).stdout ?? "").trim();
const giveFront = (pid: string) => spawnSync("osascript", ["-l", "JavaScript", "-e", `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid)}).activateWithOptions(2)`]);
/** Aide's own Chrome must be running before any tab call (closed → "fetch failed", 12-14). Starts it hidden and waits until it answers. */
const CDP_PORT = Number(process.env.VS_CDP_PORT ?? 9444);
export const ensureAgentChrome = () => launchDedicatedChrome(CDP_PORT, process.env.VS_BROWSER_PROFILE ?? join(AIDE_ROOT, "browser-data"));
async function playInAgentChrome(url: string, volume?: number) {
  await ensureAgentChrome();
  const vid = (() => { try { return new URL(url).searchParams.get("v") ?? ""; } catch { return ""; } })();
  const vol = Math.max(0, Math.min(100, volume ?? 50));
  const same = (u: string) => isYouTube(u) && (!vid || u.includes("v=" + vid));
  let t = await findTarget(same);
  // 숨은 뒤 탭(예전 길이 연 탭)은 재생이 안 되니 닫고 새 창으로 연다
  if (t && (await evaluate<boolean>(t, "document.hidden").catch(() => true))) {
    await evaluate(t, "window.close()").catch(() => {});
    t = null;
  }
  const reuse = !!t;
  if (!t) {
    // 새 창이 가끔 에이드 Chrome을 앞 앱으로 만든다(12-12 실측). 보던 앱으로 바로 돌려준다 (dedicated.ts와 같은 방법)
    const front = frontPid();
    t = await newBackgroundTab(url, true);
    for (let i = 0; i < 6; i++) {
      const now = frontPid();
      if (front && now && now !== front) { giveFront(front); break; }
      await wait(150);
    }
  }
  const state = `(() => { const v = document.querySelector("video"); const p = document.getElementById("movie_player"); return { has: !!v && !!p?.playVideo, playing: !!v && !v.paused && v.currentTime > 0 }; })()`;
  const start = `(() => { const p = document.getElementById("movie_player"); const v = document.querySelector("video"); p.unMute(); p.setVolume(${vol}); v.muted = false; ${reuse ? "p.seekTo(0, true);" : ""} p.playVideo(); return true; })()`;
  let clicked = false;
  for (let i = 0; i < 60; i++) {
    const st = await evaluate<{ has: boolean; playing: boolean }>(t, state).catch(() => ({ has: false, playing: false }));
    if (st.has) {
      if (st.playing) return;
      await evaluate(t, start).catch(() => {});
      await wait(600);
      const again = await evaluate<{ playing: boolean }>(t, state).catch(() => ({ playing: false }));
      if (again.playing) return;
      if (!clicked && i >= 3) {
        // 자동재생이 막힌 경우: 영상 한가운데를 진짜 클릭으로 누른다 (앞으로 띄우지 않고 이 탭 안에서만)
        clicked = true;
        const pt = await evaluate<{ x: number; y: number } | null>(t, `(() => { const e = document.querySelector(".ytp-large-play-button, .ytp-play-button, video"); if (!e) return null; const b = e.getBoundingClientRect(); return b.width ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null; })()`).catch(() => null);
        if (pt) await send(t, [
          { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: pt.x, y: pt.y } },
          { method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 } },
          { method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 } },
        ]).catch(() => {});
        await wait(600);
        await evaluate(t, `(() => { const p = document.getElementById("movie_player"); p.unMute(); p.setVolume(${vol}); return true; })()`).catch(() => {});
      }
    } else await wait(300);
  }
  throw new Error(L("에이드 Chrome에서 재생이 시작되지 않았어요", "Playback did not start in Aide's Chrome"));
}

async function setVolume(match: (u: string) => boolean, pct: number) {
  for (let i = 0; i < 40; i++) {
    const t = await findTarget(match);
    const ok = t && (await evaluate(t, `(() => { const p = document.getElementById("movie_player"); if (!p || !p.setVolume) return false; p.setVolume(${pct}); return true; })()`).catch(() => false));
    if (ok) return;
    await wait(250);
  }
}

async function need(match: (u: string) => boolean, what: string): Promise<Target> {
  const t = await findTarget(match);
  if (!t) throw new Error(L(`${what} 탭이 없어요`, `There is no ${what} tab`));
  return t;
}

// Gmail 화면 조각 (영어 UI 기준, 한국어 UI 이름도 같이 본다)
const G = {
  reply: `[...document.querySelectorAll('[role=link],[role=button]')].find(e => /^(reply|답장)$/i.test((e.getAttribute('aria-label') || e.textContent || '').trim()) && e.offsetParent)`,
  body: `[...document.querySelectorAll('div[contenteditable=true][role=textbox]')].find(e => /message body|메일 본문/i.test(e.getAttribute('aria-label') || '') && e.offsetParent)`,
  discard: `[...document.querySelectorAll('[role=button]')].find(e => /^(discard draft|임시보관 메일 삭제)/i.test(e.getAttribute('aria-label') || e.getAttribute('data-tooltip') || '') && e.offsetParent)`,
  send: `[...document.querySelectorAll('[role=button]')].find(e => /^(send|보내기)\\b/i.test(e.getAttribute('aria-label') || e.getAttribute('data-tooltip') || e.textContent || '') && e.offsetParent)`,
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type B = { browser: any };
type WithBrowser = <T>(fn: (b: any) => Promise<T>) => Promise<T>;

/** 맞는 탭이 있으면 앞으로, 없으면 새로 연다. navigate=false면 이미 열린 탭은 새로 고치지 않는다. 새 탭이면 true. */
async function bringTab(b: B, url: string, match: (u: string) => boolean, navigate: boolean) {
  const ctx = b.browser.context;
  let tab;
  for (const p of await ctx.pages()) if (match(String(await p.url()))) tab = p;
  const fresh = !tab;
  if (!tab) tab = await ctx.newPage(url);
  else if (navigate) await tab.goto(url);
  await ctx.setActivePage(tab);
  // setActivePage는 Stagehand 안에서만 고른다. 화면에서도 그 탭(과 그 창)이 앞에 오게 Chrome에 직접 알린다.
  // (안 그러면 다른 창이 앞에 있을 때 화면은 그대로이고 일은 뒤에서만 일어난다)
  const now = String(await tab.url());
  const same = (await targets()).filter((t) => t.url === now);
  if (same.length) await activate(same[same.length - 1]).catch(() => {});
  return fresh;
}

export function liveEffects(withBrowser: WithBrowser, log: (s: string) => void): Effects {
  // 창 숨기기/꺼내기가 실패해도(권한 등) 스킬은 계속한다. 이유만 로그에 남긴다.
  const window = async (action: "hide" | "show") => {
    try {
      await browserWindow(action);
    } catch (e: any) {
      log(`  (브라우저 창 ${action} 실패: ${e.message})`);
    }
  };
  return {
    ...undoEffects(log),
    async cueMusic(url, volume) {
      // Chrome은 화면에 한 번도 안 나온 탭의 영상은 불러오지 않는다. 그래서 리셋(촬영 전) 때
      // 유튜브 탭을 화면에서 소리 없이 1초 틀어 보고 → 0초로 멈춰 둔다. 그 뒤엔 숨긴 채로도 바로 나온다.
      await withBrowser((b) => bringTab(b, url, isYouTube, true));
      let t: Target | null = null;
      for (let i = 0; i < 60 && !t; i++) {
        const c = await findTarget(isYouTube);
        if (c && (await evaluate(c, `!!document.getElementById("movie_player")?.playVideo`).catch(() => false))) t = c;
        else await wait(250);
      }
      if (!t) throw new Error(L("유튜브 플레이어가 안 떴어요", "The YouTube player did not appear"));
      await evaluate(t, `(() => { const p = document.getElementById("movie_player"); p.mute(); p.playVideo(); })()`);
      await waitFor(t, `document.querySelector("video")?.currentTime > 0.5`, 10_000, 300);
      await evaluate(t, `(() => { const p = document.getElementById("movie_player"); p.pauseVideo(); p.seekTo(0, true); p.unMute(); p.setVolume(${volume}); return true; })()`);
    },

    // 지금 나오는 음악의 유튜브 플레이어 볼륨을 비율로 바꾼다 (맥 소리는 그대로). 0.8 = 20% 낮춤.
    async scaleMusicVolume(factor) {
      const t = await findTarget(isYouTube);
      if (!t) throw new Error(L("음악 탭이 없어요", "There is no music tab"));
      const v = await evaluate(t, `(() => { const p = document.getElementById("movie_player"); if (!p?.setVolume) return null; const n = Math.round(p.getVolume() * ${factor}); p.setVolume(n); return n; })()`);
      if (v == null) throw new Error(L("유튜브 플레이어가 없어요", "There is no YouTube player"));
      return v as number;
    },

    async openUrl(url, match, opts) {
      const m = match ?? ((u: string) => u.startsWith(url));
      // 미리 걸어 둔 같은 영상이면 처음부터 바로 튼다 (불러오기 없이)
      const vid = (u: string) => { try { return new URL(u).searchParams.get("v"); } catch { return null; } };
      // 음악(소리만)은 에이드 전용 Chrome 뒤 탭에서 튼다 (사용자 Chrome은 건드리지 않는다).
      if (opts?.background) return playInAgentChrome(url, opts.volume);
      if (opts?.background && vid(url)) {
        const t = await findTarget((u) => isYouTube(u) && vid(u) === vid(url));
        const played = t && (await evaluate(t, `(() => { const p = document.getElementById("movie_player"); if (!p?.playVideo) return false; p.seekTo(0, true); ${opts.volume !== undefined ? `p.setVolume(${opts.volume});` : ""} p.unMute(); p.playVideo(); return true; })()`).catch(() => false));
        if (played) return;
      }
      if (opts?.background) {
        await openInBackground(url, m); // 숨긴 채 (음악)
        if (opts.volume !== undefined) void setVolume(m, opts.volume); // 플레이어가 뜨면 맞춘다 (대답을 기다리게 하지 않음)
        return;
      }
      await withBrowser((b) => bringTab(b, url, m, true));
      await window("show");
    },

    async focusCommandCenter() {
      await ensureCommandCenter();
      const cc = ccUrl();
      const fresh = await withBrowser((b) => bringTab(b, cc, (u) => u.startsWith(cc), false));
      await window("show");
      if (fresh) await wait(1500); // 새 탭이면 실시간 연결이 붙을 때까지 (그 전 show는 snapshot의 lastShow로도 받음)
    },

    async layout(left, right) {
      await new Promise<void>((res, rej) => {
        const p = spawn("npx", ["tsx", "src/layout.ts", left, right], { stdio: ["ignore", "ignore", "pipe"] });
        let err = "";
        p.stderr.on("data", (d) => (err += d));
        p.on("close", (code) => (code === 0 ? res() : rej(new Error(err.trim() || L("창 배치 실패", "Could not place the window")))));
      });
    },

    async clearStage() {
      await window("hide");
    },

    async mailOpen(thread) {
      await withBrowser((b) => bringTab(b, thread, isGmail, true));
      await window("show");
      const t = await need(isGmail, "Gmail");
      if (!(await waitFor(t, `!!(${G.reply})`, 12_000))) throw new Error(L("메일 스레드가 안 열렸어요", "The mail thread did not open"));
    },

    async mailDraft(text) {
      const t = await need(isGmail, "Gmail");
      if (!(await evaluate(t, `!!(${G.body})`))) {
        await aideClick(t, G.reply);
        if (!(await waitFor(t, `!!(${G.body})`, 8_000))) throw new Error(L("답장 칸이 안 열렸어요", "The reply box did not open"));
      }
      // 답장 칸이 막 열렸을 땐 Gmail이 아직 커서를 옮기는 중이다: 잠깐 기다렸다가
      // 지난 리허설에서 남은 글을 지우고, 커서를 맨 앞에 둔 뒤 쓴다 (안 그러면 첫 낱말이 끝으로 밀린다)
      await wait(700);
      await evaluate(t, `(() => { const b = ${G.body}; b.focus(); document.execCommand("selectAll"); document.execCommand("delete");
        const r = document.createRange(); r.selectNodeContents(b); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`);
      await wait(200);
      await typeSlowly(t, text, pace("type-word") || 45); // 연출 속도: 사람이 읽을 수 있게 낱말 단위로
      noteMail(t.url, markerOf(text)); // 리허설이면: 리셋 때 보낸 답장·남은 초안을 지운다
    },

    async mailSend(thread, text) {
      const marker = markerOf(text);
      const t = await need(isGmail, "Gmail");
      if (!(await aideClick(t, G.send))) throw new Error(L("보내기 버튼을 못 찾았어요", "Could not find the Send button"));
      if (!(await waitFor(t, `!(${G.body})`, 10_000))) throw new Error(L("보내기가 끝나지 않았어요", "Sending did not finish"));
      noteMail(thread, marker);
    },

    async addTask(task) {
      try {
        const r = await fetch(`${ccUrl()}/api/tasks`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...task, source: "Aide" }),
        });
        const id = ((await r.json()) as { id?: string }).id ?? null;
        if (id) noteTask(id);
        return id;
      } catch (e: any) {
        log(`  (할 일 추가 실패: ${e.message})`);
        return null;
      }
    },

    async appendTask(id, note) {
      try {
        const { tasks } = (await (await fetch(`${ccUrl()}/api/overview`)).json()) as { tasks: { id: string; next?: string }[] };
        const t = tasks.find((x) => x.id === id);
        await fetch(`${ccUrl()}/api/tasks/${id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ next: [t?.next, note].filter(Boolean).join(" · ") }),
        });
      } catch (e: any) {
        log(`  (할 일 덧붙이기 실패: ${e.message})`);
      }
    },

    async deploy(target, onStep) {
      if (target === "prod") throw new Error(L("운영 배포는 이 데모 스킬에서 하지 않아요.", "This demo skill does not publish to production."));
      // 데모 서랍(deploy.json)의 steps를 하나씩 보여 주고 url을 돌려준다 (연출용 배포 단계). 서랍에 없으면 못 한다.
      const cfg = ((): { url?: string; steps?: { icon: string; run: string; done: string; ms: number }[] } => {
        try {
          return JSON.parse(readFileSync(join(AIDE_HOME(), "deploy.json"), "utf8"));
        } catch {
          return {};
        }
      })();
      if (!cfg.url || !cfg.steps?.length) throw new Error(L("서랍에 deploy.json(url, steps)이 없어요.", "There is no deploy.json (url, steps) in the drawer."));
      const steps: { text: string; state: "run" | "done" | "fail"; icon?: string }[] = [];
      for (const st of cfg.steps) {
        steps.push({ icon: icon(st.icon), text: st.run, state: "run" });
        onStep?.([...steps]);
        await wait(st.ms);
        steps[steps.length - 1] = { icon: icon(st.icon), text: st.done, state: "done" };
        onStep?.([...steps]);
      }
      return cfg.url;
    },
  };
}

/** 리허설 되돌리기에 쓰는 동작: 할 일 지우기, Gmail에서 보낸 답장 휴지통으로 */
export function undoEffects(log: (s: string) => void): Undo {
  return {
    async deleteTask(id) {
      const r = await fetch(`${ccUrl()}/api/tasks/${id}/delete`, { method: "POST" });
      if (!r.ok && r.status !== 404) throw new Error(L(`할 일 지우기 ${r.status}`, `Could not delete the task (${r.status})`));
    },
    async trashSentReplies(thread, marker) {
      let t = await findTarget(isGmail);
      if (!t) throw new Error(L("Gmail 탭이 없어요", "There is no Gmail tab"));
      // 스레드로 이동 (창은 숨긴 채)
      await evaluate(t, `location.href = ${JSON.stringify(thread)}; true`);
      t = await need(isGmail, "Gmail");
      if (!(await waitFor(t, `!!(${G.reply})`, 12_000))) throw new Error(L("스레드가 안 열렸어요", "The thread did not open"));
      // 보내지 않고 남은 초안이 있으면 버린다
      if (await evaluate(t, `!!(${G.discard})`).catch(() => false)) {
        await evaluate(t, CLICK_JS(G.discard));
        await wait(1000);
        log("  (리허설 되돌리기: 남은 답장 초안 버림)");
      }
      await evaluate(t, CLICK_JS(`document.querySelector('[aria-label="Expand all"]')`)).catch(() => false);
      await wait(800);
      let n = 0;
      for (let i = 0; i < 10; i++) {
        // marker가 든 메시지 하나의 "더보기" 메뉴 → "Delete this message"
        const opened = await evaluate(t, CLICK_JS(`[...document.querySelectorAll('div.adn')].filter(m => m.innerText.includes(${JSON.stringify(marker)})).map(m => m.querySelector('[aria-label="More message options"],[aria-label="더보기"]')).find(Boolean)`));
        if (!opened) break;
        await wait(400);
        const del = await evaluate(t, CLICK_JS(`[...document.querySelectorAll('[role=menuitem]')].find(e => /^(delete|delete this message|삭제|이 메일 삭제)$/i.test(e.textContent.trim()) && e.offsetParent)`));
        if (!del) throw new Error(L("삭제 메뉴를 못 찾았어요", "Could not find the delete menu"));
        n++;
        await wait(1500);
      }
      log(`  (리허설 되돌리기: 보낸 답장 ${n}통 휴지통으로)`);
      // 리허설 서랍에서 허락한 경우(rehearsal.json purgeMail): 휴지통의 리허설 답장을 영구 삭제한다.
      // 안 그러면 스레드에 "N deleted messages" 안내가 남아 촬영 화면에 보인다.
      // Gmail은 탭이 앞에 있고 진짜 클릭일 때만 처리한다 → 잠깐 앞으로 꺼냈다가, 리셋 끝에 다시 숨긴다.
      if (purgeMailOn()) {
        await activate(t);
        const notice = `(document.body.innerText.match(/\\d+ deleted messages? in this conversation/i) || [""])[0]`;
        const link = `[...document.querySelectorAll("span, a, [role=link]")].find(e => /^delete forever$/i.test((e.textContent || "").trim()))`;
        for (let attempt = 1; attempt <= 2; attempt++) {
          await evaluate(t, `location.reload(); true`).catch(() => {});
          await wait(2500);
          t = await need(isGmail, "Gmail");
          await waitFor(t, `!!(${G.reply})`, 15_000);
          await wait(1500);
          if (!(await evaluate(t, notice))) break; // 휴지통에 남은 답장 없음
          await trustedClick(t, link);
          await wait(6000); // 화면이 먼저 안내를 지우지만, 실제 삭제 요청이 끝날 때까지 앞에 둔 채 기다린다
        }
        // 다시 읽어서 정말 지워졌는지 확인한다 (화면만 지워진 게 아니라)
        await evaluate(t, `location.reload(); true`).catch(() => {});
        await wait(2500);
        t = await need(isGmail, "Gmail");
        await waitFor(t, `!!(${G.reply})`, 15_000);
        await wait(1500);
        const left = await evaluate(t, notice);
        log(`  (리허설 되돌리기: 휴지통의 답장 영구 삭제${left ? ` 실패 — ${left}` : ""})`);
        if (left) throw new Error(L(`영구 삭제가 안 됐어요: ${left}`, `Permanent delete failed: ${left}`));
      }
      return n;
    },
  };
}
