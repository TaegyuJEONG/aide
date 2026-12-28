// Where skills touch the real world: automation Chrome tabs, Command Center to-dos, Gmail, demo deploy steps.
// The checker (scripts/check-demo.ts) does not use this; it uses a fake that only records.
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

// Command center address: VS_COMMAND_CENTER > cc.json in the drawer (the demo drawer is fake data on 8801) > 8800
function ccConfig(): { url: string; start?: string } {
  try {
    const c = JSON.parse(readFileSync(join(AIDE_HOME(), "cc.json"), "utf8"));
    if (c.url) return c;
  } catch {}
  return { url: "http://127.0.0.1:8800" };
}
const ccUrl = () => process.env.VS_COMMAND_CENTER ?? ccConfig().url;
/** If a command center that has a launch method (start) in the drawer is off, launch it (8801 for the demo) */
export async function ensureCommandCenter() {
  const { url, start } = ccConfig();
  const up = async () => fetch(`${url}/api/overview`, { signal: AbortSignal.timeout(800) }).then((r) => r.ok).catch(() => false);
  if (!start || (await up())) return;
  spawn("bash", ["-lc", start], { detached: true, stdio: "ignore" }).unref();
  for (let i = 0; i < 40 && !(await up()); i++) await wait(250);
}
const isGmail = (u: string) => u.startsWith("https://mail.google.com/");
const isYouTube = (u: string) => /^https:\/\/(www\.)?youtube\.com\//.test(u);

