// Customer Orders, "Trees needed": what the orders not packed yet still need, one line
// per variety (trees are never added up across varieties), plus a check against what
// is in the yard. Inventory itself only counts an order once it is Packed.
import { api } from '../api.js?v=dec4eee60961';
import { session } from '../session.js?v=dec4eee60961';
import { h, fmt, chip, boxesOf } from '../ui.js?v=dec4eee60961';
import { linesLeft } from '../orders-common.js?v=dec4eee60961';
import { orderCheck } from './inventory.js?v=dec4eee60961';

export async function neededView() {
  const [{ orders }, { inventory }] = await Promise.all([api.orders(), api.inventory()]);
  const open = orders.filter((o) => o.status === 'not_packed' && !o.draft_by);
  const byVariety = new Map();
  for (const o of open) {
    // Only what is still to deliver (bank boxes partly delivered already went out).
    for (const l of linesLeft(o)) {
      const v = byVariety.get(l.variety_id) || { custom: 0, boxes: new Map(), trees: 0, orders: new Set() };
      if (l.kind === 'tote') v.custom += Number(l.trees) || 0;
      else v.boxes.set(l.box_size, (v.boxes.get(l.box_size) || 0) + (Number(l.boxes) || 0));
      v.trees += Number(l.trees) || 0;
      v.orders.add(o.id);
      byVariety.set(l.variety_id, v);
    }
  }
  const rows = session.varieties.filter((v) => byVariety.has(v.id)).map((variety) => ({ variety, ...byVariety.get(variety.id) }));
  const checkRows = inventory
    .map((r) => ({ ...r, variety: session.variety(r.variety_id) }))
    .filter((r) => r.variety);

  return h('section', { class: 'needed' },
    h('a', { href: '#/orders', class: 'link' }, '← All orders'),
    h('h1', {}, 'Trees needed'),
    h('p', { class: 'muted small' }, `For the ${open.length} order${open.length === 1 ? '' : 's'} not packed yet. Inventory doesn't count these until they are marked Packed.`),
    rows.length
      ? h('table', { class: 'box-table needed-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Variety'), h('th', {}, 'Total trees'), h('th', {}, 'Custom box trees'), h('th', {}, 'Bank boxes'), h('th', {}, 'Orders'))),
          h('tbody', {}, rows.map((r) =>
            h('tr', { style: { '--tint': r.variety.color_hex + '1f' } },
              h('td', {}, chip(r.variety)),
              h('td', {}, h('strong', {}, fmt(r.trees))),
              h('td', {}, r.custom ? fmt(r.custom) : '–'),
              h('td', {}, r.boxes.size ? h('span', { class: 'per-size' }, [...r.boxes].sort((a, b) => b[0] - a[0]).map(([size, n]) => h('span', {}, boxesOf(n, size)))) : '–'),
              h('td', {}, fmt(r.orders.size))))))
      : h('p', { class: 'muted center' }, 'Every order is packed.'),
    orderCheck(checkRows),
  );
}
