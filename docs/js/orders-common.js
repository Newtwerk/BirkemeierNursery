// Shared order wording, used by the order list and the order screen.
import { session } from './session.js?v=7bac51916833';
import { h, fmt, dot } from './ui.js?v=7bac51916833';

export const STATUS = {
  not_packed: { label: 'Not Packed', cls: 'st-not' },
  packed: { label: 'Packed', cls: 'st-packed' },
  delivered: { label: 'Delivered', cls: 'st-done' },
};

export function statusBadge(status) {
  return h('span', { class: `badge ${STATUS[status].cls}` }, STATUS[status].label);
}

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
