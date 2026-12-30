/* Right after the first run's project pick (src/first-pick.ts): Settings opens the picked project and shows its Memory, Agents and
   Skills while Aide names them. The page was opened with ?all&meet=<project id>. Aide writes which part it is naming
   (/api/firstrun/meet); with no word from it, the parts go by on their own. Any click or key of the user's ends it.
   Loaded after app.html's big script and memuse.js (uses $, vmOpen, vmShow, vmTab, VM, muShow as they are). */
(() => {
  const id = new URLSearchParams(location.search).get("meet");
  if (!id) return;
  const PARTS = ["open", "memory", "agents", "skills", "go"], STEP = 4500, LOOK = 900, t0 = Date.now();
  let now = 0, since = t0, heard = 0, asked = 0, opened = 0, done = false, busy = false;
  const css = document.createElement("style");
  css.textContent = `#meet-lit{position:fixed;z-index:70;pointer-events:none;border-radius:12px;box-shadow:0 0 0 200vmax rgba(12,16,22,.42);transition:left .35s,top .35s,width .35s,height .35s,opacity .35s}
    @media (prefers-reduced-motion:reduce){#meet-lit{transition:none}}
    body.meet #vm-panel{right:var(--meet-room,0px)}
    body.meet-on .vm-ptabs button[aria-selected="true"]{background:var(--ink-black);color:#fff;border-radius:9px 9px 0 0;padding-left:14px;padding-right:14px}
    body.meet-on .vm-ptabs button[aria-selected="true"] i{color:rgba(255,255,255,.7)}`;
  document.head.append(css);
  const lit = document.createElement("div");
  lit.id = "meet-lit"; lit.hidden = true; lit.setAttribute("aria-hidden", "true");
  document.body.append(lit);
  document.body.classList.add("meet", "meet-on");
  // Aide's card floats over the top right of the main screen: the panel stands left of it (as in cc/welcome.html place())
  function room() {
    const over = (screen.availLeft || 0) === 0 ? (window.screenX || 0) + outerWidth - (screen.availWidth - 426) : 0;
    document.documentElement.style.setProperty("--meet-room", (over > 0 && innerWidth - over >= 620 ? Math.min(426, Math.round(over)) : 0) + "px");
  }
  function light(...els) {
    const rs = els.filter(Boolean).map(e => e.getBoundingClientRect()).filter(r => r.width && r.height);
    if (!rs.length) return;
    const x = Math.min(...rs.map(r => r.left)) - 8, y = Math.max(0, Math.min(...rs.map(r => r.top)) - 8);
    Object.assign(lit.style, { left: x + "px", top: y + "px", width: Math.max(...rs.map(r => r.right)) + 8 - x + "px", height: Math.min(innerHeight, Math.max(...rs.map(r => r.bottom)) + 8) - y + "px" });
    lit.hidden = false;
  }
  function end() {
    if (done) return;
    done = true; clearInterval(timer); lit.remove();
    document.body.classList.remove("meet-on");
    history.replaceState(history.state, "", location.pathname + "?all" + location.hash); // a reload does not show it again
  }
  const at = () => VM.stack[VM.stack.length - 1] || {};
  const onProject = () => at().kind === "project" && at().a === id && !!$("#vm-panel .vm-ptabs");
  // Settings > Projects > the project, each lit before it is pressed. hurry: Aide already names the first tab
  function open(hurry) {
    if (at().kind === "project" && at().a === id) return; // it is loading
    const list = $('[data-vm="project"]');
    if (!list) return;
    const row = $(`#vm-panel [data-vm-go][data-a="${CSS.escape(id)}"]`), el = at().kind === "project" ? row : list;
    if (hurry && !row) {
      if (at().kind !== "project") vmOpen("project", list);
      else if (Date.now() - opened > LOOK) { VM.stack.push({ kind: "project", a: id, b: "", title: id }); vmShow(); } // not in the list
      opened ||= Date.now();
      return;
    }
    if (!el) return;
    if (asked !== el) { asked = el; opened = Date.now(); el.scrollIntoView({ block: "nearest" }); }
    light(el === list ? el.closest(".mw-row") || el : el);
    if (Date.now() - opened > (hurry ? 250 : LOOK)) { opened = Date.now(); el.click(); }
  }
  async function tick() {
    if (busy || done) return;
    busy = true;
    try {
      room();
      const r = await fetch("/api/firstrun/meet").then(x => x.ok ? x.json() : null).catch(() => null);
      if (done) return;
      const said = r && r.id === id ? PARTS.indexOf(r.at) : -1, t = Date.now();
      if (said >= 0) heard ||= t;
      let next = Math.max(now, said);
      if (!heard && t - t0 > 8000 && t - since > STEP) next = Math.min(now + 1, PARTS.length - 1); // Aide is not speaking: on its own
      if (next !== now) { now = next; since = t; }
      if (t - since > 20000) return end(); // Aide was cut off
      const part = PARTS[now];
      if (!onProject()) return open(now > 0);
      if (part === "go") return end();
      const tab = part === "agents" || part === "skills" ? part : "memory";
      if ($("#vm-view")?.dataset.tab !== tab) await vmTab(tab);
      light($("#vm-panel .vm-ptabs"), $("#vm-body"));
    } finally { busy = false; }
  }
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, e => { if (e.isTrusted) end(); }, true);
  if (typeof MU !== "undefined" && MU.view === "use") muShow("store");
  const timer = setInterval(tick, 150);
})();
