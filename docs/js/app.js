// Starts the website: loads shared data, shows the sign-in screen or the
// requested section, and draws the menu.
import { api } from './api.js?v=aeb5ca10d26b';
import { session } from './session.js?v=aeb5ca10d26b';
import { h, errorBox, toast } from './ui.js?v=aeb5ca10d26b';
import { signInView } from './views/signin.js?v=aeb5ca10d26b';
import { packView } from './views/pack.js?v=aeb5ca10d26b';
import { inventoryView } from './views/inventory.js?v=aeb5ca10d26b';
import { ordersView } from './views/orders.js?v=aeb5ca10d26b';
import { orderView } from './views/order.js?v=aeb5ca10d26b';
import { historyView } from './views/history.js?v=aeb5ca10d26b';
import { adminView } from './views/admin.js?v=aeb5ca10d26b';
import { showTag, tagFromLink } from './box-tag.js?v=aeb5ca10d26b';

const app = document.getElementById('app');

// [hash, label, who can see it]
const SECTIONS = [
  ['pack', 'Pack Trees', () => session.can('can_pack')],
  ['inventory', 'Inventory', () => true],
  ['orders', 'Customer Orders', () => true],
  ['history', 'History', () => true],
  ['admin', 'Settings', () => session.can('is_admin')],
];

function homeFor() {
  return session.can('can_pack') ? 'pack' : 'inventory';
}

function parseHash() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  return { parts, params: Object.fromEntries(new URLSearchParams(query)) };
}

export function go(hash) {
  if (location.hash === '#/' + hash) render();
  else location.hash = '#/' + hash;
}

async function loadShared() {
  const data = await api.bootstrap();
  session.employees = data.employees;
  session.varieties = data.varieties;
  session.settings = data.settings;
  session.employee = data.employees.find((e) => e.id === session.employeeId && e.active) || null;
  if (session.employee?.is_admin && !session.adminToken) session.employee = null;
  if (!session.employee) session.signOut();
  document.getElementById('brand').textContent = session.settings.site_name || 'Birkemeier Nursery';
  document.title = session.settings.site_name || 'Birkemeier Nursery';
}

function drawNav(current) {
  const nav = document.getElementById('nav');
  nav.replaceChildren(
    ...SECTIONS.filter(([, , visible]) => visible()).map(([key, label]) =>
      h('a', { href: `#/${key}`, class: current === key ? 'active' : '' }, label),
    ),
  );
  document.getElementById('switch').textContent = `${session.employee.name} · Switch`;
  document.getElementById('topbar').hidden = false;
}

let renderCount = 0;
export async function render({ keepScroll = false } = {}) {
  const myRender = ++renderCount;
  const y = window.scrollY;
  if (!keepScroll) window.scrollTo(0, 0);
  // A box tag opened from a link (printing from the iPhone app): no sign-in needed,
  // everything the tag shows is in the link.
  const tag = parseHash();
  if (tag.parts[0] === 'tag') {
    const data = tagFromLink(tag.params.d || '');
    if (data) {
      if (document.querySelector('.tag-overlay')) return;
      app.replaceChildren();
      showTag(data, () => go(session.employee ? `orders/${data.id}` : ''));
      return;
    }
  }
  if (!session.employee) {
    document.getElementById('topbar').hidden = true;
    document.getElementById('alerts').hidden = true;
    // After choosing a name, continue to the screen in the link (e.g. from a QR code).
    app.replaceChildren(signInView(() => render()));
    return;
  }
  const { parts, params } = parseHash();
  let section = parts[0];
  const allowed = SECTIONS.find(([key, , visible]) => key === section && visible());
  if (!allowed) {
    section = homeFor();
    history.replaceState(null, '', `#/${section}`);
  }
  drawNav(section);
  showAlerts();
  const views = {
    pack: () => packView(),
    inventory: () => inventoryView(),
    orders: () => (parts[1] ? orderView(parts[1], { scan: parts[2] === 'scan' }) : ordersView(params)),
    history: () => historyView(params),
    admin: () => adminView(),
  };
  try {
    const node = await views[section]();
    if (myRender === renderCount) {
      app.replaceChildren(node);
      if (keepScroll) window.scrollTo(0, y);
    }
  } catch (err) {
    if (myRender === renderCount) app.replaceChildren(errorBox(err, render));
  }
}

// New delivery notes, in big red letters at the top of every screen, for the people
// who get delivery note alerts (Nancy), until one of them marks the notes seen.
export async function showAlerts() {
  const box = document.getElementById('alerts');
  if (!session.employee?.delivery_alerts) {
    box.hidden = true;
    return;
  }
  let alerts = [];
  try {
    ({ alerts } = await api.deliveryAlerts());
  } catch {
    return;
  }
  box.hidden = !alerts.length;
  box.replaceChildren(
    alerts.length
      ? h('div', { class: 'alert-box', role: 'alert' },
          h('h2', {}, `⚠ New delivery note${alerts.length === 1 ? '' : 's'} (${alerts.length})`),
          h('ul', {}, alerts.map((a) =>
            h('li', {},
              h('a', { href: `#/orders/${a.id}` }, `${a.customer_name} #${a.id}`),
              h('div', { class: 'note' }, a.delivery_notes),
              h('button', { class: 'btn small', onclick: async (e) => {
                e.target.disabled = true;
                try {
                  await api.deliveryNotesSeen(a.id);
                  render({ keepScroll: true });
                } catch (err) {
                  toast(err.message, 'error');
                  e.target.disabled = false;
                }
              } }, 'Mark as seen')))))
      : '',
  );
}

// Reloads everything from the server (used by the Refresh button and after saves).
export async function refresh(opts) {
  try {
    await loadShared();
  } catch (err) {
    if (!opts?.quiet) toast(err.message, 'error');
  }
  await render(opts);
}

document.getElementById('refresh').addEventListener('click', async (e) => {
  e.target.disabled = true;
  await refresh();
  e.target.disabled = false;
  toast('Up to date');
});
document.getElementById('switch').addEventListener('click', () => {
  session.signOut();
  render();
});
window.addEventListener('hashchange', render);
window.addEventListener('nursery:signed-out', () => {
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  toast('Please sign in again with your password.', 'error');
  render();
});
// Keep the numbers fresh while the website is open, without disturbing anyone
// who is filling something in: screens that only show information refresh every
// minute, and when the phone comes back to the website. Packing and order
// screens are left alone; the Refresh button still works there.
function autoRefresh() {
  if (document.hidden || !session.employee) return;
  const { parts } = parseHash();
  const readOnly = ['inventory', 'history'].includes(parts[0]) || (parts[0] === 'orders' && !parts[1]);
  if (!readOnly || window.nurseryInTheMiddle?.()) return;
  refresh({ keepScroll: true, quiet: true });
}
setInterval(autoRefresh, 60 * 1000);
// Back after a while (e.g. phone was in a pocket): fresh data on any screen.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000 && session.employee && !document.querySelector('dialog')) refresh({ quiet: true });
  else autoRefresh();
});

(async function start() {
  try {
    await loadShared();
  } catch (err) {
    app.replaceChildren(errorBox(err, start));
    return;
  }
  render();
})();
