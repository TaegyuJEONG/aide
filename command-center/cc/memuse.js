/* The two views of Aide › Memory: Saved = the memory map (app.html), Usage = what takes out and what leaves behind at which moment.
   The text is a single set in cc/memuse.json: the rows of Usage, 'Used by' in Saved, and 'Used by' in the side panel all come from there.
   Loaded after the big script in app.html (uses tr, esc, $, vmOpen, vmShow, VM, aPost, AIDE as they are). */
// So that a refresh keeps you where you were looking: the view, collapsed groups, opened cell and shortcut, and side panel are stored in the address
const muFrom = k => { const m = location.hash.match(new RegExp(`[&#]${k}=([^&]*)`)); try { return m ? decodeURIComponent(m[1]) : ""; } catch (_) { return ""; } };
const MU = { data: null };
function muRead() {
  Object.assign(MU, { view: muFrom("mu") === "use" ? "use" : "store", own: muFrom("own") === "1", cell: muFrom("cell"),
    sc: new Set(muFrom("sc").split(",").filter(Boolean)), vm: (() => { try { return JSON.parse(muFrom("vm") || "null"); } catch (_) { return null; } })() });
}
muRead();
function muHash() {
  let h = "";
  if (MU.view === "use") h += "&mu=use" + (MU.own ? "&own=1" : "") + (MU.cell ? `&cell=${encodeURIComponent(MU.cell)}` : "") + (MU.sc.size ? `&sc=${[...MU.sc].map(encodeURIComponent).join(",")}` : "");
  if (MU.vm) h += `&vm=${encodeURIComponent(JSON.stringify(MU.vm))}`;
  return h;
}
const muKeepUrl = () => { if (typeof svcHash === "function") svcHash(); };

const muName = k => tr(...(MU.data.places[k] || [k, k]));
const muMoment = id => MU.data.moments.find(m => m.id === id);
const muMatch = (k, at) => k === at || k.startsWith(at + "/");

// Moments that take out or leave behind this memory (for a map card, including the cells under it)
function muMoments(at) {
  return MU.data.moments.filter(m => (m.rows || []).some(r => r.mem && muMatch(r.mem, at))
    || (m.shortcuts || []).some(s => s.steps.some(st => st.mem.some(k => muMatch(k, at))))).map(m => m.id);
}
const muShortName = { talk: ["대화", "You talk"], role: ["역할", "A role works"], quick: ["단축어", "A shortcut runs"], end: ["끝날 때", "Work ends"] };
function muWhereHtml(at) {
  const ms = muMoments(at);
  if (!ms.length) return "";
  return `<span class="mu-where"><small>${tr("쓰는 곳", "Used when")}</small>${ms.map(id =>
    `<button data-mu-where="${esc(at)}" data-mu-moment="${id}">${esc(tr(...muShortName[id]))}</button>`).join("")}</span>`;
}

// ----- Usage view: one table (rows = memories, columns = who and when), with the shortcut order below it -----
const muChip = k => k.startsWith("-") || (k === "me/taste" && !muHasSkills()) ? `<span class="mu-chip off">${esc(muName(k))}</span>`
  : `<button class="mu-chip" data-mu-open="${esc(k)}" title="${esc(tr("저장 보기에서 열기", "Open what is saved"))}">${esc(muName(k))}</button>`;
const muCols = [["talk", ["대화", "You talk"], ["에이드", "to Aide"]], ["role", ["역할", "A role works"], ["맡은 일", "on a job"]],
  ["quick", ["단축어", "A shortcut runs"], ["정해 둔 말", "set words"]], ["end", ["끝나면", "Work ends"], ["남는 것", "what is saved"]]];
