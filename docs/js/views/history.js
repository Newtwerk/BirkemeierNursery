// History: every change to yard inventory, newest first, plus other changes.
import { api } from '../api.js';
import { session } from '../session.js';
import { h, fill, fmt, chip, dot, signed, formatWhen, openDialog, field, varietySelect, newRequestId, toast, boxesOf, noTimes } from '../ui.js';
import { render } from '../app.js';

export async function historyView(params) {
  const tab = ['other', 'orders'].includes(params.tab) ? params.tab : 'inventory';
  const root = h('section', { class: 'history' });

  const tabs = h(
    'div',
    { class: 'filters' },
    h('a', { class: 'pill' + (tab === 'inventory' ? ' active' : ''), href: '#/history' }, 'Inventory changes'),
    h('a', { class: 'pill' + (tab === 'orders' ? ' active' : ''), href: '#/history?tab=orders' }, 'Order changes'),
    h('a', { class: 'pill' + (tab === 'other' ? ' active' : ''), href: '#/history?tab=other' }, 'Other changes'),
  );

  if (tab === 'orders') {
    const { rows } = await api.changes({ kind: 'orders' });
    const label = { order_created: 'Created', order_status: 'Status', order_contents: 'Contents', order_details: 'Details', order_deleted: 'Deleted' };
    fill(root,
      tabs,
      h('p', { class: 'muted small' }, 'Every customer order that was created, edited, moved to a new status or deleted. Tap a line to open the order.'),
      rows.length
        ? h('div', { class: 'hist-wrap' }, h('table', { class: 'order-log' },
            h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Who'), h('th', {}, 'Order'), h('th', {}, 'Change'))),
            h('tbody', {}, rows.map((r) =>
              h('tr', { class: r.order_id && r.action !== 'order_deleted' ? 'link-row' : '', onclick: () => r.order_id && r.action !== 'order_deleted' && (location.hash = `#/orders/${r.order_id}`) },
                h('td', { class: 'when' }, formatWhen(r.created_at)),
                h('td', {}, r.employee_name || ''),
                h('td', {}, h('strong', {}, r.customer_name || '')),
                h('td', {}, h('span', { class: 'tag tag-' + r.action }, label[r.action] || 'Edited'), ' ', noTimes(r.description).replace(/^Order created for [^.]*\. /, '')))))))
        : h('p', { class: 'muted center' }, 'No order changes yet.'),
    );
    return root;
  }

  if (tab === 'other') {
    const { rows } = await api.changes({ kind: 'other' });
    fill(root,
      tabs,
      h('p', { class: 'muted small' }, 'Box size changes, deleted history, employees and settings. Order changes have their own tab.'),
      rows.length
        ? h('ul', { class: 'plain history-list' }, rows.map((r) =>
            h('li', {}, h('span', { class: 'when' }, `${formatWhen(r.created_at)} · ${r.employee_name || ''}`),
              h('div', {}, noTimes(r.description), r.order_id && [' ', h('a', { href: `#/orders/${r.order_id}`, class: 'link' }, 'Open order')])),
          ))
        : h('p', { class: 'muted center' }, 'Nothing yet.'),
    );
    return root;
  }

  const query = {};
  if (params.variety_id) query.variety_id = params.variety_id;
  const data = await api.history(query);
  const rows = data.rows;
  const variety = params.variety_id ? session.variety(params.variety_id) : null;

  const filter = varietySelect(variety?.id ?? null, {
    includeInactiveId: variety?.id,
    onchange: (e) => (location.hash = e.target.value ? `#/history?variety_id=${e.target.value}` : '#/history'),
  }, session.varieties);
  filter.options[0].textContent = 'All varieties';

  const body = h('tbody');
  const table = h(
    'table',
    { class: 'hist-table' },
    h('colgroup', {}, h('col', { class: 'c-when' }), h('col', { class: 'c-var' }), h('col', { class: 'c-num' }), h('col', { class: 'c-who' }), h('col')),
    h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Variety'), h('th', { class: 'num' }, 'Trees'), h('th', {}, 'Who'), h('th', {}, 'What'))),
    body,
  );
  const moreBtn = h('button', { class: 'btn', onclick: loadMore }, 'Show older');
  function append(items) {
    for (const r of items) body.append(...row(r));
  }
  async function loadMore() {
    moreBtn.disabled = true;
    try {
      const older = await api.history({ ...query, before_id: rows[rows.length - 1].id });
      rows.push(...older.rows);
      append(older.rows);
      moreBtn.hidden = !older.more;
    } catch (err) {
      toast(err.message, 'error');
    }
    moreBtn.disabled = false;
  }
  append(rows);
  moreBtn.hidden = !data.more;

  const admin = session.can('is_admin');
  fill(root,
    tabs,
    h('div', { class: 'toolbar' }, field('Variety', filter),
      admin && h('button', { class: 'btn small danger-outline', onclick: clearHistory }, 'Clear history…')),
    variety &&
      h('div', { class: 'card total-card' }, chip(variety), h('span', {}, ' in the yard now: '), h('strong', {}, fmt(data.total)),
        h('p', { class: 'muted small' }, 'This total is the sum of every row below (added minus removed).')),
    rows.length
      ? [h('p', { class: 'muted small hist-tip' }, 'Tap a line for details' + (admin ? ', Fix or Delete.' : ' or to fix it.')), h('div', { class: 'hist-wrap' }, table)]
      : h('p', { class: 'muted center' }, 'No inventory changes yet.'),
    moreBtn,
  );
  return root;
}

