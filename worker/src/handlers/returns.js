// Returns on delivered orders (Tyler, 2026-12-17): a customer brings back trees and/or
// tote boxes after delivery.
//
// The order's own lines are never changed. Each return is saved as extra lines
// (order_returns + order_return_lines), so anyone can look back and see what went out
// and what came back. Returned trees go back into the yard as loose trees through an
// 'order_return' ledger row. That row has no packing entry, so the trees are NOT counted
// again: the season's "Total packed" stays the same, only the trees in the yard (and so
// the available trees) go up. Returned tote boxes also make a tote return ticket on the
// Totes page, linked to the order, which Nancy sees in Notes like any other tote return.
import { json, HttpError, readJson, isUniqueViolation, nowIso } from '../http.js';
import { requireAny } from '../auth.js';
import { wholeNumber, text, requestId } from '../validate.js';

// Active (not undone) returned trees of each variety for one order.
export async function returnedByVariety(env, orderId) {
  const { results } = await env.DB.prepare(
    `SELECT rl.variety_id, SUM(rl.trees) AS trees FROM order_return_lines rl JOIN order_returns r ON r.id = rl.return_id
      WHERE r.order_id = ? AND r.undone_at IS NULL GROUP BY rl.variety_id`,
  ).bind(orderId).all();
  return new Map(results.map((r) => [r.variety_id, r.trees]));
}

