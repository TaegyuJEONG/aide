// browse: every role's own browser hand (2026-12-09, the user asked for this). The ladder's browser rungs for any role, not only the JobSearch Writer (chapter 03 'ladder'):
//   reading (WebFetch, curl) → Aide's own Chrome: the page's text, fields and buttons as the accessibility tree, pressed and
//   filled by ref → a picture of that tab (screenshot, then Read) → Opus. Never the user's Chrome (2026-12-10): a sign-in is
//   asked of the user in Aide's Chrome, brought in front by do "show" once they say yes.
// One page hand per call chain: the first call opens a background tab and answers "HAND: <name>"; later calls pass it.
// The hand is the same as an application's (src/v2/ab.ts openHand, bin/ab, cdpmux.mjs): the send and pay guards hold. On top,
// here: no typing into a password field, one request per site at a time with a 3-7 s gap, and a sign-in or security check
// is reported as the user's step ([사용자 몫], user's step) instead of being worked around.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as hand from "../v2/ab.js";
import { AIDE_HOME } from "../aide-memory.js";
import * as restartTabs from "../restart-tabs.js";

const SNAP_MAX = 12_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "click @e3", 'fill @e2 "two words"' → the command's words (quotes group words; no shell runs) */
export function words(s: string): string[] {
  const out: string[] = [];
  for (const m of String(s ?? "").matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g)) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2] ?? m[3]);
  return out;
}

/** commands a page hand does not run (bin/ab refuses sends and payments itself) */
export function refused(args: string[]): string {
  const c = (args[0] ?? "").toLowerCase();
  if (["close", "connect", "quit", "install", "cookies", "storage", "set", "state", "auth"].includes(c)) return `'${c}' is not used by a research hand.`;
  if (c === "tab" && /^(close|new)$/.test(args[1] ?? "")) return "Aide opens and closes tabs. Give a new address with url.";
  if (/^(open|goto|navigate)$/.test(c) && !/^https?:\/\//i.test(args[1] ?? "")) return "Only http(s) addresses can be opened.";
  return "";
}

/** one request per site at a time, 3-7 s apart (the user's rule for scraping, 2026-11-23) */
const lastAt = new Map<string, number>();
export async function polite(host: string, now = Date.now, wait = sleep) {
  if (!host) return;
  const gap = 3000 + Math.floor(Math.random() * 4000), last = lastAt.get(host) ?? 0;
  if (now() - last < gap) await wait(gap - (now() - last));
  lastAt.set(host, now());
}
const hostOf = (u: string) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return ""; } };

/** What a person would have to do on the page (the same signs as main.ts USER_STEP_JS, read-only) */
const STEP_JS = `/*aide:read*/(() => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== 'hidden'; };
  const q = (s) => [...document.querySelectorAll(s)].filter(vis);
  const head = (document.title + ' ' + q('h1, h2').map((e) => e.innerText).join(' ')).slice(0, 400);
  const check = /security check|verify you are human|are you a robot|checking your browser|just a moment|attention required/i.test(head)
    || q('iframe').some((f) => /recaptcha\\/(api2|enterprise)\\/anchor|hcaptcha\\.com|challenges\\.cloudflare\\.com/i.test(f.src || ''));
  const login = q('input[type=password]').length > 0 || /\\/(log-?in|sign-?in|signin|auth|session\\/new)(\\/|\\?|$)/i.test(location.pathname);
  return JSON.stringify({ need: check ? 'check' : login ? 'login' : '', url: location.href.slice(0, 300), title: document.title.slice(0, 160) }); })()`;

function run(wrapper: string, args: string[], ms = 60_000): Promise<{ code: number; out: string }> {
  return new Promise((res) => execFile(wrapper, args, { timeout: ms, maxBuffer: 8 << 20, env: { ...process.env, AIDE_HOME: AIDE_HOME() } },
    (e: any, so, se) => res({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out: `${so ?? ""}${se ?? ""}` })));
}

/** tests: stand-ins for the Chrome side */
export type BrowseDeps = { raise?: (target: string, port?: number) => Promise<{ ok: boolean; why?: string }>; open?: typeof hand.openHand;ab?: (wrapper: string, args: string[]) => Promise<{ code: number; out: string }>; find?: (name: string) => hand.Hand | undefined };

