// Inventory: what is physically in the yard right now, by variety.
import { api } from '../api.js';
import { session } from '../session.js';
import { h, fmt, chip, toast, openDialog, field, newRequestId } from '../ui.js';
import { refresh, render } from '../app.js';

const VIEW_KEY = 'nursery.inventoryView';

export async function inventoryView() {
  const { inventory } = await api.inventory();
  const rows = inventory
    .map((r) => ({ ...r, variety: session.variety(r.variety_id) }))
    .filter((r) => r.variety && (r.variety.active || r.in_yard || r.reserved_bank || r.ready_bank || r.totes_to_pack));

  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  const totalYard = sum('in_yard');
  const totalReserved = sum('reserved_bank') + sum('totes_to_pack');
  const totalReady = sum('ready_bank');

  // "List" fits every variety on one phone screen; "Details" shows the full cards.
  // The choice is remembered on this phone or computer.
  let mode = 'list';
  try {
    mode = localStorage.getItem(VIEW_KEY) || 'list';
  } catch {}
  const setMode = (m) => {
    try {
      localStorage.setItem(VIEW_KEY, m);
    } catch {}
    render();
  };

  return h(
    'section',
    { class: 'inventory' },
    h(
      'div',
      { class: 'summary' },
      h('div', {}, h('span', { class: 'label' }, 'Trees in the yard'), h('strong', {}, fmt(totalYard))),
      h('div', {}, h('span', { class: 'label' }, 'Promised to orders'), h('strong', {}, fmt(totalReserved))),
      h('div', {}, h('span', { class: 'label' }, 'Ready for pickup'), h('strong', {}, fmt(totalReady))),
      h('div', {}, h('span', { class: 'label' }, 'Not promised'), h('strong', {}, fmt(totalYard - totalReserved - totalReady))),
    ),
    h(
      'div',
      { class: 'filters' },
      h('button', { class: 'pill' + (mode === 'list' ? ' active' : ''), onclick: () => setMode('list') }, 'List'),
      h('button', { class: 'pill' + (mode === 'cards' ? ' active' : ''), onclick: () => setMode('cards') }, 'Details'),
    ),
    mode === 'list' ? listView(rows) : h('div', { class: 'inv-grid' }, rows.map(card)),
    h(
      'p',
      { class: 'muted small' },
      '“In the yard” counts every tree physically here, including bank boxes waiting for pickup. ',
      'Trees for a custom box are taken out when its order is marked Packed. That order’s bank boxes then move from “Promised” to “Ready for pickup”, ',
      'and are taken out when the order is marked Delivered.',
    ),
  );
}

