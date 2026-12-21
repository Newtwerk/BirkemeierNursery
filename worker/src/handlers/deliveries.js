// Partial deliveries (Tyler, 2026-12-21): "Partially delivered" on an order when only
// some of it goes out, e.g. 2 of the 4 bank boxes, or one custom tote of two.
//
// The order's own lines never change. Each partial delivery is saved as extra lines
// (order_deliveries + order_delivery_lines), so the order shows what went out and what
// is still left. Inventory follows the same rule as a delivered order:
//   bank boxes   leave the yard as soon as they are delivered;
//   custom trees left the yard when the order was Packed, so they can only be delivered
//                in part once the order is Packed, and then nothing changes in the yard.
// Marking the order Delivered later sends out whatever is left (see order-logic.js,
// which counts partial deliveries in desiredEffect). A partial delivery can be undone.
import { json, HttpError, readJson, isUniqueViolation, nowIso } from '../http.js';
import { requireAny } from '../auth.js';
import { wholeNumber, text, requestId } from '../validate.js';
import { desiredEffect, currentEffect, planAdjustments } from '../order-logic.js';

const keyOf = (l) => `${l.kind}|${l.variety_id}|${l.kind === 'bank' ? l.box_size : ''}`;
const plural = (n, word, many = `${word}es`) => `${n} ${n === 1 ? word : many}`;

// Trees (and bank boxes) that went out on one order through partial deliveries, not
// undone: [{ kind, variety_id, box_size, boxes, trees }].
export async function deliveredLines(env, orderId) {
  const { results } = await env.DB.prepare(
    'SELECT kind, variety_id, box_size, boxes, trees FROM partly_delivered WHERE order_id = ?',
  ).bind(orderId).all();
  return results;
}

// Every partial delivery of one order, newest first, with its lines (undone ones too).
export async function deliveriesFor(env, orderId) {
  const [deliveries, lines] = await env.DB.batch([
    env.DB.prepare(
      `SELECT d.*, e.name AS employee_name, u.name AS undone_by_name FROM order_deliveries d
         JOIN employees e ON e.id = d.employee_id LEFT JOIN employees u ON u.id = d.undone_by
        WHERE d.order_id = ? ORDER BY d.id DESC`,
    ).bind(orderId),
    env.DB.prepare(
      'SELECT dl.* FROM order_delivery_lines dl JOIN order_deliveries d ON d.id = dl.delivery_id WHERE d.order_id = ? ORDER BY dl.id',
    ).bind(orderId),
  ]);
  return deliveries.results.map((d) => ({ ...d, lines: lines.results.filter((l) => l.delivery_id === d.id) }));
}

// Order lines, added up per kind, variety and box size: Map key -> { ...line }.
function byKey(lines) {
  const m = new Map();
  for (const l of lines) {
    const k = keyOf(l);
    const cur = m.get(k);
    if (cur) {
      cur.trees += l.trees;
      if (cur.boxes != null) cur.boxes += l.boxes || 0;
    } else {
      m.set(k, { kind: l.kind, variety_id: l.variety_id, box_size: l.kind === 'bank' ? l.box_size : null, boxes: l.kind === 'bank' ? l.boxes || 0 : null, trees: l.trees });
    }
  }
  return m;
}

// Checked when an order with partial deliveries is edited: it can't end up with fewer
// trees (or bank boxes of a size) than already went out. Throws with a plain message.
export function checkNotBelowDelivered(newLines, delivered, varietyName) {
  if (!delivered.length) return;
  const now = byKey(newLines);
  for (const d of byKey(delivered).values()) {
    const have = now.get(keyOf(d));
    const name = varietyName(d.variety_id);
    if (d.kind === 'bank' && (!have || have.boxes < d.boxes)) {
      throw new HttpError(400, `${name}: ${plural(d.boxes, `bank box of ${d.box_size}`, `bank boxes of ${d.box_size}`)} already went out in a partial delivery, so the order can't have fewer. Undo the partial delivery first if it was a mistake.`);
    }
    if (d.kind === 'tote' && (!have || have.trees < d.trees)) {
      throw new HttpError(400, `${name}: ${d.trees} custom trees already went out in a partial delivery, so the order can't have fewer. Undo the partial delivery first if it was a mistake.`);
    }
  }
}

