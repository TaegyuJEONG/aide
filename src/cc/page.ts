// The page the user is looking at, read the moment the talk key goes down (2026-12-04, the user asked for this; agreed 2026-12-01, built 2026-12-04).
// Read through the Mac's accessibility tree (Aide.app's permission, look.ts lookApp): the whole page, below the fold too.
// No JavaScript from Apple Events and no debugging connection (2026-12-10: the user keeps both off). Chrome gets no Apple
// Event at all (2026-12-29): macOS would ask "Aide wants to control Google Chrome", and the tree has the address and title
// too. Only a pinned tab (tests) is asked for by one. Read only: no focus change, no click, no input values
// (a password or what the user typed is not sent anywhere).
import { createHash } from "node:crypto";
import { runJxaViaHelper } from "../stage.js";
import { lookApp, type AppLook } from "../look.js";
import { NO_AX } from "../cant-see.js";

/** rung "a11y": the accessibility tree (what a person sees). why: why there is no text. */
export type Page = { front: string; url?: string; title?: string; text?: string; more?: number; controls?: string[]; selected?: string; error?: string; ms: number;
  rung?: "a11y"; why?: string;
  /** the front app when it is not Chrome (2026-12-04): its window read like a screen reader reads it (look.ts lookApp) */
  app?: AppLook;
  /** macOS has not let Aide read windows: said plainly instead of an empty tab */
  noAccess?: boolean };

export const PAGE_MAX = 12_000; // characters of visible text (about 3–4k tokens); the rest is counted, not sent

const JXA = `ObjC.import('AppKit');
function run(argv) {
  const q = JSON.parse(argv[0]);
  const fa = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  const front = fa.isNil() ? '' : ObjC.unwrap(fa.localizedName);
  const frontPid = fa.isNil() ? 0 : fa.processIdentifier;
  if (!q.win) return JSON.stringify({ front, frontPid });
  const c = Application('Google Chrome');
  if (!c.running()) return JSON.stringify({ front, frontPid, error: 'chrome not running' });
  let w, t;
  try {
    w = c.windows.byId(q.win); t = q.tab ? w.tabs.byId(q.tab) : w.activeTab();
    return JSON.stringify({ front, frontPid, url: t.url(), title: t.title() });
  } catch (e) { return JSON.stringify({ front, frontPid, error: 'tab not found' }); }
}`;

/** AIDE_CHROME_PIN="WIN" or "WIN:TAB" names that tab instead of the front window's active one (tests, night runs). */
function pin(): { win?: number; tab?: number } {
  const p = process.env.AIDE_CHROME_PIN; if (!p) return {};
  const [w, t] = p.split(":"); return { win: Number(w) || undefined, tab: Number(t) || undefined };
}

/** The page's own part of a Chrome window's tree: from the web area on, without the toolbar before it and the tab strip
 *  after it, and without what is typed in a field. */