// One short row per variety. Tap a row to open its full card underneath.
function listView(rows) {
  const body = h('tbody');
  for (const r of rows) {
    const { boxes, loose } = boxState(r);
    const full = boxes.reduce((s, b) => s + b.boxes, 0);
    const available = notPromised(r);
    const detail = h('tr', { class: 'inv-detail-row', hidden: true }, h('td', { colSpan: 4 }, card(r)));
    const row = h(
      'tr',
      {
        class: 'inv-row',
        onclick: () => {
          detail.hidden = !detail.hidden;
          row.classList.toggle('open', !detail.hidden);
        },
      },
      h('td', {}, chip(r.variety)),
      h('td', { class: r.in_yard < 0 ? 'neg' : '' }, fmt(r.in_yard)),
      h('td', {}, fmt(full), loose > 0 && h('small', { class: 'muted' }, ` +${fmt(loose)}`)),
      h('td', { class: available < 0 ? 'neg' : '' }, fmt(available)),
    );
    body.append(row, detail);
  }
  return h(
    'table',
    { class: 'inv-list' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Variety'), h('th', {}, 'Trees'), h('th', {}, 'Bank boxes'), h('th', {}, 'Not promised'))),
    body,
  );
}

// Trees free for new orders: in the yard, minus what is promised and what is ready for pickup.
function notPromised(r) {
  return r.in_yard - r.reserved_bank - r.totes_to_pack - r.ready_bank;
}

// Small table of full bank boxes by size, with how many are promised to orders
// and how many belong to packed orders waiting for pickup.
function boxTable(boxes, reservedBoxes, readyBoxes, loose, opened) {
  const sizes = [...new Set([...boxes, ...reservedBoxes, ...readyBoxes].map((b) => b.box_size))].sort((a, b) => b - a);
  const count = (list, size) => list.find((b) => b.box_size === size)?.boxes || 0;
  const showReady = readyBoxes.length > 0;
  const rows = sizes.map((size) => {
    const n = count(boxes, size);
    const promised = count(reservedBoxes, size);
    const ready = count(readyBoxes, size);
    return h('tr', {}, h('td', {}, `${fmt(size)} trees`), h('td', {}, fmt(n)), h('td', {}, fmt(n * size)), h('td', {}, promised ? fmt(promised) : '–'),
      showReady && h('td', {}, ready ? fmt(ready) : '–'));
  });
  if (loose < 0) {
    rows.push(h('tr', { class: 'neg' }, h('td', { colSpan: 2 }, 'Missing trees'), h('td', {}, fmt(loose)), h('td', { colSpan: showReady ? 2 : 1 }, '')));
  } else if (loose > 0) {
    // Trees outside full bank boxes: what is left in opened boxes (custom boxes are filled from them).
    const label = opened > 1 ? `${opened} opened boxes` : 'Opened box';
    rows.push(h('tr', { class: 'muted' }, h('td', { colSpan: 2 }, label), h('td', {}, fmt(loose)), h('td', { colSpan: showReady ? 2 : 1 }, '')));
  }
  if (!rows.length) return h('p', { class: 'muted small' }, 'No bank boxes in the yard.');
  const total = boxes.reduce((s, b) => s + b.boxes, 0);
  return h(
    'table',
    { class: 'box-table' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Bank box'), h('th', {}, 'Boxes'), h('th', {}, 'Trees'), h('th', {}, 'Promised'), showReady && h('th', {}, 'Ready'))),
    h('tbody', {}, rows),
    rows.length > 1 && h('tfoot', {}, h('tr', {}, h('td', {}, 'Total'), h('td', {}, fmt(total)), h('td', {}, fmt(boxes.reduce((s, b) => s + b.boxes * b.box_size, 0) + loose)), h('td', { colSpan: showReady ? 2 : 1 }, ''))),
  );
}

// Full bank boxes by size, plus trees in an opened box (or loose).
function boxState(r) {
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
  return { boxes, loose, opened };
}

function card(r) {
  const v = r.variety;
  const { boxes, loose, opened } = boxState(r);
  const reserved = r.reserved_bank + r.totes_to_pack + r.ready_bank;
  const available = notPromised(r);

  return h(
    'article',
    { class: 'inv-card', style: { borderLeftColor: v.color_hex } },
    h('div', { class: 'inv-head' }, chip(v), !v.active && h('small', { class: 'muted' }, ' (removed)')),
    h('div', { class: 'inv-main' }, h('strong', { class: r.in_yard < 0 ? 'neg' : '' }, fmt(r.in_yard)), h('span', {}, ' trees in yard')),
    boxTable(boxes, r.reserved_boxes, r.ready_boxes || [], loose, opened),
    h('div', { class: 'muted small' }, `Standard box: ${fmt(v.standard_box_size)} trees`),
    reserved > 0 &&
      h(
        'dl',
        { class: 'inv-detail' },
        r.reserved_bank > 0 && [h('dt', {}, 'Trees in bank boxes promised to orders'), h('dd', {}, fmt(r.reserved_bank))],
        r.ready_bank > 0 && [h('dt', {}, 'Trees in bank boxes ready for pickup'), h('dd', {}, fmt(r.ready_bank))],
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
