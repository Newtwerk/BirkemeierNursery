// Inventory: what is physically in the yard right now, by variety.
import { api } from '../api.js?v=f9a33d6ca5a8';
import { session } from '../session.js?v=f9a33d6ca5a8';
import { h, fmt, chip, toast, openDialog, field, newRequestId, textOn, boxesOf, formatWhen, openedBoxQuestion } from '../ui.js?v=f9a33d6ca5a8';
import { buildXlsx } from '../xlsx.js?v=f9a33d6ca5a8';
import { refresh, render } from '../app.js?v=f9a33d6ca5a8';

const VIEW_KEY = 'nursery.inventoryView';

export async function inventoryView() {
  const { inventory } = await api.inventory();
  // Inventory counts an order only once it is Packed: its custom box trees are then out
  // of the yard, and its bank boxes are held until Delivered. Not Packed orders don't
  // change these numbers (see Customer Orders, "Trees needed").
  const rows = inventory
    .map((r) => ({ ...r, variety: session.variety(r.variety_id) }))
    .filter((r) => r.variety && (r.variety.active || r.in_yard || r.reserved_bank));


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
    h('h1', { class: 'page-title' }, 'Available Totebox Inventory'),
    h(
      'div',
      { class: 'filters inv-modes' },
      h('button', { class: 'pill' + (mode === 'list' ? ' active' : ''), onclick: () => setMode('list') }, 'List'),
      h('button', { class: 'pill' + (mode === 'cards' ? ' active' : ''), onclick: () => setMode('cards') }, 'Details'),
      h('button', { class: 'pill' + (mode === 'daily' ? ' active' : ''), onclick: () => setMode('daily') }, 'Daily'),
      h('button', { class: 'pill export-btn', onclick: () => exportXlsx(rows) }, '⬇ Export'),
    ),
    mode === 'daily' ? await dailyView() : mode === 'list' ? listView(rows) : h('div', { class: 'inv-grid' }, rows.map(card)),
    h('ul', { class: 'inv-guide' },
      h('li', {}, h('b', {}, 'Boxes in the yard: '), 'Full bank boxes in the yard right now. The small gray “+” number is the loose trees left in opened boxes.'),
      h('li', {}, h('b', {}, 'Promised to orders: '), 'Bank boxes held for every order not yet delivered, including drafts and orders not yet printed.'),
      h('li', {}, h('b', {}, 'Available bank boxes: '), 'Boxes in the yard minus the boxes promised to orders and the boxes that will be opened for custom trees.'),
      h('li', {}, h('b', {}, 'Available trees: '), 'Trees free to sell after every bank box and custom tree promised to orders.'),
      h('li', {}, h('b', {}, 'Total packed (2026): '), 'Every tree packed this season, including trees already delivered.'),
      h('li', {}, h('b', { class: 'neg' }, 'Red numbers: '), 'More is promised than the yard has. A red bar on the left marks a variety that is short.'),
    ),
    h('p', { class: 'site-version' }, `Website version ${siteVersion()}`),
  );
}

// The version stamp on this file's own address (see tools/stamp-version.mjs).
const siteVersion = () => new URL(import.meta.url).searchParams.get('v')?.slice(0, 7) || 'unknown';

