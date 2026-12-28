// Settings › Agent tree. One main session; every request in it grows a tree: what you said, what Aide did, what each
// subagent did. Words are always on screen; tools, memory, skill and the screen are in words inside a box that opens.
// The data is cc/agenttree.py's (/api/aide/tree, tree-chat, tree-pic), read from records already kept. While the tab is
// open it asks every 3 seconds and redraws only the cards that changed. $, esc, tr and aGet are app.html's.
const AT = { by: {}, main: "", others: [], gone: [], open: new Set(), turn: new Set(), days: new Set(), quick: new Set(), ses: new Set(), node: "", play: 0, clock: 0, now: 0, side: null, timer: 0, busy: false, first: true, flash: 0 };
const AT_POLL = 3000;
const atMd = () => (lang === "ko" ? "ko-KR" : "en-GB");
const atCl = t => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const atDate = t => new Date(t).toLocaleDateString(atMd(), { day: "numeric", month: "long" });
const atDt = t => `${atDate(t)}, ${atCl(t)}`;
const atKey = t => { const d = new Date(t), p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const atDayName = d => { const t = new Date(`${d}T12:00`); return d === atKey(Date.now()) ? tr("오늘", "Today") : t.toLocaleDateString(atMd(), { weekday: "long", day: "numeric", month: "long" }); };
const atDur = ms => { const m = Math.round(ms / 60000); return m < 1 ? tr("1분 안", "<1 min") : m < 60 ? tr(`${m}분`, `${m} min`) : tr(`${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}`, `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`); };
const atNum = n => (n >= 1e6 ? (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(n));
const atTok = k => (k && k[0] + k[2] ? tr(`토큰 ${atNum(k[0] + k[2])}`, `${atNum(k[0] + k[2])} tokens`) : "");
const atFull = k => (k && (k[0] || k[1] || k[2]) ? tr(`새로 읽은 글 ${atNum(k[0])}, 쓴 글 ${atNum(k[2])}, 캐시에서 다시 읽은 글 ${atNum(k[1])}`, `${atNum(k[0])} new text read, ${atNum(k[2])} written, ${atNum(k[1])} read again from cache`) : tr("기록 없음", "none recorded"));
const atAdd = (a, b) => a.map((v, i) => v + ((b && b[i]) || 0));
const atCut = (w, n = 130) => (w.length > n ? w.slice(0, n).replace(/\s+\S*$/, "") + "…" : w);
const atPlain = x => String(x || "").replace(/\*\*|`/g, "").replace(/^#+\s/gm, "").trim();
const atRole = r => (r === "Helper" ? tr("도우미", "Helper") : r);
const atCls = r => `at-${["pm", "coder", "designer", "qa"].includes(r.toLowerCase()) ? r.toLowerCase() : "helper"}`;
const atPl = (n, ko, one, many = one + "s") => tr(`${ko} ${n}개`, `${n} ${n === 1 ? one : many}`);

// ----- one tree, ready to draw. While "Watch it grow" plays, AT.now is a moment in the past and only what had begun then is there -----
const atNow = () => AT.now || Date.now();
const atOn = b => b.start <= atNow(), atLive = b => (AT.now ? atOn(b) && !(b.end && b.end <= AT.now) : b.status === "running");
const atKids = b => b.kids.filter(atOn), atFlat = b => [b, ...b.kids.flatMap(atFlat)], atJobs = t => t.jobs.filter(atOn);
const atBusy = t => atJobs(t).flatMap(atFlat).some(atLive);
/** A message sent to a job already at work belongs to the request that started that job: it is shown there as "+ 1 more message". */
function atTurns(tree) {
  const out = [];
  for (const t of tree.turns) {
    const into = !t.jobs.length && t.told.length ? out.slice().reverse().find(p => p.jobs.flatMap(atFlat).some(b => t.told.includes(b.k))) : null;
    if (into) into.added.push(t); else out.push({ ...t, added: [] });
  }
  return out.reverse();
}
/** Rows of a tree: a run sits one step after the latest run that had already ended when it started (recorded times only). */
function atSteps(bs) {
  const rows = [];
  for (const b of bs) {
    const before = bs.filter(o => o !== b && o.end && o.end <= b.start + 1000);
    b.after1 = bs.find(o => o.id === b.pre) || before.sort((x, y) => y.end - x.end)[0] || null;
    b.step = Math.max(-1, ...before.map(o => o.step || 0), b.pre && b.after1 ? b.after1.step || 0 : -1) + 1;
    (rows[b.step] = rows[b.step] || []).push(b);
  }
  return rows.filter(Boolean);
}
function atCount(bs) {
  const c = {};
  for (const b of bs) (c[b.role] = c[b.role] || new Set()).add(b.k);
  return Object.entries(c).map(([n, s]) => (s.size > 1 ? tr(`${atRole(n)} ${s.size}`, `${s.size} ${n}s`) : atRole(n))).join(", ");
}
const atStatus = b => (atLive(b) ? atDur(atNow() - b.start) : b.status === "done" ? `✓ ${atDur(b.end - b.start)}` : b.status === "paused" ? tr("일시정지", "Paused") : b.status === "cut" ? tr("끊김", "Interrupted") : b.status === "running" ? "" : tr("실패", "Failed"));

const atDoing = (name, text) => (!text ? atToolName(name) : name === "Read" ? tr(`${text} 읽기`, `reading ${text}`) : ["Edit", "Write"].includes(name) ? tr(`${text} 고치기`, `writing ${text}`) : text);
function atBox(b) {
  const live = atLive(b), kids = atKids(b), wait = AT.now ? [] : (b.waits || []).map(k => kids.find(x => x.k === k)).filter(Boolean), working = kids.filter(atLive);
  const line = wait.length ? tr(`${atCount(wait)} 기다리는 중`, `Waiting for ${atCount(wait)}`) : live && working.length ? tr(`${atCount(working)} 일하는 중`, `${atCount(working)} working`) : "";
  const say = live ? (!AT.now && b.doing ? tr("지금: ", "Now: ") + atDoing(...b.doing) : "") : b.status === "cut" ? tr("에이드가 다시 켜질 때 멈췄어요.", "Stopped before it finished.") : atPlain(b.said);
  const foot = `<span class="at-ft"><span>${live && AT.now ? "" : atTok(b.tok)}</span><button type="button" class="at-os" data-at-ses="${esc(b.k)}" data-at-at="${b.id}">${tr("세션 열기", "Open session")}</button></span>`;
  return `<div class="at-nd ${live ? "at-busy" : ""} ${!live && b.status === "cut" ? "at-cut" : ""} ${AT.node === b.id ? "on" : ""} ${AT.side && AT.side.at === b.id ? "sel" : ""}" data-n="${b.id}">
    <button type="button" class="at-hit" data-at-node="${b.id}" aria-expanded="${AT.node === b.id}"><span class="at-h"><span class="${atCls(b.role)}">${esc(atRole(b.role))}</span><small class="${live ? "at-live" : ""}">${atStatus(b)}</small></span><span class="t">${esc(b.title)}</span>${line ? `<span class="at-wt">${esc(line)}</span>` : ""}${say ? `<span class="at-say">${esc(say)}</span>` : ""}</button>${foot}</div>`;
}
function atLevel(bs, from, wires) {
  return atSteps(bs).map(row => {
    const v = row.filter(atOn);
    if (!v.length) return "";
    const many = v.length > 4 && `g${v[0].id}`; // many at once wrap onto several rows, with one line to them all
    if (many && v.some(b => !(b.after1 && atOn(b.after1)))) wires.push([from, many, 0]);
    return `<div class="at-lv${many ? " at-many" : ""}"${many ? ` data-n="${many}"` : ""}>${v.map(b => {
      const p = b.after1 && atOn(b.after1) ? b.after1 : null, kids = atKids(b);
      if (p || !many) wires.push(p ? [(atKids(p).length ? "f" : "") + p.id, b.id, 1] : [from, b.id, 0]);
      const inner = kids.length ? `<div class="at-fr" data-n="f${b.id}"><span class="cap">${tr(`${esc(atRole(b.role))}이(가) 부름`, `Called by ${esc(b.role)}`)}</span>${atLevel(b.kids, b.id, wires)}</div>` : "";
      return `<div class="at-br">${atBox(b)}${inner}</div>`;
    }).join("")}</div>`;
  }).join("");
}
const atRoleOf = k => { for (const D of Object.values(AT.by)) for (const x of D.trees) for (const t of x.turns) for (const b of t.jobs.flatMap(atFlat)) if (b.k === k) return b.role; return ""; };
function atDid(t) {
  const bs = atJobs(t), now = bs.filter(b => !b.after && !b.qa);
  const sent = t.told.filter(k => !t.jobs.some(b => b.k === k)).map(atRoleOf).filter(Boolean).map(atRole).join(", ");
  if (now.length) return tr(`${atCount(now)}에게 맡김`, `gave the job to ${atCount(now)}`) + (sent ? tr(`, 일하던 ${sent}에게도 전함`, `, and passed a message to ${sent}`) : "");
  if (bs.length) return tr(`나중에 ${atCount(bs)}에게 맡김`, `later gave the job to ${atCount(bs)}`);
  if (t.cut) return tr("대답하기 전에 끊김", "cut off before it answered");
  if (t.jobs.length) return "";
  if ((t.skills || []).length) return tr(`${t.skills.join(", ")} 스킬을 돌림`, `ran the ${t.skills.join(", ")} skill`);
  if (t.told.length) return sent ? tr(`일하던 ${sent}에게 전함`, `passed it to ${sent}, already at work`) : tr("일하던 서브에이전트에게 전함", "passed it to a subagent at work");
  return t.code ? tr("코드가 바로 처리", "handled by code, no AI") : t.answer ? tr("직접 답함", "answered itself") : "";
}
const atSaid = t => atPlain(t.answer) || (t.cut ? tr("에이드가 대답하기 전에 끊겼어요.", "Aide was cut off before it answered.") : "") || tr("남은 대답이 없어요.", "No reply was recorded.");
/** A turn's tree with what is opened in it. While it plays, only this one is drawn as of AT.clock. */
function atTurn(t, sid) {
  AT.now = AT.play === t.at ? AT.clock : 0;
  const html = atGraph(t, sid) + atDetail(t);
  AT.now = 0;
  return html;
}
function atGraph(t, sid) {
  const wires = [], added = t.added.filter(a => a.at <= atNow()), all = t.jobs.flatMap(atFlat), body = atLevel(t.jobs, `a${t.at}`, wires);
  const line = d => `<svg width="26" height="8" aria-hidden="true">${d}</svg>`;
  const key = [wires.some(w => !w[2]) && `<span>${line('<path d="M0 4h26" stroke="#8d9198" stroke-width="1.5"/>')}${tr("불러서 맡김", "gave it the job")}</span>`,
    wires.some(w => w[2]) && `<span>${line('<path d="M0 4h20" stroke="#141518" stroke-width="1.5" stroke-dasharray="4 3"/><path d="M19 0l7 4-7 4z" fill="#141518"/>')}${tr("앞의 일이 끝난 뒤 시작", "started after that one finished")}</span>`].filter(Boolean).join("");
  return `<div class="at-ground">${all.length > 2 ? `<div class="at-bar"><button type="button" class="at-btn" data-at-play="${t.at}">${AT.play === t.at ? `${atCl(AT.now)} · ${tr("멈추기", "Stop")}` : tr("자라는 모습 보기", "Watch it grow")}</button></div>` : ""}<div class="at-stage" data-at-stage="${t.at}" data-w="${esc(JSON.stringify(wires))}"><div class="at-g"><svg class="at-wires" aria-hidden="true"></svg>
    <div class="at-pair" data-n="a${t.at}"><button type="button" class="y" data-at-node="y${t.at}" aria-expanded="${AT.node === `y${t.at}`}"><span class="at-h">${t.button ? tr("나 (버튼)", "You (pressed a button)") : tr("나", "You")}<small>${atCl(t.at)}</small></span><span class="at-say">${esc(t.words)}</span>${added.length ? `<span class="at-plus">+ ${atPl(added.length, "더한 말", "more message")}${tr("", " added")}</span>` : ""}</button>
    <button type="button" class="a" data-at-node="a${t.at}" aria-expanded="${AT.node === `a${t.at}`}"><span class="at-h"><i class="at-ring"></i>${tr("에이드", "Aide")}<small>${esc(atDid(t))}</small></span><span class="at-say">${esc(atSaid(t))}</span></button>
    <span class="at-ft"><span>${atTok(t.tok)}</span><button type="button" class="at-os" data-at-ses="" data-at-sid="${esc(sid)}" data-at-at="${t.at}">${tr("메인 세션을 여기서 열기", "Open main session here")}</button></span></div>${body}</div></div>
    ${key ? `<div class="at-key">${key}</div>` : ""}</div>`;
}

// ----- an opened box: the rest, in words -----
const AT_TOOL = { Bash: ["명령", "Commands"], Read: ["읽은 파일", "Files read"], Grep: ["파일 속 찾기", "File searches"], Glob: ["파일 찾기", "File lookups"], Edit: ["파일 고침", "File edits"], Write: ["쓴 파일", "Files written"], WebSearch: ["웹 검색", "Web searches"], WebFetch: ["읽은 웹 페이지", "Web pages read"],
  browse: ["에이드 크롬에서 한 걸음", "Steps in Aide's Chrome"], look: ["화면 보기", "Looks at the screen"], mac_script: ["Mac 앱 다루기", "Mac app control"], question: ["물음 준비", "Prepared a question"], new_work: ["새 대화 열기", "Opened a new conversation"], company: ["회사 찾기", "Company lookups"],
  recall: ["지난 일 찾기", "Looks at past work"], read_entry: ["지난 일 읽기", "Past work read"], read_session: ["지난 대화 읽기", "Past conversations read"], remember: ["기억하기", "Things remembered"], ToolSearch: ["도구 찾기", "Tool lookups"], skill: ["스킬", "Skills"], Skill: ["스킬", "Skills"], TaskStop: ["일 멈추기", "Jobs stopped"], restart: ["다시 켜기", "Restarts"], Monitor: ["지켜보기", "Watches"] };
const atToolName = k => (AT_TOOL[k] ? tr(...AT_TOOL[k]) : k);
const atTools = o => Object.entries(o || {}).map(([k, n]) => `${atToolName(k)} ${n}`).join(" · ");
const atP = (ko, en, v) => (v ? `<p><b>${tr(ko, en)}:</b> ${v}</p>` : "");
/** "Brought memory: me 2 · project 1 · role 0 · …" → 3 */
const atMem = m => [...String(m || "").matchAll(/\b(?:me|project|role) (\d+)/g)].reduce((n, x) => n + Number(x[1]), 0);
const atRest = x => atP("도구", "Tools", esc(atTools(x.tools)) || tr("없음", "none")) + atP("연결한 서비스", "Connected services", Object.keys(x.conn || {}).map(esc).join(", ")) + atP("스킬", "Skill", (x.skills || []).map(esc).join(", ") || tr("돌린 것 없음", "none ran"));
function atDetail(t) {
  const id = AT.node;
  if (id === `y${t.at}`) return `<div class="at-d"><div><h3>${tr("나", "You")}, ${atCl(t.at)}</h3>${[t, ...t.added].map((m, i) => `<p class="w">${i ? `<b>${tr("더한 말", "Added")} ${atCl(m.at)}:</b> ` : ""}${esc(m.words)}</p>`).join("")}</div></div>`;
  if (id === `a${t.at}`) {
    const saw = t.saw, n = (saw || {}).pics || 0;
    return `<div class="at-d"><div><h3>${tr("에이드", "Aide")}</h3><p class="w">${esc(atSaid(t))}</p>${atP("토큰", "Tokens", atFull(t.tok))}${t.later.some(Boolean) ? atP("나중에 보고를 읽고 전하며", "Later, reading the reports", atFull(t.later)) : ""}
      ${atP("내 화면", "Your screen", n ? `${tr(`모니터 ${n}개를 봄`, n > 1 ? `seen once, ${n} monitors` : "seen once")}. ${t.shot ? tr("사진이 아직 있어요", "The picture is still kept") : tr("사진은 이제 없어요", "The picture is no longer kept")}` : tr("보지 않음", "no picture with this message"))}
      ${saw ? atP("페이지 글", "Page text", `${saw.page === "read" ? tr("읽음", "read") : saw.page ? tr("지난 말 때와 같은 페이지", "same page as your last message") : tr("기록 없음", "none recorded")}${saw.win ? ` (${esc(saw.win)})` : ""}`) : ""}
      ${atP("기억", "Memory", t.looked ? tr(`지난 일을 ${t.looked}번 찾아봄`, `looked up past work ${t.looked} time${t.looked > 1 ? "s" : ""}`) : tr("이 말에 새로 찾아본 것 없음", "nothing looked up for this message"))}${atRest(t)}</div>${t.shot ? `<img src="/api/aide/shot/${esc(t.shot)}" alt="${tr("그 순간의 화면", "Your screen at that moment")}" onerror="this.remove()">` : ""}</div>`;
  }
  const b = t.jobs.flatMap(atFlat).find(x => x.id === id);
  return b && atOn(b) ? atBoxDetail(b) : "";
}
function atBoxDetail(b) {
  const live = b.status === "running", waited = b.asked && b.start - b.asked > 60000, mem = atMem(b.mem);
  const when = [waited ? tr(`${atCl(b.asked)}에 부탁받고 ${atDur(b.start - b.asked)} 기다림.`, `Asked ${atCl(b.asked)}, waited ${atDur(b.start - b.asked)}.`) : "",
    tr(`${atCl(b.start)} 시작${b.after1 ? ` (${b.after1.role}의 "${b.after1.title}" 다음)` : ""}.`, `Started ${atCl(b.start)}${b.after1 ? `, after ${b.after1.role} finished "${b.after1.title}"` : ""}.`),
    b.qa ? tr("에이드의 코드가 저절로 시작한 검사.", "Aide's code started this check by itself.") : "",
    live ? tr("아직 일하는 중.", "Still working.") : b.status === "cut" ? tr(`끝나기 전에 끊김. 마지막 움직임 ${atCl(b.end)}.`, `Interrupted before it finished. Last sign of work ${atCl(b.end)}.`) : b.status === "paused" ? tr(`${atCl(b.end)} 일시정지.`, `Paused ${atCl(b.end)}.`) : b.status === "done" ? tr(`${atCl(b.end)} 끝남.`, `Finished ${atCl(b.end)}.`) : tr(`${atCl(b.end)} 실패로 끝남.`, `Failed ${atCl(b.end)}.`)].filter(Boolean).join(" ");
  return `<div class="at-d"><div><h3><span class="${atCls(b.role)}">${esc(atRole(b.role))}</span> · ${esc(b.title)}</h3><p>${esc(when)}</p>${b.said && !live ? `<p>${esc(atPlain(b.said))}</p>` : ""}${atP("토큰", "Tokens", atFull(b.tok))}
    ${atP("내 화면", "Your screen", b.eyes ? tr("봤음", "looked at it") : tr("보지 않음", "did not look"))}${b.imgs ? atP("연 그림 파일", "Image files opened", b.imgs) : ""}${atP("페이지 글", "Page text", b.reads ? tr("읽음", "read") : tr("기록 없음", "none recorded"))}
    ${atP("기억", "Memory", [mem ? tr(`시작할 때 나와 프로젝트에 대한 ${mem}줄을 들고 옴`, `${mem} line${mem > 1 ? "s" : ""} about you and the project, brought at the start`) : b.n ? tr("처음 시작할 때 받은 것 그대로", "kept from its first start") : tr("들고 온 기록 없음", "none recorded at the start"), b.looked ? tr(`지난 일을 ${b.looked}번 찾아봄`, `looked up past work ${b.looked} time${b.looked > 1 ? "s" : ""}`) : ""].filter(Boolean).join(", "))}${atRest(b)}</div>${b.pic && live ? `<img src="/api/aide/tree-pic?session=${encodeURIComponent(AT.main)}&agent=${encodeURIComponent(b.k)}&t=${b.tok[2]}" alt="${tr("마지막으로 연 그림", "The last picture it opened")}" onerror="this.remove()">` : ""}</div>`;
}

// ----- a closed card: the same tree as small dots -----
const AT_DOT = { PM: "#17171a", Coder: "#23809e", Designer: "#bd4478", QA: "#5d6b8c" };
function atMini(t) {
  const dot = b => ({ c: AT_DOT[b.role] || "#8d9198", live: atLive(b) }), cols = [[{ c: "#17171a", sq: 1 }], [{ ring: 1 }]];
  for (const row of atSteps(t.jobs)) { cols.push(row.map(dot)); for (const b of row) for (const r of atSteps(b.kids)) cols.push(r.map(dot)); }
  const more = cols.length > 8 ? cols.splice(8) : [];
  const h = Math.max(30, ...cols.map(c => Math.min(c.length, 5) * 13 + 4)), y = (c, i) => h / 2 + (i - (Math.min(c.length, 5) - 1) / 2) * 13, X = 24;
  let s = "";
  cols.forEach((c, i) => { if (i) cols[i - 1].slice(0, 5).forEach((_, a) => c.slice(0, 5).forEach((__, b) => { s += `<path d="M${(i - 1) * X + 12} ${y(cols[i - 1], a)}L${i * X + 12} ${y(c, b)}" stroke="#c9ccd1"/>`; })); });
  cols.forEach((c, i) => c.slice(0, 5).forEach((n, k) => {
    const x = i * X + 12, v = y(c, k);
    s += n.sq ? `<rect x="${x - 7}" y="${v - 5}" width="14" height="10" rx="3" fill="${n.c}"/>` : n.ring ? `<circle cx="${x}" cy="${v}" r="5" fill="#fff" stroke="#17171a" stroke-width="2.5"/>` : `<circle cx="${x}" cy="${v}" r="5" fill="${n.c}" stroke="#fff"/>${n.live ? `<circle cx="${x}" cy="${v}" r="8" fill="none" stroke="${n.c}"/>` : ""}`;
  }));
  if (more.length) s += `<path d="M${cols.length * X} ${h / 2}h8" stroke="#8d9198" stroke-dasharray="2 2"/>`;
  return `<svg class="at-mini" width="${cols.length * X + (more.length ? 10 : 0)}" height="${h}" aria-hidden="true">${s}</svg>`;
}

// ----- cards and lists -----
const atTitle = t => (t.jobs[0] || {}).title || atCut(t.words);
const atState = t => (atBusy(t) ? `<span class="at-st"><b class="at-live">${tr("일하는 중", "Working")}</b>${atDur(atNow() - t.at)}</span>` : `<span class="at-st"><b>${t.jobs.length && ["cut", "paused", "failed"].includes(t.jobs[t.jobs.length - 1].status) ? atStatus(t.jobs[t.jobs.length - 1]) : tr("끝남", "Done")}</b>${atCl(t.at)}</span>`);
const atCost = T => T.reduce((k, t) => [t, ...t.added].reduce((q, m) => atAdd(atAdd(q, m.tok), m.later), t.jobs.flatMap(atFlat).reduce((q, b) => atAdd(q, b.tok), k)), [0, 0, 0]);
const atRow = (t, sid) => `<div class="at-sub"><button type="button" class="at-row" data-at-turn="${t.at}" aria-expanded="${AT.turn.has(t.at)}"><span class="l"><span class="at-ti">${esc(atCut(t.words, 160))}</span>${t.jobs.length ? `<span class="at-mu">${tr("에이드", "Aide")} → ${esc(atCount(t.jobs))}</span>` : (t.skills || []).length ? `<span class="at-mu">${esc(atDid(t))}</span>` : ""}</span><span class="at-st">${atCl(t.at)}</span></button></div>${AT.turn.has(t.at) ? atTurn(t, sid) : ""}`;
function atCard(x, sid) {
  const o = AT.open.has(x.id), T = atTurns(x), W = T.filter(t => t.jobs.length);
  const b = W.find(atBusy) || W[0], first = T[T.length - 1], n = x.turns.length, kids = b.jobs.flatMap(j => j.kids), rest = T.filter(t => t !== b);
  const html = `<button type="button" class="at-row" data-at-open="${x.id}" aria-expanded="${o}">${atMini(b)}<span class="l"><span class="at-ti">${esc(atTitle(W[W.length - 1]))}</span><span class="at-mu">${tr("나", "You")}: "${esc(atCut(first.words, 110))}"</span><span class="at-mu">${tr("에이드", "Aide")} → ${esc(atCount(b.jobs))}${kids.length ? ` → ${esc(atCount(kids))}` : ""}${n > 1 ? ` · ${tr(`말 ${n}번`, `${n} messages`)}` : ""} · ${atTok(atCost(T)) || tr("토큰 기록 없음", "tokens not recorded")}</span></span>${atState(b)}</button>${o ? atTurn(b, sid) + (rest.length ? `<div class="at-was">${tr("이 나무의 다른 요청", "Other requests in this tree")}</div>${rest.map(t => atRow(t, sid)).join("")}` : "") : ""}`;
  return { key: `t${x.id}`, cls: `at-card${AT.flash === x.id ? " flash" : ""}`, html };
}
function atDay(d, D) {
  const out = [], sid = D.id, day = D.days.find(x => x.day === d) || {};
  const trees = D.trees.filter(t => t.day === d && !t.live).sort((a, b) => b.turns[b.turns.length - 1].at - a.turns[a.turns.length - 1].at);
  out.push(...trees.filter(t => t.turns.some(q => q.jobs.length)).map(t => atCard(t, sid)));
  const quick = trees.filter(t => !t.turns.some(q => q.jobs.length)).flatMap(t => t.turns.map(q => ({ ...q, added: [] }))).sort((a, b) => b.at - a.at), k = `${sid}/${d}`, o = AT.quick.has(k);
  if (quick.length) out.push({ key: `q${k}`, cls: "at-card", html: `<div class="at-sub"><button type="button" class="at-row" data-at-quick="${esc(k)}" aria-expanded="${o}"><span class="l"><span class="at-ti">${tr(`에이드가 혼자 답한 말 ${quick.length}개`, `${quick.length} request${quick.length > 1 ? "s" : ""} Aide handled by itself`)}</span></span><span class="at-st">${o ? tr("접기", "Hide") : tr("보기", "Show")}</span></button></div>${o ? quick.map(t => atRow(t, sid)).join("") : ""}` });
  const loose = D.loose.filter(r => r.day === d);
  if (loose.length) out.push({ key: `l${k}`, cls: "at-card", html: `<div class="at-was" style="border-top:0">${tr("어느 요청의 일인지 기록이 없는 일", "Jobs with no record of which request they came from")}</div>${loose.map(b => `<div class="at-sub"><div class="at-row"><span class="l"><span class="at-ti"><span class="${atCls(b.role)}">${esc(atRole(b.role))}</span> · ${esc(b.title)}</span><span class="at-mu">${atStatus(b)}${b.tok[0] ? ` · ${atTok(b.tok)}` : ""}</span></span><button type="button" class="at-os" data-at-ses="${esc(b.k)}" data-at-sid="${esc(sid)}" data-at-at="${b.id}">${tr("세션 열기", "Open session")}</button></div></div>`).join("")}` });
  if (!out.length && !day.trees) out.push({ key: `n${k}`, cls: "at-note", html: tr("이 날의 다른 일은 위에 있어요.", "Everything from this day is shown above.") });
  return out;
}
const atHead = (key, text) => ({ key, cls: "at-hd", html: esc(text) });
function atDays(D, days, cls = "") {
  const what = d => [d.trees && atPl(d.trees, "나무", "tree"), d.quick && tr(`혼자 답한 말 ${d.quick}개`, `${d.quick} handled by Aide itself`), d.loose && tr(`요청 기록 없는 일 ${d.loose}개`, `${d.loose} not tied to a request`)].filter(Boolean).join(" · ");
  return days.flatMap(d => {
    const k = `${D.id}/${d.day}`, o = AT.days.has(k);
    return [{ key: `d${k}`, cls: `at-card${cls}`, html: `<button type="button" class="at-row" data-at-day="${esc(k)}" aria-expanded="${o}"><span class="l"><span class="at-ti">${esc(atDayName(d.day))}</span></span><span class="at-mu">${esc(what(d))}</span></button>` },
      ...(o ? (D.shown.includes(d.day) ? atDay(d.day, D) : [{ key: `w${k}`, cls: "at-note", html: tr("읽는 중…", "Reading…") }]).map(x => ({ ...x, cls: x.cls + cls })) : [])];
  });
}

/** Replace only what changed, so nothing the user is reading or has scrolled jumps. */
function atPatch(el, items) {
  const have = new Map([...el.children].map(c => [c.dataset.k, c]));
  let at = el.firstElementChild;
  for (const x of items) {
    let c = have.get(x.key);
    have.delete(x.key);
    if (!c) { c = document.createElement("div"); c.dataset.k = x.key; }
    if (c !== at) el.insertBefore(c, at); else at = at.nextElementSibling;
    if (c._cls !== x.cls) c.className = c._cls = x.cls;
    if (c._h === x.html) continue;
    const scroll = [...c.querySelectorAll("[data-at-stage]")].map(s => [s.dataset.atStage, s.scrollLeft]), f = c.contains(document.activeElement) ? document.activeElement : null;
    const again = f && Object.entries(f.dataset).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, m => "-" + m.toLowerCase())}="${CSS.escape(v)}"]`).join("");
    c.innerHTML = c._h = x.html;
    for (const [k, v] of scroll) { const s = c.querySelector(`[data-at-stage="${k}"]`); if (s) s.scrollLeft = v; }
    if (again) c.querySelector(again)?.focus({ preventScroll: true });
    c.querySelectorAll("[data-at-stage]").forEach(s => { if (!scroll.some(([k]) => k === s.dataset.atStage)) s.scrollLeft = (s.scrollWidth - s.clientWidth) / 2; });
  }
  for (const c of have.values()) c.remove();
  atWires(el);
}
function atWires(root = document) {
  for (const st of root.querySelectorAll("[data-at-stage]")) {
    const g = st.querySelector(".at-g"), R = g.getBoundingClientRect(), svg = g.querySelector(".at-wires"), by = new Map([...g.querySelectorAll("[data-n]")].map(e => [e.dataset.n, e]));
    if (!R.width) continue;
    svg.setAttribute("width", g.scrollWidth); svg.setAttribute("height", g.scrollHeight);
    svg.innerHTML = JSON.parse(st.dataset.w).map(([a, b, then]) => {
      const A = by.get(a), B = by.get(b);
      if (!A || !B) return "";
      const p = A.getBoundingClientRect(), q = B.getBoundingClientRect(), x1 = p.left + p.width / 2 - R.left, y1 = p.bottom - R.top, x2 = q.left + q.width / 2 - R.left, y2 = q.top - R.top, m = Math.max(12, Math.min(30, (y2 - y1) / 2));
      return `<path data-from="${a}" data-to="${b}" d="M${x1} ${y1}C${x1} ${y1 + m} ${x2} ${y2 - m} ${x2} ${y2 - (then ? 7 : 0)}" fill="none" stroke="${then ? "#141518" : "#8d9198"}" stroke-width="1.5" ${then ? 'stroke-dasharray="4 3"' : ""}/>${then ? `<path d="M${x2 - 4} ${y2 - 8}l4 8 4-8z" fill="#141518"/>` : ""}`;
    }).join("");
  }
}

