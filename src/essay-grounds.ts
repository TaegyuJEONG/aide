// Written answers rest on the posting and the applicant's facts from the first draft (2026-12-07, the user asked for this):
//  - readPosting: when the Application Writer starts on a tab, code opens the posting's collapsed parts ("See more", "see more",
//    <details>), reads it, and keeps it with the ATS's own posting data (command-center/aide/fill/grounds.py posting →
//    ~/.aide/work/postings/<posting>.txt). The Writer gets the text; every later check of a posting quote reads it too, so a
//    quote holds on any site, not only where the ATS has a public API.
//  - numberedFacts: the profile with its numbers (P…) and the resume pieces (R…), the same numbers essay_basis checks.
//  - groundMissing: when the Writer is done, every written answer on the form that has no checked grounds (the Writer did not
//    call essay_basis, or changed the answer after) gets them now, the way the bar's "grounds" button makes them.
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import * as mem from "./aide-memory.js";
import { AIDE_ROOT, CC_AIDE_DIR, CC_DIR, FILL_DIR as FILL_DIR_FN } from "./install-root.js";

const FILL_DIR = () => FILL_DIR_FN();
const GROUNDS = () => join(FILL_DIR(), "grounds.py");
const env = () => ({ ...process.env, AIDE_HOME: mem.AIDE_HOME() });

/** grounds.py <cmd> with JSON on stdin, its JSON answer (null when it failed). */
export function grounds(cmd: string, input: unknown, timeoutMs = 240_000): Promise<any> {
  return new Promise((res) => {
    const c = spawn("python3", [GROUNDS(), cmd], { cwd: FILL_DIR(), env: env() });
    let out = "", err = "";
    const kill = setTimeout(() => c.kill("SIGTERM"), timeoutMs);
    c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { err += d; });
    c.on("close", () => { clearTimeout(kill); try { res(JSON.parse(out.trim().split("\n").pop() || "null")); } catch { if (err.trim()) console.log(`  (grounds ${cmd}: ${err.trim().slice(-200)})`); res(null); } });
    c.on("error", () => { clearTimeout(kill); res(null); });
    c.stdin.end(JSON.stringify(input ?? {}));
  });
}

/** Opens what a posting folds away, waits for it to show, then gives the page and the description part. Links that go
 *  elsewhere, and anything in a form, nav, header or footer, are not pressed. */
export const POSTING_JS = `(async () => {
  const re = /^(\\+\\s*)?((see|show|read|view)\\s+(more|full|all)|(…|\\.\\.\\.)\\s*more|click to see more description|더\\s*보기|펼치기|전체\\s*보기|voir plus|afficher plus|lire la suite|mehr (anzeigen|lesen)|weiterlesen|ver más|mostrar más|mostra (di )?più|toon meer)(\\s+(description|details|job description))?\\s*[.…]*$/i;
  let n = 0;
  for (const e of document.querySelectorAll('button, [role=button], a, summary')) {
    if (n >= 6) break;
    const t = (e.innerText || e.getAttribute('aria-label') || '').trim();
    if (!t || t.length > 60 || !re.test(t) || e.closest('form, nav, header, footer, [role=navigation], [role=dialog]')) continue;
    if (e.tagName === 'A') { const h = e.getAttribute('href') || ''; if (h && !/^(#|javascript:)/i.test(h)) continue; }
    if (e.getAttribute('aria-expanded') === 'true') continue;
    const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue;
    try { e.click(); n++; } catch (x) {}
  }
  for (const d of document.querySelectorAll('details:not([open])')) { if (!d.closest('form')) { d.open = true; n++; } }
  if (n) await new Promise((r) => setTimeout(r, 900));
  const sel = ['#job-details', '.jobs-description', '[class*=job-description]', '[class*=jobDescription]', '[data-testid*=description]', '[class*=posting-description]', '[class*=description]', '[itemprop=description]', 'article', 'main'];
  let desc = '';
  for (const s of sel) { for (const e of document.querySelectorAll(s)) { const t = (e.innerText || '').trim(); if (t.length > desc.length && t.length >= 400 && t.length < 60000) desc = t; } if (desc) break; }
  return { opened: n, desc: desc.slice(0, 30000), page: (document.body ? document.body.innerText : '').slice(0, 60000) };
})()`;

export type Eval = (js: string) => Promise<any>;