/** no column for shortcuts when none is installed */
const muColsHere = () => muCols.filter(([col]) => (muMoment(col) || {}).rows || ((muMoment(col) || {}).shortcuts || []).length);
// The things that go in one cell: [{mark, text}]
function muCell(mem, col) {
  const m = muMoment(col);
  if (m.rows) return m.rows.filter(r => r.mem === mem).map(r => ({ mark: r.mark, text: tr(...r.text) }));
  return m.shortcuts.flatMap(s => s.steps.filter(st => st.mem.includes(mem)).map(st => ({ mark: st.write ? "write" : "pull", text: `${tr(...s.name)}: ${tr(...st.text)}` })));
}
/** the music list is on the Skills tab: with no such tab here, its name opens nothing and is plain text */
const muHasSkills = () => { const s = typeof svcOf === "function" && svcOf("aide"); return !!(s && s.views.some(v => v.id === "skills")); };
function muLine(mem) {
  const name = mem.startsWith("-") || (mem === "me/taste" && !muHasSkills()) ? `<span class="mu-name off">${esc(muName(mem))}</span>`
    : `<button class="mu-name" data-mu-open="${esc(mem)}" title="${esc(tr("저장 보기에서 열기", "Open what is saved"))}">${esc(muName(mem))}</button>`;
  const cells = muColsHere().map(([col, head]) => {
    const items = muCell(mem, col);
    if (!items.length) return `<span class="mu-cell no" data-col="${col}"><i class="mu-no"></i></span>`;
    const marks = [...new Set(items.map(x => x.mark))];
    const label = `${muName(mem)}, ${tr(...head)}: ${items.map(x => x.text).join(" / ")}`;
    return `<button class="mu-cell" data-col="${col}" data-mu-cell aria-expanded="false" title="${esc(items.map(x => x.text).join("\n"))}" aria-label="${esc(label)}">${marks.map(k => `<i class="mu-mark ${k}"></i>`).join("")}</button>`;
  }).join("");
  return `<div class="mu-line" data-mem="${esc(mem)}">${name}${cells}</div>`;
}
// Pressing a cell shows, under that row: one sentence on what it does, a few lines of what is actually in it now, and a button that goes to its place in the storage view (cc/mempeek.py).
// A person pressing it again folds it; the tour pressing it only keeps it open
const muMasked = () => { try { return localStorage.getItem("cc-aide-masked") === "1"; } catch (_) { return false; } };
const muMaskSync = () => document.body.classList.toggle("mu-masked", muMasked()); // masking for filming
function muDetail(cell, trusted) {
  const line = cell.closest(".mu-line"), col = cell.dataset.col, mem = line.dataset.mem, was = cell.getAttribute("aria-expanded") === "true";
  if (was && !trusted) return;
  document.querySelectorAll("#mu-use .mu-detail").forEach(x => x.remove());
  document.querySelectorAll("#mu-use [data-mu-cell]").forEach(x => x.setAttribute("aria-expanded", "false"));
  if (was) { MU.cell = ""; return muKeepUrl(); }
  cell.setAttribute("aria-expanded", "true");
  muMaskSync();
  const head = muCols.find(c => c[0] === col)[1];
  line.insertAdjacentHTML("afterend", `<div class="mu-detail"><b>${esc(muName(mem))} · ${esc(tr(...head))}</b>${muCell(mem, col)
    .map(x => `<p><i class="mu-mark ${x.mark}" title="${esc(tr(...MU.data.marks[x.mark]))}"></i>${esc(x.text)}</p>`).join("")}<div class="mu-peek"></div></div>`);
  MU.cell = `${mem}|${col}`;
  muKeepUrl();
  muPeek(line.nextElementSibling.querySelector(".mu-peek"), mem, col);
}
async function muPeek(box, mem, col) {
  const d = await vmGet("peek", mem, col).catch(() => null);
  if (!box.isConnected) return;
  if (!d || !d.groups) { box.innerHTML = `<p class="mu-none">${tr("내용을 불러오지 못했어요.", "Couldn't load it.")}</p>`; return; }
  const gos = [];
  box.innerHTML = d.groups.map(g => {
    const link = g.go ? `<button class="mu-go" data-mu-go="${gos.push(g.go) - 1}">${tr("저장에서 보기", "See it where it's kept")} →</button>` : "";
    return `<div class="mu-group-now">${g.head ? `<small>${esc(g.head)}</small>` : ""}${g.lines.length ? `<ul>${g.lines.map(t => `<li>${esc(t)}</li>`).join("")}</ul>`
      : g.head ? "" : `<small>${tr("아직 없어요.", "Nothing yet.")}</small>`}${g.more && g.lines.length ? `<em>${esc(tr(`그 밖에 ${g.more}개`, `${g.more} more`))}</em>` : ""}${link}</div>`;
  }).join("") || `<p class="mu-none">${mem.startsWith("-") ? tr("따로 저장해 두지 않는 것이에요.", "This is not kept.") : tr("아직 없어요.", "Nothing here yet.")}</p>`;
  box.muGos = gos;
}
// The exact place in the storage view: open the side panel down to that item and highlight the line that was shown
async function muGoPlace(go) {
  if (go.kind === "music") return muGoStore("me/taste");
  muShow("store");
  const card = $(`#vm-c-${go.kind}`);
  if (card) card.scrollIntoView({ block: "center" });
  if (!AIDE.lastMemory) AIDE.lastMemory = await aGet("memory").catch(() => null);
  vmOpen(go.kind, card && card.querySelector("[data-vm]"));
  go.steps.forEach(st => VM.stack.push({ kind: go.kind, ...st }));
  MU.find = go.find;
  if (go.kind === "me" && !go.find.length) MU.find = null;
  vmShow();
}
function muMarkFound() {
  const want = (MU.find || []).map(t => t.replace(/\s+/g, " ").trim()).filter(Boolean);
  const body = $("#vm-body");
  if (!want.length || !body || body.querySelector(".pending")) return;
  const hits = [...body.querySelectorAll(".mcard, .vm-row, .vm-md h1, .vm-md h2, .vm-md h3, .vm-md h4")]
    .filter(el => { const t = el.textContent.replace(/\s+/g, " "); return want.some(w => t.includes(w)); });
  if (!hits.length) return;
  MU.find = null;
  hits.forEach(el => el.classList.add("mu-found"));
  hits[0].scrollIntoView({ block: "center" });
}
function muShortcut(s) {
  const mems = [...new Set(s.steps.flatMap(x => x.mem))].filter(k => !k.startsWith("-"));
  return `<details class="mu-sc" data-sc="${esc(s.id)}"${MU.sc.has(s.id) ? " open" : ""}><summary><b>${esc(tr(...s.name))}</b><span>${esc(tr(...s.say))}</span><em>${mems.length ? esc(tr(`기억 ${mems.length}`, `uses ${mems.length}`)) : s.steps.some(x => x.mem.length) ? esc(tr("지도 밖", "nothing from here")) : esc(tr("기억 안 읽음", "uses none"))}</em></summary>
    <ol>${s.steps.map(st => `<li data-mem="${esc(st.mem.join(" "))}"><span>${esc(tr(...st.text))}</span>${st.mem.map(muChip).join("")}</li>`).join("")}</ol>
    ${s.note ? `<p>${esc(tr(...s.note))}</p>` : ""}</details>`;
}
function muUseHtml() {
  const d = MU.data;
  const legend = Object.entries(d.marks).map(([k, v]) => `<span><i class="mu-mark ${k}"></i>${esc(tr(...v))}</span>`).join("")
    + `<span><i class="mu-no"></i>${esc(tr("안 씀", "Not used"))}</span>`;
  const head = `<div class="mu-line mu-head"><span></span>${muColsHere().map(([col, name, who]) => `<span id="mu-${col}"><b>${esc(tr(...name))}</b><small>${esc(tr(...who))}</small></span>`).join("")}</div>`;
  const groups = d.table.map(g => {
    const lines = g.rows.filter(k => muColsHere().some(([col]) => muCell(k, col).length)).map(muLine).join("");
    if (!g.fold) return `<div class="mu-sec">${lines}</div>`; // no title row (2026-12-08): a darker line parts the groups
    return `<button class="mu-fold" data-mu-fold aria-expanded="${!!MU.own}">${esc(tr(...g.group))}<small>${MU.own ? tr("접기", "Close") : tr("펼치기", "Open")}</small></button><div class="mu-own"${MU.own ? "" : " hidden"}>${lines}</div>`;
  }).join("");
  const q = muMoment("quick");
  return `<h2 class="mw-t">${esc(tr("에이드가 기억을 쓰는 때", "When Aide uses its memory"))}</h2><p class="mu-lead">${esc(tr("줄마다 에이드가 기억하는 것 하나예요. 표시를 누르면 설명이 나와요.", "Each line is one thing Aide remembers. Press a mark to see what happens there."))}</p>
    <div class="mu-legend">${legend}</div><div class="mu-table" style="--mu-n:${muColsHere().length}">${head}${groups}</div>
    ${!q.shortcuts.length ? "" : `<section class="mu-box" id="mu-steps"><header><b>${esc(tr("단축어 순서", "Shortcut steps"))}</b><small>${esc(tr("누르면 펼쳐요", "Press to open"))}</small></header>${q.shortcuts.map(muShortcut).join("")}</section>`}`;
}
function muOwn(open) {
  MU.own = open;
  const b = $("#mu-use [data-mu-fold]");
  b.setAttribute("aria-expanded", open);
  b.querySelector("small").textContent = open ? tr("접기", "Close") : tr("펼치기", "Open");
  b.nextElementSibling.hidden = !open;
  muKeepUrl();
}

