// The user's projects as tabs beside Program Apply, with the same side menu and rows (fundraising.js has their style): Agents,
// Memory, Skills. A folder the user works on with Claude Code is one; something made on top of Aide is another, with tabs of its
// own after the three. A project itself is never shown here: it is the user's own service, on its own page. Drawn from what is
// saved (/api/own-projects, cc/ownprojects.py), so it is there after a restart, and while the first run is at work on one also
// from its job (/api/firstrun "job"; first-bar.js hands every new state to projJob). Loaded before app.html's own script, so the
// tabs are in the service list when the address is read. Words from projects go in as text (esc).
(() => {
  const PICK = "project";
  const PJ = { saved: [], stamp: "", job: null, at: 0, loaded: false };
  // the place the address (or the last visit) names: a project's tab is not in the list until the saved ones are read
  const WANT = (() => { const h = location.hash.match(/svc=([a-z0-9-]+)(?:\/([a-z0-9-]+))?/); if (h) return { cur: h[1], view: h[2] };
    try { const s = JSON.parse(localStorage.getItem("cc-svc") || "null"); return s && { cur: s.cur, view: (s.view || {})[s.cur] }; } catch (_) { return null; } })();
  const idOf = j => j && j.project ? "p-" + (j.project.id || j.project.cwd.split("/").pop().toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 36)) : PICK;
  const VIEWS = [["agents", "Agents"], ["memory", "Memory"], ["skills", "Skills"]];
  const views = () => VIEWS.map(([k, n]) => ({ id: k, kind: "render", render: "project", api: "/api/own-projects", title_ko: n, title_en: n }));
  const service = (id, name) => ({ id, order: 31, name_ko: name, name_en: name, side_nav: true, views: views() });
  const tabRow = sid => PJ.saved.find(r => r.kind === "tab" && r.id === sid);
  const rowOf = sid => tabRow(sid) || PJ.saved.find(r => r.kind === "folder" && "p-" + r.id === sid);
  const picking = () => PJ.job ? !PJ.job.project : !PJ.saved.length && /svc=project\b/.test(location.hash);
  /** Command Center's list, with the user's projects right after Program Apply */
  window.projList = list => {
    wrapPipes();
    if (!went && PJ.loaded && WANT) setTimeout(apply); // the saved ones were read before the list was there
    const own = PJ.saved.filter(r => r.kind === "folder").map(r => service("p-" + r.id, r.name));
    if (PJ.job && PJ.job.project && !own.some(s => s.id === idOf(PJ.job))) own.push(service(idOf(PJ.job), PJ.job.project.name));
    if (picking()) own.push(service(PICK, "Your project"));
    // something made on top of Aide: its own tabs come after the three every project has
    const rest = list.filter(s => s.id !== PICK && !s.id.startsWith("p-")).map(s => tabRow(s.id) ? { ...s, side_nav: true, views: [...views(), ...s.views.filter(v => v.render !== "project")] } : s);
    const at = rest.findIndex(s => s.id === "fundraising") + 1 || rest.length;
    return [...rest.slice(0, at), ...own, ...rest.slice(at)];
  };
  window.projId = idOf;
  let went = false;
  /** The list again, after what is saved or the job changed */
  function apply(more) {
    if (typeof SVC === "undefined" || !SVC.list.length) return;
    SVC.list = projList(SVC.list);
    if (!went && PJ.loaded && WANT && rowOf(WANT.cur) && (SVC.cur !== WANT.cur || WANT.view && SVC.view[WANT.cur] !== WANT.view)) { went = true; return svcGo(WANT.cur, WANT.view); }
    if (PJ.loaded) went = true;
    if (!svcOf(SVC.cur)) return;
    svcRenderNav();
    if (more !== false && (rowOf(SVC.cur) || SVC.cur === PICK || SVC.cur.startsWith("p-"))) { const v = svcNow()[1]; if (v.kind === "pipeline") pipeRender(); else draw(document.querySelector("#svc-body"), v); }
  }
  async function load() {
    PJ.at = Date.now();
    const r = await fetch("/api/own-projects").then(x => x.ok ? x.json() : null).catch(() => null);
    if (!r) return;
    const s = JSON.stringify(r);
    if (s === PJ.stamp && PJ.loaded) return;
    PJ.stamp = s; PJ.saved = r; PJ.loaded = true; apply();
  }
  let jobWas = "";
  /** Every new state of the first run. true: this job is shown here */
  window.projJob = v => {
    const all = v.active && v.step === "start" && v.job && v.job.kind ? v.job : null, j = all && all.kind === "fix" ? all : null, was = JSON.stringify(PJ.job), before = PJ.job ? idOf(PJ.job) : "";
    // a new state may have saved something: agents, a project of its own, a skill
    if (JSON.stringify(all) !== jobWas) { jobWas = JSON.stringify(all); load(); }
    PJ.job = j;
    if (JSON.stringify(j) === was) return !!j;
    if (typeof SVC === "undefined" || !SVC.list.length) return !!j;
    SVC.list = projList(SVC.list);
    if (!svcOf(SVC.cur)) return !!j; // the pick is made: first-bar.js goes to the project's own tab now
    apply();
    if (before === PICK && j && j.project) requestAnimationFrame(() => document.querySelector(`#tabs [data-s="${idOf(j)}"]`)?.animate([{ transform: "translateY(10px)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 600, easing: "cubic-bezier(.2,.8,.2,1)" }));
    return !!j;
  };

  document.head.insertAdjacentHTML("beforeend", `<style>
#fr-side button .n{margin-left:auto;padding-left:6px;font-size:12px;font-weight:500;color:var(--ink-4)}#fr-side button{transition:background .25s,color .25s}#fr-side button:disabled{opacity:.45;cursor:default}
#fr-side button.lit,#fr-side button.lit:hover{background:#17181a;color:#fff}#fr-side button.lit .n{color:#cfcfcf}
.pj-row{display:flex;align-items:center;gap:12px;width:100%;box-sizing:border-box;padding:11px 14px;border:0;border-top:1px solid var(--line-2);background:none;font:500 14px var(--sans);color:var(--ink-black,#17181a);text-align:left;cursor:pointer}.pj-row:first-child{border-top:0}.pj-row:hover{background:rgba(23,24,26,.04)}.pj-row small{margin-left:auto;font-size:13px;font-weight:400;color:var(--ink-4)}
.pj-ag{display:flex;gap:16px;padding:16px 18px}.pj-ag+.pj-ag{border-top:1px solid var(--line-2)}.pj-ag .f{flex:none;width:46px;height:50px;background:center/100% 100% no-repeat;filter:grayscale(1)}.pj-ag.at .f{background-size:1200% 900%;background-position:0 0;animation:pjx 1s steps(12) infinite,pjy 9s steps(9) infinite}@keyframes pjx{to{background-position-x:109.0909%}}@keyframes pjy{to{background-position-y:112.5%}}
.pj-ag .t{flex:1;min-width:0}.pj-ag header{display:flex;flex-wrap:wrap;gap:2px 10px;align-items:baseline;font-size:13px;color:var(--ink-3)}.pj-ag header b{font:400 20px/1.25 var(--serif,Georgia,serif);color:var(--ink-black,#17181a)}
.pj-ag p{margin:3px 0 0;font-size:14.5px;line-height:1.45;color:var(--ink-black,#17181a)}.pj-ag p.c{font-size:13px;color:var(--ink-3)}.pj-ag .now{display:flex;gap:8px;align-items:center;margin-top:8px;font-size:13.5px;font-weight:600}.pj-ag .now svg{flex:none;width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}.pj-ag.at{background:rgba(23,24,26,.05)}.pj-ag.at .now svg{animation:pjat 1.1s ease-in-out infinite}@keyframes pjat{50%{opacity:.3}}
.pj-ask{display:flex;align-items:center;gap:13px;margin:0 0 22px;padding:14px 16px;border-radius:14px;background:rgba(23,24,26,.05);font:600 14px var(--sans)}.pj-ask small{display:block;margin-top:2px;font-weight:400;font-size:13px;color:var(--ink-3)}.pj-ag p.y{font-size:13px;font-weight:600}.pj-beta{display:inline-block;vertical-align:middle;margin-left:10px;padding:2px 9px;border:1px solid var(--line);border-radius:99px;font:600 12px var(--sans);color:var(--ink-3)}.pj-empty{margin:0;font-size:14px;color:var(--ink-3)}#fr-side button .pj-beta{margin-left:8px;padding:0 7px;font-size:11px}#svc-body .fr[data-pjs] #fr-pane .lede:empty{display:none}.pj-h{margin:22px 0 9px;font:600 14px var(--sans);color:var(--ink-black,#17181a)}.pj-h small{margin-left:8px;font-weight:400;font-size:13px;color:var(--ink-3)}.fr-foot.pj-read{margin:4px 0 0}#fr-pane .pside{margin-bottom:10px}.pj-chats{display:flex;gap:8px;align-items:center;margin:0 0 12px;font:500 14px var(--sans);cursor:pointer}.pj-do{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 0}.fr[data-pjs] .fr-src .fr-b+.fr-b{margin-left:-4px}
.pj-ask span{flex:none;display:grid;place-items:center;width:32px;height:32px;border:1px solid var(--line);border-bottom-width:3px;border-radius:9px;background:#fff;font-size:16px}
.ms{margin:0 0 20px}.ms-box{border-radius:12px;background:#fff;box-shadow:inset 0 0 0 1px var(--line-2)}.ms-row{display:flex;align-items:center;gap:8px;padding:12px 14px}.ms-row+.ms-row{border-top:1px solid var(--line-2)}.ms-row p{flex:1;min-width:0;margin:0 6px 0 0}.ms-row b{display:block;font:500 14px/1.45 var(--sans);color:var(--ink-black,#17181a)}.ms-row small{display:block;margin-top:2px;font:13px/1.45 var(--sans);color:var(--ink-3);overflow-wrap:anywhere}
.ms button{flex:none;padding:6px 13px;border:1px solid var(--line);border-radius:99px;background:#fff;font:600 13px var(--sans);color:var(--ink-black,#17181a);cursor:pointer}.ms button.main{background:#17181a;border-color:#17181a;color:#fff}.ms button:disabled{opacity:.45;cursor:default}
@media(prefers-reduced-motion:reduce){.pj-ag.at .now svg,.pj-ag.at .f{animation:none}}
</style>`);
  const PIC = { see: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>', remember: '<path d="M5 4h11l3 3v13H5zM8.500 10h7M8.500 14h7"/>', act: '<path d="M6 4l13 7-5.500 1.800L11 19z"/>', change: '<path d="M4.500 19.500l1-4.500L16 4.500 19.500 8 9 18.500z"/>' };
  const pic = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${PIC[k] || PIC.change}</svg>`;
  const DOES = { see: "Looking at your screen", remember: "Remembering what you asked before", change: "Changing the project", act: "Trying it in a browser" };
  const h2 = t => `<h2 class="fr-t">${esc(t)}</h2>`, row = (a, b, c) => `<div class="fr-row fr-sk"><div><b>${esc(a)}</b><br>${esc(b)}</div>${c ? `<em>${esc(c)}</em>` : ""}</div>`;
  // who each agent of Program Apply is: what it does, what it may do. A project's own agents come with their words
  const WHO = {
    Applier: ["Fills in applications from the project's memory.", "Never presses Submit. You do."],
    "Startup Coach": ["Reads a program's rules and deadline, and says if you fit.", "Only gives advice. Fills in nothing."],
  };
  const card = (who, now = {}, why = "") => { const n = who.name || who, [does, may] = who.name ? [who.does, who.may] : WHO[n] || ["Helps with this project.", ""], at = now[n], on = at && at[0] !== "wait";
    return `<div class="pj-ag${on ? " at" : ""}" data-agent="${esc(n)}"><div class="f" style="background-image:url(/figures/gat-${["Applier", "Coder", "Designer"].includes(n) ? n.toLowerCase() : "other"}-${on ? "think" : "rest"}.webp)"></div><div class="t"><header><b>${esc(n)}</b></header><p>${esc(does)}</p><p class="c">${esc(may)}</p>${why ? `<p class="y">${esc(why)}</p>` : ""}${at ? `<p class="now" role="status">${on ? pic(at[0]) : ""}${esc(at[1])}</p>` : ""}</div></div>`; };
  const BETA = '<span class="pj-beta">Beta</span>';
  /** The Agents page, the same for a project of the user and for Program Apply. now: {name: [kind, words]} of who works or waits */
  window.agentsPage = (names, foot = "", now = {}, beta = false) => `<h2 class="fr-t">Agents${beta ? BETA : ""}</h2>${names.length ? `<div class="fr-rows">${names.map(n => card(n, now)).join("")}</div>` : '<p class="pj-empty">No agents here. Aide does the work itself.</p>'}
    <p class="fr-foot">You don't pick one. Just ask, and Aide gives the work to the right agent.${foot ? " " + esc(foot) : ""}</p>`;
  const named = list => (list || []).filter(a => a && a.name);
  /** Before the first request: what Aide reads, then the agents it suggests. Nothing is created without a yes */
  function setup(j) {
    const ASK = { allow: ["files", "files", "Allow"], connect: ["github", "github", "Sign in"] }, ask = ASK[j.phase];
    const src = `<div class="fr-rows">${(j.sources || []).map(s => `<div class="fr-src ${esc(s.state)}"><em aria-hidden="true">${s.state === "done" ? "\u2713" : ""}</em><b>${esc(s.name)}</b><span>${esc(s.note || "")}</span>${ask && ask[0] === s.id ? `<button type="button" class="fr-b" data-post='{"do":"reach","id":"${ask[1]}","text":"shut"}'>Skip</button><button type="button" class="fr-b main" data-post='{"do":"reach","id":"${ask[1]}","text":"yes"}'>${ask[2]}</button>` : ""}</div>`).join("")}</div>`;
    if (j.phase !== "suggest") return `<h2 class="fr-t">Getting to know ${esc(j.project.name)}</h2>${src}<p class="fr-foot">Aide only reads. Then it suggests agents for this project.</p>`;
    const kit = (j.suggest || []).filter(a => a.kit), more = (j.suggest || []).filter(a => !a.kit), say = (t, main) => `<button type="button" class="fr-b${main ? " main" : ""}" data-post='${JSON.stringify({ do: "say", text: t })}'>${t}</button>`;
    const next = (j.ideas || [])[0];
    return `<h2 class="fr-t">Suggested agents${BETA}</h2><p class="fr-foot pj-read">${(j.sources || []).map(s => `${esc(s.name)}: ${esc((s.note || "").toLowerCase())}`).join(" \u00b7 ")}</p><p class="pj-do">${say("Create them", true)}${more.length ? say("Only the basic three") : ""}${say("Not now")}</p>
      ${more.length ? `<div class="pj-h" role="heading" aria-level="3">Just for ${esc(j.project.name)}</div><div class="fr-rows">${more.map(a => card(a, {}, a.why)).join("")}</div>` : ""}
      <div class="pj-h" role="heading" aria-level="3">Software factory kit<small>Most projects need these three.</small></div><div class="fr-rows">${kit.map(a => card(a)).join("")}</div>
      ${next ? `<div class="pj-h" role="heading" aria-level="3">What could come next</div><div class="fr-rows">${row(next.ask, next.why)}</div>` : ""}`;
  }

  const pick = j => `${h2("Which project?")}<p class="fr-foot pj-read">I only looked at folder names and chat counts from Claude Code. Picking a project is your yes to read its files and past chats.</p><label class="pj-chats"><input type="checkbox" id="pj-nochats"${PJ.noChats ? " checked" : ""}> Don't read my past chats</label><div class="fr-rows">${(j.projects || []).map(p => `<button type="button" class="pj-row" data-pj="${esc(p.cwd)}">${esc(p.name)}<small>${esc(String(p.detail || "").split(" · ").pop())}</small></button>`).join("")}</div>
    <p class="fr-foot">Your Claude Code projects on this Mac.</p><p class="pj-do"><button type="button" class="fr-b" data-post='{"do":"say","text":"None of these"}'>None of these</button><button type="button" class="fr-b" data-post='{"do":"again"}'>Another start</button></p>`;
  function agents(j, live, saved) {
    if (live && (["allow", "connect", "reading", "suggest"].includes(j.phase) || j.sources && !j.team)) return setup(j);
    if (!live) return agentsPage(named(saved.agents), "", {}, true);
    const did = j.did || [], last = did[did.length - 1], now = {}, who = j.who || "";
    if (j.phase === "working" && who) now[who] = last ? [last.kind, DOES[last.kind]] : ["change", "Starting"];
    if (j.phase === "look" && who) now[who] = ["wait", "Done. Keep it, or undo it?"];
    // what to ask for next: only what Aide read in this project, and why
    const it = ["words", "next"].includes(j.phase) ? (j.ideas || [])[0] : null;
    return `${it ? `<div class="pj-ask">${document.body.classList.contains("no-mic") ? "" : '<span aria-label="Command key">\u2318</span>'}<div>\u201c${esc(it.ask)}\u201d<small>${esc(it.why)}</small></div></div>` : ""}${agentsPage(named(j.team || saved.agents), "", now, true)}`;
  }
  const part = (title, list, empty) => `<div class="pj-h" role="heading" aria-level="3">${title}</div>${list.length ? `<div class="fr-rows">${list.map(x => row(x.title, x.text)).join("")}</div>` : `<p class="pj-empty">${empty}</p>`}`;
  // What the user's past chats here suggest to remember (cc/memsuggest.py), on this page and on the project's page in Settings.
  // Only Keep writes a memory.
  const MS = {}, MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  async function msGet(id, how, body) {
    const m = MS[id] ||= {}; clearTimeout(m.t); m.busy = true;
    const r = await fetch("/api/own-projects/suggest" + (body ? "" : `?id=${encodeURIComponent(id)}${how || ""}`), body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(x => x.ok ? x.json() : x.status === 404 && !body ? { state: "none", rows: [] } : null).catch(() => null);
    const was = JSON.stringify(m.got); m.busy = false; m.at = Date.now(); m.got = r || (body ? m.got : { state: "failed", rows: [] });
    if (m.got.state === "reading") m.t = setTimeout(() => msGet(id), 1500);
    if (body && r) { await load(); if (typeof VM !== "undefined") VM.page = null; } // a kept line shows among the saved ones
    if (!body && was === JSON.stringify(m.got)) return;
    if (typeof SVC !== "undefined" && SVC.cur === "p-" + id) apply();
    const at = typeof VM !== "undefined" && VM.stack[VM.stack.length - 1]; if (!at || at.kind !== "project" || at.a !== id || at.b) return;
    if (body && r) return vmShow(true);
    const el = document.querySelector(`#vm-body [data-ms="${id}"]`); if (el) el.outerHTML = memSuggest(id); // only this block: a line being edited below stays as it is
  }
  /** The block for one project; "" when there is nothing to say. The first call reads. */
  window.memSuggest = id => {
    const m = MS[id]; if (!m || !m.busy && (!m.got || m.got.state === "empty" && Date.now() - m.at > 65000)) msGet(id);
    const { state, rows } = MS[id].got || { state: "reading", rows: [] }, en = typeof lang === "undefined" || lang === "en", t = (ko, e) => en ? e : ko;
    const day = d => { const x = /^\d{4}-(\d\d)-(\d\d)$/.exec(d); return x ? t(`${+x[1]}월 ${+x[2]}일`, `${MONTH[x[1] - 1]} ${+x[2]}`) : ""; };
    const from = r => { const d = day(r.day), q = en && /[가-힣]/.test(r.quote) ? "" : `\u201c${r.quote}\u201d`; return q ? t(`${d}에 쓴 말: ${q}`, `You wrote${d ? ` on ${d}` : ""}: ${q}`) : `From your chat${d ? ` on ${d}` : ""}`; };
    const say = { reading: t("이 프로젝트의 지난 대화를 읽고 있어요…", "Reading your past chats in this project\u2026"), empty: t("이 프로젝트에는 지난 Claude Code 대화가 없어서 제안할 것이 없어요.", "No past Claude Code chats in this project, so there is nothing to suggest."),
      nothing: t("지난 대화를 읽었지만 기억해 둘 만한 것은 없었어요.", "I read your past chats here and found nothing worth keeping."), closed: t("말씀하신 대로 여기 지난 대화는 읽지 않아요.", "Your past chats here stay unread, as you asked."), failed: t("지금은 지난 대화를 읽지 못했어요.", "I couldn't read your past chats just now.") }[state];
    if (!say && !rows.length) return "";
    return `<div class="ms" data-ms="${esc(id)}"><div class="pj-h" role="heading" aria-level="3">${t("지난 대화에서 찾은 제안", "Suggested from your past chats")}${rows.length ? `<small>${t("남기기를 눌러야만 저장돼요.", "Saved only if you press Keep.")}</small>` : ""}</div>${rows.length ? `<div class="ms-box">${rows.map(r => `<div class="ms-row"><p><b>${esc(r.line)}</b><small>${esc(from(r))}</small></p><button type="button" data-ms-no="${esc(r.id)}">${t("아니요", "No")}</button><button type="button" class="main" data-ms-keep="${esc(r.id)}">${t("남기기", "Keep")}</button></div>`).join("")}</div>`
      : `<p class="pj-empty" role="status">${say}${state === "failed" ? ` <button type="button" data-ms-again>${t("다시", "Try again")}</button>` : ""}</p>`}</div>`;
  };
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-ms] button"); if (!b) return;
    const id = b.closest("[data-ms]").dataset.ms; b.closest(".ms-row,p").querySelectorAll("button").forEach(x => x.disabled = true);
    if (b.hasAttribute("data-ms-again")) return msGet(id, "&again=1");
    msGet(id, "", { id, line: b.dataset.msKeep || b.dataset.msNo, keep: !!b.dataset.msKeep }).then(() => b.isConnected && b.closest(".ms-row").querySelectorAll("button").forEach(x => x.disabled = false));
  });
  const memory = r => `${h2("Memory")}${r.kind === "folder" && r.id ? memSuggest(r.id) : ""}${r.kind === "folder" ? part("What Claude Code remembers", r.claude || [], "Claude Code has saved no memory for this project yet.") : ""}${part("What Aide learned here", r.learned || [], "Nothing yet. It grows as you work.")}
    ${r.kind === "folder" ? '<p class="fr-foot">Aide reads Claude Code\'s memory and never changes it.</p>' : ""}`;
  const skills = r => `${h2("Skills")}${(r.skills || []).length ? `<div class="fr-rows">${r.skills.map(s => row(s.name, s.does_en ?? s.does, s.from)).join("")}</div>` : `<p class="pj-empty">No skills yet. A skill is a few words that run steps you do often. ${r.kind === "folder" ? "Ask Claude Code to save one in this project, and it shows up here." : "Aide saves one when it makes a tab, and it shows up here."}</p>`}`;

  /** The side menu of a project: the three, then its own tabs */
  const side = (sid, name, list) => `<nav id="fr-side" aria-label="${esc(name)}"><div class="fr-h" style="overflow-wrap:anywhere">${esc(name)}</div>${list.map(v => `<button type="button" data-view="${esc(v.id)}"${sid === PICK ? " disabled" : ""}>${esc(v.title_en)}${v.kind === "pipeline" ? BETA : ""}<span class="n"></span></button>`).join("")}</nav>`;
  function menu(box, sid, on) {
    const r = rowOf(sid), count = { agents: named(r && r.agents).length || (PJ.job && idOf(PJ.job) === sid ? named(PJ.job.team).length : 0) || "", skills: (r && r.skills || []).length || "" };
    box.querySelectorAll("#fr-side [data-view]").forEach(b => { b.classList.toggle("on", b.dataset.view === on && sid !== PICK); b.querySelector(".n").textContent = count[b.dataset.view] || ""; b.onclick = () => svcGo(sid, b.dataset.view); });
  }
  /** A tab of a project made on top of Aide, drawn by the app's own reader of tabs, inside the project's side menu */
  function frame() {
    const s = svcOf(SVC.cur), box = document.querySelector("#svc-body");
    if (!s || !tabRow(s.id) || box.querySelector(":scope > .fr")) return;
    const wrap = document.createElement("div"); wrap.className = "fr"; wrap.dataset.pjs = s.id;
    wrap.innerHTML = `${side(s.id, svcName(s), s.views)}<div id="fr-pane"></div>`;
    wrap.querySelector("#fr-pane").append(...box.childNodes); box.append(wrap);
    menu(box, s.id, SVC.view[s.id]);
  }
  function wrapPipes() {
    if (window.__pjPipe || typeof window.pipeRender !== "function") return;
    const was = window.pipeRender; window.__pjPipe = true;
    window.pipeRender = function () { was.apply(this, arguments); frame(); };
  }

  function draw(box, v) {
    const sid = SVC.cur, live = !!PJ.job && idOf(PJ.job) === sid, saved = rowOf(sid);
    if (Date.now() - PJ.at > 4000) load();
    if (sid !== PICK && !saved && !live) { if (PJ.loaded) box.innerHTML = '<p class="pj-empty">This project is not on this Mac any more, or it is switched off.</p>'; return; }
    const j = sid === PICK ? PJ.job || {} : live ? PJ.job : null, row_ = saved || { kind: "folder", agents: [], claude: [], learned: [], skills: [], name: j && j.project ? j.project.name : "" };
    const id = sid === PICK ? "agents" : v.id, s = svcOf(sid), name = sid === PICK ? "Your project" : svcName(s);
    if (!box.querySelector(`:scope > .fr[data-pjs="${sid}"]`)) box.innerHTML = `<div class="fr" data-pjs="${sid}">${side(sid, name, s.views)}<div id="fr-pane"></div></div>`;
    menu(box, sid, id);
    const pane = box.querySelector("#fr-pane"), html = sid === PICK ? pick(j) : id === "memory" ? memory(row_) : id === "skills" ? skills(row_) : agents(j || {}, live, row_);
    if (pane.dataset.html !== html) {
      pane.dataset.html = html; pane.innerHTML = html;
      const no = pane.querySelector("#pj-nochats"); if (no) no.onchange = () => { PJ.noChats = no.checked; };
      pane.querySelectorAll("[data-pj]").forEach(b => b.onclick = () => fetch("/api/firstrun", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ job: { do: "project", cwd: b.dataset.pj, chats: !PJ.noChats } }) }).catch(() => {}));
      pane.querySelectorAll("[data-post]").forEach(b => b.onclick = () => { b.disabled = true; fetch("/api/firstrun", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ job: JSON.parse(b.dataset.post) }) }).catch(() => { b.disabled = false; }); });
      // the agent at work is in sight, also in a small window, and above the bar at the foot
      const at = pane.querySelector(".pj-ag:has(.now)"), who = at ? at.dataset.agent + at.querySelector(".now").textContent : ""; if (who && who !== PJ.who) requestAnimationFrame(() => { const el = pane.querySelector(".pj-ag:has(.now)"), bar = document.querySelector("#first-bar"); if (!el) return; el.scrollIntoView({ block: "center" }); const under = bar && getComputedStyle(bar).position === "fixed" ? el.getBoundingClientRect().bottom - bar.getBoundingClientRect().top + 14 : 0; if (under > 0) scrollBy(0, under); }); PJ.who = who;
    }
  }
  window.projDraw = draw;
  // the menu lights up with Aide's words, one part after another (the card beside this page draws the words as they are said)
  const SAYS = { agents: "agents|Coder|Designer|QA", memory: "memory", skills: "skill" };
  load();
  addEventListener("focus", () => load());
  addEventListener("load", () => setTimeout(() => apply(), 600));
  setInterval(() => {
    const menu = document.querySelectorAll("#svc-body .fr[data-pjs] #fr-side [data-view]"); if (!menu.length || !PJ.job) return;
    let all = "", said = ""; try { const p = parent.document.querySelector("#line"); all = p.textContent; said = [...p.children].filter(e => e.className === "on").map(e => e.textContent).join(""); } catch (_) {}
    const at = k => { const m = [...said.matchAll(new RegExp(SAYS[k], "g"))].pop(); return m ? m.index : -1; }, top = said.length < all.length ? Math.max(...Object.keys(SAYS).map(at)) : -1;
    menu.forEach(b => b.classList.toggle("lit", !b.disabled && top >= 0 && at(b.dataset.view) === top));
  }, 90);
})();
