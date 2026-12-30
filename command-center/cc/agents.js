// Settings › Agents, and the Agents tab of a project in Memory › Projects (cc/app.html vmProjectPage): one drawing for both.
// An agent shows only its own things: its job, what only it remembers, its folders and its tools with switches. What agents share
// is in the project's Memory tab and in "Rules every agent follows". Data and the switches: cc/agents.py. Memory lines and the
// job's text are edited by the memory page's own code (memClick, vmRcEdit). A switch only takes a tool away; Aide's safety rules
// are not on this page.
const AG = { data: null, project: "", pick: {}, busy: false, said: "" }; // pick: the agent last looked at in each project
try {
  const s = JSON.parse(localStorage.getItem("cc-agent") || "{}");
  AG.project = s.project || "";
  AG.pick = s.pick || (s.key ? { [s.project]: s.key } : {});
} catch (_) {}
const agT = (o, k = "") => o[(k ? k + "_" : "") + (lang === "en" ? "en" : "ko")] || "";
const agRoleOf = p => p.agents.find(a => a.key === AG.pick[p.name]) || p.agents[0];
const agNow = () => AG.data.projects.find(x => x.name === AG.project) || AG.data.projects[0];
/** the project's id in the memory page; a server from before this page gives none, so the name decides */
const agPid = p => p.pid || (((AIDE.lastMemory || {}).packs || []).find(x => x.name === p.name) || {}).id || "";
const agProjectOf = pid => ((AG.data || {}).projects || []).find(p => agPid(p) === pid);
const agMode = () => AG.data.switches || (AG.data.ready ? "on" : "restart");

async function agFetch() {
  const r = await fetch("/api/aide/agents");
  if (!r.ok) throw new Error(r.status);
  const d = await r.json();
  if (!Array.isArray(d.projects)) throw new Error("agents");
  AG.data = d;
}
async function agLoad() {
  try {
    await Promise.all([agFetch(), AIDE.lastMemory ? null : aGet("memory").then(m => { AIDE.lastMemory = m; }).catch(() => {})]);
    agDraw();
  } catch (_) {
    if (!AG.data) $("#ag").innerHTML = `<p class="ag-warn">${tr("에이전트를 읽지 못했어요. 새 화면이라 한 번 다시 켜야 할 수 있어요.", "Couldn't read the agents. This page is new and may need one restart.")}</p>`;
  }
}

// A line of an agent's own text: an English one that quotes a few Korean words has no translation, so it is shown as it is with
// the quoted words as [Korean]; a Korean one is put into English on screen by aide-lang.js.
const agLine = l => (lang === "en" && (l.match(/[\uac00-\ud7a3]/g) || []).length < l.length * 0.2 ? l.replace(/\[?[\uac00-\ud7a3]+(?:[ ,?!]+[\uac00-\ud7a3]+)*\]?/g, "[Korean]") : l);
const agNo = () => `<p class="ag-ln ag-no">${tr("아직 없어요.", "Nothing yet.")}</p>`;
const agHead = (title, side = "") => `<div class="ag-hd"><h4>${esc(title)}</h4>${side}</div>`;