// Every return of one order, newest first, with its lines (undone ones too, marked).
export async function returnsFor(env, orderId) {
  const [returns, lines] = await env.DB.batch([
    env.DB.prepare(
      `SELECT r.*, e.name AS employee_name, u.name AS undone_by_name FROM order_returns r
         JOIN employees e ON e.id = r.employee_id LEFT JOIN employees u ON u.id = r.undone_by
        WHERE r.order_id = ? ORDER BY r.id DESC`,
    ).bind(orderId),
    env.DB.prepare(
      `SELECT rl.* FROM order_return_lines rl JOIN order_returns r ON r.id = rl.return_id WHERE r.order_id = ? ORDER BY rl.id`,
    ).bind(orderId),
  ]);
  return returns.results.map((r) => ({ ...r, lines: lines.results.filter((l) => l.return_id === r.id) }));
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 'es'}`;

// POST /api/orders/:id/returns { lines: [{ variety_id, trees }], totes, notes, request_id }
export async function createReturn(request, env, employee, params) {
  requireAny(employee, 'can_manage_orders');
  const id = wholeNumber(params.id, 'Order');
  const body = await readJson(request);
  const rid = requestId(body.request_id);
  const already = await env.DB.prepare('SELECT order_id FROM order_returns WHERE request_id = ?').bind(rid).first();
  if (already) return json({ ok: true });

  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND draft_by IS NULL').bind(id).first();
  if (!order) throw new HttpError(404, 'That order was not found.');
  if (order.status !== 'delivered') throw new HttpError(400, 'Returns can only be entered on Delivered orders.');

  const { results: varieties } = await env.DB.prepare('SELECT * FROM varieties').all();
  const vmap = new Map(varieties.map((v) => [v.id, v]));
  const { results: orderLines } = await env.DB.prepare('SELECT variety_id, SUM(trees) AS trees FROM order_lines WHERE order_id = ? GROUP BY variety_id').bind(id).all();
  const delivered = new Map(orderLines.map((l) => [l.variety_id, l.trees]));
  const returned = await returnedByVariety(env, id);

  // Trees of each variety, never more than the customer still has from this order.
  const lines = new Map();
  for (const raw of Array.isArray(body.lines) ? body.lines.slice(0, 60) : []) {
    if (raw?.trees == null || raw.trees === '' || Number(raw.trees) === 0) continue;
    const variety = vmap.get(Number(raw.variety_id));
    if (!variety) throw new HttpError(400, 'Please choose a variety for every returned line.');
    const trees = wholeNumber(raw.trees, `${variety.name} trees returned`);
    lines.set(variety.id, (lines.get(variety.id) || 0) + trees);
  }
  for (const [vid, trees] of lines) {
    const left = (delivered.get(vid) || 0) - (returned.get(vid) || 0);
    if (trees > left) {
      throw new HttpError(400, left > 0
        ? `${vmap.get(vid).name}: only ${left} trees can come back (the customer kept ${left} from this order).`
        : `${vmap.get(vid).name} isn't on this order${returned.get(vid) ? ' any more (all returned already)' : ''}.`);
    }
  }
  const totes = body.totes == null || body.totes === '' || Number(body.totes) === 0 ? 0 : wholeNumber(body.totes, 'Tote boxes returned', { max: 1000 });
  const notes = text(body.notes, 'Notes', { max: 1000 });
  if (!lines.size && !totes) throw new HttpError(400, 'Enter how many trees or tote boxes came back.');

  const who = `${order.customer_name} (order #${order.order_number ?? id})`;
  const treeWords = [...lines].map(([vid, n]) => `${n} ${vmap.get(vid).name}`).join(', ');
  const summary = [lines.size && `${treeWords} trees`, totes && plural(totes, 'tote box')].filter(Boolean).join(' and ');
  const returnId = '(SELECT id FROM order_returns WHERE request_id = ?)';
  // Only while the order is still Delivered (checked again inside the transaction).
  const still = `EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = 'delivered' AND deleted_at IS NULL)`;
  const statements = [];
  if (totes) {
    statements.push(env.DB.prepare(
      `INSERT INTO tote_returns (customer_name, totes, notes, employee_id, request_id, order_id) SELECT ?, ?, ?, ?, ?, ? WHERE ${still}`,
    ).bind(order.customer_name, totes, [`From order #${order.order_number ?? id} Return button`, notes].filter(Boolean).join('. '), employee.id, `${rid}:totes`, id, id));
  }
  statements.push(env.DB.prepare(
    `INSERT INTO order_returns (order_id, totes, notes, tote_return_id, employee_id, request_id, unseen)
     SELECT ?, ?, ?, (SELECT id FROM tote_returns WHERE request_id = ?), ?, ?, ? WHERE ${still}`,
  ).bind(id, totes, notes, `${rid}:totes`, employee.id, rid, lines.size ? 1 : 0, id));
  for (const [vid, trees] of lines) {
    statements.push(
      env.DB.prepare(`INSERT INTO order_return_lines (return_id, variety_id, trees) SELECT ${returnId}, ?, ? WHERE ${returnId} IS NOT NULL`)
        .bind(rid, vid, trees, rid),
      env.DB.prepare(
        `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, order_id, request_id)
         SELECT ?, ?, ?, 'order_return', ?, ?, ? WHERE ${returnId} IS NOT NULL`,
      ).bind(employee.id, vid, trees, `${trees} trees returned by ${who} after delivery (back in the yard, not counted again)`, id, `${rid}:v${vid}`, rid),
    );
  }
  statements.push(env.DB.prepare(
    `INSERT INTO change_log (employee_id, action, description, order_id) SELECT ?, 'order_return', ?, ? WHERE ${returnId} IS NOT NULL`,
  ).bind(employee.id, `Returned after delivery: ${summary}${notes ? ` (${notes})` : ''}`, id, rid));
  try {
    await env.DB.batch(statements);
  } catch (err) {
    if (!isUniqueViolation(err, 'request_id')) throw err;
    return json({ ok: true });
  }
  const saved = await env.DB.prepare('SELECT id FROM order_returns WHERE request_id = ?').bind(rid).first();
  if (!saved) throw new HttpError(409, 'This order is no longer Delivered, so the return was not saved.');
  return json({ ok: true, id: saved.id });
}