export function webText(tree: string): string {
  const lines = tree.split("\n");
  const from = lines.findIndex((l) => l.startsWith("[웹 페이지] "));
  let to = lines.length;
  for (let i = lines.length - 1; i > from; i--) if (/^\[(고르기|버튼)\] (Tab search|Search tabs|탭 검색)/.test(lines[i])) { to = i; break; }
  return lines.slice(from + 1, to).map((l) => l.replace(/^(\[칸\] [^:]*): .*$/, "$1")).join("\n");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The Chrome window as a person reads it. Chrome builds a page's tree only once something asks for it: the first read can
 *  hold the toolbar only, so it is asked to (enhanced) and read again. */
async function readChrome(who: { pid?: number; app?: string; title?: string }, read: typeof lookApp): Promise<AppLook> {
  const o = { ...(who.pid || who.app ? who : { app: "Google Chrome", ...who }), chrome: true, scope: "all" as const, max: LOOK_MAX, budgetMs: 3000 };
  let a = await read(o);
  for (let i = 0; i < 3 && a.ok && !a.web; i++) { await sleep(500); a = await read({ ...o, enhanced: true, waitMs: 500 }); }
  return a;
}

export type ReadDeps = { jxa?: typeof runJxaViaHelper; read?: typeof lookApp };

/** app: which app window to read besides Chrome (default: the front app, or the one right under Aide's box); false: Chrome's tab */
export async function readPage(max = PAGE_MAX, o: { app?: { pid?: number; app?: string; title?: string; scope?: "visible" | "all" } | false } = {}, d: ReadDeps = {}): Promise<Page> {
  const t0 = Date.now();
  const jxa = d.jxa ?? runJxaViaHelper, read = d.read ?? lookApp;
  let noAccess = false;
  const out = await jxa(JXA, JSON.stringify(pin())).catch((e) => { noAccess = e?.message === "ACCESS"; return JSON.stringify({ front: "", error: noAccess ? NO_AX() : String(e?.message ?? e).slice(0, 120) }); });
  const r = JSON.parse((out || "{}").normalize("NFC")); // Apple Events hands Korean back decomposed (ᄏ+ᅡ+ᆫ): make it one syllable again
  const base: Page = { front: String(r.front ?? ""), url: r.url, title: r.title, error: r.error, ms: 0 };
  const named = !!(o.app && (o.app.app || o.app.pid || o.app.title));
  // the tab itself is wanted: Chrome is in front, or it was asked for by name
  let chrome: AppLook | null = null;
  if (isChrome(base.front) && !named) chrome = await readChrome({ pid: r.frontPid || undefined }, read).catch(() => null);
  else if (o.app === false) chrome = await readChrome({}, read).catch(() => null);
  else {
    let app = await read(o.app ?? {}).catch(() => null);
    // Chrome under Aide's own box (the user is typing there), or named: its tab, read the same way
    if (app && !app.ok && app.skipped === "chrome") chrome = await readChrome({ pid: app.pid || undefined }, read).catch(() => null);
    else if (app) base.app = app;
  }
  if (chrome) {
    if (chrome.ok && chrome.web) {
      const text = webText(chrome.text);
      Object.assign(base, { url: chrome.web, title: chrome.window.replace(/ - (Google )?Chrome( - .*)?$/, "") || base.title, text, more: chrome.more, rung: "a11y", error: undefined });
    } else {
      base.why = chrome.ok ? "Chrome does not expose the page's accessibility tree: look at it with a screenshot" : chrome.why;
      base.error ??= base.why;
    }
  }
  if (noAccess) Object.assign(base, { noAccess, app: undefined });
  base.ms = Date.now() - t0;
  return base;
}

/** what look() keeps: a whole posting (LinkedIn's runs past 12k with the job list before it); the main is told PAGE_MAX of it */
export const LOOK_MAX = 40_000;

const isChrome = (front: string) => /chrome/i.test(front);

/** The app the user is looking at, when it is not Chrome (Chrome is read as a tab). */
export const seenApp = (p: Page | null | undefined): AppLook | null => (p?.app && !(p.app as any).skipped && p.app.app ? p.app : null);

/** The app or page in front, for a request that names no project (src/user-projects.ts choose). Nothing after 3 seconds. */
export const frontNow = (): Promise<{ app?: string; window?: string; url?: string } | null> => Promise.race([
  readPage(200).then((p) => { const a = seenApp(p); return { app: a?.app ?? p.front, window: a?.window, url: a ? undefined : p.url }; }).catch(() => null),
  new Promise<null>((r) => setTimeout(() => r(null), 3000).unref?.())]);

/** What the main is told about the screen. `same` = the same page as the last turn: only a short line, so the session does not
 *  carry the same 12k characters again on every turn. `max`: how much text (the look tool gives more). */
export function pageBlock(p: Page, same: boolean, max = PAGE_MAX): string {
  if (p.noAccess) return `[${NO_AX()}]`;
  const app = seenApp(p);
  if (app) return appBlock(p, app, same, max);
  const head = isChrome(p.front) ? "" : `The frontmost app is ${p.front || "unknown"} and Chrome is behind it. Below is the tab of Chrome's front window.\n`;
  if (!p.url) return `[No Chrome tab${p.front ? ` · frontmost app: ${p.front}` : ""}]`;
  const lines = [`[Chrome tab at the moment the user started speaking] ${String(p.title ?? "").slice(0, 120)} · ${String(p.url).slice(0, 200)}`];
  if (head) lines.push(head.trim());
  if (p.selected) lines.push(`[Selected text] ${p.selected}`);
  if (p.error && !p.text) lines.push(`[Could not read the tab content: ${p.error}]`);
  else if (same) lines.push("[Tab content: same as at the last utterance]");
  else {
    const t = String(p.text ?? ""), cut = t.slice(0, max), left = t.length - cut.length + (p.more ?? 0);
    const how = "accessibility tree: exactly what a person sees, including below the screen and in-page frames (iframes)";
    if (t) lines.push(`[Tab content · ${how}${left > 0 ? ` · first ${cut.length} chars, use look for the remaining ${left}` : ""}]\n${cut}`);
    if (p.controls?.length) lines.push(`[Fields and buttons in the tab]\n${p.controls.join("\n")}`);
  }
  return lines.join("\n");
}

function appBlock(p: Page, a: AppLook, same: boolean, max: number): string {
  const lines = [`[Frontmost app at the moment the user started speaking] ${a.app}${a.window ? ` · window: ${String(a.window).slice(0, 120)}` : ""}${a.how === "under-aide" ? " (the window directly under the Aide box)" : ""}`];
  if (!a.ok) lines.push(`[Couldn't read the app window: ${a.why}. Look at the screenshot]`);
  else if (same) lines.push("[App screen: same as at the last utterance]");
  else if (!a.text.trim()) lines.push("[App screen · accessibility tree: this app exposed no text. Look at the screenshot]");
  else {
    const cut = a.text.slice(0, max), left = a.text.length - cut.length + (a.more ?? 0);
    const off = a.onScreen === false ? " (this window is not on screen right now: it's on another desktop or hidden)" : "";
    lines.push(`[App screen · accessibility tree: the part visible on screen, text exactly as the app exposes it${off}${left > 0 ? ` · first ${cut.length} chars, use look for the remaining ${left}` : ""}]\n${cut}`);
  }
  if (p.url) lines.push(`[Chrome tab behind] ${String(p.title ?? "").slice(0, 120)} · ${String(p.url).slice(0, 200)} (for that tab's text, call look with app "Chrome")`);
  return lines.join("\n");
}

export const pageKey = (p: Page | null) => {
  const a = seenApp(p);
  if (a) return createHash("sha1").update(`app\n${a.app}\n${a.window ?? ""}\n${a.ok ? a.text : a.why}`).digest("hex");
  return p?.url ? createHash("sha1").update(`${p.url}\n${p.text ?? ""}`).digest("hex") : "";
};
