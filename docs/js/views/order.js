// One customer order: create, edit, change status, see its history.
import { api } from '../api.js';
import { session } from '../session.js';
import { h, fill, fmt, chip, dot, toast, openDialog, field, varietySelect, newRequestId, formatWhen, signed } from '../ui.js';
import { STATUS, statusBadge } from '../orders-common.js';
import { go, render } from '../app.js';

const isOut = (kind, status) => (kind === 'tote' ? status !== 'not_packed' : status === 'delivered');

// Plain-English preview of what a status change will do to yard inventory.
function statusEffect(lines, from, to) {
  const out = [];
  for (const kind of ['tote', 'bank']) {
    const items = lines.filter((l) => l.kind === kind);
    if (!items.length) continue;
    const trees = items.reduce((s, l) => s + l.trees, 0);
    const what = kind === 'tote' ? 'custom box trees' : 'bank box trees';
    const list = items
      .map((l) => (kind === 'bank' ? `${l.boxes} ${session.variety(l.variety_id)?.name} box${l.boxes === 1 ? '' : 'es'} = ${fmt(l.trees)} trees` : `${fmt(l.trees)} ${session.variety(l.variety_id)?.name} trees`))
      .join(', ');
    if (!isOut(kind, from) && isOut(kind, to)) out.push(`Takes ${fmt(trees)} ${what} out of the yard (${list}).`);
    else if (isOut(kind, from) && !isOut(kind, to)) out.push(`Returns ${fmt(trees)} ${what} to the yard (${list}).`);
    else if (kind === 'bank' && to === 'packed') out.push(`Bank boxes (${list}) stay in yard inventory until the order is Delivered, but no longer count as promised.`);
    else if (kind === 'bank' && !isOut(kind, to)) out.push(`Bank boxes (${list}) stay in yard inventory until the order is Delivered.`);
  }
  return out.length ? out : ['No change to yard inventory.'];
}