function atDraw() {
  const D = AT.by[AT.main], list = $("#at-list"), more = $("#at-more");
  if (!D) return;
  $("#at-sub").textContent = [tr(`나와 에이드 · ${atDt(D.start)} 시작`, `You and Aide · started ${atDt(D.start)}`), tr(`말 ${D.msgs}번`, `${D.msgs} messages`), atTok(D.tok) && tr(`에이드가 쓴 ${atTok(D.tok)}`, `Aide's own part: ${atTok(D.tok)}`)].filter(Boolean).join(" · ");
  $("#at-openmain").hidden = false;
  const live = D.trees.filter(t => t.live).sort((a, b) => b.id - a.id), looseLive = D.loose.filter(b => b.status === "running" && b.day !== (D.days[0] || {}).day), top = D.days[0];
  const items = [];
  if (live.length || looseLive.length) items.push(atHead("h-live", tr("지금 일하는 중", "Working now")), ...live.map(t => atCard(t, D.id)));
  const mineJobs = D.yours || [], STATE = { done: tr("끝남", "Finished"), undone: tr("되돌렸어요", "Undone"), running: tr("하는 중", "Working"), failed: tr("못 끝냈어요", "Not finished"), cut: tr("끊김", "Interrupted") };
  if (mineJobs.length) items.push(atHead("h-mine", tr("내가 맡긴 프로젝트 일", "Jobs on your projects")), { key: "mine", cls: "at-card", html: mineJobs.map(b => `<div class="at-sub"><div class="at-row"><span class="l"><span class="at-ti">${esc(atRole(b.role))} · ${esc(b.title)}</span><span class="at-mu">${[b.project, STATE[b.status] || b.status, atDt(b.start)].filter(Boolean).map(esc).join(" · ")}</span></span></div></div>`).join("") });
  // the note about tokens only where a token count is on the page
  const note = $("#at-toknote"); if (note) note.hidden = !atTok(D.tok) && !(D.others || []).some(s => atTok(s.tok));
  if (top) { items.push(atHead("h-top", top.day === atKey(Date.now()) ? tr("오늘 끝난 일", "Finished today") : atDayName(top.day)), ...atDay(top.day, D)); }
  if (D.days.length > 1) items.push(atHead("h-old", tr("그 전 날들", "Earlier days")), ...atDays(D, D.days.slice(1)));
  atPatch(list, items);
  const rest = [];
  if (AT.others.length || AT.gone.length) rest.push(atHead("h-ses", tr("지난 메인 세션", "Earlier main sessions")));
  for (const s of AT.others) {
    const o = AT.ses.has(s.id), S = AT.by[s.id];
    rest.push({ key: `s${s.id}`, cls: "at-card", html: `<div class="at-row"><span class="l"><span class="at-ti">${tr(`${atDt(s.start)}부터 ${atDt(s.last)}까지`, `${atDt(s.start)} to ${atDt(s.last)}`)}</span><span class="at-mu">${[tr(`말 ${s.msgs}번`, `${s.msgs} message${s.msgs > 1 ? "s" : ""}`), atTok(s.tok)].filter(Boolean).join(" · ")}</span></span><button type="button" class="at-btn" data-at-old="${esc(s.id)}" aria-expanded="${o}">${o ? tr("나무 접기", "Hide trees") : tr("나무 보기", "Show trees")}</button><button type="button" class="at-btn" data-at-ses="" data-at-sid="${esc(s.id)}" data-at-at="">${tr("세션 열기", "Open session")}</button></div>` });
    if (o) rest.push(...(S ? atDays(S, S.days, " at-nest") : [{ key: `sw${s.id}`, cls: "at-note", html: tr("읽는 중…", "Reading…") }]));
  }
  if (AT.gone.length) rest.push({ key: "gone", cls: "at-note", html: tr(`더 오래된 세션 ${AT.gone.length}개는 대화가 이 Mac에 없어요.`, `${AT.gone.length} older session${AT.gone.length > 1 ? "s are" : " is"} in the journal, but the conversation is not on this Mac.`) });
  atPatch(more, rest);
}

