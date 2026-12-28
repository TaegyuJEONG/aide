// Aide's hands for application forms: one pass inside the page, no model.
// scan() reads, apply(ops) carries out a plan, state() is a light read. No click op exists.
// The hands: runs inside the page, one pass, no model. Two entry points:
//   scan()      reads the form: fields, sections with "+ Add" and what one entry asks for. Changes nothing (it opens an
//               entry editor to read it and cancels it again).
//   apply(ops)  carries out a whole plan and returns one short line per op.
// There is no "click this" op and send buttons are never touched, so a plan cannot submit an application.
// Not setTimeout: Chrome throttles timers in a hidden tab to once a minute after 5 minutes; message events are not throttled.
const sleep = (ms) => new Promise((r) => { const end = Date.now() + ms, ch = new MessageChannel(); ch.port1.onmessage = () => (Date.now() >= end ? (ch.port1.close(), r()) : ch.port2.postMessage(0)); ch.port2.postMessage(0); });
const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
const SEND = /^(apply|submit|send|envoyer|postuler|absenden|bewerben)\b/i;
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();
const press = async (e) => { e.scrollIntoView({ block: 'center' }); await sleep(120); for (const k of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) e.dispatchEvent(new MouseEvent(k, { bubbles: true, cancelable: true, view: window })); e.click(); await sleep(350); };
const setValue = (e, v) => { const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; e.focus(); Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, v); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
const key = (e, k) => { for (const t of ['keydown', 'keypress', 'keyup']) e.dispatchEvent(new KeyboardEvent(t, { key: k, code: k, keyCode: k === 'Enter' ? 13 : 27, which: k === 'Enter' ? 13 : 27, bubbles: true, cancelable: true })); };
const overlay = () => [...document.querySelectorAll('.cdk-overlay-pane, [role=listbox], [role=dialog]')].filter(vis).pop() || null;
const closeOverlay = async () => { const b = document.querySelector('.cdk-overlay-backdrop'); if (b) { b.click(); await sleep(250); } if (overlay()) { key(document.activeElement || document.body, 'Escape'); await sleep(250); } };

