// Shared order wording, used by the order list and the order screen.
import { session } from './session.js?v=eb2768f16670';
import { h, fmt, dot } from './ui.js?v=eb2768f16670';

// The order's number as shown ("#12"): people can rearrange numbers (Tyler, 2026-12-09);
// the id behind it never changes.
export const orderNo = (o) => o?.order_number ?? o?.id;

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
// Someone else's draft, shown to people with "See drafts" (Tyler, Trent): view only.
export const isOthersDraft = (o) => !!o?.draft_by && o.draft_by !== session.employee?.id;
export const othersDraftBadge = (o) => h('span', { class: 'badge st-draft' }, `Unprinted draft${o.draft_by_name ? ` · ${o.draft_by_name}` : ''}`);
// Shared, but its box tag isn't printed yet.
export const notPrintedBadge = () => h('span', { class: 'badge st-unprinted' }, 'Not printed');

// Custom totes (Tyler, 2026-12-04): a custom tote holds 600 trees, or 540 when the
// order's custom trees include any Polly-O.
export const TOTE_TREES = 600;
export const POLLY_TOTE_TREES = 540;
const isPolly = (variety) => /^polly[\s-]*o$/i.test(variety?.name?.trim() || '');
// Heavy trees (Tyler, 2026-12-17): a custom tote with more than 200 Polly-O and York
// together holds only 400 trees.
const isHeavy = (variety) => isPolly(variety) || /^york$/i.test(variety?.name?.trim() || '');
export const HEAVY_MAX = 200;
export const HEAVY_TOTE_TREES = 400;
// Bank boxes made from custom trees: 500 trees, except Wepster at 600 (Tyler's rule).
export const splitBoxSize = (variety) => (/^wepster$/i.test(variety?.name?.trim() || '') ? 600 : 500);
// 240 custom trees or fewer (all varieties together) go in bags, no tote.
export const BAG_ONLY_MAX = 240; // also in worker/src/handlers/packing.js
// When the custom trees overfill whole totes by this many or fewer, the extra goes in
// bags; more than this and the trees are split over one more tote instead.
export const BAG_EXTRA_MAX = 75;
// A bag holds up to 80 trees (Polly-O only 60), one variety per bag.
export const BAG_TREES = 80;
export const POLLY_BAG_TREES = 60;
export const bagSize = (varietyId) => (isPolly(session.variety(varietyId)) ? POLLY_BAG_TREES : BAG_TREES);

// Tote boxes going out with an order: one for each bank box, plus the custom totes.
export function toteCount(lines) {
  const bankBoxes = lines.filter((l) => l.kind === 'bank').reduce((s, l) => s + (Number(l.boxes) || 0), 0);
  const plan = customPlan(lines);
  const custom = plan.custom;
  const customTotes = plan.totes.length;
  const bagged = plan.bags.reduce((s, p) => s + p.trees, 0);
  const bagCount = plan.bags.reduce((s, p) => s + Math.ceil(p.trees / bagSize(p.variety_id)), 0);
  return { totes: bankBoxes + customTotes, bankBoxes, custom, customTotes, customTote: customTotes > 0, bags: bagged > 0, bagged, bagCount, plan };
}

