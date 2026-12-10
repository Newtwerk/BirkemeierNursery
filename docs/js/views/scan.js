// The screen a box tag's QR code opens. No sign-in, nothing else on the website can be
// reached from it, and it can only move this one order forward: Not Packed to Packed or
// Delivered, Packed to Delivered. It can never undo a mark.
import { api } from '../api.js?v=b31cda0840bd';
import { h, toast, openDialog, openedBoxQuestion } from '../ui.js?v=b31cda0840bd';

const LABEL = { not_packed: 'Not Packed', packed: 'Packed', delivered: 'Delivered' };
const CLS = { not_packed: 'st-not', packed: 'st-packed', delivered: 'st-done' };
const NEXT = { not_packed: ['packed', 'delivered'], packed: ['delivered'], delivered: [] };

export async function scanTagView(token) {
  const root = h('section', { class: 'scan-only' });
  let order;
  try {
    ({ order } = await api.scanOrder(token));
  } catch (err) {
    root.append(h('div', { class: 'card' }, h('h1', {}, 'Box tag'), h('p', {}, err.message)));
    return root;
  }
  const draw = () => {
    const mark = async (status) => {
      // Packing may mean opening a bank box: with more than one size in the yard, ask
      // which one was opened.
      // Straight to Delivered counts the custom trees as packed, so no box was opened.
      const questions = status === 'delivered' && order.status === 'not_packed' ? [] : (order.box_choices || []).map(openedBoxQuestion);
      const ok = await openDialog({
        title: `Mark ${LABEL[status]}?`,
        body: [
          h('p', {}, `${order.customer_name} will be marked ${LABEL[status]}. This can't be undone from a box tag.`),
          questions.map((q) => q.node),
        ],
        confirmLabel: `Mark ${LABEL[status]}`,
        onConfirm: async () => {
          const open_box_sizes = {};
          for (const q of questions) {
            const value = q.value();
            if (value == null) throw new Error(`Pick which ${q.name} bank box you opened.`);
            open_box_sizes[q.varietyId] = value;
          }
          ({ order } = await api.scanMark(token, status, open_box_sizes));
        },
      });
      if (!ok) return;
      toast(`Marked ${LABEL[status]} ✓`);
      draw();
    };
    const btn = (status) => {
      const done = order.status === status || (status === 'packed' && order.status === 'delivered');
      return h('button', {
        class: `btn scan-btn ${done ? 'selected ' + CLS[status] : ''}`,
        disabled: !NEXT[order.status].includes(status),
        onclick: () => mark(status),
      }, done ? `${LABEL[status]} ✓` : `Mark ${LABEL[status]}`);
    };
    const fmt = (n) => Number(n || 0).toLocaleString('en-US');
    root.replaceChildren(
      h('h1', { class: 'scan-name' }, order.customer_name),
      h('div', { class: 'status-head' }, h('span', {}, 'Status now: '), h('span', { class: `badge ${CLS[order.status]}` }, LABEL[order.status])),
      h('div', { class: 'scan-buttons' }, btn('packed'), btn('delivered')),
      h('ul', { class: 'plain scan-lines' }, order.lines.map((l) =>
        h('li', {},
          h('span', { class: 'dot', style: { background: l.color_hex } }), ' ',
          h('b', {}, l.name), ' ',
          l.kind === 'bank' ? `${l.boxes} bank box${l.boxes === 1 ? '' : 'es'} of ${fmt(l.box_size)}` : `${fmt(l.trees)} trees`))),
      h('p', { class: 'muted small' }, 'This screen can only mark this order Packed or Delivered.'),
    );
  };
  draw();
  return root;
}
