// The writer's eyes beyond the accessibility tree: what the page itself holds, read the same way on every site.
//   fields()  every form field as "label = value" from the DOM: inputs, selects, checked radios/checkboxes, files, and
//             custom widgets whose chosen value only shows as text (the accessibility tree often hides it: an ATS's
//             country button stays "Country" after a country is chosen).
//   diff()    what an action changed ("Country: (empty) → Portugal"), the general "did it take" signal.
//   signals() validation messages on screen, console errors, failed network requests since the last read.
// Salary: isSalary() spots a salary question; researchSalary() looks it up (posting → same company on Glassdoor and
// Levels.fyi → similar roles in the region → an estimate) and returns one number with its grounds. In the cc architecture
// the Writer enters it after the grounds are written (cc/salary.ts, 2026-12-07); the old v2 path still asks first.
import { readFileSync } from "node:fs";
import { ab } from "./ab.js";
import { oneShot } from "./run.js";
import { L } from "../lang.mjs";

// shared with the worker tool (bin/ab fields): one copy of the reader
export const FIELDS_JS = readFileSync(new URL("./bin/fields.js", import.meta.url), "utf8");

export async function fields(): Promise<string> {
  const r = await ab(["eval", FIELDS_JS]);
  let s = r.out.trim(); try { s = JSON.parse(s); } catch {}
  return String(s).slice(0, 6000);
}

export function diff(before: string, after: string): string {
  const m = (s: string) => new Map(s.split("\n").filter(Boolean).map((l) => { const i = l.indexOf(" = "); return [l.slice(0, i), l.slice(i + 3)] as [string, string]; }));
  const a = m(before), b = m(after), out: string[] = [];
  for (const [k, v] of b) if (a.get(k) !== v) out.push(`${k.replace(/^\* /, "")}: ${a.get(k) ?? "(new)"} → ${v}`);
  return out.join("\n");
}

const MSG_JS = `[...document.querySelectorAll('[role=alert], [aria-live=assertive], [class*=error]:not(script), [class*=invalid]')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map((e) => e.innerText.replace(/\\s+/g, ' ').trim()).filter((t) => t && t.length < 160).filter((t, i, a) => a.indexOf(t) === i).slice(0, 8).join(' | ')`;

/** Validation messages on screen, console errors and failed requests since the last call. */
export async function signals(): Promise<string> {
  const [msg, errs, con, net] = await Promise.all([ab(["eval", MSG_JS]), ab(["errors", "--clear"]), ab(["console", "--clear"]), ab(["network", "requests"])]);
  const lines: string[] = [];
  const m = msg.out.trim().replace(/^"|"$/g, ""); if (m) lines.push(`on screen: ${m.slice(0, 600)}`);
  const pe = errs.out.split("\n").filter((l) => l.trim() && !/no (page )?errors|errors cleared|^✓/i.test(l)).slice(-4); if (pe.length) lines.push(`page errors: ${pe.join(" | ").slice(0, 400)}`);
  const ce = con.out.split("\n").filter((l) => /error|fail|invalid/i.test(l) && !/cleared|^✓/i.test(l)).slice(-4); if (ce.length) lines.push(`console: ${ce.join(" | ").slice(0, 400)}`);
  const ne = net.out.split("\n").filter((l) => /\b[45]\d\d\b/.test(l) && !/\.(png|jpe?g|gif|svg|woff2?|css)\b|analytics|track|collect|sentry|hotjar|segment/i.test(l)).slice(-4); if (ne.length) lines.push(`failed requests: ${ne.join(" | ").slice(0, 400)}`);
  return lines.join("\n");
}

export const isSalary = (label: string) => /salary|compensation|remuneration|rémunération|salaire|gehalt|vergütung|pay expectation|expected pay|desired pay|wage|\bctc\b|\bOTE\b|stipendio|salario/i.test(label);

export type SalaryAsk = {
  company: string; title: string; location: string; posting: string; field: string; facts: string; signal?: AbortSignal;
  /** Who the company is, read in code from the job board and its own site (cc/company.ts). A name is shared by several
   *  companies; the website domain belongs to one. */
  domain?: string; about?: string; pay?: string;
  /** The resume as text: where the applicant sits in the range is read against the posting's requirements. */
  resume?: string;
  /** The posting's address: the one source of posted pay. */
  url?: string;
  /** Tests: the model's raw answer and what its searches returned, to see why a source was kept or dropped. */
  trace?: (t: { text: string; seen: string }) => void;
};
type Source = { site: string; url: string; says: string; company: boolean; evidence: string };