// What a list of delivered lines says in words, e.g. "2 bank boxes of 500 York, 120 McDonald custom trees".
function describeLines(lines, vmap) {
  return lines.map((l) => (l.kind === 'bank'
    ? `${plural(l.boxes, `bank box of ${l.box_size}`, `bank boxes of ${l.box_size}`)} ${vmap.get(l.variety_id).name}`
    : `${l.trees} ${vmap.get(l.variety_id).name} custom trees`)).join(', ');
}

async function loadOrder(env, id) {
  const [orderRes, linesRes, ledgerRes, varietiesRes] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND draft_by IS NULL').bind(id),
    env.DB.prepare('SELECT * FROM order_lines WHERE order_id = ? ORDER BY id').bind(id),
    env.DB.prepare(
      'SELECT variety_id, part, box_size, SUM(quantity) AS quantity FROM inventory_ledger WHERE order_id = ? AND part IS NOT NULL GROUP BY variety_id, part, box_size',
    ).bind(id),
    env.DB.prepare('SELECT * FROM varieties'),
  ]);
  const order = orderRes.results[0];
  if (!order) throw new HttpError(404, 'That order was not found.');
  return { order, lines: linesRes.results, ledger: ledgerRes.results, vmap: new Map(varietiesRes.results.map((v) => [v.id, v])) };
}

// Ledger rows that bring the order's yard effect in line after a partial delivery or
// its undo (only bank boxes ever move here; see the top of this file).
function ledgerRows(order, lines, ledger, delivered, words) {
  return planAdjustments(currentEffect(ledger), desiredEffect(lines, order.status, delivered), {
    fromStatus: order.status, toStatus: order.status, customer: order.customer_name, orderId: order.order_number ?? order.id,
  }).map((a) => ({ ...a, ...words(a) }));
}

const stale = () => new HttpError(409, 'Someone else just changed this order. The screen will refresh; please try again.');