// ----- the side panel: a session's own words -----
const atEnt = e => {
  const s = AT.side, t = `<small>${e.t && atKey(e.t) !== atKey(Date.now()) ? atDt(e.t) : atCl(e.t)}</small>`, here = s.here != null && (e.i === s.here || e.of && String(e.of) === String(s.at)) ? " here" : "";
  if (e.who === "you") return `<div class="at-m me${here}" data-i="${e.i}"><small>${tr("나", "You")}, ${e.t && atKey(e.t) !== atKey(Date.now()) ? atDt(e.t) : atCl(e.t)}</small>${esc(e.text)}</div>`;
  if (e.who === "aide") return `<div class="at-m${here}" data-i="${e.i}"><small>${esc(s.agent ? atRole(s.role) : tr("에이드", "Aide"))}, ${atCl(e.t)}</small>${esc(atPlain(e.text))}</div>`;
  if (e.who === "call") return e.ok === false ? `<p class="at-ln" data-i="${e.i}">${tr("맡기려 했지만 시작되지 않음", "Tried to hand over, but it did not start")}: ${esc(atRole(e.role))} · ${esc(e.text)}</p>`
    : `<button type="button" class="at-to" data-i="${e.i}" data-at-ses="${esc(e.to)}" data-at-at="${esc(e.run)}">→ ${esc(atRole(e.role))}: ${esc(e.text)}</button>`;
  if (e.who === "notice") return `<p class="at-ln" data-i="${e.i}">${e.text ? tr(`${esc(e.text)}의 보고가 옴`, `${esc(e.text)} reported back`) : tr("뒤에서 돌던 명령이 끝남", "A command in the background ended")}, ${atCl(e.t)}</p>`;
  if (e.who === "code") return `<p class="at-ln" data-i="${e.i}">${tr("에이드의 코드가 이어 가게 함", "Aide's code told it to go on")}, ${atCl(e.t)}</p>`;
  if (e.who === "stop") return `<p class="at-ln" data-i="${e.i}">${tr("여기서 멈춤", "Stopped here")}, ${atCl(e.t)}</p>`;
  if (e.who === "job") return `<details class="at-ln" data-i="${e.i}" data-job><summary>${e.mid ? tr("일하는 동안 더 받은 말 보기", "Show a message sent to it while it worked") : tr("받은 지시 보기", "Show the instructions it was given")}</summary><p></p></details>`;
  if (e.who === "start") return `<h4 class="at-jb${e.i === s.here ? " here" : ""}" data-i="${e.i}">${t.replace("small>", "small>").trim()}${esc(e.text)}</h4>`;
  if (e.who === "end") return `<p class="at-ln" data-i="${e.i}">${e.text === "done" ? tr("끝남", "Finished") : e.text === "paused" ? tr("일시정지", "Paused") : e.text === "cut" ? tr("끝나기 전에 끊김", "Interrupted before it finished") : tr("실패로 끝남", "Failed")}, ${atCl(e.t)}</p>`;
  return "";
};
/** Tools in a row are one line that opens: "12 steps: Commands 8 · Files read 4". */
function atEntries(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].who !== "tool") { out.push(atEnt(list[i])); continue; }
    const run = [];
    while (i < list.length && list[i].who === "tool") run.push(list[i++]);
    i--;
    const c = {};
    for (const e of run) c[e.name] = (c[e.name] || 0) + 1;
    out.push(`<details class="at-ln" data-i="${run[0].i}" data-tools="${run[0].i}"><summary>${tr(`${run.length}걸음`, `${run.length} step${run.length > 1 ? "s" : ""}`)}: ${esc(atTools(c))}</summary><p></p></details>`);
  }
  return out.join("");
}
const atUrl = (o, what = "tree-chat") => `${what}?${new URLSearchParams(Object.entries(o).filter(([, v]) => v !== "" && v != null))}`;
async function atOpen(sid, agent, at, back) {
  const s = (AT.side = { sid: sid || AT.main, agent, at, back, list: [], here: null });
  const box = $("#at-side");
  box.hidden = false;
  box.innerHTML = `<header><div><h3>${agent ? tr("서브에이전트 세션", "Subagent session") : tr("메인 세션", "Main session")}</h3><p>${tr("읽는 중…", "Reading…")}</p></div><button type="button" class="at-btn" data-at-x>${tr("닫기", "Close")}</button></header><div class="at-body"></div>`;
  atDraw();
  const r = await aGet(atUrl({ session: s.sid, agent, at })).catch(() => ({ error: 1 }));
  if (AT.side !== s) return;
  if (!r.entries) { box.querySelector("header p").textContent = tr("이 대화를 읽지 못했어요.", "Couldn't read this conversation."); return; }
  Object.assign(s, { list: r.entries, from: r.from, total: r.total, here: r.here, role: r.role, tok: r.tok, runs: r.runs, files: r.files });
  atSide();
  const e = s.here != null && box.querySelector(`[data-i="${s.here}"]`), body = box.querySelector(".at-body");
  body.scrollTop = e ? e.offsetTop - body.offsetTop - 12 : body.scrollHeight;
  box.querySelector("[data-at-x]").focus({ preventScroll: true });
}
function atSide() {
  const s = AT.side, box = $("#at-side"), body = box.querySelector(".at-body"), top = body.scrollTop, opened = new Set([...body.querySelectorAll("details[open]")].map(d => d.dataset.i));
  const D = AT.by[s.sid] || AT.others.find(o => o.id === s.sid) || {}, when = s.here != null && s.list.find(e => e.i === s.here);
  const sub = s.agent ? [tr("메인 세션과 따로예요.", "Separate from the main session."), s.files > 1 ? tr(`이 검사는 ${s.runs}번 돌았고, 돌 때마다 세션이 따로예요.`, `This check ran ${s.runs} times, each in a session of its own.`) : s.runs > 1 ? tr(`같은 세션에 일을 ${s.runs}번 받음.`, `It was given ${s.runs} jobs in this same session.`) : ""] : [tr(`나와 에이드, ${atDt(D.start)}부터.`, `You and Aide, since ${atDt(D.start)}.`), when ? tr(`${atDt(when.t)}의 말에서 열었어요.`, `Opened at your request from ${atDt(when.t)}.`) : ""];
  box.querySelector("header").innerHTML = `<div><h3>${s.agent ? `<span class="${atCls(s.role)}">${esc(atRole(s.role))}</span> ${tr("세션", "session")}` : tr("메인 세션", "Main session")}</h3><p>${esc(sub.filter(Boolean).join(" "))}</p><p>${tr("토큰", "Tokens")}: ${atFull(s.tok)}</p></div>${s.back ? `<button type="button" class="at-btn" data-at-back>${tr("뒤로", "Back")}</button>` : ""}<button type="button" class="at-btn" data-at-x>${tr("닫기", "Close")}</button>`;
  const to = s.from + s.list.length;
  body.innerHTML = `${s.from > 0 ? `<button type="button" class="at-btn more" data-at-more="-1">${tr("더 앞 보기", "Show earlier")}</button>` : ""}${atEntries(s.list) || `<p class="at-ln">${tr("아직 기록이 없어요.", "Nothing yet.")}</p>`}${to < s.total ? `<button type="button" class="at-btn more" data-at-more="1">${tr("더 뒤 보기", "Show later")}</button>` : ""}`;
  body.querySelectorAll("details").forEach(d => { if (opened.has(d.dataset.i)) { atFill(d); d.open = true; } });
  body.scrollTop = top;
}
/** The long part of a line goes in only when it is opened. */
function atFill(d) {
  const s = AT.side, p = d.querySelector("p"), i = +d.dataset.i;
  if (!s) return;
  if ("job" in d.dataset) { p.textContent = (s.list.find(e => e.i === i) || {}).text || ""; return; }
  const run = [];
  for (let e = s.list.find(x => x.i === i); e && e.who === "tool"; e = s.list.find(x => x.i === e.i + 1)) run.push(e);
  p.innerHTML = run.map(e => `${esc(atToolName(e.name))}: ${esc(e.text)}`).join("<br>");
}
async function atMore(dir) {
  const s = AT.side, body = $("#at-side .at-body"), h = body.scrollHeight, start = dir < 0 ? Math.max(0, s.from - 60) : s.from + s.list.length;
  const r = await aGet(atUrl({ session: s.sid, agent: s.agent, start, count: dir < 0 ? s.from - start : 60 })).catch(() => null);
  if (AT.side !== s || !r || !r.entries) return;
  s.total = r.total;
  if (dir < 0) { s.list = [...r.entries, ...s.list]; s.from = start; } else s.list = [...s.list, ...r.entries];
  atSide();
  if (dir < 0) body.scrollTop += body.scrollHeight - h;
}

