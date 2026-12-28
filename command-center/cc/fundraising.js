// Program Apply (built-in example project, id "fundraising"): Startup programs, Investors (view id "shortlist"), Application material, Skills. Drawn by SVC_RENDER.fundraising in app.html,
// fed by GET /api/fundraising/state (cc/fundraising.py). Open at #svc=fundraising/programs, /shortlist, /skills, /material/profile
// or /material/answers. Stable ids: #fr-side (buttons with data-view), #fr-pane, #fr-tab-profile, #fr-tab-answers.
// The Programs view has two parts that never mix: the real, checked programs with the answers kept for each (#fr-real), and
// the made-up example of the welcome, labelled so (#fr-example). In the welcome's own frame (?embed=1) only the example shows.
// After each draw the page fires window event "fr-view" with detail {view, tab} (tab only for material).
(() => {
  const TZ = "Europe/Paris";
  const FR = { tab: "profile", last: null };
  const STATUS = { shortlisted: "Shortlisted", preparing: "Preparing", practiced: "Practice done", submitted: "Submitted", waiting: "Waiting", rejected: "Rejected" };
  const FIT = { eligible: "Eligible", maybe: "Check fit" };
  const VIEWS = [["programs", "Startup programs"], ["material", "Application material"], ["agents", "Agents"], ["skills", "Skills"]];
  const AGENTS = ["Applier", "Startup Coach"]; // the page is agentsPage in project-tab.js
  // what the user can say, what happens, and the role that does it
  const SKILLS = [["Let's apply this", "Fills the application from the project's memory. You check it and press Submit.", "Applier"],
    ["Should I apply?", "Reads the program's rules and deadline, and says if you fit.", "Startup Coach"],
    ["Draft this answer", "Writes one answer from your facts, within the length limit.", "Applier"]];
  const web = u => /^https?:\/\//.test(String(u || ""));
  const link = (u, text) => web(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="${esc(u)}">${esc(text)}</a>` : esc(text);

  if (!document.getElementById("fr-style")) document.head.insertAdjacentHTML("beforeend", `<style id="fr-style">
.fr{display:grid;grid-template-columns:200px minmax(0,1fr);column-gap:32px;align-items:start}
#fr-side{display:flex;flex-direction:column;gap:2px;position:sticky;top:20px}
#fr-side .fr-h{font:400 26px/1.2 var(--serif,Georgia,serif);color:var(--ink-black,#17181a);margin:0 10px 14px}
#fr-side button{display:flex;align-items:center;width:100%;text-align:left;padding:8px 10px;border:0;border-radius:9px;font:500 14px var(--sans);color:var(--ink-2,#3a3936);background:none;cursor:pointer}
#fr-side button:hover{background:rgba(23,24,26,.05)}
#fr-side button.on{background:rgba(23,24,26,.08);color:var(--ink-black,#17181a);font-weight:600}
#fr-pane .fr-t{font:400 24px/1.2 var(--serif,Georgia,serif);margin:0 0 12px;color:var(--ink-black,#17181a);display:flex;align-items:center;gap:10px}
.fr-ex{font:600 11px var(--sans);background:#eee;color:#3a3936;border-radius:6px;padding:2px 8px}
.fr-t2{border-collapse:separate;border-spacing:0;font-size:13px;line-height:1.45;width:100%;background:#fff;border:1px solid var(--line);border-radius:10px;overflow:hidden}
.fr-t2 th{background:#eef1f4;font-size:12px;font-weight:600;text-align:left;padding:8px 10px;border-bottom:1px solid var(--line-2);white-space:nowrap}
.fr-t2 td{padding:8px 10px;border-bottom:1px solid var(--line-2);vertical-align:top}
.fr-t2 tr:last-child td{border-bottom:0}
.fr-name{font-weight:600}
.fr-fit{display:inline-block;margin-top:2px;font-size:11px;padding:1px 7px;border-radius:9px;background:#eee;color:#3a3936}
.fr-fit.maybe{background:none;box-shadow:inset 0 0 0 1px var(--line)}
.fr-t2 select{font:13px var(--sans);padding:4px 6px;border:1px solid var(--line);border-radius:8px;background:#fff}
.fr-dl small{display:block;color:var(--ink-4)}
.fr-tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);margin:0 0 12px}
.fr-tabs button{padding:7px 12px;border:0;border-bottom:2px solid transparent;margin-bottom:-1px;background:none;font:500 13.5px var(--sans);color:var(--ink-3);cursor:pointer}
.fr-tabs button.on{color:var(--ink-black,#17181a);font-weight:600;border-color:var(--ink-black,#17181a)}
.fr-tabs i{font-style:normal;color:var(--ink-4);margin-left:5px;font-size:12px}
.fr-rows{background:#fff;border-radius:12px;box-shadow:inset 0 0 0 1px var(--line-2)}
.fr-row{display:flex;gap:14px;padding:6px 14px;border-top:1px solid var(--line-2);font-size:13.5px;line-height:1.5}
.fr-row:first-child{border-top:0}
.fr-row>span:first-child{width:96px;flex:none;color:var(--ink-4)}
.fr-row .fr-empty{color:var(--ink-4)}
.fr-row.rule{background:#fafafb;border-radius:0 0 12px 12px}
.fr-qa{display:block}
.fr-qa p{margin:0}
.fr-qa .q{font-weight:600;font-size:12.5px;color:var(--ink-3)}
.fr-qa .a{font-size:14px;margin:2px 0}
.fr-qa .m{font-size:12px;color:var(--ink-4)}
.fr-sk{padding:12px 14px;transition:background .4s}
.fr-sk.hot{background:#ececec}
.fr-sk b{font-size:15px;color:var(--ink-black,#17181a)}
.fr-sk em{margin-left:auto;font-style:normal;color:var(--ink-4);font-size:12px;flex:none}
#fr-real{margin:0 0 34px}
.fr-lead{margin:-4px 0 12px;font-size:13.5px;line-height:1.55;color:var(--ink-3);max-width:760px}
.fr-lead b{color:var(--ink-black,#17181a);font-weight:600}
.fr-list{border:1px solid var(--line);border-radius:14px;overflow:hidden;background:#fff}
.fr-line{display:flex;align-items:baseline;gap:16px;width:100%;padding:13px 18px 14px;border:0;border-top:1px solid var(--line-2);background:none;text-align:left;cursor:pointer;color:var(--ink-black,#17181a);transition:background .15s}
.fr-line:first-child{border-top:0}.fr-line:hover{background:#f5f5f5}.fr-line.on{background:#111214;color:#fff}
.fr-line b{flex:1;min-width:0;font:400 19px/1.25 var(--serif,Georgia,serif)}
.fr-line span,.fr-line i{font:13px var(--sans);font-style:normal;color:var(--ink-3);white-space:nowrap}.fr-line i{min-width:92px;text-align:right}
.fr-line.on span,.fr-line.on i{color:#d6d6d6}.fr-line.over:not(.on) b{color:var(--ink-4)}
.fr-drawer{animation:frin .25s cubic-bezier(.2,.8,.2,1)}.fr-drawer.still{animation:none}@keyframes frin{from{transform:translateX(30px);opacity:0}}
.fr-drawer header b{font:400 24px/1.2 var(--serif,Georgia,serif)!important;flex:1}
.fr-drawer .fr-sub{display:flex;align-items:center;gap:10px;margin:-6px 0 14px;font-size:13px;color:var(--ink-3)}.fr-drawer .fr-sub select{margin-left:auto}
.fr-drawer select{font:13px var(--sans);padding:5px 6px;border:1px solid var(--line);border-radius:8px;background:#fff}
@media(prefers-reduced-motion:reduce){.fr-drawer{animation:none}}
.fr-facts{display:grid;gap:10px;margin:0;font-size:13px;line-height:1.45}
.fr-facts dt{color:var(--ink-4);font-size:12px;margin:0}
.fr-facts dd{margin:0;color:var(--ink-2)}
.fr-facts dd a{text-decoration:underline;text-underline-offset:2px;color:var(--ink-3);font-size:12px;margin-left:4px}
.fr-facts .none{color:var(--ink-4)}
.fr-act{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:12px 0 0}
.fr-b{font:600 13px var(--sans);padding:7px 13px;border-radius:9px;border:1px solid var(--line);background:#fff;color:var(--ink-black,#17181a);cursor:pointer;text-decoration:none;display:inline-block}
.fr-b:hover{background:rgba(23,24,26,.05)}
.fr-b.main{background:var(--ink-black,#17181a);color:#fff;border-color:transparent}
.fr-b.main:hover{opacity:.88}
.fr-b[disabled]{opacity:.45;cursor:default}
.fr-b.text{border-color:transparent;background:none;font-weight:500;color:var(--ink-3)}
.fr-job{margin:14px 0 0;padding:14px 16px;border-radius:16px;background:#111214;color:#fff;font-size:14px;line-height:1.5}
.fr-job p{margin:0 0 8px}.fr-job p.fr-found{margin:8px 0 0;font-size:12.5px;color:#bdbdbd!important}
.fr-job form,.fr-one form{display:flex;gap:8px;flex-wrap:wrap}.fr-job form{gap:6px}.fr-job input{flex-basis:150px!important}
.fr-job input,.fr-one input{flex:1 1 240px;min-width:0;font:14px var(--sans);padding:7px 10px;border:1px solid var(--line);border-radius:8px;background:#fff}
.fr-job p{color:#fff!important}.fr-job input{color:#17181a}.fr-job .fr-b{border-color:rgba(255,255,255,.35);background:rgba(255,255,255,.1);color:#fff}.fr-job .fr-b:hover{background:rgba(255,255,255,.22)}.fr-job .fr-b.main{background:#fff;color:#111}.fr-job .fr-b.text{border-color:transparent;background:none;color:#d6d6d6}.fr-job .fr-act{margin:0}.fr-drawer .fr-job{position:sticky;top:0;z-index:2;box-shadow:0 -22px 0 #fff,0 14px 26px -16px rgba(0,0,0,.5)}
.fr-set{margin:16px 0 0}
.fr-one{border-top:1px solid var(--line-2);font-size:14px;line-height:1.45}
.fr-one-top{display:flex;gap:8px;align-items:center}
.fr-open{flex:1;min-width:0;border:0;background:none;padding:9px 0 10px;text-align:left;cursor:pointer;color:var(--ink-black,#17181a);font:14px/1.4 var(--sans)}
.fr-open small{display:block;color:var(--ink-4);font-size:12px}.fr-open small i{font-style:normal;color:var(--ink-3)}.fr-open span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fr-one.on .fr-open span{white-space:pre-wrap}
.fr-one.gap .fr-open span{color:var(--ink-4)}.fr-one.now{background:#f1f1f1;border-radius:12px;padding:0 12px;border-top-color:transparent}
.fr-more{display:block;font-style:normal;font-size:12px;color:var(--ink-3);text-decoration:underline;text-underline-offset:2px}.fr-sent{font-size:13px;color:var(--ink-3)}
.fr-one .src{font-size:12.5px;color:var(--ink-4);margin:0 0 8px;overflow-wrap:anywhere}
.fr-one form{padding:0 0 12px}
.fr-one-top .fr-b{padding:3px 11px;font-size:12px;border-radius:99px}
.fr-hon{border:0;background:none;padding:0;font:13px var(--sans);color:var(--ink-4);text-decoration:underline dotted;text-underline-offset:4px;cursor:pointer}
.fr-err{color:#a32020;font-size:13px}
@media(max-width:760px){.fr{grid-template-columns:1fr;row-gap:16px}#fr-side{position:static}}
.fr-foot{margin:10px 2px 0;font-size:12px;color:var(--ink-4)}
.fr-flow{max-width:760px;padding-bottom:calc(var(--fr-foot,0px) + 40px)}.fr-made{margin:-4px 0 8px;font-size:13px;color:var(--ink-3)}.fr-prog{display:flex;flex-wrap:wrap;align-items:center;gap:6px 16px;padding:8px 18px;border-top:1px solid var(--line-2)}.fr-prog:first-child{border-top:0}.fr-look{display:flex;align-items:baseline;gap:16px;flex:1;min-width:0;padding:4px 0;border:0;background:none;text-align:left;cursor:pointer;color:var(--ink-black,#17181a)}.fr-look b{flex:1;min-width:0;font:400 19px/1.25 var(--serif,Georgia,serif)}.fr-look i{font:13px var(--sans);font-style:normal;color:var(--ink-3);white-space:nowrap}.fr-prog .fr-facts{flex:1 1 100%;padding:2px 0 8px}.fr-prog.over .fr-look b{color:var(--ink-4)}.fr-flow .fr-t{margin:0 0 14px!important}.fr-flow .fr-sub2{margin:-8px 0 16px;font-size:14px;color:var(--ink-3)}
#fr-pane:has(.fr-flow)>.fr-t,#fr-pane:has(.fr-flow)>#fr-example{display:none}
.fr-src{display:flex;align-items:center;gap:12px;padding:11px 18px;border-top:1px solid var(--line-2);font-size:14px}.fr-src:first-child{border-top:0}
.fr-src b{flex:1;font-weight:500}.fr-src span{font-size:13px;color:var(--ink-3)}.fr-src.off b,.fr-src.wait b{color:var(--ink-4)}
.fr-src em{flex:none;width:16px;height:16px;border-radius:50%;box-shadow:inset 0 0 0 1.5px #bbb;box-sizing:border-box;display:grid;place-items:center;font:700 10px var(--sans);color:#fff}
.fr-src.done em{background:#171717;box-shadow:none}.fr-src.ask em{box-shadow:inset 0 0 0 1.5px #171717}
.fr-src.on em{box-shadow:none;border:2px solid #171717;border-right-color:transparent;animation:frsp .8s linear infinite}@keyframes frsp{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.fr-src.on em{animation:none}}
.fr-th{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;min-height:52px;padding:5px 18px;border-top:1px solid var(--line-2);font-size:14px;transition:background .3s}.fr-th:first-child{border-top:0}
.fr-th>b{flex:none;width:104px;font-weight:600}.fr-th>div{flex:1 1 200px;min-width:0}.fr-acts{display:flex;gap:6px;margin-left:auto}.fr-acts .fr-b{padding:5px 11px;white-space:nowrap}.fr-link{display:flex;gap:6px;flex:1 1 100%;padding:0 0 6px 146px}.fr-link input{flex:1;min-width:0;font:14px var(--sans);padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:#fff}@media(max-width:760px){.fr-link{padding-left:0}}.fr-fact{padding:9px 18px;border-top:1px solid var(--line-2);font-size:14px;line-height:1.45}.fr-fact:first-child{border-top:0}.fr-fact small{display:block;font-size:12px;color:var(--ink-4)}.fr-flow .fr-th-t{margin:2px 0 14px;font:600 16px var(--sans);text-transform:none;letter-spacing:0;color:var(--ink-black,#17181a)}.fr-say{margin:-6px 0 4px;font-size:14px;line-height:1.5}.fr-th>div>span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fr-th>div small{display:block;font-size:13px;color:var(--ink-3)}
.fr-th.wait>b,.fr-th.off>b{color:var(--ink-3);font-weight:500}.fr-th.found{background:#f3f3f3}.fr-th.found>div>span,.fr-th.kept>div>span{font-weight:600}.fr-th.ask>div small{color:var(--ink-black,#17181a)}
.fr-th em{flex:none;width:18px;height:18px;border-radius:50%;box-shadow:inset 0 0 0 1.5px #bbb;box-sizing:border-box;display:grid;place-items:center;font:700 11px var(--sans);color:#fff}.fr-th.found em,.fr-th.kept em{background:#171717;box-shadow:none}.fr-th.on em{box-shadow:none;border:2px solid #171717;border-right-color:transparent;animation:frsp .8s linear infinite}
.fr-flow .fr-thh{margin:14px 0 7px!important;font:600 13px var(--sans);color:var(--ink-3)}.fr-thd{position:sticky;bottom:var(--fr-foot,0px);display:flex;gap:8px;align-items:center;margin:0;padding:14px 0;background:#fff}.fr-thd span{font-size:13px;color:var(--ink-3)}
@media(prefers-reduced-motion:reduce){.fr-th.on em{animation:none}}
.fr-quiet{margin:0 0 14px;font-size:12.5px;line-height:1.5;color:var(--ink-4)}
.fr-mq{padding:11px 18px 12px;border-top:1px solid var(--line-2);font-size:14px;line-height:1.45}.fr-mq:first-child{border-top:0}.fr-mq-top{display:flex;gap:10px;align-items:flex-start}.fr-mq-top>div{flex:1;min-width:0}.fr-mq small{display:block;font-size:12px;color:var(--ink-4)}.fr-mq span.a{display:block;overflow-wrap:anywhere}.fr-mq.gap span.a{color:var(--ink-4)}.fr-mq .src{margin:2px 0 0;font-size:12px;color:var(--ink-4);overflow-wrap:anywhere}.fr-mq .fr-b{padding:4px 11px;font-size:12px;border-radius:99px;white-space:nowrap}
.fr-check{display:inline-block;margin-left:6px;padding:0 8px;border-radius:99px;box-shadow:inset 0 0 0 1px #171717;font:600 11px var(--sans);font-style:normal;color:#171717}
.fr-mq.now{background:#f1f1f1;box-shadow:inset 3px 0 0 #171717;padding-bottom:14px}.fr-mq.now .q{margin:8px 0 0;font:400 19px/1.3 var(--serif,Georgia,serif)}.fr-mq.now .h{margin:2px 0 8px;font-size:12.5px;color:var(--ink-3)}.fr-mq form{display:flex;flex-wrap:wrap;gap:8px}.fr-mq input{flex:1 1 220px;min-width:0;font:14px var(--sans);padding:7px 10px;border:1px solid var(--line);border-radius:8px;background:#fff}.fr-mq:not(.now) form{margin-top:8px}
.fr-ready{margin:0 0 14px;padding:14px 18px;border:1px solid #171717;border-radius:14px}.fr-ready p{margin:0 0 10px;font-size:15px}
.fr-flow .fr-list .fr-line b{font-size:18px}.fr-flow .fr-none b{color:var(--ink-3)}
</style>`);

  const parisDay = d => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  function deadline(p) {
    const s = String(p.deadline || "");
    if (!s) return `<span>${esc(p.deadline_note || "Rolling")}</span>`;
    const at = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00Z` : s);
    if (isNaN(at)) return esc(s);
    const day = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(at);
    const n = Math.round((Date.parse(s.slice(0, 10)) - Date.parse(parisDay(new Date()))) / 86400000);
    return `${esc(day)}<small>${n < 0 ? "Closed" : n === 0 ? "Today" : n === 1 ? "Tomorrow" : `In ${n} days`}</small>`;
  }

  function programs(r) {
    const rows = r.programs || [];
    if (!rows.length) return `<p class="mempty">No programs yet.</p>`;
    const opts = cur => (r.statuses || Object.keys(STATUS)).map(s => `<option value="${esc(s)}"${s === cur ? " selected" : ""}>${esc(STATUS[s] || s)}</option>`).join("");
    return `<table class="fr-t2"><thead><tr><th>Program</th><th>Money and terms</th><th>Status</th><th>Deadline (Paris)</th></tr></thead><tbody>${rows.map(p => `<tr data-fr="${esc(p.id)}">
      <td><div class="fr-name">${link(p.url, p.name || p.id)}</div>${FIT[p.fit] ? `<span class="fr-fit ${esc(p.fit)}">${esc(FIT[p.fit])}</span>` : ""}</td>
      <td>${esc(p.money || "")}${p.note ? `<small style="display:block;color:var(--ink-4)">${esc(p.note)}</small>` : ""}${/^(\/|https?:\/\/)/.test(String(p.form_url || "")) ? `<small style="display:block"><a href="${esc(p.form_url)}" target="_blank" rel="noopener noreferrer">Open the form</a></small>` : ""}</td>
      <td><select data-fr-status aria-label="Status">${opts(p.status)}</select></td>
      <td class="fr-dl">${deadline(p)}</td></tr>`).join("")}</tbody></table>
      <p class="fr-foot">Sorted by priority, then deadline. A status you pick is saved at once.</p>`;
  }

  // ---------------------------------------------------------------- the real programs

  const FACTS = [["terms", "You get"], ["period", "How long"], ["eligibility", "Who can apply"]];
  const MORE = [["stage", "Stage"], ["deadline_note", "About the deadline"], ["industry", "Field"], ["requirements", "What they want"]];
  const HONEST = "Aide writes the answers here, on its own practice form. It has not filled the real form of any of these programs yet. Claude reads your project to write them. Nothing is submitted.";
  // open: details and answers that are unfolded; edit: the answer being changed; busy: a press Aide has not answered yet
  const REAL = { side: "", drawn: "", open: {}, edit: null, busy: null, error: null, seen: "", timer: 0 };
  const day = iso => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${String(iso).slice(0, 10)}T12:00:00Z`));
  const setKey = (p, s) => `${p.id}|${s.project?.cwd || ""}|${s.product || ""}`;
  const ON = new Set(["which", "product", "reading", "ask", "check"]);
  const jobOn = r => !!r.job && ON.has(r.job.phase);

  /** A line's own words: when, and how far the user is */
  const short = p => !p.deadline ? (/^rolling/i.test(p.deadline_note || "") ? "Any time" : "No date yet") : p.passed ? "Closed" : new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(`${p.deadline}T12:00:00Z`));
  function when(p) {
    if (!p.deadline) return `<span class="fr-when">${/^rolling/i.test(p.deadline_note || "") ? "Rolling, no fixed deadline" : "Deadline: Not published"}</span>`;
    if (p.passed) return `<span class="fr-when over">Deadline passed: ${esc(day(p.deadline))}</span>`;
    return `<span class="fr-when">Deadline: ${esc(day(p.deadline))} \u00b7 ${p.days === 0 ? "today" : p.days === 1 ? "tomorrow" : `in ${p.days} days`}</span>`;
  }
  const fact = (p, k, label, text = p[k]) => `<div><dt>${esc(label)}</dt><dd${text ? "" : ' class="none"'}>${esc(text || "Not published")}${p.sources[k] ? ` <a href="${esc(p.sources[k])}" target="_blank" rel="noopener noreferrer" title="${esc(p.sources[k])}">source</a>` : ""}</dd></div>`;
  const signIn = p => p.sign_in_note || (p.sign_in === true ? "Needs a sign-in." : p.sign_in === false ? "No sign-in." : "Not checked");

  /** What Aide is doing for this program now, and what it needs from the user */
  function panel(r, p) {
    const j = r.job;
    if (REAL.busy?.id === p.id) return `<div class="fr-job" role="status"><p>${REAL.busy.late ? "Aide is not answering. Open Aide, then press again." : "Asking Aide\u2026"}</p></div>`;
    if (!j || j.program !== p.id || j.phase === "done" || j.phase === "undone") return "";
    if (j.phase === "failed" && document.body.classList.contains("first-bar")) return ""; // Aide's bar says it, with the ways on
    const stop = `<button type="button" class="fr-b text" data-do="stop">Stop</button>`, say = `<p><b>Aide:</b> ${esc(j.say)}</p>`;
    let body = "";
    if (j.phase === "failed") body = "";
    else if (j.phase === "which") body = `<div class="fr-act">${(j.projects || []).map(x => `<button type="button" class="fr-b" data-do="project" data-cwd="${esc(x.cwd)}">${esc(x.name)} <small>${esc(x.detail || "")}</small></button>`).join("")}<button type="button" class="fr-b" data-do="none">None of these</button>${stop}</div>${(j.projects || []).some(x => !String(x.cwd).startsWith("told|")) ? `<p class="fr-found">Your projects are from your Claude Code chats on this Mac.</p>` : ""}`;
    else if (j.phase === "ask" && j.ask || j.phase === "product") {
      const id = j.phase === "product" ? "product" : j.ask?.id || "";
      body = `${j.phase === "product" ? `<div class="fr-act" style="margin-bottom:8px">${(j.products || []).map(x => `<button type="button" class="fr-b" data-do="answer" data-id="product" data-text="${esc(x.name)}">${esc(x.name)}</button>`).join("")}</div>` : ""}
        <form data-answer="${esc(id)}"><input name="text" data-keep="ask-${esc(id)}" aria-label="${esc(j.ask?.question || "Your answer")}" placeholder="${document.body.classList.contains("no-mic") ? "Type it here" : "Say it, or type it here"}" autocomplete="off"><button class="fr-b main">Save</button>
        ${j.phase === "ask" ? `<button type="button" class="fr-b" data-do="answer" data-id="${esc(id)}" data-text="skip">Skip</button>` : ""}${stop}</form>`;
    } else if (j.phase === "check" && j.checking) {
      const w = j.checking.state === "working" ? " disabled" : "";
      body = `<div class="fr-act"><button type="button" class="fr-b main" data-do="keep"${w}>Keep it</button><button type="button" class="fr-b" data-do="shorter" data-id="${esc(j.checking.id)}"${w}>${w ? "Making it shorter\u2026" : "Make it shorter"}</button>${stop}</div>`;
    } else body = `<div class="fr-act">${stop}</div>`;
    return `<div class="fr-job" role="status">${say}${body}</div>`;
  }

  const size = (text, most) => most?.words ? `${String(text).split(/\s+/).filter(Boolean).length} of ${most.words} words` : `${String(text).length} of ${most?.characters || 0} characters`;
  const whence = a => / and you said it is right$/.test(a.source || "") ? `From ${esc(a.source.replace(/,? and you said it is right$/, "").replace(/,$/, ""))}, and you said it is right.` : a.state === "said" || /^you /.test(a.source || "") ? `You said this${/on (\d{4}-\d\d-\d\d)$/.test(a.source) ? ` on ${esc(day(a.source.slice(-10)))}` : ""}.` : a.source ? `From ${esc(a.source === "git" ? "the project's version history" : a.source)}: \u201c${esc(a.quote)}\u201d` : "";
  /** Where an answer comes from, in two or three words beside its name. The words it rests on open on a press */
  const from = a => !a.answer ? "" : ` <i>\u00b7 ${a.state === "said" || /^you /.test(a.source || "") ? "you said it" : `from ${esc(a.source === "git" ? "the version history" : a.source || "your project")}`}</i>`;
  /** One answer: a line. A press opens where it comes from; Copy is always there */
  function answerRow(p, s, a, busy) {
    const key = `${setKey(p, s)}|${a.id}`, data = `data-set="${esc(setKey(p, s))}" data-id="${esc(a.id)}"`, editing = REAL.edit === key, on = !!REAL.open[`q-${key}`] || editing;
    return `<div class="fr-one${on ? " on" : ""}${a.answer ? "" : " gap"}" data-answer-row="${esc(a.id)}"><div class="fr-one-top"><button type="button" class="fr-open" data-toggle="q-${esc(key)}" aria-expanded="${on}"><small>${esc(a.label)}${from(a)}${a.check ? ` <em class="fr-check">Please check</em>` : ""}</small><span>${esc(a.answer || "Still blank")}</span>${!on && String(a.answer).length > 48 ? `<em class="fr-more">Show all</em>` : ""}</button>
      ${a.answer ? `<button type="button" class="fr-b" data-copy ${data}>Copy</button>` : ""}</div>
      ${on ? `<p class="src">${a.answer ? `${whence(a)} ${esc(size(a.answer, a.most))}.` : `${a.skipped ? "You skipped this one." : "I found nothing I can show you a source for."} Still missing: ${esc(a.missing)}.`}${editing ? "" : ` <button type="button" class="fr-hon" data-edit ${data}${busy ? " disabled" : ""}>${a.answer ? "Change it" : "Add it"}</button>`}</p>` : ""}
      ${editing ? `<form data-fill ${data}><input name="text" data-keep="fill-${esc(key)}" value="${esc(a.answer)}" aria-label="${esc(a.label)}" autocomplete="off"><button class="fr-b main">Save</button><button type="button" class="fr-b text" data-noedit>Cancel</button></form>` : ""}</div>`;
  }
  function answerSet(r, p, s) {
    const busy = jobOn(r), ids = new Set(p.questions.map(q => q.id)), used = new Set(s.answers.map(a => a.asks)), first = l => [...l.filter(a => a.answer), ...l.filter(a => !a.answer)], mine = first(s.answers.filter(a => ids.has(a.asks))), rest = first(s.answers.filter(a => !ids.has(a.asks)));
    const also = p.questions.filter(q => !used.has(q.id)), rows = l => l.map(a => answerRow(p, s, a, busy)).join("");
    return `<div class="fr-set" data-set-of="${esc(p.id)}"><h4>Answers for this form${s.product ? ` \u00b7 for ${esc(s.product)}` : ""}</h4>
      ${rows(mine)}${mine.length ? `<h4>Also on my practice form</h4>` : ""}${rows(rest)}
      ${also.length ? `<h4>It also asks, and I have no answer yet</h4>${also.map(q => `<div class="fr-one"><p class="src" style="margin:8px 0">${esc(q.question)}</p></div>`).join("")}` : ""}</div>`;
  }
  /** The form while Aide fills it: the same lines; the open question is lit */
  function draft(j) {
    const real = ["opening", "signin", "filling", "ready", "sent"].includes(j.phase); // then the lines are the boxes of the program's form
    const all = j.form || [], list = j.phase === "done" ? [...all.filter(a => a.answer), ...all.filter(a => !a.answer)] : all, at = j.phase === "ask" ? j.ask?.id : j.phase === "check" ? j.check : "";
    if (!list.length) return "";
    const n = list.filter(a => a.answer).length, you = list.filter(a => !a.answer && a.state === "ask").length, b = list.length - n - you;
    if (j.phase === "reading" && !n) return `<div class="fr-set" id="fr-draft"><h4>${list.length} answers to fill</h4>${list.map(a => `<div class="fr-one gap"><p class="src" style="margin:9px 0">${esc(a.label)}</p></div>`).join("")}</div>`;
    return `<div class="fr-set" id="fr-draft"><h4>${j.told && j.phase === "ask" ? "First, two things from you" : real ? `${n} of ${list.length} boxes filled${you ? ` \u00b7 ${you} for you` : ""}${b ? ` \u00b7 ${b === 1 ? "1 stays blank" : `${b} stay blank`}` : ""}` : "Answers for this form"}</h4>${list.map(a => { const k = `w-${a.id}`, on = !!REAL.open[k] || a.id === at && !!a.answer;
      return `<div class="fr-one${on ? " on" : ""}${a.id === at ? " now" : ""}${a.answer ? "" : " gap"}" data-answer-row="${esc(a.id)}"><button type="button" class="fr-open" style="width:100%" data-toggle="${esc(k)}" aria-expanded="${on}"><small>${esc(a.label)}${from(a)}</small><span>${esc(a.answer || (a.state === "working" ? "\u2026" : a.id === at ? "Only you know this" : a.state === "ask" ? "For you, soon" : j.told ? "Not yet" : "Stays blank for now"))}</span></button>${on && a.answer ? `<p class="src">${whence(a)}</p>` : ""}</div>`; }).join("")}</div>`;
  }

  /** Just practice: a form for no program. It has the same side panel, for as long as Aide is on it */
  const PRACTICE = "practice", FORMS = new Set([...ON, "done"]);
  const practice = r => r.job && !r.job.program && FORMS.has(r.job.phase) ? { id: PRACTICE, name: "Practice form", sets: [] } : null;
  function practiceDrawer(r, p) {
    const still = REAL.drawn === p.id, j = r.job; REAL.drawn = p.id;
    return `<aside class="wb-side fr-drawer${still ? " still" : ""}" id="fr-drawer" data-real="${PRACTICE}" aria-label="${p.name}"><header><b>${p.name}</b><button class="btn sm" type="button" data-shut>Close</button></header>
      <div class="fr-sub" style="margin-bottom:24px"><span>For no program, to try it out</span></div>
      ${panel(r, { id: j.program })}
      ${draft(j)}<p class="fr-foot">Nothing is sent to a program. ${j.played ? "Sample answers, from a stand-in for Claude Code." : ""}</p></aside>`;
  }
  /** Sent, or past that: no button that would start the same application again */
  const GONE = new Set(["submitted", "waiting", "rejected"]);
  const SENT = `<span class="fr-sent">Already sent. Change the status to apply again.</span>`;
  const startLabel = p => p.passed ? "Prepare anyway" : p.status === "practiced" ? "Practice again" : "Start application";
  /** A program in the list: its name, when, and how far the user is. The rest is in the side panel */
  function line(r, p) {
    const s = p.sets[0], far = GONE.has(p.status) || p.status === "practiced" ? STATUS[p.status] : s ? "Answers ready" : p.status === "shortlisted" ? "" : STATUS[p.status] || p.status;
    return `<button type="button" class="fr-line${REAL.side === p.id ? " on" : ""}${p.passed ? " over" : ""}" data-real="${esc(p.id)}" data-side="${esc(p.id)}" aria-expanded="${REAL.side === p.id}"><b>${esc(p.name)}</b><span>${esc(far)}</span><i>${esc(short(p))}</i></button>`;
  }
  function drawer(r, p) {
    const s = p.sets[0], on = jobOn(r), mine = on && r.job.program === p.id, asking = REAL.busy?.id === p.id, det = REAL.open[`d-${p.id}`], about = !s && !mine && !asking || det, form = p.form_url || p.url;
    const opts = (r.statuses || Object.keys(STATUS)).map(x => `<option value="${esc(x)}"${x === p.status ? " selected" : ""}>${esc(STATUS[x] || x)}</option>`).join("");
    const still = REAL.drawn === p.id; REAL.drawn = p.id; // it slides in once, not at every new word
    return `<aside class="wb-side fr-drawer${still ? " still" : ""}" id="fr-drawer" data-real="${esc(p.id)}" aria-label="${esc(p.name)}"><header><b>${esc(p.name)}</b><button class="btn sm" type="button" data-shut>Close</button></header>
      <div class="fr-sub">${when(p)}<select data-real-status aria-label="Status of ${esc(p.name)}">${opts}</select></div>
      ${about ? `<dl class="fr-facts">${FACTS.map(([k, l]) => fact(p, k, l)).join("")}${det ? fact(p, "sign_in", "Sign-in", signIn(p)) + MORE.map(([k, l]) => fact(p, k, l)).join("") : ""}</dl>` : ""}
      ${panel(r, p)}
      <div class="fr-act">${GONE.has(p.status) && !mine ? SENT : r.job?.flow && r.job.form?.length && !on ? (asking ? "" : `<button type="button" class="fr-b${p.passed || p.status === "practiced" ? "" : " main"}" data-do="program" data-id="${esc(p.id)}">${startLabel(p)}</button>`) : mine || asking ? "" : `<button type="button" class="fr-b${s ? "" : " main"}" data-prepare${on || REAL.busy && !REAL.busy.late ? " disabled" : ""}>${s ? "Prepare again" : "Prepare my answers"}</button>`}
        ${form && s && !mine ? `<a class="fr-b" data-official href="${esc(form)}" target="_blank" rel="noopener noreferrer" title="${esc(form)}">${p.form_url ? "Open the official form" : "Open the official page"}</a>` : ""}
        <button type="button" class="fr-b text" data-toggle="d-${esc(p.id)}" aria-expanded="${!!det}">${det ? "Less about it" : about ? "More" : "About the program"}</button>
        ${s && !on && !GONE.has(p.status) ? `<button type="button" class="fr-b text" data-prepare="other">Use another project</button>` : ""}</div>
      ${REAL.error?.id === p.id ? `<p class="fr-err" role="alert">${esc(REAL.error.text)}</p>` : ""}
      ${mine ? draft(r.job) : p.sets.map(x => answerSet(r, p, x)).join("")}
      ${s || mine && (r.job.form || []).some(a => a.answer) ? `<p class="fr-foot">You copy these into the real form yourself. ${s?.played || r.job?.played ? "Sample answers, from a stand-in for Claude Code." : ""}</p>` : ""}</aside>`;
  }
  /** Apply from the three starts, in the page itself: the project, what is read for it, the answers, and the program last. Aide's
   *  card asks; what can be clicked is here too. */
  /** What most programs ask of a founder, before any form: found, checked by the user, or shown by them. It is on
   *  Application material, where it stays as the user's own profile. */
  const THINGS = { things: ["Your things for every form", "It also reads this project's files and your Claude Code chats. Claude reads the text Aide finds."], finding: ["Looking for your things", "Only where you said yes. Claude reads the text Aide finds. Your files stay where they are."], latest: ["Are these your latest?", "Press Not this one if there is a newer one."], missing: ["Only these are missing", "Choose the file or type a link, or go on without. Claude reads the text of your CV and deck."], "ready-things": ["Your things are ready", "Aide keeps where they are, and uses them for the next form too."] };
  const HINT = { cv: "Your background", portfolio: "What you have made", linkedin: "Your own profile page", github: "Your code and releases", cofounder: "Who builds it with you", deck: "The company in a few pages", demo: "The product at work" };
  const inThings = j => !!j?.flow && !!THINGS[j.phase];
  const PRESS = { choose: "Choose file", open: "Open my profile", connect: "Connect", solo: "It's just me", skip: "Skip", undo: "Undo" };
  const LINK = { linkedin: "linkedin.com/in/your-name", github: "github.com/your-name", cofounder: "Names, or their LinkedIn links", demo: "Or paste a video link", portfolio: "Or paste a web address" };
  const press1 = (id, text, label, main, more = "") => `<button type="button" class="fr-b${main ? " main" : ""}" data-do="things" data-id="${id}" data-text="${text}"${more}>${label}</button>`;
  const linkForm = (t, cwd = "") => `<form class="fr-link" data-link="${esc(t.id)}" data-cwd="${esc(cwd)}"><input name="text" data-keep="link-${esc(t.id)}" aria-label="${esc(t.name)}" placeholder="${esc(LINK[t.id] || "Type it here")}" autocomplete="off"><button class="fr-b">Save</button></form>`;
  const group = (head, rows) => `<h3 class="fr-thh">${head}</h3><div class="fr-list">${rows}</div>`;
  const thRow = (t, state, say, act, more = "") => `<div class="fr-th ${esc(state)}" data-thing="${esc(t.id)}"><em aria-hidden="true">${["found", "kept"].includes(state) ? "\u2713" : ""}</em><b>${esc(t.name)}</b><div>${say}</div><span class="fr-acts">${act}</span>${more}</div>`;
  const valueSay = (value, under) => `<span title="${esc(value)}">${esc(value)}</span><small>${esc(under.filter(Boolean).join(" \u00b7 "))}</small>`;
  /** Name, email and phone read from the CV: shown with Remove wherever the application is, so nobody is surprised */
  const CONTACT = ["name", "email", "phone"];
  const contacts = mine => (mine?.facts || []).filter(f => CONTACT.includes(f.id));
  function saved(mine) {
    const list = contacts(mine);
    return list.length ? `<div data-real="flow">${group("Also saved, for the forms", list.map(f => `<div class="fr-th kept" data-fact="${esc(f.id)}"><em aria-hidden="true">\u2713</em><b>${esc(f.label)}</b><div>${valueSay(f.answer, [`from ${FROM[f.from] || f.from}`])}</div><span class="fr-acts">${press1(`fact:${f.id}`, "remove", "Remove")}</span></div>`).join(""))}</div>` : "";
  }
  function things(j) {
    const [title, sub] = j.phase === "missing" && j.looked === false ? ["Show me what you have", "I did not look for anything. Choose a file or type a link, or go on without. Claude reads the text of your CV and deck."] : THINGS[j.phase], can = t => t.can || [];
    const row = t => {
      const say = t.value ? valueSay(t.value, [t.where, t.note]) : `<small>${esc(t.note || HINT[t.id])}</small>`;
      let act = "", more = "";
      if (j.phase === "latest" && t.state === "found") act = press1(t.id, "no", "Not this one");
      else if (j.phase === "finding" && t.state === "on" && can(t).includes("skip")) act = press1(t.id, "skip", "Skip");
      else if (t.state === "ask" && (j.phase === "missing" || j.phase === "latest" && can(t).includes("undo"))) {
        const no = can(t).includes("undo"), label = c => no && c === "choose" ? "Choose another" : PRESS[c];
        act = can(t).filter(c => PRESS[c] && !(no && c === "skip")).map((c, i) => press1(t.id, c, label(c), !i && !["skip", "undo"].includes(c))).join("");
        if (can(t).includes("link")) more = linkForm(t);
      }
      return thRow(t, t.state, say, act, more);
    };
    const part = (of, head) => group(head, (j.things || []).filter(t => t.of === of).map(row).join(""));
    // never "all" when one was turned down
    const found = (j.things || []).filter(t => t.state === "found").length, turned = (j.things || []).some(t => can(t).includes("undo"));
    const yes = !found ? "Go on" : turned ? "Yes, the rest" : found === 1 ? "Yes, it is" : "Yes, all latest";
    const low = { things: press1("all", "yes", "Yes, look for them", 1) + press1("all", "no", "I'll show you myself"), latest: press1("all", "latest", yes, 1), missing: press1("all", "skip", "Go on without them") }[j.phase];
    return `<section class="fr-flow" id="fr-things" data-real="flow"><h3 class="fr-th-t">${title}</h3>${j.phase === "things" ? "" : `<p class="fr-sub2">${sub}</p>`}${j.say && j.phase !== "latest" ? `<p class="fr-say" role="status"><b>Aide:</b> ${esc(j.say)}</p>` : ""}${j.phase === "things" ? `<p class="fr-quiet">${sub}</p>` : ""}${part("you", "About you")}${part("company", `About ${esc(j.project?.name || "the company")}`)}${saved(FR.last.r.mine)}${low ? `<div class="fr-thd">${low}</div>` : ""}</section>`;
  }
  const FROM = { cv: "your CV", linkedin: "your LinkedIn", deck: "your pitch deck" };
  const shortDay = iso => iso ? new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(`${iso}T12:00:00Z`)) : "";
  /** The user's own profile, once Aide has it: what each thing is, where it is, when it was found */
  function ownProfile(r) {
    const m = r.mine, j = r.job;
    const row = t => {
      const has = !!t.value, file = ["cv", "portfolio", "deck", "demo"].includes(t.id), editing = REAL.edit === `m-${t.id}`;
      const say = has ? valueSay(t.value, [t.where, t.gone ? "It is not where it was" : "", t.found ? `found ${shortDay(t.found)}` : ""]) : `<small>${esc(HINT[t.id])} \u00b7 not here</small>`;
      let act = "";
      {
        if (file) act += press1(t.id, "choose", has ? "Choose another" : "Choose file", false, ` data-cwd="${esc(m.cwd)}"`);
        if (!file || t.id === "demo" || t.id === "portfolio") act += `<button type="button" class="fr-b" data-change="${t.id}" aria-expanded="${editing}">${file ? "Link" : has ? "Change" : "Add"}</button>`;
        if (has) act += press1(t.id, "remove", "Remove", false, ` data-cwd="${esc(m.cwd)}"`);
      }
      return thRow(t, has && !t.gone ? "kept" : "off", say, act, editing ? linkForm(t, m.cwd) : "");
    };
    const part = (of, head) => group(head, m.materials.filter(t => t.of === of).map(row).join(""));
    return `<section class="fr-flow" id="fr-mine" data-real="flow"><p class="fr-sub2">Your things for every form. Aide keeps where each file is, not a copy. Claude reads their text to prepare answers.</p>${REAL.error?.id === "flow" ? `<p class="fr-err" role="alert">${esc(REAL.error.text)}</p>` : j?.say && REAL.said ? `<p class="fr-say" role="status"><b>Aide:</b> ${esc(j.say)}</p>` : ""}
      ${part("you", "About you")}${part("company", `About ${esc(m.project || "your project")}`)}${saved(m)}${group("Rules", m.rules.map(t => `<div class="fr-fact"><span>${esc(t)}</span></div>`).join(""))}</section>`;
  }
  // ---------------------------------------------------------------- the application material: one box for each common question

  /** While the job gets the material ready, the page is Application material and follows it */
  const MATERIAL_PHASES = new Set(["things", "finding", "latest", "missing", "ready-things", "allow", "connect", "product", "reading", "material", "material-ready"]);
  const inMaterial = j => !!j?.flow && (MATERIAL_PHASES.has(j.phase) || j.phase === "ask" && !!j.told);
  const confirmedSource = s => /, and you said it is right$/.test(s || "");
  const sourceSay = a => confirmedSource(a.source) ? `From ${esc(a.source.replace(/, and you said it is right$/, ""))}, and you said it is right` : a.state === "said" || /^you /.test(a.source || "") ? "You said this" : `From ${esc(a.source === "git" ? "the project's version history" : a.source)}: \u201c${esc(a.quote)}\u201d`;
  function materialBox(r, m) {
    const j = r.job, live = inMaterial(j) && j.project?.cwd === m.cwd, form = live ? j.form || [] : [];
    const where = `data-cwd="${esc(m.cwd)}" data-product="${esc(m.product)}"`;
    const button = (id, text, label, main) => `<button type="button" class="fr-b${main ? " main" : ""}" data-do="material" data-id="${esc(id)}" data-text="${esc(text)}" ${where}>${label}</button>`;
    const box = x => {
      const f = form.find(y => y.id === x.id), told = live && j.phase === "ask" && !!j.told, now = live && (j.phase === "material" || told) && j.ask?.id === x.id;
      // while the answers are read they come in one by one
      const a = live && j.phase === "reading" && f ? { ...x, answer: f.answer, source: f.source, quote: f.quote, state: f.state, check: f.check } : x;
      const key = `m-${m.cwd}-${x.id}`, editing = REAL.edit === key, check = a.check && a.answer;
      const text = a.answer ? esc(a.answer) : live && j.phase === "reading" ? "\u2026" : a.skipped ? "Skipped" : "Not answered yet";
      const input = (label, value) => `<input name="text" data-keep="mat-${esc(x.id)}" value="${esc(value)}" aria-label="${esc(label)}" placeholder="${document.body.classList.contains("no-mic") ? "Type it here" : "Say it, or type it here"}" autocomplete="off"><button class="fr-b main">Save</button>`;
      let low = "";
      if (now) low = `<p class="q">${esc(j.ask.check ? "Is this right?" : j.ask.question)}</p><p class="h">${esc(j.ask.help || x.help || "")}</p><form data-mat="${esc(x.id)}" ${where}>${input(x.question, "")}${j.ask.check ? button(x.id, "yes", "Yes, that's right") : ""}${button(x.id, "skip", "Skip")}${told ? "" : button(x.id, "skip the rest", "Skip the rest")}</form>`;
      else if (editing) low = `<form data-mat="${esc(x.id)}" ${where}>${input(x.question, a.answer)}<button type="button" class="fr-b text" data-noedit>Cancel</button></form>`;
      const act = now || editing || live && j.phase === "reading" ? "" : `${check ? button(x.id, "yes", "It's right") : ""} <button type="button" class="fr-b" data-edit data-set="m-${esc(m.cwd)}" data-id="${esc(x.id)}">${a.answer ? "Change" : "Add"}</button>`;
      return `<div class="fr-mq${now ? " now" : ""}${a.answer ? "" : " gap"}" data-mq="${esc(x.id)}"><div class="fr-mq-top"><div><small>${esc(x.label)}${check ? `<em class="fr-check">Please check</em>` : ""}</small><span class="a">${text}</span>${a.answer ? `<p class="src">${sourceSay(a)}</p>` : ""}</div><span class="fr-acts">${act}</span></div>${low}</div>`;
    };
    const common = m.items.filter(x => x.common), more = m.items.filter(x => !x.common), have = common.filter(x => x.answer).length;
    const ask = { allow: ["files", "Allow"], connect: ["github", "Sign in"] }[j?.phase];
    const sources = live && ["allow", "connect", "reading"].includes(j.phase) ? `<div class="fr-list" style="margin-bottom:12px">${(j.sources || []).map(s => `<div class="fr-src ${esc(s.state)}"><em aria-hidden="true">${s.state === "done" ? "\u2713" : ""}</em><b>${esc(s.name)}</b><span>${esc(s.note || "")}</span>${s.state === "ask" && ask && (s.id === "github" || s.id === "chats") ? `<button type="button" class="fr-b main" data-do="reach" data-id="${ask[0]}" data-text="yes">${ask[1]}</button>` : ""}</div>`).join("")}</div>` : "";
    const say = live && ["allow", "connect", "reading", "product"].includes(j.phase) || live && (j.phase === "material" || j.phase === "ask") ? `<p class="fr-say" role="status" style="margin:0 0 12px"><b>Aide:</b> ${esc(j.say)}</p>` : "";
    const product = live && j.phase === "product" ? `<div class="fr-act" style="margin:0 0 12px">${(j.products || []).map(x => `<button type="button" class="fr-b" data-do="answer" data-id="product" data-text="${esc(x.name)}">${esc(x.name)}</button>`).join("")}</div>` : "";
    // the two ways on are equal: nothing here pushes
    const ready = live && j.phase === "material-ready" ? `<div class="fr-ready" role="status"><p>${esc(j.say)}</p><div class="fr-act" style="margin:0"><button type="button" class="fr-b" data-do="answer" data-id="ready" data-text="choose">Choose a program</button><button type="button" class="fr-b" data-do="answer" data-id="ready" data-text="later">Later</button></div></div>` : "";
    return `<section class="fr-flow" id="fr-material" data-real="flow"><h3 class="fr-th-t">Your answers \u00b7 ${have} of ${common.length}${m.name && m.name !== "your project" ? ` \u00b7 ${esc(m.name)}` : ""}</h3>${say}${ready}${product}${sources}<div class="fr-list">${common.map(box).join("")}</div>${more.length ? group("Some forms also ask", more.map(box).join("")) : ""}</section>`;
  }
  /** The body of "Profile & rules": the step while it runs, then the user's own; the made-up example only until there is one */
  function profileBody(r) {
    if (inThings(r.job)) return things(r.job);
    if (r.material) return materialBox(r, r.material) + (r.mine && !inMaterial(r.job) ? ownProfile(r) : "") + (inMaterial(r.job) && r.mine ? saved(r.mine) : "");
    if (r.mine) return ownProfile(r);
    return `<div class="fr-rows" id="fr-profile">${(r.profile || []).map(x => `<div class="fr-row" data-id="${esc(x.id || "")}"><span>${esc(x.label)}</span>
          <div${x.empty ? ' class="fr-empty"' : ""}>${esc(x.value)}</div></div>`).join("")}
        ${(r.rules || []).map(t => `<div class="fr-row rule"><span>Rule</span><div>${esc(t)}</div></div>`).join("")}</div>`;
  }
  /** While Aide gets the things ready the page is Application material; when that is over, the programs again. Another
   *  script may send the page to the programs when a job begins, so this holds until the user picks a page themselves. */
  function move(r, at) {
    const j = r.job;
    if (inMaterial(j)) {
      REAL.moved = j.id;
      if (at !== "material" && REAL.stay !== j.id) { FR.tab = "profile"; svcGo("fundraising", "material"); return true; }
    } else if (j?.flow && REAL.moved === j.id && !["done", "failed", "undone"].includes(j.phase)) {
      REAL.moved = "";
      if (at === "material" && REAL.stay !== j.id) { svcGo("fundraising", "programs"); return true; }
    }
    return false;
  }
  const inFlow = r => !!r.job?.flow && !["done", "failed", "undone"].includes(r.job.phase);
  function flow(r) {
    const j = r.job, name = j.project?.name || "", pick = (title, sub, rows) => `<section class="fr-flow" data-real="flow"><h2 class="fr-t">${title}</h2>${sub ? `<p class="fr-sub2">${sub}</p>` : ""}<div class="fr-list">${rows}</div></section>`;
    if (j.phase === "which") return pick("Which project are you applying with?", "", (j.projects || []).map(x => `<button type="button" class="fr-line" data-do="project" data-cwd="${esc(x.cwd)}"><b>${esc(x.name)}</b><i>${esc(x.detail || "")}</i></button>`).join("") + `<button type="button" class="fr-line fr-none" data-do="none"><b>None of these</b><i>I'll tell you about it</i></button>`);
    if (inMaterial(j)) return `<section class="fr-flow" data-real="flow"><h2 class="fr-t">Getting your application material ready</h2><p class="fr-sub2">It is on Application material.</p><button type="button" class="fr-b main" data-to-material>Show it</button></section>`;
    // the programs only: the answers are on Application material
    if (j.phase === "program") return pick("Which program first?", `Your answers for ${esc(name)} are on Application material. You can use them for every program.`, r.real.programs.map(p => { const k = `v-${p.id}`, open = !!REAL.open[k]; return `<div class="fr-prog${p.passed ? " over" : ""}"><button type="button" class="fr-look" data-toggle="${esc(k)}" aria-expanded="${open}"><b>${esc(p.name)}</b><i>${esc(short(p))}</i></button>${GONE.has(p.status) ? `<span class="fr-sent">${esc(STATUS[p.status])}</span>` : `<button type="button" class="fr-b" data-do="program" data-id="${esc(p.id)}">${startLabel(p)}</button>`}${open ? `<dl class="fr-facts">${FACTS.map(([x, l]) => fact(p, x, l)).join("")}</dl>` : ""}</div>`; }).join(""));
    // this program's own form: its boxes once they are the real ones
    return `<section class="fr-flow" data-real="flow"><h2 class="fr-t">${esc(r.real.programs.find(p => p.id === j.program)?.name || name)}</h2><p class="fr-sub2">Aide has this form open in its own browser, for ${esc(name)}.</p>${j.real ? draft(j) : ""}</section>`;
  }
  function real(r) {
    const l = r.real;
    if (l && inFlow(r)) { REAL.drawn = ""; return flow(r); }
    if (!l) return "";
    if (l.problem) return `<p class="mempty">${l.problem === "missing" ? "The list of programs is not on this Mac." : "The list of programs can't be read right now."}</p>`;
    const p = REAL.side === PRACTICE ? practice(r) : l.programs.find(x => x.id === REAL.side), hon = REAL.open.hon; if (!p) REAL.drawn = "";
    return `<div class="fr-list">${l.programs.map(x => line(r, x)).join("")}</div>
      <p class="fr-foot"><button type="button" class="fr-hon" data-hon aria-expanded="${!!hon}">Nothing is sent to a program.</button>${hon ? ` ${HONEST}${l.checked ? ` The dates were checked on the official pages on ${esc(day(l.checked))}, and can change.` : ""}` : ""}</p>${!p ? "" : p.id === PRACTICE ? practiceDrawer(r, p) : drawer(r, p)}`;
  }

  /** The left menu says where the user is. An application that has begun is a place of its own until a program is to be picked:
   *  before that nothing on the page is about the programs. */
  function menu(box, r, view) {
    const nav = box.querySelector("#fr-side"); if (!nav) return;
    const own = view === "programs" && inFlow(r) && r.job.phase !== "program", old = nav.querySelector("#fr-now");
    if (own && !old) nav.querySelector("[data-view]").insertAdjacentHTML("beforebegin", '<button type="button" id="fr-now" class="on" aria-current="page">New application</button>');
    if (!own && old) old.remove();
    nav.querySelectorAll("[data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === view && !own));
  }
  const view = () => { const b = FR.last?.box; return b?.isConnected && ["fundraising/programs", "fundraising/material"].includes(b.dataset.view) ? b.querySelector("#fr-real, #fr-mat") : null; };
  /** How much of the page's foot a fixed bar covers */
  const covered = () => { const b = document.getElementById("first-bar"), x = b?.getClientRects().length ? b.getBoundingClientRect() : null; return x && x.height && x.left < innerWidth / 2 ? Math.max(0, innerHeight - x.top) : 0; };
  /** The row Aide is working on, or asks about, is never off the screen or under that bar */
  function inSight(el) {
    const low = covered(); el.style.setProperty("--fr-foot", `${low}px`);
    const q = el.querySelector("#fr-material .fr-mq.now");
    if (q) {
      if (REAL.row === `q|${q.dataset.mq}`) return;
      REAL.row = `q|${q.dataset.mq}`;
      q.scrollIntoView({ block: "center", behavior: "smooth" });
      // the box asked about takes the words that are typed
      if (!document.activeElement || document.activeElement === document.body) q.querySelector("input")?.focus({ preventScroll: true });
      return;
    }
    const row = el.querySelector("#fr-things .fr-th.on") || [...el.querySelectorAll("#fr-things .fr-th.ask")].find(x => x.querySelector(".fr-acts button"));
    const key = row ? `${row.dataset.thing}|${row.classList.contains("on")}` : "";
    if (!row || key === REAL.row) return;
    REAL.row = key;
    const x = row.getBoundingClientRect(), foot = el.querySelector(".fr-thd")?.offsetHeight || 0;
    if (x.top < 80 || x.bottom > innerHeight - low - foot - 8) row.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  /** Draws only the real part again. What the user is typing stays, with the cursor. */
  const seenNow = r => JSON.stringify([r.real, r.job, r.mine, r.kept, r.material]);
  function redraw() {
    const el = view();
    if (!el) return;
    if (REAL.down) { REAL.after = true; return; } // a button that is drawn anew between press and release would lose the press
    const typed = {}, at = document.activeElement, focus = el.contains(at) ? at.dataset.keep : "", sel = focus ? [at.selectionStart, at.selectionEnd] : null;
    el.querySelectorAll("[data-keep]").forEach(i => { typed[i.dataset.keep] = i.value; });
    const top = el.querySelector('#fr-drawer')?.scrollTop || 0, was = REAL.drawn;
    const mat = el.id === "fr-mat";
    el.innerHTML = mat ? profileBody(FR.last.r) : real(FR.last.r); menu(FR.last.box, FR.last.r, mat ? "material" : "programs");
    if (mat) heading(FR.last.box, FR.last.r);
    setTimeout(() => inSight(el), 0);
    const d = el.querySelector('#fr-drawer'); if (d && was === REAL.side) d.scrollTop = top;
    el.querySelectorAll("[data-keep]").forEach(i => {
      if (i.dataset.keep in typed) i.value = typed[i.dataset.keep];
      if (i.dataset.keep === focus) { i.focus(); i.setSelectionRange(...sel); }
    });
  }
  /** The side panel is where Aide works: it opens with the program the job is for */
  function follow(j, was) {
    if (j?.flow && !["done", "failed"].includes(j.phase)) {
      REAL.side = ""; const at = j.phase === "ask" && j.ask ? j.ask.id : j.phase;
      if (at !== REAL.at) { REAL.at = at; setTimeout(() => { const x = document.querySelector(".fr-flow .fr-one.now"); x ? x.scrollIntoView({ block: "center", behavior: "smooth" }) : ["which", "program", "allow", "connect", "things", "latest", "missing"].includes(j.phase) && scrollTo(0, 0); }, 60); }
      return;
    }
    if (j?.flow) { REAL.side = ""; return; } // its form was in Aide's browser: no panel opens here
    if (j?.program && j.phase && (j.id !== was?.id || j.program !== was?.program)) REAL.side = j.program;
    if (j && !j.program && ON.has(j.phase) && !(was?.id === j.id && !was.program && ON.has(was.phase))) REAL.side = PRACTICE;
    const el = j?.phase === "ask" ? j.ask?.id : j?.phase === "check" ? j.check : "";
    if (el && el !== REAL.at) setTimeout(() => { const d = document.querySelector("#fr-drawer"), x = d?.querySelector(".fr-one.now"); if (x) d.scrollTop = Math.max(0, x.offsetTop - (d.querySelector('.fr-job')?.offsetHeight || 0) - 60); }, 0);
    if (j?.phase === 'ask' && !j.ask) setTimeout(() => { const d = document.querySelector('#fr-drawer'); if (d) d.scrollTop = 0; }, 0);
    if (j?.phase === 'done' && was?.phase !== 'done') setTimeout(() => { const d = document.querySelector('#fr-drawer'), x = d?.querySelector('.fr-set'); if (x) d.scrollTop = Math.max(0, x.offsetTop - 12); }, 0);
    REAL.at = el;
  }
  async function look() {
    clearTimeout(REAL.timer);
    if (!view()) return;
    try {
      const r = await api("/api/fundraising/state"), now = seenNow(r);
      if (REAL.busy && (r.job?.at || "") !== REAL.busy.was) {
        // Aide answered: the form it started, or words when there is nothing to start
        if (!r.job?.phase && r.job?.say) REAL.error = { id: REAL.busy.id, text: r.job.say };
        REAL.busy = null; REAL.seen = "";
      } else if (REAL.busy && !REAL.busy.late && Date.now() - REAL.busy.at > 6000) { REAL.busy.late = true; REAL.seen = ""; }
      if (now !== REAL.seen) {
        const was = FR.last.r.job, j = r.job;
        FR.last.r = r;
        const mat = view()?.id === "fr-mat";
        if (move(r, mat ? "material" : "programs")) { REAL.seen = ""; return; } // the other page draws itself and looks on
        if (mat) { if (j?.phase !== was?.phase && ["things", "latest", "missing", "reading", "material-ready"].includes(j?.phase)) scrollTo(0, 0); } else follow(j, was);
        redraw(); REAL.seen = now;
      }
    } catch (_) { /* the server is starting again: the next look tries once more */ }
    REAL.timer = setTimeout(look, document.body.classList.contains("first-bar") ? 300 : REAL.busy || jobOn(FR.last.r) ? 500 : 3000);
  }
  async function press(id, body) {
    REAL.error = null; REAL.said = body.do === "things" && !inThings(FR.last.r.job); // Aide's answer to a change on the saved rows is shown there
    REAL.busy = { id, was: FR.last.r.job?.at || "", at: Date.now() };
    if (body.do !== "prepare") REAL.busy.id = ""; // only the first press shows "Asking Aide": later the form itself does
    redraw();
    try { await api("/api/fundraising/press", { method: "POST", body }); }
    catch (e) {
      let text = String(e.message || e);
      try { text = JSON.parse(text).error || text; } catch (_) {}
      REAL.busy = null; REAL.error = { id, text: text.slice(0, 200) }; redraw();
    }
    look();
  }
  const up = () => setTimeout(() => { REAL.down = false; if (REAL.after) { REAL.after = false; redraw(); } }, 0);
  addEventListener("pointerup", up, true); addEventListener("pointercancel", up, true); addEventListener("blur", up);
  function wire(el) {
    el.addEventListener("pointerdown", () => { REAL.down = true; });
    const rowOf = t => t.closest("[data-real]")?.dataset.real, prog = id => FR.last.r.real.programs.find(p => p.id === id);
    const setOf = (p, key) => p.sets.find(s => setKey(p, s) === key);
    el.onclick = async e => {
      const b = e.target.closest("button");
      if (!b || b.type === "submit") return;
      if ("hon" in b.dataset) { REAL.open.hon = !REAL.open.hon; return redraw(); }
      if ("side" in b.dataset) { REAL.side = REAL.side === b.dataset.side ? "" : b.dataset.side; return redraw(); }
      if ("shut" in b.dataset) { REAL.side = ""; return redraw(); }
      const id = rowOf(b); if (!id) return;
      const p = id === "flow" ? null : prog(id), x = b.dataset;
      if ("toMaterial" in x) { REAL.stay = ""; FR.tab = "profile"; return svcGo("fundraising", "material"); }
      if ("change" in x) { REAL.edit = REAL.edit === `m-${x.change}` ? null : `m-${x.change}`; redraw(); el.querySelector(".fr-link input")?.focus(); return; }
      if ("prepare" in x) return press(id, { do: "prepare", id, ...(x.prepare === "other" ? { cwd: "" } : {}) });
      if (x.toggle) { REAL.open[x.toggle] = !REAL.open[x.toggle]; return redraw(); }
      if (x.do) return press(id, { do: x.do, ...(x.id ? { id: x.id } : {}), ...(x.cwd ? { cwd: x.cwd } : {}), ...(x.text ? { text: x.text } : {}), ...(x.product ? { product: x.product } : {}) });
      if ("edit" in x) { const mat = x.set.startsWith("m-"); REAL.edit = mat ? `${x.set}-${x.id}` : `${x.set}|${x.id}`; redraw(); const i = el.querySelector(mat ? `[data-mq="${x.id}"] input` : "[data-fill] input"); i?.focus(); i?.select(); return; }
      if ("noedit" in x) { REAL.edit = null; return redraw(); }
      if ("copy" in x) {
        const a = setOf(p, x.set)?.answers.find(a => a.id === x.id);
        try { await navigator.clipboard.writeText(a.answer); b.textContent = "Copied"; } catch (_) { b.textContent = "Could not copy"; }
        setTimeout(() => { if (b.isConnected) b.textContent = "Copy"; }, 1600);
      }
    };
    el.onsubmit = e => {
      e.preventDefault();
      const f = e.target, id = rowOf(f), text = f.elements.text.value.trim();
      if (!text) return f.elements.text.focus();
      if (f.dataset.mat) { REAL.edit = null; f.elements.text.value = ""; return press(id, { do: "material", id: f.dataset.mat, text, cwd: f.dataset.cwd, product: f.dataset.product }); }
      if (f.dataset.link) { REAL.edit = null; f.elements.text.value = ""; return press(id, { do: "things", id: f.dataset.link, text, ...(f.dataset.cwd ? { cwd: f.dataset.cwd } : {}) }); }
      if (f.dataset.answer) return press(id, { do: "answer", id: f.dataset.answer, text });
      const s = setOf(prog(id), f.dataset.set), a = s.answers.find(a => a.id === f.dataset.id), m = a.most || {}, words = text.split(/\s+/).length;
      if (m.words && words > m.words || text.length > m.characters) { REAL.error = { id, text: `That is ${size(text, m)}. Make it shorter, then save.` }; return redraw(); }
      REAL.edit = null;
      press(id, { do: "fill", program: id, cwd: s.project.cwd, product: s.product || "", id: a.id, text });
    };
    el.onchange = async e => {
      if (!("realStatus" in e.target.dataset)) return;
      const p = prog(rowOf(e.target));
      try { await api("/api/fundraising/status", { method: "POST", body: { id: p.id, status: e.target.value } }); p.status = e.target.value; }
      catch (_) { REAL.error = { id: p.id, text: "Could not save the status." }; redraw(); }
    };
  }

  function shortlist(r) {
    const rows = r.shortlist || [];
    if (!rows.length) return `<p class="mempty">No investors here yet.</p>`;
    return `<table class="fr-t2"><thead><tr><th>Investor</th><th>Check size</th><th>Stage</th><th>Note</th></tr></thead><tbody>${rows.map(i => `<tr>
      <td class="fr-name">${esc(i.name || i.id)}</td><td>${esc(i.check || "")}</td><td>${esc(i.stage || "")}</td><td>${esc(i.note || "")}</td></tr>`).join("")}</tbody></table>`;
  }

  const own = r => !!r.mine || !!r.material || inThings(r.job) || !!r.kept?.length || !!r.job?.form?.some(a => a.answer);
  /** The answers really kept: those prepared for forms, what the user told Aide, and what was read in their documents */
  function answersOf(r) {
    if (!own(r)) return r.answers || [];
    const out = [], seen = new Set();
    const add = (q, a, from) => { const k = String(a || "").trim().toLowerCase(); if (k && !seen.has(k)) { seen.add(k); out.push({ q, a, from }); } };
    const whose = (source, state) => state === "said" || /^you /.test(source || "") ? "You said this" : `From ${source === "git" ? "the version history" : source || "your project"}`;
    for (const x of r.mine?.answers || []) add(x.q, x.a, `You said this${x.about ? ` \u00b7 ${x.about}` : ""}`);
    for (const x of r.kept || []) add(x.q, x.a, `${whose(x.source, x.state)}${x.check ? " \u00b7 Please check" : ""}`);
    for (const x of r.job?.form || []) add(x.label, x.answer, whose(x.source, x.state));
    for (const f of r.mine?.facts || []) if (!CONTACT.includes(f.id)) add(f.label, f.answer, `From ${FROM[f.from] || f.from}: \u201c${f.quote}\u201d`);
    return out;
  }
  function heading(box, r) {
    const chip = box.querySelector("#fr-pane > .fr-t .fr-ex"); if (chip && own(r)) chip.remove();
    const n = box.querySelector("#fr-tab-answers i"); if (n) n.textContent = answersOf(r).length;
  }
  function material(r) {
    const list = answersOf(r), mineNow = own(r);
    const body = FR.tab === "answers"
      ? `<div class="fr-rows" id="fr-answers">${list.map(a => `<div class="fr-row fr-qa"><p class="q">${esc(a.q)}</p><p class="a">${esc(a.a)}</p>
          <p class="m">${mineNow ? esc(a.from) : `Confirmed${a.program ? " · " + esc(a.program) : ""}`}</p></div>`).join("") || `<p class="mempty">No answers kept yet.</p>`}</div>
        <p class="fr-foot">${mineNow ? "Everything Aide keeps to fill the next form, with where each answer came from." : "Confirmed means you approved it. Aide reuses these answers."}</p>`
      : `<div id="fr-mat">${profileBody(r)}</div>`;
    return `<h2 class="fr-t">Application material${r.example && !mineNow ? ' <span class="fr-ex">example</span>' : ""}</h2>
      <div class="fr-tabs" role="tablist"><button type="button" role="tab" id="fr-tab-profile" aria-selected="${FR.tab === "profile"}" class="${FR.tab === "profile" ? "on" : ""}" data-frtab="profile">Profile &amp; rules</button>
      <button type="button" role="tab" id="fr-tab-answers" aria-selected="${FR.tab === "answers"}" class="${FR.tab === "answers" ? "on" : ""}" data-frtab="answers">Answers<i>${list.length}</i></button></div>${body}`;
  }

  // first run (?embed=1): Aide's line reaches "Let's try this one" about 3.2 s after this page opens, and then the first row lights up
  let hot = false, hotTimer = 0;
  function light(view) {
    if (view !== "skills") { clearTimeout(hotTimer); hotTimer = 0; hot = false; return; }
    if (typeof EMBED === "undefined" || !EMBED || hot || hotTimer) return;
    hotTimer = setTimeout(() => { hotTimer = 0; hot = true; document.querySelector("#fr-skill-0")?.classList.add("hot"); }, 3200);
  }
  function skills() {
    return `<h2 class="fr-t">Skills</h2>
      <div class="fr-rows" id="fr-skills">${SKILLS.map(([say, does, role], i) => `<div class="fr-row fr-sk${!i && hot ? " hot" : ""}" id="fr-skill-${i}"><div><b>\u201c${esc(say)}\u201d</b><br>${esc(does)}</div><em>${esc(role)}</em></div>`).join("")}</div>
      <p class="fr-foot">Say or type one of these to Aide. The role on the right does it.</p>`;
  }

  function draw(box, v, r) {
    const view = v.id, there = view === "programs" && FR.last?.v.id === view && box.querySelector("#fr-real");
    const onMat = view === "material" && FR.tab === "profile" && FR.last?.v.id === view && box.querySelector("#fr-mat");
    // the page is only read again (Command Center does so now and then): what the user types, and where they are, stays
    if (there && JSON.stringify(FR.last.r.programs) === JSON.stringify(r.programs)) {
      const was = FR.last.r.job; FR.last = { box, v, r };
      const now = seenNow(r);
      if (now !== REAL.seen) { follow(r.job, was); redraw(); REAL.seen = now; }
      return;
    }
    if (onMat) { // what is being typed stays
      FR.last = { box, v, r };
      const now = seenNow(r);
      if (now !== REAL.seen) { redraw(); REAL.seen = now; }
      return;
    }
    FR.last = { box, v, r };
    if (!(typeof EMBED !== "undefined" && EMBED) && (view === "programs" || view === "material")) setTimeout(() => move(r, view), 0);
    const title = { programs: "Startup programs", shortlist: "Investors" }[view];
    const chip = r.example ? ' <span class="fr-ex">example</span>' : "", embed = typeof EMBED !== "undefined" && EMBED;
    const inner = view === "programs" ? (embed ? `<h2 class="fr-t">${title}</h2><div class="fr-list" id="fr-collected">${(r.real?.programs || []).map(p => line(r, p)).join("")}</div>` : `<h2 class="fr-t">${title}</h2><section id="fr-real">${real(r)}</section>
        <details id="fr-example"><summary class="fr-foot" style="cursor:pointer">${r.example ? "The made-up example from the welcome" : "Your own list"}</summary><div style="margin-top:12px">${programs(r)}</div></details>`)
      : view === "shortlist" ? `<h2 class="fr-t">${title}${r.example ? ' <span class="fr-ex">example</span>' : ""}</h2>${shortlist(r)}` : view === "skills" ? skills() : view === "agents" ? agentsPage(AGENTS) : material(r);
    light(view);
    box.innerHTML = `<div class="fr"><nav id="fr-side" aria-label="Program Apply"><div class="fr-h">Program Apply</div>${VIEWS.map(([k, n]) =>
      `<button type="button" data-view="${k}" class="${k === view ? "on" : ""}">${n}<span class="n">${k === "agents" ? AGENTS.length : ""}</span></button>`).join("")}</nav><div id="fr-pane">${inner}</div></div>`;
    const part = box.querySelector("#fr-real, #fr-mat");
    if (part) { if (part.id === "fr-real") follow(r.job && jobOn(r) ? r.job : null, null); redraw(); wire(part); REAL.seen = seenNow(r); clearTimeout(REAL.timer); REAL.timer = setTimeout(look, 500); }
    box.querySelectorAll("#fr-side [data-view]").forEach(b => b.onclick = () => { REAL.stay = FR.last.r.job?.id; svcGo("fundraising", b.dataset.view); });
    box.querySelectorAll("[data-frtab]").forEach(b => b.onclick = () => { FR.tab = b.dataset.frtab; draw(box, v, FR.last.r); svcHash(); });
    box.querySelectorAll("[data-fr-status]").forEach(sel => sel.onchange = async () => {
      const p = (r.programs || []).find(x => x.id === sel.closest("tr").dataset.fr), was = p.status;
      try {
        await api("/api/fundraising/status", { method: "POST", body: { id: p.id, status: sel.value } });
        p.status = sel.value;
      } catch (e) {
        sel.value = was;
        alert("Could not save the status. " + String(e.message || e).slice(0, 200));
      }
    });
    window.dispatchEvent(new CustomEvent("fr-view", { detail: { view, tab: view === "material" ? FR.tab : "" } }));
  }

  addEventListener("keydown", e => { if (e.key === "Escape" && REAL.side && view()) { REAL.side = ""; redraw(); } });
  window.frOpen = id => { REAL.side = id || ""; redraw(); };
  window.frHash = () => "/" + FR.tab;
  window.frSetTab = t => { FR.tab = t === "answers" ? "answers" : "profile"; };
  if (typeof SVC_RENDER === "object") SVC_RENDER.fundraising = draw;
})();