// ----- switching views -----
function muShow(view) {
  MU.view = view;
  const pane = $('.apane[data-a="memory"]');
  pane.classList.toggle("mu-on-use", view === "use");
  pane.querySelectorAll("[data-mu-view]").forEach(b => b.setAttribute("aria-selected", b.dataset.muView === view));
  $("#mu-use").hidden = view !== "use";
  if (view === "use" && MU.data) {
    const open = MU.cell;
    $("#mu-use").innerHTML = muUseHtml();
    const [mem, col] = open.split("|");
    const cell = col && $(`#mu-use .mu-line[data-mem="${CSS.escape(mem)}"] [data-mu-cell][data-col="${CSS.escape(col)}"]`);
    if (cell) muDetail(cell, false);
  } else if (typeof vmAfter === "function") vmAfter(); // the map's arrow is measured only while it shows
  muKeepUrl();
}
// Storage -> use: highlight that memory's row and that cell
function muGoUse(at, moment) {
  vmClose();
  muShow("use");
  const has = el => (el.dataset.mem || "").split(" ").some(k => k && muMatch(k, at));
  document.querySelectorAll("#mu-use .mu-line[data-mem], #mu-use li[data-mem]").forEach(el => el.classList.toggle("mu-hit", has(el)));
  const lines = [...document.querySelectorAll("#mu-use .mu-line.mu-hit")].filter(l => l.querySelector(`[data-col="${moment}"][data-mu-cell]`));
  lines.forEach(l => l.querySelector(`[data-col="${moment}"]`).classList.add("hit-col"));
  if (lines.some(l => l.closest(".mu-own"))) muOwn(true);
  if (moment === "quick") document.querySelectorAll("#mu-use li.mu-hit").forEach(li => (li.closest("details").open = true));
  scrollTo(0, 0);
  (lines[0] || $(`#mu-${moment}`)).scrollIntoView({ block: "nearest" });
}
// Use -> storage: open that cell's side panel in the map
function muGoStore(key) {
  if (key === "me/taste") { // The music list is in the shortcuts (Skills tab)
    svcGo("aide", "skills");
    return setTimeout(() => { if (!$("#a-music")) return; skOpen("music"); $("#sk-music").scrollIntoView({ block: "center" }); }, 300);
  }
  muShow("store");
  const [kind, pack, item] = key.split("/");
  const card = $(`#vm-c-${kind}`);
  if (card) card.scrollIntoView({ block: "center" });
  vmOpen(kind, card && card.querySelector("[data-vm]"));
  if (kind === "project" && item) {
    const pname = (((AIDE.lastMemory || {}).packs || []).find(p => p.id === pack));
    VM.stack.push({ kind, a: pack, b: "", title: pname ? packLabel(pname) : pack });
    VM.stack.push({ kind, a: pack, b: item, title: muName(key) });
    vmShow();
  }
}

