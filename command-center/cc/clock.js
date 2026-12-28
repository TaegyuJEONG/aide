// A clock that can be held (the guide bar's Pause, cc/first-nav.js; the preview's Stop). It is loaded first of all scripts by
// every page of the walk. While it is held no timer, animation or sound of the page goes on; __clk.raw are the real timers.
(() => {
  const G = globalThis; if (G.__clk) return;
  const RD = G.Date, realNow = RD.now.bind(RD), perf = G.performance, perfNow = perf.now.bind(perf);
  const rST = G.setTimeout, rCT = G.clearTimeout, rSI = G.setInterval;
  const page = typeof document !== "undefined", held = new Set();
  let off = 0, at = 0, on = false;
  const gone = () => off + (on ? realNow() - at : 0), vnow = () => realNow() - gone();
  G.Date = class Date extends RD { constructor(...a) { if (a.length) super(...a); else super(vnow()); } static now() { return vnow(); } };
  perf.now = () => perfNow() - gone();
  // a timeout that falls due while held waits; one that was held for a while waits for what was left of it
  const now = new Map();
  G.setTimeout = (f, ms = 0, ...a) => {
    const due = vnow() + (Number(ms) || 0); let id;
    const fire = () => {
      if (!now.has(id)) return;
      if (on) return void held.add(fire);
      const left = due - vnow(); if (left > 1) return void now.set(id, rST(fire, left));
      now.delete(id); f(...a);
    };
    id = rST(fire, ms); now.set(id, id); return id;
  };
  G.clearTimeout = id => { rCT(now.get(id) ?? id); now.delete(id); };
  G.setInterval = (f, ms, ...a) => rSI(() => { if (!on) f(...a); }, ms);
  const paused = [], sounds = new Set();
  let still = () => {};
  if (page) {
    const rAF = G.requestAnimationFrame.bind(G), rCAF = G.cancelAnimationFrame.bind(G), frames = new Map();
    G.requestAnimationFrame = f => {
      let id; const fire = () => { if (!frames.has(id)) return; if (on) return void held.add(() => frames.has(id) && frames.set(id, rAF(fire))); frames.delete(id); f(perf.now()); };
      id = rAF(fire); frames.set(id, id); return id;
    };
    G.cancelAnimationFrame = id => { rCAF(frames.get(id) ?? id); frames.delete(id); };
    const M = G.HTMLMediaElement.prototype, play = M.play;
    M.play = function () { if (on) return new Promise((r, x) => held.add(() => this.play().then(r, x))); sounds.add(this); return play.call(this); };
    still = () => {
      for (const m of [...sounds, ...document.querySelectorAll("video,audio")]) { if (m.ended) sounds.delete(m); else if (!m.paused) { m.pause(); paused.push(() => play.call(m).catch(() => {})); } }
      for (const a of document.getAnimations()) if (a.playState === "running") { a.pause(); paused.push(() => { try { a.play(); } catch (_) {} }); }
      for (const s of document.querySelectorAll("svg")) if (s.pauseAnimations && !s.animationsPaused()) { s.pauseAnimations(); paused.push(() => s.unpauseAnimations()); }
    };
  }
  const inner = f => { if (page) for (let i = 0; i < G.frames.length; i++) try { f(G.frames[i].__clk); } catch (_) {} };
  G.__clk = {
    get on() { return on; }, realNow, gone, raw: { setTimeout: rST.bind(G), setInterval: rSI.bind(G) },
    hold() { if (!on) { at = realNow(); on = true; still(); rST(() => on && still(), 150); } inner(c => c.hold()); },
    go() { if (on) { off += realNow() - at; on = false; for (const f of paused.splice(0)) f(); const l = [...held]; held.clear(); for (const f of l) f(); } inner(c => c.go()); },
  };
  try { if (page && G.parent !== G && G.parent.__clk && G.parent.__clk.on) G.__clk.hold(); } catch (_) {}
})();
