// Aide's cursor where a Writer's hand presses (2026-12-07, D47, docs/common-rules.md; was the 'me' line me-2: the pointer is visible when clicking). The hand presses through Chrome's debugging connection, so nothing moves on screen and
// a user who looks at the tab sees fields change by themselves. cdpmux.mjs asks this drawing first for each mouse move and
// press of a Writer's hand in an application tab: when the tab is in front, Aide's own cursor (the tour's arrow, tag AIDE)
// glides to the spot and shows the press; in a background tab it draws nothing and the hand does not wait.
// It only draws: pointer-events none, outside the page's own tree (a shadow root), never moved by the user's real mouse.
export const POINTER_V = 1;
const INK = "#17181a", AIDE = "#2c7487";
/** ms the hand's move waits in a tab the user sees, so the cursor arrives before the press */
export const GLIDE_MS = 320;

/** One expression: draws (or moves) the cursor to x, y. Returns "glide" (moved, visible), "here" (visible, already there) or
 *  "hidden" (the tab is not in front: nothing drawn). */
export function pointerExpr(x, y, press) {
  return `(() => {
  if (document.visibilityState !== "visible") return "hidden";
  const X = ${Number(x) || 0}, Y = ${Number(y) || 0};
  let p = window.__aidePointer;
  if (!p || !p.host.isConnected || p.v !== ${POINTER_V}) {
    try { p && p.host.remove(); } catch (_) {}
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.setAttribute("style", "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;");
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = \`<style>
.cur{position:fixed;left:0;top:0;pointer-events:none;opacity:0;transition:opacity .25s ease, transform ${GLIDE_MS - 40}ms cubic-bezier(.3,.6,.2,1);filter:drop-shadow(0 3px 5px rgba(0,0,0,.28))}
.cur.on{opacity:1}
.cur svg{display:block}
.who{position:absolute;left:19px;top:21px;padding:2px 7px;border-radius:999px;background:${AIDE};color:#fff;font:600 10px/1.5 ui-monospace,monospace;letter-spacing:.06em;white-space:nowrap}
.cur.press svg{animation:press .32s ease}
@keyframes press{50%{transform:scale(.82) translate(2px,2px)}}
.rip{position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:2px solid ${AIDE};pointer-events:none;animation:rip .5s ease-out forwards}
@keyframes rip{from{transform:scale(.3);opacity:1}to{transform:scale(1.4);opacity:0}}
</style><div class="cur"><svg width="22" height="26" viewBox="0 0 22 26"><path d="M2 2 L2 21 L7.2 16.4 L10.6 24 L14 22.5 L10.7 15.1 L18 14.6 Z" fill="${INK}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="who">AIDE</span></div>\`;
    (document.documentElement || document.body).appendChild(host);
    p = window.__aidePointer = { v: ${POINTER_V}, host, root, cur: root.querySelector(".cur"), x: null, y: null, t: 0 };
  }
  const first = p.x == null, far = first || Math.hypot(X - p.x, Y - p.y) > 4;
  if (first) { p.cur.style.transition = "none"; p.cur.style.transform = "translate(" + (X + 120) + "px," + (Y + 80) + "px)"; void p.cur.offsetWidth; p.cur.style.transition = ""; }
  p.cur.classList.add("on");
  p.cur.style.transform = "translate(" + (X - 2) + "px," + (Y - 2) + "px)";
  p.x = X; p.y = Y;
  ${press ? `p.cur.classList.remove("press"); void p.cur.offsetWidth; p.cur.classList.add("press");
  const r = document.createElement("div"); r.className = "rip"; r.style.left = X + "px"; r.style.top = Y + "px"; p.root.appendChild(r); setTimeout(() => r.remove(), 600);` : ""}
  clearTimeout(p.t); p.t = setTimeout(() => p.cur.classList.remove("on"), 2500);   // gone a moment after the hand stops
  return far ? "glide" : "here";
})()`;
}