// ----- asking -----
async function atLoad(sid = "") {
  const cur = sid || AT.main, days = [...AT.days].filter(k => cur && k.startsWith(cur + "/")).map(k => k.slice(cur.length + 1));
  const D = AT.by[cur], r = await aGet(atUrl({ session: sid, days: days.join(","), seen: D && days.every(d => D.shown.includes(d)) ? D.v : "" }, "tree")).catch(() => ({ off: true }));
  if (r.same) return;
  if (r.loading || r.none || !r.trees) {
    if (!D && !sid) atPatch($("#at-list"), [{ key: "msg", cls: "at-note", html: r.loading ? tr("기록을 읽는 중이에요. 처음 한 번은 10초쯤 걸려요.", "Reading your records. The first time takes about 10 seconds.") : r.none ? tr("아직 기록이 없어요. 에이드에게 말을 걸면 여기에 나타나요.", "Nothing yet. Say something to Aide and it shows up here.") : tr("기록을 읽지 못했어요. 커맨드 센터를 다시 켜 주세요.", "Couldn't read the records. Restart Command Center.") }]);
    return;
  }
  AT.by[r.id] = r;
  if (!sid) {
    AT.main = r.id; AT.others = r.others || []; AT.gone = r.gone || [];
    if (AT.first) { AT.first = false; for (const t of r.trees) if (t.live) AT.open.add(t.id); }
  }
  atDraw();
}
const atShown = () => !document.hidden && $("#at").offsetParent !== null;
async function atTick() {
  clearTimeout(AT.timer);
  if (!atShown()) { AT.timer = 0; return; } // starts again when the tab is opened or looked at
  if (!AT.play) await atLoad();
  const s = AT.side;
  if (s && s.list.length && s.from + s.list.length >= s.total) { // open at its end: what is said next is added
    const r = await aGet(atUrl({ session: s.sid, agent: s.agent, start: s.from + s.list.length })).catch(() => null);
    if (AT.side === s && r && r.entries && r.entries.length) {
      const body = $("#at-side .at-body"), end = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
      s.list.push(...r.entries); s.total = r.total; s.tok = r.tok;
      atSide();
      if (end) body.scrollTop = body.scrollHeight;
    }
  }
  if (!AT.play && AT.by[AT.main]) atDraw(); // the minutes of what is at work
  clearTimeout(AT.timer);
  AT.timer = setTimeout(atTick, AT.by[AT.main] ? AT_POLL : 1000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && !AT.timer) atTick(); });