function agTool(t, a, mode) {
  const words = `<b>${esc(agT(t))}</b><span>${esc(agT(t, "does"))}</span>`;
  if (mode === "none") return `<div class="ag-ln"><span class="ag-l">${words}</span></div>`;
  const name = id => { const x = a.tools.find(y => y.id === id); return x && x.on ? agT(x) : ""; };
  const via = t.on ? [] : t.via.map(name).filter(Boolean);
  const note = t.on ? "" : [agT(t, "without"), via.length ? tr(`${via.join(", ")}이(가) 켜져 있어서 비슷한 일을 할 수 있어요.`, `It may still do something like this with ${via.join(" or ")}, which ${via.length > 1 ? "are" : "is"} on.`) : ""].filter(Boolean).join(" ");
  return `<label class="ag-ln ag-tool${t.on ? "" : " off"}"><span class="ag-l">${words}${note ? `<em>${esc(note)}</em>` : ""}</span>
    <span class="ag-sw"><input type="checkbox" role="switch" data-ag-tool="${esc(t.id)}" aria-label="${esc(agT(t))}" ${t.on ? "checked" : ""} ${mode === "on" && !AG.data.broken ? "" : "disabled"}><i></i></span></label>`;
}
function agTools(a) {
  const mode = agMode(), on = a.tools.filter(t => t.on).length;
  const count = mode === "none" ? "" : AG.said || tr(`${a.tools.length}개 중 ${on}개 켜짐`, `${on} of ${a.tools.length} on`);
  return agHead(tr("도구", "Tools"), `<small role="status">${esc(count)}</small>`) + a.tools.map(t => agTool(t, a, mode)).join("");
}
/** its job: the first sentences; the box for editing gets the whole text (vmRcEdit). No whole text (an older server), no editing. */
function agJob(pid, a) {
  const edit = pid && a.card != null && a.edit !== false ? `<button type="button" data-vm-rc aria-label="${esc(tr(`${a.role}의 맡은 일 고치기`, `Edit ${a.role}'s job`))}">${tr("고치기", "Edit")}</button>` : "";
  return `<div class="vm-rc" data-rc-pack="${esc(pid)}" data-rc-role="${esc(a.role)}">${agHead(tr("맡은 일", "Its job"), edit)}
    <p class="ag-ln" data-card="${esc(a.card || "")}">${a.does ? mwTx(a.does, a.does_en) : tr("아직 없어요.", "Nothing yet.")}</p></div>`;
}
/** the lines only this agent remembers; i is the place a line is saved under */
function agOwn(pid, role) {
  const pack = ((AIDE.lastMemory || {}).packs || []).find(x => x.id === pid);
  if (!pack) return "";
  const to = memTargets(AIDE.lastMemory).filter(t => t.v !== pid + "|" + role);
  return agHead(tr(`${role}만 기억하는 것`, `What only ${role} remembers`))
    + (pack.memories.map((m, i) => [m, i]).filter(([m]) => m.role === role).map(([m, i]) => memLine(pid, m, i, to, mwTx(m.text, m.text_en))).join("") || agNo());
}
function agBox(p) {
  const a = agRoleOf(p), mode = agMode(), pid = agPid(p);
  const lacks = (a.lacks || []).length ? `<p class="ag-foot">${esc(a.role + tr("에게 없는 도구: ", " doesn't have: ") + a.lacks.map(x => agT(x)).join(", "))}.</p>` : "";
  const warn = mode === "none" ? "" : AG.data.broken ? `<p class="ag-warn" role="alert">${tr("스위치를 저장한 파일을 읽지 못했어요. 고칠 때까지 에이전트는 도구를 쓰지 않아요. 에이드에게 고쳐 달라고 하세요.", "Aide couldn't read the saved switches. Agents use no tools until this is fixed. Ask Aide to fix it.")}</p>`
    : mode === "on" ? "" : `<p class="ag-warn">${tr("에이드를 한 번 다시 켜면 스위치를 쓸 수 있어요.", "The switches work after Aide restarts once.")}</p>`;
  const folders = (a.folders || []).map(f => `<p class="ag-ln" title="${esc(f.path)}">${esc(agT(f, "name"))}</p>`).join("");
  return `${warn}<div class="ag-box"><div class="ag-grid">
    <div class="ag-pick" role="group" aria-label="${esc(tr(`${p.name}의 에이전트`, `Agents in ${p.name}`))}">${p.agents.map(x => `<button type="button" data-ag-key="${esc(x.key)}" aria-pressed="${x === a}"><img src="/hat/${esc(x.hat)}.png" alt="" data-hat="${esc(x.hat)}"><span class="ag-r ${esc(x.hat)}">${esc(x.role)}</span></button>`).join("")}</div>
    <div class="ag-one">${agJob(pid, a)}${agOwn(pid, a.role)}${folders ? agHead(tr("일하는 폴더", "Folders it works in")) + folders : ""}${a.tools.length ? `<div data-ag-tools>${agTools(a)}</div>` : ""}</div></div></div>
  ${lacks}
  <p class="ag-foot">${mode === "none" ? tr("보내기, 제출, 결제, 다시 켜기는 막혀 있어요.", "Sending, submitting, paying and restarting stay blocked.") : tr("스위치를 켜도 보내기, 제출, 결제, 다시 켜기는 여전히 막혀 있어요.", "Sending, submitting, paying and restarting stay blocked, whatever is on.")}</p>`;
}
const agNone = () => `<p class="ag-foot">${tr("아직 에이전트가 없어요.", "No agents yet.")}</p>`;
/** the Agents tab of a project's panel; agDraw keeps it in step with the page */
const agPanel = pid => { const p = agProjectOf(pid); return p ? `<div class="ag" data-ag-in="${esc(pid)}">${agBox(p)}</div>` : agNone(); };