// ----- 'Where it is used' on the 'Storage' cards and the side panel -----
function muDecorateMap() {
  if (!MU.data) return;
  document.querySelectorAll("#a-memory .vm-card").forEach(card => {
    const kind = card.id.replace("vm-c-", ""), who = card.querySelector(".vm-who");
    if (MU.data.unused[kind] || !who || who.querySelector(".mu-where")) return;
    const html = muWhereHtml(kind);
    if (html) who.innerHTML = html;
  });
  if (typeof vmAfter === "function") vmAfter();
}
function muDecoratePanel() {
  const body = $("#vm-body"), at = VM.stack[VM.stack.length - 1];
  if (!MU.data || !body || !at) return;
  const key = at.kind === "project" ? (at.b ? `project/${at.a}/${at.b.split(":")[0]}` : at.a ? "project/rules" : "project") : at.kind;
  if (at.kind !== "me" && !body.querySelector(":scope > .mu-top")) { // The 'Me' panel has only memory lines: where they are used is on the map's cards
    const html = muWhereHtml(key);
    if (html) body.insertAdjacentHTML("afterbegin", `<div class="mu-top">${html}</div>`);
  }
  if (at.kind === "project" && at.a && !at.b) {
    body.querySelectorAll(".vm-item").forEach(item => {
      const row = item.querySelector("[data-vm-go]"), meta = item.querySelector(".vm-meta");
      if (row && meta && !meta.querySelector(".mu-where")) meta.insertAdjacentHTML("afterbegin", muWhereHtml(`project/${row.dataset.a}/${row.dataset.b}`));
    });
  }
}