function atStop() { clearInterval(AT.playing); AT.play = 0; atDraw(); }
function atPlay(at) {
  const was = AT.play;
  if (was) atStop();
  if (was === at) return;
  const t = Object.values(AT.by).flatMap(D => D.trees).flatMap(x => x.turns).find(q => q.at === at);
  if (!t) return;
  const ts = [...new Set([at + 1000, ...t.jobs.flatMap(atFlat).flatMap(b => [b.start + 1, ...(b.end ? [b.end + 1] : [])])])].sort((a, b) => a - b);
  let i = 0;
  AT.play = at; AT.node = "";
  const step = () => { if (i >= ts.length) return atStop(); AT.clock = ts[i++]; atDraw(); };
  step();
  AT.playing = setInterval(step, 850);
}

/** The box's "Open in Command Center": the request nearest to that moment, opened and marked. */
async function atGoto(want) {
  for (let n = 0; n < 40 && !AT.by[AT.main]; n++) await new Promise(r => setTimeout(r, 500));
  const D = () => AT.by[AT.main], day = atKey(want);
  if (!D()) return;
  if (D().days.some(d => d.day === day) && !D().shown.includes(day)) { AT.days.add(`${AT.main}/${day}`); await atLoad(); }
  const all = D().trees.flatMap(x => x.turns.map(t => ({ x, t })));
  if (!all.length) return;
  const { x, t } = all.reduce((a, b) => (Math.abs(b.t.at - want) < Math.abs(a.t.at - want) ? b : a)), quick = !x.turns.some(q => q.jobs.length);
  AT.flash = x.id;
  if (quick) { AT.quick.add(`${AT.main}/${x.day}`); AT.turn.add(t.at); } else { AT.open.add(x.id); AT.turn.add(t.at); }
  atDraw();
  const go = () => { // its own row, or its card when it is the tree on top; again once the English text has settled
    const el = document.querySelector(`[data-at-turn="${t.at}"]`) || document.querySelector(`[data-k="t${x.id}"]`);
    if (el && Math.abs(el.getBoundingClientRect().top - 90) > 20) window.scrollBy({ top: el.getBoundingClientRect().top - 90, behavior: "instant" });
  };
  go(); setTimeout(go, 700); setTimeout(go, 2000);
  setTimeout(() => { AT.flash = 0; atDraw(); }, 2400);
}

