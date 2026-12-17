// Notes tab (Nancy): new delivery notes, voice notes and tote returns, then the
// order notes and changes other people made. Opening the tab clears the banner.
import { api } from '../api.js?v=cafb83cde847';
import { h, toast, formatWhen, noTimes, fmt, formatPickup } from '../ui.js?v=cafb83cde847';
import { render } from '../app.js?v=cafb83cde847';
import { session } from '../session.js?v=cafb83cde847';
import { voicePlayer } from './home.js?v=cafb83cde847';

export async function inboxView() {
  const [{ alerts = [], returns = [], voice = [], tree_returns: treeReturns = [] }, { changes }] = await Promise.all([api.deliveryAlerts(), api.inbox()]);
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
  const flagged = alerts.length + returns.length + voice.length + treeReturns.length;
  const newChanges = changes.filter((c) => c.is_new);

  // "Recommended to print" (Tyler, 2026-12-07): tap to list the first 5 orders not
  // printed yet from Pack Trees' custom orders list for the variety Tyler or Trent last
  // packed full bank boxes of. Tap again to hide it.
  const recommendBox = h('div', { class: 'recommend', hidden: true });
  const recommendBtn = h('button', { class: 'btn small primary', onclick: async () => {
    if (!recommendBox.hidden) { recommendBox.hidden = true; return; }
    recommendBtn.disabled = true;
    try {
      const { packed, started = [], orders } = await api.recommendedPrint();
      const v = packed && session.variety(packed.variety_id);
      const item = (o, tag) => h('li', {},
        h('a', { href: `#/orders/${o.id}` }, h('strong', {}, o.customer_name), ` #${o.order_number ?? o.id}`),
        tag && [' ', h('span', { class: 'badge ' + (o.status === 'packed' ? 'st-packed' : 'partial-badge') }, tag)],
        h('div', { class: 'small' }, [o.pickup_date ? `Pickup ${formatPickup(o)}` : 'No pickup date', o.draft && 'Draft'].filter(Boolean).join(' · ')),
        h('div', { class: 'small' }, o.custom.map((c, i) => {
          const cv = session.variety(c.variety_id);
          return [i ? ' · ' : '', h('span', { class: 'dot', style: { background: cv?.color_hex || '#ccc' } }), ` ${cv?.name || ''} ${fmt(c.trees)}`];
        })));
      recommendBox.replaceChildren(h('div', {},
        h('h2', {}, 'Recommended to print'),
        started.length > 0 && h('div', { class: 'recommend-started' },
          h('p', { class: 'small muted' }, 'Already packed or partly packed, but not printed yet:'),
          h('ul', { class: 'recommend-list' }, started.map((o) => item(o, o.status === 'packed' ? 'Packed' : 'Partially packed')))),
        packed
          ? h('p', { class: 'small muted' }, `${packed.employee_name} last packed ${packed.boxes} bank box${packed.boxes === 1 ? '' : 'es'} of ${packed.box_size} ${packed.variety_name} (${formatWhen(packed.created_at)}). These are the next ${packed.variety_name} custom orders that aren’t printed yet.`)
          : h('p', { class: 'small muted' }, 'Tyler and Trent haven’t packed any bank boxes yet.'),
        packed && (orders.length
          ? h('ul', { class: 'recommend-list' }, orders.map((o) => item(o)))
          : h('p', {}, `No other ${v?.name || packed.variety_name} custom orders are waiting to be printed.`))));
      recommendBox.hidden = false;
    } catch (err) {
      toast(err.message, 'error');
    }
    recommendBtn.disabled = false;
  } }, 'Recommended to print');

  return h('section', { class: 'inbox' },
    h('div', { class: 'inbox-top' }, h('h1', {}, 'Notes'), recommendBtn),
    recommendBox,
    flagged
      ? h('div', { class: 'alert-box' },
          alerts.length > 0 && h('h2', {}, `⚠ New delivery note${alerts.length === 1 ? '' : 's'} (${alerts.length})`),
          alerts.length > 0 && h('ul', {}, alerts.map((a) =>
            h('li', {},
              h('a', { href: `#/orders/${a.id}` }, `${a.customer_name} #${a.order_number ?? a.id}`),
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
          treeReturns.length > 0 && h('h2', {}, `⚠ New tree return${treeReturns.length === 1 ? '' : 's'} (${treeReturns.length})`),
          treeReturns.length > 0 && h('ul', {}, treeReturns.map((r) =>
            h('li', {},
              h('a', { href: `#/orders/${r.order_id}` }, `${r.customer_name} #${r.order_number ?? r.order_id}`),
              h('div', { class: 'note' }, 'Returned ', r.lines.map((l) => `${fmt(l.trees)} ${session.variety(l.variety_id)?.name || ''}`).join(', '), ' trees', r.totes ? `, ${fmt(r.totes)} tote box${r.totes === 1 ? '' : 'es'}` : ''),
              h('div', { class: 'small' }, `Recorded by ${r.employee_name} · ${formatWhen(r.created_at)}${r.notes ? ` · ${r.notes}` : ''}`),
              seenButton(() => api.orderReturnSeen(r.order_id, r.id))))),
          returns.length > 0 && h('h2', {}, `⚠ New tote return${returns.length === 1 ? '' : 's'} (${returns.length})`),
          returns.length > 0 && h('ul', {}, returns.map((r) =>
            h('li', {},
              h('span', { class: 'note' }, `${r.customer_name} returned ${r.totes} tote${r.totes === 1 ? '' : 's'}`),
              h('div', { class: 'small' }, `Recorded by ${r.employee_name}${r.notes ? ` · ${r.notes}` : ''}`),
              seenButton(() => api.toteReturnSeen(r.id))))))
      : h('p', { class: 'muted' }, 'No delivery notes, voice notes, tree returns or tote returns waiting.'),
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