/** YouTube player volume (0–100). Waits until the player appears, then sets it. YouTube remembers it, so it stays the same next time. */
/** Plays the video, sound only, in Aide's dedicated Chrome (the same Chrome that browse and the hand use). The user's Chrome and Apple Events are not used.
 *  If there is already a tab with the same video, it restarts from the beginning in that tab; otherwise it opens one new window in the back (not brought to the front, and focus is not taken).
 *  Why it has to be a new window: a background tab in another window is document.hidden, so Chrome and YouTube don't load the video
 *  (readyState 0, stuck at player state -1: "Playback didn't start"). As the front tab of its own window it is a visible tab, so it plays right away.
 *  For the same reason, the old path through the user's Chrome briefly made the new tab the front tab. Tab activation (Target.activateTarget) is not used because it brings the window to the front. */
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
  // A hidden background tab (one opened by the old path) can't play, so close it and open in a new window
  if (t && (await evaluate<boolean>(t, "document.hidden").catch(() => true))) {
    await evaluate(t, "window.close()").catch(() => {});
    t = null;
  }
  const reuse = !!t;
  if (!t) {
    // A new window sometimes makes Aide's Chrome the frontmost app (measured 12-12). Hand it straight back to the app being viewed (same method as dedicated.ts)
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
        // If autoplay is blocked: press the center of the video with a real click (only inside this tab, without bringing it to the front)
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

// Gmail screen pieces (based on the English UI; the Korean UI names are checked too)
const G = {
  reply: `[...document.querySelectorAll('[role=link],[role=button]')].find(e => /^(reply|답장)$/i.test((e.getAttribute('aria-label') || e.textContent || '').trim()) && e.offsetParent)`,
  body: `[...document.querySelectorAll('div[contenteditable=true][role=textbox]')].find(e => /message body|메일 본문/i.test(e.getAttribute('aria-label') || '') && e.offsetParent)`,
  discard: `[...document.querySelectorAll('[role=button]')].find(e => /^(discard draft|임시보관 메일 삭제)/i.test(e.getAttribute('aria-label') || e.getAttribute('data-tooltip') || '') && e.offsetParent)`,
  send: `[...document.querySelectorAll('[role=button]')].find(e => /^(send|보내기)\\b/i.test(e.getAttribute('aria-label') || e.getAttribute('data-tooltip') || e.textContent || '') && e.offsetParent)`,
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type B = { browser: any };
type WithBrowser = <T>(fn: (b: any) => Promise<T>) => Promise<T>;

/** If a matching tab exists, bring it to the front; otherwise open a new one. With navigate=false, an already open tab is not reloaded. Returns true if it is a new tab. */
async function bringTab(b: B, url: string, match: (u: string) => boolean, navigate: boolean) {
  const ctx = b.browser.context;
  let tab;
  for (const p of await ctx.pages()) if (match(String(await p.url()))) tab = p;
  const fresh = !tab;
  if (!tab) tab = await ctx.newPage(url);
  else if (navigate) await tab.goto(url);
  await ctx.setActivePage(tab);
  // setActivePage only selects inside Stagehand. Tell Chrome directly so that the tab (and its window) comes to the front on screen too.
  // (Otherwise, when another window is in front, the screen stays as it is and the work happens only in the background)
  const now = String(await tab.url());
  const same = (await targets()).filter((t) => t.url === now);
  if (same.length) await activate(same[same.length - 1]).catch(() => {});
  return fresh;
}

export function liveEffects(withBrowser: WithBrowser, log: (s: string) => void): Effects {
  // Even if hiding/showing the window fails (permissions, etc.), the skill continues. Only the reason is logged.
  const window = async (action: "hide" | "show") => {
    try {
      await browserWindow(action);
    } catch (e: any) {
      log(`  (Browser window ${action} failed: ${e.message})`);
    }
  };
  return {
    ...undoEffects(log),
    async cueMusic(url, volume) {
      // Chrome doesn't load video in a tab that has never appeared on screen. So at reset time (before filming),
      // the YouTube tab is played silently on screen for 1 second → then paused at 0 seconds. After that it plays right away even while hidden.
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

    // Changes the YouTube player volume of the music now playing by a ratio (the Mac's sound stays as is). 0.8 = lowered by 20%.
    async scaleMusicVolume(factor) {
      const t = await findTarget(isYouTube);
      if (!t) throw new Error(L("음악 탭이 없어요", "There is no music tab"));
      const v = await evaluate(t, `(() => { const p = document.getElementById("movie_player"); if (!p?.setVolume) return null; const n = Math.round(p.getVolume() * ${factor}); p.setVolume(n); return n; })()`);
      if (v == null) throw new Error(L("유튜브 플레이어가 없어요", "There is no YouTube player"));
      return v as number;
    },

    async openUrl(url, match, opts) {
      const m = match ?? ((u: string) => u.startsWith(url));
      // If it is the same video that was cued in advance, play it from the beginning right away (no loading)
      const vid = (u: string) => { try { return new URL(u).searchParams.get("v"); } catch { return null; } };
      // Music (sound only) plays in a background tab of Aide's dedicated Chrome (the user's Chrome is not touched).
      if (opts?.background) return playInAgentChrome(url, opts.volume);
      if (opts?.background && vid(url)) {
        const t = await findTarget((u) => isYouTube(u) && vid(u) === vid(url));
        const played = t && (await evaluate(t, `(() => { const p = document.getElementById("movie_player"); if (!p?.playVideo) return false; p.seekTo(0, true); ${opts.volume !== undefined ? `p.setVolume(${opts.volume});` : ""} p.unMute(); p.playVideo(); return true; })()`).catch(() => false));
        if (played) return;
      }
      if (opts?.background) {
        await openInBackground(url, m); // Kept hidden (music)
        if (opts.volume !== undefined) void setVolume(m, opts.volume); // Set it once the player appears (don't make the reply wait)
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
      if (fresh) await wait(1500); // If it is a new tab, until the live connection attaches (a show before that is also received through the snapshot's lastShow)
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
      // Right after the reply box opens, Gmail is still moving the cursor: wait a moment,
      // erase any text left over from the last rehearsal, put the cursor at the very start, then type (otherwise the first word gets pushed to the end)
      await wait(700);
      await evaluate(t, `(() => { const b = ${G.body}; b.focus(); document.execCommand("selectAll"); document.execCommand("delete");
        const r = document.createRange(); r.selectNodeContents(b); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`);
      await wait(200);
      await typeSlowly(t, text, pace("type-word") || 45); // Staging speed: word by word, so a person can read it
      noteMail(t.url, markerOf(text)); // If rehearsing: at reset, delete the replies that were sent and any leftover drafts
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
        log(`  (Failed to add to-do: ${e.message})`);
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
        log(`  (Failed to append to to-do: ${e.message})`);
      }
    },

    async deploy(target, onStep) {
      if (target === "prod") throw new Error(L("운영 배포는 이 데모 스킬에서 하지 않아요.", "This demo skill does not publish to production."));
      // Shows the steps of the demo drawer (deploy.json) one by one and returns the url (staged deploy steps). If it isn't in the drawer, it can't be done.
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

/** Actions used to undo a rehearsal: delete the to-do, move the reply sent in Gmail to the trash */
export function undoEffects(log: (s: string) => void): Undo {
  return {
    async deleteTask(id) {
      const r = await fetch(`${ccUrl()}/api/tasks/${id}/delete`, { method: "POST" });
      if (!r.ok && r.status !== 404) throw new Error(L(`할 일 지우기 ${r.status}`, `Could not delete the task (${r.status})`));
    },
    async trashSentReplies(thread, marker) {
      let t = await findTarget(isGmail);
      if (!t) throw new Error(L("Gmail 탭이 없어요", "There is no Gmail tab"));
      // Go to the thread (window kept hidden)
      await evaluate(t, `location.href = ${JSON.stringify(thread)}; true`);
      t = await need(isGmail, "Gmail");
      if (!(await waitFor(t, `!!(${G.reply})`, 12_000))) throw new Error(L("스레드가 안 열렸어요", "The thread did not open"));
      // If there is a draft left unsent, discard it
      if (await evaluate(t, `!!(${G.discard})`).catch(() => false)) {
        await evaluate(t, CLICK_JS(G.discard));
        await wait(1000);
        log("  (Rehearsal rollback: discarded the leftover reply draft)");
      }
      await evaluate(t, CLICK_JS(`document.querySelector('[aria-label="Expand all"]')`)).catch(() => false);
      await wait(800);
      let n = 0;
      for (let i = 0; i < 10; i++) {
        // The "More" menu of the one message containing marker → "Delete this message"
        const opened = await evaluate(t, CLICK_JS(`[...document.querySelectorAll('div.adn')].filter(m => m.innerText.includes(${JSON.stringify(marker)})).map(m => m.querySelector('[aria-label="More message options"],[aria-label="더보기"]')).find(Boolean)`));
        if (!opened) break;
        await wait(400);
        const del = await evaluate(t, CLICK_JS(`[...document.querySelectorAll('[role=menuitem]')].find(e => /^(delete|delete this message|삭제|이 메일 삭제)$/i.test(e.textContent.trim()) && e.offsetParent)`));
        if (!del) throw new Error(L("삭제 메뉴를 못 찾았어요", "Could not find the delete menu"));
        n++;
        await wait(1500);
      }
      log(`  (Rehearsal rollback: moved sent replies to Trash: ${n})`);
      // When the rehearsal drawer allows it (rehearsal.json purgeMail): permanently delete the rehearsal replies in the trash.
      // Otherwise an "N deleted messages" notice stays in the thread and shows up on the filming screen.
      // Gmail handles it only when the tab is in front and the click is real → bring it to the front briefly, then hide it again at the end of the reset.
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
          if (!(await evaluate(t, notice))) break; // No replies left in the trash
          await trustedClick(t, link);
          await wait(6000); // The screen removes the notice first, but keep it in front and wait until the actual delete request finishes
        }
        // Read it again to confirm it was really deleted (not just removed from the screen)
        await evaluate(t, `location.reload(); true`).catch(() => {});
        await wait(2500);
        t = await need(isGmail, "Gmail");
        await waitFor(t, `!!(${G.reply})`, 15_000);
        await wait(1500);
        const left = await evaluate(t, notice);
        log(`  (Rehearsal rollback: permanent deletion of replies in Trash${left ? ` failed — ${left}` : ""})`);
        if (left) throw new Error(L(`영구 삭제가 안 됐어요: ${left}`, `Permanent delete failed: ${left}`));
      }
      return n;
    },
  };
}
