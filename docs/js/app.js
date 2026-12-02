// Starts the website: loads shared data, shows the sign-in screen or the
// requested section, and draws the menu.
import { api } from './api.js?v=e77979dffb87';
import { session } from './session.js?v=e77979dffb87';
import { h, errorBox, toast, formatWhen } from './ui.js?v=e77979dffb87';
import { signInView } from './views/signin.js?v=e77979dffb87';
import { packView } from './views/pack.js?v=e77979dffb87';
import { inventoryView } from './views/inventory.js?v=e77979dffb87';
import { ordersView } from './views/orders.js?v=e77979dffb87';
import { orderView } from './views/order.js?v=e77979dffb87';
import { historyView } from './views/history.js?v=e77979dffb87';
import { adminView } from './views/admin.js?v=e77979dffb87';
import { returnsView } from './views/returns.js?v=e77979dffb87';
import { neededView } from './views/needed.js?v=e77979dffb87';
import { homeView, voicePlayer } from './views/home.js?v=e77979dffb87';
import { voiceNotesView } from './views/voice-notes.js?v=e77979dffb87';
import { showTag, tagFromLink } from './box-tag.js?v=e77979dffb87';

const app = document.getElementById('app');

// [hash, label, who can see it]
const simple = () => !!session.employee?.simple_home;
const SECTIONS = [
  ['home', 'Home', simple],
  ['pack', 'Pack Trees', () => session.can('can_pack')],
  ['inventory', 'Inventory', () => true],
  ['orders', 'Customer Orders', () => true],
  ['history', 'History', () => true],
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
  // Simple screen (Rich): always the voice note screen, whatever page the phone was on
  // before (e.g. Pack Trees after switching names). Only a box tag's QR code opens an order.
  const qrScan = parts[0] === 'orders' && parts[2] === 'scan';
  if (!allowed || (simple() && section !== 'home' && !qrScan)) {
    section = homeFor();
    history.replaceState(null, '', `#/${section}`);
  }
  drawNav(section);
  showAlerts();
  const views = {
    home: () => homeView(),
    pack: () => packView(),
    inventory: () => inventoryView(),
    orders: () => (parts[1] === 'returns' ? returnsView() : parts[1] === 'voice' ? voiceNotesView() : parts[1] === 'needed' ? neededView() : parts[1] ? orderView(parts[1], { scan: parts[2] === 'scan' }) : ordersView(params)),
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
  let returns = [];
  let voice = [];
  try {
    ({ alerts, returns = [], voice = [] } = await api.deliveryAlerts());
  } catch {
    return;
  }
  const seenButton = (mark) =>
    h('button', { class: 'btn small', onclick: async (e) => {
      e.target.disabled = true;
      try {
        await mark();
        render({ keepScroll: true });
      } catch (err) {
        toast(err.message, 'error');
        e.target.disabled = false;
      }
    } }, 'Mark as seen');
  const total = alerts.length + returns.length + voice.length;
  box.hidden = !total;
  box.replaceChildren(
    total
      ? h('div', { class: 'alert-box', role: 'alert' },
          alerts.length > 0 && h('h2', {}, `⚠ New delivery note${alerts.length === 1 ? '' : 's'} (${alerts.length})`),
          alerts.length > 0 && h('ul', {}, alerts.map((a) =>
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
              } }, 'Mark as seen')))),
          voice.length > 0 && h('h2', {}, `⚠ New voice note${voice.length === 1 ? '' : 's'} (${voice.length})`),
          voice.length > 0 && h('ul', {}, voice.map((v) => {
            const slot = h('div', { class: 'voice-slot' });
            const play = h('button', { class: 'btn small primary', onclick: async () => {
              play.disabled = true;
              try {
                const player = await voicePlayer(v.id);
                slot.replaceChildren(player);
                player.play().catch(() => {});
              } catch (err) {
                toast(err.message, 'error');
                play.disabled = false;
              }
            } }, '▶ Play');
            return h('li', {},
              h('a', { href: '#/orders/voice' }, `From ${v.employee_name} · ${v.seconds} sec · ${formatWhen(v.created_at)}`),
              h('div', { class: 'row-btns' }, play, seenButton(() => api.voiceNoteSeen(v.id))),
              slot);
          })),
          returns.length > 0 && h('h2', {}, `⚠ New tote return${returns.length === 1 ? '' : 's'} (${returns.length})`),
          returns.length > 0 && h('ul', {}, returns.map((r) =>
            h('li', {},
              h('a', { href: '#/orders/returns' }, `${r.customer_name} returned ${r.totes} tote${r.totes === 1 ? '' : 's'}`),
              h('div', { class: 'note' }, `Recorded by ${r.employee_name}${r.notes ? ` · ${r.notes}` : ''}`),
              seenButton(() => api.toteReturnSeen(r.id))))))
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
