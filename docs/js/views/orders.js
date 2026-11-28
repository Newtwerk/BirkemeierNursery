// Customer Orders: the list.
import { api } from '../api.js?v=ad432d0f03b3';
import { session } from '../session.js?v=ad432d0f03b3';
import { h, formatDate } from '../ui.js?v=ad432d0f03b3';
import { statusBadge, linesSummary, toteLine } from '../orders-common.js?v=ad432d0f03b3';

const FILTERS = [
  ['open', 'Open', (o) => o.status !== 'delivered'],
  ['not_packed', 'To pack', (o) => o.status === 'not_packed'],
  ['packed', 'Awaiting delivery', (o) => o.status === 'packed'],
  ['delivered', 'Delivered', (o) => o.status === 'delivered'],
  ['all', 'All', () => true],
];

export async function ordersView(params) {
  const { orders } = await api.orders();
  const active = FILTERS.find(([key]) => key === params.show) || FILTERS[0];
  const search = (params.q || '').toLowerCase();
  const shown = orders.filter(active[2]).filter((o) => !search || o.customer_name.toLowerCase().includes(search));
  if (active[0] === 'delivered' || active[0] === 'all') shown.sort((a, b) => b.id - a.id);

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
      searchBox,
    ),
    h(
      'div',
      { class: 'filters' },
      FILTERS.map(([key, label, test]) =>
        h(
          'a',
          { href: `#/orders?show=${key}`, class: 'pill' + (key === active[0] ? ' active' : '') },
          label,
          key !== 'all' && key !== 'delivered' && h('span', { class: 'count' }, orders.filter(test).length),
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
              {},
              h(
                'a',
                { href: `#/orders/${o.id}` },
                h('div', { class: 'ol-top' }, h('strong', {}, o.customer_name), statusBadge(o.status)),
                h('div', { class: 'ol-date muted' }, o.pickup_date ? `Pickup ${formatDate(o.pickup_date)}` : 'No pickup date', ` · #${o.id}`),
                linesSummary(o.lines),
                h('div', { class: 'small' }, toteLine(o.lines)),
              ),
            ),
          ),
        )
      : h('p', { class: 'muted center' }, 'No orders here.'),
  );
}
