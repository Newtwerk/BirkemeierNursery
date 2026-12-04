// Shared order wording, used by the order list and the order screen.
import { session } from './session.js?v=c5411daf78af';
import { h, fmt, dot } from './ui.js?v=c5411daf78af';

export const STATUS = {
  not_packed: { label: 'Not Packed', cls: 'st-not' },
  packed: { label: 'Packed', cls: 'st-packed' },
  delivered: { label: 'Delivered', cls: 'st-done' },
};

export function statusBadge(status) {
  return h('span', { class: `badge ${STATUS[status].cls}` }, STATUS[status].label);
}

// A draft order is seen only by the person who made it, until they share it.
export const draftBadge = () => h('span', { class: 'badge st-draft' }, 'Draft · only you');

// A tote box holds up to 500 trees.
export const TOTE_TREES = 500;
// Bank boxes made from custom trees: 500 trees, except Wepster at 600 (Tyler's rule).
export const splitBoxSize = (variety) => (/^wepster$/i.test(variety?.name?.trim() || '') ? 600 : 500);
// Fewer leftover custom trees than this go in bags instead of a tote.
export const BAG_LIMIT = 260;
// A bag holds up to 80 trees, one variety per bag.
export const BAG_TREES = 80;

// Tote boxes going out with an order: one for each bank box, one for every full 500
// custom trees, and one more for the leftover custom trees when there are 260 or more
// of them. A smaller leftover (1 to 259 trees) goes in bags.
// E.g. 1,060 custom trees: 2 totes, and 60 trees in bags.
export function toteCount(lines) {
  const bankBoxes = lines.filter((l) => l.kind === 'bank').reduce((s, l) => s + (Number(l.boxes) || 0), 0);
  const plan = customPlan(lines);
  const custom = plan.custom;
  const customTotes = plan.totes.length;
  const bagged = plan.bags.reduce((s, p) => s + p.trees, 0);
  const bagCount = plan.bags.reduce((s, p) => s + Math.ceil(p.trees / BAG_TREES), 0);
  return { totes: bankBoxes + customTotes, bankBoxes, custom, customTotes, customTote: customTotes > 0, bags: bagged > 0, bagged, bagCount, plan };
}

// How to pack the custom trees: which trees go in each custom tote (500 at most),
// and which go in bags. Each variety is kept in one tote when it fits; a variety is
// split across totes only when it has to be.
export function customPlan(lines) {
  const items = lines
    .filter((l) => l.kind === 'tote' && Number(l.trees) > 0)
    .map((l) => ({ variety_id: l.variety_id ?? null, trees: Number(l.trees) }))
    .sort((a, b) => b.trees - a.trees);
  const custom = items.reduce((s, l) => s + l.trees, 0);
  const left = custom % TOTE_TREES;
  const toteN = Math.floor(custom / TOTE_TREES) + (left >= BAG_LIMIT ? 1 : 0);
  const bagRoom = left > 0 && left < BAG_LIMIT ? BAG_LIMIT - 1 : 0;
  const bins = Array.from({ length: toteN }, () => ({ room: TOTE_TREES, items: [] }));
  const bag = { room: bagRoom, items: [] };
  const put = (bin, variety_id, trees) => {
    const same = bin.items.find((x) => x.variety_id === variety_id);
    if (same) same.trees += trees;
    else bin.items.push({ variety_id, trees });
    bin.room -= trees;
  };
  for (const it of items) {
    // Whole variety into the fullest tote it still fits in, else whole into bags.
    const fit = bins.filter((b) => b.room >= it.trees).sort((a, b) => a.room - b.room)[0];
    if (fit) { put(fit, it.variety_id, it.trees); continue; }
    if (bag.room >= it.trees) { put(bag, it.variety_id, it.trees); continue; }
    // Too big for any one spot: spread it, emptiest tote first, then bags.
    let rest = it.trees;
    for (const b of [...bins].sort((a, b) => b.room - a.room)) {
      if (!rest) break;
      const n = Math.min(rest, b.room);
      if (n > 0) { put(b, it.variety_id, n); rest -= n; }
    }
    if (rest) put(bag, it.variety_id, rest);
  }
  return { custom, totes: bins.map((b) => b.items).filter((x) => x.length), bags: bag.items };
}

