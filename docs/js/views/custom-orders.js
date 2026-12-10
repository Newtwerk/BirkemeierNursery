// Pack Trees, "Show <variety> custom orders": orders not packed yet whose custom
// trees are mostly that variety and need a custom tote (not bags only; unprinted ones and drafts too), printed
// first, soonest pickup first. Tapping one shows two buttons: pack that variety's
// custom trees for it, and mark the order Packed.
import { api } from '../api.js?v=b31cda0840bd';
import { session } from '../session.js?v=b31cda0840bd';
import { h, fmt, toast, openDialog, formatPickup, newRequestId, openedBoxQuestion, textOn } from '../ui.js?v=b31cda0840bd';
import { statusBadge } from '../orders-common.js?v=b31cda0840bd';
import { adjustPacking, packingToAutomatic } from '../adjust-packing.js?v=b31cda0840bd';
import { render } from '../app.js?v=b31cda0840bd';
import { wantsCheer, showCheer } from '../cheer.js?v=b31cda0840bd';

const mix = (o, key = 'custom') => h('div', { class: 'co-mix' }, o[key].map((c, i) => {
  const v = session.variety(c.variety_id);
  return [i ? ' · ' : '', h('span', { class: 'dot', style: { background: v?.color_hex || '#ccc' } }), ` ${v?.name || ''} ${fmt(c.trees)}`];
}));
// Check-offs from the order (all or part of a variety packed). A check counts while
// its tree number still matches: the custom tote on printed orders, the variety's
// whole amount on orders not printed yet (the way each is checked on the order).
const progressOf = (o, vid) => {
  const target = (o.printed ? o.custom : o.totals).find((x) => x.variety_id === vid)?.trees || 0;
  const c = (o.checks || []).find((x) => x.variety_id === vid && x.trees === target);
  if (!c) return null;
  const packed = c.packed == null ? target : Math.min(c.packed, target);
  return { target, packed, full: packed >= target, who: c.employee_name };
};
const progressText = (o, vid) => {
  const p = progressOf(o, vid);
  if (!p) return null;
  return p.full ? `packed ✓${p.who ? ` (${p.who})` : ''}` : `${fmt(p.packed)}/${fmt(p.target)} packed${p.who ? ` (${p.who})` : ''}`;
};
function progressLine(o) {
  const items = (o.printed ? o.custom : o.totals).map((x) => [x.variety_id, progressText(o, x.variety_id)]).filter(([, t]) => t);
  if (!items.length) return null;
  return h('div', { class: 'co-progress' }, 'Checked off: ', items.map(([vid, t], i) => {
    const v = session.variety(vid);
    return [i ? ' · ' : '', h('span', { class: 'dot', style: { background: v?.color_hex || '#ccc' } }), ` ${v?.name || ''} ${t}`];
  }));
}
const where = (o, withId = true) => [o.pickup_date ? `Pickup ${formatPickup(o)}` : 'No pickup date', withId && `#${o.order_number ?? o.id}`, o.draft ? 'Nancy’s draft' : !o.printed && 'not printed'].filter(Boolean).join(' · ');

export async function customOrdersView(varietyId, orderId) {
  const variety = session.variety(Number(varietyId));
  const root = h('section', { class: 'custom-orders' });
  if (!variety) {
    root.append(h('p', {}, 'Choose a variety on Pack Trees first.'), h('a', { class: 'link', href: '#/pack' }, '← Pack Trees'));
    return root;
  }
  const { orders } = await api.customOrders(variety.id);
  const order = orderId && orders.find((o) => o.id === Number(orderId));
  if (orderId) {
    root.append(order ? details(variety, order) : h('div', {},
      h('a', { class: 'link', href: `#/pack/custom?v=${variety.id}` }, `← ${variety.name} custom orders`),
      h('p', {}, 'This order is packed already, is bags only now, or its custom trees are no longer mostly ' + variety.name + '.')));
    return root;
  }
  const card = (o) => h('li', {}, h('a', { href: `#/pack/custom/${o.id}?v=${variety.id}` },
    h('div', { class: 'co-top' }, h('b', {}, o.customer_name), statusBadge('not_packed')),
    h('div', { class: 'co-sub' }, where(o)),
    mix(o),
    progressLine(o)));
  const printed = orders.filter((o) => o.printed);
  const rest = orders.filter((o) => !o.printed);
  root.append(h('div', {},
    h('a', { class: 'link', href: '#/pack' }, '← Pack Trees'),
    h('h1', { class: 'co-title' }, `${variety.name} custom orders`),
    h('p', { class: 'co-sub' }, `Orders not packed yet whose custom tote is mostly ${variety.name}. Soonest pickup first.`),
    !orders.length && h('p', {}, 'None right now.'),
    printed.length > 0 && [h('div', { class: 'co-sec' }, 'Printed'), h('ul', { class: 'co-list' }, printed.map(card))],
    rest.length > 0 && [h('div', { class: 'co-sec' }, 'Not printed yet'), h('ul', { class: 'co-list' }, rest.map(card))],
  ));
  return root;
}

