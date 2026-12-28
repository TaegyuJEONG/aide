// Aide's language setting (aide config/settings.json "locale") in Command Center (2026-12-11).
// The setting picks the page language when it changes; the toggle still works after that. In English, Korean text that has
// no English of its own (stored titles, reports, questions) is shown translated. Only the screen changes: stored data stays.
// Korean is never shown in English: while the English is on its way the text is hidden, and when there is none a neutral
// English placeholder stands in (cc/test_english.py).
(() => {
  const setting = String(window.AIDE_LOCALE || "").startsWith("en") ? "en" : "ko";
  if (localStorage.getItem("cc-lang-setting") !== setting) {
    // first time with the Korean setting: leave the user's own choice alone
    if (setting === "en" || localStorage.getItem("cc-lang-setting")) localStorage.setItem("cc-lang", setting);
    localStorage.setItem("cc-lang-setting", setting);
  }
  // English: nothing Korean may ever be painted. The page stays hidden until its first pass is done, and later Korean text
  // that has no English yet is hidden (its parent element) until the English arrives.
  const css = document.createElement("style"); // (the server also puts this in <head> so it applies from the first byte)
  css.textContent = "html.tr-boot body{visibility:hidden}[data-trwait]{visibility:hidden}";
  document.head.appendChild(css);
  if (localStorage.getItem("cc-lang") === "en") { document.documentElement.classList.add("tr-boot"); setTimeout(unboot, 10000); }
  function unboot() { document.documentElement.classList.remove("tr-boot"); }
  function reveal() { unboot(); document.querySelectorAll("[data-trwait]").forEach((e) => e.removeAttribute("data-trwait")); }
  const HANGUL = /[가-힣]/, ATTRS = ["title", "placeholder", "aria-label", "alt"];
  const UNAVAILABLE = "(English text not available)", RETRY_MS = 300000, FIRST_RETRY_MS = 15000;
  const PIECE = 1500, ASK_CHARS = 12000; // a long text goes in pieces, and one request stays small enough to be answered in time
  // what the user types or what a form sends is never touched
  const SKIP = "script,style,textarea,[contenteditable]:not([contenteditable=false]),option:not([value]),#lang-toggle,[translate=no]";
  const known = new Map(), asked = new Set(), failed = new Set(), shown = new Map(); // shown: node → {attr → [original, english]}
  const english = () => localStorage.getItem("cc-lang") === "en";
  let queued = false, busy = false;

  const read = (n, a) => (a ? n.getAttribute(a) : n.nodeValue);
  const write = (n, a, v) => (a ? n.setAttribute(a, v) : (n.nodeValue = v));
  // the pieces of a text: cut at a line end, else at a space, else anywhere; joined again they are the text
  const pieces = (t) => (t.length <= PIECE ? [t] : t.match(new RegExp(`[^]{1,${PIECE}}(?:\\n|$)|[^]{1,${PIECE}}(?:\\s|$)|[^]{1,${PIECE}}`, "g")));
  /** The English of a text when every piece has it; else undefined, and what is still to be asked goes to `missing`. */
  function englishOf(text, missing) {
    let out = "", whole = true;
    for (const p of pieces(text)) {
      const k = p.trim();
      if (!HANGUL.test(k)) { out += p; continue; }
      const en = known.get(k);
      if (en === undefined) { whole = false; if (!asked.has(k)) missing.add(k); } else out += p.replace(k, () => en);
    }
    return whole ? out.replace(/(?:\(English text not available\)\s*){2,}/g, UNAVAILABLE) : undefined;
  }
  function visit(n, a, missing) {
    const text = read(n, a);
    if (!text || !HANGUL.test(text)) return;
    const key = text.trim();
    const en = englishOf(key, missing);
    if (en === undefined) {
      if (!a && n.parentElement) n.parentElement.setAttribute("data-trwait", "");
      else if (a) write(n, a, ""); // a tooltip has nothing to hide behind: empty until the English is here
      if (a) { if (!shown.has(n)) shown.set(n, {}); shown.get(n)[a] = [text, ""]; }
      return;
    }
    const to = text.replace(key, () => en);
    if (!shown.has(n)) shown.set(n, {});
    shown.get(n)[a || ""] = [text, to];
    write(n, a, to);
  }
  function restore() {
    for (const [n, by] of shown) for (const [a, [from, to]] of Object.entries(by)) if (read(n, a) === to) write(n, a, from);
    shown.clear();
  }
  function apply() {
    if (!english()) { restore(); reveal(); return null; }
    const missing = new Set();
    if (HANGUL.test(document.title || "")) document.title = "Aide"; // the tab name
    for (const n of shown.keys()) if (!n.isConnected) shown.delete(n);
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) if (!n.parentElement?.closest(SKIP)) visit(n, "", missing);
    for (const el of document.body.querySelectorAll(ATTRS.map((a) => `[${a}]`).join(",")))
      if (el.id !== "lang-toggle") for (const a of ATTRS) visit(el, a, missing);
    // text that now has its English is shown again
    for (const el of document.querySelectorAll("[data-trwait]")) {
      let korean = false;
      for (const c of el.childNodes) if (c.nodeType === 3 && HANGUL.test(c.nodeValue || "")) korean = true;
      if (!korean) el.removeAttribute("data-trwait");
    }
    if (!missing.size && !document.querySelector("[data-trwait]")) reveal();
    return missing;
  }
  async function pass() {
    queued = false;
    const missing = apply();
    if (!missing || !missing.size || busy) return;
    busy = true;
    const texts = [];
    let size = 0;
    for (const t of missing) {
      if (texts.length === 120 || (texts.length && size + t.length > ASK_CHARS)) break;
      texts.push(t);
      size += t.length;
    }
    texts.forEach((t) => asked.add(t));
    try {
      const r = await fetch("/api/translate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ texts }) });
      const out = (await r.json()).texts;
      texts.forEach((t, i) => { if (out[i] && out[i] !== t && out[i] !== UNAVAILABLE) known.set(t, out[i]); });
    } catch {}
    busy = false;
    // no English came back: English mode never paints Korean (2026-12-18, aide src/en-guard.mjs), so what is left without its
    // Korean parts is shown (an empty text when nothing is left), never the original
    texts.forEach((t) => { if (!known.has(t)) known.set(t, t.length > 160 ? UNAVAILABLE : stripKo(t)); });  // a long text without its Korean is only scraps: say so instead
    apply();
    schedule();
  }
  // the same taking-out as aide src/en-guard.mjs stripHangul: a bracket or quote with Hangul goes whole, then words with Hangul
  function stripKo(t) {
    const H = "[\\u1100-\\u11FF\\u3130-\\u318F\\uA960-\\uA97F\\uAC00-\\uD7AF\\uD7B0-\\uD7FF]", h = new RegExp(H);
    const s = t.replace(/\([^()]*\)|\[[^\[\]]*\]|'[^'\n]*'|"[^"\n]*"|‘[^’\n]*’|“[^”\n]*”/g, (m) => (h.test(m) ? "" : m))
      .replace(new RegExp(`[^\\s()\\[\\]]*${H}[^\\s()\\[\\]]*`, "g"), "").replace(new RegExp(H, "g"), "")
      .replace(/\s*([·•|/→])(?:\s*[·•|/→])+/g, " $1").replace(/(?:\s*[·•|,:/→-])+\s*$/g, "").replace(/^\s*(?:[·•|,:/→]\s*)+/g, "")
      .replace(/\(\s*\)|\[\s*\]/g, "").replace(/\s+([.,!?;:)])/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
    return /[A-Za-z0-9]/.test(s) ? s : "";
  }
  function schedule() { if (!queued) { queued = true; setTimeout(pass, 50); } }
  addEventListener("DOMContentLoaded", () => {
    const onChange = () => { apply(); schedule(); }; // synchronous: runs before the next paint
    new MutationObserver(onChange).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS, "lang"] });
    new MutationObserver(onChange).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] }); // the toggle
    apply(); unboot(); // from here every Korean text without English is hidden one by one, so the page can show
    schedule();
  });
})();
