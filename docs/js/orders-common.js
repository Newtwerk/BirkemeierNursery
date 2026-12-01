// Shared order wording, used by the order list and the order screen.
import { session } from './session.js?v=83c01adecddc';
import { h, fmt, dot } from './ui.js?v=83c01adecddc';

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

// Tote boxes going out with an order: one for each bank box, plus one for the custom
// box when it holds 300 trees or more. Fewer custom trees (1 to 299) go in bags.
export function toteCount(lines) {
  const bankBoxes = lines.filter((l) => l.kind === 'bank').reduce((s, l) => s + (Number(l.boxes) || 0), 0);
  const custom = lines.filter((l) => l.kind === 'tote').reduce((s, l) => s + (Number(l.trees) || 0), 0);
  const customTote = custom > 299;
  return { totes: bankBoxes + (customTote ? 1 : 0), bankBoxes, custom, customTote, bags: custom > 0 && !customTote };
}

export function toteLine(lines) {
  const t = toteCount(lines);
  if (!t.bankBoxes && !t.custom) return null;
  const parts = [];
  if (t.bankBoxes) parts.push(`${t.bankBoxes} for bank boxes`);
  if (t.customTote) parts.push(`1 for the ${fmt(t.custom)} custom trees`);
  return h('span', { class: 'tote-line' },
    h('b', {}, `Total tote boxes: ${t.totes}`),
    parts.length > 0 && ` (${parts.join(', ')})`,
    t.bags && h('span', { class: 'bags' }, ` · Custom trees (${fmt(t.custom)}) go in bags`));
}
