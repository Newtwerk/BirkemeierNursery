// Customer Orders: the list.
import { api } from '../api.js?v=eb2768f16670';
import { session } from '../session.js?v=eb2768f16670';
import { h, fmt, formatDate, formatPickup, toast } from '../ui.js?v=eb2768f16670';
import { matchScore } from '../fuzzy.js?v=eb2768f16670';
import { render } from '../app.js?v=eb2768f16670';
import { statusBadge, draftBadge, othersDraftBadge, notPrintedBadge, isOthersDraft, varietyTotals, toteLine, pickupBanner, partlyPacked, progressStage, partlyDelivered, partlyDeliveredBadge } from '../orders-common.js?v=eb2768f16670';

// "Not Printed" / "Printed": not packed yet, by whether the box tag was printed (set on the order).
// "Showing:" choices, from least done to most done (Tyler, 2026-12-07).
const FILTERS = [
  // Delivered orders are left out of All orders (Tyler, 2026-12-09); they have their own choice.
  ['all', 'All orders', (o) => o.status !== 'delivered'],
  ['not_printed', 'Not printed', (o) => o.status === 'not_packed' && !o.tag_printed_at],
  ['printed', 'Printed', (o) => o.status === 'not_packed' && !!o.tag_printed_at],
  ['partial', 'Partially packed', (o) => partlyPacked(o)],
  ['packed', 'Packed', (o) => o.status === 'packed'],
  ['notify', 'Need notified', (o) => o.status === 'packed' && !o.customer_notified_at],
  ['part_delivered', 'Partially delivered', (o) => partlyDelivered(o)],
  ['delivered', 'Delivered', (o) => o.status === 'delivered'],
];
// Only shown to someone with drafts (Nancy).
const DRAFTS = ['drafts', 'My drafts', (o) => !!o.draft_by && !isOthersDraft(o)];

const orderSize = (o) => o.lines.reduce((sum, l) => sum + (Number(l.trees) || 0), 0);
const byPickup = (a, b) => (a.pickup_date || '9999').localeCompare(b.pickup_date || '9999') || a.customer_name.localeCompare(b.customer_name);
// The variety an order has the most trees of (bank boxes and custom together), and how many.
function mainVariety(o) {
  const by = new Map();
  for (const l of o.lines) by.set(l.variety_id, (by.get(l.variety_id) || 0) + (Number(l.trees) || 0));
  let best = null;
  for (const [vid, n] of by) if (!best || n > best.trees) best = { vid, trees: n };
  return best || { vid: null, trees: 0 };
}
// Variety sort (Tyler, 2026-12-09): orders grouped by their main variety, in the order
// varieties are listed on the site; lowest order number first within a group (Tyler).
const varietyRank = (vid) => { const i = session.varieties.findIndex((v) => v.id === vid); return i < 0 ? 9999 : i; };
const byVariety = (a, b) => {
  const x = mainVariety(a);
  const y = mainVariety(b);
  return varietyRank(x.vid) - varietyRank(y.vid) || (a.order_number ?? a.id) - (b.order_number ?? b.id);
};
const SORTS = [
  ['default', 'Progress', (a, b) => progressStage(a) - progressStage(b)],
  ['name', 'A to Z', (a, b) => a.customer_name.localeCompare(b.customer_name, 'en', { sensitivity: 'base' })],
  ['pickup', 'Pickup date', byPickup],
  ['variety', 'Main variety', byVariety],
  ['size', 'Biggest first', (a, b) => orderSize(b) - orderSize(a) || a.customer_name.localeCompare(b.customer_name)],
];