// POST /api/orders/:id/deliveries
//   { version, lines: [{ kind: 'bank', variety_id, box_size, boxes } | { kind: 'tote', variety_id, trees }], notes, request_id }
export async function createDelivery(request, env, employee, params) {
  requireAny(employee, 'can_manage_orders');
  const id = wholeNumber(params.id, 'Order');
  const body = await readJson(request);
  const rid = requestId(body.request_id);
  const already = await env.DB.prepare('SELECT id FROM order_deliveries WHERE request_id = ?').bind(rid).first();
  if (already) return json({ ok: true, id: already.id });
  const version = wholeNumber(body.version, 'Version');

  const { order, lines, ledger, vmap } = await loadOrder(env, id);
  if (order.version !== version) throw stale();
  if (order.status === 'delivered') throw new HttpError(400, 'This order is already Delivered.');
  const ordered = byKey(lines);
  const before = await deliveredLines(env, id);
  const sent = byKey(before);

  // What goes out now, never more than is left of each line.
  const now = new Map();
  for (const raw of Array.isArray(body.lines) ? body.lines.slice(0, 60) : []) {
    const variety = vmap.get(Number(raw?.variety_id));
    if (!variety) throw new HttpError(400, 'Please choose a variety for every delivered line.');
    let line;
    if (raw.kind === 'bank') {
      if (raw.boxes == null || raw.boxes === '' || Number(raw.boxes) === 0) continue;
      const boxSize = wholeNumber(raw.box_size, `${variety.name} box size`, { max: 10_000 });
      const boxes = wholeNumber(raw.boxes, `${variety.name} bank boxes delivered`, { max: 1_000 });
      line = { kind: 'bank', variety_id: variety.id, box_size: boxSize, boxes, trees: boxes * boxSize };
    } else if (raw.kind === 'tote') {
      if (raw.trees == null || raw.trees === '' || Number(raw.trees) === 0) continue;
      const trees = wholeNumber(raw.trees, `${variety.name} custom trees delivered`);
      line = { kind: 'tote', variety_id: variety.id, box_size: null, boxes: null, trees };
    } else {
      throw new HttpError(400, 'Each delivered line must be bank boxes or custom trees.');
    }
    const k = keyOf(line);
    const cur = now.get(k);
    if (cur) {
      cur.trees += line.trees;
      if (cur.boxes != null) cur.boxes += line.boxes;
    } else now.set(k, line);
  }
  if (!now.size) throw new HttpError(400, 'Enter what was delivered.');
  for (const [k, l] of now) {
    const name = vmap.get(l.variety_id).name;
    const on = ordered.get(k);
    if (!on) throw new HttpError(400, l.kind === 'bank' ? `${name}: this order has no bank boxes of ${l.box_size}.` : `${name}: this order has no custom trees.`);
    if (l.kind === 'tote' && order.status !== 'packed') {
      throw new HttpError(400, `${name}: custom trees can only be partly delivered once the order is Packed. Mark it Packed first.`);
    }
    const out = sent.get(k);
    if (l.kind === 'bank') {
      const left = on.boxes - (out?.boxes || 0);
      if (l.boxes > left) throw new HttpError(400, `${name}: only ${plural(left, `bank box of ${l.box_size}`, `bank boxes of ${l.box_size}`)} left to deliver.`);
    } else {
      const left = on.trees - (out?.trees || 0);
      if (l.trees > left) throw new HttpError(400, `${name}: only ${left} custom trees left to deliver.`);
    }
  }
  // Everything that's left: that's a delivery of the whole order, not a partial one.
  const after = byKey([...before, ...now.values()]);
  if ([...ordered].every(([k, l]) => (after.get(k)?.trees || 0) >= l.trees)) {
    throw new HttpError(400, 'That is everything left on this order. Use Mark Delivered instead.');
  }
  const notes = text(body.notes, 'Notes', { max: 1000 }) || null;

  const what = describeLines([...now.values()], vmap);
  const who = `${order.customer_name} (order #${order.order_number ?? id})`;
  const adjustments = ledgerRows(order, lines, ledger, [...before, ...now.values()], (a) => ({
    kind: 'bank_delivered',
    description: `${a.boxes ? plural(-a.boxes, `bank box of ${a.box_size}`, `bank boxes of ${a.box_size}`) : 'Bank box trees'} partly delivered to ${who}`,
  }));

  // Same one-transaction guard as order edits: the first statement only succeeds if
  // nobody saved the order since it was loaded, and every other statement only runs then.
  const token = crypto.randomUUID();
  const guard = 'EXISTS (SELECT 1 FROM orders WHERE id = ? AND edit_token = ?)';
  const deliveryId = '(SELECT id FROM order_deliveries WHERE request_id = ?)';
  const statements = [
    env.DB.prepare(
      `UPDATE orders SET version = version + 1, edit_token = ?, updated_at = ?
        WHERE id = ? AND version = ? AND status IN ('not_packed', 'packed') AND deleted_at IS NULL`,
    ).bind(token, nowIso(), id, version),
    env.DB.prepare(`INSERT INTO order_deliveries (order_id, notes, employee_id, request_id) SELECT ?, ?, ?, ? WHERE ${guard}`)
      .bind(id, notes, employee.id, rid, id, token),
    ...[...now.values()].map((l) => env.DB.prepare(
      `INSERT INTO order_delivery_lines (delivery_id, kind, variety_id, boxes, box_size, trees) SELECT ${deliveryId}, ?, ?, ?, ?, ? WHERE ${guard}`,
    ).bind(rid, l.kind, l.variety_id, l.boxes, l.box_size, l.trees, id, token)),
    ...adjustments.map((a) => env.DB.prepare(
      `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, order_id, part, box_size, boxes)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard}`,
    ).bind(employee.id, a.variety_id, a.quantity, a.kind, a.description, id, a.part, a.box_size, a.boxes, id, token)),
    env.DB.prepare(`INSERT INTO change_log (employee_id, action, description, order_id) SELECT ?, 'order_partial_delivery', ?, ? WHERE ${guard}`)
      .bind(employee.id, `Partially delivered: ${what}${notes ? ` (${notes})` : ''}`, id, id, token),
  ];
  let results;
  try {
    results = await env.DB.batch(statements);
  } catch (err) {
    if (!isUniqueViolation(err, 'request_id')) throw err;
    return json({ ok: true });
  }
  if (results[0].meta.changes !== 1) throw stale();
  const saved = await env.DB.prepare('SELECT id FROM order_deliveries WHERE request_id = ?').bind(rid).first();
  return json({ ok: true, id: saved?.id, version: version + 1, inventory_changes: adjustments.length });
}