/** The posting in this tab, for the Writer: { text, chars, opened, ats }. Kept on disk for every later check. */
export async function readPosting(run: Eval, postingUrl: string, formUrl = ""): Promise<{ text: string; chars: number; opened: number; ats: boolean }> {
  const p = await run(POSTING_JS).catch(() => null);
  const page = String(p?.page ?? ""), desc = String(p?.desc ?? "");
  const r = await grounds("posting", { posting_url: postingUrl, form_url: formUrl, page, desc }, 60_000);
  const text = String(r?.text ?? (desc.length >= 400 ? desc : page).slice(0, 14000));
  return { text, chars: text.length, opened: Number(p?.opened ?? 0), ats: !!r?.ats };
}

/** The applicant's facts with their numbers: P… profile entries, R… resume pieces ("" when it could not be read). */
export function numberedFacts(): string {
  const r = spawnSync("python3", [GROUNDS(), "items"], { cwd: FILL_DIR(), input: "{}", encoding: "utf8", timeout: 30_000, env: env(), maxBuffer: 16 * 1024 * 1024 });
  try { return String(JSON.parse((r.stdout ?? "").trim().split("\n").pop() || "{}").text ?? ""); } catch { return ""; }
}

/** The written answers on the page: long text fields and their question (the same label the bar reads). */
export const ESSAYS_JS = `(() => {
  // fields inside the page's own shadow roots too (SmartRecruiters' spl-textarea, 2026-12-08), labelled as the bar labels them
  const labelOf = (e) => {
    const r = e.getRootNode && e.getRootNode(), h = r && r !== document && r.host ? r.host : null;
    const own = e.labels && e.labels[0];
    const byFor = !own && e.id && (h ? r : document).querySelector('label[for="' + CSS.escape(e.id) + '"]');
    const lab = own || byFor || e.closest('label') || e.closest('[class*=field], [class*=question], fieldset')?.querySelector('label, legend, [class*=label]');
    const hostLab = h && !lab ? (h.getAttribute('label') || h.getAttribute('aria-label') || labelOf(h)) : '';
    return ((lab && lab.innerText) || hostLab || e.getAttribute('aria-label') || e.placeholder || e.name || '').trim();
  };
  const all = (r, out = []) => { out.push(...r.querySelectorAll('textarea, input[type=text], input:not([type])'));
    for (const x of r.querySelectorAll('*')) if (x.shadowRoot && !x.hasAttribute('data-aide-essay-host')) all(x.shadowRoot, out); return out; };
  return all(document)
    .filter((e) => !e.disabled && (e.value || '').trim().length >= 80 && (e.tagName === 'TEXTAREA' || (e.value || '').length > 80))
    .map((e) => ({ label: labelOf(e).replace(/\\s*\\*?\\s*(required|obligatoire|erforderlich|obligatorio|verplicht)\\s*$/i, '').replace(/\\s*[*✱]\\s*$/, '').trim(), value: e.value }))
    .filter((x) => x.label && !/salary|compensation|pay\\b|address|url|link/i.test(x.label));
})()`;

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
const PAGE_TEXT = `(document.body ? document.body.innerText : '').slice(0, 40000)`;

/** Every written answer on the form without checked grounds gets them now (as "grounds" makes them). -> one line per answer. */
export async function groundMissing(run: Eval, postingUrl: string, title = ""): Promise<string[]> {
  const fields: { label: string; value: string }[] = await run(ESSAYS_JS).catch(() => []);
  if (!Array.isArray(fields) || !fields.length) return [];
  const form = String(await run("location.href").catch(() => "") || postingUrl);
  const out: string[] = [];
  for (const f of fields) {
    const kept = await grounds("get", { posting_url: postingUrl, form_url: form, question: f.label, answer: f.value }, 30_000);
    if (kept?.essay && same(String(kept.essay.answer ?? ""), f.value)) { out.push(`${f.label.slice(0, 50)}: ${(kept.essay.grounds ?? []).length} (kept)`); continue; }
    const page = String(await run(PAGE_TEXT).catch(() => "") ?? "");
    const made = await grounds("make", { question: f.label, answer: f.value, page, posting_url: postingUrl, form_url: form, title, by: "ai", prev: [] });
    out.push(made ? `${f.label.slice(0, 50)}: ${(made.grounds ?? []).length} (made now${made.unsupported?.length ? `, ${made.unsupported.length} sentences without one` : ""})` : `${f.label.slice(0, 50)}: could not be made`);
  }
  return out;
}