// "8:27a" for today, "11/27" for older days (full date and time when the row is opened).
function shortWhen(iso) {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?([AP])M/i, (_, x) => x.toLowerCase());
  }
  const opts = { month: 'numeric', day: 'numeric' };
  if (d.getFullYear() !== today.getFullYear()) opts.year = '2-digit';
  return d.toLocaleDateString([], opts);
}

// Shorter wording for the one-line view; the full text shows when the row is opened.
function shortWhat(r) {
  const d = noTimes(r.description);
  if (r.kind === 'packed') return d.replace(/ = [\d,]+ trees$/, '').replace(/ trees \(custom quantity\)$/, ' (custom)');
  return d.replace(/^Inventory adjustment/, 'Adjustment');
}

// One compact line per change. Tap a line to see everything about it.
function row(r) {
  const isPacking = !!r.packing_entry_id;
  const canFix = (r.kind === 'packed' || r.kind === 'pack_correction') && isPacking && !r.superseded_by && session.can('can_pack');
  const canDelete = session.can('is_admin') && (isPacking || r.kind === 'adjustment');
  const v = session.variety(r.variety_id);
  const detail = h(
    'tr',
    { class: 'hist-detail', hidden: true },
    h(
      'td',
      { colspan: 5 },
      h('div', {}, h('strong', {}, formatWhen(r.created_at)), ` · ${r.employee_name}`),
      h('div', {}, noTimes(r.description)),
      r.superseded_by && h('div', { class: 'muted' }, 'This entry was corrected (see the newer row).'),
      r.entry_note && h('div', { class: 'muted' }, `Reason: ${r.entry_note}`),
      (r.order_id || canFix || canDelete) &&
        h(
          'div',
          { class: 'hist-acts' },
          r.order_id && h('a', { href: `#/orders/${r.order_id}`, class: 'btn small' }, `Open order: ${r.customer_name}`),
          canFix && h('button', { class: 'btn small', onclick: () => fixEntry(r) }, 'Fix this entry'),
          canDelete && h('button', { class: 'btn small danger-outline', onclick: () => deleteEntry(r) }, 'Delete'),
        ),
    ),
  );
  const line = h(
    'tr',
    {
      class: 'hist-line' + (r.superseded_by ? ' struck-row' : ''),
      onclick: () => {
        detail.hidden = !detail.hidden;
        line.classList.toggle('open', !detail.hidden);
      },
    },
    h('td', { class: 'when' }, shortWhen(r.created_at)),
    h('td', { class: 'var' }, dot(v), v ? v.name : r.variety_name),
    h('td', { class: 'num ' + (r.quantity < 0 ? 'neg' : r.quantity > 0 ? 'pos' : '') }, r.quantity ? signed(r.quantity) : 'Opened'),
    h('td', { class: 'who' }, r.employee_name),
    h('td', { class: 'what' }, shortWhat(r)),
  );
  return [line, detail];
}

