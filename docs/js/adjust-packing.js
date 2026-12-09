// Adjust packing (Tyler, 2026-12-07): people with "Adjust packing" in Settings (Tyler,
// Trent) move an order's trees between bank boxes, custom totes and bags by hand. The
// trees of each variety are locked here; changing them is done by editing the order.
// Saving updates the order's lines (so Inventory, Trees needed and the box tag follow
// right away) and, when the totes are set by hand, the order's tote plan.
import { api } from './api.js?v=f9a33d6ca5a8';
import { session } from './session.js?v=f9a33d6ca5a8';
import { h, fmt, dot, toast, openDialog } from './ui.js?v=f9a33d6ca5a8';
import { customPlan, bagSize } from './orders-common.js?v=f9a33d6ca5a8';

export const canAdjustPacking = (order) => !!order && session.can('adjust_packing') && (!order.draft_by || order.draft_by === session.employee?.id);
export const isManualPacking = (order) => !!order?.auto_lines;

const num = (v) => Math.max(0, Math.floor(Number(v) || 0));

export async function adjustPacking(order) {
  // Trees of each variety (locked).
  const totals = new Map();
  for (const l of order.lines) totals.set(l.variety_id, (totals.get(l.variety_id) || 0) + Number(l.trees || 0));
  const vids = [...totals.keys()].filter((v) => totals.get(v) > 0);
  const name = (vid) => session.variety(vid)?.name || 'Unknown';

  // Bank boxes: rows of { variety_id, boxes, box_size }.
  const banks = order.lines.filter((l) => l.kind === 'bank').map((l) => ({ variety_id: l.variety_id, boxes: l.boxes, box_size: l.box_size }));
  // Custom totes: start from the hand-made plan, or the automatic one.
  const start = customPlan(order.lines);
  let byHand = !!start.manual;
  let totes = start.totes.map((t) => new Map(t.map((x) => [x.variety_id, x.trees])));

  const bankTrees = (vid) => banks.filter((b) => b.variety_id === vid).reduce((s, b) => s + num(b.boxes) * num(b.box_size), 0);
  const customOf = (vid) => totals.get(vid) - bankTrees(vid);
  const inTotes = (vid) => totes.reduce((s, t) => s + num(t.get(vid)), 0);

  const bankBox = h('div', { class: 'adj-banks' });
  const toteBox = h('div', { class: 'adj-totes' });
  const summary = h('div', { class: 'adj-summary' });

  function drawBanks() {
    bankBox.replaceChildren(...vids.map((vid) => {
      const v = session.variety(vid);
      const rows = banks.filter((b) => b.variety_id === vid);
      return h('div', { class: 'adj-var' },
        h('div', { class: 'adj-var-head' }, dot(v), h('b', {}, name(vid)), h('span', { class: 'muted small' }, ` ${fmt(totals.get(vid))} trees (locked)`)),
        rows.map((b) => h('div', { class: 'adj-row' },
          h('input', { type: 'number', inputmode: 'numeric', min: 0, value: b.boxes ?? '', 'aria-label': `${name(vid)} bank boxes`, oninput: (e) => { b.boxes = num(e.target.value); update(); } }),
          h('span', {}, 'bank boxes of'),
          h('input', { type: 'number', inputmode: 'numeric', min: 1, value: b.box_size ?? '', 'aria-label': `${name(vid)} box size`, oninput: (e) => { b.box_size = num(e.target.value); update(); } }),
          h('button', { type: 'button', class: 'btn small ghost', onclick: () => { banks.splice(banks.indexOf(b), 1); drawBanks(); update(); } }, 'Remove'))),
        h('button', { type: 'button', class: 'btn small', onclick: () => {
          banks.push({ variety_id: vid, boxes: 1, box_size: v?.standard_box_size || 500 });
          drawBanks();
          update();
        } }, '+ Bank boxes'),
        h('div', { class: 'small adj-custom', 'data-vid': vid }));
    }));
  }

  function drawTotes() {
    const custom = vids.filter((vid) => customOf(vid) > 0);
    const handBox = h('input', { type: 'checkbox', checked: byHand, onchange: (e) => {
      byHand = e.target.checked;
      // Start from the automatic totes for the bank boxes as they are now.
      if (byHand) totes = customPlan(lines()).totes.map((t) => new Map(t.map((x) => [x.variety_id, x.trees])));
      if (byHand && !totes.length) totes = [new Map()];
      drawTotes();
      update();
    } });
    toteBox.replaceChildren(
      h('label', { class: 'check-line' }, handBox, h('span', {}, 'Set custom totes by hand')),
      !byHand
        ? h('p', { class: 'small muted' }, 'Custom totes and bags are worked out automatically.')
        : h('div', {},
            totes.map((t, i) => h('div', { class: 'adj-tote' },
              h('div', { class: 'adj-var-head' }, h('b', {}, `Custom tote ${i + 1}`),
                h('button', { type: 'button', class: 'btn small ghost', onclick: () => { totes.splice(i, 1); drawTotes(); update(); } }, 'Remove tote')),
              custom.length
                ? custom.map((vid) => h('div', { class: 'adj-row' },
                    dot(session.variety(vid)), h('span', { class: 'adj-name' }, name(vid)),
                    h('input', { type: 'number', inputmode: 'numeric', min: 0, value: t.get(vid) || '', placeholder: '0', 'aria-label': `${name(vid)} trees in tote ${i + 1}`,
                      oninput: (e) => { t.set(vid, num(e.target.value)); update(); } })))
                : h('p', { class: 'small muted' }, 'No custom trees.'))),
            h('button', { type: 'button', class: 'btn small', onclick: () => { totes.push(new Map()); drawTotes(); update(); } }, '+ Custom tote'),
            h('p', { class: 'small muted' }, 'Custom trees not put in a tote go in bags.')),
    );
  }

  // Custom trees and bags left over for each variety, and whether it all adds up.
  function problems() {
    const out = [];
    for (const vid of vids) {
      if (customOf(vid) < 0) out.push(`${name(vid)}: the bank boxes hold ${fmt(-customOf(vid))} more trees than the order has.`);
      else if (byHand && inTotes(vid) > customOf(vid)) out.push(`${name(vid)}: the totes hold ${fmt(inTotes(vid) - customOf(vid))} more trees than are custom.`);
    }
    if (banks.some((b) => b.boxes && !b.box_size)) out.push('Enter the size of every bank box.');
    return out;
  }

  function update() {
    for (const el of bankBox.querySelectorAll('.adj-custom')) {
      const vid = Number(el.dataset.vid);
      const c = customOf(vid);
      el.textContent = c < 0 ? `${fmt(-c)} trees too many in bank boxes` : `Custom trees: ${fmt(c)}`;
      el.classList.toggle('error', c < 0);
    }
    const bad = problems();
    if (bad.length) return summary.replaceChildren(h('p', { class: 'error' }, bad.join(' ')));
    const bags = byHand ? vids.map((vid) => ({ variety_id: vid, trees: customOf(vid) - inTotes(vid) })).filter((x) => x.trees > 0) : null;
    const plan = byHand ? null : customPlan(lines());
    const bagList = bags || plan.bags;
    const toteCount = byHand ? totes.filter((t) => [...t.values()].some((n) => n > 0)).length : plan.totes.length;
    const bankCount = banks.reduce((s, b) => s + num(b.boxes), 0);
    const bagCount = bagList.reduce((s, x) => s + Math.ceil(x.trees / bagSize(x.variety_id)), 0);
    summary.replaceChildren(h('p', {}, h('b', {}, `Total tote boxes: ${bankCount + toteCount}${bagCount ? ` + ${bagCount} bag${bagCount === 1 ? '' : 's'}` : ''}`),
      bagList.length ? h('span', { class: 'small muted' }, ` (in bags: ${bagList.map((x) => `${name(x.variety_id)} ${fmt(x.trees)}`).join(', ')})`) : ''));
  }

  const lines = () => [
    ...banks.filter((b) => num(b.boxes) > 0).map((b) => ({ kind: 'bank', variety_id: b.variety_id, boxes: num(b.boxes), box_size: num(b.box_size) })),
    ...vids.filter((vid) => customOf(vid) > 0).map((vid) => ({ kind: 'tote', variety_id: vid, trees: customOf(vid) })),
  ];

  drawBanks();
  drawTotes();
  update();
  const ok = await openDialog({
    title: `Adjust packing: ${order.customer_name}`,
    className: 'adjust-dialog',
    body: [
      h('p', { class: 'small muted' }, 'Move trees between bank boxes, custom totes and bags. The trees of each variety stay the same; to change them, edit the order.'),
      h('h3', {}, 'Bank boxes'), bankBox,
      h('h3', {}, 'Custom totes'), toteBox,
      summary,
    ],
    confirmLabel: 'Save packing',
    onConfirm: async () => {
      const bad = problems();
      if (bad.length) throw new Error(bad.join(' '));
      const tote_plan = byHand ? {
        totes: totes.map((t) => [...t].filter(([vid, n]) => n > 0 && customOf(vid) > 0).map(([variety_id, trees]) => ({ variety_id, trees }))).filter((t) => t.length),
        bags: vids.map((vid) => ({ variety_id: vid, trees: customOf(vid) - inTotes(vid) })).filter((x) => x.trees > 0),
      } : null;
      return api.updateOrder(order.id, { version: order.version, packing: 'manual', lines: lines(), tote_plan });
    },
  });
  if (ok) toast(ok.inventory_changes ? 'Packing saved. Inventory was updated and recorded in History.' : 'Packing saved');
  return ok;
}

export async function packingToAutomatic(order) {
  const ok = await openDialog({
    title: 'Back to automatic packing?',
    body: h('p', {}, `The bank boxes and custom totes for ${order.customer_name} go back to how the site worked them out. The trees of each variety stay the same.`),
    confirmLabel: 'Back to automatic',
    onConfirm: () => api.updateOrder(order.id, { version: order.version, packing: 'automatic' }),
  });
  if (ok) toast(ok.inventory_changes ? 'Back to automatic. Inventory was updated and recorded in History.' : 'Back to automatic');
  return ok;
}
