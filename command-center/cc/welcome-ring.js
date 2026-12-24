// The welcome page's big brush ring (cc/welcome.html), from the onboarding design (onboarding-a3-enso-big.js).
// Draws into "#ring canvas"; #ring's data-m is its state: idle, or listening while the talk key is held.
(function ensoOrb() {
  const TAU = Math.PI * 2, TEX = 440, C = TEX / 2, HEAD = -1.9, SWEEP = TAU * .9, RING = .32;
  const SIZE = 1000, dpr = Math.max(2, window.devicePixelRatio || 1), px = Math.round(SIZE * dpr);
  const mk = n => { const c = document.createElement("canvas"); c.width = c.height = n; return c; };
  const rng = seed => { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };
  const noise = seed => { const r = rng(seed), v = Array.from({ length: 64 }, r); return x0 => { const x = ((x0 % 64) + 64) % 64, i = Math.floor(x), f = x - i, s = f * f * (3 - 2 * f); return v[i % 64] * (1 - s) + v[(i + 1) % 64] * s; }; };
  const steps = 900, FINE = 4;
  // one stroke made of bristles: each has its own ink, and where the ink runs out the stroke breaks into white scratches
  function arc(c, { cx = C, cy = C, R, W, a0, sweep, n = 46, seed = 1, dry = .55, alpha = 1, rough = 1, wob = .05 }) {
    const r = rng(seed), hand = noise(seed * 977), hand2 = noise(seed * 331);
    const N = n * FINE;
    for (let i = 0; i < N; i++) {
      const off = i / (N - 1) - .5, edge = Math.abs(off) * 2, g = Math.floor(i / FINE); // four hairs share one bristle's ink, so the look stays
      const nz = noise(seed * 131 + g * 7), hair = noise(seed * 71 + i * 5), nz2 = noise(seed * 17 + g * 3), fine = noise(seed * 59 + i * 11);
      const k0 = 1.2 - .4 * edge + .35 * (r() - .5), d = dry * (.5 + 1.1 * edge * edge + .6 * r()), lw = W / N * (1.3 + 2 * r()), ph = g * 7.3 % 50, fq = 5 + 7 * ((g * .618) % 1);
      const start = edge > .6 ? .08 * r() : 0, stop = 1 - (edge > .75 ? .3 * r() : 0);
      let run = null, wide = 0, cnt = 0; const flush = () => { if (run && cnt > 1) { c.lineWidth = lw * Math.max(.35, wide / cnt); c.stroke(); } run = null; wide = cnt = 0; };
      c.strokeStyle = `rgba(0,0,0,${alpha})`; c.lineJoin = "round"; c.lineCap = "round";
      for (let j = Math.floor(start * steps); j <= steps * stop; j++) {
        const u = j / steps, a = a0 - sweep * u;
        const w = W * (.8 + .3 * Math.sin(Math.min(1, u * 4) * Math.PI / 2)) * (1 - .45 * u * u) * (.65 + .7 * hand2(u * 2.5 + seed));
        const rr = R * (1 + wob * (hand(u * 2.2 + seed) - .5)) + off * w + (nz2(u * 7 + ph) - .5) * W * .1 * rough;
        const ink = k0 - d * u * 1.3 + (nz(u * fq * rough + ph) - .5) * 1.2 * rough + (hair(u * 14 + ph) - .5) * .7 + (fine(u * 60 + ph) - .5) * .3;
        if (ink <= .28) { flush(); continue; }
        const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
        if (!run) { run = 1; c.beginPath(); c.moveTo(x, y); } else c.lineTo(x, y);
        wide += .5 + .5 * Math.min(1, ink); cnt++;
        if (cnt > 40) { flush(); run = 1; c.beginPath(); c.moveTo(x, y); }
      }
      flush();
    }
  }
  function blob(c, r, seed, amp) {
    const g = rng(seed), p = [g() * TAU, g() * TAU, g() * TAU]; c.beginPath();
    for (let i = 0; i <= 120; i++) { const a = i / 120 * TAU, m = 1 + amp * (Math.sin(a * 3 + p[0]) * .5 + Math.sin(a * 7 + p[1]) * .3 + Math.sin(a * 17 + p[2]) * .2), x = C + Math.cos(a) * r * m, y = C + Math.sin(a) * r * m; i ? c.lineTo(x, y) : c.moveTo(x, y); }
    c.closePath(); c.fill();
  }
  const tex = draw => { const cv = mk(px), c = cv.getContext("2d"); c.scale(px / TEX, px / TEX); c.lineCap = "round"; draw(c); return cv; };
  const ring = tex(c => arc(c, { R: TEX * RING, W: TEX * .17, a0: HEAD, sweep: SWEEP, n: px < 100 ? 30 : 48, seed: 3, dry: .85, wob: .1 }));
  const scratch = seed => tex(c => { const r = rng(seed); for (let i = 0; i < 7; i++) { const R = TEX * (.1 + .26 * r()), W = TEX * (.015 + .03 * r()), a0 = r() * TAU, sweep = TAU * (.12 + .3 * r()); arc(c, { R, W, a0, sweep, n: 9, seed: seed + i * 5, dry: 1.4, alpha: .95, rough: 1.6 }); } });
  const scr = scratch(5), fscr = scratch(9);
  const fill = tex(c => {
    const seed = 61, r = rng(seed), R = TEX * .27;
    c.fillStyle = "rgba(0,0,0,.5)"; blob(c, R * .82, seed, .15);
    [[.45, .9, 1.1], [.78, .48, 1], [.3, .55, .8]].forEach(([rr, ww, sw], i) => { const dx = (r() - .5) * R * .1, dy = (r() - .5) * R * .1, a0 = r() * TAU; arc(c, { cx: C + dx, cy: C + dy, R: R * rr, W: R * ww, a0, sweep: TAU * sw, n: px < 100 ? 24 : 34, seed: seed + i * 13, dry: .55 + .12 * i, wob: .08 }); });
    c.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 26; i++) { const R2 = R * (.15 + .85 * r()), W = R * (.03 + .07 * r()), a0 = r() * TAU, sweep = TAU * (.15 + .35 * r()); arc(c, { R: R2, W, a0, sweep, n: 6, seed: seed + 300 + i, dry: 1.4, alpha: .9, rough: 1.8 }); }
  });
  const pupil = tex(c => { c.fillStyle = "rgba(0,0,0,.4)"; for (let i = 0; i < 8; i++) blob(c, TEX * .25 * (1.08 - .03 * i), 17, .14); }); // this much is cut out

  // scale and turn around the centre, then lay on top
  function put(c, img, scale = 1, rot = 0, alpha = 1) {
    if (alpha <= 0) return;
    c.save(); c.globalAlpha *= alpha; c.rotate(rot); c.scale(scale, scale); c.drawImage(img, -px / 2, -px / 2, px, px); c.restore();
  }
  const off = [mk(px), mk(px), mk(px)];
  function fresh(i) { const c = off[i].getContext("2d"); c.setTransform(1, 0, 0, 1, 0, 0); c.globalCompositeOperation = "source-over"; c.globalAlpha = 1; c.clearRect(0, 0, px, px); c.translate(px / 2, px / 2); return c; }
  // a mask (scratches, pupil) cuts its own shape out
  function cut(i, img, mask, rot, hole) {
    const c = fresh(i); put(c, img);
    c.globalCompositeOperation = "destination-out"; put(c, mask, 1, rot);
    if (hole) put(c, pupil, hole);
    return off[i];
  }

  const clamp = x => x < 0 ? 0 : x > 1 ? 1 : x, ease = x => { x = clamp(x); return x * x * (3 - 2 * x); }, mix = (a, b, k) => a + (b - a) * k;
  const swell = (t, ph) => .5 + .5 * (.6 * Math.sin(TAU * 10 / 30 * t + ph) + .4 * Math.sin(TAU * 17 / 30 * t + 1.7 + ph * 1.3));
  const wave = (t, ph) => swell(t, ph) - swell(0, ph);
  const stateOf = m => m === "speaking" ? "speaking" : m === "listening" ? "hearing" : (m === "thinking" || m === "working" || m === "tool") ? "busy" : "idle";
  const IDLE = { main: 1, open: 0, ink: 0, pupil: 1, stroke: 1, width: .68, thick: 0 };
  let state = "idle", since = 0, from = { ...IDLE }, now = { ...IDLE }, spoke = false, spin = 0, spinFrom = 0;

  function step(t, next) {
    if (next !== state) {
      if (state === "speaking") { spinFrom = spin; spoke = true; } // remember where it stopped
      else if (next === "speaking") { spinFrom = spin; spoke = false; }
      else spoke = false;
      from = { ...now }; state = next; since = t;
    }
    const x = t - since;
    now.thick = mix(from.thick, state === "hearing" ? .7 : 0, ease(x / .35));
    if (state === "speaking") {
      now.main = mix(from.main, .2, ease(x / .35)); now.open = mix(from.open, 1, ease(x / .35));
      now.stroke = ease(x / 1.9); now.width = mix(.024, .68, ease((x - .2) / 2.6));
      const k = ease((x - 1.2) / 1.4); now.ink = .85 * k; now.pupil = mix(1, .42, k);
      spin = spinFrom + TAU * x / 14;
    } else {
      const k = ease(x / 1);
      now.main = mix(from.main, 1, k); now.open = mix(from.open, 0, k); now.ink = mix(from.ink, 0, k); now.pupil = mix(from.pupil, 1, k);
      now.stroke = 1; now.width = .68;
      if (spoke) { const e = clamp(x); spin = spinFrom + TAU / 14 / 2 * (1 - (1 - e) * (1 - e)); } // slows to a stop over a second
    }
    return x;
  }

  function draw(c, W, t, x) {
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, W, W); c.translate(W / 2, W / 2);
    const speaking = state === "speaking", hearing = state === "hearing", turn = TAU * t / 55;
    if (speaking) { c.rotate(-.05 * wave(x, 4)); c.scale(1 + .05 * wave(x, 0), 1 + .05 * wave(x, 2.1)); } // a slow swell
    c.rotate(spin);
    if (now.ink > 0) put(c, cut(0, fill, fscr, TAU * x / 40, now.pupil * (speaking ? 1 - .12 * wave(x, 1) : 1)), 1, 0, now.ink);
    c.save();
    if (hearing) { const s = .995 + .025 * Math.sin(x / 1.6 * TAU); c.scale(s, s); }
    const period = hearing ? 3.5 : state === "busy" ? 4.5 : 7;
    for (let i = 0; i < 2; i++) { const p = (x / period + .5 * i) % 1; put(c, ring, 1 + .1 * p, -.04 * p, .38 * Math.pow(Math.sin(Math.PI * p), 1.6)); }
    if (now.thick > 0) {
      const b = 1 - Math.abs((x / 1.6) % 1 * 2 - 1); // 0 → 1 → 0
      put(c, ring, mix(.987, .955, b), 0, now.thick); put(c, ring, mix(1.013, 1.045, b), 0, now.thick);
    }
    const scratched = cut(1, ring, scr, -turn);
    put(c, scratched, 1, 0, now.main);
    if (now.open > 0 && now.stroke > 0) {
      // the opening ring: kept only inside a thick line drawn from tail to head
      const o = fresh(2), a0 = HEAD - SWEEP - .12, span = SWEEP + .24;
      o.lineCap = "round"; o.lineWidth = now.width * px; o.strokeStyle = "#000"; o.beginPath(); o.arc(0, 0, RING * px, a0, a0 + span * now.stroke); o.stroke();
      o.globalCompositeOperation = "source-in"; put(o, scratched);
      put(c, off[2], 1, 0, now.open);
    }
    c.restore();
  }

  const orb = document.querySelector("#ring"), view = orb && orb.querySelector("canvas"); if (!view) return;
  view.width = view.height = Math.round(px * 1.5); view.style.width = view.style.height = Math.round(SIZE * 1.5) + "px";
  const c = view.getContext("2d");
  let seen = false, raf = 0, last = 0;
  const frame = ms => {
    raf = requestAnimationFrame(frame);
    if (ms - last < 30) return; // 30 frames a second is enough
    last = ms;
    const t = ms / 1000, x = step(t, stateOf(orb.dataset.m));
    draw(c, view.width, t, x);
  };
  // only while it is on screen
  new IntersectionObserver(es => {
    seen = es[es.length - 1].isIntersecting;
    if (seen && !raf) raf = requestAnimationFrame(frame);
    if (!seen && raf) { cancelAnimationFrame(raf); raf = 0; }
  }).observe(orb);
})();
