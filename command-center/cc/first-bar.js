// The last step of the first run, in Command Center itself. The welcome page keeps only the three starts; what a start began
// happens on the pages that are here anyway: Program Apply, the work board and its side panel, a project's own tab. This file
// draws no box of its own: what Aide says and what can be answered is on Aide's card (src/first-run-buttons.ts; the card's pen
// is for typing). It goes to the page a moment belongs to and lights what Aide speaks of. It reads only /api/firstrun "job"
// (src/first-job.ts writes it) and stops once the first run is over. Words from projects go in as text.
(() => {
  if (typeof EMBED !== "undefined" && EMBED) return;
  const B = { job: "", was: "", timer: 0 };
  const post = body => fetch("/api/firstrun", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.ok ? r.json() : null).catch(() => null);
  let now = null;
  document.head.insertAdjacentHTML("beforeend", `<style>
body.first-job .first-lit{outline:2px solid #111;outline-offset:3px;border-radius:12px}
.wbs-top{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.wbs-top .wc-act{margin:0}
.first-diff{margin:10px 0 0;font-size:13px}.first-diff summary{cursor:pointer;font-weight:600}.first-diff div{border:1px solid var(--line,#e4e4e4);border-radius:10px;padding:7px 11px;margin-top:8px;overflow-wrap:anywhere;white-space:pre-wrap}.first-diff small{display:block;opacity:.6}
@media(max-width:760px){body.first-job #fr-side{flex-flow:row wrap;gap:4px}body.first-job #fr-side .fr-h{flex:1 1 100%;margin-bottom:4px}body.first-job #fr-side button{width:auto}}
</style>`);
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
  /** What Aide speaks of now, moved into sight: once for each moment, then the user scrolls as they like */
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
      const floor = (document.getElementById("first-nav")?.getBoundingClientRect().top || innerHeight) - 14, down = box.bottom - floor, up = box.top - head - 10;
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
    const key = `${j.id}/${j.phase}/${j.card || ""}`; if (B.was === key) return; const first = !B.was.startsWith(j.id + "/"); B.was = key;
    if (first) { shut(); document.body.style.removeProperty("--first-more"); }
    if (j.kind === "apply") { if (first) svcGo("fundraising", "programs"); return reveal(j); }
    if (j.kind === "fix") { const id = projId(j); // an address that names a page of this project (a reload) is not overruled
      const asked = typeof BOOT_HASH === "string" && BOOT_HASH.startsWith(`#svc=${id}/`);
      if ((first && (!asked || id === "project") && SVC.cur !== id || SVC.cur === "project" || j.phase === "working") && !(SVC.cur === id && svcNow()[1]?.id === "agents")) svcGo(id, "agents");
      // once the rows are drawn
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
  /** "See the change": before and after, in the job's side panel. The panel is drawn anew now and then, so it is put back. */
  function diff(j) {
    const c = j?.phase === "look" && j.change, side = document.getElementById("wb-side");
    if (!c || !c.before || !side || side.hidden || side.querySelector(".first-diff")) return;
    const box = document.createElement("details"); box.className = "first-diff";
    box.append(Object.assign(document.createElement("summary"), { textContent: "See the change" }));
    for (const [t, x] of [["Before", c.before], ["After", c.after]]) { const d = document.createElement("div"); d.append(Object.assign(document.createElement("small"), { textContent: t }), x || "(nothing)"); box.append(d); }
    (side.querySelector(".wbs-top") || side.querySelector("header"))?.after(box);
  }
  async function look() {
    clearTimeout(B.timer);
    const v = await fetch("/api/firstrun").then(r => r.ok ? r.json() : null).catch(() => null);
    if (v) {
      window.__firstjob = v.job || null; // the preview's shell reads the job here
      document.body.classList.toggle("no-mic", [v.perms?.microphone, v.perms?.speech].some(x => x === "denied" || x === "restricted"));
      const on = v.active && v.step === "start" && !v.guide?.gone, j = on && v.job && v.job.kind ? v.job : null;
      window.projJob?.(v); // a continued project has a tab of its own (project-tab.js)
      if (on && !j) return location.replace("/welcome"); // back to the three starts
      if (on && j.kind === "build" && (j.phase === "where" || j.phase === "words" && j.where)) return location.replace("/welcome"); // the ideas for something new are there
      document.body.classList.toggle("first-job", !!j);
      const s = JSON.stringify(j);
      if (s !== B.job) { B.job = s; now = j; if (j) place(j).catch(() => {}); }
      diff(j);
      if (!v.active) { // the first run is over ("Finish" on the card): the board, where something may wait, and no more looks
        if (B.was) { shut(); waitingTab(); svcGo("cc", "work"); scrollTo(0, 0); }
        return;
      }
    }
    B.timer = setTimeout(look, 400);
  }
  addEventListener("load", () => setTimeout(look, 300));
})();
