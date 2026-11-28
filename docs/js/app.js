// Starts the website: loads shared data, shows the sign-in screen or the
// requested section, and draws the menu.
import { api } from './api.js';
import { session } from './session.js';
import { h, errorBox, toast } from './ui.js';
import { signInView } from './views/signin.js';
import { packView } from './views/pack.js';
import { inventoryView } from './views/inventory.js';
import { ordersView } from './views/orders.js';
import { orderView } from './views/order.js';
import { historyView } from './views/history.js';
import { adminView } from './views/admin.js';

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
export async function render() {
  const myRender = ++renderCount;
  window.scrollTo(0, 0);
  if (!session.employee) {
    document.getElementById('topbar').hidden = true;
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
  const views = {
    pack: () => packView(),
    inventory: () => inventoryView(),
    orders: () => (parts[1] ? orderView(parts[1]) : ordersView(params)),
    history: () => historyView(params),
    admin: () => adminView(),
  };
  try {
    const node = await views[section]();
    if (myRender === renderCount) app.replaceChildren(node);
  } catch (err) {
    if (myRender === renderCount) app.replaceChildren(errorBox(err, render));
  }
}

// Reloads everything from the server (used by the Refresh button and after saves).
export async function refresh() {
  try {
    await loadShared();
  } catch (err) {
    toast(err.message, 'error');
  }
  await render();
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
// Coming back to the website after a while (e.g. phone was in a pocket): get fresh data.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000 && !document.querySelector('dialog')) refresh();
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