// How many custom totes, and how many trees go in bags (Tyler's rule):
//  - 240 custom trees or fewer: all in bags.
//  - Otherwise totes of 600; a tote with Polly-O in it holds 540, and a tote with more
//    than 200 Polly-O and York together holds 400 (the other totes of the order still
//    hold 600). If the trees overfill the full totes by 75 or fewer, the extra goes in
//    bags; by more than 75, one more tote and no bags.
// E.g. 620 trees: 1 tote + 20 in bags. 700 trees: 2 totes, no bags.
// polly: how many of the custom trees are Polly-O; heavy: Polly-O and York together.
// Most trees n totes can take. Heavy trees go first into k totes of 400; the rest of
// them (200 at most a tote) go in the other totes, which hold 600 (540 with Polly-O).
function placed(n, custom, polly, heavy) {
  let best = 0;
  for (let k = 0; k <= n; k += 1) {
    const heavyIn = Math.min(heavy, k * HEAVY_TOTE_TREES);
    const pollyIn = Math.min(polly, heavyIn);
    const m = n - k;
    const heavyLight = Math.min(heavy - heavyIn, m * HEAVY_MAX);
    const pollyLight = Math.min(polly - pollyIn, heavyLight);
    const lightCap = m * TOTE_TREES - Math.ceil(pollyLight / HEAVY_MAX) * (TOTE_TREES - POLLY_TOTE_TREES);
    const room = k * HEAVY_TOTE_TREES - heavyIn + lightCap - heavyLight;
    best = Math.max(best, heavyIn + heavyLight + Math.min(custom - heavy, room));
  }
  return best;
}
export function toteSplit(custom, polly = 0, heavy = polly) {
  if (custom <= 0) return { totes: 0, bagged: 0 };
  if (custom <= BAG_ONLY_MAX) return { totes: 0, bagged: custom };
  for (let n = 1; ; n += 1) {
    const extra = custom - placed(n, custom, polly, heavy);
    if (extra <= 0) return { totes: n, bagged: 0 };
    if (extra <= BAG_EXTRA_MAX) return { totes: n, bagged: extra };
  }
}

// How to pack the custom trees: which trees go in each custom tote and which go in
// bags. Each variety is kept in one tote when it fits; a variety is split across
// totes only when it has to be (Tyler, 2026-12-04). Polly-O goes first, into the
// tote(s) that hold 540.
// Custom totes set by hand with Adjust packing (the order's tote plan, kept on its
// lines as lines.plan). Used only while it still places exactly the order's custom
// trees of each variety; otherwise the automatic plan is used.
function handPlan(lines) {
  const plan = lines?.plan;
  if (!plan || !Array.isArray(plan.totes)) return null;
  const want = new Map();
  for (const l of lines) if (l.kind === 'tote' && Number(l.trees) > 0) want.set(l.variety_id, (want.get(l.variety_id) || 0) + Number(l.trees));
  const got = new Map();
  for (const x of [...plan.totes.flat(), ...(plan.bags || [])]) got.set(x.variety_id, (got.get(x.variety_id) || 0) + Number(x.trees));
  if (want.size !== got.size || [...want].some(([k, v]) => got.get(k) !== v)) return null;
  const big = (list) => [...list].sort((a, b) => b.trees - a.trees);
  return { custom: [...want.values()].reduce((s, n) => s + n, 0), totes: plan.totes.map(big), bags: big(plan.bags || []), manual: true };
}

