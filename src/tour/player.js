// Aide's explanation tour, drawn on any web page .
//
// This file is injected into the user's tab by tour.mjs (through Aide's one Chrome connection) and only draws: Aide's own
// cursor, the light on the part (the rest goes dark), and the words bar with "이전" (previous) · "멈춤" (pause) · "다음" (next) · "끝" (end).
// The user's real mouse is never moved and the page is never focused. tour.mjs decides what plays when and reads each
// step aloud in Aide's voice; this page tells it what the user pressed through the binding __aideTourCmd.
//
// Order inside one step (why: see tour.mjs header): where to look first (scroll, Aide's cursor glides there, the rest
// goes dark; a small part is shown bigger in place), then the words. The light of the step before never waits for any of
// that (a leftover highlight made the motion look jerky): the moment the step
// changes, the lit hole sets off with the cursor to the next part, or closes (a scroll first) or goes (a click first). No pen ring is drawn (by design: no red circles). The sentence shows faint at once and darkens as the voice reaches it.
(() => {
  const V = 8;
  try { window.__aideTour && window.__aideTour.destroy(); } catch (_) {}   // an older drawing (a reload of tour.mjs, a new version)

  const EN = window.__aideTourEn === true;   // English mode (tour.mjs sets it from the locale): every label the overlay draws is English
  const L = (ko, en) => (EN ? en : ko);
  const INK = "#17181a", AIDE = "#2c7487";
  const host = document.createElement("div");
  host.id = "aide-tour-host";
  host.setAttribute("style", "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
:host{all:initial}
*{box-sizing:border-box}
.spot{position:fixed;left:0;top:0;width:0;height:0;border-radius:16px;box-shadow:0 0 0 200vmax rgba(18,22,30,.0);transition:box-shadow .45s ease, opacity .3s ease;opacity:0;pointer-events:none}
.spot.on{opacity:1;box-shadow:0 0 0 200vmax rgba(18,22,30,.16)}
.spot.focus{border-radius:12px}
.spot.focus.on{box-shadow:0 0 0 2px rgba(255,255,255,.85),0 0 0 200vmax rgba(14,16,20,.72)}
.spot.focus.on.shut{box-shadow:0 0 0 2px rgba(255,255,255,0),0 0 0 200vmax rgba(14,16,20,.72);transition:box-shadow .18s ease}
.num{position:fixed;width:22px;height:22px;border-radius:50%;background:${AIDE};color:#fff;font:600 12px/22px "Geist Mono",ui-monospace,monospace;text-align:center;pointer-events:none;opacity:0;transition:opacity .3s ease;box-shadow:0 4px 10px -4px rgba(0,0,0,.4)}
.num.on{opacity:1}
.chg{position:fixed;max-width:260px;padding:8px 11px;border-radius:12px;background:#fff;box-shadow:0 0 0 1px rgba(23,24,26,.08),0 14px 30px -18px rgba(0,0,0,.45);font:12.5px/1.45 "Wanted Sans","Apple SD Gothic Neo",sans-serif;color:#4e5968;opacity:0;transform:translateY(4px);transition:opacity .3s ease, transform .3s ease;pointer-events:none}
.chg.on{opacity:1;transform:none}
.chg b{display:block;font:600 10.5px "Geist Mono",ui-monospace,monospace;letter-spacing:.05em;color:#8b95a1;margin-top:4px}
.chg b:first-child{margin-top:0}
.chg s{color:#8b95a1}
.chg span.now{color:${INK}}
.cur{position:fixed;left:0;top:0;width:26px;height:30px;pointer-events:none;opacity:0;transition:opacity .25s ease;will-change:transform;filter:drop-shadow(0 3px 5px rgba(0,0,0,.28))}
.cur.on{opacity:1}
.cur svg{display:block}
.cur .who{position:absolute;left:19px;top:21px;padding:2px 7px;border-radius:999px;background:${AIDE};color:#fff;font:600 10px/1.5 "Geist Mono",ui-monospace,monospace;letter-spacing:.06em;white-space:nowrap}
.cur.press svg{animation:press .32s ease}
@keyframes press{50%{transform:scale(.82) translate(2px,2px)}}
.ripple{position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:2px solid ${AIDE};pointer-events:none;animation:rip .5s ease-out forwards}
@keyframes rip{from{transform:scale(.3);opacity:1}to{transform:scale(1.4);opacity:0}}
.bar{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);width:min(720px,calc(100vw - 32px));padding:12px 14px 10px;border-radius:18px;background:rgba(255,255,255,.94);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 0 0 1px rgba(23,24,26,.07),0 24px 48px -24px rgba(15,42,74,.45);font-family:"Wanted Sans","Apple SD Gothic Neo","Noto Sans KR",sans-serif;color:${INK};pointer-events:auto;opacity:0;transition:opacity .3s ease, top .35s ease, bottom .35s ease}
.bar.on{opacity:1}
.bar.top{bottom:auto;top:18px}
.head{display:flex;align-items:center;gap:8px;font:600 10.5px "Geist Mono",ui-monospace,monospace;letter-spacing:.06em;color:#8b95a1}
.head .aide{color:#fff;background:${AIDE};padding:2px 7px;border-radius:999px}
.head .title{color:#4e5968;letter-spacing:.02em;font:500 12px "Wanted Sans","Apple SD Gothic Neo",sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.head .n{margin-left:auto}
.dots{display:flex;gap:4px;align-items:center}
.dots i{width:6px;height:6px;border-radius:50%;background:rgba(23,24,26,.14);cursor:pointer;pointer-events:auto}
.dots i.done{background:rgba(23,24,26,.42)}
.dots i.now{background:${AIDE};width:16px;border-radius:3px}
.say{margin:8px 0 2px;font:15px/1.55 "Wanted Sans","Apple SD Gothic Neo",sans-serif;letter-spacing:-.005em;min-height:23px}
.say .done{color:${INK}}
.say .rest{color:rgba(23,24,26,.38)}
.outline{margin:6px 0 2px;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:4px 6px;font:12px "Wanted Sans","Apple SD Gothic Neo",sans-serif;color:#6b7684}
.outline li{padding:3px 9px;border-radius:999px;background:rgba(23,24,26,.05)}
.outline[hidden]{display:none}
.outline li.now{background:rgba(44,116,135,.12);color:${AIDE}}
.outline li i{font-style:normal;display:inline-grid;place-items:center;width:15px;height:15px;margin-right:5px;border-radius:50%;background:${AIDE};color:#fff;font:600 9.5px "Geist Mono",ui-monospace,monospace}
.ctl{display:flex;align-items:center;gap:6px;margin-top:6px}
.ctl .note{flex:1;min-width:0;font:12px "Wanted Sans","Apple SD Gothic Neo",sans-serif;color:#8b95a1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ctl button{all:unset;cursor:pointer;padding:6px 12px;border-radius:999px;font:500 12.5px "Wanted Sans","Apple SD Gothic Neo",sans-serif;color:#333d4b;background:rgba(23,24,26,.05)}
.ctl button:hover{background:rgba(23,24,26,.1)}
.ctl button.go{background:${INK};color:#fff}
.ctl button.go.pulse{animation:pulse 1.6s ease-in-out infinite}
@keyframes pulse{50%{box-shadow:0 0 0 5px rgba(23,24,26,.12)}}
.ctl button[disabled]{opacity:.35;pointer-events:none}
.ctl kbd{font:10px "Geist Mono",ui-monospace,monospace;color:#8b95a1;margin-left:4px}
</style>
<div class="spot"></div>
<div class="chg"></div>
<div class="cur"><svg width="22" height="26" viewBox="0 0 22 26"><path d="M2 2 L2 21 L7.2 16.4 L10.6 24 L14 22.5 L10.7 15.1 L18 14.6 Z" fill="${INK}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="who">AIDE</span></div>
<div class="bar" role="region" aria-label="${L("Aide 설명", "Aide explanation")}">
  <div class="head"><span class="aide">AIDE</span><span class="title"></span><span class="dots"></span><span class="n"></span></div>
  <div class="say"></div>
  <ul class="outline" hidden></ul>
  <div class="ctl"><span class="note"></span>
    <button data-c="prev">◀ ${L("이전", "Back")}</button><button data-c="pause">❚❚ ${L("멈춤", "Pause")}</button><button data-c="next" class="go">${L("다음", "Next")} ▶</button><button data-c="end" title="${L("끝내기 (Esc)", "End (Esc)")}">✕</button></div>
</div>`;
  (document.body || document.documentElement).appendChild(host);
  const $ = (s) => root.querySelector(s);
  const spot = $(".spot"), chg = $(".chg"), cur = $(".cur"), bar = $(".bar");

  const S = { script: null, i: -1, el: null, state: "idle", cx: null, cy: null, tween: null, voice: null, nums: [], raf: 0, alive: true, run: 0, light: null, shown: null, shutAt: null };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const send = (o) => { try { if (typeof window.__aideTourCmd === "function") window.__aideTourCmd(JSON.stringify(o)); } catch (_) {} };

  // ---------- finding what a step points at ----------
  const visible = (el) => { if (!el || !el.isConnected) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
  // target: "css selector" | {css, text} (the smallest visible element under css whose text contains text) | {text}
  // {css, region:[x,y,w,h], of:[W,H]}: a part inside a picture (an <img> that is an SVG): the box is where that part of the picture is now.
  // A see-through box is laid over it (page coordinates, no clicks); every find puts it back where the part is.
  const ghosts = new Map();
  function ghostOf(t) {
    const img = [...document.querySelectorAll(t.css)].find(visible);
    if (!img) return null;
    const r = img.getBoundingClientRect(), [rx, ry, rw, rh] = t.region, [W, H] = t.of || [img.naturalWidth || 1, img.naturalHeight || 1];
    const key = JSON.stringify([t.css, t.region]);
    let g = ghosts.get(key);
    if (!g || !g.isConnected) { g = document.createElement("div"); g.setAttribute("data-aide-tour-ghost", ""); g.style.cssText = "position:absolute;pointer-events:none"; document.body.appendChild(g); ghosts.set(key, g); }
    const sx = r.width / W, sy = r.height / H;
    g.style.left = r.left + scrollX + rx * sx + "px"; g.style.top = r.top + scrollY + ry * sy + "px";
    g.style.width = rw * sx + "px"; g.style.height = rh * sy + "px";
    return g;
  }
  // a lazy picture far down the page has no size yet: ask for it now, so it can be found and scrolled to
  const eager = (css) => { try { for (const im of document.querySelectorAll(css)) if (im.tagName === "IMG" && im.loading === "lazy") im.loading = "eager"; } catch (_) {} };
  function find(t) {
    if (!t) return null;
    eager(typeof t === "string" ? t : t.css);
    if (typeof t === "object" && t.region) return ghostOf(t);
    if (typeof t === "string") { for (const el of document.querySelectorAll(t)) if (visible(el)) return el; return null; }
    const scope = t.css ? [...document.querySelectorAll(t.css)].filter(visible) : [document.body];
    if (!t.text) return scope[0] || null;
    let best = null, bestA = Infinity;
    for (const s of scope) {
      for (const el of [s, ...s.querySelectorAll("*")]) {
        if (!visible(el) || !(el.innerText || "").includes(t.text)) continue;
        const r = el.getBoundingClientRect(), a = r.width * r.height;
        if (a < bestA) { best = el; bestA = a; }
      }
    }
    return best;
  }
  async function waitFor(t, ms) {
    const end = Date.now() + ms;
    for (;;) { const el = find(t); if (el || Date.now() > end) return el; await sleep(80); }
  }
  // the area the words bar leaves free
  const free = () => { const top = bar.classList.contains("top"), h = bar.offsetHeight + 30; return { top: top ? h : 12, bottom: innerHeight - (top ? 12 : h) }; };
  const inView = (el) => { const r = el.getBoundingClientRect(), f = free(); return r.top >= f.top && r.bottom <= f.bottom; };
  async function bringIntoView(el) {
    if (inView(el)) return;
    const r = el.getBoundingClientRect(), f = free();
    const tall = r.height > f.bottom - f.top;
    const was = el.style.scrollMarginTop;
    if (tall) el.style.scrollMarginTop = "110px";   // below a sticky page header
    el.scrollIntoView({ behavior: "smooth", block: tall ? "start" : "center", inline: "nearest" });
    setTimeout(() => { el.style.scrollMarginTop = was; }, 1600);
    // done when it stops moving (smooth scroll has no end event everywhere)
    let last = "", still = 0;
    const end = Date.now() + 1500;
    while (Date.now() < end && still < 3) { await sleep(60); const b = el.getBoundingClientRect(), k = `${Math.round(b.top)},${Math.round(b.left)}`; still = k === last ? still + 1 : 0; last = k; }
  }
  // the words bar goes to the top when the thing pointed at sits where it would cover it
  function placeBar(el) {
    if (!el) return;
    const r = el.getBoundingClientRect(), h = bar.offsetHeight + 30;
    const coversBottom = r.bottom > innerHeight - h && r.top < innerHeight - h + 10;
    const coversTop = r.top < h;
    bar.classList.toggle("top", coversBottom && !coversTop);
  }

  // ---------- drawing ----------
  const PAD = 7;
  function rectOf(el, pad = PAD) { const r = el.getBoundingClientRect(); return { x: r.left - pad, y: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 }; }
  function put(node, r) { node.style.left = r.x + "px"; node.style.top = r.y + "px"; node.style.width = r.w + "px"; node.style.height = r.h + "px"; }
  const padFor = (el) => { const r = el.getBoundingClientRect(); return r.width > innerWidth * 0.6 || r.height > innerHeight * 0.45 ? 10 : PAD; };
  // ---------- the lit hole ----------
  // It is where S.el is now (or the closed point S.shutAt); S.light is the way there from where it was, for ms.
  const middle = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2, w: 0, h: 0 });
  const isOpen = () => spot.classList.contains("focus") && spot.classList.contains("on") && !spot.classList.contains("shut");
  function drawLight() {
    const to = S.el && S.el.isConnected ? rectOf(S.el, S.pad) : S.shutAt;
    if (!to) return;
    let r = to;
    const L = S.light;
    if (L) {
      const k = Math.min(1, (performance.now() - L.t0) / L.ms), e = ease(k), from = L.from || middle(to);
      r = {}; for (const p of ["x", "y", "w", "h"]) r[p] = from[p] + (to[p] - from[p]) * e;
      if (k >= 1) S.light = null;
    }
    put(spot, r); S.shown = r;
  }
  // with the cursor's glide: from the part before, or (closed) opening out of the middle of the next one
  function lightTo(el, ms) {
    if (!spot.classList.contains("focus") || !spot.classList.contains("on")) return;   // no dark yet: mark() brings it
    S.light = { from: isOpen() ? S.shown : null, t0: performance.now(), ms };
    S.el = el; S.pad = padFor(el); S.shutAt = null;
    spot.classList.remove("shut");
    drawLight();
  }
  // the hole closes where it is (the page is about to scroll); the dark stays
  function shut() {
    if (!isOpen() || !S.shown) return lightOff();
    S.el = null; S.shutAt = middle(S.shown);
    S.light = { from: S.shown, t0: performance.now(), ms: 180 };
    spot.classList.add("shut");
  }
  // light and dark both leave (a click on the page comes first, or the next view is not a lit one)
  function lightOff() { S.el = null; S.shutAt = null; S.light = null; spot.classList.remove("on"); }
  // where Aide's cursor tip rests: near the start of the thing (where reading starts), not on top of its words
  function tipOf(el, how) {
    const r = el.getBoundingClientRect();
    if (how === "center") return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    // from below, at its lower-left corner: the cursor and its tag hang under the thing, off its words
    return { x: r.left + Math.min(18, r.width * 0.15), y: r.bottom - Math.min(6, r.height * 0.2) };
  }
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  function glide(el, how, announce, light) {
    const to0 = tipOf(el, how);
    if (S.cx == null) { S.cx = Math.min(innerWidth - 40, to0.x + 140); S.cy = Math.min(innerHeight - 40, to0.y + 90); }
    const from = { x: S.cx, y: S.cy }, d = Math.hypot(to0.x - from.x, to0.y - from.y);
    const ms = Math.max(320, Math.min(850, 260 + d * 0.45));   // farther takes longer, but never slow
    cur.classList.add("on");
    if (light) lightTo(el, ms);
    if (announce) send({ cmd: "aim", ms: Math.round(ms) });   // tour.mjs asks for the voice now, so it sounds just after the pen
    // a hidden tab runs no animation frames: the timer finishes the glide there, so a step never hangs
    return new Promise((res) => { const tw = { from, el, how, t0: performance.now(), ms, res }; S.tween = tw; setTimeout(() => { if (S.tween === tw) { S.tween = null; S.follow = tw; } res(); }, ms + 120); });
  }
  function frame() {
    if (!S.alive) return;
    S.raf = requestAnimationFrame(frame);
    drawLight();
    if (S.el && S.el.isConnected) placeChg(S.el);
    const bb = bar.getBoundingClientRect();
    S.nums.forEach((n) => {
      if (!n.el.isConnected) return;
      const b = n.el.getBoundingClientRect(), x = b.left - 11, y = b.top - 11;
      const hide = y < 0 || y > innerHeight - 22 || (x + 22 > bb.left && x < bb.right && y + 22 > bb.top && y < bb.bottom);
      n.dot.style.left = x + "px"; n.dot.style.top = y + "px"; n.dot.style.visibility = hide ? "hidden" : "";
    });
    if (S.tween) {
      const tw = S.tween, to = tipOf(tw.el, tw.how), k = Math.min(1, (performance.now() - tw.t0) / tw.ms), e = ease(k);
      S.cx = tw.from.x + (to.x - tw.from.x) * e; S.cy = tw.from.y + (to.y - tw.from.y) * e;
      if (k >= 1) { S.tween = null; S.follow = tw; tw.res(); }
    } else if (S.follow && S.follow.el.isConnected) { const to = tipOf(S.follow.el, S.follow.how); S.cx = to.x; S.cy = to.y; }
    if (S.cx != null) cur.style.transform = `translate(${S.cx - 2}px,${S.cy - 2}px)`;
    if (S.voice) words();
  }
  function placeChg(el) {
    if (!chg.classList.contains("on")) return;
    const r = el.getBoundingClientRect(), w = chg.offsetWidth, h = chg.offsetHeight;
    let x = r.right + 16, y = r.top;
    if (x + w > innerWidth - 12) { x = Math.max(12, r.left); y = r.bottom + 14; }
    if (y + h > innerHeight - 12) y = Math.max(12, r.top - h - 14);
    chg.style.left = x + "px"; chg.style.top = y + "px";
  }
  // A small part is made bigger where it is while it is lit (design: light only that item, enlarge it when small): a
  // transform only, so nothing on the page moves; the lit hole and the cursor follow its new box every frame. Put back
  // as the light leaves it. step.zoom: false never, a number for that scale.
  const SMALL_W = 160, SMALL_H = 44;
  function zoomIn(el, want) {
    zoomOut();
    if (want === false) return;
    const r = el.getBoundingClientRect();
    const small = r.width > 0 && r.height > 0 && (r.width < SMALL_W && r.height < SMALL_H * 2.2 || r.height < SMALL_H && r.width < 360);
    if (!small && typeof want !== "number") return;
    const k = typeof want === "number" ? want : Math.max(1.25, Math.min(1.8, SMALL_W / r.width, (SMALL_H * 1.4) / r.height));
    const was = { transform: el.style.transform, transition: el.style.transition, origin: el.style.transformOrigin, display: el.style.display };
    const cs = getComputedStyle(el);
    if (cs.display === "inline") el.style.display = "inline-block";   // a transform does nothing on an inline box
    const base = cs.transform && cs.transform !== "none" ? cs.transform + " " : "";
    el.style.transformOrigin = "center center";
    el.style.transition = (was.transition ? was.transition + ", " : "") + "transform .35s cubic-bezier(.3,.6,.2,1)";
    void el.offsetWidth;
    el.style.transform = `${base}scale(${k.toFixed(2)})`;
    S.zoom = { el, was };
  }
  function zoomOut() {
    const z = S.zoom; S.zoom = null;
    if (!z || !z.el.isConnected) return;
    z.el.style.transform = z.was.transform;
    setTimeout(() => { if (S.zoom && S.zoom.el === z.el) return; z.el.style.transition = z.was.transition; z.el.style.transformOrigin = z.was.origin; z.el.style.display = z.was.display; }, 380);
  }
  // what was added around the part (the light itself: lightTo, shut, lightOff)
  function unmark() {
    zoomOut();
    chg.classList.remove("on");
    S.nums.forEach((n) => n.dot.remove()); S.nums = [];
  }
  const isLit = (how) => how !== "spot" && how !== "none";
  function mark(el, how, zoom) {
    S.el = el; S.light = null; S.shutAt = null;
    if (isLit(how)) zoomIn(el, zoom);
    S.pad = padFor(el);
    spot.classList.remove("shut");
    // focus (the default): the rest goes dark and only this part stays lit; its hole came here with the cursor.
    // spot: only a light dim (the whole view). A script's older "pen" and "under" are focus too.
    const lit = isLit(how), wasLit = spot.classList.contains("focus") && spot.classList.contains("on");
    if (lit && !wasLit) { spot.classList.add("focus"); spot.classList.remove("on"); }
    if (!lit) spot.classList.remove("focus");
    drawLight();
    if (lit) void spot.offsetWidth;   // the hole is in place before the dark fades in
    if (how !== "none") spot.classList.add("on");
  }
  function numbers(items) {
    S.nums = items.map(({ el, k }) => { const dot = document.createElement("div"); dot.className = "num"; dot.textContent = String(k + 1); root.appendChild(dot); return { el, dot }; });
    requestAnimationFrame(() => S.nums.forEach((n, i) => setTimeout(() => n.dot.classList.add("on"), i * 120)));
  }
  async function press(el) {
    cur.classList.remove("press"); void cur.offsetWidth; cur.classList.add("press");
    const rp = document.createElement("div"); rp.className = "ripple"; rp.style.left = S.cx + "px"; rp.style.top = S.cy + "px"; root.appendChild(rp); setTimeout(() => rp.remove(), 600);
    await sleep(160);
    el.click();   // a plain DOM click on the page's own element: the real mouse does not move
    await sleep(380);
  }

  // ---------- the words bar ----------
  function head() {
    const sc = S.script, n = sc.steps.length;
    const st = sc.steps[S.i] || {};
    $(".title").textContent = (sc.title || "") + (st.title && S.i > 0 && S.i < sc.steps.length - 1 ? ` › ${st.title}` : "");
    $(".dots").innerHTML = sc.steps.map((s, k) => `<i class="${k < S.i ? "done" : k === S.i ? "now" : ""}" data-k="${k}" title="${esc(s.title || "")}"></i>`).join("");
    $(".n").textContent = `${S.i + 1}/${n}`;
    $("[data-c=prev]").disabled = S.i <= 0;
    $("[data-c=next]").textContent = S.i >= n - 1 ? L("끝", "End") : L("다음", "Next") + " ▶";
  }
  function words() {
    const v = S.voice, t = v.text;
    let k = 0;
    const now = Date.now();
    if (v.at && now >= v.at) k = v.ms ? v.from + (v.to - v.from) * Math.min(1, (now - v.at) / v.ms) : v.to;
    else k = v.from;
    k = Math.max(0, Math.min(t.length, Math.round(k)));
    if (k === v.k) return;
    v.k = k;
    $(".say").innerHTML = `<span class="done">${esc(t.slice(0, k))}</span><span class="rest">${esc(t.slice(k))}</span>`;
  }
  const NOTE = EN ? {
    playing: "", waiting: "Press 'Next' or the → key", paused: "Paused. Press 'Resume' to hear this step again",
    asking: "Listening. When you are done asking, press 'Resume'", answered: "Press 'Resume' to continue where you stopped", missing: "Could not find this part on the screen", ended: "That's all",
  } : {
    playing: "", waiting: "‘다음’을 누르거나 → 키", paused: "멈췄어요. ‘이어서’를 누르면 이 스텝을 다시 말해요",
    asking: "듣고 있어요. 다 물어보시면 ‘이어서’를 눌러요", answered: "‘이어서’를 누르면 하던 데부터 이어서 봐요", missing: "이 부분을 화면에서 찾지 못했어요", ended: "여기까지예요",
  };
  function setState(st) {
    S.state = st;
    const p = $("[data-c=pause]"), nx = $("[data-c=next]");
    const stopped = st === "paused" || st === "asking" || st === "answered";
    p.textContent = stopped ? "▶ " + L("이어서", "Resume") : "❚❚ " + L("멈춤", "Pause");
    p.classList.toggle("go", stopped);
    nx.classList.toggle("go", !stopped);
    nx.classList.toggle("pulse", st === "waiting");
    p.classList.toggle("pulse", st === "answered");
    p.disabled = st === "ended";
    $(".note").textContent = NOTE[st] || "";
  }

  root.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-c], .dots i");
    if (!b) return;
    if (b.dataset.k != null) return send({ cmd: "goto", i: Number(b.dataset.k) });
    let c = b.dataset.c;
    if (c === "pause") c = S.state === "paused" || S.state === "asking" || S.state === "answered" ? "resume" : "pause";
    if (c === "next" && S.i >= S.script.steps.length - 1) c = "end";
    send({ cmd: c });
    if (c === "end") api.destroy();   // ✕ closes the drawing itself: it goes even when the program that drew it is gone
  });
  // keys only while the tour is up, and never while the user types
  const onKey = (e) => {
    if (!S.script || S.state === "idle") return;
    const a = document.activeElement, typing = a && (a.isContentEditable || /^(input|textarea|select)$/i.test(a.tagName));
    if (typing) return;
    const map = { ArrowRight: "next", ArrowLeft: "prev", " ": S.state === "playing" || S.state === "waiting" ? "pause" : "resume", Escape: "end" };
    const c = map[e.key];
    if (!c) return;
    e.preventDefault(); e.stopPropagation();
    send({ cmd: c === "next" && S.i >= S.script.steps.length - 1 ? "end" : c });
    if (c === "end") api.destroy();
  };
  window.addEventListener("keydown", onKey, true);
  // the user went to another tab: they are not watching, so the tour waits (it does not talk to an empty room)
  const onVis = () => { if (document.visibilityState === "hidden" && (S.state === "playing" || S.state === "waiting")) send({ cmd: "pause", why: "hidden" }); };
  document.addEventListener("visibilitychange", onVis);

  // ---------- what tour.mjs calls ----------
  const api = {
    v: V,
    load(script) {
      S.script = script; S.i = -1;
      bar.classList.add("on");
      setState("playing");
      if (!S.raf) frame();
      return { steps: script.steps.length, visible: document.visibilityState === "visible" };
    },
    // one step's picture: navigate (clicks), find, scroll, glide, mark. Words come after, from voice().
    async show(i) {
      const sc = S.script, st = sc.steps[i];
      if (!st) return { ok: false, why: "no step" };
      // a newer show() or end() takes over: this one draws nothing more (its late mark brought an old light back)
      const run = ++S.run, old = () => run !== S.run, superseded = { ok: false, why: "superseded" };
      S.i = i; S.voice = null; S.tween = null; S.follow = null;
      head();
      unmark();
      // the sentence is there at once, faint: the eye can read ahead (the Aide box does the same)
      $(".say").innerHTML = `<span class="rest">${esc(st.say || "")}</span>`;
      const ol = $(".outline");
      ol.hidden = !st.outline && !st.number;   // the plan at the start, the same parts numbered at the end
      if (!ol.hidden) ol.innerHTML = sc.steps.slice(1, -1).map((s, k) => `<li>${st.number ? `<i>${k + 1}</i>` : ""}${esc(s.title || "")}</li>`).join("");
      // the light of the step before leaves now, not after the scroll and the glide
      const lit = isLit(st.mark), here = !st.go && find(st.target);
      if (here) placeBar(here);
      if (!lit || st.go) lightOff();
      else if (here && inView(here) && isOpen()) S.el = null;   // stays one frame, then sets off with the cursor below
      else shut();
      for (const g of st.go || []) {   // reach the place first (a tab, a sub-tab): shown as Aide clicking it
        const el = await waitFor(g.click, 4000);
        if (old()) return superseded;
        if (!el) return { ok: false, why: `go: ${JSON.stringify(g.click)}` };
        await bringIntoView(el); if (old()) return superseded;
        await glide(el, "center"); if (old()) return superseded;
        await press(el); await sleep(g.wait || 250);
        if (old()) return superseded;
      }
      const el = await waitFor(st.target, st.go ? 4000 : 1500);
      if (old()) return superseded;
      if (!el) { lightOff(); setState("missing"); return { ok: false, why: `target: ${JSON.stringify(st.target)}` }; }
      setState("playing");
      placeBar(el);
      await bringIntoView(el);
      if (old()) return superseded;
      placeBar(el);
      await glide(el, st.point || (el.getBoundingClientRect().width < 120 ? "center" : "start"), true, lit);
      if (old()) return superseded;
      mark(el, st.mark || "focus", st.zoom);
      const penAt = Date.now();
      if (st.change) {
        chg.innerHTML = `<b>${L("전", "Before")}</b><s>${esc(st.change.before)}</s><b>${L("지금", "Now")}</b><span class="now">${esc(st.change.after)}</span>`;
        setTimeout(() => { if (!old()) chg.classList.add("on"); }, 250);
      }
      if (st.number) numbers(sc.steps.slice(1, -1).map((s, k) => ({ el: find(s.target), k })).filter((x) => x.el && x.el !== el));
      if (st.click) { await press(el); if (old()) return superseded; }
      return { ok: true, at: penAt };
    },
    // where the voice is: chars [from, to) of the step's words start sounding at epoch ms `at` and take `ms`
    voice(v) {
      const st = S.script && S.script.steps[S.i];
      if (!st) return;
      S.voice = { text: st.say || "", from: v.from || 0, to: v.to == null ? (st.say || "").length : v.to, at: v.at || 0, ms: v.ms || 0, k: -1 };
    },
    state(st) { setState(st); return st; },
    end() {
      S.run++; unmark(); lightOff(); S.follow = null; S.tween = null; cur.classList.remove("on");
      S.voice = null; S.i = S.script ? S.script.steps.length - 1 : 0;
      setState("ended");
      $(".say").innerHTML = `<span class="done">${esc((S.script && S.script.bye) || L("둘러보기를 마쳤어요.", "The tour is done."))}</span>`;
      setTimeout(() => api.destroy(), 1800);
    },
    destroy() {
      S.alive = false; cancelAnimationFrame(S.raf); zoomOut();
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("visibilitychange", onVis);
      host.remove();
      for (const g of ghosts.values()) g.remove();
      if (window.__aideTour === api) delete window.__aideTour;
    },
    where() { return { i: S.i, state: S.state, visible: document.visibilityState === "visible", zoom: S.zoom ? Number((/scale\(([\d.]+)\)/.exec(S.zoom.el.style.transform) || [])[1] || 0) : 0 }; },
  };
  window.__aideTour = api;
  return "ok";
})();