// Daily packing: pick a day to see what was packed, by variety and entry,
// plus a list of recent days with their totals. Days follow this phone's clock.
let dailyDay = null;
const localDay = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function dailyView() {
  dailyDay ||= localDay();
  const data = await api.dailyPacking({ offset: new Date().getTimezoneOffset(), day: dailyDay });
  const pick = (day) => {
    dailyDay = day;
    render();
  };
  const dayLabel = (ymd) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  };

  // The chosen day, per variety.
  const today = data.days.filter((d) => d.day === dailyDay);
  const dayBoxes = today.reduce((s, d) => s + d.boxes, 0);
  const picker = h('input', { type: 'date', value: dailyDay, max: localDay(), onchange: (e) => e.target.value && pick(e.target.value) });
  const shift = (n) => {
    const [y, m, d] = dailyDay.split('-').map(Number);
    pick(localDay(new Date(y, m - 1, d + n)));
  };

  // Bank boxes by size for the chosen day, per variety and in all.
  const daySizes = (data.sizes || []).filter((d) => d.day === dailyDay);
  const sizeTotals = new Map();
  for (const d of daySizes) sizeTotals.set(d.box_size, (sizeTotals.get(d.box_size) || 0) + d.boxes);
  const bankTrees = (list) => list.reduce((s, d) => s + d.boxes * d.box_size, 0);

  // Recent days with totals, and boxes of each size.
  const byDay = new Map();
  for (const d of data.days) {
    const t = byDay.get(d.day) || { trees: 0, boxes: 0, sizes: new Map() };
    t.trees += d.trees;
    t.boxes += d.boxes;
    byDay.set(d.day, t);
  }
  for (const d of data.sizes || []) {
    const t = byDay.get(d.day);
    if (t) t.sizes.set(d.box_size, (t.sizes.get(d.box_size) || 0) + d.boxes);
  }
  const allSizes = [...new Set((data.sizes || []).map((d) => d.box_size))].sort((x, y) => x - y);
  const num = (n) => h('td', { class: 'num' }, n ? fmt(n) : '–');

  // One line per variety: bank boxes packed, with custom trees added as "+460".
  const varietyRows = today.map((d) => {
    const v = session.variety(d.variety_id);
    const tint = { '--tint': (v?.color_hex || '#cccccc') + '1f' };
    const custom = d.trees - bankTrees(daySizes.filter((s) => s.variety_id === d.variety_id));
    return h('tr', { class: 'inv-row', style: tint },
      h('td', {}, chip(v)),
      h('td', { class: 'num' },
        d.boxes ? h('strong', {}, fmt(d.boxes)) : '',
        custom > 0 && h('span', { class: 'plus-custom' }, `${d.boxes ? ' ' : ''}+${fmt(custom)}`)),
      num(d.trees));
  });

  return h(
    'div',
    { class: 'daily' },
    h('div', { class: 'daily-pick' },
      h('button', { class: 'btn small', onclick: () => shift(-1), 'aria-label': 'Previous day' }, '‹'),
      picker,
      h('button', { class: 'btn small', onclick: () => shift(1), disabled: dailyDay >= localDay(), 'aria-label': 'Next day' }, '›')),
    h('div', { class: 'summary one' },
      h('div', {}, h('span', { class: 'label' }, `Bank boxes packed ${dailyDay === localDay() ? 'today' : 'this day'}`), h('strong', {}, fmt(dayBoxes)))),
    today.length > 0 && [
      h('h2', { class: 'daily-h' }, 'Boxes packed by size'),
      h('table', { class: 'box-table check-table size-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Box size'), h('th', {}, 'Boxes'))),
        h('tbody', {},
          [...sizeTotals].sort((x, y) => x[0] - y[0]).map(([size, boxes]) =>
            h('tr', {}, h('td', {}, h('strong', {}, `${fmt(size)} tree box`)), num(boxes))),
          sizeTotals.size > 1 && h('tr', { class: 'sub-total' }, h('td', {}, 'Total'), num(dayBoxes)))),
      h('h2', { class: 'daily-h' }, 'By variety'),
      h('table', { class: 'inv-list daily-varieties' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Variety'), h('th', {}, 'Bank boxes +custom'), h('th', {}, 'Trees'))),
        h('tbody', {}, varietyRows)),
    ],
    !today.length && h('p', { class: 'muted center' }, `Nothing packed on ${dayLabel(dailyDay)}.`),
    data.entries.length > 0 &&
      h('details', { class: 'daily-entries' },
        h('summary', {}, `${data.entries.length} packing entr${data.entries.length === 1 ? 'y' : 'ies'} on this day`),
        h('ul', { class: 'plain' }, data.entries.map((e) =>
          h('li', {},
            h('span', { class: 'muted' }, new Date(e.first_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), ' · ', e.employee_name, ' · '),
            chip(session.variety(e.variety_id)), ' ',
            e.boxes ? `${boxesOf(e.boxes, e.box_size)} = ${fmt(e.trees)} trees` : `${fmt(e.trees)} trees (custom)`,
            e.corrects_id && h('small', { class: 'muted' }, ' (fixed)'))))),
    // How many customer orders were marked Packed that day (count only).
    (() => {
      const n = (data.packed_orders || []).find((d) => d.day === dailyDay)?.orders || 0;
      return h('p', { class: 'small orders-packed-line' }, `Customer orders packed ${dailyDay === localDay() ? 'today' : 'this day'}: `, h('strong', {}, fmt(n)));
    })(),
    h('h2', { class: 'daily-h' }, 'Recent days'),
    byDay.size
      ? h('table', { class: 'box-table check-table daily-days' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Day'), allSizes.map((s) => h('th', {}, `${fmt(s)} boxes`)))),
          h('tbody', {}, [...byDay].slice(0, 60).map(([day, t]) =>
            h('tr', { class: day === dailyDay ? 'chosen' : '', onclick: () => pick(day) },
              h('td', {}, dayLabel(day)), allSizes.map((s) => num(t.sizes.get(s)))))))
      : h('p', { class: 'muted small' }, 'No packing recorded yet.'),
    h('p', { class: 'muted small' }, 'Tap a day to see it. A fixed entry counts on the day it was first packed, with the corrected numbers.'),
  );
}