/** Cookie banners (measured: several news, job and funding sites hid their filters behind one): Aide presses only the
 *  refusing button (refuse all, only necessary, continue without accepting), never accept. A banner with no way to refuse is the
 *  user's choice ([사용자 몫: 쿠키 동의], user's step: cookie consent). Read from the accessibility tree, so a banner in its own frame is found too. */
export const REFUSE = /^(tout refuser|refuser( tout| tous les cookies)?|continuer sans accepter|reject( all)?( cookies)?|decline( all)?|deny( all)?|only (necessary|essential)( cookies)?|use necessary cookies only|necessary cookies only|allow (only )?necessary( cookies)?|continue without accepting|alle ablehnen|ablehnen|nur notwendige|rechazar( todo)?|rifiuta( tutto)?|모두 거부|거부|필수만 허용|필수 쿠키만|すべて拒否|拒否する|拒否)\s*[.!→›>]?\s*$/i;
const ACCEPT = /^(tout accepter|accepter( et (fermer|continuer)| tout)?|accept( all)?( cookies)?|agree|i agree|allow all|alle akzeptieren|akzeptieren|aceptar|accetta|모두 동의|동의|すべて同意|同意する)\s*[.!→›>]?\s*$/i;
export function cookieButtons(tree: string): { refuse?: string; accept?: string } {
  const out: { refuse?: string; accept?: string } = {};
  for (const l of tree.split("\n")) {
    const m = /^\s*- (?:button|link) "([^"]+)" \[ref=(e\d+)\]/.exec(l); if (!m) continue;
    if (!out.refuse && REFUSE.test(m[1].trim())) out.refuse = `@${m[2]}`;
    if (!out.accept && ACCEPT.test(m[1].trim())) out.accept = `@${m[2]}`;
  }
  return out;
}
async function refuseCookies(h: hand.Hand, ab: NonNullable<BrowseDeps["ab"]>): Promise<string> {
  const t = (await ab(h.wrapper, ["snapshot", "-i"])).out, b = cookieButtons(t);
  if (b.refuse) { const r = await ab(h.wrapper, ["click", b.refuse]); return r.code === 0 ? "Cookie window: closed it by pressing reject (accept is never pressed)." : ""; }
  if (b.accept) return "[For the user: cookie consent] This cookie window has no reject option. Do not accept; try whatever is covered with screenshot and clickxy, and if you are still blocked, tell the user in one sentence.";
  return "";
}
/** right after a page opens: a bot check that clears by itself (Cloudflare "just a moment", measured on Product Hunt) is waited out once */
async function afterOpen(h: hand.Hand, ab: NonNullable<BrowseDeps["ab"]>): Promise<string[]> {
  const notes: string[] = [];
  if (parseStep((await ab(h.wrapper, ["eval", STEP_JS])).out).need === "check") { await sleep(8000); notes.push("It was a security check screen, so waited 8 seconds."); }
  const c = await refuseCookies(h, ab); if (c) notes.push(c);
  return notes;
}

/** clickxy: picture pixels per page pixel, from the hand's last screenshot */
const scaleOf = new Map<string, number>();
/** a PNG's width from its header (0 when it is not a PNG) */
export function pngWidth(file: string): number {
  try { const b = readFileSync(file); return b.toString("ascii", 1, 4) === "PNG" ? b.readUInt32BE(16) : 0; } catch { return 0; }
}

const parseStep = (raw: string): any => { const t = raw.trim(); try { const v = JSON.parse(t); return typeof v === "string" ? JSON.parse(v) : v; } catch { return {}; } };

