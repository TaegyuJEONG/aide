// Which company is this posting? (Once the main ran two web searches with a guessed city in the query and said it could
// not tell the country, while the Ashby board in the tab listed most openings in one city and named the company's website,
// whose footer linked its LinkedIn page.)
// The user's own way, cheapest rung first, in code:
//   1. the job board's public data (Ashby, Greenhouse, Lever, Recruitee, Workable): name, website, where every opening
//      is, the pay posted for this one. A LinkedIn job page names its company link itself (read from the tab).
//   2. the company website: what it says it does, and the LinkedIn page it links to itself (= confirmed).
//   3. LinkedIn search and "Pages people also viewed": not here yet. LinkedIn refuses plain requests (HTTP 999), and its
//      search needs the user's signed-in Chrome. When step 2 gives no LinkedIn link, the result says so.
// Every fact comes with where it was read; what was not found is written as not found, so the model reports a gap
// instead of filling it. No events, no files: safe to run from a test.

export type Fact = { value: string; from: string };
export type Company = {
  name?: Fact; website?: Fact; linkedin?: Fact; about?: Fact; thisJob?: Fact; pay?: Fact; openings?: Fact;
  board?: string; notes: string[];
};
type Opening = { title: string; where: string; url?: string };
type Board = { kind: string; name?: string; website?: string; openings: Opening[]; job?: Opening; pay?: string; noPay?: boolean; about?: string };

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36";
const BOARD_HOSTS = /(^|\.)(ashbyhq\.com|greenhouse\.io|lever\.co|recruitee\.com|workable\.com|linkedin\.com|indeed\.\w+|welcometothejungle\.com|smartrecruiters\.com|myworkdayjobs\.com|successfactors\.\w+|teamtailor\.com|personio\.\w+|join\.com|hiring\.cafe|hiringcafe\.com|wellfound\.com|ycombinator\.com|glassdoor\.\w+|google\.com|gstatic\.com|cloudflare\.com|jsdelivr\.net)$/i;