// Downloads the inventory as an Excel file (.xlsx) with each variety's color,
// like the screen. Opens in Excel, Numbers and Google Sheets. Made in the browser
// from the numbers on screen.
function exportXlsx(rows) {
  // A light wash of a color (mixed with white), for the rest of the row.
  const tint = (hex, amount = 0.15) => {
    const c = hex.replace('#', '');
    return '#' + [0, 2, 4].map((i) => Math.round(255 - (255 - parseInt(c.slice(i, i + 2), 16)) * amount).toString(16).padStart(2, '0')).join('');
  };
  const head = (v) => ({ v, bold: true, fill: '#2f5d34', color: '#ffffff', center: true });
  const header = ['Variety', 'Color', 'Boxes in the yard', 'Promised to orders (bank boxes)', 'Available bank boxes', 'Available trees', 'Bank boxes by size', 'Trees in opened boxes',
    'Bank box trees promised to orders', 'Total packed (2026)', 'Standard box size'].map(head);
  const lines = [header];
  for (const r of rows) {
    const v = r.variety;
    const { boxes, loose } = boxState(r);
    const wash = tint(v.color_hex);
    const cell = (x) => ({ v: x, fill: wash, center: true });
    lines.push([
      { v: v.name, fill: v.color_hex, color: textOn(v.color_hex), bold: true },
      cell(v.color_name),
      cell(boxes.reduce((s, b) => s + b.boxes, 0)),
      cell(perSizeText(r, 'promised')),
      { ...cell(perSizeText(r, 'avail')), ...(bankShort(r) ? { color: '#b42318', bold: true } : {}) },
      cell(availableTrees(r)),
      cell(boxes.map((b) => boxesOf(b.boxes, b.box_size)).join('; ')),
      cell(loose),
      cell(r.reserved_bank),
      cell(r.total_packed),
      cell(v.standard_box_size),
    ]);
  }
  const now = new Date();
  lines.push([]);
  lines.push([`Exported ${now.toLocaleString()} by ${session.employee?.name || ''}`]);

  const bytes = buildXlsx({ sheetName: 'Inventory', rows: lines, widths: [20, 12, 19, 25, 23, 19, 24, 21, 24, 22, 17], fontSize: 14, rowHeight: 24 });
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = h('a', { href: url, download: `Birkemeier inventory ${stamp}.xlsx` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast('Inventory exported');
}

// "Do we have enough for every open order?" For each variety with open orders
// (Not Packed or Packed, not yet Delivered): bank boxes needed by size against
// full bank boxes in the yard, and custom box trees still to pack against the
// trees left once those bank boxes are set aside. Exact numbers, no guessing.
export function orderCheck(rows) {
  const open = rows.filter((r) => r.reserved_boxes.length || r.totes_to_pack > 0);
  if (!open.length) return null;
  let problems = 0;
  const body = open.map((r) => {
    const { boxes } = boxState(r);
    const have = (size) => boxes.find((b) => b.box_size === size)?.boxes || 0;
    const needBoxes = r.reserved_boxes.reduce((s, b) => s + b.boxes, 0);
    const shortBySize = r.reserved_boxes
      .map((b) => ({ size: b.box_size, short: b.boxes - have(b.box_size) }))
      .filter((x) => x.short > 0);
    const spare = r.in_yard - r.reserved_bank; // trees left after the promised bank boxes
    const treesShort = Math.max(0, r.totes_to_pack - spare);
    const ok = !shortBySize.length && !treesShort;
    if (!ok) problems += 1;
    const notes = [
      ...shortBySize.map((x) => `${x.short} bank box${x.short === 1 ? '' : 'es'} of ${fmt(x.size)} short`),
      treesShort && `${fmt(treesShort)} trees short for custom boxes`,
    ].filter(Boolean);
    return h(
      'tr',
      { class: ok ? '' : 'short' },
      h('td', {}, chip(r.variety)),
      h('td', {}, needBoxes ? `${fmt(needBoxes)} / ${fmt(boxes.reduce((s, b) => s + b.boxes, 0))}` : '–'),
      h('td', {}, r.totes_to_pack ? `${fmt(r.totes_to_pack)} / ${fmt(Math.max(0, spare))}` : '–'),
      h('td', { class: 'status' }, ok ? '✓ Enough' : notes.join('; ')),
    );
  });
  return h(
    'div',
    { class: 'order-check' },
    h('h2', {}, 'Order check'),
    h('p', { class: problems ? 'warn small' : 'muted small' },
      problems
        ? `${problems} variet${problems === 1 ? 'y is' : 'ies are'} short for the open orders (Not Packed or Packed, not yet Delivered).`
        : 'There is enough in the yard for every open order (Not Packed or Packed, not yet Delivered).'),
    h(
      'table',
      { class: 'box-table check-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Variety'), h('th', {}, 'Bank boxes need / have'), h('th', {}, 'Custom trees need / have'), h('th', {}, ''))),
      h('tbody', {}, body),
    ),
  );
}