const alnum = (s: string) => String(s ?? "").toLowerCase().replace(/[^a-z0-9가-힣]/g, "");
const hostOf = (u: string) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return ""; } };
const RANGE = /^\D*\d[\d.,\s]*(k|천|만)?\s*(-|–|—|~|to)\s*\D{0,3}\d[\d.,\s]*(k|천|만)?\D*$/i;

/** The checks a model's word is not enough for (e.g. Levels.fyi holds "acme" and "acme-hr", another site
 *  holds "Acme.com"; and a "61000-84000" cannot go into a field that takes one number).
 *  - Every source's address must be one the search really returned (the posting's own for posted pay): any other was
 *    built, not read, and is dropped (2026-12-07: the number now goes in without a question, so its sources are shown).
 *  - A source marked as the same company counts only when it is also tied to the company card: the page is on the
 *    company's own domain, or its address carries the domain's name (.../acme-hr for acmehr.com), or the words quoted
 *    as evidence are in what the search gave back. Whether those words describe this company is the model's judgment; that
 *    they exist is checked here. (A search for the page's own address does not return that page, measured 2026-11-25.)
 *  - "posting" needs the posted pay's own words in the posting. "same company" needs a tied source, "similar roles" any
 *    source; otherwise the number is an estimate and says so.
 *  - A range is not an answer for one field: the one number from similar roles is taken, or none. */