function details(variety, order) {
  const custom = order.custom.find((c) => c.variety_id === variety.id)?.trees || 0;
  // Already checked off on the order: on a printed order only the rest is left to pack.
  const prog = progressOf(order, variety.id);
  const trees = order.printed && prog && !prog.full ? custom - prog.packed : custom;
  // Packed in whole 20s (Tyler, 2026-12-08): the trees added to inventory are rounded
  // down to a multiple of 20; the few extra come from the pull box, which is already
  // counted. The order still shows all `trees` of the variety as packed.
  const packTrees = Math.floor(trees / 20) * 20;
  const extra = trees - packTrees;
  let requestId = null;
  let packedTrees = false;
  const label = prog?.full ? `${variety.name} already packed ✓`
    : !packTrees ? `Check off ${fmt(trees)} ${variety.name} (pull box)`
    : order.printed && prog ? `Pack remaining ${fmt(packTrees)} ${variety.name}` : `Pack ${fmt(packTrees)} ${variety.name}`;
  const packBtn = h('button', {
    class: 'btn co-pack' + (prog?.full ? ' done' : ''),
    style: prog?.full ? {} : { background: variety.color_hex, color: textOn(variety.color_hex) },
    onclick: async () => {
      if (packedTrees || prog?.full || (prog && !order.printed)) {
        const why = packedTrees ? 'These trees were already added for this order a moment ago.'
          : `The order shows ${variety.name} ${progressText(order, variety.id)}.`;
        const again = await openDialog({ title: `Pack ${fmt(packTrees)} ${variety.name} anyway?`, body: h('p', {}, why), confirmLabel: 'Yes, add them', danger: true });
        if (!again) return;
        requestId = null;
      }
      requestId ||= newRequestId();
      packBtn.disabled = true;
      try {
        if (packTrees) await api.pack({ request_id: requestId, variety_id: variety.id, custom_trees: packTrees });
        packedTrees = true;
        requestId = null;
        toast(packTrees ? `Saved ✓ ${fmt(packTrees)} ${variety.name}` : `Checked off ${fmt(trees)} ${variety.name}`);
        if (packTrees && wantsCheer(session.employee)) showCheer();
        packBtn.textContent = packTrees ? `Packed ${fmt(packTrees)} ${variety.name} ✓` : `Checked off ${fmt(trees)} ${variety.name} ✓`;
        // Check the variety off on the order too (Tyler): all of it on a printed order;
        // on one not printed yet, these trees count toward the variety's whole amount.
        const target = (order.printed ? order.custom : order.totals).find((x) => x.variety_id === variety.id)?.trees || custom;
        const done = Math.min(target, (progressOf(order, variety.id)?.packed || 0) + trees);
        api.checkLine(order.id, { variety_id: variety.id, trees: target, checked: true, packed: done, from_pack: true })
          .then((res) => { order.checks = res.checks; })
          .catch((err) => toast(`Packed, but the check mark wasn't saved: ${err.message}`, 'error'));
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        packBtn.disabled = false;
      }
    },
  }, label);

  const markBtn = h('button', {
    class: 'btn co-mark',
    disabled: order.draft,
    onclick: async () => {
      let questions = [];
      try {
        questions = (await api.customBoxChoices(order.id)).choices.map(openedBoxQuestion);
      } catch (err) {
        return toast(err.message, 'error');
      }
      const ok = await openDialog({
        title: `Mark ${order.customer_name} Packed?`,
        body: [h('p', {}, 'The order will show as Packed for everyone, and its custom trees leave the yard count.'), questions.map((q) => q.node)],
        confirmLabel: 'Mark Packed',
        onConfirm: async () => {
          const open_box_sizes = {};
          for (const q of questions) {
            const value = q.value();
            if (value == null) throw new Error(`Pick which ${q.name} bank box you opened.`);
            open_box_sizes[q.varietyId] = value;
          }
          await api.markCustomPacked(order.id, order.version, open_box_sizes);
        },
      });
      if (!ok) return;
      toast(`Marked ${order.customer_name} Packed ✓`);
      location.hash = `#/pack/custom?v=${variety.id}`;
    },
  }, 'Mark order Packed');

  // Adjust packing (Tyler and Trent), the same as on the customer order page.
  const adjust = async (fn) => {
    try {
      const { order: full } = await api.order(order.id);
      if (await fn(full)) render();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const packingRow = session.can('adjust_packing') && !order.draft && h('div', { class: 'card co-card packing-card' },
    h('div', { class: 'status-head' }, h('b', {}, 'Packing: '), order.manual ? h('span', { class: 'badge manual-badge' }, 'Manual packing') : h('span', { class: 'muted' }, 'Automatic')),
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn small', onclick: () => adjust(adjustPacking) }, 'Adjust packing'),
      order.manual && h('button', { class: 'btn small ghost', onclick: () => adjust(packingToAutomatic) }, 'Back to automatic')));

  return h('div', {},
    h('a', { class: 'link', href: `#/pack/custom?v=${variety.id}` }, `← ${variety.name} custom orders`),
    h('h1', { class: 'co-title' }, order.customer_name, h('small', { class: 'muted' }, ` #${order.order_number ?? order.id}`)),
    h('div', { class: 'co-sub' }, where(order, false), ' ', statusBadge('not_packed')),
    order.pickup_note && h('p', { class: 'small' }, `Pickup note: ${order.pickup_note}`),
    h('div', { class: 'card co-card' }, h('b', {}, 'Custom tote'), mix(order)),
    // The whole order's trees of each variety (custom and bank boxes), never added together.
    h('div', { class: 'card co-card' }, h('b', {}, 'Total trees in this order'), mix(order, 'totals')),
    h('div', { class: 'card co-card' + ((order.checks || []).length ? ' co-progress-card' : '') }, h('b', {}, 'Packing progress'),
      h('ul', { class: 'plain co-prog-list' }, (order.printed ? order.custom : order.totals).map((x) => {
        const v = session.variety(x.variety_id);
        const t = progressText(order, x.variety_id);
        return h('li', { class: t ? (progressOf(order, x.variety_id).full ? 'full' : 'part') : '' },
          h('span', { class: 'dot', style: { background: v?.color_hex || '#ccc' } }), ` ${v?.name || ''}: `, h('b', {}, t || 'not checked off yet'));
      }))),
    packBtn,
    h('p', { class: 'co-hint' }, prog?.full
      ? `This order already shows all ${fmt(custom)} ${variety.name} as packed. Tap only if more really need to be added.`
      : !packTrees ? `Fewer than 20 ${variety.name}: take them from the pull box. Nothing is added to the yard; the order shows them as packed.`
      : `Adds ${fmt(packTrees)} ${variety.name} trees to the yard, the same as packing them on Pack Trees.${extra ? ` The other ${fmt(extra)} come from the pull box; the order shows all ${fmt(trees)} as packed.` : ''}`),
    markBtn,
    packingRow,
    h('p', { class: 'co-hint' }, order.draft
      ? 'This is Nancy’s draft. It can be marked Packed once she prints the box tag.'
      : `Marks ${order.customer_name} Packed for everyone, the same as the button on the order.`),
  );
}
