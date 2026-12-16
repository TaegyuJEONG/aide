(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const labelOf = (e) => {
    const byId = (ids) => (ids || '').split(' ').map((id) => (document.getElementById(id) || {}).innerText || '').join(' ');
    const l = (e.labels && e.labels[0] && e.labels[0].innerText) || e.getAttribute('aria-label') || byId(e.getAttribute('aria-labelledby'))
      || (e.closest('fieldset') && e.closest('fieldset').querySelector('legend') && e.closest('fieldset').querySelector('legend').innerText) || '';
    if (clean(l)) return clean(l);
    let p = e.parentElement; for (let i = 0; i < 5 && p; i++, p = p.parentElement) { const lab = p.querySelector('label, legend, [class*=label], [class*=title]'); if (lab && clean(lab.innerText) && clean(lab.innerText).length < 160) return clean(lab.innerText); }
    return e.name || e.placeholder || '';
  };
  const pickedValue = (e) => {
    // custom selects keep the chosen value in a sibling element: react-select, ng-select, select2, choices, vue-select, mui …
    let p = e; for (let i = 0; i < 4 && p.parentElement; i++) { p = p.parentElement;
      if (p.querySelectorAll('input:not([type=hidden]), select, textarea').length > 1) break;
      const v = p.querySelector('[class*=singleValue], [class*=single-value], [class*=multiValue], [class*=multi-value], .ng-value, .select2-selection__rendered, .choices__item--selectable, .vs__selected, [class*=MuiSelect-select], [class*=selected-value], [class*=selectedValue]');
      if (v && clean(v.innerText)) return clean([...p.querySelectorAll('[class*=singleValue], [class*=single-value], [class*=multiValue], [class*=multi-value], .ng-value, .select2-selection__rendered, .choices__item--selectable, .vs__selected, [class*=MuiSelect-select], [class*=selected-value], [class*=selectedValue]')].map((x) => x.innerText).join(', ')).slice(0, 80); }
    return '';
  };
  const shownValue = (e, label) => {
    // the smallest container around the control whose text is more than the label: its text minus the label is the value
    let p = e; for (let i = 0; i < 4 && p.parentElement; i++) { p = p.parentElement;
      if (p.querySelectorAll('input:not([type=hidden]), select, textarea, button[aria-expanded], [role=combobox]').length > 1) return ''; // reached other fields
      const t = clean(p.innerText); if (t && t !== label && t.length < 200 && t.includes(label.slice(0, 20))) { const v = clean(t.replace(label, '')); return /^(select|choose|please select|--|\.\.\.)/i.test(v) ? '' : v.slice(0, 80); } }
    return '';
  };
  const out = [], seen = new Set();
  const ctrls = [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=search]), select, textarea, [role=combobox], [aria-haspopup=listbox], [role=radiogroup], [role=switch], button[aria-expanded]:not(nav button):not(header button), [role=button][aria-expanded]')].filter((e) => !e.closest('nav, header, footer, [role=menu], [role=menubar], [role=tablist]'));
  for (const e of ctrls) {
    if (!vis(e) && e.type !== 'file') continue;
    const label = labelOf(e).slice(0, 120); let value = '';
    if (e.type === 'radio') { const g = e.name ? [...document.querySelectorAll('input[type=radio][name="' + e.name + '"]')] : [e]; const on = g.find((x) => x.checked); value = on ? clean((on.labels && on.labels[0] && on.labels[0].innerText) || on.value) : ''; }
    else if (e.type === 'checkbox') value = e.checked ? 'checked' : '';
    else if (e.type === 'file') value = e.files && e.files.length ? e.files[0].name : shownValue(e, label).match(/[\w .()-]+\.(pdf|docx?)/i)?.[0] || '';
    else if (e.tagName === 'SELECT') value = e.selectedOptions[0] && e.selectedIndex > 0 ? clean(e.selectedOptions[0].text) : '';
    else if (e.getAttribute('role') === 'radiogroup') { const on = e.querySelector('[aria-checked=true], [aria-selected=true]'); value = on ? clean(on.innerText) : ''; }
    else if (/^(INPUT|TEXTAREA)$/.test(e.tagName) && e.getAttribute('role') !== 'combobox') value = clean(e.value) || pickedValue(e);
    else value = clean(e.getAttribute('aria-valuetext') || e.value || '') || pickedValue(e) || shownValue(e, label);
    const req = e.required || e.getAttribute('aria-required') === 'true' || /\*\s*$/.test(label);
    const key = label + '|' + (e.name || '');
    if (seen.has(key)) continue; seen.add(key);
    out.push((req ? '* ' : '') + (label || '(no label)') + ' = ' + (value || '(empty)') + (e.getAttribute('aria-invalid') === 'true' ? '  [invalid]' : ''));
  }
  // attachments shown only as text (no file input in the DOM): a file name near a resume / CV label
  for (const el of document.querySelectorAll('*')) {
    if (el.children.length || !vis(el)) continue; const t = clean(el.textContent);
    if (!/^[\w .()\[\]-]{3,90}\.(pdf|docx?|rtf|odt)$/i.test(t)) continue;
    let p = el, lab = ''; for (let i = 0; i < 6 && p; i++, p = p.parentElement) { const m = clean(p.innerText).match(/(resume|résumé|cv|curriculum|lebenslauf|cover letter|lettre)/i); if (m) { lab = m[1]; break; } }
    const key = 'file|' + t; if (seen.has(key)) continue; seen.add(key); out.push((lab || 'attached file') + ' = ' + t);
  }
  // option cards (role=radio / aria-checked) outside a radiogroup: report the checked one
  const cards = [...document.querySelectorAll('[role=radio][aria-checked=true]')].filter((c) => !c.closest('[role=radiogroup]'));
  for (const c of cards) out.push('chosen option = ' + clean(c.innerText).slice(0, 80));
  return out.join('\n');
})()