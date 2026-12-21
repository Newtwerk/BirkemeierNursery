// One customer order: create, edit, change status, see its history.
import { similarName } from '../fuzzy.js?v=dec4eee60961';
import { api } from '../api.js?v=dec4eee60961';
import { session } from '../session.js?v=dec4eee60961';
import { h, fill, fmt, chip, dot, toast, openDialog, field, formatPickup, varietySelect, newRequestId, formatWhen, signed, boxesOf, noTimes, openedBoxQuestion } from '../ui.js?v=dec4eee60961';
import { canAdjustPacking, isManualPacking, adjustPacking, packingToAutomatic } from '../adjust-packing.js?v=dec4eee60961';
import { STATUS, statusBadge, draftBadge, othersDraftBadge, isOthersDraft, toteLine, packingBreakdown, splitBoxSize, varietyTotals, customPlan as totePlan, partlyDelivered, partlyDeliveredBadge, deliveryLines, linesLeft } from '../orders-common.js?v=dec4eee60961';
import { go, render } from '../app.js?v=dec4eee60961';
import { boxState } from './inventory.js?v=dec4eee60961';
import { printTag } from '../box-tag.js?v=dec4eee60961';
import { planBoxes, planText, fillBoxes, fitBoxes } from '../box-plan.js?v=dec4eee60961';

const isOut = (kind, status) => (kind === 'tote' ? status !== 'not_packed' : status === 'delivered');

// [[varietyId, trees]] for lines or form rows, one entry per variety, in first-seen order.
function treeTotals(rows) {
  const m = new Map();
  for (const r of rows) {
    const n = Number(r.trees) || 0;
    if (r.variety_id && n > 0) m.set(r.variety_id, (m.get(r.variety_id) || 0) + n);
  }
  return [...m];
}

const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Month and Day dropdowns instead of the iPhone date wheel, whose year wheel was easy to
// spin by accident. There is no year to pick: a month from this month on is this year,
// an earlier month is next year (in December, December is this year and January on is
// next year).
function datePicker(value, onchange) {
  const [, vm, vd] = value ? value.split('-').map(Number) : [];
  const opt = (v, label, sel) => h('option', { value: v, selected: sel }, label);
  const month = h('select', { 'aria-label': 'Month' }, opt('', 'Month', !vm), ...MONTHS.map((n, i) => opt(i + 1, n, vm === i + 1)));
  const day = h('select', { 'aria-label': 'Day' }, opt('', 'Day', !vd), ...Array.from({ length: 31 }, (_, i) => opt(i + 1, i + 1, vd === i + 1)));
  const update = () => {
    const m = Number(month.value);
    let d = Number(day.value);
    if (!m || !d) return onchange('');
    const now = new Date();
    const y = m >= now.getMonth() + 1 ? now.getFullYear() : now.getFullYear() + 1;
    const last = new Date(y, m, 0).getDate();
    if (d > last) { d = last; day.value = String(d); }
    onchange(ymd(y, m, d));
  };
  month.addEventListener('change', update);
  day.addEventListener('change', update);
  const clear = h('button', { type: 'button', class: 'btn small', onclick: () => { month.value = ''; day.value = ''; onchange(''); } }, 'Clear');
  return h('div', { class: 'date-pick' }, month, day, clear);
}

// Plain-English preview of what a status change will do to yard inventory.
function statusEffect(lines, from, to) {
  const out = [];
  for (const kind of ['tote', 'bank']) {
    const items = lines.filter((l) => l.kind === kind);
    if (!items.length) continue;
    // Per variety only; never one total across varieties (Tyler's rule).
    const what = kind === 'tote' ? 'the custom box trees' : 'the bank box trees';
    const list = items
      .map((l) => (kind === 'bank' ? `${l.boxes} ${session.variety(l.variety_id)?.name} box${l.boxes === 1 ? '' : 'es'} = ${fmt(l.trees)} trees` : `${fmt(l.trees)} ${session.variety(l.variety_id)?.name} trees`))
      .join(', ');
    if (!isOut(kind, from) && isOut(kind, to)) out.push(`Takes ${what} out of the yard (${list}).`);
    else if (isOut(kind, from) && !isOut(kind, to)) out.push(`Returns ${what} to the yard (${list}).`);
    else if (kind === 'bank' && !isOut(kind, to)) out.push(`Bank boxes (${list}) stay in yard inventory until the order is Delivered.`);
  }
  return out.length ? out : ['No change to yard inventory.'];
}

// The order just created, shown as a banner on the next empty New order form.
let justCreated = null;