// ----- Dictation corrections (Memory › Added by Aide, side panel): one 'wrong words → right words' pair per line; add · edit · delete (cc/memuse.py replacement) -----
function muWordForm(x) {
  return `<form class="mu-add" data-mu-word="${esc(x ? x.from : "")}">
      <input name="from" required maxlength="40" value="${esc(x ? x.from : "")}" placeholder="${tr("틀린 말 (들린 대로)", "Wrong word (as heard)")}" aria-label="${tr("틀린 말", "Wrong word")}">
      <input name="to" required maxlength="40" value="${esc(x ? x.to : "")}" placeholder="${tr("바른 말", "Right word")}" aria-label="${tr("바른 말", "Right word")}">
      <button class="mini" type="submit">${x ? tr("저장", "Save") : tr("더하기", "Add")}</button><span class="mu-warn" role="alert"></span></form>`;
}
function muWordsHtml(r) {
  const rows = (r.replacements || []).map(x => {
    const keeps = [x.git ? tr("git 이야기에선 그대로", "left as is when talking about git") : "",
      (x.not || []).length ? tr(`${x.not.map(n => x.from + n).join("·")}은 그대로`, `${x.not.map(n => x.from + n).join(", ")} left as is`) : ""].filter(Boolean).join(" · ");
    return `<div class="mcard mline mu-word"><p class="mtext" translate="no">${esc(x.from)} <span class="mu-arrow">→</span> ${esc(x.to)}${keeps ? `<small>${esc(keeps)}</small>` : ""}</p>
      <details class="mline-more"><summary aria-label="${tr("고치기 또는 지우기", "Edit or delete")}">⋯</summary><div class="mline-in">${muWordForm(x)}<div class="mact"><button class="del" data-mu-del-word="${esc(x.from)}">${tr("지우기", "Delete")}</button></div></div></details></div>`;
  }).join("") || `<p class="mempty">${tr("아직 없어요.", "Nothing yet. When Aide keeps hearing a word wrong, add it below.")}</p>`;
  return `<p class="vm-note">${tr("에이드가 잘못 받아 적는 말과, 대신 적을 말이에요.", "Words Aide hears wrong, and how to write them instead.")}</p>${rows}
    <details class="mu-add"><summary>${tr("+ 한 줄 더하기", "+ Add a line")}</summary>${muWordForm()}</details>`;
}
async function muWordSend(replacement, warn) {
  const r = await aPost("memory", { replacement }).catch(() => ({ error: tr("저장하지 못했어요", "Couldn't save") }));
  if (r.error) { if (warn) warn.textContent = r.error; else alert(r.error); return; }
  aRenderMemory(r); // draws the open panel again too
}

