// What counts as a form and what is the user's sign-in (src/first-job-form*.ts), on local pages in a real Chrome with no
// window, on a throwaway home. A local page stands in for Google (VS_FORM_PROVIDERS): it reports what it can see of Aide.
//   npx tsx scripts/test-first-job-signin.mts      (SHOTS=<folder>: a picture of each page)
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failed = 0, total = 0;
const ok = (name: string, cond: unknown, more: unknown = "") => { total++; console.log(`${cond ? "✓" : "✗"} ${name}${!cond && more !== "" ? ` (${JSON.stringify(more)?.slice(0, 600)})` : ""}`); if (!cond) failed++; };
const root = realpathSync(mkdtempSync(join(tmpdir(), "signin-"))), HOME = join(root, "home");
mkdirSync(join(HOME, ".aide", "me"), { recursive: true });
Object.assign(process.env, { HOME, AIDE_HOME: join(HOME, ".aide"), VS_FORM_HEADLESS: "1", VS_FORM_PROVIDERS: "/provider" });
for (const k of ["VS_CDP_PORT", "AIDE_DEDICATED_CDP", "VS_BROWSER_PROFILE"]) delete process.env[k];

const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:16px sans-serif;margin:40px}label,input,select,textarea{display:block;margin:6px 0}</style><body>${body}`;
const field = (label: string, more = "") => `<label>${label}<input ${more}></label>`;
const PAGES: Record<string, string> = {
  "/google-only": page("Campus", `<header><a href="#">Log in</a></header><h1>Welcome</h1><button type="button">Continue with Google</button>`),
  "/password": page("Account", `<h1>Sign in</h1><form>${field("Email", 'type="email"')}${field("Password", 'type="password"')}<button>Sign in</button></form>`),
  "/send-code": page("Campus", `<h1>Join Frontier</h1><form>${field("Email", 'type="email"')}<button>Send code</button></form>`),
  "/code": page("Campus", `<h1>Check your email</h1><p>We sent you a code.</p>${field("Code", 'autocomplete="one-time-code"')}<button>Continue</button>`),
  "/sign-up": page("Create account", `<h1>Create your account</h1><form>${field("Name")}${field("Email", 'type="email"')}${field("Password", 'type="password"')}<button>Sign up</button></form>`),
  "/steps": page("Apply", `<h1>Apply: step 1 of 3</h1><form>${field("Company name")}<button type="button">Next</button></form>`),
  "/inner": page("Form", `<form>${field("Full name")}<label>What are you making?<textarea></textarea></label><button>Submit</button></form>`),
  "/frame": page("Apply", `<h1>Application</h1><iframe src="/inner" width="600" height="400"></iframe>`),
  "/late": page("Apply", `<header><button type="button">Log in</button></header><h1>Application</h1><div id="f">Loading</div><script>setTimeout(() => (document.getElementById("f").innerHTML = '<form><label>Full name<input></label><label>What are you making?<textarea></textarea></label><button>Submit</button></form>'), 2500)</script>`),
  // what Google's first page holds: one address box, a list of languages, Next. Counted as a form before 2026-12-28
  "/identifier": page("Sign in", `<h1>Sign in</h1>${field("Email or phone", 'type="email"')}<select aria-label="Language"><option>English (United States)</option><option>Deutsch</option><option>Français</option><option>한국어</option></select><button type="button">Next</button>`),
  "/provider": page("Sign in with the provider", `<h1>Sign in</h1><form>${field("Email or phone", 'type="email" id="e"')}</form><script>
    setTimeout(() => fetch("/report?wd=" + navigator.webdriver + "&aide=" + !!window.__aideNoSubmit + "&v=" + document.getElementById("e").value.length + "&popup=" + !!window.opener), 700);
    if (window.opener) setTimeout(() => { localStorage.setItem("in", "1"); window.close(); }, 3500);</script>`),
  // the site's own button goes to the provider a moment later (the user's press)
  "/leave": page("Campus", `<h1>Welcome</h1><button type="button">Continue with Google</button><script>setTimeout(() => (location.href = "/provider"), 3000)</script>`),
  // a popup, and afterwards the SAME address shows the form
  "/popup": page("Campus", `<h1 id="h">Welcome</h1><div id="c"><button type="button" id="go">Continue with Google</button></div><script>
    if (localStorage.getItem("in")) { document.getElementById("c").innerHTML = '<form><label>Full name<input></label><label>What are you making?<textarea></textarea></label></form>'; document.title = "Apply"; }
    document.getElementById("go")?.addEventListener("click", () => window.open("/provider", "p", "width=400,height=500"));
    window.addEventListener("storage", () => location.reload());</script>`),
};
const reports: URLSearchParams[] = [];
const server = createServer((q, r) => {
  const u = new URL(q.url!, "http://x");
  if (u.pathname === "/report") { reports.push(u.searchParams); return r.end(); }
  r.writeHead(PAGES[u.pathname] ? 200 : 404, { "content-type": "text/html; charset=utf-8" }); r.end(PAGES[u.pathname] ?? "not found");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${(server.address() as any).port}`;

