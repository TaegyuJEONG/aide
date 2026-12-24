// Look at the screen the way a person sees it (rule: what a person sees, Aide can see too).
// The Career Coach judged a job posting from its menu: the body was in an iframe and Aide read only the top document's
// innerText. Measured on 52 real pages (a read benchmark): only the accessibility tree
// read everything a person could read, cross-origin frames included, and as text it is as long as innerText.
// Every window, Chrome's too (cc/page.ts), is read through the Mac's accessibility tree (2026-12-10: no debugging
// connection to the user's Chrome). Read only: nothing is clicked, focused or scrolled.
import { L } from "./lang.mjs";
import { NO_AX } from "./cant-see.js";
import { desktopAsync } from "./desktop.js";

// ---- any other app: the window the person sees, through Aide.app's accessibility permission (2026-12-04) ---------------
// Measured on real windows (an app read benchmark): Finder, TextEdit, Terminal,
// System Settings and Claude (Electron) read every phrase their picture showed, in 0.1–0.2 s. An app that offers no text
// (a Tk app, a game, a canvas) comes back nearly empty: the picture is the next rung, never a reason to stop.

export type AppLook =
  | { ok: true; app: string; bundle: string; pid: number; how: string; window: string; text: string; more: number; nodes: number; ms: number; onScreen?: boolean; windowId?: number; web?: string }
  | { ok: false; app?: string; bundle?: string; pid?: number; how?: string; window?: string; skipped?: "chrome"; why: string; ms: number };


/** AIDE_APP_PIN="pid|app name[:window title]" reads that window as if it were in front; "chrome": as if Chrome were in front
 *  (tests: the user's own front app stays where it is). */
function appPin(): { pid?: number; app?: string; title?: string; chrome?: true } {
  const p = process.env.AIDE_APP_PIN; if (!p) return {};
  if (p === "chrome") return { chrome: true };
  const i = p.indexOf(":"), who = i < 0 ? p : p.slice(0, i), title = i < 0 ? undefined : p.slice(i + 1) || undefined;
  return { ...(Number(who) ? { pid: Number(who) } : { app: who }), ...(title ? { title } : {}) };
}

/** The front app's window as text (Chrome only with chrome: true, as cc/page.ts reads it). With nothing given: the front app, or the window
 *  right under Aide's own box when the user is typing in it. scope "all": the whole window, not only what is on screen. */
export async function lookApp(o: { pid?: number; app?: string; title?: string; scope?: "visible" | "all"; max?: number; chrome?: boolean; enhanced?: boolean; waitMs?: number; budgetMs?: number } = {}): Promise<AppLook> {
  const t0 = Date.now();
  const pinned = o.pid || o.app ? null : appPin();
  const who = pinned ? { ...pinned, ...(o.title ? { title: o.title } : {}) } : o;
  if (!o.chrome && (pinned as any)?.chrome) return { ok: false, app: "Google Chrome", skipped: "chrome", why: L("크롬은 탭으로 읽음", "Chrome is read by tab"), ms: 0 };
  try {
    const { chrome, enhanced, waitMs, budgetMs, scope, max } = o;
    const r = await desktopAsync({ ...who, op: "read", ...(chrome ? { chrome } : {}), ...(enhanced ? { enhanced } : {}), ...(waitMs ? { waitMs } : {}), ...(budgetMs ? { budgetMs } : {}), ...(scope ? { scope } : {}), max: max ?? 40_000 });
    const base = { app: String(r.app ?? ""), bundle: String(r.bundle ?? ""), pid: Number(r.pid), how: String(r.how ?? ""), window: String(r.window ?? "") };
    if (r.skipped) return { ok: false, ...base, skipped: "chrome", why: L("크롬은 탭으로 읽음", "Chrome is read by tab"), ms: Date.now() - t0 };
    if (r.why && !r.text) return { ok: false, ...base, why: String(r.why), ms: Date.now() - t0 };
    return { ok: true, ...base, text: String(r.text ?? ""), more: Number(r.more ?? 0), nodes: Number(r.nodes ?? 0), ms: Date.now() - t0,
      onScreen: r.onScreen, windowId: r.windowId, web: r.web || undefined };
  } catch (e: any) {
    return { ok: false, why: e?.message === NO_AX() ? NO_AX() : `${L("앱 창을 읽지 못함", "Could not read the app window")}: ${String(e?.message ?? e).slice(0, 120)}`, ms: Date.now() - t0 };
  }
}

