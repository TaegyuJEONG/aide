// The user's OWN LinkedIn profile, with their yes, read once: nothing clicked, no other person's page. Only the page's own
// name, headline, about, experience and education are kept (profileOf). Two ways, the first that can work:
//   (a) their own browser: a NEW WINDOW, read through the accessibility tree (the page's own content only, never the toolbar),
//       and closed again, so the window they came from (the onboarding) is in front as before. A tab that stays in the
//       background cannot be read: the accessibility tree holds only the tab that is showing. Needs Aide.app's Accessibility.
//   (b) Aide's own browser (the one dedicated Chrome, a background tab of it). A sign-in is the user's: the tab is shown to
//       them, and Aide lets go of it until its address changes.
// The third way, when neither works, is theirs: More > Save to PDF on LinkedIn (first-job-things.ts picks the file up).
// AIDE_LINKEDIN_URL: the address of "my profile" (tests and the sample walk: a local sample page).
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import * as P from "./aide-paths.js";
import * as R from "./first-job-reach.js";
import { desktopAsync } from "./desktop.js";
import { raiseChrome } from "./dedicated.js";

const ME = () => process.env.AIDE_LINKEDIN_URL ?? "https://www.linkedin.com/in/me/";
export type Read = { ok: true; url: string; text: string; headline: string; took: string[]; how: "Your browser" | "Aide's browser" } | { ok: false; why: "stopped" | "signin" | "unreadable" };
export type Ways = { /** false: the user skipped, or the job is gone */ on: () => boolean; /** the sign-in is asked of the user */ signIn: (where: "yours" | "mine") => void | Promise<void> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WAIT_SIGNIN = () => Number(process.env.VS_LINKEDIN_SIGNIN_MS ?? 5 * 60_000);

/** A profile page's own address as a short link ("linkedin.com/in/name"), or "" */
export function profileLink(url: string): string {
  const m = /^https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(url);
  return m && m[1].toLowerCase() !== "me" ? `linkedin.com/in/${m[1]}` : "";
}
const wall = (url: string) => /linkedin\.com\/(?:login|uas\/|authwall|checkpoint|signup|$)/i.test(url);
const bare = (u: string) => u.split(/[?#]/)[0];
/** The sample page: only the very address that was given */
const isSample = (url: string) => !!process.env.AIDE_LINKEDIN_URL && bare(url) === bare(process.env.AIDE_LINKEDIN_URL);

// ---------------------------------------------------------------- what is taken from the page

/** LinkedIn's section headings in the interface languages: English, Korean, French */
const PART = {
  about: /^(about|소개|정보|infos|à propos)$/i,
  experience: /^(experience|경력|expérience)$/i,
  education: /^(education|학력|formation)$/i,
};
/** Any other block ends the one before it: other sections, other people, adverts, the page's foot */
const OTHER_PART = /^(activity|featured|licenses? (&|and) certifications|skills|recommendations|projects|volunteering|languages|interests|honors (&|and) awards|courses|publications|organizations|causes|services|people also viewed|others also viewed|people you may know|more profiles for you|explore premium profiles|suggested for you|you might like|profile language|public profile (&|and) url|promoted|ad|advertisement|accessibility|talent solutions|analytics|resources|활동|추천|추천서|자격증|라이선스 (및|&) 자격증|보유 ?기술|프로젝트|봉사 ?활동|언어|관심 ?분야|수상( 경력)?|다른 사람들이 (본|많이 본) 프로필|회원님을 위한 (추천 )?프로필|알 수도 있는 (사람|1촌)|프로필 언어|공개 프로필 (및|&) url|광고|접근성|분석|activité|sélection|licences et certifications|compétences|recommandations|projets|bénévolat|langues|centres d['’]intérêt|prix( et distinctions)?|autres profils (consultés|pour vous)|personnes également consultées|vous connaissez peut-être|langue du profil|profil public et url|sponsorisé|publicité|accessibilité|statistiques|ressources)$/i;
/** Words of the page's buttons */
const BUTTON = /^(show all.*|see all.*|(…|\.\.\.)? ?see more|edit|add|message|connect|follow|more|open to|add profile section|add section|enhance profile|show credential|모두 (보기|표시).*|(…|\.\.\.)? ?더 ?보기|편집|추가|메시지|1촌 ?맺기|팔로우|프로필 섹션 추가|프로필 개선|tout afficher.*|afficher tout.*|(…|\.\.\.)? ?voir plus|modifier|ajouter|se connecter|suivre|plus|ouvert à|ajouter une section au profil|améliorer le profil)$/i;
/** Beside the name, before the headline */
const BY_NAME = /^([·•]|[·•] ?(1st|2nd|3rd\+?|1촌|1er|2e)|1st|\(?(he|she|they)\/.*|verified|인증됨|vérifié|contact info|연락처 정보|coordonnées)$/i;
/** Only the owner is offered these on a profile */
const OWN = /\b(Add profile section|Add section|Enhance profile|Open to)\b|프로필 섹션 추가|프로필 개선|Ajouter une section au profil|Améliorer le profil|Ouvert à/;

export type Profile = { name: string; headline: string; about: string; experience: string; education: string; took: string[]; text: string };
/** The page's words, one piece per line, and its title ("(2) Sam Sample | LinkedIn"). Nothing else of the page is kept. */
export function profileOf(page: string, title: string): Profile {
  const lines = page.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter((l, i, a) => l && l !== a[i - 1]);
  const titled = title.replace(/^\(\d+\+?\) /, "").replace(/( \| LinkedIn\b| \().*$/, "").trim();
  const at = lines.indexOf(titled), name = at < 0 ? "" : titled;
  // under the name: the headline, then where they are
  const under = at < 0 ? [] : lines.slice(at + 1, at + 9).filter((l) => !BY_NAME.test(l) && !BUTTON.test(l) && l !== name);
  const headline = under[0] && !Object.values(PART).some((p) => p.test(under[0])) && !OTHER_PART.test(under[0]) ? under[0] : "";
  const place = headline && under[1] && !Object.values(PART).some((p) => p.test(under[1])) && !OTHER_PART.test(under[1]) ? under[1] : "";
  const part = (re: RegExp, most: number) => {
    const from = lines.findIndex((l) => re.test(l));
    if (from < 0) return "";
    const out: string[] = [];
    for (const l of lines.slice(from + 1)) {
      if (OTHER_PART.test(l) || Object.values(PART).some((p) => p !== re && p.test(l))) break;
      if (!BUTTON.test(l) && !re.test(l)) out.push(l);
    }
    return out.join("\n").slice(0, most);
  };
  const about = part(PART.about, 2500), experience = part(PART.experience, 6000), education = part(PART.education, 2000);
  const took = [name && "name", headline && "headline", about && "About", experience && "experience", education && "education"].filter(Boolean) as string[];
  const text = [name, headline, place, about && `\nAbout\n${about}`, experience && `\nExperience\n${experience}`, education && `\nEducation\n${education}`].filter(Boolean).join("\n");
  return { name, headline, about, experience, education, took, text };
}

// ---------------------------------------------------------------- (a) the user's browser

const app = () => join(homedir(), "Applications", "Aide.app");
const switchedOn = () => { try { return JSON.parse(readFileSync(join(P.meDir(), "permissions.json"), "utf8"))?.accessibility === true; } catch { return false; } };
/** Can the page be read in the user's own browser? */
// AIDE_BETA: the beta has no Aide.app switches of its own, so it reads in Aide's browser
export const inTheirBrowser = () => process.env.AIDE_BETA !== "1" && R.realHome() && !process.env.AIDE_LINKEDIN_URL && existsSync(app()) && switchedOn();

/** The keys, the screen and the window: a test gives its own */
export const hands = {
  desktop: (cmd: Record<string, unknown>) => desktopAsync(cmd, 10_000),
  /** a new window of the user's own Chrome: closing it later brings back the window they are in now */
  open: (url: string) => new Promise<boolean>((done) => execFile("open", ["-na", "Google Chrome", "--args", "--new-window", url], (e) => done(!e))),
  wake: async (pid: number) => { const { lookApp } = await import("./look.js"); await lookApp({ pid, chrome: true, enhanced: true, waitMs: 500, budgetMs: 2000 }); },
  every: 1500,
};
const CHROME = "com.google.Chrome";
const OTHER_BROWSER = /^(com\.apple\.Safari|org\.mozilla\.|com\.microsoft\.edgemac|company\.thebrowser\.|com\.brave\.)/;
const onLinkedIn = (url: string) => /^https:\/\/([a-z]+\.)?linkedin\.com\//i.test(url) || isSample(url);
type Front = { bundle: string; pid: number; url: string; title: string; text: string };

export async function theirs(w: Ways): Promise<Read> {
  const front = async (more: Record<string, unknown> = {}): Promise<Front> => (await hands.desktop({ op: "front_tab", ...more })) as Front;
  const before = await front().catch(() => null);
  if (!before || OTHER_BROWSER.test(before.bundle)) return { ok: false, why: "unreadable" };
  if (!(await hands.open(ME()))) return { ok: false, why: "unreadable" };
  let pid = 0, asked = false, end = Date.now() + 25_000, last = "", woke = false, again = false;
  try {
    while (w.on() && Date.now() < end) {
      await sleep(hands.every);
      // the new window is read by its app, also when the user has gone to another one meanwhile
      const p = await front({ ...(pid ? { pid } : {}), text: true, max: 60_000 }).catch(() => null);
      if (!p || p.bundle !== CHROME) continue;
      if (!onLinkedIn(p.url)) continue;
      pid = p.pid;
      if (wall(p.url)) {
        if (!asked) { asked = true; end = Date.now() + WAIT_SIGNIN(); await w.signIn("yours"); }
        continue;
      }
      const link = profileLink(p.url);
      // signed in, and somewhere else now (the feed): their own profile once more, in a window of its own
      if (!link) { if (asked && !again) { again = true; await close(pid); await hands.open(ME()); end = Date.now() + 25_000; } continue; }
      if ((p.text ?? "").length < 200) { if (!woke) { woke = true; await hands.wake(pid).catch(() => {}); } continue; }
      if (p.text !== last) { last = p.text; continue; }
      if (!OWN.test(p.text)) continue;
      const got = profileOf(p.text, p.title);
      return { ok: true, url: `https://www.${link}`, text: got.text, headline: got.headline, took: got.took, how: "Your browser" };
    }
    return { ok: false, why: !w.on() ? "stopped" : asked ? "signin" : "unreadable" };
  } finally { if (pid) await close(pid); }
}
/** Closes the window that was opened, and only that: the keys go to the app in front, so it must still be that LinkedIn page.
 *  Someone who has gone elsewhere meanwhile is not in it, and nothing is pressed. */
async function close(pid: number) {
  const p = (await hands.desktop({ op: "front_tab" }).catch(() => null)) as Front | null;
  if (p && p.bundle === CHROME && p.pid === pid && onLinkedIn(p.url)) await hands.desktop({ op: "key", keys: "cmd+w" }).catch(() => {});
}

// ---------------------------------------------------------------- (b) Aide's own browser

const LOOK = `JSON.stringify({ url: location.href, title: document.title, canonical: document.querySelector('link[rel=canonical]')?.href || '', password: !!document.querySelector('input[type=password]'), ready: document.readyState === 'complete', text: (document.querySelector('main') || document.body)?.innerText?.slice(0, 30000) || '' })`;

/** A windowless Chrome of a test's or the preview's: started here, ended with this process */
let own: { pid: number; port: number } | null = null;
const freePort = () => new Promise<number>((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
const version = async (port: number) => { try { return await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) })).json() as { webSocketDebuggerUrl: string }; } catch { return null; } };

/** Aide's own browser for this Aide home (the same one v2/ab.ts works in): a second Aide on this Mac (a test, the sample walk,
 *  a beta) never gets the first one's. Returns its port, or 0. */
async function browserPort(): Promise<number> {
  const usual = R.realHome() && P.AIDE_HOME() === join(homedir(), ".aide");
  const profile = process.env.VS_BROWSER_PROFILE ?? (usual ? new URL("../browser-data", import.meta.url).pathname : join(P.AIDE_HOME(), R.realHome() ? "browser-data" : "linkedin-sample"));
  const set = Number(process.env.AIDE_DEDICATED_CDP ?? process.env.VS_CDP_PORT ?? 0);
  // the one browser Aide always uses, started the one way (first-job-form-browser.ts)
  if (R.realHome()) return (await import("./first-job-form-browser.js")).port();
  if (own && await version(own.port)) return own.port;
  const port = set || await freePort();
  if (await version(port)) return port;
  const bin = process.env.VS_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (!existsSync(bin)) return 0;
  const p = spawn(bin, ["--headless=new", "--mute-audio", "--use-mock-keychain", "--password-store=basic", "--no-first-run", `--remote-debugging-port=${port}`, "--remote-allow-origins=*", `--user-data-dir=${profile}`], { stdio: "ignore" });
  p.unref();
  own = { pid: p.pid!, port };
  process.once("exit", closeOwn);
  for (let i = 0; i < 100; i++) { if (await version(port)) return port; await sleep(100); }
  return 0;
}
export function closeOwn() {
  if (!own) return;
  try { process.kill(own.pid, "SIGTERM"); } catch {}
  own = null;
}

/** One background tab of our own, read only: nothing is clicked or typed in it */
type Tab = { look: () => Promise<string>; go: (url: string) => Promise<void>; show: () => Promise<void>; close: () => Promise<void>;
  /** the sign-in is the user's: Aide detaches, and only the address and title are seen from outside */
  letGo: () => Promise<void>; outside: () => Promise<string>; back: () => Promise<void> };
async function openTab(port: number, url: string): Promise<Tab> {
  const ver = await version(port);
  if (!ver) throw new Error("Aide's browser does not answer");
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("no connection to Aide's browser")); setTimeout(() => rej(new Error("no connection to Aide's browser")), 5000); });
  let n = 0;
  const waiting = new Map<number, (v: any) => void>();
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); waiting.get(m.id)?.(m); waiting.delete(m.id); };
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((res, rej) => {
    const id = ++n, t = setTimeout(() => { waiting.delete(id); rej(new Error(`${method}: no answer`)); }, 10_000);
    waiting.set(id, (m) => { clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result); });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send("Target.createTarget", { url, background: true });
  let { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  return {
    letGo: async () => void (await send("Target.detachFromTarget", { sessionId }).catch(() => {})),
    outside: async () => { const t = (await send("Target.getTargetInfo", { targetId })).targetInfo; return `${t.url} ${t.title}`; },
    back: async () => { sessionId = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId; },
    look: async () => String((await send("Runtime.evaluate", { expression: LOOK, returnByValue: true }, sessionId))?.result?.value ?? ""),
    go: async (to) => void (await send("Page.navigate", { url: to }, sessionId)),
    /** the sign-in is the user's: the tab comes to the front */
    show: async () => {
      await send("Target.activateTarget", { targetId });
      if (R.realHome()) raiseChrome(port);
    },
    close: async () => { await send("Target.closeTarget", { targetId }).catch(() => {}); ws.close(); },
  };
}

async function mine(w: Ways): Promise<Read> {
  // under a test's or the preview's home there is no LinkedIn: only a sample page that was given
  if (!R.realHome() && !process.env.AIDE_LINKEDIN_URL) return { ok: false, why: "unreadable" };
  const port = await browserPort();
  if (!port) return { ok: false, why: "unreadable" };
  const tab = await openTab(port, ME());
  try {
    let asked = false, end = Date.now() + 30_000, last = "", again = 0, away: string | null = null;
    while (w.on() && Date.now() < end) {
      await sleep(1200);
      if (away !== null) {
        if ((await tab.outside()) === away) continue;
        away = null;
        await tab.back();
        continue;
      }
      let p: { url: string; title: string; canonical: string; password: boolean; ready: boolean; text: string };
      // a page on its way somewhere answers nothing: looked at again
      try { p = JSON.parse(await tab.look()); } catch { continue; }
      if (wall(p.url) || p.password) {
        if (!asked) { asked = true; end = Date.now() + WAIT_SIGNIN(); await tab.show(); await w.signIn("mine"); }
        // nothing of Aide's stays on the sign-in page
        await tab.letGo();
        away = await tab.outside();
        continue;
      }
      const link = profileLink(p.url) || (isSample(p.url) ? profileLink(p.canonical) : "");
      // signed in, and somewhere else now (the feed): back to their own profile, once or twice
      if (!link && asked && again < 2) { again++; await tab.go(ME()); end = Date.now() + 30_000; continue; }
      // their own page: what /in/me led to (the sample: the page given). The text has stopped growing
      if (link && p.ready && p.text.length > 100) {
        if (p.text === last) { const got = profileOf(p.text, p.title); return { ok: true, url: `https://www.${link}`, text: got.text, headline: got.headline, took: got.took, how: "Aide's browser" }; }
        last = p.text;
      }
    }
    return { ok: false, why: !w.on() ? "stopped" : asked ? "signin" : "unreadable" };
  } finally { await tab.close(); }
}

export async function readProfile(w: Ways): Promise<Read> {
  try {
    if (inTheirBrowser()) { const r = await theirs(w); if (r.ok || r.why === "stopped") return r; }
    return await mine(w);
  } catch (e: any) { console.log(`  (LinkedIn: ${e?.message ?? e})`); return { ok: false, why: "unreadable" }; }
}
/** "Open my profile": in the user's own browser, for Save to PDF */
export const openProfile = () => void execFile("open", [ME()], () => {});