export async function orderView(idParam) {
  const isNew = idParam === 'new';
  const data = isNew ? null : await api.order(idParam);
  const order = data?.order;
  const canEdit = session.can('can_manage_orders');
  const root = h('section', { class: 'order' });

  const form = {
    customer_name: order?.customer_name || '',
    pickup_date: order?.pickup_date || '',
    notes: order?.notes || '',
    totes: (order?.lines || []).filter((l) => l.kind === 'tote').map((l) => ({ ...l })),
    banks: (order?.lines || []).filter((l) => l.kind === 'bank').map((l) => ({ ...l })),
  };
  if (isNew) {
    form.totes.push({ variety_id: null, trees: '' });
    form.banks.push({ variety_id: null, boxes: '', box_size: null });
  }
  let dirty = false;
  let saving = false;
  let createRequestId = null;

  const markDirty = () => {
    dirty = true;
    createRequestId = null;
    root.querySelectorAll('.status-btn').forEach((b) => (b.disabled = true));
    const note = root.querySelector('#status-note');
    if (note) note.textContent = 'Save your changes before changing the status.';
  };

  function collectLines() {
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
    const body = { customer_name: form.customer_name, pickup_date: form.pickup_date || null, notes: form.notes, lines };
    try {
      if (isNew) {
        createRequestId ||= newRequestId();
        const res = await api.createOrder({ ...body, request_id: createRequestId });
        toast('Order created');
        go(`orders/${res.id}`);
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
      btn.textContent = isNew ? 'Create order' : 'Save changes';
    }
  }

  // When custom box trees leave the yard and the opened bank box doesn't have enough
  // left, a new bank box gets opened. Only if that variety has bank boxes of more than
  // one size in the yard, ask which size was brought to the shed.
  async function boxSizeQuestions(to) {
    if (isOut('tote', order.status) || !isOut('tote', to)) return [];
    const totes = new Map();
    for (const l of order.lines.filter((x) => x.kind === 'tote')) totes.set(l.variety_id, (totes.get(l.variety_id) || 0) + l.trees);
    if (!totes.size) return [];
    const { inventory } = await api.inventory();
    const questions = [];
    for (const [varietyId, trees] of totes) {
      const inv = inventory.find((r) => r.variety_id === varietyId);
      if (!inv) continue;
      const sizes = inv.bank_boxes.filter((b) => b.boxes > 0);
      const left = inv.in_yard - sizes.reduce((s, b) => s + b.boxes * b.box_size, 0);
      if (trees <= left || sizes.length < 2) continue;
      const v = session.variety(varietyId);
      const select = h(
        'select',
        { required: true },
        h('option', { value: '' }, 'Choose box size…'),
        sizes.map((b) => h('option', { value: b.box_size, selected: b.box_size === v.standard_box_size }, `${fmt(b.box_size)} trees (${b.boxes} in yard)`)),
      );
      questions.push({ varietyId, select, node: field(`Which size ${v.name} bank box was opened for the custom box?`, select) });
    }
    return questions;
  }

  async function changeStatus(to) {
    let questions = [];
    try {
      questions = await boxSizeQuestions(to);
    } catch (err) {
      return toast(err.message, 'error');
    }
    const ok = await openDialog({
      title: `Mark ${order.customer_name} as ${STATUS[to].label}?`,
      body: [h('ul', { class: 'effects' }, statusEffect(order.lines, order.status, to).map((t) => h('li', {}, t))), questions.map((q) => q.node)],
      confirmLabel: `Mark ${STATUS[to].label}`,
      onConfirm: () => {
        const open_box_sizes = {};
        for (const q of questions) {
          if (!q.select.value) throw new Error('Choose which bank box size was opened.');
          open_box_sizes[q.varietyId] = Number(q.select.value);
        }
        return api.updateOrder(order.id, { version: order.version, status: to, open_box_sizes });
      },
    });
    if (ok) toast(`Marked ${STATUS[to].label}`);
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

  function toteRow(t, i) {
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
        type: 'number', inputMode: 'numeric', min: 1, placeholder: 'Trees', value: t.trees, class: 'qty',
        oninput: (e) => { t.trees = e.target.value; markDirty(); },
      }),
      h('span', { class: 'unit' }, 'trees'),
      h('button', { class: 'btn small ghost', title: 'Remove line', onclick: () => { form.totes.splice(i, 1); markDirty(); draw(); } }, '✕'),
    );
  }

  function bankRow(b, i) {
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
      h('span', { class: 'unit' }, 'boxes ×'),
      sizeInput,
      totalEl,
      h('button', { class: 'btn small ghost', title: 'Remove line', onclick: () => { form.banks.splice(i, 1); markDirty(); draw(); } }, '✕'),
    );
  }

  function editForm() {
    return h(
      'div',
      { class: 'card' },
      field('Customer name', h('input', { type: 'text', required: true, value: form.customer_name, maxLength: 120, oninput: (e) => { form.customer_name = e.target.value; markDirty(); } })),
      field('Pickup date (optional)', h('input', { type: 'date', value: form.pickup_date, oninput: (e) => { form.pickup_date = e.target.value; markDirty(); } })),

      h('h3', {}, 'Custom box'),
      h('p', { class: 'muted small' }, 'Trees packed into a custom box for this order. Enter the number of trees. They come out of yard inventory when the order is marked Packed.'),
      form.totes.map(toteRow),
      h('button', { class: 'btn small', onclick: () => { form.totes.push({ variety_id: null, trees: '' }); draw(); } }, '+ Add another variety'),

      h('h3', {}, 'Bank boxes'),
      h('p', { class: 'muted small' }, 'Standard boxes already in the yard. Enter the number of boxes. They stay in yard inventory until the order is marked Delivered.'),
      form.banks.map(bankRow),
      h('button', { class: 'btn small', onclick: () => { form.banks.push({ variety_id: null, boxes: '', box_size: null }); draw(); } }, '+ Add another variety'),

      field('Notes (optional)', h('textarea', { rows: 2, maxLength: 1000, value: form.notes, oninput: (e) => { form.notes = e.target.value; markDirty(); } })),
      order && order.status !== 'not_packed' &&
        h('p', { class: 'warn small' }, `This order is already ${STATUS[order.status].label}. If you change its contents, inventory will be adjusted to match and the change recorded in History.`),
      h('div', { class: 'form-actions' },
        h('button', { class: 'btn primary', id: 'save-order', onclick: save }, isNew ? 'Create order' : 'Save changes'),
        h('a', { class: 'btn', href: '#/orders' }, 'Cancel'),
      ),
    );
  }

  function readOnlyContents() {
    return h(
      'div',
      { class: 'card' },
      order.pickup_date && h('p', {}, `Pickup: ${order.pickup_date}`),
      ['tote', 'bank'].map((kind) => {
        const items = order.lines.filter((l) => l.kind === kind);
        if (!items.length) return null;
        return [
          h('h3', {}, kind === 'tote' ? 'Custom box' : 'Bank boxes'),
          h('ul', { class: 'plain' }, items.map((l) => h('li', {}, chip(session.variety(l.variety_id)), kind === 'tote' ? ` ${fmt(l.trees)} trees` : ` ${l.boxes} box${l.boxes === 1 ? '' : 'es'} × ${fmt(l.box_size)} = ${fmt(l.trees)} trees`))),
        ];
      }),
      order.notes && h('p', { class: 'muted' }, order.notes),
    );
  }

  function statusPanel() {
    return h(
      'div',
      { class: 'card status-card' },
      h('div', { class: 'status-head' }, h('span', {}, 'Status: '), statusBadge(order.status)),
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
      canEdit && h('p', { class: 'muted small', id: 'status-note' }),
    );
  }

  function historyPanel() {
    const items = [
      ...data.ledger.map((l) => ({ at: l.created_at, who: l.employee_name, node: [chip(session.variety(l.variety_id)), h('strong', { class: l.quantity < 0 ? 'neg' : 'pos' }, l.quantity ? ` ${signed(l.quantity)} trees ` : ' Box opened '), l.description] })),
      ...data.changes.map((c) => ({ at: c.created_at, who: c.employee_name, node: [c.description] })),
    ].sort((a, b) => (a.at < b.at ? 1 : -1));
    if (!items.length) return null;
    return h(
      'details',
      { class: 'card' },
      h('summary', {}, `Order history (${items.length})`),
      h('ul', { class: 'plain history-list' }, items.map((i) => h('li', {}, h('span', { class: 'when' }, `${formatWhen(i.at)} · ${i.who || ''}`), h('div', {}, i.node)))),
    );
  }

  function draw() {
    fill(root,
      h('a', { href: '#/orders', class: 'link' }, '← All orders'),
      h('h1', {}, isNew ? 'New order' : `${order.customer_name}`, !isNew && h('small', { class: 'muted' }, ` #${order.id}`)),
      !isNew && statusPanel(),
      canEdit ? editForm() : order ? readOnlyContents() : h('p', {}, 'Only office staff can create orders.'),
      !isNew && historyPanel(),
      !isNew && canEdit && order.status === 'not_packed' && h('button', { class: 'btn danger small', onclick: remove }, 'Delete order'),
    );
    if (dirty) markDirty();
  }

  draw();
  return root;
}
