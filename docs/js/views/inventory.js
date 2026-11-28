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

function card(r) {
  const v = r.variety;
  const size = v.standard_box_size;
  const fullBoxes = r.in_yard > 0 ? Math.floor(r.in_yard / size) : 0;
  const leftover = r.in_yard > 0 ? r.in_yard - fullBoxes * size : 0;
  const reserved = r.reserved_bank + r.totes_to_pack;
  const available = r.in_yard - reserved;

  return h(
    'article',
    { class: 'inv-card', style: { borderLeftColor: v.color_hex } },
    h('div', { class: 'inv-head' }, chip(v), !v.active && h('small', { class: 'muted' }, ' (removed)')),
    h('div', { class: 'inv-main' }, h('strong', { class: r.in_yard < 0 ? 'neg' : '' }, fmt(r.in_yard)), h('span', {}, ' trees in yard')),
    h(
      'div',
      { class: 'inv-boxes' },
      `${fmt(fullBoxes)} full bank box${fullBoxes === 1 ? '' : 'es'}`,
      leftover ? ` + ${fmt(leftover)} trees` : '',
      h('span', { class: 'muted' }, ` · ${fmt(size)} per box`),
    ),
    reserved > 0 &&
      h(
        'dl',
        { class: 'inv-detail' },
        r.reserved_bank > 0 && [h('dt', {}, 'Trees in bank boxes for orders'), h('dd', {}, fmt(r.reserved_bank))],
        r.totes_to_pack > 0 && [h('dt', {}, 'Trees still to pack into custom boxes'), h('dd', {}, fmt(r.totes_to_pack))],
        h('dt', {}, 'Not promised'),
        h('dd', { class: available < 0 ? 'neg' : '' }, fmt(available)),
      ),
    available < 0 && h('p', { class: 'warn small' }, 'More trees are promised than are in the yard.'),
    h(
      'div',
      { class: 'inv-actions' },
      h('a', { class: 'btn small', href: `#/history?variety_id=${v.id}` }, 'History'),
      session.can('can_pack') && h('button', { class: 'btn small', onclick: () => changeBoxSize(v) }, 'Box size'),
      session.can('can_manage_orders') && h('button', { class: 'btn small', onclick: () => adjust(v, r.in_yard) }, 'Adjust count'),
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

async function adjust(v, current) {
  const direction = h('select', {}, h('option', { value: '-1' }, 'Remove trees'), h('option', { value: '1' }, 'Add trees'));
  const qty = h('input', { type: 'number', inputMode: 'numeric', min: 1, required: true });
  const reason = h('input', { type: 'text', required: true, maxLength: 300, placeholder: 'e.g. recount, damaged trees' });
  const requestId = newRequestId();
  const ok = await openDialog({
    title: `Adjust ${v.name} count`,
    body: [
      h('p', { class: 'muted small' }, `Currently ${fmt(current)} in the yard. Use this only to correct the count; packing and orders change it automatically.`),
      field('Change', direction),
      field('Number of trees', qty),
      field('Reason (shown in History)', reason),
    ],
    onConfirm: () =>
      api.adjustInventory({ request_id: requestId, variety_id: v.id, quantity: Number(direction.value) * Number(qty.value), reason: reason.value }),
  });
  if (ok) {
    toast('Adjustment saved');
    refresh();
  }
}
