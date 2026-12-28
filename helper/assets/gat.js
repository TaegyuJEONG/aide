// The look of a subagent (role): a soul flame wearing a gat (traditional Korean hat) (confirmed by the user 2026-12-06, 6th mockup).
// Source: command-center/docs/aide-look/gat5.js (3D model) + gat6.js (motion). Only what was needed to put it in the app was carried over.
// What changed: the tail sway and rotation speed were fitted to the length of one loop, so that the motion joins up exactly on every loop (since pre-baked images are played on repeat).
// The same code is also in the command center (cc/app.html). If you fix one, fix the other too.
const GAT = (() => {
  const K5 = "#121317";
  const SOUL = { pm: "#e2b23c", coder: "#3fa9c9", designer: "#de6f9c", bd: "#e88f4c", "career coach": "#6f8fe0", applier: "#3bb58c", other: "#8f9bb3" };
  const ALIAS = { planner: "pm", dev: "coder", sales: "bd", coach: "career coach", "application writer": "applier" };
  const key = role => { const r = String(role || "").toLowerCase(); const k = ALIAS[r] || r; return SOUL[k] ? k : "other"; };
  function cam({ elev = 26, roll = -7, yaw = 0, F = 260 } = {}) {
    const e = elev * Math.PI / 180, r = roll * Math.PI / 180, w = yaw * Math.PI / 180;
    return ([x, y, z]) => {
      const x1 = x * Math.cos(r) - y * Math.sin(r), y1 = x * Math.sin(r) + y * Math.cos(r), z1 = z;
      const x2 = x1 * Math.cos(w) + z1 * Math.sin(w), z2 = -x1 * Math.sin(w) + z1 * Math.cos(w);
      const up = y1 * Math.cos(e) - z2 * Math.sin(e), depth = z2 * Math.cos(e) + y1 * Math.sin(e);
      const k = F / (F - depth);
      return [x2 * k, -up * k, depth];
    };
  }
  const P = pts => pts.map(p => p[0].toFixed(2) + " " + p[1].toFixed(2)).join(" L");
  const ring = (pr, r, y, n = 96) => Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2; return pr([Math.cos(a) * r, y, Math.sin(a) * r]); });
  function hull(pts) {
    const p = pts.map(q => [q[0], q[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (const q of p.slice().reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }
  const mix = (a, b, t) => { const h = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16)); const A = h(a), B = h(b); return "#" + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, "0")).join(""); };
  const SH = { rb: 11.5, rt: 10, H: 37, R: 47, D: 11, S: 30, s: 12 };
  const brimY = (t, D) => -D * t * t;
  function brim(pr, { R, rb, D }, colorAt, n = 14) {
    let out = "";
    for (let i = n - 1; i >= 0; i--) {
      const t0 = i / n, t1 = (i + 1) / n;
      const poly = hull(ring(pr, rb + (R - rb) * t0, brimY(t0, D)).concat(ring(pr, rb + (R - rb) * t1, brimY(t1, D))));
      out += `<path d="M${P(poly)}Z" fill="${colorAt((t0 + t1) / 2)}"/>`;
    }
    return out;
  }
  function crown(pr, { rb, rt, H }, id, fillA, fillB, cap) {
    const top = ring(pr, rt, H, 64), h = hull(ring(pr, rb, 0, 64).concat(top));
    const xs = h.map(p => p[0]), x0 = Math.min(...xs), x1 = Math.max(...xs);
    return `<defs><linearGradient id="${id}c" gradientUnits="userSpaceOnUse" x1="${x0}" y1="0" x2="${x1}" y2="0"><stop offset="0" stop-color="${fillA}"/><stop offset=".3" stop-color="${fillB}"/><stop offset=".62" stop-color="${fillA}"/><stop offset="1" stop-color="${fillA}"/></linearGradient></defs><path d="M${P(h)}Z" fill="url(#${id}c)"/>${cap ? `<path d="M${P(top)}Z" fill="${cap}"/>` : ""}`;
  }
  function soul(pr, { S, s }, c, id, { op = .55, core = .7, small = false } = {}) {
    const [x, y] = pr([0, -S, 0]);
    if (small) return `<circle cx="${x}" cy="${y}" r="${s * .95}" fill="${c}" opacity=".9"/><circle cx="${x}" cy="${y}" r="${s * .42}" fill="#fff" opacity=".75"/>`;
    return `<defs><radialGradient id="${id}s"><stop offset="0" stop-color="#fff" stop-opacity="${core}"/><stop offset=".28" stop-color="${c}" stop-opacity="${op + .25}"/><stop offset=".7" stop-color="${c}" stop-opacity="${op * .45}"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient><filter id="${id}b" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="3.2"/></filter></defs><ellipse cx="${x}" cy="${y}" rx="${s * 2.1}" ry="${s * 2.1}" fill="url(#${id}s)" filter="url(#${id}b)"/>`;
  }
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  // Draw one frame. st: { elev, roll, yaw, glow, amp, tail, time, loop }. If size <= 30, draw the soul as a crisp dot with no tail.
  // box: the drawing area (viewBox). The default is the same as the mockup; when baking, it is widened so the tail fits too.
  function svg(color, size, st, id, box = [-58, -50, 116, 110]) {
    const sm = size <= 30, pr = cam(st), sh = SH;
    // The gat (traditional Korean hat) also takes the role color (2026-12-06, reason: the gat itself in the role color). The opaque ink tone stays as is, only the hue becomes that role's color: mix the role color into the ink.
    const K = mix(color, K5, .6), Ktop = mix(color, K5, .38), Khi = mix(color, K5, .48), Kcap = mix(color, K5, .25);
    const u = clamp((8 - st.elev) / 22, 0, 1);
    const top = t => mix(Ktop, K, Math.min(1, t * 1.25));
    const under = t => mix(mix(color, K, .22 + .35 * (1 - st.glow / 1.4)), K, Math.min(1, Math.pow(t, .7) * 1.05));
    const [sx, sy] = pr([0, -sh.S, 0]);
    let tail = "";
    if (!sm && st.tail > 0) {
      const L = 46 * st.tail, w = 9 * st.amp, T = st.time, k = 2 * Math.PI / (st.loop || 9);
      const sw1 = Math.sin(T * k * 2) * 6, sw2 = Math.sin(T * k + 1.3) * 9, sw3 = Math.sin(T * k * 3 + .4) * 4;
      tail = `<defs><linearGradient id="${id}t" x1="0" y1="${sy}" x2="0" y2="${sy + L}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${color}" stop-opacity="${.6 * st.glow}"/><stop offset=".5" stop-color="${color}" stop-opacity="${.22 * st.glow}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient><filter id="${id}tb" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="2.4"/></filter></defs><path d="M${sx - w} ${sy} C${sx - w + sw1} ${sy + L * .35} ${sx + sw2 - 4} ${sy + L * .6} ${sx + sw2 + sw3} ${sy + L} C${sx + sw2 + 6} ${sy + L * .62} ${sx + w + sw1 * .5} ${sy + L * .3} ${sx + w} ${sy} Z" fill="url(#${id}t)" filter="url(#${id}tb)"/>`;
    }
    const soulPart = tail + soul(pr, { ...sh, s: sh.s * st.amp }, color, id, { small: sm, op: clamp(.4 + .25 * st.glow, 0, .95), core: clamp(.35 + .35 * st.glow, 0, 1) });
    const brimPart = brim(pr, sh, t => mix(top(t), under(t), u), sm ? 8 : 14);
    const crownPart = crown(pr, sh, id, K, Khi, st.elev > 3 ? Kcap : null);
    let body = st.elev > 0 ? soulPart + brimPart + crownPart : crownPart + brimPart + soulPart;
    if (sm) body += soul(pr, sh, color, id + "d", { small: true });
    const [bx, by, bw, bh] = box;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${bx} ${by} ${bw} ${bh}" width="${size}" height="${(size * bh / bw).toFixed(1)}" aria-hidden="true" style="overflow:visible">${body}</svg>`;
  }
  // Motion per state (t = seconds). Rest is a single still frame. One loop is 9 seconds for thinking and 12 seconds for answering: it repeats exactly.
  const STATE = {
    rest:  { loop: 0, f: () => ({ elev: 24, roll: -8, yaw: 0, glow: .55, amp: .9, tail: .45, time: 0 }) },
    think: { loop: 9, f: t => ({ elev: 7 + 20 * Math.sin(t * 2 * Math.PI / 9), roll: -10, yaw: t * 40, glow: .9, amp: 1, tail: 1, time: t, loop: 9 }) },
    speak: { loop: 12, f: t => ({ elev: -4 + 12 * Math.sin(t * 2 * Math.PI / 12), roll: -9, yaw: t * 30, glow: 1.35 + Math.sin(t * Math.PI) * .05, amp: 1.15, tail: .85, time: t, loop: 12 }) },
  };
  return { SOUL, key, svg, STATE };
})();
if (typeof module !== "undefined") module.exports = GAT;
