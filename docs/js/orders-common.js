// Shared order wording, used by the order list and the order screen.
import { session } from './session.js';
import { h, fmt, dot } from './ui.js';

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
      h('b', {}, kind === 'tote' ? 'Totes: ' : 'Bank: '),
      items.map((l, i) => [i ? ', ' : '', dot(session.variety(l.variety_id)), text(l)]),
    );
  };
  return h(
    'span',
    { class: 'summary-line' },
    part('tote', (l) => `${fmt(l.trees)} ${session.variety(l.variety_id)?.name}`),
    part('bank', (l) => `${l.boxes} box${l.boxes === 1 ? '' : 'es'} ${session.variety(l.variety_id)?.name}`),
    !lines.length && h('span', { class: 'muted' }, 'No contents yet'),
  );
}