// ----- My music: it is inside the 'Play music' skill. Phrase you say → name; add and delete -----
function muMusicHtml(r) {
  const tastes = (r.me || {}).tastes || [];
  const rows = tastes.map(t => `<span class="sk-pill mu-taste">${t.url ? `<a href="${esc(t.url)}" target="_blank" rel="noopener" title="${tr("유튜브에서 보기", "Open on YouTube")}"><b>${esc(t.name)}</b></a>`
    : `<b>${esc(t.name)}</b><small class="mu-warn">${tr("영상 주소 없음", "no video address")}</small>`}
    <button class="del" type="button" data-mu-del="${esc(t.name)}" aria-label="${esc(tr(`${t.name} 지우기`, `Delete ${t.name}`))}">×</button></span>`).join("");
  return `${tr("내 음악", "Your music")} ${rows}
    <details class="mu-add"><summary class="sk-pill">${tr("+ 더하기", "+ Add")}</summary><form data-mu-form>
      <input name="name" required maxlength="60" placeholder="${tr("이름 (예: Piano)", "Name (e.g. Piano)")}" aria-label="${tr("이름", "Name")}">
      <input name="url" required placeholder="${tr("유튜브 영상 주소", "YouTube video address")}" aria-label="${tr("유튜브 영상 주소", "YouTube video address")}">
      <input name="call" maxlength="80" placeholder="${tr("부르는 말 (예: 피아노), 없어도 돼요", "What you call it (optional)")}" aria-label="${tr("부르는 말", "What you call it")}">
      <button class="mini" type="submit">${tr("더하기", "Add")}</button><span class="mu-warn" role="alert"></span></form></details>`;
}
/** the saved music, and the words on the skill's row that name the first of it */
function muMusicDraw() {
  const box = $("#a-music");
  if (!box || !AIDE.lastMemory) return;
  box.innerHTML = muMusicHtml(AIDE.lastMemory);
  const f = ((AIDE.lastSkills || {}).fast || []).find(x => x.id === "music");
  if (f && f.card) $("#sk-music .sk-say").innerHTML = skSay(f);
}
async function muMusic() {
  AIDE.lastMemory = await aGet("memory").catch(() => AIDE.lastMemory);
  muMusicDraw();
}
async function muTasteSend(taste, warn) {
  const r = await aPost("memory", { taste }).catch(() => ({ error: tr("저장하지 못했어요", "Couldn't save") }));
  if (r.error) { if (warn) warn.textContent = r.error; else alert(r.error); return; }
  AIDE.lastMemory = r;
  muMusicDraw();
}
new MutationObserver(() => { if (AIDE.lastSkills) aRenderSkills(AIDE.lastSkills); })
  .observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
// A shortcut's 'material it reads' -> open that project's material in the storage view (the material stays where it is)
async function muReads(at) {
  const [pack, item] = at.split("/");
  svcGo("aide", "memory");
  muShow("store");
  if (!AIDE.lastMemory) AIDE.lastMemory = await aGet("memory").catch(() => null);
  const p = ((AIDE.lastMemory || {}).packs || []).find(x => x.id === pack);
  vmOpen("project", null);
  VM.stack.push({ kind: "project", a: pack, b: "", title: p ? packLabel(p) : pack });
  VM.stack.push({ kind: "project", a: pack, b: item, title: tr("지원 정보", "Applicant profile") });
  vmShow();
}

// "Press twice to delete" (same as the memory cards)
function muSure(btn) {
  if (btn.classList.contains("sure")) return true;
  const was = btn.textContent;
  btn.classList.add("sure"); btn.textContent = tr("한 번 더 누르면 지워요", "Click again to delete");
  setTimeout(() => { if (btn.isConnected) { btn.classList.remove("sure"); btn.textContent = was; } }, 3000);
  return false;
}