export async function orderView(idParam, { scan = false } = {}) {
  const isNew = idParam === 'new';
  const created = isNew ? justCreated : null;
  justCreated = null;
  const [data, inv] = await Promise.all([isNew ? null : api.order(idParam), api.inventory().catch(() => null)]);
  const order = data?.order;
  // Someone else's draft (seen by people with "See drafts") can only be looked at.
  const othersDraft = isOthersDraft(order);
  const canEdit = session.can('can_manage_orders') && !othersDraft;
  const root = h('section', { class: 'order' });

  const form = {
    customer_name: order?.customer_name || '',
    pickup_date: order?.pickup_date || '',
    pickup_end: order?.pickup_end || '',
    pickup_note: order?.pickup_note || '',
    notes: order?.notes || '',
    totes: (order?.lines || []).filter((l) => l.kind === 'tote').map((l) => ({ ...l })),
    banks: (order?.lines || []).filter((l) => l.kind === 'bank').map((l) => ({ ...l })),
    draft: !!session.employee?.drafts_first,
  };
  // Until the box tag is printed (and before packing), an order is just trees of each
  // variety. The site picks the bank boxes (500s, 400s…) from what's free in the yard,
  // and that mix is locked in when the tag is printed.
  // Packing adjusted by hand (Adjust packing) is locked in too.
  // A partial delivery locks the mix too (those boxes already went out).
  const isFlexible = () => !order || (!order.tag_printed_at && order.status === 'not_packed' && !order.auto_lines && !(order.delivered || []).length);
  form.trees = treeTotals(order?.lines || []).map(([variety_id, trees]) => ({ variety_id, trees }));
  if (isNew) form.trees.push({ variety_id: null, trees: '' });
  // The form's lines again from the saved order (when it switches between trees and
  // locked-in boxes).
  const syncForm = () => {
    if (dirty || !order) return;
    form.totes = order.lines.filter((l) => l.kind === 'tote').map((l) => ({ ...l }));
    form.banks = order.lines.filter((l) => l.kind === 'bank').map((l) => ({ ...l }));
    form.trees = treeTotals(order.lines).map(([variety_id, trees]) => ({ variety_id, trees }));
  };
  // Bank boxes free for this order: in the yard, minus those locked to printed or
  // packed orders.
  const stockFor = (vid) => {
    const row = inv?.inventory.find((r) => r.variety_id === vid);
    const variety = session.variety(vid);
    if (!row || !variety) return [];
    const locked = row.locked_boxes || [];
    return boxState({ ...row, variety }).boxes.map((b) => ({
      box_size: b.box_size,
      boxes: Math.max(0, b.boxes - (locked.find((x) => x.box_size === b.box_size)?.boxes || 0)),
    }));
  };
  // Order lines for trees of each variety: bank boxes from the yard, the rest custom.
  function planLines(rows) {
    const lines = [];
    for (const [vid, trees] of treeTotals(rows)) {
      const fit = fitBoxes(trees, stockFor(vid), splitBoxSize(session.variety(vid)));
      for (const b of fit.boxes) lines.push({ kind: 'bank', variety_id: vid, boxes: b.boxes, box_size: b.box_size, trees: b.boxes * b.box_size, short: b.short });
      if (fit.custom) lines.push({ kind: 'tote', variety_id: vid, trees: fit.custom });
    }
    return lines;
  }
  const lineKey = (lines) => lines.map((l) => `${l.kind}|${l.variety_id}|${l.kind === 'bank' ? `${l.boxes}|${l.box_size}` : l.trees}`).sort().join(';');
  const toSend = (lines) => lines.map((l) => (l.kind === 'bank'
    ? { kind: 'bank', variety_id: l.variety_id, boxes: l.boxes, box_size: l.box_size }
    : { kind: 'tote', variety_id: l.variety_id, trees: l.trees }));
  // The order's saved lines with the box mix picked again from the yard right now, or
  // null when nothing would change (or the mix is already locked in).
  const freshLines = () => {
    if (!order || !isFlexible()) return null;
    const lines = planLines(order.lines);
    return lineKey(lines) === lineKey(order.lines) ? null : lines;
  };
  if (isNew) {
    form.totes.push({ variety_id: null, trees: '' });
    form.banks.push({ variety_id: null, boxes: '', box_size: null });
  }
  let dirty = false;
  let saving = false;
  let createRequestId = null;

  // "Total tote boxes" fills itself in from what's typed on the form.
  const toteBox = h('div', { class: 'tote-info' });
  // Total trees of each variety, shown at the top of the order.
  const totalsBox = h('div', { class: 'order-totals' });
  const sizeOf = (b) => Number(b.box_size) || session.variety(b.variety_id)?.standard_box_size || 0;
  const totalLines = () => isFlexible() ? form.trees.filter((t) => t.variety_id).map((t) => ({ variety_id: t.variety_id, trees: Number(t.trees) || 0 })) : [
    ...form.totes.filter((t) => t.variety_id).map((t) => ({ variety_id: t.variety_id, trees: Number(t.trees) || 0 })),
    ...form.banks.filter((b) => b.variety_id).map((b) => ({ variety_id: b.variety_id, trees: (Number(b.boxes) || 0) * sizeOf(b) })),
  ];
  const updateTotals = () => totalsBox.replaceChildren(h('b', { class: 'small' }, 'Total trees'), varietyTotals(totalLines(), { percent: true }));
  // Lines show as one short colored row; tapping a row opens it for editing.
  const openLines = new WeakSet();
  const isOpen = (l, amount) => openLines.has(l) || !l.variety_id || !Number(amount);
  const tint = (v) => { const hex = /^#[0-9a-f]{6}$/i.test(v?.color_hex || '') ? v.color_hex : '#cccccc'; return `background:${hex}2e;border-color:${hex}80`; };
  function compactRow(l, text) {
    const v = session.variety(l.variety_id);
    return h('button', { type: 'button', class: 'line-compact', style: tint(v), onclick: () => { openLines.add(l); draw(); } },
      dot(v), h('span', { class: 'lc-name' }, v?.name || 'Pick a variety'), h('span', { class: 'lc-amt' }, text), h('span', { class: 'lc-edit' }, 'Edit'));
  }
  // Checking custom tree lines off as they're packed (people with "Check off packed"
  // in Settings), for orders packed a bit at a time. A check counts only while the line
  // still has the same number of trees. It never changes the status or inventory; once
  // every line is checked, the site offers to mark the order Packed.
  // Printed orders: each custom tree line. Not printed yet (and drafts): each variety's
  // trees, all kinds together, the way those orders are entered.
  const checkKinds = () => (isFlexible() ? ['tote', 'bank'] : ['tote']);
  const savedTote = (vid) => (order?.lines || []).filter((l) => checkKinds().includes(l.kind) && l.variety_id === vid).reduce((n, l) => n + l.trees, 0);
  const checkOf = (vid) => (order?.checks || []).find((c) => c.variety_id === vid && c.trees === savedTote(vid));
  const canCheck = () => !!order && !isNew && order.status === 'not_packed' && session.can('check_packed');
  // Fully packed: no partial amount saved, or it reached the line's trees.
  const isFull = (c) => !!c && (c.packed == null || c.packed >= c.trees);
  const allChecked = () => {
    const vids = [...new Set(order.lines.filter((l) => checkKinds().includes(l.kind)).map((l) => l.variety_id))];
    return vids.length > 0 && vids.every((vid) => isFull(checkOf(vid)));
  };
  async function saveCheck(t, body, btn) {
    if (btn) btn.disabled = true;
    try {
      const res = await api.checkLine(order.id, { variety_id: t.variety_id, trees: savedTote(t.variety_id), ...body });
      order.checks = res.checks;
      draw();
      if (isFull(checkOf(t.variety_id)) && allChecked()) {
        if (order.draft_by) toast(`Every variety is checked off. ${isOthersDraft(order) ? `${order.draft_by_name || 'Its owner'} needs to print the box tag` : 'Print the box tag'} before the order can be marked Packed.`);
        else if (dirty) toast('Every variety is checked off. Tap Enter change, then mark the order Packed.');
        else changeStatus('packed');
      }
    } catch (err) {
      toast(err.message, 'error');
      if (btn) btn.disabled = false;
    }
  }
  // "Packed some": how many of this variety are packed so far, e.g. 60 of 200.
  async function packedSome(t) {
    const total = savedTote(t.variety_id);
    const now = checkOf(t.variety_id);
    const v = session.variety(t.variety_id);
    const input = h('input', { type: 'number', inputMode: 'numeric', min: 0, max: total, value: now && !isFull(now) ? now.packed : '', required: true });
    const amount = await openDialog({
      title: `${v?.name || 'Trees'} packed so far`,
      body: [field(`How many of the ${fmt(total)} are packed?`, input), h('p', { class: 'muted small' }, 'Enter 0 to clear it.')],
      onConfirm: () => {
        const n = Number(input.value);
        if (!Number.isInteger(n) || n < 0 || input.value === '') throw new Error('Enter a whole number of trees.');
        if (n > total) throw new Error(`This order has ${fmt(total)} ${v?.name || ''} trees.`);
        return { n };
      },
    });
    if (!amount) return;
    await saveCheck(t, amount.n ? { checked: true, packed: amount.n } : { checked: false });
  }
  function checkWrap(t, row) {
    if (!canCheck() || !t.variety_id || Number(t.trees) !== savedTote(t.variety_id)) return row;
    const c = checkOf(t.variety_id);
    const done = isFull(c);
    const part = c && !done;
    const box = h('button', {
      type: 'button', class: 'pack-check' + (done ? ' on' : part ? ' part' : ''), 'aria-pressed': done ? 'true' : 'false',
      'aria-label': done ? 'Packed. Tap to uncheck' : 'Tap when all are packed',
      onclick: () => saveCheck(t, { checked: !done }, box),
    }, done ? '✓' : '');
    const total = savedTote(t.variety_id);
    const note = done
      ? `Packed${c.employee_name ? ` (${c.employee_name})` : ''}`
      : part ? `${fmt(c.packed)}/${fmt(total)} packed${c.employee_name ? ` (${c.employee_name})` : ''}` : '';
    return h('div', { class: 'line-checkable' + (done ? ' checked' : '') }, box,
      h('div', { class: 'lc-wrap' }, row,
        h('div', { class: 'small check-by' + (part ? ' part' : ' muted') },
          note && h('span', {}, note, ' · '),
          h('button', { type: 'button', class: 'link-btn', onclick: () => packedSome(t) }, part ? 'Change amount' : done ? 'Only some packed?' : 'Packed some'))));
  }
  const doneBtn = (l) => h('button', { class: 'btn small', title: 'Close', onclick: () => { openLines.delete(l); draw(); } }, 'Done');
  const formLines = () => isFlexible() ? planLines(form.trees) : [
    ...form.totes.map((t) => ({ kind: 'tote', variety_id: t.variety_id, trees: t.trees })),
    ...form.banks.map((b) => ({ kind: 'bank', boxes: b.boxes })),
  ];
  const updateTotes = () => {
    updateTotals();
    const lines = formLines();
    // Custom totes set by hand still apply while the form's custom trees match them.
    if (order?.lines?.plan) Object.defineProperty(lines, 'plan', { value: order.lines.plan, configurable: true });
    toteBox.replaceChildren(toteLine(lines) || h('span', { class: 'muted' }, 'Total tote boxes: 0'), isFlexible() ? boxMix(lines) : '', packingBreakdown(lines) || '');
  };
  // Which bank boxes the site picked, one line per variety.
  function boxMix(lines) {
    const banks = lines.filter((l) => l.kind === 'bank');
    if (!banks.length) return '';
    const byVar = new Map();
    for (const l of banks) byVar.set(l.variety_id, [...(byVar.get(l.variety_id) || []), l]);
    const short = banks.reduce((n, l) => n + (l.short || 0), 0);
    return h('div', { class: 'pack-plan' },
      h('b', {}, 'Bank boxes picked from the yard'),
      h('ul', { class: 'plain' }, [...byVar].map(([vid, ls]) => {
        const v = session.variety(vid);
        return h('li', {}, dot(v), h('b', {}, ` ${v?.name || ''}: `), ls.map((l) => boxesOf(l.boxes, l.box_size)).join(' and '));
      })),
      short > 0 && h('p', { class: 'warn small' }, `${short} of these ${short === 1 ? 'box isn’t' : 'boxes aren’t'} in the yard yet (counted as standard boxes still to pack).`),
      h('p', { class: 'muted small' }, 'Picked again from the yard each time the order is saved, until the box tag is printed.'));
  }

  // On a saved order, an "Enter change" button shows up right under whatever was just
  // changed, and saves the order when tapped. (A new order keeps its Create button.)
  const enterBar = h('div', { class: 'enter-bar' },
    h('button', { class: 'btn primary', id: 'save-order', onclick: () => save() }, 'Enter change'),
    h('button', { class: 'btn ghost', onclick: () => { dirty = false; render(); } }, 'Undo'));
  const placeEnter = (target) => {
    if (isNew || !dirty) return;
    const anchor = target?.closest?.('.line-row, .check-line, .field');
    // Leave it where it is if it's already there: moving it as a field loses focus would
    // swallow the tap on it.
    if (anchor && anchor.isConnected) { if (anchor.nextElementSibling !== enterBar) anchor.after(enterBar); }
    else if (!enterBar.isConnected) toteBox.after(enterBar);
  };

  const markDirty = () => {
    updateTotes();
    dirty = true;
    placeEnter();
    createRequestId = null;
    root.querySelectorAll('.status-btn').forEach((b) => (b.disabled = true));
    const note = root.querySelector('#status-note');
    if (note) note.textContent = 'Tap Enter change before changing the status.';
  };

  function collectLines() {
    if (isFlexible()) {
      for (const t of form.trees) {
        if (!t.variety_id && !t.trees) continue;
        if (!t.variety_id) throw new Error('Choose a variety for every line.');
        if (!(Number(t.trees) > 0)) throw new Error('Enter the number of trees for every line.');
      }
      return toSend(planLines(form.trees));
    }
    const lines = [];
    for (const t of form.totes) {
      if (!t.variety_id && !t.trees) continue;
      if (!t.variety_id) throw new Error('Choose a variety for every custom box line.');
      if (!(Number(t.trees) > 0)) throw new Error('Enter the number of trees for every custom box line.');
      lines.push({ kind: 'tote', variety_id: t.variety_id, trees: Number(t.trees) });
    }
    for (const b of form.banks) {
      if (!b.variety_id && !b.boxes) continue;
      if (!b.variety_id) throw new Error('Choose a variety for every bank box line.');
      if (!(Number(b.boxes) > 0)) throw new Error('Enter the number of boxes for every bank box line.');
      lines.push({ kind: 'bank', variety_id: b.variety_id, boxes: Number(b.boxes), box_size: Number(b.box_size) || session.variety(b.variety_id).standard_box_size });
    }
    return lines;
  }

  async function save() {
    if (saving) return;
    let lines;
    try {
      if (!form.customer_name.trim()) throw new Error('Enter the customer name.');
      lines = collectLines();
    } catch (err) {
      return toast(err.message, 'error');
    }
    saving = true;
    const btn = root.querySelector('#save-order');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    // Days entered the wrong way round: use the earlier one as the first pickup day.
    if (form.pickup_date && form.pickup_end && form.pickup_end < form.pickup_date) [form.pickup_date, form.pickup_end] = [form.pickup_end, form.pickup_date];
    const body = { customer_name: form.customer_name, pickup_date: form.pickup_date || null, pickup_end: (form.pickup_date && form.pickup_end) || null, pickup_note: form.pickup_note, notes: form.notes, lines };
    try {
      if (isNew) {
        // Warn before making an order for a customer who already has one with a very
        // similar name (Tyler, 2026-12-08), so the same order isn't entered twice.
        if (!createRequestId && !(await duplicateOk(form.customer_name))) return;
        createRequestId ||= newRequestId();
        const res = await api.createOrder({ ...body, draft: form.draft, request_id: createRequestId });
        // Start a fresh, empty form right away for the next order, with a banner
        // saying this one worked (Tyler, 2026-12-04).
        justCreated = { id: res.id, name: form.customer_name, draft: !!form.draft };
        dirty = false;
        render();
        window.scrollTo(0, 0);
      } else {
        const res = await api.updateOrder(order.id, { ...body, version: order.version });
        toast(res.inventory_changes ? 'Saved. Inventory was adjusted and recorded in History.' : 'Saved');
        render();
      }
    } catch (err) {
      toast(err.message, 'error');
      if (err.status === 409) render();
    } finally {
      saving = false;
      btn.disabled = false;
      btn.textContent = isNew ? 'Create order' : 'Enter change';
    }
  }

  async function duplicateOk(name) {
    let orders = [];
    try { orders = (await api.orders()).orders; } catch { return true; }
    const same = orders.filter((o) => similarName(name, o.customer_name)).slice(0, 5);
    if (!same.length) return true;
    const ok = await openDialog({
      title: '⚠ Are you sure? This may be a duplicate',
      body: [
        h('div', { class: 'dup-warn' },
          h('p', {}, h('strong', {}, `${same.length === 1 ? 'An order' : 'Orders'} with a very similar name already ${same.length === 1 ? 'exists' : 'exist'}:`)),
          same.map((o) => h('p', {},
            h('strong', {}, `${o.customer_name} #${o.order_number ?? o.id}`),
            ` · ${o.draft_by ? 'Draft' : STATUS[o.status].label}`,
            o.pickup_date ? ` · Pickup ${formatPickup(o)}` : '',
            h('br'), h('span', { class: 'small' }, varietyTotals(o.lines))))),
        h('p', { class: 'muted small' }, `Only create it if ${form.customer_name.trim()} really needs another order.`),
      ],
      confirmLabel: 'Yes, create anyway',
      danger: true,
      className: 'dup-dialog',
    });
    return !!ok;
  }

  // Which whole bank boxes to open for a custom box of `trees` trees of one variety:
  // first the trees left in already-opened boxes, then the mix of box sizes that leaves
  // the fewest trees over (boxes not promised to bank box orders first).
  function customPlan(inventory, varietyId, trees) {
    const row = inventory.find((r) => r.variety_id === varietyId);
    if (!row) return null;
    const stock = row.bank_boxes.filter((b) => b.boxes > 0);
    const loose = Math.max(0, row.in_yard - stock.reduce((s, b) => s + b.boxes * b.box_size, 0));
    const need = trees - loose;
    if (need <= 0) return { loose, need: 0, plan: null };
    const held = (size) => row.reserved_boxes.find((b) => b.box_size === size)?.boxes || 0;
    const free = stock.map((b) => ({ ...b, boxes: Math.max(0, b.boxes - held(b.box_size)) }));
    let plan = planBoxes(need, free);
    if (plan.short) plan = planBoxes(need, stock);
    return { loose, need, plan, stock };
  }

  function planSentence({ loose, plan }, trees) {
    if (!plan) return `Use ${fmt(trees)} of the ${fmt(loose)} trees left in opened boxes. No new box needs to be opened.`;
    const start = loose > 0 ? `Use the ${fmt(loose)} trees left in opened boxes, then open ` : 'Open ';
    if (!plan.boxes.length) return 'There are no bank boxes of this variety in the yard to open.';
    const end = plan.short
      ? `. That is still ${fmt(plan.short)} trees short.`
      : plan.leftover
        ? `. ${fmt(plan.leftover)} trees will be left in the opened box.`
        : '. Nothing will be left over.';
    return start + planText(plan) + end;
  }

  // When custom box trees leave the yard and the opened boxes don't have enough left,
  // bank boxes get opened. Show which ones (the suggested mix), and let the person pick
  // a single size instead if that's what was actually brought to the shed.
  async function boxSizeQuestions(to, lines = order.lines) {
    if (isOut('tote', order.status) || !isOut('tote', to)) return [];
    const totes = new Map();
    for (const l of lines.filter((x) => x.kind === 'tote')) totes.set(l.variety_id, (totes.get(l.variety_id) || 0) + l.trees);
    if (!totes.size) return [];
    const [{ inventory }, { choices }] = await Promise.all([api.inventory(), api.boxChoices(order.id, toSend(lines))]);
    // More than one box size in the yard: ask which box was opened (Tyler).
    const questions = choices.map(openedBoxQuestion);
    for (const [varietyId, trees] of totes) {
      if (choices.some((c) => c.variety_id === varietyId)) continue;
      const p = customPlan(inventory, varietyId, trees);
      if (!p || !p.plan || !p.plan.boxes.length) continue;
      const v = session.variety(varietyId);
      const mix = Object.fromEntries(p.plan.boxes.map((b) => [b.box_size, b.boxes]));
      const sizes = p.stock.filter((b) => b.boxes > 0);
      const select = h(
        'select',
        {},
        h('option', { value: 'plan', selected: true }, `Suggested: ${planText(p.plan)}`),
        sizes.length > 1 && sizes.map((b) => h('option', { value: b.box_size }, `Only boxes of ${fmt(b.box_size)} (${b.boxes} in yard)`)),
      );
      questions.push({
        varietyId,
        value: () => (select.value === 'plan' ? mix : Number(select.value)),
        node: field(`${v.name}: bank boxes opened for the custom box`, select, planSentence(p, trees)),
      });
    }
    return questions;
  }

  async function changeStatus(to) {
    const fresh = to !== order.status ? freshLines() : null;
    const lines = fresh || order.lines;
    let questions = [];
    try {
      questions = await boxSizeQuestions(to, lines);
    } catch (err) {
      return toast(err.message, 'error');
    }
    // Delivery notes can be added right when the order is marked Delivered.
    const deliveryBox = to === 'delivered' &&
      h('textarea', { rows: 3, maxLength: 1000, value: order.delivery_notes || '', placeholder: 'e.g. changed the order, will bring back 2 totes' });
    // Partly delivered: only what's left moves; what already went out stays out.
    const sent = (order.delivered || []).length > 0;
    const ok = await openDialog({
      title: `Mark ${order.customer_name} as ${STATUS[to].label}?`,
      body: [
        h('ul', { class: 'effects' },
          statusEffect(sent ? linesLeft(order) : lines, order.status, to).map((t) => h('li', {}, t)),
          sent && h('li', {}, 'What was already partly delivered stays out of the yard.')),
        questions.map((q) => q.node),
        deliveryBox && field('Delivery notes (optional)', deliveryBox),
      ],
      confirmLabel: `Mark ${STATUS[to].label}`,
      onConfirm: () => {
        const open_box_sizes = {};
        for (const q of questions) {
          const value = q.value();
          if (value == null) throw new Error(`Pick which ${q.name || ''} bank box you opened.`);
          open_box_sizes[q.varietyId] = value;
        }
        return api.updateOrder(order.id, {
          version: order.version, status: to, open_box_sizes,
          // Packing an order that wasn't printed locks in today's box mix.
          ...(fresh ? { lines: toSend(fresh) } : {}),
          ...(deliveryBox ? { delivery_notes: deliveryBox.value } : {}),
        });
      },
    });
    if (ok) toast(`Marked ${STATUS[to].label}`);
    render();
  }

  // Change the order's number (Tyler, 2026-12-09). Taking another order's number swaps them.
  async function renumber() {
    const input = h('input', { type: 'number', inputmode: 'numeric', min: 1, value: order.order_number ?? order.id });
    const res = await openDialog({
      title: `Change the number for ${order.customer_name}`,
      body: [field('New order number', input, 'If another order already has this number, the two orders swap numbers.')],
      confirmLabel: 'Change number',
      onConfirm: () => api.setOrderNumber(order.id, Number(input.value)),
    });
    if (!res) return;
    toast(res.swapped ? `Now #${res.order_number}. ${res.swapped.customer_name} is now #${res.swapped.order_number}.` : `Now #${res.order_number}`);
    render();
  }

  async function remove() {
    const ok = await openDialog({
      title: `Delete the order for ${order.customer_name}?`,
      body: h('p', {}, 'The order will disappear from the list. Its history is kept.'),
      confirmLabel: 'Delete order',
      danger: true,
      onConfirm: () => api.deleteOrder(order.id, { version: order.version }),
    });
    if (ok) {
      toast('Order deleted');
      go('orders');
    }
  }

  // Every full bank box worth of custom trees (500, or 600 for Wepster) becomes a bank
  // box on this order, and the rest stays custom. E.g. 6,460 McDonald: 12 bank boxes of
  // 500 and 460 custom trees. (The server does the same when the order is saved.)
  function toBankBoxes(t) {
    const trees = Number(t.trees);
    const v = session.variety(t.variety_id);
    const size = splitBoxSize(v);
    if (!t.variety_id || !(trees >= size)) return;
    if (order && order.status !== 'not_packed') return; // only before packing
    const boxes = Math.floor(trees / size);
    const line = form.banks.find((x) => x.variety_id === t.variety_id && Number(x.box_size) === size);
    if (line) line.boxes = (Number(line.boxes) || 0) + boxes;
    else {
      const blank = form.banks.findIndex((x) => !x.variety_id && !x.boxes);
      if (blank >= 0) form.banks.splice(blank, 1);
      form.banks.push({ variety_id: t.variety_id, boxes, box_size: size });
    }
    const rest = trees - boxes * size;
    t.trees = rest || '';
    if (!rest) form.totes.splice(form.totes.indexOf(t), 1);
    markDirty();
    draw();
    toast(`Moved ${fmt(boxes * size)} ${v.name} trees into ${boxesOf(boxes, size)} (bank boxes).` + (rest ? ` ${fmt(rest)} trees stay in the custom box.` : ''));
  }

  // Before printing: one line per variety, just the number of trees.
  function treeRow(t, i) {
    if (!isOpen(t, t.trees)) return checkWrap(t, compactRow(t, `${fmt(Number(t.trees))} trees`));
    const swatch = dot(session.variety(t.variety_id));
    return h(
      'div',
      { class: 'line-row' },
      swatch,
      varietySelect(t.variety_id, {
        includeInactiveId: t.variety_id,
        onchange: (e) => {
          t.variety_id = Number(e.target.value) || null;
          swatch.style.background = session.variety(t.variety_id)?.color_hex || '#ccc';
          markDirty();
        },
      }, session.varieties),
      h('input', {
        type: 'number', inputMode: 'numeric', min: 1, placeholder: 'Trees', value: t.trees, class: 'qty', enterKeyHint: 'done',
        oninput: (e) => { t.trees = e.target.value; markDirty(); },
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } },
      }),
      h('span', { class: 'unit' }, 'trees'),
      h('button', { class: 'btn small ghost', title: 'Remove line', onclick: () => { form.trees.splice(i, 1); markDirty(); draw(); } }, 'Remove'),
      t.variety_id && Number(t.trees) > 0 && doneBtn(t),
    );
  }

  function treeSection() {
    return [
      h('h3', {}, 'Trees'),
      h('p', { class: 'muted small' }, 'Enter how many trees of each variety the customer wants. The site picks the bank boxes from the yard, and locks them in when the box tag is printed.'),
      canCheck() && h('p', { class: 'muted small' }, 'Tap the box beside a variety once all of it is packed, or Packed some when only part is.'),
      form.trees.map(treeRow),
      h('button', { class: 'btn small', onclick: () => { form.trees.push({ variety_id: null, trees: '' }); draw(); } }, '+ Add another variety'),
    ];
  }

  function toteRow(t, i) {
    if (!isOpen(t, t.trees)) return checkWrap(t, compactRow(t, `${fmt(Number(t.trees))} trees`));
    const swatch = dot(session.variety(t.variety_id));
    return h(
      'div',
      { class: 'line-row' },
      swatch,
      varietySelect(t.variety_id, {
        includeInactiveId: t.variety_id,
        onchange: (e) => {
          t.variety_id = Number(e.target.value) || null;
          swatch.style.background = session.variety(t.variety_id)?.color_hex || '#ccc';
          markDirty();
          toBankBoxes(t);
        },
      }, session.varieties),
      h('input', {
        type: 'number', inputMode: 'numeric', min: 1, placeholder: 'Trees', value: t.trees, class: 'qty', enterKeyHint: 'done',
        oninput: (e) => { t.trees = e.target.value; markDirty(); },
        onchange: () => toBankBoxes(t),
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } },
      }),
      h('span', { class: 'unit' }, 'trees'),
      h('button', { class: 'btn small ghost', title: 'Remove line', onclick: () => { form.totes.splice(i, 1); markDirty(); draw(); } }, 'Remove'),
      t.variety_id && Number(t.trees) > 0 && doneBtn(t),
    );
  }

  function bankRow(b, i) {
    if (!isOpen(b, b.boxes)) {
      const n = Number(b.boxes);
      return compactRow(b, `${n} box${n === 1 ? '' : 'es'} of ${sizeOf(b)} (${fmt(n * sizeOf(b))} trees)`);
    }
    const swatch = dot(session.variety(b.variety_id));
    const totalEl = h('span', { class: 'unit' });
    const sizeInput = h('input', {
      type: 'number', inputMode: 'numeric', min: 1, class: 'qty small-qty', title: 'Trees per box',
      value: b.box_size || session.variety(b.variety_id)?.standard_box_size || '',
      oninput: (e) => { b.box_size = Number(e.target.value) || null; markDirty(); updateTotal(); },
    });
    function updateTotal() {
      const size = Number(b.box_size) || session.variety(b.variety_id)?.standard_box_size || 0;
      totalEl.textContent = `= ${fmt((Number(b.boxes) || 0) * size)} trees`;
    }
    updateTotal();
    return h(
      'div',
      { class: 'line-row' },
      swatch,
      varietySelect(b.variety_id, {
        includeInactiveId: b.variety_id,
        onchange: (e) => {
          b.variety_id = Number(e.target.value) || null;
          const v = session.variety(b.variety_id);
          swatch.style.background = v?.color_hex || '#ccc';
          b.box_size = v?.standard_box_size || null; // new variety → its standard size
          sizeInput.value = b.box_size || '';
          markDirty();
          updateTotal();
        },
      }, session.varieties),
      h('input', {
        type: 'number', inputMode: 'numeric', min: 1, placeholder: 'Boxes', value: b.boxes, class: 'qty',
        oninput: (e) => { b.boxes = e.target.value; markDirty(); updateTotal(); },
      }),
      h('span', { class: 'unit' }, 'boxes of'),
      sizeInput,
      totalEl,
      h('button', { class: 'btn small ghost', title: 'Remove line', onclick: () => { form.banks.splice(i, 1); markDirty(); draw(); } }, 'Remove'),
      b.variety_id && Number(b.boxes) > 0 && doneBtn(b),
    );
  }

  // Pickup: one day, or a range of days, and an optional note.
  function pickupFields() {
    let endPicker;
    const endField = field('Last pickup day', h('div'));
    const setEnd = (v) => { endPicker = datePicker(v, (val) => { form.pickup_end = val; markDirty(); }); endField.replaceChild(endPicker, endField.children[1]); };
    setEnd(form.pickup_end);
    endField.style.display = form.pickup_end ? '' : 'none';
    const range = h('input', { type: 'checkbox', checked: !!form.pickup_end, onchange: (e) => {
      endField.style.display = e.target.checked ? '' : 'none';
      if (!e.target.checked) { form.pickup_end = ''; setEnd(''); }
      // Start the range at the day after the first pickup day.
      else if (!form.pickup_end && form.pickup_date) {
        const [y, m, d] = form.pickup_date.split('-').map(Number);
        const next = new Date(y, m - 1, d + 1);
        form.pickup_end = ymd(next.getFullYear(), next.getMonth() + 1, next.getDate());
        setEnd(form.pickup_end);
      }
      markDirty();
    } });
    return [
      field('Pickup date (optional)', datePicker(form.pickup_date, (val) => { form.pickup_date = val; markDirty(); })),
      h('label', { class: 'check-line' }, range, 'More than one day (a range)'),
      endField,
      field('Pickup note (optional)', h('textarea', { class: 'one-line', rows: 1, maxLength: 300, value: form.pickup_note, placeholder: 'e.g. Call before coming', oninput: (e) => { form.pickup_note = e.target.value.replace(/\n/g, ' '); markDirty(); }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } } })),
    ];
  }

  function editForm() {
    return h(
      'div',
      {
        class: 'card',
        oninput: (e) => placeEnter(e.target),
        onchange: (e) => placeEnter(e.target),
        onclick: (e) => { if (e.target.closest('.date-pick button')) placeEnter(e.target); },
      },
      field('Customer name', h('input', { type: 'text', required: true, value: form.customer_name, maxLength: 120, oninput: (e) => { form.customer_name = e.target.value; markDirty(); } })),
      pickupFields(),

      isFlexible() ? treeSection() : [
        order.status === 'not_packed' &&
          h('p', { class: 'muted small' }, 'The bank boxes were locked in when the box tag was printed. To let the site pick them again, move the order back to Not Printed.'),
        h('h3', {}, 'Custom trees'),
        h('p', { class: 'muted small' }, 'Tap a line to change it. Custom trees leave yard inventory when the order is marked Packed.'),
        canCheck() && h('p', { class: 'muted small' }, 'Tap the box beside a variety once all of it is packed, or Packed some when only part is.'),
        form.totes.map(toteRow),
        h('button', { class: 'btn small', onclick: () => { form.totes.push({ variety_id: null, trees: '' }); draw(); } }, '+ Add another variety'),

        h('h3', {}, 'Bank boxes'),
        h('p', { class: 'muted small' }, 'Boxes already in the yard. They stay in inventory until the order is marked Delivered.'),
        form.banks.map(bankRow),
        h('button', { class: 'btn small', onclick: () => { form.banks.push({ variety_id: null, boxes: '', box_size: null }); draw(); } }, '+ Add another variety'),
      ],
      (updateTotes(), toteBox),

      field('Notes (optional)', h('textarea', { rows: 2, maxLength: 1000, value: form.notes, oninput: (e) => { form.notes = e.target.value; markDirty(); } })),
      isNew &&
        h('label', { class: 'check-line' },
          h('input', { type: 'checkbox', checked: form.draft, onchange: (e) => { form.draft = e.target.checked; } }),
          'Draft: only you see it until you print the box tag'),
      order && order.status !== 'not_packed' &&
        h('p', { class: 'warn small' }, `This order is already ${STATUS[order.status].label}. If you change its contents, inventory will be adjusted to match and the change recorded in History.`),
      isNew && h('div', { class: 'form-actions' },
        h('button', { class: 'btn primary', id: 'save-order', onclick: save }, 'Create order'),
        h('a', { class: 'btn', href: '#/orders' }, 'Cancel'),
      ),
    );
  }

  // Check-off list on an order that can only be looked at (someone else's draft).
  function checkSection() {
    const vids = [...new Set(order.lines.filter((l) => checkKinds().includes(l.kind)).map((l) => l.variety_id))];
    return [
      h('h3', {}, 'Packing progress'),
      h('p', { class: 'muted small' }, 'Tap the box beside a variety once all of it is packed, or Packed some when only part is.'),
      vids.map((vid) => {
        const v = session.variety(vid);
        const trees = savedTote(vid);
        return checkWrap({ variety_id: vid, trees }, h('div', { class: 'line-compact', style: tint(v) },
          dot(v), h('span', { class: 'lc-name' }, v?.name || ''), h('span', { class: 'lc-amt' }, `${fmt(trees)} trees`)));
      }),
    ];
  }

  function readOnlyContents() {
    return h(
      'div',
      { class: 'card' },
      order.pickup_date && h('p', {}, `Pickup: ${formatPickup(order)}`),
      order.pickup_note && h('p', {}, `Pickup note: ${order.pickup_note}`),
      canCheck() && checkSection(),
      ['tote', 'bank'].map((kind) => {
        const items = order.lines.filter((l) => l.kind === kind);
        if (!items.length) return null;
        return [
          h('h3', {}, kind === 'tote' ? 'Custom trees' : 'Bank boxes'),
          h('ul', { class: 'plain' }, items.map((l) => h('li', {}, chip(session.variety(l.variety_id)), kind === 'tote' ? ` ${fmt(l.trees)} trees` : ` ${boxesOf(l.boxes, l.box_size)} = ${fmt(l.trees)} trees`))),
        ];
      }),
      h('div', { class: 'tote-info' }, toteLine(order.lines), packingBreakdown(order.lines)),
      order.notes && h('p', { class: 'muted' }, order.notes),
    );
  }

  async function shareDraft(e) {
    if (dirty) return toast('Tap Enter change first.', 'error');
    e.target.disabled = true;
    try {
      await api.shareDrafts({ id: order.id });
      toast('Shared with everyone');
      render();
    } catch (err) {
      toast(err.message, 'error');
      e.target.disabled = false;
    }
  }

  // Delivery notes (e.g. "will bring back 2 totes"). New ones show in red for Nancy
  // until she marks them seen.
  function deliveryPanel() {
    if (order.draft_by || (order.status !== 'delivered' && !order.delivery_notes)) return null;
    const unseen = !!order.delivery_notes_unseen;
    const canSee = session.employee?.delivery_alerts || session.can('is_admin');
    const box = h('textarea', { rows: 3, maxLength: 1000, value: order.delivery_notes || '', placeholder: 'e.g. changed the order, will bring back 2 totes' });
    const save = h('button', { class: 'btn small primary', onclick: async () => {
      save.disabled = true;
      try {
        await api.updateOrder(order.id, { version: order.version, delivery_notes: box.value });
        toast('Delivery notes saved');
        render();
      } catch (err) {
        toast(err.message, 'error');
        save.disabled = false;
        if (err.status === 409) render();
      }
    } }, 'Save delivery notes');
    const seen = h('button', { class: 'btn small', onclick: async () => {
      seen.disabled = true;
      try {
        await api.deliveryNotesSeen(order.id);
        render();
      } catch (err) {
        toast(err.message, 'error');
        seen.disabled = false;
      }
    } }, 'Mark as seen');
    return h(
      'div',
      { class: 'card delivery-card' + (unseen ? ' unseen' : '') },
      h('h3', {}, unseen ? '⚠ New delivery notes' : 'Delivery notes'),
      order.delivery_notes ? h('p', { class: 'note-text' }, order.delivery_notes) : h('p', { class: 'muted small' }, 'None yet.'),
      unseen && canSee && seen,
      canEdit && [field(order.delivery_notes ? 'Change delivery notes' : 'Add delivery notes', box), save],
    );
  }

  // Returns (Tyler, 2026-12-17): on a Delivered order, trees and tote boxes the customer
  // brought back. The order's own lines stay as delivered; each return shows as extra
  // lines, and "Final order" shows what the customer kept, per variety. Returned trees go
  // back to the yard without being counted again; tote boxes also make a tote return
  // ticket on the Totes page.
  function returnsPanel() {
    const returns = order.returns || [];
    if (order.draft_by || (order.status !== 'delivered' && !returns.length)) return null;
    const active = returns.filter((r) => !r.undone_at);
    const delivered = new Map();
    for (const l of order.lines) delivered.set(l.variety_id, (delivered.get(l.variety_id) || 0) + l.trees);
    const back = new Map();
    for (const r of active) for (const l of r.lines) back.set(l.variety_id, (back.get(l.variety_id) || 0) + l.trees);
    const totes = active.reduce((n, r) => n + (r.totes || 0), 0);
    const canUndo = (r) => !r.undone_at && canEdit && (r.employee_id === session.employee?.id || session.can('adjust_packing'));
    const undo = async (r) => {
      const ok = await openDialog({
        title: 'Undo this return?',
        body: h('p', {}, 'Use this only if the return was entered by mistake. The trees come back out of yard inventory and its tote return ticket is removed. The order history keeps a record of both.'),
        confirmLabel: 'Undo return',
        danger: true,
        onConfirm: () => api.undoOrderReturn(order.id, r.id),
      });
      if (ok) {
        toast('Return undone');
        render();
      }
    };
    const treeList = (lines) => lines.map((l) => h('li', {}, chip(session.variety(l.variety_id)), ` ${fmt(l.trees)} trees`));
    return h('div', { class: 'card returns-card' },
      h('h3', {}, 'Returns'),
      canEdit && order.status === 'delivered' && h('button', { class: 'btn primary', onclick: enterReturn }, '↩ Trees returned'),
      returns.length ? h('ul', { class: 'plain return-list' }, returns.map((r) => h('li', { class: r.undone_at ? 'undone' : '' },
        h('div', { class: 'when' }, r.unseen && !r.undone_at ? [h('span', { class: 'badge st-alert' }, 'New'), ' '] : '', `${formatWhen(r.created_at)} · ${r.employee_name}`, r.undone_at ? ` · undone by ${r.undone_by_name || 'someone'} ${formatWhen(r.undone_at.split('#')[0])}` : ''),
        h('ul', { class: 'plain' },
          treeList(r.lines),
          r.totes > 0 && h('li', {}, `${fmt(r.totes)} tote box${r.totes === 1 ? '' : 'es'} `, r.tote_return_id && h('a', { class: 'link', href: '#/orders/returns' }, 'see tote return'))),
        r.notes && h('div', { class: 'muted small' }, r.notes),
        h('div', { class: 'row-btns' },
          r.unseen && !r.undone_at && (session.employee?.delivery_alerts || session.can('is_admin')) && h('button', { class: 'btn small', onclick: async (e) => {
            e.target.disabled = true;
            try {
              await api.orderReturnSeen(order.id, r.id);
              render({ keepScroll: true });
            } catch (err) {
              toast(err.message, 'error');
              e.target.disabled = false;
            }
          } }, 'Mark as seen'),
          canUndo(r) && h('button', { class: 'btn small ghost', onclick: () => undo(r) }, 'Undo'))))) : h('p', { class: 'muted small' }, 'Nothing returned.'),
      back.size > 0 && [
        h('h3', {}, 'Final order'),
        h('table', { class: 'final-order' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Variety'), h('th', {}, 'Delivered'), h('th', {}, 'Returned'), h('th', {}, 'Kept'))),
          h('tbody', {}, [...delivered].map(([vid, n]) => h('tr', {},
            h('td', {}, chip(session.variety(vid))),
            h('td', {}, fmt(n)),
            h('td', { class: back.get(vid) ? 'neg' : '' }, back.get(vid) ? `-${fmt(back.get(vid))}` : '0'),
            h('td', {}, h('strong', {}, fmt(n - (back.get(vid) || 0)))))))),
      ],
      totes > 0 && h('p', { class: 'small' }, `Tote boxes returned: ${fmt(totes)}`),
    );
  }

  async function enterReturn() {
    if (dirty) return toast('Tap Enter change first.', 'error');
    const delivered = new Map();
    for (const l of order.lines) delivered.set(l.variety_id, (delivered.get(l.variety_id) || 0) + l.trees);
    const back = new Map();
    for (const r of (order.returns || []).filter((x) => !x.undone_at)) for (const l of r.lines) back.set(l.variety_id, (back.get(l.variety_id) || 0) + l.trees);
    const inputs = [...delivered].map(([vid, n]) => {
      const left = n - (back.get(vid) || 0);
      const input = h('input', { type: 'number', min: 0, max: left, step: 1, inputMode: 'numeric', placeholder: '0', disabled: left <= 0 });
      return { vid, left, input };
    });
    const totes = h('input', { type: 'number', min: 0, step: 1, inputMode: 'numeric', placeholder: '0' });
    const notes = h('textarea', { rows: 2, maxLength: 1000, placeholder: 'Optional' });
    const requestId = newRequestId();
    const ok = await openDialog({
      title: `Return from ${order.customer_name}`,
      body: [
        h('p', { class: 'small' }, 'Returned trees go back into available inventory. They are not counted again, and the order keeps a record of what came back.'),
        h('table', { class: 'return-entry' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Variety'), h('th', {}, 'Customer has'), h('th', {}, 'Trees returned'))),
          h('tbody', {}, inputs.map((x) => h('tr', {}, h('td', {}, chip(session.variety(x.vid))), h('td', {}, fmt(x.left)), h('td', {}, x.input))))),
        field('Tote boxes returned', totes),
        field('Notes', notes),
      ],
      confirmLabel: 'Save return',
      onConfirm: () => {
        const lines = [];
        for (const x of inputs) {
          const v = x.input.value.trim();
          if (!v || Number(v) === 0) continue;
          const n = Number(v);
          if (!Number.isInteger(n) || n < 0) throw new Error(`${session.variety(x.vid)?.name}: enter a whole number of trees.`);
          if (n > x.left) throw new Error(`${session.variety(x.vid)?.name}: the customer only has ${fmt(x.left)} trees from this order.`);
          lines.push({ variety_id: x.vid, trees: n });
        }
        const t = totes.value.trim() ? Number(totes.value) : 0;
        if (!Number.isInteger(t) || t < 0) throw new Error('Enter a whole number of tote boxes.');
        if (!lines.length && !t) throw new Error('Enter how many trees or tote boxes came back.');
        return api.createOrderReturn(order.id, { lines, totes: t, notes: notes.value, request_id: requestId });
      },
    });
    if (ok) {
      toast('Return saved');
      render();
    }
  }

  // Partially delivered (Tyler, 2026-12-21): when only some of the order goes out. Each
  // partial delivery is kept as extra lines; the order's lines stay as ordered, and the
  // "Still to deliver" table shows what's left. Bank boxes delivered leave yard inventory
  // right away; custom trees left it when the order was Packed. Mark Delivered sends the rest.
  const lineName = (l) => (l.kind === 'bank' ? `bank boxes of ${fmt(l.box_size)}` : 'custom trees');
  const sentText = (l) => (l.kind === 'bank' ? boxesOf(l.boxes, l.box_size) : `${fmt(l.trees)} custom trees`);
  function deliveriesPanel() {
    const deliveries = order.deliveries || [];
    if (order.draft_by || !deliveries.length) return null;
    const rows = deliveryLines(order);
    // Once Delivered, partial deliveries stay as they are (Undo is only before that).
    const canUndo = (d) => order.status !== 'delivered' && !d.undone_at && canEdit && (d.employee_id === session.employee?.id || session.can('adjust_packing'));
    const undo = async (d) => {
      const ok = await openDialog({
        title: 'Undo this partial delivery?',
        body: h('p', {}, 'Use this only if it was entered by mistake. Bank boxes it sent out come back into yard inventory. The order history keeps a record of both.'),
        confirmLabel: 'Undo partial delivery',
        danger: true,
        onConfirm: () => api.undoOrderDelivery(order.id, d.id),
      });
      if (ok) {
        toast('Partial delivery undone');
        render();
      }
    };
    const left = (l) => (l.kind === 'bank' ? l.leftBoxes : l.leftTrees);
    // Marked Delivered (Tyler, 2026-12-21): the day the order was finished, who marked it,
    // and what went out then (whatever the partial deliveries had left), shown first.
    const done = order.status === 'delivered'
      ? (data.changes || []).find((c) => c.action === 'order_status' && / to Delivered$/.test(c.description || ''))
      : null;
    const rest = rows.filter((l) => l.leftTrees > 0).map((l) => ({ ...l, boxes: l.leftBoxes, trees: l.leftTrees }));
    const finished = order.status === 'delivered' && h('li', { class: 'final-delivery' },
      h('div', { class: 'when' }, done ? `${formatWhen(done.created_at)} · ${done.employee_name || ''}` : ''),
      h('div', {}, h('strong', {}, '✓ Delivered in full')),
      rest.length > 0 && h('ul', { class: 'plain' }, rest.map((l) => h('li', {}, chip(session.variety(l.variety_id)), ` ${sentText(l)}`))));
    return h('div', { class: 'card deliveries-card' },
      h('h3', {}, order.status === 'delivered' ? 'Deliveries' : 'Partial deliveries'),
      h('ul', { class: 'plain return-list' }, finished, deliveries.map((d) => h('li', { class: d.undone_at ? 'undone' : '' },
        h('div', { class: 'when' }, `${formatWhen(d.created_at)} · ${d.employee_name}`, d.undone_at ? ` · undone by ${d.undone_by_name || 'someone'} ${formatWhen(d.undone_at)}` : ''),
        h('ul', { class: 'plain' }, d.lines.map((l) => h('li', {}, chip(session.variety(l.variety_id)), ` ${sentText(l)}`))),
        d.notes && h('div', { class: 'muted small' }, d.notes),
        canUndo(d) && h('button', { class: 'btn small ghost', onclick: () => undo(d) }, 'Undo')))),
      order.status !== 'delivered' && [
        h('h3', {}, 'Still to deliver'),
        h('table', { class: 'final-order' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Variety'), h('th', {}, 'Ordered'), h('th', {}, 'Delivered'), h('th', {}, 'Left'))),
          h('tbody', {}, rows.map((l) => h('tr', {},
            h('td', {}, chip(session.variety(l.variety_id)), h('div', { class: 'muted small' }, lineName(l))),
            h('td', {}, fmt(l.kind === 'bank' ? l.boxes : l.trees)),
            h('td', {}, fmt(l.kind === 'bank' ? l.sentBoxes : l.sentTrees)),
            h('td', {}, h('strong', {}, fmt(left(l)))))))),
        h('p', { class: 'muted small' }, 'When the rest goes out, mark the order Delivered.'),
      ],
    );
  }

  async function enterDelivery() {
    if (dirty) return toast('Tap Enter change first.', 'error');
    // Not printed yet: lock in today's bank box mix first (as printing the tag does).
    const fresh = freshLines();
    if (fresh) {
      try {
        const res = await api.updateOrder(order.id, { version: order.version, lines: toSend(fresh) });
        order.lines = fresh;
        order.version = res.version;
      } catch (err) {
        toast(err.message, 'error');
        if (err.status === 409) render();
        return;
      }
    }
    const packed = order.status === 'packed';
    const rows = deliveryLines(order).filter((l) => l.leftTrees > 0).map((l) => {
      const max = l.kind === 'bank' ? l.leftBoxes : l.leftTrees;
      const disabled = l.kind === 'tote' && !packed;
      const input = h('input', { type: 'number', min: 0, max, step: 1, inputMode: 'numeric', placeholder: '0', disabled });
      return { ...l, max, input };
    });
    // Quick picks: whole custom totes and bags of the packing plan (only while no custom
    // trees have gone out yet, so the totes still match).
    const plan = totePlan(order.lines);
    const noToteSent = !(order.delivered || []).some((d) => d.kind === 'tote');
    const groups = packed && noToteSent ? [
      ...plan.totes.map((items, i) => ({ label: `Custom tote ${i + 1}`, items })),
      ...(plan.bags.length ? [{ label: 'Bags', items: plan.bags }] : []),
    ] : [];
    const ticks = groups.length > 1 ? groups.map((g) => {
      const box = h('input', { type: 'checkbox' });
      box.addEventListener('change', () => {
        for (const it of g.items) {
          const row = rows.find((r) => r.kind === 'tote' && r.variety_id === it.variety_id);
          if (!row) continue;
          const now = (Number(row.input.value) || 0) + (box.checked ? it.trees : -it.trees);
          row.input.value = now > 0 ? String(Math.min(now, row.max)) : '';
        }
      });
      return h('label', { class: 'check-line' }, box, ` ${g.label}: `, g.items.map((it) => `${fmt(it.trees)} ${session.variety(it.variety_id)?.name || ''}`).join(', '));
    }) : [];
    const notes = h('textarea', { rows: 2, maxLength: 1000, placeholder: 'Optional, e.g. rest picked up Friday' });
    const requestId = newRequestId();
    const ok = await openDialog({
      title: `Partially delivered: ${order.customer_name}`,
      body: [
        h('p', { class: 'small' }, 'Enter only what went out now. Bank boxes leave yard inventory now; the rest stays on the order until it is marked Delivered.'),
        ticks.length > 0 && h('div', { class: 'tote-ticks' }, h('div', { class: 'small' }, h('b', {}, 'Whole totes or bags that went out')), ticks),
        h('table', { class: 'return-entry' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Variety'), h('th', {}, 'Left'), h('th', {}, 'Delivered now'))),
          h('tbody', {}, rows.map((r) => h('tr', {},
            h('td', {}, chip(session.variety(r.variety_id)), h('div', { class: 'muted small' }, lineName(r))),
            h('td', {}, r.kind === 'bank' ? boxesOf(r.max, r.box_size) : `${fmt(r.max)} trees`),
            h('td', {}, r.input))))),
        !packed && rows.some((r) => r.kind === 'tote') && h('p', { class: 'muted small' }, 'Custom trees can be partly delivered once the order is marked Packed.'),
        field('Notes', notes),
      ],
      confirmLabel: 'Save partial delivery',
      onConfirm: () => {
        const lines = [];
        let all = true;
        for (const r of rows) {
          const v = r.input.value.trim();
          const n = v ? Number(v) : 0;
          const name = session.variety(r.variety_id)?.name;
          if (!Number.isInteger(n) || n < 0) throw new Error(`${name}: enter a whole number.`);
          if (n > r.max) throw new Error(r.kind === 'bank' ? `${name}: only ${boxesOf(r.max, r.box_size)} left.` : `${name}: only ${fmt(r.max)} custom trees left.`);
          if (n < r.max) all = false;
          if (n) lines.push(r.kind === 'bank' ? { kind: 'bank', variety_id: r.variety_id, box_size: r.box_size, boxes: n } : { kind: 'tote', variety_id: r.variety_id, trees: n });
        }
        if (!lines.length) throw new Error('Enter what was delivered.');
        if (all) throw new Error('That is everything left. Close this and tap Delivered instead.');
        return api.createOrderDelivery(order.id, { version: order.version, lines, notes: notes.value, request_id: requestId });
      },
    });
    if (ok) toast('Partial delivery saved');
    render();
  }

  // Opens the tag to print (right away, so the phone allows it), then records that the
  // tag was printed. A draft goes to everyone at that moment.
  function printAndMark() {
    if (dirty) return toast('Tap Enter change first.', 'error');
    // Lock in the bank boxes picked from the yard right now: the tag shows them, and
    // the order is saved with them (after the print has started, so the iPhone's Share
    // sheet still opens).
    const fresh = freshLines();
    printTag(fresh ? { ...order, lines: fresh } : order, askPrinted);
    let chain = Promise.resolve();
    if (fresh) {
      chain = api.updateOrder(order.id, { version: order.version, lines: toSend(fresh) }).then((res) => {
        order.lines = fresh;
        order.version = res.version;
        syncForm();
      });
    }
    if (order.draft_by) {
      chain = chain.then(() => api.shareDrafts({ id: order.id })).then(() => {
        order.draft_by = null;
        toast('Sent to everyone');
      });
    }
    if (!fresh && !order.draft_by) return;
    // Sharing changes the order's version too: fetch it so later edits save cleanly.
    chain.then(() => api.order(order.id)).then((d) => { order.version = d.order.version; draw(); })
      .catch((err) => toast(err.message, 'error'));
  }

  // Back from the box tag: offer to move the order to Printed.
  async function askPrinted() {
    if (order.tag_printed_at || order.status !== 'not_packed') return;
    const yes = await openDialog({
      title: 'Move to Printed?',
      body: h('p', {}, `Did the box tag for ${order.customer_name} print?`),
      confirmLabel: 'Yes, move to Printed',
      cancelLabel: 'Not yet',
    });
    if (yes) setPrinted(true);
  }

  async function setPrinted(printed) {
    try {
      // Marking Printed by hand also locks in today's box mix.
      const fresh = printed ? freshLines() : null;
      if (fresh) {
        const saved = await api.updateOrder(order.id, { version: order.version, lines: toSend(fresh) });
        order.lines = fresh;
        order.version = saved.version;
      }
      const res = await api.tagPrinted(order.id, printed);
      order.tag_printed_at = res.tag_printed_at;
      if (res.shared) order.draft_by = null;
      toast(printed ? 'Moved to Printed' : 'Moved to Not Printed');
    } catch (err) {
      toast(err.message, 'error');
    }
    syncForm();
    draw();
  }

  // Printed / Not Printed switch on the order.
  const printedToggle = () => order.status === 'not_packed' &&
    h('label', { class: 'check-line printed-toggle' },
      h('input', { type: 'checkbox', checked: !!order.tag_printed_at, onchange: (e) => setPrinted(e.target.checked) }),
      order.tag_printed_at ? 'Box tag printed' : 'Box tag not printed yet');

  function draftPanel() {
    return h(
      'div',
      { class: 'card draft-card' },
      h('div', { class: 'status-head' }, draftBadge()),
      h('p', { class: 'small' }, 'Only you can see this order. It goes to everyone when you print the box tag.'),
      h('div', { class: 'form-actions' },
        h('button', { class: 'btn primary print-tag-btn', onclick: printAndMark }, '🖨 Print tag and send to everyone'),
        h('button', { class: 'btn small', onclick: shareDraft }, 'Send without printing')),
    );
  }

  function statusPanel() {
    if (othersDraft) {
      return h('div', { class: 'card draft-card' },
        h('div', { class: 'status-head' }, othersDraftBadge(order)),
        h('p', { class: 'small' }, `${order.draft_by_name || 'Its owner'} is still working on this order. Only ${order.draft_by_name || 'they'} can change it until the box tag is printed or it is sent to everyone.`));
    }
    if (order.draft_by) return draftPanel();
    return h(
      'div',
      { class: 'card status-card' },
      h('div', { class: 'status-head' }, h('span', {}, 'Status: '), statusBadge(order.status), partlyDelivered(order) && [' ', partlyDeliveredBadge()]),
      h('div', { class: 'print-row' }, h('button', { class: 'btn print-tag-btn', onclick: printAndMark }, '🖨 Print box tag'), locationPicker()),
      printedToggle(),
      canEdit &&
        h(
          'div',
          { class: 'seg status-seg' },
          Object.entries(STATUS).map(([key, s]) =>
            h('button', {
              class: 'status-btn ' + (key === order.status ? 'selected ' + s.cls : ''),
              disabled: key === order.status,
              onclick: () => changeStatus(key),
            }, s.label),
          ),
        ),
      canEdit && order.status !== 'delivered' && h('button', { class: 'btn part-deliver-btn', onclick: enterDelivery }, '🚚 Partially delivered'),
      canEdit && notifiedToggle(),
      canEdit && h('p', { class: 'muted small', id: 'status-note' }),
    );
  }

  // Adjust packing (Tyler and Trent): move trees between bank boxes, custom totes and
  // bags by hand, or put them back to automatic. Tree totals can't change here.
  function packingPanel() {
    if (!canAdjustPacking(order)) return null;
    const run = async (fn) => {
      if (dirty) return toast('Tap Enter change first.', 'error');
      if (await fn(order)) render();
    };
    return h('div', { class: 'card packing-card' },
      h('div', { class: 'status-head' }, h('span', {}, 'Packing: '),
        isManualPacking(order) ? h('span', { class: 'badge manual-badge' }, 'Manual packing') : h('span', { class: 'muted' }, 'Automatic')),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn small', onclick: () => run(adjustPacking) }, 'Adjust packing'),
        isManualPacking(order) && h('button', { class: 'btn small ghost', onclick: () => run(packingToAutomatic) }, 'Back to automatic')));
  }

  // Box location (Tyler, 2026-12-10): where the order's boxes are kept, Loren's unless
  // changed. Saved right away; it doesn't change the status or inventory.
  function locationPicker() {
    const current = order.box_location || 'loren';
    // Obrist shows in highlighter yellow (Tyler, 2026-12-10).
    const select = h('select', { class: 'location-select' + (current === 'obrist' ? ' obrist' : ''), 'aria-label': 'Box location', disabled: !canEdit, onchange: async () => {
      select.disabled = true;
      try {
        const res = await api.setBoxLocation(order.id, select.value);
        order.box_location = res.box_location;
        select.classList.toggle('obrist', res.box_location === 'obrist');
        toast(`Box location: ${select.selectedOptions[0].textContent}`);
      } catch (err) {
        toast(err.message, 'error');
        select.value = order.box_location || 'loren';
      }
      select.disabled = false;
    } },
      h('option', { value: 'loren', selected: current === 'loren' }, 'Loren’s'),
      h('option', { value: 'obrist', selected: current === 'obrist' }, 'Obrist'));
    return h('label', { class: 'location-pick' }, h('span', { class: 'small' }, 'Box location'), select);
  }

  // "Customer notified order ready" (Tyler): a check box kept with the order. It
  // doesn't change the status or inventory.
  function notifiedToggle() {
    const box = h('input', { type: 'checkbox', checked: !!order.customer_notified_at });
    const who = h('span', { class: 'muted small' });
    const showWho = () => {
      who.textContent = order.customer_notified_at
        ? ` (${[order.customer_notified_name, formatWhen(order.customer_notified_at)].filter(Boolean).join(', ')})` : '';
    };
    showWho();
    box.onchange = async () => {
      box.disabled = true;
      try {
        const res = await api.customerNotified(order.id, box.checked);
        order.customer_notified_at = res.customer_notified_at;
        order.customer_notified_name = res.customer_notified_name;
        showWho();
        toast(box.checked ? 'Marked: customer notified' : 'Unchecked: customer notified');
      } catch (err) {
        box.checked = !box.checked;
        toast(err.message, 'error');
      } finally {
        box.disabled = false;
      }
    };
    return h('label', { class: 'check-line notified-toggle' + (order.customer_notified_at ? ' on' : '') }, box, h('span', {}, 'Customer notified order ready', who));
  }

  function historyPanel() {
    const items = [
      ...data.ledger.map((l) => ({ at: l.created_at, who: l.employee_name, node: [chip(session.variety(l.variety_id)), h('strong', { class: l.quantity < 0 ? 'neg' : 'pos' }, l.quantity ? ` ${signed(l.quantity)} trees ` : ' Box opened '), noTimes(l.description)] })),
      ...data.changes.map((c) => ({ at: c.created_at, who: c.employee_name, node: [noTimes(c.description)] })),
    ].sort((a, b) => (a.at < b.at ? 1 : -1));
    if (!items.length) return null;
    return h(
      'details',
      { class: 'card' },
      h('summary', {}, `Order history (${items.length})`),
      h('ul', { class: 'plain history-list' }, items.map((i) => h('li', {}, h('span', { class: 'when' }, `${formatWhen(i.at)} · ${i.who || ''}`), h('div', {}, i.node)))),
    );
  }

  // Bank boxes of the sizes this order needs that are not in the yard. A box of another
  // size can't stand in. Only for orders not delivered yet (they hold their boxes).
  function bankWarning() {
    if (!order || !inv || order.status === 'delivered') return null;
    // Not printed yet: the boxes get picked again from the yard (shortages show there).
    if (isFlexible()) return null;
    const need = new Map();
    for (const l of linesLeft(order).filter((l) => l.kind === 'bank')) {
      const key = `${l.variety_id}:${l.box_size}`;
      need.set(key, { variety_id: l.variety_id, size: l.box_size, boxes: (need.get(key)?.boxes || 0) + l.boxes });
    }
    const short = [];
    for (const n of need.values()) {
      const row = inv.inventory.find((r) => r.variety_id === n.variety_id);
      const variety = session.variety(n.variety_id);
      if (!row || !variety) continue;
      // Available = boxes of this size in the yard, minus only those held for orders
      // already Packed (Tyler's rule). Orders not packed yet don't hold any.
      const have = boxState({ ...row, variety }).boxes.find((b) => b.box_size === n.size)?.boxes || 0;
      const held = row.held_boxes.find((b) => b.box_size === n.size)?.boxes || 0;
      const available = have - (held - (order.status === 'packed' ? n.boxes : 0));
      if (available < n.boxes) short.push({ ...n, variety, free: Math.max(0, available) });
    }
    if (!short.length) return null;
    return h('div', { class: 'card warn-card' },
      h('strong', {}, 'Not enough bank boxes of the right size'),
      h('ul', { class: 'plain' }, short.map((x) =>
        h('li', {}, chip(x.variety), ` needs ${boxesOf(x.boxes, x.size)}, but only ${fmt(x.free)} ${x.free === 1 ? 'is' : 'are'} available in the yard.`))),
      h('p', { class: 'muted small' }, 'Boxes of another size can’t be used instead. Pack more boxes of this size, or change the order.'));
  }

  // The screen a box tag's QR code opens: big Packed / Delivered buttons.
  function scanScreen() {
    const big = (key) =>
      h('button', {
        class: `btn scan-btn ${key === order.status ? 'selected ' + STATUS[key].cls : ''}`,
        disabled: !canEdit || key === order.status,
        onclick: () => changeStatus(key),
      }, key === order.status ? `${STATUS[key].label} ✓` : `Mark ${STATUS[key].label}`);
    return [
      h('h1', { class: 'scan-name' }, order.customer_name, h('small', { class: 'muted' }, ` #${order.order_number ?? order.id}`)),
      h('div', { class: 'status-head' }, h('span', {}, 'Status now: '), statusBadge(order.status)),
      h('div', { class: 'scan-buttons' }, big('packed'), big('delivered')),
      !canEdit && h('p', { class: 'warn small' }, 'Only people with Orders permission can change an order’s status.'),
      deliveryPanel(),
      deliveriesPanel(),
      bankWarning(),
      readOnlyContents(),
      h('a', { class: 'link', href: `#/orders/${order.id}` }, 'Open the full order'),
    ];
  }

  function draw() {
    if (scan && order) {
      fill(root, scanScreen());
      return;
    }
    fill(root,
      // Delete sits at the top, next to the way back, so it can always be reached
      // without scrolling (Tyler, 2026-12-08: it was out of reach at the bottom).
      h('div', { class: 'order-top' },
        h('a', { href: '#/orders', class: 'link' }, '← All orders'),
        !isNew && canEdit && order.status === 'not_packed' && !(order.delivered || []).length && h('button', { class: 'btn danger small delete-order', onclick: remove }, '🗑 Delete order')),
      isNew && created && h('div', { class: 'created-banner', role: 'status' },
        h('strong', {}, created.draft ? '✓ Draft saved' : '✓ Order completed'),
        h('span', {}, ` ${created.name} (#${created.id}). `),
        h('a', { href: `#/orders/${created.id}` }, 'Open it')),
      h('h1', {}, isNew ? 'New order' : `${order.customer_name}`, !isNew && h('small', { class: 'muted' }, ` #${order.order_number ?? order.id}`),
        !isNew && session.can('adjust_packing') && !othersDraft && h('button', { class: 'btn small ghost renumber-btn', onclick: renumber }, 'Change #')),
      canEdit ? (updateTotals(), totalsBox) : order && h('div', { class: 'order-totals' }, h('b', { class: 'small' }, 'Total trees'), varietyTotals(order.lines, { percent: true })),
      !isNew && statusPanel(),
      !isNew && packingPanel(),
      !isNew && deliveryPanel(),
      !isNew && deliveriesPanel(),
      !isNew && returnsPanel(),
      bankWarning(),
      canEdit ? editForm() : order ? readOnlyContents() : h('p', {}, 'Only office staff can create orders.'),
      !isNew && historyPanel(),
    );
    if (dirty) markDirty();
  }

  draw();
  return root;
}
