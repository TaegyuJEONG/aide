// The last step of the first run, in Command Center itself. The welcome page keeps only the three starts; what a start began
// happens on the pages that are here anyway: Program Apply, the work board and its side panel, a project's own tab. This file
// adds one bar under them: the last line Aide said, and the few answers that fit it. It draws only from /api/firstrun "job"
// (src/first-job.ts writes it) and is gone once the first run is over. Words from projects go in as text.
(() => {
  if (typeof EMBED !== "undefined" && EMBED) return;
  const B = { job: "", sent: 0, open: false, was: "", timer: 0, lost: "", draft: "", mute: false };
  const post = body => fetch("/api/firstrun", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.ok ? r.json() : null).catch(() => null);
  const h = (tag, props, ...kids) => { const el = document.createElement(tag); for (const [k, x] of Object.entries(props || {})) if (x != null && x !== false) k.startsWith("on") ? el[k] = x : k === "text" ? el.textContent = x : el.setAttribute(k, x === true ? "" : x); el.append(...kids.flat().filter(Boolean)); return el; };
  let now = null, bar = null;
  document.head.insertAdjacentHTML("beforeend", `<style>
#first-bar{position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:61;box-sizing:border-box;width:min(760px,calc(100vw - 24px));max-height:46vh;overflow:auto;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;padding:10px 12px 10px 18px;border-radius:22px;color:#fff;background:linear-gradient(160deg,rgba(58,58,60,.95),rgba(12,12,13,.97) 60%);border:1px solid rgba(255,255,255,.16);box-shadow:inset 0 1px 0 rgba(255,255,255,.22),0 18px 44px -18px rgba(0,0,0,.6);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);font:14px/1.45 var(--sans,-apple-system,sans-serif)}
/* a side panel is open: the bar is its foot, as wide as the panel. The panel of a form asks by itself: then there is no bar */
body:has(.view.on .wb-side:not([hidden])) #first-bar{left:auto;right:0;bottom:0;transform:none;width:min(460px,94vw);border-radius:22px 22px 0 0}
body:has(.view.on #fr-drawer .fr-job [data-do=stop]) #first-bar,body:has(.view.on #fr-drawer [data-prepare]) #first-bar[data-phase="apply/program"]{display:none}
body:has(.view.on .wb-side:not([hidden])) #first-bar p.s{display:none}
#first-bar[data-phase^="apply/"]:not([data-phase$="/done"]):not([data-phase$="/failed"]){display:none}
#first-bar p{flex:1 1 250px;margin:0;font:400 17px/1.3 var(--serif,Georgia,serif);overflow-wrap:anywhere;text-wrap:balance}
#first-bar p.s{font:13px/1.4 var(--sans,-apple-system,sans-serif);color:#d6d6d6}
#first-bar .r{display:flex;flex:1 1 auto;gap:7px;flex-wrap:wrap;align-items:center}#first-bar .full{flex:1 1 100%}#first-bar .r:not(:has(form)){flex:0 1 auto}
#first-bar button{font:600 13px/20px var(--sans,-apple-system,sans-serif);white-space:nowrap;border-radius:99px;padding:5px 14px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.1);color:#fff;cursor:pointer}
#first-bar button:hover{background:rgba(255,255,255,.24)}#first-bar button.main{background:#fff;color:#111;border-color:#fff}#first-bar button.main:hover{background:#dcdcdc}#first-bar button.link{border-color:transparent;background:none;font-weight:500;color:#d0d0d0;padding:5px 8px}
#first-bar button:disabled{opacity:.4;cursor:default}#first-bar button:focus-visible,#first-bar input:focus-visible{outline:2px solid #fff;outline-offset:2px}
#first-bar input{flex:1 1 150px;min-width:0;height:32px;box-sizing:border-box;border-radius:99px;border:1px solid rgba(255,255,255,.3);background:rgba(0,0,0,.4);color:#fff;padding:0 14px;font:14px var(--sans,-apple-system,sans-serif)}#first-bar input::placeholder{color:rgba(255,255,255,.62)}
#first-bar form{display:flex;flex:1 1 260px;min-width:0}
#first-bar .d{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:6px 0 0;font-size:13px}#first-bar .d div{border:1px solid rgba(255,255,255,.2);border-radius:12px;padding:7px 11px;min-width:0;overflow-wrap:anywhere}#first-bar .d small{display:block;color:#bdbdbd}
#first-bar .k{display:flex;flex-wrap:wrap;gap:2px 14px;color:#a8a8a8;font-size:13px}#first-bar .k b{color:#fff;font-weight:600}
body.first-bar:has(>#first-bar[data-phase$="/done"]) .wb-side{bottom:calc(var(--first-bar,90px));padding-bottom:28px}
body.first-bar main{padding-bottom:calc(var(--first-bar,90px) + 40px + var(--first-more,0px))}body.first-bar .wb-side:not(:has(.fr-job [data-do=stop])){padding-bottom:calc(var(--first-bar,90px) + 28px)}
#first-bar[data-phase="fix/which"]{display:none}
#first-bar[data-phase="fix/suggest"]{position:static;transform:none;margin:14px auto 0;max-height:none}
#first-bar[data-phase="fix/suggest"]~main,body:has(>#first-bar[data-phase="fix/suggest"]) main{padding-bottom:40px}
body.first-bar .first-lit{outline:2px solid #111;outline-offset:3px;border-radius:12px}
.wbs-top{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.wbs-top .wc-act{margin:0}
@media(max-width:760px){body.first-bar #fr-side{flex-flow:row wrap;gap:4px}body.first-bar #fr-side .fr-h{flex:1 1 100%;margin-bottom:4px}body.first-bar #fr-side button{width:auto}}
</style>`);
  const act = async o => { if (B.sent && Date.now() - B.sent < 6000 && o.do !== "stop") return; B.sent = Date.now(); B.lost = ""; draw(); const v = await post({ job: o }); if (!v) { B.sent = 0; B.lost = "Aide didn't answer. Press again."; } look(); };
  const btn = (key, text, f, cls) => h("button", { type: "button", "data-k": key, class: cls, text, onclick: f, disabled: !!B.sent && key !== "stop" });
  const go = (key, text, o, cls) => btn(key, text, () => act(o), cls);
  const say = ph => { const i = h("input", { id: "first-typed", placeholder: ph, "aria-label": ph, autocomplete: "off", maxlength: 2000, oninput: e => { B.draft = e.target.value; } }); i.value = B.draft; return h("form", { onsubmit: e => { e.preventDefault(); const text = i.value.trim(); if (text) { B.draft = ""; act({ do: "say", text }); } } }, i); };
  /** a side panel of an earlier moment does not stay over the page */
  const shut = () => { if (typeof wbSideClose === "function" && WB.open) wbSideClose(); window.frOpen?.(""); };
  /** the board opens at a project where something waits for the user, if there is one */
  const waitingTab = () => { const d = WB.data, c = d && (d.cards || []).filter(x => x.lane === "mine").sort((a, b) => b.at.localeCompare(a.at))[0]; const t = d && wbTabs(d, WB.extra || {}), l = ((WB.extra || {}).later || []).filter(x => x.source === "first-run").pop(); if (c) wbSetTab(t.ofCard(c)); else if (l) wbSetTab(t.ofItem(l)); };
  // Open on an app's card, or on its page in Memory: Aide brings the app to the front (src/first-job-own.ts open)
  addEventListener("click", async e => {
    const b = e.target.closest?.("[data-own-open]"); if (!b) return;
    e.preventDefault(); e.stopPropagation(); if (b.disabled) return;
    const at = () => fetch("/api/firstrun").then(r => r.json()).then(v => v.job?.at || "").catch(() => null), was = await at(), say = t => document.querySelectorAll(`[data-own-open="${CSS.escape(b.dataset.ownOpen)}"]`).forEach(x => { x.textContent = t; });
    say("Opening\u2026"); await post({ job: { do: "open", project: b.dataset.ownOpen } });
    let ok = false; for (let i = 0; i < 12 && !ok; i++) { await new Promise(r => setTimeout(r, 400)); const n = await at(); ok = n !== null && n !== was; }
    say(ok ? "Open" : "Aide is off. Open Aide first"); if (!ok) setTimeout(() => say("Open"), 5000);
  }, true);
  const finish = async () => { B.sent = Date.now(); shut(); waitingTab(); svcGo("cc", "work"); scrollTo(0, 0); draw(); await post({ job: { do: "finish" } }); await post({ step: "done" }); B.sent = 0; look(); };
  const again = cls => go("again", "Another start", { do: "again" }, cls), end = cls => btn("finish", "Finish", finish, cls), stop = () => go("stop", "Stop", { do: "stop" }, "link");
  const cut = (s, n) => (s = String(s || "").replace(/[.\s]+$/, "")).length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + "\u2026" : s;
  /** which changes are kept and which were taken back, by the user's own words */
  const did = j => { const l = (j.steps || []).slice(-2); return l.length ? h("div", { class: "k" }, l.map(x => h("span", null, h("b", { text: x.state === "kept" ? "Kept " : "Taken back " }), cut(x.asked, 34)))) : null; };
  /** what fits this moment: [extra lines above, the row] */
  function answers(j) {
    const p = j.phase, kept = (j.steps || []).filter(x => x.state === "kept").pop();
    if (["failed", "stopped", "undone"].includes(p)) return [null, [again("main"), end("link")]];
    if (p === "done") return [null, [again("main"), end()]];
    const it = B.mute ? "Type it here" : "Say it, or type it here";
    if (p === "program") return [null, [say(B.mute ? "Type its name" : "Say it, or type its name"), go("practice", "Just practice", { do: "program", id: "" }), again("link")]];
    if (p === "which") return [null, [...(j.projects || []).slice(0, 4).map((x, i) => go("project:" + x.name, x.name, { do: "project", cwd: x.cwd }, i ? "" : "main")), (j.projects || []).length ? go("none", "None of these", { do: "say", text: "None of these" }) : go("new", "Something new", { do: "start", kind: "build" }, "main"), (j.projects || []).length ? say("Or type its name") : null, again("link")]];
    // a form asks in its own side panel; these are for when that is closed
    if (j.kind === "apply") return [null, [p === "ask" && j.ask || p === "product" ? say(it) : null, p === "check" ? go("keep", "Keep it", { do: "keep" }, "main") : null, p === "check" ? go("shorter", "Make it shorter", { do: "shorter", id: j.check }) : null, stop()]];
    if (j.kind === "fix" && (p === "allow" || p === "connect")) { const id = p === "allow" ? "files" : "github"; return [null, [go("yes", p === "allow" ? "Allow" : "Sign in", { do: "reach", id, text: "yes" }, "main"), go("skip", "Skip", { do: "reach", id, text: "shut" }), stop(), again("link")]]; }
    if (p === "reading") return [null, [stop(), again("link")]];
    if (p === "suggest") return [null, [say("Say: create them, or not now"), stop(), again("link")]];
    if (p === "working" || p === "making") return [j.parts ? h("div", { class: "k" }, [["tab", "Tab"], ["memory", "Memory"], ["skill", "Skill"]].map(([k, t]) => h(j.parts[k] ? "b" : "span", { text: (j.parts[k] ? "\u2713 " : "") + t }))) : j.own ? h("div", { class: "k" }, [["folder", "Folder"], ["page", "First page"], ["saved", "Saved copy"]].map(([k, t]) => h(j.own[k] ? "b" : "span", { text: (j.own[k] ? "\u2713 " : "") + t }))) : null, [stop()]];
    if (p === "look") { const c = j.change || {}, side = (t, x) => h("div", null, h("small", { text: t }), x || "(nothing)");
      return [h("div", { class: "full" }, c.summary ? h("p", { class: "s", text: c.summary }) : null, B.open && c.before ? h("div", { class: "d full" }, side("Before", c.before), side("After", c.after)) : null), [go("keep", "Keep it", { do: "keep" }, "main"), go("undo", "Undo it", { do: "undo" }), c.before ? btn("diff", B.open ? "Hide the change" : "See the change", () => { B.open = !B.open; draw(); }, "link") : null, say("Or type it")]]; }
    if (p === "where") return [null, [...(j.choices || []).map((c, i) => go("where:" + c.id, c.label, { do: "answer", id: "where", text: c.id }, i ? "" : "main")), say("Or type it")]];
    if (p === "words" && j.kind === "fix") return [null, [j.last && j.last.text ? go("carry", "Carry on with that", { do: "say", text: "Carry on with that" }, "main") : null, say("Or type another next step"), again("link")]];
    if (p === "words") return [null, [say("For example: my reading list"), again("link")]];
    if (p === "next") return [did(j), [say("Type the next step"), go("enough", "That's all", { do: "say", text: "That's all" }, "main"), kept ? go("undo", `Undo: ${cut(kept.asked, 26)}`, { do: "undo" }, "link") : null, again("link")]];
    if (j.where === "own") return [h("div", { class: "k" }, h("b", { text: "\u2713 Folder" }), h("b", { text: "\u2713 First page" }), j.own && j.own.saved ? h("b", { text: "\u2713 Saved copy" }) : null), [say("Type what to change"), go("enough", "That's all", { do: "say", text: "That's all" }, "main")]];
    // what is typed here is a card: the skill's words are put before it when they were left out
    const skill = j.parts && j.parts.skill, form = say(skill ? `${skill}: \u2026` : "New idea: \u2026");
    if (skill) form.addEventListener("submit", () => { const i = form.querySelector("input"), v = i.value.trim(); if (v && !/^(new idea|add |put |that'?s all|done\b|stop\b|finish\b|change |rename |remove |delete |fix )/i.test(v) && !v.endsWith("?")) i.value = `${skill}: ${v}`; }, true);
    return [null, [form, again(), end("main")]];
  }
  function draw() {
    const j = now;
    document.body.classList.toggle("first-bar", !!j);
    if (!j) { bar?.remove(); bar = null; return; }
    if (!bar) { bar = h("section", { id: "first-bar", "aria-label": "Aide" }); document.body.append(bar); }
    const typing = document.activeElement?.id === "first-typed", at = typing ? document.activeElement.selectionStart : 0, [above, row] = answers(j);
    bar.dataset.phase = `${j.kind}/${j.phase}`;
    // a question about a list to approve is asked above it, in the page; else the bar floats at the bottom
    const top = bar.dataset.phase === "fix/suggest" && document.querySelector("main");
    if (top ? bar.nextElementSibling !== top : bar.parentElement !== document.body || bar.nextElementSibling?.tagName === "MAIN") top ? top.before(bar) : document.body.append(bar);
    bar.replaceChildren(...[h("p", { role: "status", text: B.lost || j.say || "Working on it." }), above, h("div", { class: "r" }, row)].filter(Boolean));
    document.body.style.setProperty("--first-bar", (bar.offsetHeight || 0) + "px");
    if (typing) { const i = document.getElementById("first-typed"); if (i) { i.focus({ preventScroll: true }); i.setSelectionRange(at, at); } }
  }
  /** What Aide speaks of now, moved to where the bar does not cover it: once for each moment, then the user scrolls as they like */
  function subject(j) {
    // the agent at work, or the one that waits for the user: the bar is never left over its row
    if (j.kind === "fix") return document.querySelector("#svc-body .pj-ag:has(.now)");
    if (j.kind === "apply") return j.phase === "program" ? document.querySelector("#fr-pane") : null;
    if (j.tab) { const list = [...document.querySelectorAll("#svc-body .plist .pcard")]; return j.added ? list.find(x => x.querySelector(".ptitle")?.textContent.trim().toLowerCase() === j.added.trim().toLowerCase()) : ["made", "add"].includes(j.phase) ? document.querySelector("#svc-body .plist") : null; }
    return document.querySelector(`#v-work .wc[data-wid="${CSS.escape(j.card || j.id)}"]`) || null;
  }
  async function reveal(j) {
    for (let i = 0; i < 20 && now && now.id === j.id && now.phase === j.phase; i++, await new Promise(r => setTimeout(r, 150))) {
      const el = subject(j); if (!el || !el.offsetHeight) continue;
      const box = el.getBoundingClientRect(), head = document.querySelector("aside.side")?.getBoundingClientRect().bottom || 0;
      const floor = (bar?.offsetHeight ? bar.getBoundingClientRect().top : innerHeight) - 14, down = box.bottom - floor, up = box.top - head - 10;
      if (down > 0 || up < 0) scrollBy({ top: up < 0 ? up : Math.min(down, up), behavior: "instant" });
      // nothing above it is cut in half by the header: such a row goes out of sight whole
      const half = [...document.querySelectorAll("#svc-body *")].filter(x => x.offsetHeight > 20 && x.offsetHeight < 120 && !x.contains(el) && !el.contains(x)).map(x => x.getBoundingClientRect()).filter(x => x.top < head && x.bottom > head).map(x => x.bottom);
      if (half.length) {
        const by = Math.min(Math.max(...half) - head + 6, el.getBoundingClientRect().top - head - 10), room = document.documentElement.scrollHeight - innerHeight - scrollY;
        if (by > room) document.body.style.setProperty("--first-more", Math.ceil(by - room) + "px"); // a short page has no room to go up: it gets some
        scrollBy({ top: by, behavior: "instant" });
      }
      if (j.added) { el.classList.add("first-lit"); setTimeout(() => el.classList.remove("first-lit"), 4000); }
      return;
    }
  }
  /** What the job's card says at this moment: the change that waits for the user, or what became of it. null: as the board has it */
  function says(j) {
    if (j.phase === "look" && j.change) return { lane: "mine", need: "check", status: "done", summary: j.change.summary };
    if (j.phase === "made" && j.where === "own") return { lane: "mine", need: "check", status: "done" };
    const s = j.phase === "next" && (j.steps || []).find(x => (x.n === 1 ? j.id : `${j.id}-${x.n}`) === j.card);
    return s ? { lane: "done", need: "", status: "done", undone: s.state !== "kept", summary: s.state === "kept" ? `${s.summary} You kept it.` : "You took it back. The files are as they were." } : null;
  }
  /** the page this moment belongs to: gone to once, when it begins. After that the user goes where they like */
  async function place(j) {
    const key = `${j.id}/${j.phase}/${j.card || ""}`; if (B.was === key) return; const first = !B.was.startsWith(j.id + "/"); B.was = key; B.open = false;
    if (first) { shut(); document.body.style.removeProperty("--first-more"); }
    if (j.kind === "apply") { if (first) svcGo("fundraising", "programs"); return reveal(j); }
    if (j.kind === "fix") { const id = projId(j); // an address that names a page of this project (a reload) is not overruled
      const asked = typeof BOOT_HASH === "string" && BOOT_HASH.startsWith(`#svc=${id}/`);
      if ((first && (!asked || id === "project") && SVC.cur !== id || SVC.cur === "project" || j.phase === "working") && !(SVC.cur === id && svcNow()[1]?.id === "agents")) svcGo(id, "agents");
      // once the bar and the rows are drawn
      await new Promise(r => setTimeout(r, 120)); return ["working", "look"].includes(j.phase) ? reveal(j) : undefined; }
    if (j.phase === "made" && j.tab) { shut(); SVC.list = projList(await api("/api/services")); svcGo(j.tab.service, j.tab.view); return reveal(j); }
    if (["done", "add"].includes(j.phase) && j.tab) { svcRefresh(); return reveal(j); }
    const name = j.project && j.project.name, id = j.card || j.id, card = ["working", "look", "made", "next"].includes(j.phase) || j.kind === "build" && j.phase === "making";
    if (first) svcGo("cc", "work");
    if (!name && !card) return;
    const want = says(j);
    for (let i = 0; i < 14 && now && now.id === j.id && B.was === key; i++) { // the board follows a second or more behind
      if (i || !want || !(WB.data?.cards || []).some(x => x.id === id)) await wbRefresh();
      const d = WB.data || {}, c = (d.cards || []).find(x => x.id === id), tab = c ? wbTabs(d, WB.extra || {}).ofCard(c) : ((d.projects || []).find(p => p.id === name || p.name === name) || {}).id, same = !c || !want || c.lane === want.lane && (!want.summary || c.summary === want.summary);
      if (!same) Object.assign(c, want); // what was just decided shows at once; the server's own board says it soon after
      if (tab) { wbSetTab(tab); wbRender(); if (c && ["look", "made", "next"].includes(j.phase)) wbSide(c.id, true); else if (j.phase === "done") scrollTo(0, 0); else if (c) { if (WB.open) wbSideClose(); reveal(j); } if ((c || !card) && same) return; }
      await new Promise(r => setTimeout(r, 500));
    }
  }
  async function look() {
    clearTimeout(B.timer);
    const v = await fetch("/api/firstrun").then(r => r.ok ? r.json() : null).catch(() => null);
    if (v) {
      window.__firstjob = v.job || null; // the preview's shell reads the job here
      B.mute = [v.perms?.microphone, v.perms?.speech].some(x => x === "denied" || x === "restricted"); document.body.classList.toggle("no-mic", B.mute);
      const on = v.active && v.step === "start" && !v.guide?.gone, j = on && v.job && v.job.kind ? v.job : null;
      window.projJob?.(v); // a continued project has a tab of its own (project-tab.js)
      if (on && !j) return location.replace("/welcome"); // back to the three starts
      if (on && j.kind === "build" && (j.phase === "where" || j.phase === "words" && j.where)) return location.replace("/welcome"); // the ideas for something new are there
      const s = JSON.stringify(j);
      if (s !== B.job || B.sent && Date.now() - B.sent > 6000) { if (s !== B.job) B.lost = ""; else B.lost = "Nothing changed yet. Try again, or say it another way."; if (s !== B.job && j && j.heard && !B.draft) B.draft = j.heard; /* refused words go back into the box */ B.job = s; B.sent = 0; now = j; draw(); if (j) place(j).catch(() => {}); }
      if (!v.active) { if (B.was) shut(); return; } // the first run is over: no more looks
    }
    B.timer = setTimeout(look, 400);
  }
  addEventListener("load", () => setTimeout(look, 300));
})();