// a whole board can be large (a thousand roles or more, several MB with descriptions), and a page keeps
// the company's own links in its footer (one Lever posting: over 700 KB, the company's site at the end): cut only far down
async function get(url: string, init: RequestInit = {}, cut = 3_000_000): Promise<{ ok: boolean; status: number; text: string }> {
  try {
    const r = await fetch(url, { redirect: "follow", ...init, headers: { "user-agent": UA, "accept-language": "en", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(15_000) });
    return { ok: r.ok, status: r.status, text: r.ok ? (await r.text()).slice(0, cut) : "" };
  } catch { return { ok: false, status: 0, text: "" }; }
}
const json = async (url: string, init: RequestInit = {}) => { const r = await get(url, init, Infinity); try { return r.ok ? JSON.parse(r.text) : null; } catch { return null; } };
const host = (u: string) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return ""; } };
const site = (u: string) => host(u).split(".").slice(-2).join(".");
const clean = (s: any) => String(s ?? "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const where = (...p: any[]) => p.map(clean).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(", ");

/** "10 of 14 openings in San Francisco, 4 in Bengaluru": every opening on the board, by place. */
export function tally(openings: Opening[]): string {
  const n = new Map<string, number>();
  for (const o of openings) for (const w of (o.where || "unknown").split(/\s*[;|]\s*/)) n.set(w, (n.get(w) ?? 0) + 1);
  const top = [...n.entries()].sort((a, b) => b[1] - a[1]);
  if (!top.length) return "";
  const [first, ...rest] = top;
  return `${first[1]} of ${openings.length} openings in ${first[0]}${rest.length ? ", " + rest.slice(0, 6).map(([w, c]) => `${c} in ${w}`).join(", ") : ""}${rest.length > 6 ? ", …" : ""}`;
}

// ---- 1. job boards ---------------------------------------------------------------------------------------------------
async function ashby(u: URL): Promise<Board | null> {
  const [org, jobId] = u.pathname.split("/").filter(Boolean);
  if (!org) return null;
  const q = await json("https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiOrganizationFromHostedJobsPageName", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ operationName: "ApiOrganizationFromHostedJobsPageName", variables: { organizationHostedJobsPageName: org, searchContext: "JobBoard" },
      query: "query ApiOrganizationFromHostedJobsPageName($organizationHostedJobsPageName: String!, $searchContext: OrganizationSearchContext) { organization: organizationFromHostedJobsPageName(organizationHostedJobsPageName: $organizationHostedJobsPageName, searchContext: $searchContext) { name publicWebsite } }" }) });
  const b = await json(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(org)}?includeCompensation=true`);
  const jobs: any[] = b?.jobs ?? [];
  const at = (j: any) => where(j.location, ...(j.secondaryLocations ?? []).map((s: any) => s.location)).replace(/, /g, "; ") + (j.isRemote ? " (remote)" : "");
  const openings = jobs.map((j) => ({ title: j.title, where: at(j), url: j.jobUrl }));
  const j = jobId ? jobs.find((x) => String(x.jobUrl ?? "").includes(jobId) || x.id === jobId) : null;
  const a = j?.address?.postalAddress ?? {};
  const pay = clean(j?.compensation?.scrapeableCompensationSalarySummary || j?.compensation?.compensationTierSummary);
  return { kind: "Ashby", name: q?.data?.organization?.name, website: q?.data?.organization?.publicWebsite, openings,
    job: j ? { title: j.title, where: where(a.addressLocality, a.addressRegion, a.addressCountry) || at(j), url: j.jobUrl } : undefined,
    pay: pay || undefined, noPay: !!j && !pay };
}

async function greenhouse(u: URL): Promise<Board | null> {
  const parts = u.pathname.split("/").filter(Boolean);
  const token = u.searchParams.get("for") || (parts[0] === "embed" ? "" : parts[0]);
  if (!token) return null;
  const jobId = u.searchParams.get("gh_jid") || parts[parts.indexOf("jobs") + 1];
  const b = await json(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}`);
  const l = await json(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs`);
  const jobs: any[] = l?.jobs ?? [];
  const openings = jobs.map((j) => ({ title: j.title, where: clean(j.location?.name), url: j.absolute_url }));
  let job: Opening | undefined, pay = "", noPay = false;
  if (jobId && /^\d+$/.test(jobId)) {
    const d = await json(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs/${jobId}?pay_transparency=true`);
    if (d) {
      job = { title: d.title, where: clean(d.location?.name), url: d.absolute_url };
      pay = (d.pay_input_ranges ?? []).map((r: any) => `${r.title ? clean(r.title).replace(/:+$/, "") + ": " : ""}${(r.min_cents / 100).toLocaleString("en")}–${(r.max_cents / 100).toLocaleString("en")} ${r.currency_type ?? ""}`.trim()).join("; ");
      noPay = !pay;
    }
  }
  const about = clean(b?.content).slice(0, 300);
  const links = [...String(b?.content ?? "").matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1]).filter((x) => !BOARD_HOSTS.test(host(x)));
  return { kind: "Greenhouse", name: b?.name, website: links[0], openings, job, pay: pay || undefined, noPay, about: about || undefined };
}