export function toteLine(lines, { short = false } = {}) {
  const t = toteCount(lines);
  if (!t.bankBoxes && !t.custom) return null;
  const bagText = t.bagCount ? ` + ${t.bagCount} bag${t.bagCount === 1 ? '' : 's'}` : '';
  if (short) return h('span', { class: 'tote-line' }, h('b', {}, `Total tote boxes: ${t.totes}${bagText}`));
  const parts = [];
  if (t.bankBoxes) parts.push(`${t.bankBoxes} for bank boxes`);
  if (t.customTotes) parts.push(`${t.customTotes} for custom trees`);
  return h('span', { class: 'tote-line' },
    h('b', {}, `Total tote boxes: ${t.totes}${bagText}`),
    parts.length > 0 && ` (${parts.join(', ')})`);
}

// Packing guide for the order screen: what goes in each custom tote, and in bags.
export function packingBreakdown(lines) {
  const { plan, bagCount } = toteCount(lines);
  if (!plan.custom) return null;
  const list = (items) => items.map((x, i) => {
    const v = session.variety(x.variety_id);
    return [i ? ', ' : '', dot(v), `${fmt(x.trees)} ${v?.name || 'trees'}`];
  });
  return h('div', { class: 'pack-plan' },
    h('b', {}, 'How to pack the custom trees'),
    h('ul', { class: 'plain' },
      plan.totes.map((items, i) => h('li', {}, h('b', {}, `Custom tote ${i + 1}: `), list(items))),
      plan.bags.length > 0 && h('li', { class: 'bags' }, h('b', {}, `${bagCount} bag${bagCount === 1 ? '' : 's'}: `), list(plan.bags), ` (up to ${BAG_TREES} trees a bag)`)));
}

// Order list card: total trees of each variety (custom and bank together), never
// added up across varieties.
// With percent, each variety also shows its share of the order's trees in small type
// (the combined total itself is never shown).
export function varietyTotals(lines, { percent = false } = {}) {
  const byVar = new Map();
  for (const l of lines) byVar.set(l.variety_id, (byVar.get(l.variety_id) || 0) + (Number(l.trees) || 0));
  if (!byVar.size) return h('span', { class: 'muted' }, 'No contents yet');
  const all = [...byVar.values()].reduce((s, n) => s + n, 0);
  const pct = (n) => { if (!all || !n) return '0%'; const p = (n / all) * 100; return p < 1 ? '<1%' : `${Math.round(p)}%`; };
  return h('span', { class: 'var-totals' },
    [...byVar].map(([id, n]) => {
      const v = session.variety(id);
      const hex = /^#[0-9a-f]{6}$/i.test(v?.color_hex || '') ? v.color_hex : '#cccccc';
      return h('span', { class: 'var-total', style: `background:${hex}2e;border-color:${hex}80` }, dot(v), `${v?.name || 'Unknown'} ${fmt(n)}`, percent && h('small', { class: 'pct' }, pct(n)));
    }));
}

// Red banner (for people with "Pickup banner" in Settings): orders not packed yet that
// pick up today or tomorrow (by this phone's date). Shown on Pack Trees and Customer Orders.
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function pickupBanner(orders) {
  if (!session.employee?.pickup_banner) return null;
  const now = new Date();
  const today = ymd(now);
  const tomorrow = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const waiting = (orders || []).filter((o) => o.status === 'not_packed' && !o.draft_by && o.pickup_date);
  const onDay = (o, day) => o.pickup_date <= day && day <= (o.pickup_end || o.pickup_date);
  const nToday = waiting.filter((o) => onDay(o, today)).length;
  const nTomorrow = waiting.filter((o) => !onDay(o, today) && onDay(o, tomorrow)).length;
  if (!nToday && !nTomorrow) return null;
  const s = (n) => (n === 1 ? '' : 's');
  const text = nToday && nTomorrow
    ? `${nToday} unpacked order${s(nToday)} to pick up today, ${nTomorrow} tomorrow`
    : nToday ? `${nToday} unpacked order${s(nToday)} to pick up today` : `${nTomorrow} unpacked order${s(nTomorrow)} to pick up tomorrow`;
  return h('a', { class: 'pickup-banner', href: '#/orders?show=all&sort=pickup' }, `⚠ ${text}`);
}