/** An earlier session's days; one with a single day opens at once. */
async function atOld(sid) {
  if (!AT.by[sid]) await atLoad(sid);
  const days = (AT.by[sid] || {}).days || [];
  if (days.length === 1) { AT.days.add(`${sid}/${days[0].day}`); await atLoad(sid); }
}
const atFlip = (set, k) => (set.has(k) ? set.delete(k) : set.add(k));
$("#at").addEventListener("click", e => {
  const img = e.target.closest(".at-d img");
  if (img) { $("#a-zoom img").src = img.src; $("#a-zoom").classList.add("on"); return; }
  const b = e.target.closest("button");
  if (!b) return;
  const x = b.dataset, s = AT.side, card = b.closest("[data-k]");
  if ("atX" in x) { AT.side = null; $("#at-side").hidden = true; return atDraw(); }
  if ("atBack" in x) return atOpen(s.back.sid, s.back.agent, s.back.at, s.back.back);
  if ("atMore" in x) return atMore(+x.atMore);
  if ("atSes" in x) {
    const sid = x.atSid || (s && b.closest("#at-side") ? s.sid : Object.keys(AT.by).find(k => AT.by[k].trees.some(t => t.turns.some(q => q.jobs.flatMap(atFlat).some(j => j.id === x.atAt))))) || AT.main;
    return atOpen(sid, x.atSes, x.atAt || "", b.closest("#at-side") ? s : null);
  }
  if ("atPlay" in x) return atPlay(+x.atPlay);
  if ("atNode" in x) AT.node = AT.node === x.atNode ? "" : x.atNode;
  else if ("atOpen" in x) atFlip(AT.open, +x.atOpen);
  else if ("atTurn" in x) atFlip(AT.turn, +x.atTurn);
  else if ("atQuick" in x) atFlip(AT.quick, x.atQuick);
  else if ("atOld" in x) { atFlip(AT.ses, x.atOld); if (AT.ses.has(x.atOld)) atOld(x.atOld); }
  else if ("atDay" in x) { atFlip(AT.days, x.atDay); const sid = x.atDay.split("/")[0]; if (AT.days.has(x.atDay)) atLoad(sid === AT.main ? "" : sid); }
  else return;
  atDraw();
  if ("atNode" in x && AT.node) card.querySelector(".at-d")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); // a tall tree: what was opened is below it
});
$("#at").addEventListener("toggle", e => { if (e.target.matches("#at-side details") && e.target.open) atFill(e.target); }, true);
document.addEventListener("keydown", e => { if (e.key === "Escape" && AT.side && atShown() && !$("#a-zoom").classList.contains("on")) { AT.side = null; $("#at-side").hidden = true; atDraw(); } });
window.addEventListener("resize", () => atWires());
document.fonts?.ready.then(() => atWires());
// text that is shown in English a moment later changes the size of its box: the lines are drawn again
new ResizeObserver(() => atWires()).observe($("#at-list"));
new MutationObserver(() => atDraw()).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
if (atShown()) atTick();