export function customPlan(lines) {
  const manual = handPlan(lines);
  if (manual) return manual;
  const items = lines
    .filter((l) => l.kind === 'tote' && Number(l.trees) > 0)
    .map((l) => ({ variety_id: l.variety_id ?? null, trees: Number(l.trees) }))
    .map((it) => ({ ...it, polly: isPolly(session.variety(it.variety_id)), heavy: isHeavy(session.variety(it.variety_id)) }));
  const custom = items.reduce((s, l) => s + l.trees, 0);
  const polly = items.filter((it) => it.polly).reduce((s, l) => s + l.trees, 0);
  const heavy = items.filter((it) => it.heavy).reduce((s, l) => s + l.trees, 0);
  let split = toteSplit(custom, polly, heavy);
  // Full totes plus a few extra in bags: fill the totes up.
  const fillUp = split.bagged > 0 && split.totes > 0;
  // Tries a few ways and keeps the one that splits the fewest varieties. First choice
  // (Tyler's example): smallest varieties together in the first tote, so the big ones
  // get a tote of their own. 360 McDonald, 120 Polly-O, 200 York, 120 Wepster:
  // one tote of McDonald, one of Polly-O, York and Wepster.
  const small = [...items].sort((a, b) => a.trees - b.trees);
  const bySize = [...items].sort((a, b) => b.trees - a.trees);
  const pollyFirst = [...items].sort((a, b) => b.polly - a.polly || b.trees - a.trees);
  const heavyFirst = [...items].sort((a, b) => b.polly - a.polly || b.heavy - a.heavy || b.trees - a.trees);
  const tryAll = () => [
    packCustom(small, split, 'first'),
    packCustom(bySize, split, fillUp ? 'fullest' : 'emptiest'),
    packCustom(pollyFirst, split, fillUp ? 'fullest' : 'emptiest'),
    packCustom(heavyFirst, split, fillUp ? 'fullest' : 'emptiest'),
  ].reduce((x, y) => (y.bad < x.bad || (y.bad === x.bad && y.splits < x.splits) ? y : x));
  let best = tryAll();
  // Never more in bags than the rule allows: if the trees won't fit, add a tote.
  while (best.bad > 0 && split.totes < 50) {
    split = { totes: split.totes + 1, bagged: 0 };
    best = tryAll();
  }
  const big = (list) => [...list].sort((a, b) => b.trees - a.trees);
  return { custom, totes: best.totes.map(big), bags: big(best.bags) };
}

// Puts the varieties (in the given order, placed `how`) into split.totes totes and split.bagged bag
// room. A tote holds 600; one holding Polly-O holds 540; one holding more than 200
// Polly-O and York together holds 400.
function packCustom(order, split, how) {
  const bins = Array.from({ length: split.totes }, () => ({ used: 0, polly: false, heavy: 0, items: [] }));
  const bag = { room: split.bagged, items: [] };
  const cap = (b, polly, heavy) => (heavy > HEAVY_MAX ? HEAVY_TOTE_TREES : polly ? POLLY_TOTE_TREES : TOTE_TREES);
  const roomFor = (b, it) => {
    const polly = b.polly || it.polly;
    if (!it.heavy) return Math.max(0, cap(b, polly, b.heavy) - b.used);
    // Heavy trees: up to 200 in the tote keeps it big; more makes it a tote of 400.
    const light = b.heavy >= HEAVY_MAX ? 0 : Math.min(HEAVY_MAX - b.heavy, cap(b, polly, b.heavy) - b.used);
    return Math.max(0, light, HEAVY_TOTE_TREES - b.used);
  };
  const add = (list, variety_id, trees) => {
    const same = list.find((x) => x.variety_id === variety_id);
    if (same) same.trees += trees;
    else list.push({ variety_id, trees });
  };
  const put = (b, it, trees) => {
    if (it.polly) b.polly = true;
    if (it.heavy) b.heavy += trees;
    add(b.items, it.variety_id, trees);
    b.used += trees;
  };
  const putBag = (it, trees) => { add(bag.items, it.variety_id, trees); bag.room -= trees; };
  const later = [];
  for (const it of order) {
    if (!bins.length) { putBag(it, it.trees); continue; }
    // 'first': the first tote it fits in; 'fullest' / 'emptiest': by room left.
    const fits = bins.filter((b) => roomFor(b, it) >= it.trees);
    if (how !== 'first') fits.sort((a, b) => (how === 'fullest' ? roomFor(a, it) - roomFor(b, it) : roomFor(b, it) - roomFor(a, it)));
    if (fits.length) { put(fits[0], it, it.trees); continue; }
    if (bag.room >= it.trees) { putBag(it, it.trees); continue; }
    later.push(it);
  }
  let bad = 0;
  for (const it of later) {
    // Must be split: bags first, then the roomiest totes.
    let rest = it.trees;
    const inBag = Math.min(rest, Math.max(0, bag.room));
    if (inBag > 0) { putBag(it, inBag); rest -= inBag; }
    for (const b of [...bins].sort((a, b) => roomFor(b, it) - roomFor(a, it))) {
      if (!rest) break;
      const n = Math.min(rest, roomFor(b, it));
      if (n > 0) { put(b, it, n); rest -= n; }
    }
    if (rest) { bad += rest; putBag(it, rest); }
  }
  return { totes: bins.map((b) => b.items).filter((x) => x.length), bags: bag.items, splits: later.length, bad };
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
      plan.bags.length > 0 && h('li', { class: 'bags' }, h('b', {}, `${bagCount} bag${bagCount === 1 ? '' : 's'}: `), list(plan.bags), ` (up to ${BAG_TREES} trees a bag${plan.bags.some((p) => bagSize(p.variety_id) < BAG_TREES) ? `, ${POLLY_BAG_TREES} for Polly-O` : ''})`)));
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

