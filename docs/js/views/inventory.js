// Inventory: what is physically in the yard right now, by variety.
import { api } from '../api.js';
import { session } from '../session.js';
import { h, fmt, chip, toast, openDialog, field, newRequestId } from '../ui.js';
import { refresh } from '../app.js';

export async function inventoryView() {
  const { inventory } = await api.inventory();
  const rows = inventory
    .map((r) => ({ ...r, variety: session.variety(r.variety_id) }))
    .filter((r) => r.variety && (r.variety.active || r.in_yard || r.reserved_bank || r.totes_to_pack));

  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  const totalYard = sum('in_yard');
  const totalReserved = sum('reserved_bank') + sum('totes_to_pack');

  return h(
    'section',
    { class: 'inventory' },
    h(
      'div',
      { class: 'summary' },
      h('div', {}, h('span', { class: 'label' }, 'Trees in the yard'), h('strong', {}, fmt(totalYard))),
      h('div', {}, h('span', { class: 'label' }, 'Promised to orders'), h('strong', {}, fmt(totalReserved))),
      h('div', {}, h('span', { class: 'label' }, 'Not promised'), h('strong', {}, fmt(totalYard - totalReserved))),
    ),
    h('div', { class: 'inv-grid' }, rows.map(card)),
    h(
      'p',
      { class: 'muted small' },
      '“In the yard” counts every tree physically here, including bank boxes waiting for pickup. ',
      'Trees for a custom box are taken out when its order is marked Packed. Bank boxes are taken out when their order is marked Delivered.',
    ),
  );
}