// POST /api/orders/:id/returns/:rid/undo — for a return entered by mistake. The trees
// leave the yard again (a second ledger row, so the history keeps both) and the tote
// return ticket it made is removed. The person who entered it, or Tyler/Trent.
export async function undoReturn(request, env, employee, params) {
  requireAny(employee, 'can_manage_orders');
  const id = wholeNumber(params.id, 'Order');
  const returnId = wholeNumber(params.rid, 'Return');
  const ret = await env.DB.prepare('SELECT r.*, o.customer_name, o.order_number FROM order_returns r JOIN orders o ON o.id = r.order_id WHERE r.id = ? AND r.order_id = ?').bind(returnId, id).first();
  if (!ret) throw new HttpError(404, 'That return was not found.');
  if (ret.undone_at) return json({ ok: true });
  if (ret.employee_id !== employee.id && !employee.adjust_packing && !employee.is_admin) {
    throw new HttpError(403, 'Only the person who entered this return (or Tyler or Trent) can undo it.');
  }
  const { results: lines } = await env.DB.prepare(
    'SELECT rl.*, v.name AS variety_name FROM order_return_lines rl JOIN varieties v ON v.id = rl.variety_id WHERE rl.return_id = ?',
  ).bind(returnId).all();
  const who = `${ret.customer_name} (order #${ret.order_number ?? id})`;
  // undone_at gets a one-time stamp, and the rest only runs when that stamp is there,
  // so a double tap can't take the trees out twice.
  const stamp = `${nowIso()}#${crypto.randomUUID().slice(0, 8)}`;
  const once = `EXISTS (SELECT 1 FROM order_returns WHERE id = ? AND undone_at = ?)`;
  const summary = [lines.length && `${lines.map((l) => `${l.trees} ${l.variety_name}`).join(', ')} trees`, ret.totes && plural(ret.totes, 'tote box')].filter(Boolean).join(' and ');
  const statements = [
    env.DB.prepare('UPDATE order_returns SET undone_at = ?, undone_by = ?, tote_return_id = NULL, unseen = 0 WHERE id = ? AND undone_at IS NULL').bind(stamp, employee.id, returnId),
    ...lines.map((l) => env.DB.prepare(
      `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, order_id)
       SELECT ?, ?, ?, 'order_return', ?, ? WHERE ${once}`,
    ).bind(employee.id, l.variety_id, -l.trees, `Return undone: ${l.trees} trees for ${who} taken back out of the yard`, id, returnId, stamp)),
    ...(ret.tote_return_id ? [env.DB.prepare(`DELETE FROM tote_returns WHERE id = ? AND ${once}`).bind(ret.tote_return_id, returnId, stamp)] : []),
    env.DB.prepare(`INSERT INTO change_log (employee_id, action, description, order_id) SELECT ?, 'order_return', ?, ? WHERE ${once}`)
      .bind(employee.id, `Return undone: ${summary}`, id, returnId, stamp),
  ];
  await env.DB.batch(statements);
  return json({ ok: true });
}

// Tree returns not marked seen yet (red for Nancy until she does), newest first.
export async function unseenReturns(env) {
  const [returns, lines] = await env.DB.batch([
    env.DB.prepare(
      `SELECT r.id, r.order_id, r.totes, r.notes, r.created_at, o.customer_name, o.order_number, e.name AS employee_name
         FROM order_returns r JOIN orders o ON o.id = r.order_id JOIN employees e ON e.id = r.employee_id
        WHERE r.unseen = 1 AND r.undone_at IS NULL AND o.deleted_at IS NULL ORDER BY r.id DESC`,
    ),
    env.DB.prepare(
      `SELECT rl.return_id, rl.variety_id, rl.trees FROM order_return_lines rl JOIN order_returns r ON r.id = rl.return_id
        WHERE r.unseen = 1 AND r.undone_at IS NULL ORDER BY rl.id`,
    ),
  ]);
  return returns.results.map((r) => ({ ...r, lines: lines.results.filter((l) => l.return_id === r.id) }));
}

// POST /api/orders/:id/returns/:rid/seen — someone who gets delivery alerts checked it.
export async function returnSeen(request, env, employee, params) {
  if (!employee.delivery_alerts && !employee.is_admin) throw new HttpError(403, 'Only people who get delivery alerts can mark these seen.');
  const id = wholeNumber(params.id, 'Order');
  const returnId = wholeNumber(params.rid, 'Return');
  const row = await env.DB.prepare(
    'SELECT r.*, o.customer_name FROM order_returns r JOIN orders o ON o.id = r.order_id WHERE r.id = ? AND r.order_id = ? AND r.unseen = 1',
  ).bind(returnId, id).first();
  if (!row) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare('UPDATE order_returns SET unseen = 0 WHERE id = ?').bind(returnId),
    env.DB.prepare(`INSERT INTO change_log (employee_id, action, description, order_id) VALUES (?, 'order_return_seen', ?, ?)`)
      .bind(employee.id, `Tree return from ${row.customer_name} marked seen`, id),
  ]);
  return json({ ok: true });
}
