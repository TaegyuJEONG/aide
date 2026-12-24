// The page the user is looking at, read the moment the talk key goes down (2026-12-04, the user asked for this; agreed 2026-12-01, built 2026-12-04).
// Read through the Mac's accessibility tree (Aide.app's permission, look.ts lookApp): the whole page, below the fold too.
// No JavaScript from Apple Events and no debugging connection (2026-12-10: the user keeps both off). One Apple Events call
// asks only for the front app and the front tab's address and title. Read only: no focus change, no click, no input values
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
  const c = Application('Google Chrome');
  if (!c.running()) return JSON.stringify({ front, frontPid, error: 'chrome not running' });
  let w, t;
  try {
    if (q.win) { w = c.windows.byId(q.win); t = q.tab ? w.tabs.byId(q.tab) : w.activeTab(); }
    else { if (!c.windows().length) return JSON.stringify({ front, frontPid, error: 'no chrome window' }); w = c.windows[0]; t = w.activeTab(); }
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
      base.why = chrome.ok ? "크롬이 페이지의 접근성 트리를 내놓지 않음: 화면 사진으로 봐" : chrome.why;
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
  const head = isChrome(p.front) ? "" : `맨 앞 앱은 ${p.front || "알 수 없음"}이고 크롬은 뒤에 있어. 아래는 크롬 앞 창의 탭이야.\n`;
  if (!p.url) return `[크롬 탭 없음${p.front ? ` · 맨 앞 앱: ${p.front}` : ""}]`;
  const lines = [`[사용자가 말을 시작한 순간의 크롬 탭] ${String(p.title ?? "").slice(0, 120)} · ${String(p.url).slice(0, 200)}`];
  if (head) lines.push(head.trim());
  if (p.selected) lines.push(`[선택한 글] ${p.selected}`);
  if (p.error && !p.text) lines.push(`[탭 내용을 읽지 못했어: ${p.error}]`);
  else if (same) lines.push("[탭 내용: 지난 말 때와 같아]");
  else {
    const t = String(p.text ?? ""), cut = t.slice(0, max), left = t.length - cut.length + (p.more ?? 0);
    const how = "접근성 트리: 사람이 보는 그대로, 화면 아래와 페이지 안 창(iframe)까지";
    if (t) lines.push(`[탭 내용 · ${how}${left > 0 ? ` · 앞 ${cut.length}자, 뒤 ${left}자는 look으로` : ""}]\n${cut}`);
    if (p.controls?.length) lines.push(`[탭의 칸과 버튼]\n${p.controls.join("\n")}`);
  }
  return lines.join("\n");
}

function appBlock(p: Page, a: AppLook, same: boolean, max: number): string {
  const lines = [`[사용자가 말을 시작한 순간의 맨 앞 앱] ${a.app}${a.window ? ` · 창: ${String(a.window).slice(0, 120)}` : ""}${a.how === "under-aide" ? " (에이드 상자 바로 밑의 창)" : ""}`];
  if (!a.ok) lines.push(`[앱 창을 읽지 못했어: ${a.why}. 화면 사진으로 봐]`);
  else if (same) lines.push("[앱 화면: 지난 말 때와 같아]");
  else if (!a.text.trim()) lines.push("[앱 화면 · 접근성 트리: 이 앱은 글을 내놓지 않았어. 화면 사진으로 봐]");
  else {
    const cut = a.text.slice(0, max), left = a.text.length - cut.length + (a.more ?? 0);
    const off = a.onScreen === false ? " (이 창은 지금 화면에 없어: 다른 데스크톱이거나 숨겨짐)" : "";
    lines.push(`[앱 화면 · 접근성 트리: 화면에 보이는 부분, 앱이 내놓은 글 그대로${off}${left > 0 ? ` · 앞 ${cut.length}자, 뒤 ${left}자는 look으로` : ""}]\n${cut}`);
  }
  if (p.url) lines.push(`[뒤에 있는 크롬 탭] ${String(p.title ?? "").slice(0, 120)} · ${String(p.url).slice(0, 200)} (그 탭의 글은 look에 app "Chrome"으로)`);
  return lines.join("\n");
}

export const pageKey = (p: Page | null) => {
  const a = seenApp(p);
  if (a) return createHash("sha1").update(`app\n${a.app}\n${a.window ?? ""}\n${a.ok ? a.text : a.why}`).digest("hex");
  return p?.url ? createHash("sha1").update(`${p.url}\n${p.text ?? ""}`).digest("hex") : "";
};
