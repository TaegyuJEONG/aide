// The first run's guide bar: where you are, how long is left, Back and Next, Pause, Finish later, and the three starts
// again. One bar, at the bottom of the welcome page and of the Command Center pages the walk shows; never inside a page the
// welcome frames (?embed=1). The state and the rules are cc/firstrun.py (guide(), nav()): this only draws and presses.
(() => {
  if (new URLSearchParams(location.search).get("embed") === "1") return;
  const WELCOME = location.pathname.startsWith("/welcome");
  const raw = window.__clk?.raw || { setTimeout: window.setTimeout.bind(window), setInterval: window.setInterval.bind(window) };
  const style = document.createElement("style");
  style.textContent = `
  #first-nav{position:fixed;left:8px;right:calc(var(--room,0px) + 8px);bottom:8px;height:44px;z-index:2147483001;container-type:inline-size;font:13px/1.3 -apple-system,BlinkMacSystemFont,sans-serif;color:#171717}
  #first-nav>div{display:flex;align-items:center;gap:4px;height:100%;padding:0 8px;background:#fff;border:1px solid #d8d8d8;border-radius:12px;box-shadow:0 8px 22px rgba(0,0,0,.22);white-space:nowrap}
  #first-nav button{flex:none;border:0;background:none;color:inherit;font:600 13px/1.3 inherit;font-family:inherit;border-radius:8px;height:30px;padding:0 8px;margin:0;cursor:pointer;display:flex;align-items:center;gap:5px}
  #first-nav button:enabled:hover{background:#ececec}#first-nav button:disabled{opacity:.35;cursor:default}
  #first-nav button:focus-visible,#first-tag button:focus-visible{outline:2px solid #171717;outline-offset:2px}
  #first-nav .parts{flex:1;min-width:0;display:flex;justify-content:center;gap:2px;overflow:hidden}
  #first-nav .parts button{font-weight:500;color:#555}#first-nav .parts button.here{color:#171717;font-weight:700;background:#f0f0f0;opacity:1}
  #first-nav .parts i{font-style:normal;flex:none;width:18px;height:18px;border-radius:50%;box-shadow:inset 0 0 0 1.5px #bbb;display:grid;place-items:center;font-size:11px;font-weight:700}
  #first-nav .parts .here i{background:#171717;box-shadow:none;color:#fff}#first-nav .parts .done i{background:#e4e4e4;box-shadow:none;color:#171717}
  #first-nav .left{flex:none;color:#666;font-size:12.5px;padding:0 4px}
  #first-nav .box{box-shadow:inset 0 0 0 1px #c4c4c4}#first-nav button.go{background:#171717;color:#fff}#first-nav button.go:enabled:hover{background:#3a3a3a}
  #first-nav.two{height:70px}
  #first-nav.two>div{flex-wrap:wrap;align-content:center;row-gap:4px}
  #first-nav .subs{order:1;flex:0 0 100%;display:flex;justify-content:center;align-items:center;gap:4px;height:20px;margin:0;padding:0;list-style:none;font-size:12px;color:#8a8a8a;overflow:hidden}
  #first-nav .subs li{display:flex;align-items:center;gap:4px;padding:0 8px;height:20px;border-radius:99px}
  #first-nav .subs li.done{color:#444}#first-nav .subs li.here{background:#171717;color:#fff;font-weight:700}
  @container (max-width:640px){#first-nav .subs{font-size:11px;gap:0}#first-nav .subs li{padding:0 5px}}
  @container (max-width:980px){#first-nav .parts button:not(.here) span{display:none}}
  @container (max-width:640px){#first-nav button{padding:0 5px;font-size:12px}#first-nav .left{font-size:11px;padding:0 1px;white-space:normal;width:54px;line-height:1.15}#first-nav .parts .here span{display:none}#first-nav>div{gap:2px;padding:0 4px}}
  #first-still{position:fixed;inset:0;right:var(--room,0px);z-index:2147483000;background:rgba(18,18,18,.55);display:grid;place-items:center}
  #first-still b{background:#fff;color:#171717;border-radius:99px;padding:10px 22px;font:600 16px -apple-system,sans-serif}
  #first-tag{position:fixed;right:14px;bottom:14px;z-index:2147483001}
  #first-tag button{border:0;border-radius:99px;background:#171717;color:#fff;font:600 13px -apple-system,sans-serif;padding:10px 18px;box-shadow:0 8px 22px rgba(0,0,0,.25);cursor:pointer}
  body.first-nav{--nav:60px}body.first-nav.first-subs{--nav:86px}
  body.first-nav:not([data-welcome]) main{margin-bottom:var(--nav)}
  body.first-nav #first-bar{bottom:calc(var(--nav) + 4px)!important}
  body.first-nav:not([data-welcome]) .wb-side{bottom:var(--nav)}`;
  document.head.append(style);
  let was = null, sent = false, here = false, last = null;   // here: paused by the shell around this page, not by the run
  // a shell around this page speaks Aide's voice (the preview's card): it holds everything where it is, nothing is said again
  const shell = () => { try { return window.parent !== window && window.parent.aidePause || null; } catch (_) { return null; } };
  const post = body => fetch("/api/firstrun", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json()).catch(() => null);
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.filter(Boolean)); return e; };
  async function press(what, part) {
    if (shell() && (what === "pause" || (what === "resume" && here))) { if (shell()(what === "pause")) { here = what === "pause"; if (last) took(last); } return; }
    if (here) { here = false; shell()?.(false); }   // another press on the bar: the walk goes on first
    if (sent) return; sent = true;
    const v = await post({ nav: what, ...(part === undefined ? {} : { part }) });
    sent = false;
    if (!v) return;
    if (what === "leave") return void location.assign("/?all#svc=cc/work");
    if (!WELCOME && (what !== "pause")) { const here = v.step === "start" && v.job; if (!here) return void location.assign("/welcome"); }
    // picked up again from Command Center: back to the page the application was on (the page then follows its phase)
    if (!WELCOME && what === "resume") { const at = { apply: "fundraising/programs", fix: "project/agents" }[v.job?.kind]; if (at) location.assign("/?all#svc=" + at); }
    took(v);
  }
  const drop = id => document.getElementById(id)?.remove();
  function took(v) {
    const g = v.guide; last = v;
    if (!g || !v.active) { drop("first-nav"); drop("first-still"); drop("first-tag"); document.body.classList.remove("first-nav", "first-subs"); return; }
    const still = g.paused || g.gone;
    // the welcome page: another place was asked for, or the walk goes on: the page is loaded afresh at where it is now
    if (WELCOME && was && (g.visit !== was.visit || was.still && !still)) return void location.reload();
    // Pause holds the page's own clock: its timers, the filling, the animations. A page loaded while paused is drawn first
    if (WELCOME && still && window.__clk && !window.__clk.on) raw.setTimeout(() => { if (was?.still) window.__clk.hold(); }, was ? 0 : 1500);
    was = { visit: g.visit, still };
    const bar = WELCOME ? v.opened || v.step !== "voice" : v.step === "start" && !g.gone;
    document.body.classList.toggle("first-nav", bar);
    document.body.classList.toggle("first-subs", bar && !!g.subs?.length);
    if (WELCOME) document.body.dataset.welcome = "1";
    if (!bar) drop("first-nav");
    if (!WELCOME && !bar) { if (!document.getElementById("first-tag")) document.body.append(el("div", { id: "first-tag" }, el("button", { type: "button", textContent: "Finish setting up Aide", onclick: () => press("resume") }))); }
    else drop("first-tag");
    if (bar && (still || here)) { if (!document.getElementById("first-still")) document.body.append(el("div", { id: "first-still" }, el("b", { textContent: "Paused" }))); }
    else drop("first-still");
    if (!bar) return;
    let nav = document.getElementById("first-nav");
    if (!nav) { nav = el("nav", { id: "first-nav" }, el("div")); nav.setAttribute("aria-label", "Your steps"); document.body.append(nav); }
    const data = JSON.stringify([g, v.step, here]);
    if (nav.dataset.v === data) return; nav.dataset.v = data;
    const btn = (key, text, on, f, cls) => { const b = el("button", { type: "button", textContent: text, disabled: !on, className: cls || "", onclick: f }); b.dataset.nav = key; return b; };
    const parts = el("div", { className: "parts" }, ...g.parts.map((p, i) => {
      const b = btn("part" + i, "", p.open && !p.here, () => press("part", i), p.here ? "here" : p.done ? "done" : "");
      b.append(el("i", { textContent: p.done ? "\u2713" : String(i + 1) }), el("span", { textContent: p.name })); b.title = p.name;
      if (p.here) b.setAttribute("aria-current", "step");
      return b;
    }));
    nav.firstChild.replaceChildren(
      btn("back", "\u2039 Back", g.back, () => press("back")), parts, el("span", { className: "left", textContent: g.left }),
      btn("leave", "Finish later", true, () => press("leave")),
      btn("pause", still || here ? "Resume" : "Pause", true, () => press(still || here ? "resume" : "pause"), still || here ? "go" : "box"),
      btn("next", `${g.next || "Next"} \u203a`, !!g.next, () => press("next"), g.again && g.next ? "go" : ""));
    nav.classList.toggle("two", !!g.subs?.length);
    if (g.subs?.length) {
      const list = el("ol", { className: "subs" }, ...g.subs.map(x => {
        const li = el("li", { className: x.here ? "here" : x.done ? "done" : "", textContent: (x.done ? "\u2713 " : "") + x.name });
        if (x.here) li.setAttribute("aria-current", "step");
        return li;
      }));
      list.setAttribute("aria-label", "Smaller steps");
      nav.firstChild.append(list);
    }
  }
  let busy = false;
  const look = async () => {
    if (busy || sent) return; busy = true;
    const v = await fetch("/api/firstrun?beat=1").then(r => r.ok ? r.json() : null).catch(() => null);
    busy = false; if (v && !sent) took(v);
  };
  raw.setInterval(look, 500);
  look();
})();