/** The browse tool. a: { url, do, where, hand, close } */
export async function browse(a: any, d: BrowseDeps = {}): Promise<string> {
  const ab = d.ab ?? ((w, x) => run(w, x));
  const find = d.find ?? ((n: string) => hand.hands().find((x) => x.name === n && (x.kind === "browse" || x.from === "browse"))); // also one a Writer's application took over
  const url = String(a?.url ?? "").trim(), cmd = words(String(a?.do ?? ""));
  let h = a?.hand ? find(String(a.hand).trim()) : undefined;
  if (a?.hand && !h) return `Error: unknown hand ${a.hand} (it is closed or belongs to another task). Give a url to open a new one.`;
  if (/^(yes|true|1|네)$/i.test(String(a?.close ?? ""))) {
    if (!h) return "There is no hand to close.";
    await hand.closeBrowse(h.name);
    return `Closed hand ${h.name} and its tab.`;
  }
  if (!h && !url) return "Error: give a url the first time (that address opens in a background tab). To continue, give hand.";
  const bad = refused(cmd); if (bad) return `Refused: ${bad}`;
  // password fields are the user's (a sign-in is asked of the user, never typed)
  if (h && /^(fill|type)$/i.test(cmd[0] ?? "") && cmd[1]) {
    const t = await ab(h.wrapper, ["get", "attr", cmd[1], "type"]);
    if (/password/i.test(t.out)) return "Refused: the user types into password fields themselves. Write in one sentence in the final report that a sign-in is needed.";
  }
  const notes: string[] = [];
  if (!h) {
    await polite(hostOf(url));
    const o = await (d.open ?? hand.openHand)(url, "", { where: "dedicated", kind: "browse" });
    if (!o.ok) return `Error: could not open a tab in Aide's Chrome (${o.why}). Go to the next rung.`;
    h = o.hand;
    notes.push("Opened in a background tab of Aide's Chrome.");
  } else if (url) {
    await polite(hostOf(url));
    const r = await ab(h.wrapper, ["open", url]);
    if (r.code !== 0) notes.push(`Open: ${r.out.trim().slice(0, 300)}`);
  }
  if (!h.name) return "Error: there is no hand.";
  if (url) notes.push(...await afterOpen(h, ab));
  let shot = "";
  if (/^show$/i.test(cmd[0] ?? "")) { // the user said yes to seeing it (a sign-in): that tab in front
    const r = await (d.raise ?? hand.raise)(h.target, h.mux);
    notes.push(r.ok ? "show → Brought that tab in Aide's Chrome to the front for the user. Ask them in one sentence to log in there." : `show → failed: ${r.why ?? "?"}`);
  } else if (cmd.length) {
    if (/^(click|clickxy|dblclick|check|uncheck|press|select|pick|find|mouse|back|forward|reload|open|goto|navigate)$/i.test(cmd[0])) await polite(hostOf(h.url));
    if (/^screenshot$/i.test(cmd[0])) {
      const dir = join(AIDE_HOME(), "work", "shots"); mkdirSync(dir, { recursive: true });
      shot = join(dir, `${h.name}-${Date.now()}.png`);
      const r = await ab(h.wrapper, ["screenshot", ...(cmd.includes("--full") ? ["--full"] : []), shot]);
      if (r.code !== 0) { notes.push(`Screenshot: ${r.out.trim().slice(0, 300)}`); shot = ""; }
      else { // the picture's pixels against the page's: clickxy takes the picture's own pixels (rung ③, computer use)
        const px = pngWidth(shot), vw = Number((await ab(h.wrapper, ["eval", "innerWidth"])).out.trim().replace(/"/g, "")) || 0;
        if (px && vw) scaleOf.set(h.name, px / vw);
        notes.push(`Picture width ${px || "?"}px. To press something you see, use do "clickxy X Y" (pixel coordinates in the picture, as they are); to enter text, press that field with clickxy, then do "keyboard type \"text\"".`);
      }
    } else if (/^clickxy$/i.test(cmd[0])) { // a click at a point of the picture, as a person's mouse (the send guard holds it like any press)
      const x = Number(cmd[1]), y = Number(cmd[2]), k = scaleOf.get(h.name) ?? 1;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return "Refused: clickxy X Y (pixel coordinates in the picture, two numbers).";
      const px = Math.round(x / k), py = Math.round(y / k);
      const m = await ab(h.wrapper, ["mouse", "move", String(px), String(py)]);
      const dn = m.code === 0 ? await ab(h.wrapper, ["mouse", "down"]) : m;
      const up = dn.code === 0 ? await ab(h.wrapper, ["mouse", "up"]) : dn;
      notes.push(`clickxy ${x} ${y} (page ${px},${py}) → ${up.code === 0 ? "done" : `failed: ${up.out.trim().slice(0, 300)}`}`);
    } else {
      let r = await ab(h.wrapper, cmd);
      // measured 2026-12-09 (scripts/measure-ladder.mts): a ref below the fold, or under a cookie banner, was not pressed
      if (/^(click|dblclick|check|uncheck)$/i.test(cmd[0]) && cmd[1] && r.code !== 0 && /outside the viewport|is covered by/i.test(r.out)) {
        const fix = /is covered by/i.test(r.out) ? await refuseCookies(h, ab) : "";
        if (fix) notes.push(fix);
        await ab(h.wrapper, ["scrollintoview", cmd[1]]);
        const again = await ab(h.wrapper, cmd);
        if (again.code === 0) r = { code: 0, out: `${again.out.trim()} (${fix ? "closed the cookie window and " : "moved it into view and "}pressed again)` };
        else r = { code: again.code, out: `${again.out.trim()}\n↳ It can't be pressed through the tree: look at a screenshot and press it with clickxy.` };
      }
      const max = /^snapshot$/i.test(cmd[0]) ? SNAP_MAX : 1500, o = r.out.trim();
      notes.push(`${cmd.join(" ")} → ${r.code === 0 ? "ok" : "failed"}${o ? `: ${o.slice(0, max)}${o.length > max ? "\n… (truncated: use -s <CSS> for just a part, or scroll)" : ""}` : ""}`);
    }
  }
  // the page as it is now: whether a person must step in, then its text and controls as the accessibility tree
  const step = parseStep((await ab(h.wrapper, ["eval", STEP_JS])).out);
  const head = [`HAND: ${h.name} (background tab in ${hand.handWhere(h) === "user" ? "the user's Chrome" : "Aide's Chrome"})`, `To continue with Bash: AB=${h.wrapper}; $AB snapshot -c`,
    step.url ? `URL: ${step.url}` : "", step.title ? `Title: ${step.title}` : "", ...notes].filter(Boolean);
  if (step.need === "check") head.push("[User's part: security check / CAPTCHA] Stop on this site. Don't try to solve it; write in one sentence in your final report that the user has to solve it in this tab.");
  if (step.need === "login") head.push(`[User's part: login] Don't enter a password or sign up. Don't give up saying you couldn't see it, and don't close this hand (${h.name}). Ask the user in one sentence: "<site> requires a login. Should I bring the login screen in Aide's Chrome to the front?" (If you are a role, end with that question as your final report, with "§답 Open the screen | Later", and the hand name in §맥락.) If they say yes, call browse with hand "${h.name}", do "show" to bring it up, and once they say they've logged in, continue with the same hand.`);
  if (shot) return `${head.join("\n")}\n[Screenshot: ${shot}] Open it with Read.`;
  if (/^snapshot$/i.test(cmd[0] ?? "")) return head.join("\n"); // its tree is already in the note
  const tree = (await ab(h.wrapper, ["snapshot", "-c"])).out.trim();
  return `${head.join("\n")}\n[Page (accessibility tree: text, plus @ref for fields and buttons. Next, pass "click @e3", "fill @e2 \\"text\\"", "scroll down 800", or "screenshot" in do. If something isn't in the tree or clicking it doesn't work, look at a screenshot and use "clickxy X Y")]\n${tree.length > SNAP_MAX ? `${tree.slice(0, SNAP_MAX)}\n… (truncated: use do "snapshot -c -s <CSS>" for just a part, or scroll)` : tree || "(empty page: look again shortly with do \"wait 2000\", or take a screenshot)"}`;
}

/** Page hands left from before a restart are closed (nobody continues them), except an application a Writer filled with
 *  browse: a tab with filled fields is kept and becomes the application's hand (src/restart-tabs.ts, 2026-12-09, Initech). */
export async function closeStale(probe?: restartTabs.Probe): Promise<void> {
  for (const h of hand.hands()) {
    if (h.kind !== "browse") continue;
    const a = hand.handAlive(h.name) ? await restartTabs.isApplication(h, probe).catch(() => null) : null;
    if (a?.app) { hand.claimBrowse(h.name); continue; }
    await hand.closeBrowse(h.name).catch(() => {});
  }
}