export async function ordersView(params) {
  // Orders without a printed box tag are listed for Nancy (drafts first), and for people
  // with "See drafts" (Tyler, Trent), who also see everyone's drafts, labeled.
  const { orders: everything } = await api.orders();
  // People who can see other people's drafts (Tyler, Trent) get a "Show drafts" box,
  // remembered on their phone. Unticked, those drafts leave the list, the tab counts and
  // the search suggestions. Shown, they sit below the other orders.
  const othersDrafts = everything.filter(isOthersDraft);
  const draftsKey = `orders-show-drafts-${session.employee?.id || ''}`;
  let showDrafts = true;
  try { showDrafts = localStorage.getItem(draftsKey) !== 'no'; } catch {}
  const all = showDrafts ? everything : everything.filter((o) => !isOthersDraft(o));
  const orders = all;
  const drafts = all.filter(DRAFTS[2]);
  const draftsToggle = othersDrafts.length > 0 && h('label', { class: 'show-drafts small' },
    h('input', { type: 'checkbox', checked: showDrafts, onchange: (e) => {
      try { localStorage.setItem(draftsKey, e.target.checked ? 'yes' : 'no'); } catch {}
      render();
    } }),
    ` Show drafts (${othersDrafts.length})`);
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
  const tabs = drafts.length ? [...FILTERS, DRAFTS] : FILTERS;
  const active = tabs.find(([key]) => key === params.show) || FILTERS[0];
  // Search forgives small misspellings (see fuzzy.js); best matches first.
  const search = params.q || '';
  const scoreOf = new Map(search ? orders.map((o) => [o.id, matchScore(search, o.customer_name)]) : []);
  const shown = orders.filter(active[2]).filter((o) => !search || scoreOf.get(o.id) != null);
  if (active[0] === 'delivered') shown.sort((a, b) => b.id - a.id);
  // Delivered orders with new delivery notes come first.
  if (active[0] === 'delivered') shown.sort((a, b) => (b.delivery_notes_unseen || 0) - (a.delivery_notes_unseen || 0));
  // Sort chosen by the person (kept in the address so it stays when switching tabs).
  // Order size is only used to put the list in order; it is never shown as a number.
  // The last sort each person picked is remembered on their phone and used when the
  // address doesn't name one.
  const sortKey = `orders-sort-${session.employee?.id || ''}`;
  let saved = null;
  try { saved = localStorage.getItem(sortKey); } catch {}
  const sort = SORTS.find(([key]) => key === (params.sort || saved)) || SORTS[0];
  if (sort[2]) shown.sort(sort[2]);
  // Other people's drafts go below everything else (the sort above still orders each group).
  if (othersDrafts.length) shown.sort((a, b) => isOthersDraft(a) - isOthersDraft(b));
  if (search) shown.sort((a, b) => scoreOf.get(a.id) - scoreOf.get(b.id));
  const link = (show, q = params.q) =>
    `#/orders?show=${show}${q ? `&q=${encodeURIComponent(q)}` : ''}${sort[0] !== 'default' ? `&sort=${sort[0]}` : ''}`;
  const sortBox = h('select', { class: 'sort-select', 'aria-label': 'Sort orders', onchange: (e) => {
    const key = e.target.value;
    try { localStorage.setItem(sortKey, key); } catch {}
    location.hash = `#/orders?show=${active[0]}${params.q ? `&q=${encodeURIComponent(params.q)}` : ''}${key !== 'default' ? `&sort=${key}` : ''}`;
  } }, SORTS.map(([key, label]) => h('option', { value: key, selected: key === sort[0] }, label)));
  // Red count on the Delivered tab for the people who get delivery alerts (Nancy).
  const alertsFor = session.employee?.delivery_alerts || session.can('is_admin');
  const unseenDelivered = alertsFor ? orders.filter((o) => o.status === 'delivered' && o.delivery_notes_unseen).length : 0;

  // Suggestions under the search box while typing: the closest customer names (from
  // the orders this person can see), even with a letter or two wrong. Tap one to open it.
  const suggestBox = h('ul', { class: 'suggest', hidden: true });
  let picked = false; // a suggestion was tapped: don't also run the search
  const suggest = (text) => {
    const q = text.trim();
    const best = q
      ? orders.map((o) => ({ o, s: matchScore(q, o.customer_name) })).filter((x) => x.s != null)
        .sort((a, b) => a.s - b.s || a.o.customer_name.localeCompare(b.o.customer_name)).slice(0, 6)
      : [];
    suggestBox.replaceChildren(...best.map(({ o }) => h('li', {},
      h('a', { href: `#/orders/${o.id}`, onpointerdown: (e) => { e.preventDefault(); picked = true; location.hash = `#/orders/${o.id}`; } },
        h('b', {}, o.customer_name), h('span', { class: 'muted small' }, ` #${o.order_number ?? o.id}`), ' ', statusBadge(o.status)))));
    suggestBox.hidden = !best.length;
  };
  const searchBox = h('input', {
    type: 'search',
    placeholder: 'Search customer',
    autocomplete: 'off',
    value: params.q || '',
    oninput: (e) => suggest(e.target.value),
    onfocus: (e) => e.target.value && suggest(e.target.value),
    onblur: () => setTimeout(() => (suggestBox.hidden = true), 150),
    onchange: (e) => { if (!picked) location.hash = link(active[0], e.target.value); },
    onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
  });

  return h(
    'section',
    { class: 'orders' },
    pickupBanner(all),
    h(
      'div',
      { class: 'toolbar orders-bar' },
      session.can('can_manage_orders') && h('a', { class: 'btn primary small', href: '#/orders/new' }, '+ New order'),
      h('a', { class: 'btn small', href: '#/orders/returns' }, '↩ Totes'),
      !session.employee?.delivery_alerts && session.can('is_admin') && h('a', { class: 'btn small', href: '#/orders/voice' }, 'Voice notes'),
      h('a', { class: 'btn small', href: '#/orders/needed' }, 'Trees needed'),
    ),
    h('div', { class: 'orders-search' }, h('div', { class: 'search-wrap' }, searchBox, suggestBox), sortBox),
    draftsToggle,
    h('label', { class: 'showing' }, h('span', {}, 'Showing:'),
      h('select', { class: 'showing-select' + (active[0] === 'drafts' ? ' draft-select' : ''), 'aria-label': 'Which orders to show', onchange: (e) => { location.hash = link(e.target.value); } },
        tabs.map(([key, label, test]) => {
          const n = key === 'all' ? null : all.filter(test).length;
          const extra = key === 'delivered' ? (unseenDelivered > 0 ? ` (${unseenDelivered} new note${unseenDelivered === 1 ? '' : 's'})` : '') : n != null ? ` (${n})` : '';
          return h('option', { value: key, selected: key === active[0] }, label + extra);
        }))),
    active[0] === 'drafts' && drafts.length > 1 &&
      h('div', { class: 'draft-bar small' },
        h('span', {}, 'Only you can see these until you print their box tags.'),
        h('button', { class: 'btn small', onclick: shareAll }, 'Send all to everyone')),
    shown.length
      ? h(
          'ul',
          { class: 'order-list' },
          shown.map((o, i) => [
            // "Main variety" sort: a small heading where each variety's group starts.
            sort[0] === 'variety' && !search && (i === 0 || mainVariety(shown[i - 1]).vid !== mainVariety(o).vid) &&
              h('li', { class: 'variety-head' }, `Mostly ${session.variety(mainVariety(o).vid)?.name || 'no variety'}`),
            h(
              'li',
              { class: o.draft_by ? 'draft' : '' },
              h(
                'a',
                { href: `#/orders/${o.id}` },
                h('div', { class: 'ol-top' }, h('strong', {}, o.customer_name), o.delivery_notes_unseen ? h('span', { class: 'badge st-alert' }, 'New delivery note') : '', o.draft_by ? (isOthersDraft(o) ? othersDraftBadge(o) : draftBadge()) : h('span', { class: 'ol-badges' }, o.status === 'not_packed' && !o.tag_printed_at && notPrintedBadge(), partlyPacked(o) ? h('span', { class: 'badge partial-badge' }, 'Partially packed') : statusBadge(o.status), partlyDelivered(o) && partlyDeliveredBadge())),
                h('div', { class: 'ol-date muted' }, o.pickup_date ? `Pickup ${formatPickup(o)}` : 'No pickup date', ` · #${o.order_number ?? o.id}`, o.customer_notified_at && o.status !== 'delivered' && h('span', { class: 'notified-tag' }, ' · ✓ Customer notified')),
                o.pickup_note && h('div', { class: 'small' }, `Pickup note: ${o.pickup_note}`),
                varietyTotals(o.lines),
                o.returned?.length > 0 && h('div', { class: 'small returned-line' }, '↩ Returned: ', o.returned.map((r) => `${fmt(r.trees)} ${session.variety(r.variety_id)?.name || 'trees'}`).join(', ')),
                o.delivery_notes && h('div', { class: 'small' + (o.delivery_notes_unseen ? ' red-flag' : '') }, `Delivery notes: ${o.delivery_notes}`),
                h('div', { class: 'small' }, toteLine(o.lines, { short: true })),
              ),
            ),
          ]),
        )
      : h('p', { class: 'muted center' }, 'No orders here.'),
  );
}