// One short row per variety. Tap a row to open its full card underneath.
// Bank boxes free for new orders: full bank boxes in the yard, minus the bank
// boxes promised to open orders, minus the boxes that will have to be opened to
// fill the custom boxes still to pack (after using the trees in already-opened boxes).
// Bank boxes by size: how many are in the yard, how many are promised to open
// orders, and how many are left. A box of one size can't stand in for another, so
// each size is counted on its own. Boxes that will be opened to fill custom boxes
// not packed yet come out of the standard size first, then any size with boxes free.
export function bankBySize(r) {
  const v = r.variety;
  const { boxes, loose } = boxState(r);
  const sizes = [...new Set([...boxes, ...r.reserved_boxes].map((b) => b.box_size))].sort((a, b) => b - a);
  const count = (list, size) => list.find((b) => b.box_size === size)?.boxes || 0;
  const list = sizes.map((size) => ({ size, have: count(boxes, size), promised: count(r.reserved_boxes, size) }));
  const customShort = Math.max(0, r.totes_to_pack - Math.max(0, loose));
  let toOpen = customShort > 0 ? Math.ceil(customShort / (v.standard_box_size || 500)) : 0;
  const free = (x) => x.have - x.promised;
  while (toOpen > 0) {
    let pick = list.find((x) => x.size === v.standard_box_size && free(x) > 0) || list.find((x) => free(x) > 0);
    if (!pick) {
      pick = list.find((x) => x.size === v.standard_box_size);
      if (!pick) list.push((pick = { size: v.standard_box_size, have: 0, promised: 0 }));
    }
    pick.promised += 1;
    toOpen -= 1;
  }
  return list.map((x) => ({ ...x, avail: free(x) })).sort((a, b) => b.size - a.size);
}

// True when any box size has more promised than is in the yard.
const bankShort = (r) => bankBySize(r).some((x) => x.avail < 0);

// "600s: −1  500s: 1" when the variety has more than one box size (in the yard or
// promised), otherwise one number. Every size is listed, even with 0, so the sizes
// line up from column to column.
const sizesOf = (r) => bankBySize(r).filter((x) => x.have || x.promised);
function perSize(r, key) {
  const list = sizesOf(r);
  if (list.length <= 1) {
    const n = list[0]?.[key] || 0;
    return h('span', { class: n < 0 ? 'neg' : '' }, fmt(n));
  }
  return h('span', { class: 'per-size' }, list.map((x) =>
    h('span', { class: x[key] < 0 ? 'neg' : '' }, h('small', { class: 'size-label' }, `${fmt(x.size)}s:`), ` ${fmt(x[key])}`)));
}
const perSizeText = (r, key) => {
  const list = sizesOf(r);
  return list.length <= 1 ? list[0]?.[key] || 0 : list.map((x) => `${x.size}s: ${x[key]}`).join(', ');
};

function withLoose(el, loose) {
  if (loose > 0) el.lastElementChild?.append(h('small', { class: 'muted' }, ` +${fmt(loose)}`));
  return el;
}