// Administrators only. Deletes a packing entry (with its fixes) or a manual adjustment.
async function deleteEntry(r) {
  const isPacking = !!r.packing_entry_id;
  const ok = await openDialog({
    title: 'Delete this entry?',
    body: [
      h('p', {}, h('strong', {}, `${r.employee_name}: ${noTimes(r.description)}`)),
      h('p', { class: 'muted small' }, isPacking
        ? 'The packing entry and any fixes to it are removed, and their trees come off the yard total. This cannot be undone. A note is kept under "Other changes".'
        : 'The adjustment is removed and the yard total goes back. This cannot be undone. A note is kept under "Other changes".'),
    ],
    confirmLabel: 'Delete',
    danger: true,
    onConfirm: () => api.deleteHistory(r.id),
  });
  if (ok) toast('Entry deleted');
  render();
}

// Administrators only. Clears packing history, or everything to start fresh.
async function clearHistory() {
  let scope = 'packing';
  const option = (value, title, text) =>
    h('label', { class: 'radio-card' },
      h('input', { type: 'radio', name: 'scope', value, checked: value === scope, onchange: () => (scope = value) }),
      h('span', {}, h('strong', {}, title), h('br'), h('small', { class: 'muted' }, text)));
  const confirmBox = h('input', { type: 'text', autocapitalize: 'characters', autocomplete: 'off', placeholder: 'CLEAR' });
  const ok = await openDialog({
    title: 'Clear history',
    body: [
      option('packing', 'Packing history only', 'Removes every packing entry and fix. Their trees come off the yard totals. Orders and manual adjustments stay.'),
      option('everything', 'Everything (start fresh)', 'Removes all packing, orders, adjustments and changes. Every variety goes back to 0 trees. Employees, varieties and settings stay.'),
      field('Type CLEAR to confirm', confirmBox, 'This cannot be undone.'),
    ],
    confirmLabel: 'Clear',
    danger: true,
    onConfirm: () => {
      if (confirmBox.value.trim().toUpperCase() !== 'CLEAR') throw new Error('Type CLEAR in the box to confirm.');
      return api.clearHistory(scope);
    },
  });
  if (ok) toast('History cleared');
  render();
}

// Correcting a packing entry: the original stays in History, and the difference
// is recorded as a new row.
async function fixEntry(r) {
  let varietyId = r.entry_variety_id;
  const select = varietySelect(varietyId, { includeInactiveId: varietyId, onchange: (e) => (varietyId = Number(e.target.value)) }, session.varieties);
  const custom = r.entry_boxes == null;
  const boxes = h('input', { type: 'number', inputMode: 'numeric', min: 0, value: r.entry_boxes ?? '' });
  const size = h('input', { type: 'number', inputMode: 'numeric', min: 1, value: r.entry_box_size ?? session.variety(varietyId)?.standard_box_size });
  const trees = h('input', { type: 'number', inputMode: 'numeric', min: 0, value: custom ? r.entry_trees : '' });
  const reason = h('input', { type: 'text', maxLength: 300, placeholder: 'e.g. miscounted boxes' });
  const requestId = newRequestId();

  const ok = await openDialog({
    title: 'Fix packing entry',
    body: [
      h('p', { class: 'muted small' }, `Originally: ${fmt(r.entry_trees)} trees${custom ? '' : ` (${boxesOf(r.entry_boxes, r.entry_box_size)})`}. Enter the correct values. Enter 0 boxes or 0 trees if the entry should not have been made.`),
      field('Variety', select),
      custom ? field('Number of trees', trees) : [field('Number of boxes', boxes), field('Trees per box', size)],
      field('Reason (optional)', reason),
    ],
    confirmLabel: 'Save correction',
    onConfirm: () => {
      if (!varietyId) throw new Error('Choose a variety.');
      const body = { request_id: requestId, variety_id: varietyId, reason: reason.value };
      // 0 boxes means "remove this entry": send it as 0 trees.
      if (custom || Number(boxes.value) === 0) body.custom_trees = custom ? Number(trees.value) : 0;
      else Object.assign(body, { boxes: Number(boxes.value), box_size: Number(size.value) });
      return api.correctPacking(r.packing_entry_id, body);
    },
  });
  if (ok) toast('Correction saved');
  render();
}
