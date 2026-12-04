// Small building blocks used by every screen.

// h('button', { class: 'big', onclick }, 'Save') -> <button class="big">Save</button>
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') for (const [p, x] of Object.entries(v)) p.startsWith('--') ? el.style.setProperty(p, x) : (el.style[p] = x);
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export const fmt = (n) => Number(n || 0).toLocaleString('en-US');

// "4 boxes of 500". The site never writes counts with a times sign.
export const boxesOf = (n, size) => `${fmt(n)} box${Number(n) === 1 ? '' : 'es'} of ${fmt(size)}`;
// Older saved notes say "4 × 500"; show them the same way.
export const noTimes = (text) => String(text ?? '').replace(/(\d[\d,]*) ?[×x] ?(\d[\d,]*)/g, (_, n, s) => boxesOf(n.replace(/,/g, ''), s.replace(/,/g, '')));

export function signed(n) {
  return (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
}

// Dark or light text so the variety name is readable on its color.
export function textOn(hex) {
  const c = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1a1a1a' : '#ffffff';
}

// A colored label that always shows the variety's name (never color alone).
export function chip(variety, extra = '') {
  if (!variety) return h('span', { class: 'chip' }, 'Unknown');
  return h(
    'span',
    { class: 'chip ' + extra, style: { background: variety.color_hex, color: textOn(variety.color_hex) } },
    variety.name,
  );
}

export function dot(variety) {
  return h('span', { class: 'dot', style: { background: variety ? variety.color_hex : '#ccc' }, title: variety?.color_name });
}

export function formatWhen(iso) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== today.getFullYear()) opts.year = 'numeric';
  return `${d.toLocaleDateString([], opts)}, ${time}`;
}

export function formatDate(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  // The year shows only when it isn't this year, so a wrong year stands out.
  const opts = { weekday: 'short', month: 'short', day: 'numeric' };
  if (y !== new Date().getFullYear()) opts.year = 'numeric';
  return new Date(y, m - 1, d).toLocaleDateString([], opts);
}

// "Tue, Dec 10", or a range "Tue, Dec 10 to Thu, Dec 12".
export function formatPickup(o) {
  if (!o?.pickup_date) return '';
  return o.pickup_end && o.pickup_end !== o.pickup_date ? `${formatDate(o.pickup_date)} to ${formatDate(o.pickup_end)}` : formatDate(o.pickup_date);
}

export function newRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

let toastTimer;
export function toast(message, kind = 'ok') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = 'toast'), kind === 'error' ? 6000 : 3000);
}

// A simple pop-up form. Resolves with the result of onConfirm, or null if cancelled.
// onConfirm may throw to show an error and keep the dialog open.
export function openDialog({ title, body, confirmLabel = 'Save', cancelLabel = 'Cancel', danger = false, onConfirm, className = '' }) {
  return new Promise((resolve) => {
    const error = h('p', { class: 'error' });
    const confirm = h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, type: 'submit' }, confirmLabel);
    const form = h(
      'form',
      { method: 'dialog' },
      h('h2', {}, title),
      body,
      error,
      h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => close(null) }, cancelLabel), confirm),
    );
    const dialog = h('dialog', { class: className }, form);
    function close(value) {
      dialog.close();
      dialog.remove();
      resolve(value);
    }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      confirm.disabled = true;
      error.textContent = '';
      try {
        close(onConfirm ? (await onConfirm()) ?? true : true);
      } catch (err) {
        error.textContent = err.message;
        confirm.disabled = false;
      }
    });
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(null);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'label' }, label), input, hint && h('span', { class: 'hint' }, hint));
}

export function varietySelect(selectedId, { includeInactiveId, onchange } = {}, varieties) {
  const select = h('select', { onchange });
  select.append(h('option', { value: '' }, 'Choose variety…'));
  for (const v of varieties) {
    if (!v.active && v.id !== includeInactiveId) continue;
    select.append(h('option', { value: v.id, selected: v.id === selectedId }, `${v.name} (${v.color_name})`));
  }
  return select;
}

export function loading() {
  return h('p', { class: 'muted center' }, 'Loading…');
}

export function errorBox(err, retry) {
  return h('div', { class: 'card error-card' }, h('p', {}, err.message), retry && h('button', { class: 'btn', onclick: retry }, 'Try again'));
}

// Replaces an element's contents, skipping empty (null/false) parts like h() does.
export function fill(el, ...children) {
  el.replaceChildren();
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

// "Which bank box did you open?" for a variety with more than one box size in the yard,
// asked when packing custom trees needs a new box opened. choice: from the server's
// boxChoices. Nothing is picked at first: value() is null until someone taps one.
export function openedBoxQuestion(choice) {
  const name = `open-${choice.variety_id}-${Math.random().toString(36).slice(2)}`;
  const radios = choice.options.map((o) => h('input', { type: 'radio', name, value: JSON.stringify(o.mix) }));
  return {
    varietyId: choice.variety_id,
    name: choice.name,
    value: () => { const r = radios.find((x) => x.checked); return r ? JSON.parse(r.value) : null; },
    node: h('fieldset', { class: 'open-box-q' },
      h('legend', {}, h('span', { class: 'dot', style: { background: choice.color_hex } }), ` Which ${choice.name} bank box did you open?`),
      choice.options.map((o, i) => h('label', { class: 'check-line' }, radios[i], o.label))),
  };
}

// Every note box on the site grows downward to show all of its text as it wraps,
// instead of cutting it off or scrolling inside the box.
export function growTextarea(el) {
  el.style.height = 'auto';
  if (el.scrollHeight) el.style.height = `${el.scrollHeight + 2}px`; // 0 while hidden: leave it
}
export function autoGrowTextareas() {
  const growAll = (root) => root.querySelectorAll?.('textarea').forEach(growTextarea);
  document.addEventListener('input', (e) => { if (e.target.tagName === 'TEXTAREA') growTextarea(e.target); });
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.tagName === 'TEXTAREA') growTextarea(n); else growAll(n);
    }
  }).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', () => growAll(document));
}
