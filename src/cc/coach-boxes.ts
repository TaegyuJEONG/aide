// Which posting each Career Coach box is about (2026-12-08, the user asked for this). The judging fast path's box (judge-*) and a Coach the main handed
// work to are both noted here with their posting's address; when "let's apply" (or "no") is taken for a posting, cc/main.ts
// closeCoach closes the boxes of that posting only. Pure code; kept as long as Aide runs, like the boxes.
const urls = new Map<string, string>();

/** tracking and the like: not part of which posting it is */
const TRACKING = /^(utm_.*|trk.*|ref|refid|trackingid|src|source|gclid|fbclid|lipi|licu|ebp|position|pagenum|origin.*|originalsubdomain)$/i;

/** The posting an address stands for. "" when it is not a web address. */
export function postingKey(url: string): string {
  let u: URL;
  try { u = new URL(String(url ?? "").trim()); } catch { return ""; }
  if (!/^https?:$/.test(u.protocol)) return "";
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  if (/(^|\.)linkedin\.com$/.test(host)) { // the same job in the search list and on its own page
    const id = u.searchParams.get("currentJobId") ?? /\/jobs\/view\/(?:[^/]*?-)?(\d+)/.exec(u.pathname)?.[1];
    if (id) return `linkedin:${id}`;
  }
  const q = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).map(([k, v]) => `${k}=${v}`).sort().join("&");
  return `${host}${u.pathname.replace(/\/+$/, "")}${q ? `?${q}` : ""}${u.hash.startsWith("#/") ? u.hash : ""}`;
}

/** the first web address in an instruction ("Posting: … · https://…") */
export const firstUrl = (text: string) => /https?:\/\/[^\s"'<>()\]]+/.exec(String(text ?? ""))?.[0]?.replace(/[.,;]+$/, "") ?? "";

export function note(task: string, url: string) { if (task && postingKey(url)) urls.set(task, url); }
export const urlOf = (task: string) => urls.get(task) ?? "";
export function tasksFor(url: string): string[] {
  const k = postingKey(url);
  return k ? [...urls].filter(([, u]) => postingKey(u) === k).map(([t]) => t) : [];
}
export function forget(task: string) { urls.delete(task); }

/** Is this Coach's question "will you apply?" (and not something else it asks)? */
export const asksToApply = (q: { who?: string; question: string; yes: string }) =>
  q.who === "Career Coach" && /지원[^.?？]{0,14}(까요|할래요|하시겠)/.test(q.question) && /^(네|지원.*)$/.test(q.yes);