function labelOf(e) {
  const id = e.getAttribute('id');
  const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
  const lab = (e.labels && e.labels[0]) || byFor || (e.getAttribute('aria-labelledby') && document.getElementById(e.getAttribute('aria-labelledby').split(' ')[0]));
  if (lab) return clean(lab.innerText);
  const box = e.closest('[class*=form-element], [class*=field], fieldset'); const l = box && box.querySelector('label, [class*=label]');
  return clean((l && l.innerText) || e.getAttribute('aria-label') || e.placeholder || '');
}
function fields(root = document) {
  const out = [];
  for (const e of root.querySelectorAll('input:not([type=hidden]):not([type=file]):not([type=search]), textarea, select, [role=button][aria-haspopup]')) {
    if (!vis(e) || e.closest('.cdk-overlay-pane')) continue;
    const drop = e.matches('[role=button][aria-haspopup]');
    const kind = drop ? 'dropdown' : e.type === 'checkbox' ? 'checkbox' : e.getAttribute('role') === 'combobox' ? 'tags' : e.tagName === 'TEXTAREA' ? 'long text' : /\b(mm|dd|yyyy)\b/i.test(e.placeholder || '') ? 'date' : 'text';
    const host = e.closest('[required], .required, [aria-required=true]');
    const tags = kind === 'tags' ? [...(e.closest('[class*=form-element], [class*=field]') || e.parentElement).querySelectorAll('[class*=chip], [class*=tag]')].map((c) => clean(c.innerText)).filter(Boolean) : null;
    out.push({ el: e, label: labelOf(e), kind, required: !!(e.required || e.getAttribute('aria-required') === 'true' || host && host.contains(e) && host !== document.body && host.matches('.required, [required]')),
      value: drop ? clean(e.innerText).replace(/^select$/i, '') : kind === 'checkbox' ? e.checked : kind === 'tags' ? [...new Set(tags)] : e.value, placeholder: e.placeholder || '' });
  }
  return out;
}
const pub = (f) => { const o = { label: f.label, kind: f.kind, value: f.value }; if (f.required) o.required = true; if (f.options) o.options = f.options; if (f.placeholder && f.kind !== 'tags') o.format = f.placeholder; return o; };
function sections() {
  // a section = a block with its own name and an "Add" button that opens an entry editor
  return [...document.querySelectorAll('button')].filter((b) => vis(b) && /^add$/i.test(clean(b.innerText))).map((b) => {
    let box = b.parentElement; for (let i = 0; i < 5 && box && clean(box.innerText).replace(/^add$/i, '').length < 2; i++) box = box.parentElement;
    let name = clean((box.querySelector('[class*=label], h2, h3, h4, legend') || box).innerText).replace(/\s*Add$/i, '').slice(0, 60);
    const wrap = b.closest('[class*=form-element]') || box.parentElement || box;
    const entries = clean(wrap.innerText).replace(name, '').replace(/\bAdd\b/, '').trim();
    return { name, button: b, wrap, entries };
  });
}
const optEls = (ov) => { const all = [...ov.querySelectorAll('[role=option], li, [class*=option]')].filter(vis); return all.filter((o) => !all.some((x) => x !== o && o.contains(x))); };
const leaves = (ov) => optEls(ov).map((o) => clean(o.innerText)).filter(Boolean);
async function options(f) {
  await press(f.el); const ov = overlay(); if (!ov) return null;
  const opts = new Set(); const vp = ov.querySelector('cdk-virtual-scroll-viewport, [class*=scroll]');
  for (let i = 0; i < 12; i++) {   // a virtual list only draws what is on screen: scroll through it
    for (const t of leaves(ov)) opts.add(t);
    if (!vp || opts.size > 40 || vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 2) break;
    vp.scrollTop += vp.clientHeight; vp.dispatchEvent(new Event('scroll')); await sleep(150);
  }
  const more = opts.size > 40 || (vp && vp.scrollHeight > vp.clientHeight * 1.5 && opts.size >= 12);
  await closeOverlay();
  return more ? 'long searchable list: give the exact name, e.g. ' + [...opts].slice(0, 4).join(', ') : [...opts];
}
// File fields: the area around an "Add file" button, or any element whose tag or class says upload. Reports the file shown.
function fileAreas() {
  const set = new Set();
  for (const b of document.querySelectorAll('button')) if (vis(b) && /add file|upload|attach/i.test(clean(b.innerText))) set.add(b.closest('[class*=upload], [class*=form-element]') || b.parentElement.parentElement);
  for (const e of document.querySelectorAll('*')) if (vis(e) && /upload/i.test(e.tagName + ' ' + (typeof e.className === 'string' ? e.className : '')) && !e.closest('button')) set.add(e);
  const list = [...set].filter((e) => ![...set].some((o) => o !== e && o.contains(e)));
  return list.map((box) => { const t = clean(box.innerText); const m = t.match(/[^\s/]+(?:\s[^\s/]+){0,6}\.(pdf|docx?)\b/i);
    return { label: t.split(' ')[0], required: !!box.querySelector('.required, [class*=required]') || /\*/.test(t.slice(0, 20)), state: m ? 'file: ' + m[0] : 'no file' }; });
}
async function scan() {
  await closeOverlay();
  const top = fields(); for (const f of top) if (f.kind === 'dropdown' && !f.value) f.options = await options(f);
  const secs = [];
  for (const s of sections()) {
    const before = new Set(fields().map((f) => f.el)); let schema = null;
    if (!s.button.disabled) {
      await press(s.button); await sleep(500);
      const fresh = fields().filter((f) => !before.has(f.el));
      for (const f of fresh) if (f.kind === 'dropdown') f.options = await options(f);
      schema = fresh.map(pub).map(({ value, ...r }) => r);
      const cancel = [...document.querySelectorAll('button')].find((b) => vis(b) && /^cancel$/i.test(clean(b.innerText))); if (cancel) await press(cancel);
    }
    secs.push({ section: s.name, entries: s.entries || '(none)', one_entry_asks: schema });
  }
  const files = fileAreas();
  const sends = [...document.querySelectorAll('button, input[type=submit]')].filter((b) => vis(b) && SEND.test(clean(b.innerText || b.value))).map((b) => clean(b.innerText || b.value));
  const errors = [...new Set([...document.querySelectorAll('[class*=error], [role=alert]')].filter(vis).map((e) => clean(e.innerText)).filter((t) => t && t.length < 100))];
  return { title: clean((document.querySelector('h1, h2') || {}).innerText), fields: top.filter((f) => !secs.some(() => false)).map(pub), sections: secs, files, send_buttons_only_the_user_presses: sends, messages: errors };
}
function state() {
  const files = fileAreas().map((f) => `${f.label}: ${f.state}`);
  const heads = [...document.querySelectorAll('h1, h2, h3, [class*=title]')].filter(vis).map((e) => clean(e.innerText)).filter((t) => t.length > 12 && t.length < 140);
  return { url: location.href, job: heads[0] || document.title, fields: fields().map(pub).map((f) => ({ [f.label.slice(0, 50)]: f.value, ...(f.required ? { required: true } : {}) })), sections: sections().map((s) => ({ [s.name]: s.entries || '(none)' })), files,
    messages: [...new Set([...document.querySelectorAll('[class*=error], [role=alert]')].filter(vis).map((e) => clean(e.innerText)).filter((t) => t && t.length < 100))] };
}
async function setField(f, value) {
  if (f.kind === 'checkbox') { const want = value === true || /^(true|yes|check)/i.test(String(value)); if (f.el.checked !== want) await press(f.el); return f.el.checked === want ? 'ok' : 'did not change'; }
  if (f.kind === 'dropdown') {
    await press(f.el); const ov = overlay(); if (!ov) return 'the list did not open';
    const search = ov.querySelector('input[type=search], input[role=combobox]'); if (search) { setValue(search, String(value)); await sleep(700); }
    let cands = optEls(ov); let hit = cands.find((o) => same(o.innerText, value));
    const vp = ov.querySelector('cdk-virtual-scroll-viewport, [class*=scroll]');
    for (let i = 0; !hit && !search && vp && i < 12 && vp.scrollTop + vp.clientHeight < vp.scrollHeight - 2; i++) { vp.scrollTop += vp.clientHeight; vp.dispatchEvent(new Event('scroll')); await sleep(150); cands = optEls(ov); hit = cands.find((o) => same(o.innerText, value)); }
    if (!hit) { const seen = [...new Set(cands.map((o) => clean(o.innerText)).filter(Boolean))].slice(0, 12); await closeOverlay(); return `no option is exactly "${value}". Options shown: ${seen.join(' | ') || '(none)'}`; }
    await press(hit); await sleep(250); if (overlay()) await closeOverlay();
    return same(f.el.innerText, value) || clean(f.el.innerText).toLowerCase().includes(clean(value).toLowerCase()) ? 'ok' : `picked, but the field shows "${clean(f.el.innerText)}"`;
  }
  if (f.kind === 'tags') {
    const box = f.el.closest('[class*=form-element], [class*=field]') || f.el.parentElement; const res = [];
    for (const v of [].concat(value)) {
      if (document.documentElement.hasAttribute('data-aide-cancel')) { res.push(`${v}: stopped`); continue; }
      if (clean(box.innerText).toLowerCase().includes(String(v).toLowerCase())) { res.push(`${v}: already there`); continue; }
      setValue(f.el, String(v)); await sleep(600);
      const ov = overlay(); const hit = ov && optEls(ov).find((o) => same(o.innerText, v));
      if (hit) await press(hit); else { key(f.el, 'Enter'); await sleep(300); }
      if (overlay()) await closeOverlay();
      res.push(clean(box.innerText).toLowerCase().includes(String(v).toLowerCase()) ? `${v}: ok` : `${v}: not added`);
    }
    return res.join(', ');
  }
  setValue(f.el, String(value)); f.el.dispatchEvent(new Event('blur', { bubbles: true })); await sleep(200);
  return f.el.value === String(value) ? 'ok' : `the field shows "${f.el.value}"`;
}
// An upload dialog that took the file still has to be confirmed ("Done"). Confirm buttons inside a dialog only; never a send button.
const fileShown = (name) => { const stem = name.replace(/\.[a-z0-9]+$/i, ''); const t = clean(document.body.innerText); return t.includes(name) || t.includes(stem.slice(0, 12)); };
async function confirmUpload(name) {
  for (let i = 0; i < 4; i++) {
    const dlg = [...document.querySelectorAll('[role=dialog], .cdk-overlay-pane')].filter(vis).pop(); if (!dlg) break;
    const done = [...dlg.querySelectorAll('button')].find((b) => vis(b) && !b.disabled && /^(done|ok|save|confirm|upload|attach)$/i.test(clean(b.innerText)) && !SEND.test(clean(b.innerText)));
    if (!done) { await sleep(1500); continue; }
    await press(done); await sleep(1500);
  }
  const open = [...document.querySelectorAll('[role=dialog]')].some(vis);
  return open ? 'the upload dialog is still open' : fileShown(name) ? 'ok: the form shows the file' : 'the dialog closed, but the form does not show the file';
}
const pick = (list, label) => list.find((f) => same(f.label, label)) || list.find((f) => clean(f.label).toLowerCase().startsWith(clean(label).toLowerCase()));
// "stop": Aide sets window.__aideCancel; the hands stop between ops.
async function apply(ops) {
  const out = []; const root = document.documentElement; root.removeAttribute('data-aide-cancel');
  const cancelled = () => root.hasAttribute('data-aide-cancel'); // an attribute: Aide sets it from another script world
  for (const op of ops) {
    if (cancelled()) { out.push({ op: op.op + ' ' + (op.label || op.section || ''), result: 'stopped (the user said stop)' }); continue; }
    try {
      await closeOverlay();
      if (op.op === 'set') { const f = pick(fields(), op.label); out.push({ op: `set ${op.label}`, result: f ? await setField(f, op.value) : 'no such field' }); }
      else if (op.op === 'add_entry') {
        const s = sections().find((x) => same(x.name, op.section)); if (!s) { out.push({ op: `add ${op.section}`, result: 'no such section' }); continue; }
        if (s.button.disabled) { out.push({ op: `add ${op.section}`, result: 'an entry editor is already open' }); continue; }
        const before = new Set(fields().map((f) => f.el)); await press(s.button); await sleep(500);
        const fresh = fields().filter((f) => !before.has(f.el)); const notes = [];
        for (const [label, value] of Object.entries(op.values || {})) { if (document.documentElement.hasAttribute('data-aide-cancel')) break; const f = pick(fresh, label); const r = f ? await setField(f, value) : 'no such field in this entry'; if (r !== 'ok') notes.push(`${label}: ${r}`); }
        const btn = (rx) => [...document.querySelectorAll('button')].find((b) => vis(b) && rx.test(clean(b.innerText)) && !before.has(b));
        if (document.documentElement.hasAttribute('data-aide-cancel')) { const c = btn(/^cancel$/i); if (c) await press(c); out.push({ op: `add ${op.section}`, result: 'stopped before saving (the user said stop)' }); continue; }
        const save = btn(/^save$/i);
        if (!save || save.disabled) { const miss = fields().filter((f) => !before.has(f.el) && f.required && !(Array.isArray(f.value) ? f.value.length : f.value)).map((f) => f.label); const c = btn(/^cancel$/i); if (c) await press(c);
          out.push({ op: `add ${op.section}`, result: `not saved${miss.length ? ': required and empty: ' + miss.join(', ') : ': Save is disabled'}${notes.length ? ' · ' + notes.join(' · ') : ''}` }); continue; }
        await press(save); await sleep(700);
        const still = [...document.querySelectorAll('button')].some((b) => vis(b) && /^save$/i.test(clean(b.innerText)));
        if (still) { const errs = [...new Set([...document.querySelectorAll('[class*=error], [role=alert]')].filter(vis).map((e) => clean(e.innerText)).filter((t) => t && t.length < 80))]; const c = btn(/^cancel$/i); if (c) await press(c);
          out.push({ op: `add ${op.section}`, result: `not saved: ${errs.join(' | ') || 'the editor stayed open'}${notes.length ? ' · ' + notes.join(' · ') : ''}` }); continue; }
        out.push({ op: `add ${op.section}`, result: notes.length ? `saved, but: ${notes.join(' · ')}` : 'saved' });
      }
      else if (op.op === 'upload') {
        // replacing a file: remove the one shown first (a Remove / Delete / trash button inside the file area)
        let b = [...document.querySelectorAll('button')].find((x) => vis(x) && /add file|upload|attach/i.test(clean(x.innerText)));
        if (!b) {
          const isRm = (x) => vis(x) && /remove|delete|trash|supprimer|löschen/i.test(clean(x.innerText) + ' ' + (x.getAttribute('aria-label') || '') + ' ' + x.className + ' ' + (x.getAttribute('data-icon-before') || '') + ' ' + (x.innerHTML.match(/trash|delete/i) || [''])[0]);
          // the smallest box that shows a file name and has a remove button in it
          const areas = [...document.querySelectorAll('*')].filter((e) => vis(e) && /\.(pdf|docx?)\b/i.test(e.innerText || '') && [...e.querySelectorAll('button, [role=button]')].some(isRm));
          const area = areas.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0];
          const rm = area && [...area.querySelectorAll('button, [role=button]')].find(isRm);
          if (rm) { await press(rm); await sleep(800); b = [...document.querySelectorAll('button')].find((x) => vis(x) && /add file|upload|attach/i.test(clean(x.innerText))); }
        }
        if (!b) { out.push({ op: 'upload', result: 'no file button (and no file to remove)' }); continue; }
        await press(b); await sleep(1500);
        const input = document.querySelector('input[type=file]');
        if (!input) { await closeOverlay(); out.push({ op: 'upload', result: 'the file button opened nothing a script can use (no file field, no upload dialog)' }); continue; }
        if (typeof __file === 'undefined') { out.push({ op: 'upload', result: 'no file was given to the hands' }); continue; }
        const dt = new DataTransfer(); dt.items.add(__file); input.files = dt.files; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); await sleep(3000);
        out.push({ op: 'upload', result: await confirmUpload(__file.name) });
      }
      else out.push({ op: op.op, result: 'unknown op (use set, add_entry, upload)' });
    } catch (e) { out.push({ op: op.op + ' ' + (op.label || op.section || ''), result: 'error: ' + String(e && e.message || e).slice(0, 120) }); }
  }
  await closeOverlay();
  return out;
}