async function lever(u: URL): Promise<Board | null> {
  const [org, jobId] = u.pathname.split("/").filter(Boolean);
  if (!org) return null;
  const api = /\.eu\./.test(u.host) ? "https://api.eu.lever.co" : "https://api.lever.co";
  const jobs: any[] = (await json(`${api}/v0/postings/${encodeURIComponent(org)}?mode=json`)) ?? [];
  const at = (j: any) => (j.categories?.allLocations?.length ? j.categories.allLocations.join("; ") : clean(j.categories?.location)) + (j.workplaceType === "remote" ? " (remote)" : "");
  const openings = jobs.map((j) => ({ title: j.text, where: at(j), url: j.hostedUrl }));
  const j = jobId ? jobs.find((x) => x.id === jobId) : null;
  const s = j?.salaryRange;
  const pay = s ? `${Number(s.min).toLocaleString("en")}–${Number(s.max).toLocaleString("en")} ${s.currency ?? ""} ${String(s.interval ?? "").replace(/-/g, " ")}`.trim() : "";
  const page = await get(`https://jobs.lever.co/${encodeURIComponent(org)}`);
  const logo = (page.text.match(/class="main-header-logo"[^>]*href="([^"]+)"/) ?? page.text.match(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*class="main-header-logo/) ?? [])[1];
  const website = logo && !BOARD_HOSTS.test(host(logo)) ? logo : undefined; // many boards' logo leads back to the board
  const name = clean((page.text.match(/<title>([^<]*)<\/title>/) ?? [])[1]).replace(/\s*[-–|].*$/, "");
  return { kind: "Lever", name: name || undefined, website, openings, job: j ? { title: j.text, where: at(j), url: j.hostedUrl } : undefined, pay: pay || undefined, noPay: !!j && !pay };
}

async function recruitee(u: URL): Promise<Board | null> {
  const org = u.host.split(".")[0];
  const slug = u.pathname.split("/").filter(Boolean)[1];
  const d = await json(`https://${org}.recruitee.com/api/offers/`);
  const offers: any[] = d?.offers ?? [];
  const at = (o: any) => (o.locations?.length ? o.locations.map((l: any) => where(l.city, l.country)).join("; ") : where(o.city, o.country)) + (o.remote ? " (remote)" : "");
  const openings = offers.map((o) => ({ title: o.title, where: at(o), url: o.careers_url }));
  const o = slug ? offers.find((x) => x.slug === slug) : null;
  const sal = o?.salary;
  const pay = sal && (sal.min || sal.max) ? `${sal.min ?? "?"}–${sal.max ?? "?"} ${sal.currency ?? ""} ${sal.period ?? ""}`.trim() : "";
  return { kind: "Recruitee", name: offers[0]?.company_name, openings, job: o ? { title: o.title, where: at(o), url: o.careers_url } : undefined, pay: pay || undefined, noPay: !!o && !pay };
}