function listView(rows) {
  const body = h('tbody');
  for (const r of rows) {
    const { boxes, loose } = boxState(r);
    const full = boxes.reduce((s, b) => s + b.boxes, 0);
    const short = bankShort(r);
    const detail = h('tr', { class: 'inv-detail-row', hidden: true }, h('td', { colSpan: 6 }, card(r)));
    const row = h(
      'tr',
      {
        class: 'inv-row' + (short ? ' short' : ''),
        // A light wash of the variety's color across the whole row.
        style: { '--tint': r.variety.color_hex + '1f' },
        onclick: () => {
          detail.hidden = !detail.hidden;
          row.classList.toggle('open', !detail.hidden);
        },
      },
      h('td', {}, chip(r.variety)),
      // Trees in opened boxes ("+300") sit beside the box count, so the row stays short.
      h('td', {}, sizesOf(r).length > 1 ? withLoose(perSize(r, 'have'), loose) : [fmt(full), loose > 0 && h('small', { class: 'muted' }, ` +${fmt(loose)}`)]),
      h('td', {}, perSize(r, 'promised')),
      h('td', { class: 'avail-bank' }, perSize(r, 'avail')),
      h('td', { class: availableTrees(r) < 0 ? 'neg' : '' }, fmt(availableTrees(r))),
      h('td', {}, fmt(r.total_packed)),
    );
    body.append(row, detail);
  }
  // In a box that scrolls sideways if it's ever too wide, so the page itself (and the
  // green bar at the top) never gets wider than the phone screen.
  return h('div', { class: 'table-scroll' }, h(
    'table',
    { class: 'inv-list' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Variety'), h('th', {}, 'Boxes in the yard'), h('th', {}, 'Promised to orders'), h('th', { class: 'avail-bank' }, 'Available bank boxes'), h('th', {}, 'Available trees'), h('th', {}, 'Total packed (2026)'))),
    body,
  ));
}

// Small table of full bank boxes by size, with how many are promised to orders.
function boxTable(r, boxes, loose, opened) {
  const rows = bankBySize(r).map((x) =>
    h('tr', { class: x.avail < 0 ? 'neg' : '' }, h('td', {}, `${fmt(x.size)} trees`), h('td', {}, fmt(x.have)), h('td', {}, fmt(x.have * x.size)),
      h('td', {}, x.promised ? h('button', { type: 'button', class: 'link-btn', onclick: () => showPromised(r, x.size) }, fmt(x.promised)) : '–'), h('td', {}, h('strong', {}, fmt(x.avail)))));
  if (loose < 0) {
    rows.push(h('tr', { class: 'neg' }, h('td', { colSpan: 2 }, 'Missing trees'), h('td', {}, fmt(loose)), h('td', {}, ''), h('td', {}, '')));
  } else if (loose > 0) {
    // Trees outside full bank boxes: what is left in opened boxes (custom boxes are filled from them).
    const label = opened > 1 ? `${opened} opened boxes` : 'Opened box';
    rows.push(h('tr', { class: 'muted' }, h('td', { colSpan: 2 }, label), h('td', {}, fmt(loose)), h('td', {}, ''), h('td', {}, '')));
  }
  if (!rows.length) return h('p', { class: 'muted small' }, 'No bank boxes in the yard.');
  const total = boxes.reduce((s, b) => s + b.boxes, 0);
  return h(
    'table',
    { class: 'box-table' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Bank box'), h('th', {}, 'Boxes'), h('th', {}, 'Trees'), h('th', {}, 'For orders'), h('th', {}, 'Available'))),
    h('tbody', {}, rows),
    rows.length > 1 && h('tfoot', {}, h('tr', {}, h('td', {}, 'Total'), h('td', {}, fmt(total)), h('td', {}, fmt(boxes.reduce((s, b) => s + b.boxes * b.box_size, 0) + loose)), h('td', {}, ''), h('td', {}, ''))),
  );
}

// Full bank boxes by size, plus trees in an opened box (or loose).
export function boxState(r) {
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

// Trees in the yard that are not promised to any order. Counted box size by box size:
// an order only holds the exact bank boxes it lists (3 boxes of 600 holds three 600s;
// boxes of 500 still count as available, even if there aren't three 600s). Custom box
// trees still to pack come off the loose trees and free boxes, tree for tree.
// Delivered trees have already left the yard.
function availableTrees(r) {
  const { boxes, loose } = boxState(r);
  const held = (size) => r.reserved_boxes.find((b) => b.box_size === size)?.boxes || 0;
  const freeBoxTrees = boxes.reduce((s, b) => s + Math.max(0, b.boxes - held(b.box_size)) * b.box_size, 0);
  return loose + freeBoxTrees - r.totes_to_pack;
}

function card(r) {
  const v = r.variety;
  const { boxes, loose, opened } = boxState(r);
  const reserved = r.reserved_bank + r.totes_to_pack;
  const available = availableTrees(r);

  return h(
    'article',
    { class: 'inv-card', style: { borderLeftColor: v.color_hex } },
    h('div', { class: 'inv-head' }, chip(v), !v.active && h('small', { class: 'muted' }, ' (removed)')),
    h('div', { class: 'inv-main' }, h('strong', { class: available < 0 ? 'neg' : '' }, fmt(available)), h('span', {}, ' available trees'),
      h('small', { class: 'muted' }, ` · ${fmt(r.in_yard)} in the yard · ${fmt(r.total_packed)} packed (2026)`)),
    boxTable(r, boxes, loose, opened),
    h('div', { class: 'small' }, 'Available bank boxes: ', h('strong', {}, perSize(r, 'avail')),
      h('span', { class: 'muted' }, ' (not promised to an order or needed for custom boxes)')),
    h('div', { class: 'muted small' }, `Standard box: ${fmt(v.standard_box_size)} trees`),
    reserved > 0 &&
      h(
        'dl',
        { class: 'inv-detail' },
        r.reserved_bank > 0 && [h('dt', {}, 'Trees in bank boxes for orders'), h('dd', {}, fmt(r.reserved_bank))],
        r.totes_to_pack > 0 && [h('dt', {}, 'Trees still to pack into custom boxes'), h('dd', {}, h('button', { type: 'button', class: 'link-btn', onclick: () => showPromised(r, null) }, fmt(r.totes_to_pack)))],
      ),
    available < 0 && h('p', { class: 'warn small' }, 'More custom box trees are promised than there are free trees in the yard.'),
    bankShort(r) && h('p', { class: 'warn small' }, `Not enough bank boxes of ${bankBySize(r).filter((b) => b.avail < 0).map((b) => fmt(b.size)).join(' and ')} for the open orders. A box of another size can't be used instead.`),
    h(
      'div',
      { class: 'inv-actions' },
      h('a', { class: 'btn small', href: `#/history?variety_id=${v.id}` }, 'History'),
      session.can('can_pack') && h('button', { class: 'btn small', onclick: () => changeBoxSize(v) }, 'Box size'),
      session.can('can_manage_orders') && h('button', { class: 'btn small', onclick: () => adjust(v, r) }, 'Adjust count'),
    ),
  );
}

// The orders behind "For orders" in a variety's details: tap the number to see them.
// size: a bank box size, or null for custom trees still to pack.
function showPromised(r, size) {
  const v = r.variety;
  const byOrder = new Map();
  for (const l of r.promised_lines || []) {
    if (size ? l.kind !== 'bank' || l.box_size !== size : l.kind !== 'tote') continue;
    const o = byOrder.get(l.order_id) || { ...l, n: 0 };
    o.n += size ? l.boxes : l.trees;
    byOrder.set(l.order_id, o);
  }
  const state = (o) => (o.draft ? 'Nancy’s draft' : o.status === 'packed' ? 'Packed' : o.printed ? 'Printed' : 'Not Printed');
  const closeDialog = (e) => { const d = e.target.closest('dialog'); d?.close(); d?.remove(); };
  // Boxes counted as promised that no order lists: they get opened to fill custom trees.
  const x = size && bankBySize(r).find((b) => b.size === size);
  const toOpen = x ? x.promised - (r.reserved_boxes.find((b) => b.box_size === size)?.boxes || 0) : 0;
  openDialog({
    title: size ? `${v.name} boxes of ${fmt(size)} promised` : `${v.name} custom trees to pack`,
    className: 'info-dialog',
    confirmLabel: 'Close',
    body: [
      byOrder.size === 0 && !toOpen && h('p', { class: 'muted' }, 'No orders.'),
      h('ul', { class: 'plain promised-list' }, [...byOrder.values()].map((o) => h('li', {},
        o.draft ? h('b', {}, o.customer_name) : h('a', { href: `#/orders/${o.order_id}`, onclick: closeDialog }, h('b', {}, o.customer_name)),
        h('span', { class: 'muted' }, ` #${o.order_id} · ${state(o)}`),
        h('span', { class: 'promised-n' }, size ? `${o.n} box${o.n === 1 ? '' : 'es'}` : `${fmt(o.n)} trees`)))),
      toOpen > 0 && h('p', { class: 'muted small' }, `Plus ${toOpen} box${toOpen === 1 ? '' : 'es'} of ${fmt(size)} to open for custom trees still to pack.`),
    ],
  });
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
  // Trees per box only matters for bank boxes. (Loose trees taken out come from the
  // opened bank box; the site opens more boxes when needed.)
  const sync = () => {
    sizeField.style.display = what.value === 'boxes' ? '' : 'none';
    qtyField.querySelector('.label').textContent = what.value === 'boxes' ? 'How many boxes' : 'How many trees';
    looseNote.style.display = what.value === 'trees' && direction.value === '-1' ? '' : 'none';
  };
  const looseNote = h('p', { class: 'muted small' }, 'Taken from the opened bank box. If that box runs out, the site opens another one.');
  what.onchange = sync;
  direction.onchange = sync;
  sync();
  const reason = h('input', { type: 'text', required: true, maxLength: 300, placeholder: 'e.g. recount, damaged trees' });
  const requestId = newRequestId();
  let dupConfirmed = false;
  const ok = await openDialog({
    title: `Adjust ${v.name} count`,
    body: [
      h('p', { class: 'muted small' }, `Currently ${fmt(r.in_yard)} trees in the yard. Use this only to correct the count; packing and orders change it automatically.`),
      field('What', what),
      field('Change', direction),
      qtyField,
      sizeField,
      looseNote,
      field('Reason (shown in History)', reason),
    ],
    onConfirm: async () => {
      const sign = Number(direction.value);
      const body = { request_id: requestId, variety_id: v.id, reason: reason.value };
      if (what.value === 'boxes') Object.assign(body, { boxes: sign * Number(qty.value), box_size: Number(size.value) });
      else body.quantity = sign * Number(qty.value);
      // Red warning when this is identical to the most recent adjustment (by anyone).
      if (!dupConfirmed) {
        const last = (await api.lastEntries().catch(() => null))?.adjustment;
        const quantity = body.boxes ? body.boxes * body.box_size : body.quantity;
        const same = last && last.variety_id === v.id && last.quantity === quantity &&
          (body.boxes ? last.boxes === body.boxes && last.box_size === body.box_size : last.boxes == null);
        if (same) {
          const change = last.boxes ? `${last.boxes > 0 ? 'added' : 'removed'} ${boxesOf(Math.abs(last.boxes), last.box_size)}` : `${last.quantity > 0 ? 'added' : 'removed'} ${fmt(Math.abs(last.quantity))} trees`;
          const yes = await openDialog({
            title: '⚠ Identical entry was just made',
            body: [
              h('div', { class: 'dup-warn' },
                h('p', {}, h('strong', {}, `${last.employee_name} ${change} of ${last.variety_name}`)),
                h('p', {}, formatWhen(last.created_at)),
                h('p', {}, 'That was the last adjustment, and it is the same as this one.')),
              h('p', { class: 'muted small' }, 'Only save it if this is a different change.'),
            ],
            confirmLabel: 'Yes, save anyway',
            danger: true,
            className: 'dup-dialog',
          });
          if (!yes) throw new Error('Not saved.');
          dupConfirmed = true;
        }
      }
      // Removing more loose trees than the opened box has: ask which size bank box was
      // opened when the yard has more than one size (e.g. Polly-O 500s and 400s).
      if (body.quantity < 0) {
        const { choices } = await api.adjustBoxChoices({ variety_id: v.id, trees: -body.quantity });
        if (choices.length) {
          const q = openedBoxQuestion(choices[0]);
          const mix = await openDialog({
            title: 'A bank box was opened',
            body: [h('p', { class: 'muted small' }, `The opened box doesn't have ${fmt(-body.quantity)} ${v.name} trees left, so a bank box had to be opened.`), q.node],
            confirmLabel: 'Continue',
            onConfirm: () => {
              const value = q.value();
              if (value == null) throw new Error('Pick which bank box you opened.');
              return value;
            },
          });
          if (!mix) throw new Error('Not saved.');
          body.open_box_sizes = { [v.id]: mix };
        }
      }
      return api.adjustInventory(body);
    },
  });
  if (ok) {
    toast('Adjustment saved');
    refresh();
  }
}
