// Starts the website: loads shared data, shows the sign-in screen or the
// requested section, and draws the menu.
import { api } from './api.js?v=dec4eee60961';
import { session } from './session.js?v=dec4eee60961';
import { h, errorBox, toast, autoGrowTextareas } from './ui.js?v=dec4eee60961';
import { signInView } from './views/signin.js?v=dec4eee60961';
import { packView } from './views/pack.js?v=dec4eee60961';
import { customOrdersView } from './views/custom-orders.js?v=dec4eee60961';
import { inventoryView } from './views/inventory.js?v=dec4eee60961';
import { ordersView } from './views/orders.js?v=dec4eee60961';
import { orderView } from './views/order.js?v=dec4eee60961';
import { historyView } from './views/history.js?v=dec4eee60961';
import { adminView } from './views/admin.js?v=dec4eee60961';
import { returnsView } from './views/returns.js?v=dec4eee60961';
import { neededView } from './views/needed.js?v=dec4eee60961';
import { homeView } from './views/home.js?v=dec4eee60961';
import { voiceNotesView } from './views/voice-notes.js?v=dec4eee60961';
import { inboxView } from './views/inbox.js?v=dec4eee60961';
import { scanTagView } from './views/scan.js?v=dec4eee60961';
import { showTag, tagFromLink } from './box-tag.js?v=dec4eee60961';

const app = document.getElementById('app');

// [hash, label, who can see it]
const simple = () => !!session.employee?.simple_home;
const SECTIONS = [
  ['home', 'Home', simple],
  ['pack', 'Pack Trees', () => session.can('can_pack')],
  ['inventory', 'Inventory', () => true],
  ['orders', 'Customer Orders', () => true],
  ['history', 'History', () => true],
  ['inbox', 'Notes', () => !!session.employee?.delivery_alerts],
  ['admin', 'Settings', () => session.can('is_admin')],
];

function homeFor() {
  if (simple()) return 'home';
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
    // The simple screen (Rich) shows only its own tab.
    ...SECTIONS.filter(([key, , visible]) => visible() && (!simple() || key === 'home')).map(([key, label]) =>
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
      // Opened in Safari from the home-screen app: Close shuts this Safari tab (the app
      // is still open behind it) instead of opening a second copy of the website here.
      showTag(data, () => {
        window.close();
        setTimeout(() => {
          document.querySelector('.tag-overlay')?.remove();
          document.body.classList.remove('printing-tag');
          app.replaceChildren(h('div', { class: 'card tag-done' },
            h('h2', {}, 'Box tag closed'),
            h('p', {}, 'Close this Safari tab and go back to the Birkemeier Nursery app on your home screen.'),
            h('a', { class: 'btn', href: location.pathname + location.search + (session.employee ? `#/orders/${data.id}` : '#/') }, 'Or open the website here')));
        }, 300);
      });
      return;
    }
  }
  // A box tag's QR code: its own locked screen, whoever is (or isn't) signed in.
  document.body.classList.toggle('scan-mode', tag.parts[0] === 's' || (!session.employee && tag.parts[0] === 'orders' && tag.parts[2] === 'scan'));
  if (tag.parts[0] === 's') {
    document.getElementById('topbar').hidden = true;
    document.getElementById('alerts').hidden = true;
    const node = await scanTagView(tag.parts[1] || '');
    if (myRender === renderCount) app.replaceChildren(node);
    return;
  }
  // An older tag's QR code (made before the locked screen) never offers a sign-in.
  if (!session.employee && tag.parts[0] === 'orders' && tag.parts[2] === 'scan') {
    document.getElementById('topbar').hidden = true;
    document.getElementById('alerts').hidden = true;
    app.replaceChildren(h('div', { class: 'card scan-only' }, h('h1', {}, 'Old box tag'),
      h('p', {}, 'This box tag was printed before the new QR codes. Ask the office to print a new tag for this order.')));
    return;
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
  // Simple screen (Rich): always the voice note screen, whatever page the phone was on
  // before (e.g. Pack Trees after switching names). Only a box tag's QR code opens an order.
  const qrScan = parts[0] === 'orders' && parts[2] === 'scan';
  if (!allowed || (simple() && section !== 'home' && !qrScan)) {
    section = homeFor();
    history.replaceState(null, '', `#/${section}`);
  }
  drawNav(section);
  showAlerts(section);
  const views = {
    home: () => homeView(),
    pack: () => (parts[1] === 'custom' ? customOrdersView(params.v, parts[2]) : packView()),
    inventory: () => inventoryView(),
    orders: () => (parts[1] === 'returns' ? returnsView() : parts[1] === 'voice' ? voiceNotesView() : parts[1] === 'needed' ? neededView() : parts[1] ? orderView(parts[1], { scan: parts[2] === 'scan' }) : ordersView(params)),
    history: () => historyView(params),
    inbox: () => inboxView(),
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

// For the people with the Notes tab (Nancy): a red banner on Inventory and Customer
// Orders, and a red dot on the tab, when anyone has added something new for her.
export async function showAlerts(section) {
  const box = document.getElementById('alerts');
  box.hidden = true;
  box.replaceChildren();
  if (!session.employee?.delivery_alerts || section === 'inbox') return;
  let info;
  try {
    info = await api.inboxCount();
  } catch {
    return;
  }
  const count = info.new_count;
  const tab = document.querySelector('#nav a[href="#/inbox"]');
  tab?.querySelector('.nav-new')?.remove();
  if (count) tab?.append(h('span', { class: 'nav-new' }, String(count)));
  if (section !== 'inventory' && section !== 'orders') return;
  const banners = [];
  // Tapping opens the oldest new thing: its order, or Notes for a voice note
  // (Tyler, 2026-12-10). It then counts as seen, so the next tap opens the next one.
  if (count) {
    const o = info.oldest;
    const href = o?.order_id ? `#/orders/${o.order_id}` : '#/inbox';
    banners.push(h('a', { class: 'inbox-banner', href, onclick: (e) => {
      if (!o?.order_id) return; // Notes marks everything seen itself
      e.preventDefault();
      api.inboxSeen(o.created_at).catch(() => {}).finally(() => { location.hash = href; });
    } }, `🔔 ${count} new thing${count === 1 ? '' : 's'} to see. Open the oldest`));
  }
  // Tree returns stay red until someone with delivery alerts marks them seen in Notes
  // (Tyler, 2026-12-17).
  if (info.tree_returns) {
    banners.push(h('a', { class: 'inbox-banner', href: '#/inbox' },
      `↩ ${info.tree_returns} tree return${info.tree_returns === 1 ? '' : 's'} to check and mark seen`));
  }
  // Packed orders whose customer isn't marked notified yet (Tyler, 2026-12-10).
  const onNotify = section === 'orders' && /[?&]show=notify\b/.test(location.hash) && !location.hash.includes('/orders/');
  if (info.need_notified && !onNotify) {
    banners.push(h('a', { class: 'inbox-banner', href: '#/orders?show=notify' },
      `📞 ${info.need_notified} packed order${info.need_notified === 1 ? ' needs' : 's need'} the customer notified`));
  }
  if (!banners.length) return;
  box.replaceChildren(...banners);
  box.hidden = false;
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

autoGrowTextareas();