async function workable(u: URL): Promise<Board | null> {
  let parts = u.pathname.split("/").filter(Boolean);
  if (parts[0] === "j") { // the short link apply.workable.com/j/<code> names no account: the page it leads to does
    const r = await fetch(u.href, { redirect: "follow", headers: { "user-agent": UA }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const p = r ? new URL(r.url).pathname.split("/").filter(Boolean) : [];
    const acct = p[0] !== "j" ? p[0] : (String(r ? await r.text().catch(() => "") : "").match(/apply\.workable\.com\/([a-z0-9-]+)\/j\//i) ?? [])[1];
    if (!acct) return null;
    parts = [acct, "j", parts[1]];
  }
  const slug = parts[0], code = parts[parts.indexOf("j") + 1];
  if (!slug) return null;
  const d = await json(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}`);
  const jobs: any[] = d?.jobs ?? [];
  const at = (j: any) => (j.locations?.length ? j.locations.map((l: any) => where(l.city, l.country)).join("; ") : where(j.city, j.state, j.country)) + (j.telecommuting ? " (remote)" : "");
  const openings = jobs.map((j) => ({ title: j.title, where: at(j), url: j.url }));
  const j = code && parts.includes("j") ? jobs.find((x) => x.shortcode === code) : null;
  return { kind: "Workable", name: d?.name, openings, job: j ? { title: j.title, where: at(j), url: j.url } : undefined, about: clean(d?.description).slice(0, 300) || undefined };
}

/** A link to one posting on a board we read, and the company account it belongs to ("" when it is not one). */
export function postingOrg(link: string): string {
  let u: URL; try { u = new URL(link); } catch { return ""; }
  const p = u.pathname.split("/").filter(Boolean), h = u.host;
  if (/(^|\.)ashbyhq\.com$/.test(h) && p.length >= 2) return `ashby:${p[0].toLowerCase()}`;
  if (/(^|\.)greenhouse\.io$/.test(h) && (p.includes("jobs") || u.searchParams.has("gh_jid"))) return `greenhouse:${(u.searchParams.get("for") || p[0]).toLowerCase()}`;
  if (/(^|\.)lever\.co$/.test(h) && p.length >= 2) return `lever:${p[0].toLowerCase()}`;
  if (/\.recruitee\.com$/.test(h) && p[0] === "o") return `recruitee:${h.split(".")[0]}`;
  if (/^apply\.workable\.com$/.test(h) && p.includes("j")) return `workable:${p[0] === "j" ? p[1] : p[0]}`.toLowerCase();
  return "";
}

export async function board(url: string): Promise<Board | null> {
  let u: URL; try { u = new URL(url); } catch { return null; }
  const h = u.host;
  if (/(^|\.)ashbyhq\.com$/.test(h)) return ashby(u);
  if (/(^|\.)greenhouse\.io$/.test(h) || u.searchParams.has("gh_jid") && /greenhouse/.test(h)) return greenhouse(u);
  if (/(^|\.)lever\.co$/.test(h)) return lever(u);
  if (/\.recruitee\.com$/.test(h)) return recruitee(u);
  if (/^apply\.workable\.com$/.test(h)) return workable(u);
  return null;
}

// ---- 2. the company website ------------------------------------------------------------------------------------------
const PLACEHOLDER = /^(handle|company|yourcompany|your-company|example|username|name|page|\{.*\}|\$.*)$/i;
/** The LinkedIn company page a site links to itself; template placeholders ("HANDLE") are not pages. When a site links
 *  more than one, the slug that looks like the company's name or domain wins. */
export function linkedinFrom(html: string, name = "", domain = ""): string {
  const slugs = [...new Set([...html.matchAll(/linkedin\.com\/(company|school|showcase)\/([A-Za-z0-9_.%-]+)/g)].map((m) => `${m[1]}/${decodeURIComponent(m[2]).replace(/\/$/, "")}`))]
    .filter((s) => !PLACEHOLDER.test(s.split("/")[1]));
  if (!slugs.length) return "";
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const want = [key(name), key(domain.split(".")[0])].filter(Boolean);
  const best = slugs.find((s) => want.some((w) => key(s.split("/")[1]).includes(w) || w.includes(key(s.split("/")[1])))) ?? slugs[0];
  return `https://www.linkedin.com/${best}`;
}

export async function website(url: string, name = ""): Promise<{ url: string; title?: string; about?: string; linkedin?: string; status: number } | null> {
  let origin = ""; try { origin = new URL(url).origin; } catch { return null; }
  const r = await get(origin + "/");
  if (!r.ok) return { url: origin, status: r.status };
  const meta = (k: string) => clean((r.text.match(new RegExp(`<meta[^>]+(?:name|property)=["']${k}["'][^>]*content=["']([^"']*)["']`, "i")) ?? r.text.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:name|property)=["']${k}["']`, "i")) ?? [])[1]);
  const title = clean((r.text.match(/<title[^>]*>([^<]*)<\/title>/i) ?? [])[1]);
  return { url: origin, title: title || undefined, about: (meta("description") || meta("og:description")).slice(0, 300) || undefined, linkedin: linkedinFrom(r.text, name, host(origin)) || undefined, status: r.status };
}

/** The company's own site among a page's links: the domain that carries the company's name, else the one linked most
 *  (a board page links the company a few times, and a law firm or a font host once). */
export function ownSite(links: string[], name = "", not = ""): string {
  const outside = links.filter((l) => /^https?:/.test(l) && host(l) && !BOARD_HOSTS.test(host(l)) && site(l) !== site(not) && !SOCIAL.test(host(l)) && !INFRA.test(host(l)));
  if (!outside.length) return "";
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const named = key.length >= 3 ? outside.find((l) => site(l).split(".")[0].replace(/[^a-z0-9]/g, "").includes(key) || key.includes(site(l).split(".")[0].replace(/[^a-z0-9]/g, ""))) : "";
  if (named) return named;
  const n = new Map<string, number>(); for (const l of outside) n.set(site(l), (n.get(site(l)) ?? 0) + 1);
  const top = [...n.entries()].sort((a, b) => b[1] - a[1]);
  return top[0][1] >= 2 ? outside.find((l) => site(l) === top[0][0])! : "";
}

const SOCIAL = /(^|\.)(linkedin|twitter|x|facebook|instagram|youtube|github|medium|glassdoor|vimeo|tiktok|xing)\.com$/i;
// hosts that serve files, not a company (Workable's page linked a CloudFront bucket as often as anything)
const INFRA = /(cloudfront\.net|amazonaws\.com|akamai|cdn|fonts\.|typekit|gravatar|hotjar|segment\.|intercom|stripe\.|w3\.org|schema\.org|policies\.google|ic3\.gov|cookie)/i;

// ---- the tool --------------------------------------------------------------------------------------------------------
export type Page = { url: string; title?: string; links?: string[]; companyLinks?: { href: string; text: string }[] };

/** Finds the company of the posting in the tab (or the one named). `page.links` are the links the tab shows (read in
 *  the user's Chrome): a LinkedIn job page links its company, a company's own career page links its home. */
const key = (s: string) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const same = (a: string, b: string) => { const x = key(a), y = key(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };
const hrefs = (html: string) => [...html.matchAll(/href=["'](https?:\/\/[^"'#]+)/g)].map((m) => m[1]);

export async function find(page: Page, named = ""): Promise<Company> {
  const c: Company = { notes: [] };
  const u = page.url;
  const links = (page.links ?? []).filter(Boolean);
  let b = await board(u), posting = b ? u : "", via = "";
  if (!b) { // a page that is not the board (hiring.cafe, a LinkedIn job with a direct apply link) may link the posting on one
    const posts = links.filter((l) => postingOrg(l)), orgs = [...new Set(posts.map(postingOrg))];
    if (orgs.length === 1) { posting = posts[0]; b = await board(posting); via = `, the posting this page links`; }
    else if (orgs.length > 1) c.notes.push(`This page links postings of ${orgs.length} different companies (${orgs.slice(0, 4).join(", ")}); none was taken.`);
  }
  if (b) {
    c.board = b.kind;
    const src = `${b.kind} job board${via}`;
    if (b.name) c.name = { value: b.name, from: src };
    if (b.job) c.thisJob = { value: `${b.job.title} · ${b.job.where || "place not given"}`, from: src };
    if (b.openings.length) c.openings = { value: tally(b.openings), from: `${src} (all ${b.openings.length} open roles)` };
    if (b.pay) c.pay = { value: b.pay, from: `${src}, this posting` };
    else if (b.noPay) c.notes.push(`The ${b.kind} board posts no pay for this role.`);
    if (b.website) c.website = { value: b.website, from: src };
    if (b.about) c.about = { value: b.about, from: src };
  }
  if (/(^|\.)linkedin\.com$/.test(host(u)) && !c.name) {
    // the search-results page lists other jobs' companies too: take the /company/ link whose words are the name in the
    // tab title ("Software Engineer | Example Corp | LinkedIn"), not the first one
    const t = String(page.title ?? "").split("|").map((s) => s.trim());
    const want = t.length >= 3 ? t[t.length - 2] : named;
    if (!c.name && want) c.name = { value: want, from: t.length >= 3 ? "LinkedIn job page title" : "the name you gave (not confirmed)" };
    const k = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const hit = (page.companyLinks ?? []).find((l) => /linkedin\.com\/company\//.test(l.href) && want && k(l.text) === k(want));
    const li = hit ? linkedinFrom(hit.href) : "";
    if (li) c.linkedin = { value: li, from: `the LinkedIn job page links "${hit!.text.trim()}" there` };
    else if ((page.companyLinks ?? []).length) c.notes.push("The LinkedIn page links several companies; none is written exactly as the name in the title, so none was taken.");
  }
  // asked about another company than the one in the tab ("what about ExampleCo?" on another company's tab): the tab says nothing about it
  if (named && c.name && !same(named, c.name.value)) {
    const other = c.name.value;
    return { name: { value: named, from: "the name you gave (not confirmed)" },
      notes: [`The tab shows ${other}, not ${named}: nothing was read for ${named}. Search the web with its name only.`] };
  }
  let sure = !!c.website; // a website the board or the posting names is the company's; the tab's own site is only a guess
  if (!b && !c.name && host(u) && !BOARD_HOSTS.test(host(u)) && !SOCIAL.test(host(u))) {
    c.website = { value: new URL(u).origin, from: "the tab's own site (not confirmed to be the company's)" };
  }
  if (!c.website && b) { // a board that does not name the website: links on the page in the tab, else on the posting page
    const name0 = c.name?.value ?? named;
    let own = links.length ? ownSite(links, name0, u) : "";
    if (!own) own = ownSite(hrefs((await get(posting)).text), name0, posting);
    if (own) { c.website = { value: own, from: via ? "a link on this page or on the posting" : "a link on the posting page" }; sure = true; }
  }
  const name = c.name?.value || named;
  if (c.website) {
    const w = await website(c.website.value, name);
    if (w && w.status && w.status < 400) {
      c.website = { value: w.url, from: c.website.from };
      if (w.title || w.about) c.about = { value: [w.title, w.about].filter(Boolean).join(" — "), from: `${host(w.url)} (its own home page${sure ? "" : ", not confirmed to be the company's"})` };
      if (w.linkedin && !c.linkedin) c.linkedin = { value: w.linkedin, from: sure ? `${host(w.url)} links it (confirmed: the company's own site)` : `${host(w.url)} links it (that site is not confirmed to be the company's)` };
    } else c.notes.push(`The website ${c.website.value} did not answer (${w?.status || "no reply"}).`);
  }
  if (!c.name && named) c.name = { value: named, from: "the name you gave (not confirmed)" };
  if (!c.linkedin) c.notes.push(`LinkedIn page not found: ${c.website ? "the company's site does not link one" : "no company site to read it from"}, and Aide cannot search LinkedIn yet (it needs the user's signed-in Chrome).`);
  if (!b && !/(^|\.)linkedin\.com$/.test(host(u))) c.notes.push(`No job board data: ${host(u) || "this page"} is not Ashby, Greenhouse, Lever, Recruitee or Workable, and links no single posting on one.`);
  return c;
}

/** What the model reads. Facts with their source; the gaps as gaps. */
export function report(c: Company): string {
  const line = (k: string, f?: Fact) => `${k}: ${f ? `${f.value}  [from: ${f.from}]` : "NOT FOUND"}`;
  return [line("COMPANY", c.name), line("WEBSITE", c.website), line("LINKEDIN", c.linkedin), line("WHAT IT DOES", c.about), line("THIS POSTING", c.thisJob),
    line("ALL OPEN ROLES BY PLACE", c.openings), line("PAY POSTED", c.pay), ...c.notes.map((n) => `NOTE: ${n}`),
    "HOW TO USE: answer from these lines and say where each came from. Where it says NOT FOUND, say you did not find it. " +
    "The place most open roles are in hints at the headquarters; say it as a hint, not a fact. Pay amounts are in the currency and unit written; do not convert them unless asked, and then show the arithmetic. " +
    "A web search is only for a NOT FOUND line, with the company name and website only (no guessed city or country)."].join("\n");
}