// Some of a not-packed order is checked off as packed (all or part of a variety), the
// same check-offs the order page counts: the custom tote amount on printed orders, the
// variety's whole amount on orders not printed yet.
export function partlyPacked(o) {
  if (o.status !== 'not_packed' || !o.checks?.length) return false;
  const target = (vid) => (o.lines || [])
    .filter((l) => l.variety_id === vid && (!o.tag_printed_at || l.kind === 'tote'))
    .reduce((s, l) => s + (Number(l.trees) || 0), 0);
  return o.checks.some((c) => c.trees === target(c.variety_id) && (c.packed == null || c.packed > 0));
}

// Partially delivered (Tyler, 2026-12-21): some of the order went out, the rest is still
// to come. o.delivered lists what went out so far ({ kind, variety_id, box_size, boxes, trees }).
export const partlyDelivered = (o) => o?.status !== 'delivered' && (o?.delivered || []).length > 0;
export const partlyDeliveredBadge = () => h('span', { class: 'badge part-delivered-badge' }, 'Partially delivered');

// Each line of the order (added up per kind, variety and box size) with how much went out
// in partial deliveries and how much is left: [{ kind, variety_id, box_size, boxes, trees,
// sentBoxes, sentTrees, leftBoxes, leftTrees }].
export function deliveryLines(o) {
  const key = (l) => `${l.kind}|${l.variety_id}|${l.kind === 'bank' ? l.box_size : ''}`;
  const m = new Map();
  for (const l of o?.lines || []) {
    const k = key(l);
    const cur = m.get(k) || { kind: l.kind, variety_id: l.variety_id, box_size: l.kind === 'bank' ? l.box_size : null, boxes: 0, trees: 0, sentBoxes: 0, sentTrees: 0 };
    cur.boxes += Number(l.boxes) || 0;
    cur.trees += Number(l.trees) || 0;
    m.set(k, cur);
  }
  for (const d of o?.delivered || []) {
    const cur = m.get(key(d));
    if (!cur) continue;
    cur.sentBoxes += Number(d.boxes) || 0;
    cur.sentTrees += Number(d.trees) || 0;
  }
  return [...m.values()].map((l) => ({ ...l, leftBoxes: l.boxes - l.sentBoxes, leftTrees: l.trees - l.sentTrees }));
}

// What an order still has to deliver, in the same shape as its lines.
export function linesLeft(o) {
  if (!(o?.delivered || []).length) return o?.lines || [];
  return deliveryLines(o).filter((l) => l.leftTrees > 0).map((l) => ({
    kind: l.kind, variety_id: l.variety_id, box_size: l.box_size, boxes: l.kind === 'bank' ? l.leftBoxes : null, trees: l.leftTrees,
  }));
}

// How far along an order is, for "Progress" order on Customer Orders: not printed,
// printed, partially packed, packed (customer not told yet), packed and told,
// partially delivered, delivered.
export function progressStage(o) {
  if (o.status === 'delivered') return 6;
  if (partlyDelivered(o)) return 5;
  if (o.status === 'packed') return o.customer_notified_at ? 4 : 3;
  if (partlyPacked(o)) return 2;
  return o.tag_printed_at ? 1 : 0;
}
