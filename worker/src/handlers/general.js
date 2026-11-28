// Start-up data, inventory totals and history.
import { json, HttpError, readJson, isUniqueViolation } from '../http.js';
import { requireAny } from '../auth.js';
import { wholeNumber, text, requestId } from '../validate.js';

// Everything the website needs to draw the sign-in screen and menus.
// This is the only call that works before someone picks their name.
export async function bootstrap(request, env) {
  const [employees, varieties, settings] = await env.DB.batch([
    env.DB.prepare(
      'SELECT id, name, is_admin, can_pack, can_manage_orders, active FROM employees ORDER BY sort_order, name',
    ),
    env.DB.prepare('SELECT * FROM varieties ORDER BY sort_order, name'),
    env.DB.prepare('SELECT key, value FROM settings'),
  ]);
  return json({
    employees: employees.results,
    varieties: varieties.results,
    settings: Object.fromEntries(settings.results.map((r) => [r.key, r.value])),
  });
}

// Trees in the yard per variety, plus what is promised to orders.
export async function inventory(request, env) {
  const { results } = await env.DB.prepare(
    `SELECT v.id AS variety_id,
            COALESCE((SELECT SUM(l.quantity) FROM inventory_ledger l WHERE l.variety_id = v.id), 0) AS in_yard,
            COALESCE((SELECT SUM(ol.trees) FROM order_lines ol JOIN orders o ON o.id = ol.order_id
                       WHERE ol.variety_id = v.id AND ol.kind = 'bank'
                         AND o.status IN ('not_packed','packed') AND o.deleted_at IS NULL), 0) AS reserved_bank,
            COALESCE((SELECT SUM(ol.trees) FROM order_lines ol JOIN orders o ON o.id = ol.order_id
                       WHERE ol.variety_id = v.id AND ol.kind = 'tote'
                         AND o.status = 'not_packed' AND o.deleted_at IS NULL), 0) AS totes_to_pack
       FROM varieties v
      ORDER BY v.sort_order, v.name`,
  ).all();
  return json({ inventory: results });
}

// Inventory history, newest first. Optional filters: variety_id, order_id, before_id.
export async function history(request, env) {
  const url = new URL(request.url);
  const where = [];
  const binds = [];
  for (const field of ['variety_id', 'order_id']) {
    const v = url.searchParams.get(field);
    if (v) {
      where.push(`l.${field} = ?`);
      binds.push(wholeNumber(v, field));
    }
  }
  const before = url.searchParams.get('before_id');
  if (before) {
    where.push('l.id < ?');
    binds.push(wholeNumber(before, 'before_id'));
  }
  const limit = 100;
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { results } = await env.DB.prepare(
    `SELECT l.*, e.name AS employee_name, v.name AS variety_name, o.customer_name,
            p.superseded_by, p.box_size AS entry_box_size, p.boxes AS entry_boxes,
            p.trees AS entry_trees, p.variety_id AS entry_variety_id, p.note AS entry_note
       FROM inventory_ledger l
       JOIN employees e ON e.id = l.employee_id
       JOIN varieties v ON v.id = l.variety_id
       LEFT JOIN orders o ON o.id = l.order_id
       LEFT JOIN packing_entries p ON p.id = l.packing_entry_id
       ${whereSql}
      ORDER BY l.id DESC
      LIMIT ${limit + 1}`,
  )
    .bind(...binds)
    .all();

  let total = null;
  const varietyId = url.searchParams.get('variety_id');
  if (varietyId) {
    const row = await env.DB.prepare('SELECT COALESCE(SUM(quantity),0) AS total FROM inventory_ledger WHERE variety_id = ?')
      .bind(Number(varietyId))
      .first();
    total = row.total;
  }
  return json({ rows: results.slice(0, limit), more: results.length > limit, total });
}

// Changes that do not move trees: box sizes, order edits, employees, settings.
export async function changeLog(request, env) {
  const url = new URL(request.url);
  const orderId = url.searchParams.get('order_id');
  const stmt = orderId
    ? env.DB.prepare(
        `SELECT c.*, e.name AS employee_name FROM change_log c LEFT JOIN employees e ON e.id = c.employee_id
          WHERE c.order_id = ? ORDER BY c.id DESC LIMIT 200`,
      ).bind(wholeNumber(orderId, 'order_id'))
    : env.DB.prepare(
        `SELECT c.*, e.name AS employee_name FROM change_log c LEFT JOIN employees e ON e.id = c.employee_id
          ORDER BY c.id DESC LIMIT 200`,
      );
  const { results } = await stmt.all();
  return json({ rows: results });
}

// A manual inventory correction (for example after a physical count or lost trees).
export async function adjustInventory(request, env, employee) {
  requireAny(employee, 'can_manage_orders');
  const body = await readJson(request);
  const rid = requestId(body.request_id);
  const varietyId = wholeNumber(body.variety_id, 'Variety');
  const quantity = wholeNumber(body.quantity, 'Change', { min: -1_000_000, max: 1_000_000 });
  if (quantity === 0) throw new HttpError(400, 'The change cannot be zero.');
  const reason = text(body.reason, 'Reason', { required: true, max: 300 });
  const variety = await env.DB.prepare('SELECT id FROM varieties WHERE id = ?').bind(varietyId).first();
  if (!variety) throw new HttpError(400, 'Unknown variety.');
  try {
    await env.DB.prepare(
      `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, request_id)
       VALUES (?, ?, ?, 'adjustment', ?, ?)`,
    )
      .bind(employee.id, varietyId, quantity, `Inventory adjustment: ${reason}`, rid)
      .run();
  } catch (err) {
    if (isUniqueViolation(err, 'request_id')) return json({ ok: true, duplicate: true });
    throw err;
  }
  return json({ ok: true });
}
