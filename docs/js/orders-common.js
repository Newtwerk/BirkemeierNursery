// Shared order wording, used by the order list and the order screen.
import { session } from './session.js?v=a69257833f41';
import { h, fmt, dot } from './ui.js?v=a69257833f41';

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

export function linesSummary(lines) {
  const part = (kind, text) => {
    const items = lines.filter((l) => l.kind === kind);
    if (!items.length) return null;
    return h(
      'span',
      { class: 'sum-part' },
      h('b', {}, kind === 'tote' ? 'Custom box: ' : 'Bank boxes: '),
      items.map((l, i) => [i ? ', ' : '', dot(session.variety(l.variety_id)), text(l)]),
    );
  };
  return h(
    'span',
    { class: 'summary-line' },
    part('tote', (l) => `${fmt(l.trees)} ${session.variety(l.variety_id)?.name} trees`),
    part('bank', (l) => `${l.boxes} ${session.variety(l.variety_id)?.name} box${l.boxes === 1 ? '' : 'es'} (${fmt(l.trees)} trees)`),
    !lines.length && h('span', { class: 'muted' }, 'No contents yet'),
  );
}

// A tote box holds up to 500 trees.
export const TOTE_TREES = 500;
// Bank boxes made from custom trees: 500 trees, except Wepster at 600 (Tyler's rule).
export const splitBoxSize = (variety) => (/^wepster$/i.test(variety?.name?.trim() || '') ? 600 : 500);
// Fewer leftover custom trees than this go in bags instead of a tote.
export const BAG_LIMIT = 260;

// Tote boxes going out with an order: one for each bank box, one for every full 500
// custom trees, and one more for the leftover custom trees when there are 260 or more
// of them. A smaller leftover (1 to 259 trees) goes in bags.
// E.g. 1,060 custom trees: 2 totes, and 60 trees in bags.
export function toteCount(lines) {
  const bankBoxes = lines.filter((l) => l.kind === 'bank').reduce((s, l) => s + (Number(l.boxes) || 0), 0);
  const custom = lines.filter((l) => l.kind === 'tote').reduce((s, l) => s + (Number(l.trees) || 0), 0);
  const left = custom % TOTE_TREES;
  const customTotes = Math.floor(custom / TOTE_TREES) + (left >= BAG_LIMIT ? 1 : 0);
  const bagged = left >= BAG_LIMIT ? 0 : left;
  return { totes: bankBoxes + customTotes, bankBoxes, custom, customTotes, customTote: customTotes > 0, bags: bagged > 0, bagged };
}

export function toteLine(lines) {
  const t = toteCount(lines);
  if (!t.bankBoxes && !t.custom) return null;
  const parts = [];
  if (t.bankBoxes) parts.push(`${t.bankBoxes} for bank boxes`);
  if (t.customTotes) parts.push(`${t.customTotes} for the ${fmt(t.custom)} custom trees`);
  return h('span', { class: 'tote-line' },
    h('b', {}, `Total tote boxes: ${t.totes}`),
    parts.length > 0 && ` (${parts.join(', ')})`,
    t.bags && h('span', { class: 'bags' }, t.customTotes ? ` · ${fmt(t.bagged)} custom trees go in bags` : ` · Custom trees (${fmt(t.custom)}) go in bags`));
}
