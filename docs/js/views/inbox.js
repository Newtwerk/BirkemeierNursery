// Notes tab (Nancy): new delivery notes, voice notes and tote returns, then the
// order notes and changes other people made. Opening the tab clears the banner.
import { api } from '../api.js?v=2f3e0a353e19';
import { h, toast, formatWhen, noTimes } from '../ui.js?v=2f3e0a353e19';
import { render } from '../app.js?v=2f3e0a353e19';
import { voicePlayer } from './home.js?v=2f3e0a353e19';

export async function inboxView() {
  const [{ alerts = [], returns = [], voice = [] }, { changes }] = await Promise.all([api.deliveryAlerts(), api.inbox()]);
  api.inboxSeen().then(() => document.querySelectorAll('.nav-new').forEach((e) => e.remove())).catch(() => {});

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
  const flagged = alerts.length + returns.length + voice.length;
  const newChanges = changes.filter((c) => c.is_new);

  return h('section', { class: 'inbox' },
    h('h1', {}, 'Notes'),
    flagged
      ? h('div', { class: 'alert-box' },
          alerts.length > 0 && h('h2', {}, `⚠ New delivery note${alerts.length === 1 ? '' : 's'} (${alerts.length})`),
          alerts.length > 0 && h('ul', {}, alerts.map((a) =>
            h('li', {},
              h('a', { href: `#/orders/${a.id}` }, `${a.customer_name} #${a.id}`),
              h('div', { class: 'note' }, a.delivery_notes),
              seenButton(() => api.deliveryNotesSeen(a.id))))),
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
              h('span', { class: 'note' }, `From ${v.employee_name} · ${v.seconds} sec · ${formatWhen(v.created_at)}`),
              h('div', { class: 'row-btns' }, play, seenButton(() => api.voiceNoteSeen(v.id))),
              slot);
          })),
          returns.length > 0 && h('h2', {}, `⚠ New tote return${returns.length === 1 ? '' : 's'} (${returns.length})`),
          returns.length > 0 && h('ul', {}, returns.map((r) =>
            h('li', {},
              h('span', { class: 'note' }, `${r.customer_name} returned ${r.totes} tote${r.totes === 1 ? '' : 's'}`),
              h('div', { class: 'small' }, `Recorded by ${r.employee_name}${r.notes ? ` · ${r.notes}` : ''}`),
              seenButton(() => api.toteReturnSeen(r.id))))))
      : h('p', { class: 'muted' }, 'No delivery notes, voice notes or tote returns waiting.'),
    h('div', { class: 'toolbar inbox-links' },
      h('a', { class: 'btn small', href: '#/orders/voice' }, 'All voice notes'),
      h('a', { class: 'btn small', href: '#/orders/returns' }, 'All tote returns')),
    h('h2', { class: 'inbox-h' }, 'Order notes and changes by others', newChanges.length > 0 && h('span', { class: 'badge st-alert' }, `${newChanges.length} new`)),
    changes.length
      ? h('ul', { class: 'inbox-list' }, changes.map((c) =>
          h('li', { class: c.is_new ? 'new' : '' },
            h('div', { class: 'small muted' }, formatWhen(c.created_at), ' · ', c.employee_name || 'Someone', c.is_new ? [' ', h('span', { class: 'badge st-alert' }, 'New')] : ''),
            c.order_id ? [c.customer_name && h('strong', {}, `${c.customer_name}: `), h('a', { href: `#/orders/${c.order_id}` }, noTimes(c.description))] : h('span', {}, noTimes(c.description)))))
      : h('p', { class: 'muted' }, 'Nothing in the last 30 days.'),
  );
}
