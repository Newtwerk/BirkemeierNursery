// History: every change to yard inventory, newest first, plus other changes.
import { api } from '../api.js';
import { session } from '../session.js';
import { h, fill, fmt, chip, signed, formatWhen, openDialog, field, varietySelect, newRequestId, toast } from '../ui.js';
import { render } from '../app.js';

export async function historyView(params) {
  const tab = params.tab === 'other' ? 'other' : 'inventory';
  const root = h('section', { class: 'history' });

  const tabs = h(
    'div',
    { class: 'filters' },
    h('a', { class: 'pill' + (tab === 'inventory' ? ' active' : ''), href: '#/history' }, 'Inventory changes'),
    h('a', { class: 'pill' + (tab === 'other' ? ' active' : ''), href: '#/history?tab=other' }, 'Other changes'),
  );

  if (tab === 'other') {
    const { rows } = await api.changes();
    fill(root,
      tabs,
      h('p', { class: 'muted small' }, 'Box size changes, order edits, status changes, employees and settings.'),
      rows.length
        ? h('ul', { class: 'plain history-list' }, rows.map((r) =>
            h('li', {}, h('span', { class: 'when' }, `${formatWhen(r.created_at)} · ${r.employee_name || ''}`),
              h('div', {}, r.description, r.order_id && [' ', h('a', { href: `#/orders/${r.order_id}`, class: 'link' }, 'Open order')])),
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

  const list = h('ul', { class: 'plain history-list' });
  const moreBtn = h('button', { class: 'btn', onclick: loadMore }, 'Show older');
  function append(items) {
    for (const r of items) list.append(row(r));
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

  fill(root,
    tabs,
    h('div', { class: 'toolbar' }, field('Variety', filter)),
    variety &&
      h('div', { class: 'card total-card' }, chip(variety), h('span', {}, ' in the yard now: '), h('strong', {}, fmt(data.total)),
        h('p', { class: 'muted small' }, 'This total is the sum of every row below (added minus removed).')),
    rows.length ? list : h('p', { class: 'muted center' }, 'No inventory changes yet.'),
    moreBtn,
  );
  return root;
}

function row(r) {
  const canFix = (r.kind === 'packed' || r.kind === 'pack_correction') && r.packing_entry_id && !r.superseded_by && session.can('can_pack');
  return h(
    'li',
    { class: r.superseded_by ? 'struck-row' : '' },
    h('span', { class: 'when' }, `${formatWhen(r.created_at)} · ${r.employee_name}`),
    h(
      'div',
      { class: 'hist-main' },
      chip(session.variety(r.variety_id)),
      h('strong', { class: 'qty ' + (r.quantity < 0 ? 'neg' : 'pos') }, r.quantity ? `${signed(r.quantity)} trees` : 'Box opened'),
      h('span', {}, r.description),
    ),
    h(
      'div',
      { class: 'hist-extra' },
      r.order_id && h('a', { href: `#/orders/${r.order_id}`, class: 'link' }, `Order: ${r.customer_name}`),
      r.superseded_by && h('small', { class: 'muted' }, 'This entry was corrected (see the correction above).'),
      r.entry_note && h('small', { class: 'muted' }, `Reason: ${r.entry_note}`),
      canFix && h('button', { class: 'btn small', onclick: () => fixEntry(r) }, 'Fix this entry'),
    ),
  );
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
      h('p', { class: 'muted small' }, `Originally: ${fmt(r.entry_trees)} trees${custom ? '' : ` (${r.entry_boxes} × ${fmt(r.entry_box_size)})`}. Enter the correct values. Enter 0 boxes or 0 trees if the entry should not have been made.`),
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