export function checkSalary(o: { company: string; domain?: string; field?: string; url?: string; posting?: string; pay?: string }, r: any, seen: string) {
  const all: Source[] = (Array.isArray(r?.sources) ? r.sources : []).map((s: any) => typeof s === "string" ? { site: "", url: "", says: s, company: false, evidence: "" }
    : { site: String(s?.site ?? ""), url: String(s?.url ?? ""), says: String(s?.says ?? ""), company: s?.company === true, evidence: String(s?.evidence ?? "") });
  const seenKey = alnum(seen), domain = String(o.domain ?? "").toLowerCase();
  // the whole address as the search gave it: "https://www.glassdoor.com" is not read because some page under it came back
  const returned = (u: string) => !!u && new RegExp(`${u.replace(/\/$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/?(?![A-Za-z0-9_%=&-]|[./?#][A-Za-z0-9])`).test(seen);
  const tied = (s: Source) => {
    if (!returned(s.url)) return false;
    if (domain && (hostOf(s.url) === domain || hostOf(s.url).endsWith("." + domain))) return true;
    const label = alnum(domain.split(".")[0]); // levels.fyi/companies/acme-hr for acmehr.com (not .../companies/acme)
    if (label.length >= 4 && (() => { try { return new URL(s.url).pathname.split("/").some((seg) => alnum(seg) === label); } catch { return false; } })()) return true;
    return s.evidence.split(/…|\.\.\.|\s[|·]\s|\n/).map(alnum).some((q) => q.length >= 16 && seenKey.includes(q));
  };
  // One Glassdoor employer id is one company (E1234567 in .../Acme-Salaries-EI_IE1234567... and .../Acme-Salaries-E1234567.htm).
  // Tie the id once and every page with it is tied: search results quote a page's salary list, rarely its website
  // (without this, correct Glassdoor lists were left unconfirmed).
  const gdId = (u: string) => /glassdoor\./.test(hostOf(u)) ? (u.match(/(?:EI_IE|[-_]E|IE)(\d{4,})/) ?? [])[1] ?? "" : "";
  const ids = new Set(all.filter((s) => s.company && tied(s)).map((s) => gdId(s.url)).filter(Boolean));
  const isTied = (s: Source) => tied(s) || (!!gdId(s.url) && ids.has(gdId(s.url)) && returned(s.url));
  for (const s of all) if (!s.company && gdId(s.url) && ids.has(gdId(s.url)) && isTied(s)) s.company = true;
  // posted pay: its words are in the posting (or the job board's own pay data)
  const quote = alnum(String(r?.posted_quote ?? ""));
  const posted = String(r?.basis ?? "") === "posting" && quote.length >= 4 && /\d/.test(quote) && alnum(`${o.posting ?? ""}\n${o.pay ?? ""}`).includes(quote);
  const ofPosting = (s: Source) => posted && !!o.url && s.url === o.url;
  const kept = all.filter((s) => ofPosting(s) || (s.company ? isTied(s) : returned(s.url))), dropped = all.filter((s) => !kept.includes(s));
  if (posted && !kept.some(ofPosting)) kept.unshift({ site: "Job posting", url: o.url ?? "", says: String(r.posted_quote), company: true, evidence: "" });
  const line = (s: Source) => `${s.site ? s.site + ": " : ""}${s.says}${s.company ? " [same company: " + (s.evidence.slice(0, 120) || hostOf(s.url)) + "]" : ""}`;
  let value = String(r?.value ?? "").trim(), basis = String(r?.basis ?? ""), note = "";
  const similar = String(r?.similar_value ?? "").trim(), unit = r?.unit ? String(r.unit) : undefined;
  if (basis === "posting" && !posted) { basis = "similar roles"; value = similar || value; note = L("공고에서 연봉을 확인 못 해 시세로 봤어요.", "I could not confirm pay in the posting, so I used market rates."); }
  if (basis === "same company" && !kept.some((s) => s.company)) { basis = "similar roles"; value = similar; note = L("회사 자료는 같은 회사인지 확인 못 해 뺐어요.", "I left out the company figures: I could not confirm it is the same company."); }
  if (basis !== "posting" && basis !== "same company") basis = kept.some((s) => s.url) ? "similar roles" : "estimate";
  let range = "";
  const options = /option|select|dropdown|choice|선택/i.test(String(o.field ?? ""));
  if (value && RANGE.test(value) && !options) { range = value; value = similar && !RANGE.test(similar) ? similar : ""; }
  const of = `${value}${unit ? ` ${unit}` : ""}`;
  // only the old v2 path (pipeline.ts) says this and waits for a yes
  const say = value ? L(`연봉은 ${basis === "posting" ? "공고에 적힌 값" : basis === "same company" ? `${o.company} 자료` : "비슷한 직무"} 기준으로 ${of}를 제안해요. 넣을까요?`,
      `For pay I suggest ${of}, based on ${basis === "posting" ? "what the posting says" : basis === "same company" ? `${o.company} figures` : "similar jobs"}. Should I put it in?`)
    : range ? L(`조사한 범위는 ${range}${unit ? ` ${unit}` : ""}인데, 이 칸은 숫자 하나만 받아요. 얼마로 넣을까요?`,
      `The range I found is ${range}${unit ? ` ${unit}` : ""}, but this box takes one number. What should I put in?`) : "";
  return { value, unit, basis, say, note, range: r?.range ? String(r.range) : range || undefined, position: r?.position ? String(r.position) : undefined, why: r?.why ? String(r.why) : undefined,
    eur_per_year: Number(r?.eur_per_year) || undefined, floor_rule: r?.floor_rule ? String(r.floor_rule) : undefined,
    requirements: (Array.isArray(r?.requirements) ? r.requirements : []).filter((x: any) => x && typeof x === "object").slice(0, 6),
    links: kept.map((s) => ({ site: s.site || hostOf(s.url), url: s.url, says: s.says, company: s.company })),
    sources: [...kept.map(line), ...dropped.map((s) => s.company ? `Not used (could not confirm it is the same company): ${s.site} ${s.url}` : `Not used (the search did not return this address): ${s.site} ${s.url}`)],
    checked: { company: kept.filter((s) => s.company).length, dropped: dropped.length } };
}

/** The last whole JSON object in a model's answer. A model sometimes answers, then corrects itself with a second object
 *  (e.g. one sentence, then "Correction" and a second one); first-brace-to-last-brace is then not JSON. */
