// Tote returns: customers bringing tote boxes back. Recording one flags it in red for
// Nancy (everyone with delivery alerts) until she marks it seen.
import { api } from '../api.js?v=eb2768f16670';
import { session } from '../session.js?v=eb2768f16670';
import { h, fmt, toast, openDialog, field, newRequestId, formatWhen } from '../ui.js?v=eb2768f16670';
import { render } from '../app.js?v=eb2768f16670';

// The "Tote return" form. customers: names to suggest (typing any name also works).
export async function recordToteReturn(customers = []) {
  const listId = 'tote-customers';
  const name = h('input', { type: 'text', maxLength: 120, list: listId, autocomplete: 'off', placeholder: 'Customer name' });
  const totes = h('input', { type: 'number', min: 1, step: 1, inputMode: 'numeric', placeholder: 'Number of totes' });
  const notes = h('textarea', { rows: 2, maxLength: 1000, placeholder: 'Optional' });
  const requestId = newRequestId();
  const ok = await openDialog({
    title: 'Tote return',
    body: [
      h('datalist', { id: listId }, [...new Set(customers)].sort().map((c) => h('option', { value: c }))),
      field('Customer', name),
      field('Totes returned', totes),
      field('Notes', notes),
    ],
    confirmLabel: 'Record return',
    onConfirm: () => {
      if (!name.value.trim()) throw new Error('Enter the customer name.');
      return api.createToteReturn({ customer_name: name.value, totes: Number(totes.value), notes: notes.value, request_id: requestId });
    },
  });
  if (ok) {
    toast('Tote return recorded');
    render({ keepScroll: true });
  }
}

export async function returnsView() {
  const [{ returns }, { orders }] = await Promise.all([api.toteReturns(), api.orders()]);
  const canSee = session.employee?.delivery_alerts || session.can('is_admin');
  const seen = async (r, btn) => {
    btn.disabled = true;
    try {
      await api.toteReturnSeen(r.id);
      render({ keepScroll: true });
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  };
  return h('section', { class: 'returns' },
    h('a', { href: '#/orders', class: 'link' }, '← All orders'),
    h('h1', {}, 'Totes'),
    h('div', { class: 'toolbar' },
      h('button', { class: 'btn primary', onclick: () => recordToteReturn(orders.map((o) => o.customer_name)) }, '↩ Record a tote return')),
    returns.length
      ? h('div', { class: 'hist-wrap' }, h('table', { class: 'order-log' },
          h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Customer'), h('th', {}, 'Totes'), h('th', {}, 'Notes'), h('th', {}, 'Recorded by'))),
          h('tbody', {}, returns.map((r) => {
            const btn = h('button', { class: 'btn small', onclick: () => seen(r, btn) }, 'Mark as seen');
            return h('tr', { class: r.unseen ? 'unseen-row' : '' },
              h('td', { class: 'when' }, formatWhen(r.created_at)),
              h('td', {}, h('strong', {}, r.customer_name), r.order_id ? [' ', h('a', { class: 'link small', href: `#/orders/${r.order_id}` }, `order #${r.order_number ?? r.order_id}`)] : '', r.unseen ? [' ', h('span', { class: 'badge st-alert' }, 'New')] : ''),
              h('td', {}, fmt(r.totes)),
              h('td', {}, r.notes || ''),
              h('td', {}, r.employee_name, r.unseen && canSee ? [' ', btn] : ''));
          }))))
      : h('p', { class: 'muted center' }, 'No tote returns yet.'),
  );
}