// Small table of full bank boxes by size, with how many are promised to orders.
function boxTable(boxes, reservedBoxes, loose, opened) {
  const sizes = [...new Set([...boxes, ...reservedBoxes].map((b) => b.box_size))].sort((a, b) => b - a);
  const count = (list, size) => list.find((b) => b.box_size === size)?.boxes || 0;
  const rows = sizes.map((size) => {
    const n = count(boxes, size);
    const promised = count(reservedBoxes, size);
    return h('tr', {}, h('td', {}, `${fmt(size)} trees`), h('td', {}, fmt(n)), h('td', {}, fmt(n * size)), h('td', {}, promised ? fmt(promised) : '–'));
  });
  if (loose < 0) {
    rows.push(h('tr', { class: 'neg' }, h('td', { colSpan: 2 }, 'Missing trees'), h('td', {}, fmt(loose)), h('td', {}, '')));
  } else if (loose > 0) {
    const label = opened ? (opened === 1 ? 'Opened box' : `${opened} opened boxes`) : 'Loose trees';
    rows.push(h('tr', { class: 'muted' }, h('td', { colSpan: 2 }, label), h('td', {}, fmt(loose)), h('td', {}, '')));
  }
  if (!rows.length) return h('p', { class: 'muted small' }, 'No bank boxes in the yard.');
  const total = boxes.reduce((s, b) => s + b.boxes, 0);
  return h(
    'table',
    { class: 'box-table' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Bank box'), h('th', {}, 'Boxes'), h('th', {}, 'Trees'), h('th', {}, 'For orders'))),
    h('tbody', {}, rows),
    rows.length > 1 && h('tfoot', {}, h('tr', {}, h('td', {}, 'Total'), h('td', {}, fmt(total)), h('td', {}, fmt(boxes.reduce((s, b) => s + b.boxes * b.box_size, 0) + loose)), h('td', {}, ''))),
  );
}

function card(r) {
  const v = r.variety;
  // Real bank boxes by size, as packed (and minus those delivered).
  const recorded = r.bank_boxes.map((b) => ({ ...b }));
  let loose = r.in_yard - recorded.reduce((s, b) => s + b.boxes * b.box_size, 0);
  // Custom boxes are filled by taking trees out of a bank box. When more trees have left
  // than the loose ones, show that many bank boxes as opened (standard size first, then
  // the largest) and the trees still in them as an open box.
  let opened = 0;
  const order = [...recorded].sort((a, b) => (a.box_size === v.standard_box_size ? -1 : b.box_size === v.standard_box_size ? 1 : b.box_size - a.box_size));
  for (const b of order) {
    while (loose < 0 && b.boxes > 0) {
      b.boxes -= 1;
      opened += 1;
      loose += b.box_size;
    }
  }
  const boxes = recorded.filter((b) => b.boxes > 0);
  const reserved = r.reserved_bank + r.totes_to_pack;
  const available = r.in_yard - reserved;

  return h(
    'article',
    { class: 'inv-card', style: { borderLeftColor: v.color_hex } },
    h('div', { class: 'inv-head' }, chip(v), !v.active && h('small', { class: 'muted' }, ' (removed)')),
    h('div', { class: 'inv-main' }, h('strong', { class: r.in_yard < 0 ? 'neg' : '' }, fmt(r.in_yard)), h('span', {}, ' trees in yard')),
    boxTable(boxes, r.reserved_boxes, loose, opened),
    h('div', { class: 'muted small' }, `Standard box: ${fmt(v.standard_box_size)} trees`),
    reserved > 0 &&
      h(
        'dl',
        { class: 'inv-detail' },
        r.reserved_bank > 0 && [h('dt', {}, 'Trees in bank boxes for orders'), h('dd', {}, fmt(r.reserved_bank))],
        r.totes_to_pack > 0 && [h('dt', {}, 'Trees still to pack into custom boxes'), h('dd', {}, fmt(r.totes_to_pack))],
        h('dt', {}, 'Trees not promised'),
        h('dd', { class: available < 0 ? 'neg' : '' }, fmt(available)),
      ),
    available < 0 && h('p', { class: 'warn small' }, 'More trees are promised than are in the yard.'),
    h(
      'div',
      { class: 'inv-actions' },
      h('a', { class: 'btn small', href: `#/history?variety_id=${v.id}` }, 'History'),
      session.can('can_pack') && h('button', { class: 'btn small', onclick: () => changeBoxSize(v) }, 'Box size'),
      session.can('can_manage_orders') && h('button', { class: 'btn small', onclick: () => adjust(v, r) }, 'Adjust count'),
    ),
  );
}

async function changeBoxSize(v) {
  const input = h('input', { type: 'number', inputMode: 'numeric', min: 1, value: v.standard_box_size, required: true });
  const ok = await openDialog({
    title: `${v.name} standard box size`,
    body: [
      field('Trees per standard box', input),
      h('p', { class: 'muted small' }, 'Past packing entries and existing orders keep the size they were recorded with.'),
    ],
    onConfirm: () => api.setBoxSize(v.id, Number(input.value)),
  });
  if (ok) {
    toast('Box size saved');
    refresh();
  }
}

async function adjust(v, r) {
  const what = h('select', {}, h('option', { value: 'boxes' }, 'Bank boxes'), h('option', { value: 'trees' }, 'Loose trees'));
  const direction = h('select', {}, h('option', { value: '-1' }, 'Remove'), h('option', { value: '1' }, 'Add'));
  const qty = h('input', { type: 'number', inputMode: 'numeric', min: 1, required: true });
  const size = h('input', { type: 'number', inputMode: 'numeric', min: 1, value: v.standard_box_size });
  const sizeField = field('Trees per box', size);
  const qtyField = field('How many boxes', qty);
  what.onchange = () => {
    sizeField.hidden = what.value !== 'boxes';
    qtyField.querySelector('.label').textContent = what.value === 'boxes' ? 'How many boxes' : 'How many trees';
  };
  const reason = h('input', { type: 'text', required: true, maxLength: 300, placeholder: 'e.g. recount, damaged trees' });
  const requestId = newRequestId();
  const ok = await openDialog({
    title: `Adjust ${v.name} count`,
    body: [
      h('p', { class: 'muted small' }, `Currently ${fmt(r.in_yard)} trees in the yard. Use this only to correct the count; packing and orders change it automatically.`),
      field('What', what),
      field('Change', direction),
      qtyField,
      sizeField,
      field('Reason (shown in History)', reason),
    ],
    onConfirm: () => {
      const sign = Number(direction.value);
      const body = { request_id: requestId, variety_id: v.id, reason: reason.value };
      if (what.value === 'boxes') Object.assign(body, { boxes: sign * Number(qty.value), box_size: Number(size.value) });
      else body.quantity = sign * Number(qty.value);
      return api.adjustInventory(body);
    },
  });
  if (ok) {
    toast('Adjustment saved');
    refresh();
  }
}
