// Tote returns: a customer brought back some tote boxes. Anyone signed in can record one;
// each new return is flagged for the people who get delivery alerts until marked seen.
import { json, HttpError, readJson, isUniqueViolation } from '../http.js';
import { wholeNumber, text, requestId } from '../validate.js';

// GET /api/tote-returns
export async function listReturns(request, env) {
  const { results } = await env.DB.prepare(
    `SELECT t.*, e.name AS employee_name, o.order_number FROM tote_returns t JOIN employees e ON e.id = t.employee_id
       LEFT JOIN orders o ON o.id = t.order_id
      ORDER BY t.id DESC LIMIT 300`,
  ).all();
  return json({ returns: results });
}

// POST /api/tote-returns { customer_name, totes, notes, request_id }
export async function createReturn(request, env, employee) {
  if (!employee) throw new HttpError(401, 'Please choose your name first.');
  const body = await readJson(request);
  const rid = requestId(body.request_id);
  const customer = text(body.customer_name, 'Customer name', { required: true, max: 120 });
  const totes = wholeNumber(body.totes, 'Number of totes', { max: 1000 });
  const notes = text(body.notes, 'Notes', { max: 1000 });
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO tote_returns (customer_name, totes, notes, employee_id, request_id) VALUES (?, ?, ?, ?, ?)')
        .bind(customer, totes, notes, employee.id, rid),
      env.DB.prepare(`INSERT INTO change_log (employee_id, action, description) VALUES (?, 'order_tote_return', ?)`)
        .bind(employee.id, `${customer} returned ${totes} tote${totes === 1 ? '' : 's'}${notes ? ` (${notes})` : ''}`),
    ]);
  } catch (err) {
    if (!isUniqueViolation(err, 'request_id')) throw err;
  }
  return json({ ok: true });
}

// POST /api/tote-returns/:id/seen
export async function returnSeen(request, env, employee, params) {
  if (!employee) throw new HttpError(401, 'Please choose your name first.');
  if (!employee.delivery_alerts && !employee.is_admin) throw new HttpError(403, 'Only people who get delivery alerts can mark these seen.');
  const id = wholeNumber(params.id, 'Tote return');
  const row = await env.DB.prepare('SELECT * FROM tote_returns WHERE id = ? AND unseen = 1').bind(id).first();
  if (!row) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare('UPDATE tote_returns SET unseen = 0 WHERE id = ?').bind(id),
    env.DB.prepare(`INSERT INTO change_log (employee_id, action, description) VALUES (?, 'order_tote_seen', ?)`)
      .bind(employee.id, `Tote return from ${row.customer_name} (${row.totes}) marked seen`),
  ]);
  return json({ ok: true });
}