// POST /api/orders/:id/deliveries/:did/undo — for a partial delivery entered by mistake.
// Bank boxes it sent out come back to the yard (a second ledger row, so the history
// keeps both). The person who entered it, or Tyler/Trent.
export async function undoDelivery(request, env, employee, params) {
  requireAny(employee, 'can_manage_orders');
  const id = wholeNumber(params.id, 'Order');
  const did = wholeNumber(params.did, 'Delivery');
  const delivery = await env.DB.prepare('SELECT * FROM order_deliveries WHERE id = ? AND order_id = ?').bind(did, id).first();
  if (!delivery) throw new HttpError(404, 'That partial delivery was not found.');
  if (delivery.undone_at) return json({ ok: true });
  if (delivery.employee_id !== employee.id && !employee.adjust_packing && !employee.is_admin) {
    throw new HttpError(403, 'Only the person who entered this partial delivery (or Tyler or Trent) can undo it.');
  }
  const { order, lines, ledger, vmap } = await loadOrder(env, id);
  const { results: mine } = await env.DB.prepare('SELECT * FROM order_delivery_lines WHERE delivery_id = ?').bind(did).all();
  // Everything still delivered once this one is undone.
  const left = byKey(await deliveredLines(env, id));
  for (const l of mine) {
    const cur = left.get(keyOf(l));
    if (!cur) continue;
    cur.trees -= l.trees;
    if (cur.boxes != null) cur.boxes -= l.boxes || 0;
  }
  const still = [...left.values()].filter((l) => l.trees > 0);
  const who = `${order.customer_name} (order #${order.order_number ?? id})`;
  const adjustments = ledgerRows(order, lines, ledger, still, (a) => ({
    kind: 'order_change',
    description: `Partial delivery undone: ${a.boxes ? plural(a.boxes, `bank box of ${a.box_size}`, `bank boxes of ${a.box_size}`) : 'bank box trees'} for ${who} back in the yard`,
  }));
  const token = crypto.randomUUID();
  const guard = 'EXISTS (SELECT 1 FROM orders WHERE id = ? AND edit_token = ?)';
  const statements = [
    env.DB.prepare('UPDATE orders SET version = version + 1, edit_token = ?, updated_at = ? WHERE id = ? AND version = ? AND deleted_at IS NULL')
      .bind(token, nowIso(), id, order.version),
    env.DB.prepare(`UPDATE order_deliveries SET undone_at = ?, undone_by = ? WHERE id = ? AND undone_at IS NULL AND ${guard}`)
      .bind(nowIso(), employee.id, did, id, token),
    ...adjustments.map((a) => env.DB.prepare(
      `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, order_id, part, box_size, boxes)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard}`,
    ).bind(employee.id, a.variety_id, a.quantity, a.kind, a.description, id, a.part, a.box_size, a.boxes, id, token)),
    env.DB.prepare(`INSERT INTO change_log (employee_id, action, description, order_id) SELECT ?, 'order_partial_delivery', ?, ? WHERE ${guard}`)
      .bind(employee.id, `Partial delivery undone: ${describeLines(mine, vmap)}`, id, id, token),
  ];
  const results = await env.DB.batch(statements);
  if (results[0].meta.changes !== 1) throw stale();
  return json({ ok: true, version: order.version + 1 });
}
