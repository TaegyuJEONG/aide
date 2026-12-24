// Program Apply (built-in example project, id "fundraising"): Programs, Shortlist, Application material, Skills. Drawn by SVC_RENDER.fundraising in app.html,
// fed by GET /api/fundraising/state (cc/fundraising.py). Open at #svc=fundraising/programs, /shortlist, /skills, /material/profile
// or /material/answers. Stable ids: #fr-side (buttons with data-view), #fr-pane, #fr-tab-profile, #fr-tab-answers.
// After each draw the page fires window event "fr-view" with detail {view, tab} (tab only for material).
(() => {
  const TZ = "Europe/Paris";
  const FR = { tab: "profile", last: null };
  const STATUS = { shortlisted: "Shortlisted", preparing: "Preparing", submitted: "Submitted", waiting: "Waiting", rejected: "Rejected" };
  const FIT = { eligible: "Eligible", maybe: "Check fit" };
  const VIEWS = [["programs", "Programs"], ["shortlist", "Shortlist"], ["material", "Application material"], ["skills", "Skills"]];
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
.fr-ex{font:600 11px var(--sans);background:#fff4e5;color:#8a5300;border-radius:6px;padding:2px 8px}
.fr-t2{border-collapse:separate;border-spacing:0;font-size:13px;line-height:1.45;width:100%;background:#fff;border:1px solid var(--line);border-radius:10px;overflow:hidden}
.fr-t2 th{background:#eef1f4;font-size:12px;font-weight:600;text-align:left;padding:8px 10px;border-bottom:1px solid var(--line-2);white-space:nowrap}
.fr-t2 td{padding:8px 10px;border-bottom:1px solid var(--line-2);vertical-align:top}
.fr-t2 tr:last-child td{border-bottom:0}
.fr-name{font-weight:600}
.fr-fit{display:inline-block;margin-top:2px;font-size:11px;padding:1px 7px;border-radius:9px;background:#e6f4ea;color:#1e6b34}
.fr-fit.maybe{background:#fff4dc;color:#8a5a00}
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
.fr-row .fr-empty{color:#8a5300}
.fr-row.rule{background:#fafafb;border-radius:0 0 12px 12px}
.fr-qa{display:block}
.fr-qa p{margin:0}
.fr-qa .q{font-weight:600;font-size:12.5px;color:var(--ink-3)}
.fr-qa .a{font-size:14px;margin:2px 0}
.fr-qa .m{font-size:12px;color:var(--ink-4)}
.fr-sk{padding:12px 14px;transition:background .4s}
.fr-sk.hot{background:#fff3cf}
.fr-sk b{font-size:15px;color:var(--ink-black,#17181a)}
.fr-sk em{margin-left:auto;font-style:normal;color:var(--ink-4);font-size:12px;flex:none}
.fr-foot{margin:10px 2px 0;font-size:12px;color:var(--ink-4)}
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

  function shortlist(r) {
    const rows = r.shortlist || [];
    if (!rows.length) return `<p class="mempty">No investors on the shortlist yet.</p>`;
    return `<table class="fr-t2"><thead><tr><th>Investor</th><th>Check size</th><th>Stage</th><th>Note</th></tr></thead><tbody>${rows.map(i => `<tr>
      <td class="fr-name">${esc(i.name || i.id)}</td><td>${esc(i.check || "")}</td><td>${esc(i.stage || "")}</td><td>${esc(i.note || "")}</td></tr>`).join("")}</tbody></table>`;
  }

  function material(r) {
    const n = (r.answers || []).length;
    const body = FR.tab === "answers"
      ? `<div class="fr-rows" id="fr-answers">${(r.answers || []).map(a => `<div class="fr-row fr-qa"><p class="q">${esc(a.q)}</p><p class="a">${esc(a.a)}</p>
          <p class="m">Confirmed${a.program ? " · " + esc(a.program) : ""}</p></div>`).join("") || `<p class="mempty">No confirmed answers yet.</p>`}</div>
        <p class="fr-foot">Confirmed means you approved it. Aide reuses these answers.</p>`
      : `<div class="fr-rows" id="fr-profile">${(r.profile || []).map(x => `<div class="fr-row" data-id="${esc(x.id || "")}"><span>${esc(x.label)}</span>
          <div${x.empty ? ' class="fr-empty"' : ""}>${esc(x.value)}</div></div>`).join("")}
        ${(r.rules || []).map(t => `<div class="fr-row rule"><span>Rule</span><div>${esc(t)}</div></div>`).join("")}</div>`;
    return `<h2 class="fr-t">Application material${r.example ? ' <span class="fr-ex">example</span>' : ""}</h2>
      <div class="fr-tabs" role="tablist"><button type="button" role="tab" id="fr-tab-profile" aria-selected="${FR.tab === "profile"}" class="${FR.tab === "profile" ? "on" : ""}" data-frtab="profile">Profile &amp; rules</button>
      <button type="button" role="tab" id="fr-tab-answers" aria-selected="${FR.tab === "answers"}" class="${FR.tab === "answers" ? "on" : ""}" data-frtab="answers">Answers<i>${n}</i></button></div>${body}`;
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
      <p class="fr-foot">Hold the right Command key and say one of these. The role on the right does it.</p>`;
  }

  function draw(box, v, r) {
    FR.last = { box, v, r };
    const view = v.id;
    const title = { programs: "Programs", shortlist: "Shortlist" }[view];
    const inner = view === "programs" ? `<h2 class="fr-t">${title}${r.example ? ' <span class="fr-ex">example</span>' : ""}</h2>${programs(r)}`
      : view === "shortlist" ? `<h2 class="fr-t">${title}${r.example ? ' <span class="fr-ex">example</span>' : ""}</h2>${shortlist(r)}` : view === "skills" ? skills() : material(r);
    light(view);
    box.innerHTML = `<div class="fr"><nav id="fr-side" aria-label="Program Apply"><div class="fr-h">Program Apply</div>${VIEWS.map(([k, n]) =>
      `<button type="button" data-view="${k}" class="${k === view ? "on" : ""}">${n}</button>`).join("")}</nav><div id="fr-pane">${inner}</div></div>`;
    box.querySelectorAll("#fr-side [data-view]").forEach(b => b.onclick = () => svcGo("fundraising", b.dataset.view));
    box.querySelectorAll("[data-frtab]").forEach(b => b.onclick = () => { FR.tab = b.dataset.frtab; draw(box, v, r); svcHash(); });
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

  window.frHash = () => "/" + FR.tab;
  window.frSetTab = t => { FR.tab = t === "answers" ? "answers" : "profile"; };
  if (typeof SVC_RENDER === "object") SVC_RENDER.fundraising = draw;
})();
