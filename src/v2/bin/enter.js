(() => {
  // The way into the application from the page the user is on: the buttons / links / tabs that open the form
  // ("Apply", "Easy Apply", "Apply on company website", "Postuler", "Jetzt bewerben" …), best first. Each one is marked
  // data-aide-enter="N" so the hand can click it without a snapshot. Reads and marks only; clicks nothing.
  // Why: 2026-11-25, four real runs spent 5-6 tool calls (10 s) finding this button before the first click.
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const WORD = /\b(apply|postuler|postule|candidater|candidature|bewerben|bewerbung|solliciteer|solliciteren|aplicar|candidatar|candidati)\b|지원/i;
  const START = /^(easy |quick |1-click |one-click |jetzt |nu |je |i'?m interested|start )?(apply|postuler|postule|candidater|bewerben|solliciteer|solliciteren|aplicar|지원)/i;
  document.querySelectorAll('[data-aide-enter]').forEach((e) => e.removeAttribute('data-aide-enter'));
  const here = location.host.replace(/^www\./, '');
  const found = [];
  for (const e of document.querySelectorAll('a[href], button, [role=button], [role=link], [role=tab], input[type=submit], input[type=button]')) {
    const text = clean(e.innerText || e.value), aria = clean(e.getAttribute('aria-label'));
    const label = START.test(aria) || !text ? aria || text : text;
    if (!label || label.length > 60 || !WORD.test(label) || !vis(e)) continue;
    if (e.disabled || e.getAttribute('aria-disabled') === 'true') continue;
    if (e.matches('input[type=checkbox], input[type=radio]') || e.closest('label, [role=menu], [role=listbox], [role=option]')) continue; // filters ("Easy Apply" filter chip), menus
    const form = e.closest('form'); // a button inside a form that shows inputs SENDS that form; it is not the way in
    if (form && [...form.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=search]), textarea')].some(vis)) continue;
    const r = e.getBoundingClientRect();
    const href = e.tagName === 'A' ? e.href : '';
    let to = ''; // where a link leads, when it leaves this site (LinkedIn wraps it: /safety/go/?url=<real>)
    try { const u = new URL(href); const real = u.searchParams.get('url'); const t = new URL(real && /^https?:/.test(real) ? real : href); if (t.host.replace(/^www\./, '') !== here) to = t.href; } catch {}
    const onScreen = r.bottom > 0 && r.top < innerHeight;
    const chrome = !!e.closest('nav, footer, [role=navigation], [role=alert], [aria-live]'); // site menus, notification toasts ("Clicked apply")
    const score = (START.test(label) ? 4 : 0) + (onScreen ? 2 : 0) + (chrome ? -3 : 0) + (e.getAttribute('role') === 'tab' ? 0 : 1) + Math.min(1, (r.width * r.height) / 20000);
    found.push({ e, label, to, score, tab: e.getAttribute('role') === 'tab', kind: e.tagName === 'A' || e.getAttribute('role') === 'link' ? 'link' : e.getAttribute('role') === 'tab' ? 'tab' : 'button', newTab: e.target === '_blank' });
  }
  found.sort((a, b) => b.score - a.score);
  const out = [], seen = new Set();
  for (const f of found) {
    if (f.score < 4) continue; // the label must START like "apply": "Clicked apply", "How to apply for visas" are not the way in
    const key = f.label.toLowerCase() + '|' + f.to; if (seen.has(key)) continue; seen.add(key);
    f.e.setAttribute('data-aide-enter', String(out.length + 1));
    out.push({ n: out.length + 1, kind: f.kind, label: f.label, to: f.to, newTab: f.newTab });
    if (out.length === 3) break;
  }
  return JSON.stringify(out);
})()