// ----- wiring up -----
document.addEventListener("click", e => {
  const view = e.target.closest("[data-mu-view]");
  if (view) { vmClose(); return muShow(view.dataset.muView); }
  const where = e.target.closest("[data-mu-where]");
  if (where) return muGoUse(where.dataset.muWhere, where.dataset.muMoment);
  const go = e.target.closest("[data-mu-go]");
  if (go) return muGoPlace(go.closest(".mu-peek").muGos[Number(go.dataset.muGo)]);
  if (e.target.closest("#a-mask")) return muMaskSync();
  const cell = e.target.closest("[data-mu-cell]");
  if (cell) return muDetail(cell, e.isTrusted);
  const fold = e.target.closest("[data-mu-fold]");
  if (fold) return muOwn(e.isTrusted ? !MU.own : true);
  const open = e.target.closest("[data-mu-open]");
  if (open) return muGoStore(open.dataset.muOpen);
  const reads = e.target.closest("[data-mu-reads]");
  if (reads) return muReads(reads.dataset.muReads);
  const del = e.target.closest("[data-mu-del]");
  if (del) return muSure(del) && muTasteSend({ act: "remove", name: del.dataset.muDel });
  const word = e.target.closest("[data-mu-del-word]");
  if (word) return muSure(word) && muWordSend({ act: "remove", from: word.dataset.muDelWord });
});
document.addEventListener("submit", e => {
  const w = e.target.closest("[data-mu-word]");
  if (w) {
    e.preventDefault();
    const old = w.dataset.muWord, v = Object.fromEntries(new FormData(w));
    return muWordSend(old ? { act: "edit", old, ...v } : { act: "add", ...v }, w.querySelector(".mu-warn"));
  }
  const f = e.target.closest("[data-mu-form]");
  if (!f) return;
  e.preventDefault();
  const v = Object.fromEntries(new FormData(f));
  muTasteSend({ act: "add", ...v }, f.querySelector(".mu-warn"));
});
// the panel is drawn by app.html; what is added to it is added after each drawing
const muPanelDraw = vmShow;
vmShow = async function (keep) {
  if (VM.stack.length) { MU.vm = VM.stack; muKeepUrl(); }
  await muPanelDraw(keep); muDecoratePanel(); muMarkFound();
};
const muPanelClose = vmClose;
vmClose = function () { muPanelClose(); if (MU.vm) { MU.vm = null; muKeepUrl(); } };
document.addEventListener("toggle", e => {
  const d = e.target;
  if (!d.matches || !d.matches("#mu-use details.mu-sc")) return;
  d.open ? MU.sc.add(d.dataset.sc) : MU.sc.delete(d.dataset.sc);
  muKeepUrl();
}, true);
// the side panel the address names (before a reload, or the place Back returns to)
async function muReopen() {
  const stack = MU.vm;
  if (!Array.isArray(stack) || !stack.length || !VM_TITLE[stack[0].kind] || !location.hash.startsWith("#svc=aide/memory")) return muPanelClose();
  if (!AIDE.lastMemory) AIDE.lastMemory = await aGet("memory").catch(() => null);
  if (MU.vm !== stack) return; // moved on while reading
  VM.from = null;
  VM.stack = stack;
  vmPanel().hidden = false;
  vmShow();
}
// Back/Forward: the view, what was open in it, and the side panel (app.html popstate)
function muApply() {
  if (location.hash.startsWith("#svc=aide/memory")) muShow(MU.view);
  muReopen();
}
muReopen();
muMaskSync();
new MutationObserver(muDecorateMap).observe($("#a-memory"), { childList: true });
new MutationObserver(() => setTimeout(() => muShow(MU.view))).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
vmGet("use").then(d => {
  if (!d.moments || !d.table) throw new Error("no data");
  MU.data = d;
  muDecorateMap();
  if (MU.view === "use") muShow("use");
}).catch(() => { $('[data-mu-view="use"]').disabled = true; });
if ($('.apane[data-a="skills"]') && location.hash.startsWith("#svc=aide/skills")) muMusic();