export function lastJson(text: string): any {
  const found: any[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    let depth = 0, inStr = false, j = i;
    for (; j < text.length; j++) {
      const ch = text[j];
      if (inStr) { if (ch === "\\") j++; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true; else if (ch === "{") depth++; else if (ch === "}" && --depth === 0) break;
    }
    if (depth !== 0) break;
    try { found.push(JSON.parse(text.slice(i, j + 1))); i = j; } catch { /* not an object: look for the next brace */ }
  }
  if (!found.length) throw new Error("no JSON");
  return found[found.length - 1];
}

/** The company card for the salary search, from what cc/company.ts read. The domain counts only when the job board or
 *  the posting named the website ("not confirmed" = the tab's own site, which may be the board's). */
// Hosts that carry many companies' postings: the tab's host names the company only when it is none of these.
const BOARDS = /(^|\.)(ashbyhq|greenhouse|lever|workable|recruitee|breezy|smartrecruiters|myworkdayjobs|workday|teamtailor|personio|bamboohr|dayforcehcm|factorial|welcometothejungle|linkedin|indeed|glassdoor|join|dover|hibob|jobvite|icims|successfactors|taleo|oraclecloud|jobs\.ch|stepstone|otta|wellfound|ycombinator|google)\./i;
export function salaryCard(c: { name?: { value: string }; website?: { value: string; from: string }; about?: { value: string }; thisJob?: { value: string }; pay?: { value: string } } | null, tabTitle = "", pageUrl = "") {
  const [title, place] = String(c?.thisJob?.value ?? "").split(" · ");
  // e.g. acme.careers gave no card at all, so the search had no domain; a company's own careers site is its own.
  const own = hostOf(pageUrl), sure = c?.website && !/not confirmed/i.test(c.website.from) ? hostOf(c.website.value) : own && !BOARDS.test("." + own) ? own : "";
  return { company: c?.name?.value || tabTitle, title: title || tabTitle, location: place && !/place not given/i.test(place) ? place : "", domain: sure, about: c?.about?.value ?? "", pay: c?.pay?.value ?? "" };
}

/** Look up the one number for a salary field, with the grounds it rests on. Fills nothing itself. */
export async function researchSalary(o: SalaryAsk) {
  const system = `You research the ONE salary number a job applicant will enter, and the grounds for it. The number is entered as you give it and the grounds are shown to the applicant, so write only what you read. Search the web.

WHO THE COMPANY IS: the COMPANY CARD was read in code from the job posting. Different companies share a name, and one salary site can hold two pages with near-identical names. A page is about THIS company only when it shows something on the card: its website domain, what it does, its headquarters, its founding year. The name alone proves nothing.

Steps, in order:
1. POSTED PAY: if PAY POSTED on the card or the posting text states the pay of this role, use it (basis "posting"), and copy the words that state it into "posted_quote". Do not search.
2. THE SAME COMPANY: look for this company's own pay. Glassdoor's company salary pages list every job title reported at the company in a country or city, each with a yearly range and a count, and search results quote those lists. Before giving up on the company, run at least these searches:
   - <name> Glassdoor salaries <country>
   - <name> Glassdoor salaries <city>
   - <name> <domain> salaries levels.fyi
   SPEED: each search takes about 5 seconds and the applicant is waiting. Search in rounds: send every search of a round in ONE message, as parallel tool calls. Round 1 = the searches above plus the similar-roles market: <job title> salary <city or country>, <job title> <city or country> Glassdoor, <job title> <country> levels.fyi. Round 2 (only if needed, again in one message) = what round 1 left open. Two rounds, about 8 searches in all.
   Gather the company's job titles in that country or city from the results (title, range, count, URL); in round 2 search for titles you saw named but without figures. Choose the titles closest to this role (same kind of work, then seniority). When the company has no title close enough, say so.
   What ties a page to the card: its address carries the card's domain name (levels.fyi/companies/acme-hr for acmehr.com, not levels.fyi/companies/acme), or the search result's own words link that page to the card's domain or to what the company does. Then company is true and evidence holds those words, copied exactly. Otherwise company is false and you say the page is unconfirmed.
   Glassdoor addresses carry the employer's id (E1234567, EI_IE1234567): one id is one company. Tie one id, with a result for that id that shows the domain, the headquarters, what the company does or a brand the posting names, and every page with that id is tied; report each such page as its own source with company true. A same-name employer has another id.
   One source is one page: its figure and the words that tie it come from the same URL. Two pages with near-identical names are two sources, each tied or not on its own.
   Use a company figure only from a tied page. When it is for this title or the closest titles in this country, the number rests on it: basis "same company", and the sources name each title used with its range and count. When the tied pages only hold other titles or countries, report them as sources, say so, and take the number from step 3.
3. SIMILAR ROLES: otherwise take the market for the same title in that city or country, from Glassdoor, Levels.fyi or any other salary page your searches returned (basis "similar roles"). List each page used as a source.
   NOTHING FOUND: when no search gives a figure for it, estimate from the company, the position, the title and the location (basis "estimate", sources empty).
4. WHERE THE APPLICANT SITS: from steps 2-3 take the RANGE for this role (company titles first, else the market), in the field's unit. Read the posting's requirements (years, skills, scope, seniority, languages) and the applicant's resume and facts, and decide where in the range the applicant sits: low, middle or high. Name the two or three requirements that decide it and whether the resume meets them. A correction the applicant made earlier in the facts (something they said they do not have, or a number they chose) overrides your reading.
5. ONE NUMBER: the point of the range where the applicant sits (low end, middle, high end), fitted to the form field (monthly or yearly, gross, currency) and never under the applicant's floor in the facts. Say which floor rule applies to this job in "floor_rule" (the key under compensation.floors_eur_per_year) and what your number is in EUR per year.

"value" is ONE number in digits ("50000"): a form field takes one number, never a range. Only when the FORM FIELD lists options, copy one option exactly.

Reply with JSON only:
{"value":"50000","unit":"EUR gross per year","eur_per_year":50000,"floor_rule":"the key under compensation.floors_eur_per_year in the facts that fits this job (e.g. remote_min)",
"basis":"posting|same company|similar roles|estimate","posted_quote":"only for basis posting: the posting's words that state the pay, copied exactly",
"sources":[{"site":"Levels.fyi","url":"the result's URL exactly as the search returned it, never one you built","says":"${L("한국어 20자 이내", "English, 40 characters at most")}: job title and location · amount. Leave out the currency and gross/net already stated in FORM FIELD (e.g. City Title · 40k-50k)","company":true,"evidence":"only when company is true: the words of the search result that tie this page to the card (domain, what it does, headquarters, founding year), copied exactly"}],
"similar_value":"the ONE number you would take from similar roles alone, in the same unit (always fill it)",
"range":"the range the number sits in, e.g. 40,000-50,000 EUR","position":"low|middle|high",
"requirements":[{"quote":"3-10 words of what the posting asks, copied exactly from POSTING TEXT","ref":"the applicant fact that answers it, by its number in APPLICANT FACTS (P12, R3); empty when the applicant does not meet it","meets":"yes|partly|no","note":"${L("한국어 18자 이내", "English, 35 characters at most")}: only what is in the resume (e.g. shipped 2 AI products)"}],
"why":"${L("한국어 25자 이내 한 줄", "English, one line, 50 characters at most")}: why you settled on that number (e.g. upper end, launch experience fits). Do not write source names or numbers"}
Give at most three sources (this company's first) and two requirements, the ones that decide the position. The applicant reads these in a small box: short fragments, no explanations.`;
  const r = await oneShot({ model: process.env.VS_ROLE_MODEL ?? "sonnet", system, tools: "WebSearch", allowedTools: ["WebSearch"], maxTurns: 18, signal: o.signal, timeoutMs: 240_000,
    content: `COMPANY CARD\n- NAME: ${o.company}\n- WEBSITE DOMAIN: ${o.domain || "(not found: identify the company by what it does)"}\n- WHAT IT DOES: ${(o.about ?? "").slice(0, 400) || "(not found)"}\n- PAY POSTED: ${o.pay || "(none found by code; check the posting text)"}\nJOB TITLE: ${o.title}\nLOCATION: ${o.location || "(not found: read it from the posting text)"}\nFORM FIELD: ${o.field}\nPOSTING TEXT:\n${o.posting.slice(0, 9000)}\nAPPLICANT FACTS (floors, currency, corrections; cite them by their numbers):\n${o.facts.slice(0, 16000)}${o.resume ? `\nRESUME:\n${o.resume.slice(0, 5000)}` : ""}` });
  o.trace?.({ text: r.text, seen: r.seen });
  const searches = r.calls.filter((c) => /search/i.test(c.name)).map((c) => String(c.input?.query ?? ""));
  try { return { ...checkSalary(o, lastJson(r.text), r.seen), searches, ms: r.ms }; }
  catch { return { value: "", say: L("연봉을 찾지 못했어요. 넣을 숫자를 말씀해 주세요.", "I could not find the pay. Tell me the number to put in."), error: "no answer", searches, ms: r.ms }; }
}