/** Put new content in, with the keyboard where it was. */
function agPut(box, html) {
  const at = document.activeElement, was = at && box.contains(at) ? at.dataset : null;
  box.innerHTML = html;
  if (was) for (const [k, attr] of [["agTool", "data-ag-tool"], ["agKey", "data-ag-key"], ["agProject", "data-ag-project"]])
    if (was[k] !== undefined) box.querySelector(`[${attr}="${CSS.escape(was[k])}"]`)?.focus({ preventScroll: true });
}
const agPanels = () => [...document.querySelectorAll("#vm-panel [data-ag-in]")].map(el => [el, agProjectOf(el.dataset.agIn)]).filter(([, p]) => p);
function agDraw() {
  if (!AG.data) return;
  const p = agNow();
  agPut($("#ag"), !p ? agNone() : `<div class="ag-proj" role="group" aria-label="${tr("프로젝트", "Project")}">${AG.data.projects.map(x => `<button type="button" data-ag-project="${esc(x.name)}" aria-pressed="${x === p}">${esc(x.name)}</button>`).join("")}</div>${agBox(p)}`);
  for (const [el, q] of agPanels()) agPut(el, agBox(q));
}
/** After a switch only the tools are drawn again: a text being edited beside them stays. */
function agDrawTools() {
  for (const [el, p] of [[$("#ag"), agNow()], ...agPanels()]) { const box = el.querySelector("[data-ag-tools]"); if (box && p) agPut(box, agTools(agRoleOf(p))); }
}

function agClick(e) {
  const pr = e.target.closest("[data-ag-project]"), k = e.target.closest("[data-ag-key]");
  if (!pr && !k) return false;
  AG.said = "";
  if (pr) AG.project = pr.dataset.agProject;
  else { const p = AG.data.projects.find(x => x.agents.some(a => a.key === k.dataset.agKey)); if (p) AG.pick[p.name] = k.dataset.agKey; }
  try { localStorage.setItem("cc-agent", JSON.stringify({ project: AG.project, pick: AG.pick })); } catch (_) {}
  agDraw();
  return true;
}
async function agChange(e) {
  const b = e.target.closest("[data-ag-tool]");
  if (!b) return;
  if (AG.busy) { b.checked = !b.checked; return; }
  AG.busy = true; AG.said = "";
  const panel = b.closest("[data-ag-in]"), a = agRoleOf(panel ? agProjectOf(panel.dataset.agIn) : agNow()), was = AG.data.broken;
  try {
    const r = await fetch("/api/aide/agent-tool", { method: "POST", headers: { "Content-Type": "application/json", "X-CC-Press": "agent-tool" }, body: JSON.stringify({ key: a.key, tool: b.dataset.agTool, on: b.checked }) });
    if (!r.ok) throw 0;
    AG.data = await r.json();
  } catch (_) { AG.said = tr("저장하지 못했어요. 바뀐 것은 없어요.", "Couldn't save. Nothing changed."); }
  AG.busy = false;
  if (AG.data.broken !== was) agDraw(); else agDrawTools();
}

// The page. In the panel the same presses come through its own listener (cc/app.html vmPanel).
const agMemory = r => { AIDE.lastMemory = r; agDraw(); };
$("#ag").addEventListener("click", e => {
  if (agClick(e)) return;
  const rc = e.target.closest(".vm-rc");
  if (rc && e.target.closest("[data-vm-rc]")) return vmRcEdit(rc);
  if (rc && e.target.closest("[data-vm-rc-save]")) return vmRcSave(rc);
  if (rc && e.target.closest("[data-vm-rc-cancel]")) return agDraw();
  if (e.target.closest(".mcard")) memClick(e, agMemory);
});
$("#ag").addEventListener("change", e => { if (e.target.closest(".mcard")) memChange(e, agMemory); else agChange(e); });
new MutationObserver(() => agDraw()).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
if ($("#v-aide .apane[data-a=agents]").classList.contains("on")) agLoad(); // the page opened here before this file was read