const B = await import("../src/first-job-form-browser.ts");
const Pg = await import("../src/first-job-form-page.ts");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wait = async (c: () => unknown, ms = 12_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await c()) return true; await sleep(150); } return false; };

let have: string | undefined;
const open = async (path: string) => { const o = await B.openTab(BASE + path, have); have = o.tab.target; await sleep(600); return o.tab; };
const shots = process.env.SHOTS;
const look = async (path: string) => { const tab = await open(path), s = await Pg.look(tab); if (shots) await B.shot(tab, join(shots, `signin${path.replace("/", "-")}.jpg`)); return s; };
try {
  for (const [path, kind] of [["/google-only", "signin"], ["/password", "signin"], ["/send-code", "signin"], ["/code", "code"], ["/sign-up", "signin"], ["/identifier", "signin"]]) {
    const s = await look(path);
    ok(`${path}: the user's to pass, not a form, nothing to type into`, s.kind === kind && s.hard && !s.fields.length, [s.kind, s.hard, s.fields.map((f) => f.label)]);
  }
  for (const [path, n] of [["/steps", 1], ["/frame", 2]] as const) {
    const s = await look(path);
    ok(`${path}: a form`, s.kind === "form" && s.fields.length === n, [s.kind, s.fields.map((f) => f.label)]);
  }
  let tab = await open("/late");
  const early = await Pg.look(tab);
  ok("/late: before its form is there it is not taken as the user's sign-in", !early.hard && early.kind !== "form", [early.kind, early.hard]);
  ok("... and the form is seen once it has loaded", await wait(async () => (await Pg.look(tab)).kind === "form"));

  const t = await open("/inner");
  ok("Aide's browser does not mark itself as automated", (await B.call("Runtime.evaluate", { expression: "navigator.webdriver", returnByValue: true }, (await B.frames(t))[0].sid)).result.value === false);

  // the site's button leads to the provider while Aide has let go
  tab = await open("/leave");
  const s = await Pg.look(tab);
  await B.letGo(tab);
  const mark = (await B.outside(tab)).mark;
  ok("after letting go, the move to the provider is seen from outside", s.hard && await wait(async () => (await B.outside(tab)).signingIn), s);
  await wait(() => reports.length);
  const r = reports[0];
  ok("the provider's page sees no automation, nothing of Aide's, and nothing typed", r?.get("wd") === "false" && r.get("aide") === "false" && r.get("v") === "0", r?.toString());
  const away = await Pg.look(tab);
  const info = (await B.call("Target.getTargetInfo", { targetId: tab.target })).targetInfo;
  ok("looking while the provider is in front attaches to nothing", away.kind === "signin" && away.hard && info.attached === false && (await B.outside(tab)).mark !== mark, [away.kind, info.attached]);

  // a popup sign-in: seen from outside, never attached; when it closes, the same address holds the form
  reports.length = 0;
  tab = await open("/popup");
  await B.call("Runtime.evaluate", { expression: "localStorage.clear()" }, (await B.frames(tab))[0].sid);
  await B.call("Runtime.evaluate", { expression: "document.getElementById('go').click()", userGesture: true }, (await B.frames(tab))[0].sid);
  await B.letGo(tab);
  ok("a sign-in popup is seen", await wait(async () => (await B.outside(tab)).signingIn));
  const during = (await B.outside(tab)).mark;
  await wait(() => reports.length);
  ok("... it sees nothing of Aide's", reports[0]?.get("popup") === "true" && reports[0].get("wd") === "false" && reports[0].get("aide") === "false", reports[0]?.toString());
  ok("... and its closing is seen", await wait(async () => { const o = await B.outside(tab); return !o.signingIn && o.mark !== during; }));
  ok("... then the form is there to fill", await wait(async () => (await Pg.look(tab)).kind === "form"));
} finally {
  await B.closeBrowser(); server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(failed ? `${failed} of ${total} FAILED` : `all ${total} passed`);
process.exit(failed ? 1 : 0);
