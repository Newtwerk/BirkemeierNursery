// Customer Orders: the list.
import { api } from '../api.js?v=0db203d8b78e';
import { session } from '../session.js?v=0db203d8b78e';
import { h, formatDate, toast } from '../ui.js?v=0db203d8b78e';
import { render } from '../app.js?v=0db203d8b78e';
import { recordToteReturn } from './returns.js?v=0db203d8b78e';
import { statusBadge, draftBadge, linesSummary, toteLine } from '../orders-common.js?v=0db203d8b78e';

const FILTERS = [
  ['open', 'Open', (o) => o.status !== 'delivered'],
  ['not_packed', 'To pack', (o) => o.status === 'not_packed'],
  ['packed', 'Awaiting delivery', (o) => o.status === 'packed'],
  ['delivered', 'Delivered', (o) => o.status === 'delivered'],
  ['all', 'All', () => true],
];

export async function ordersView(params) {
  const { orders } = await api.orders();
  const drafts = orders.filter((o) => o.draft_by);
  const shareAll = async (e) => {
    e.target.disabled = true;
    try {
      const res = await api.shareDrafts({});
      toast(`Shared ${res.shared} draft${res.shared === 1 ? '' : 's'} with everyone`);
      render();
    } catch (err) {
      toast(err.message, 'error');
      e.target.disabled = false;
    }
  };
  const active = FILTERS.find(([key]) => key === params.show) || FILTERS[0];
  const search = (params.q || '').toLowerCase();
  const shown = orders.filter(active[2]).filter((o) => !search || o.customer_name.toLowerCase().includes(search));
  if (active[0] === 'delivered' || active[0] === 'all') shown.sort((a, b) => b.id - a.id);
  // Delivered orders with new delivery notes come first.
  if (active[0] === 'delivered') shown.sort((a, b) => (b.delivery_notes_unseen || 0) - (a.delivery_notes_unseen || 0));
  // Red count on the Delivered tab for the people who get delivery alerts (Nancy).
  const alertsFor = session.employee?.delivery_alerts || session.can('is_admin');
  const unseenDelivered = alertsFor ? orders.filter((o) => o.status === 'delivered' && o.delivery_notes_unseen).length : 0;

  const searchBox = h('input', {
    type: 'search',
    placeholder: 'Search customer',
    value: params.q || '',
    onchange: (e) => (location.hash = `#/orders?show=${active[0]}&q=${encodeURIComponent(e.target.value)}`),
  });

  return h(
    'section',
    { class: 'orders' },
    h(
      'div',
      { class: 'toolbar' },
      session.can('can_manage_orders') && h('a', { class: 'btn primary', href: '#/orders/new' }, '+ New order'),
      h('button', { class: 'btn', onclick: () => recordToteReturn(orders.map((o) => o.customer_name)) }, '↩ Tote return'),
      h('a', { class: 'btn', href: '#/orders/returns' }, 'Tote returns list'),
      (session.employee?.delivery_alerts || session.can('is_admin')) && h('a', { class: 'btn', href: '#/orders/voice' }, 'Voice notes'),
      searchBox,
    ),
    drafts.length > 0 &&
      h('div', { class: 'card draft-card draft-bar' },
        h('span', {}, `You have ${drafts.length} draft order${drafts.length === 1 ? '' : 's'} only you can see.`),
        h('button', { class: 'btn primary', onclick: shareAll }, 'Share all drafts')),
    h(
      'div',
      { class: 'filters' },
      FILTERS.map(([key, label, test]) =>
        h(
          'a',
          { href: `#/orders?show=${key}`, class: 'pill' + (key === active[0] ? ' active' : '') },
          label,
          key !== 'all' && key !== 'delivered' && h('span', { class: 'count' }, orders.filter(test).length),
          key === 'delivered' && unseenDelivered > 0 && h('span', { class: 'count alert-count', title: 'New delivery notes' }, `${unseenDelivered} new`),
        ),
      ),
    ),
    shown.length
      ? h(
          'ul',
          { class: 'order-list' },
          shown.map((o) =>
            h(
              'li',
              { class: o.draft_by ? 'draft' : '' },
              h(
                'a',
                { href: `#/orders/${o.id}` },
                h('div', { class: 'ol-top' }, h('strong', {}, o.customer_name), o.delivery_notes_unseen ? h('span', { class: 'badge st-alert' }, 'New delivery note') : '', o.draft_by ? draftBadge() : statusBadge(o.status)),
                h('div', { class: 'ol-date muted' }, o.pickup_date ? `Pickup ${formatDate(o.pickup_date)}` : 'No pickup date', ` · #${o.id}`),
                linesSummary(o.lines),
                o.delivery_notes && h('div', { class: 'small' + (o.delivery_notes_unseen ? ' red-flag' : '') }, `Delivery notes: ${o.delivery_notes}`),
                h('div', { class: 'small' }, toteLine(o.lines)),
              ),
            ),
          ),
        )
      : h('p', { class: 'muted center' }, 'No orders here.'),
  );
}
