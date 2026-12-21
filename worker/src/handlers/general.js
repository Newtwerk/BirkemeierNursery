// Start-up data, inventory totals and history.
import { json, HttpError, readJson, isUniqueViolation } from '../http.js';
import { requireAny } from '../auth.js';
import { planBoxOpenings, boxChoices } from './orders.js';
import { wholeNumber, text, requestId } from '../validate.js';

// Everything the website needs to draw the sign-in screen and menus.
// This is the only call that works before someone picks their name.
export async function bootstrap(request, env) {
  const [employees, varieties, settings] = await env.DB.batch([
    env.DB.prepare(
      'SELECT id, name, is_admin, can_pack, can_manage_orders, delivery_alerts, simple_home, pickup_banner, drafts_first, check_packed, see_drafts, adjust_packing, active FROM employees WHERE is_system = 0 ORDER BY sort_order, name',
    ),
    env.DB.prepare('SELECT * FROM varieties ORDER BY sort_order, name'),
    env.DB.prepare('SELECT key, value FROM settings'),
  ]);
  return json({
    employees: employees.results,
    varieties: varieties.results,
    settings: Object.fromEntries(settings.results.filter((r) => !r.key.startsWith('_')).map((r) => [r.key, r.value])),
  });
}

// Trees in the yard per variety, plus what is promised to orders. Promised amounts use
// open_order_lines: an order's lines minus what already went out in partial deliveries.
export async function inventory(request, env) {
  const { results } = await env.DB.prepare(
    `SELECT v.id AS variety_id,
            COALESCE((SELECT SUM(l.quantity) FROM inventory_ledger l WHERE l.variety_id = v.id), 0) AS in_yard,
            -- Every tree ever packed (packing entries and their fixes), whether still in the yard or delivered.
            COALESCE((SELECT SUM(l.quantity) FROM inventory_ledger l
                       WHERE l.variety_id = v.id AND l.packing_entry_id IS NOT NULL), 0) AS total_packed,
            COALESCE((SELECT SUM(ol.trees) FROM open_order_lines ol JOIN orders o ON o.id = ol.order_id
                       WHERE ol.variety_id = v.id AND ol.kind = 'bank'
                         AND o.status IN ('not_packed','packed') AND o.deleted_at IS NULL), 0) AS reserved_bank,
            COALESCE((SELECT SUM(ol.trees) FROM open_order_lines ol JOIN orders o ON o.id = ol.order_id
                       WHERE ol.variety_id = v.id AND ol.kind = 'tote'
                         AND o.status = 'not_packed' AND o.deleted_at IS NULL), 0) AS totes_to_pack,
            -- Only orders already Packed (bank boxes wait in the yard until Delivered).
            COALESCE((SELECT SUM(ol.trees) FROM open_order_lines ol JOIN orders o ON o.id = ol.order_id
                       WHERE ol.variety_id = v.id AND ol.kind = 'bank'
                         AND o.status = 'packed' AND o.deleted_at IS NULL AND o.draft_by IS NULL), 0) AS held_bank
       FROM varieties v
      ORDER BY v.sort_order, v.name`,
  ).all();
  // Real bank boxes in the yard, by variety and size.
  const boxes = await env.DB.prepare(
    `SELECT variety_id, box_size, SUM(boxes) AS boxes FROM inventory_ledger
      WHERE boxes IS NOT NULL GROUP BY variety_id, box_size HAVING SUM(boxes) != 0 ORDER BY box_size DESC`,
  ).all();
  // Bank boxes promised to orders that are not delivered yet, by variety and size
  // (every order, drafts and orders without a printed box tag too).
  const reserved = await env.DB.prepare(
    `SELECT ol.variety_id, ol.box_size, SUM(ol.boxes) AS boxes FROM open_order_lines ol JOIN orders o ON o.id = ol.order_id
      WHERE ol.kind = 'bank' AND o.status IN ('not_packed','packed') AND o.deleted_at IS NULL
      GROUP BY ol.variety_id, ol.box_size ORDER BY ol.box_size DESC`,
  ).all();
  const packed = await env.DB.prepare(
    `SELECT ol.variety_id, ol.box_size, SUM(ol.boxes) AS boxes FROM open_order_lines ol JOIN orders o ON o.id = ol.order_id
      WHERE ol.kind = 'bank' AND o.status = 'packed' AND o.deleted_at IS NULL AND o.draft_by IS NULL
      GROUP BY ol.variety_id, ol.box_size ORDER BY ol.box_size DESC`,
  ).all();
  // Bank boxes whose mix is locked in: orders with a printed box tag, or Packed. Orders
  // not printed yet get their boxes picked from what's left (see the order screen).
  const lockedQ = await env.DB.prepare(
    `SELECT ol.variety_id, ol.box_size, SUM(ol.boxes) AS boxes FROM open_order_lines ol JOIN orders o ON o.id = ol.order_id
      WHERE ol.kind = 'bank' AND o.deleted_at IS NULL AND o.draft_by IS NULL
        AND (o.status = 'packed' OR (o.status = 'not_packed' AND o.tag_printed_at IS NOT NULL))
      GROUP BY ol.variety_id, ol.box_size ORDER BY ol.box_size DESC`,
  ).all();
  // Which orders the promised boxes and custom trees belong to (every order not
  // delivered, drafts too), so Inventory can list them.
  const promisedQ = await env.DB.prepare(
    `SELECT ol.variety_id, ol.kind, ol.box_size, ol.boxes, ol.trees, o.id AS order_id, o.customer_name,
            o.status, o.tag_printed_at IS NOT NULL AS printed, o.draft_by IS NOT NULL AS draft
       FROM open_order_lines ol JOIN orders o ON o.id = ol.order_id
      WHERE o.deleted_at IS NULL AND (o.status = 'not_packed' OR (o.status = 'packed' AND ol.kind = 'bank'))
      ORDER BY o.customer_name, o.id`,
  ).all();
  const promisedBy = {};
  for (const l of promisedQ.results) (promisedBy[l.variety_id] ||= []).push(l);
  const group = (rows) => {
    const m = {};
    for (const r of rows) (m[r.variety_id] ||= []).push({ box_size: r.box_size, boxes: r.boxes });
    return m;
  };
  const inYard = group(boxes.results);
  const promised = group(reserved.results);
  const held = group(packed.results);
  const locked = group(lockedQ.results);
  return json({
    inventory: results.map((r) => ({ ...r, bank_boxes: inYard[r.variety_id] || [], reserved_boxes: promised[r.variety_id] || [], held_boxes: held[r.variety_id] || [], locked_boxes: locked[r.variety_id] || [], promised_lines: promisedBy[r.variety_id] || [] })),
  });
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
// kind=orders: only orders created, edited, shared with everyone (printed), packed or
// delivered, and deleted (Tyler's list); kind=other: everything that isn't about orders.
const ORDER_HISTORY = ['order_created', 'order_details', 'order_contents', 'order_delivery', 'order_status', 'order_shared', 'order_deleted', 'order_return', 'order_partial_delivery']
  .map((a) => `'${a}'`).join(', ');

export async function changeLog(request, env, employee) {
  const url = new URL(request.url);
  const orderId = url.searchParams.get('order_id');
  const kind = url.searchParams.get('kind');
  // Someone else's draft order stays private, including its history.
  const mine = `(o.draft_by IS NULL OR o.draft_by = ${Number(employee?.id) || 0})`;
  const where = kind === 'orders' ? `WHERE c.action IN (${ORDER_HISTORY}) AND ${mine}` : kind === 'other' ? "WHERE c.action NOT LIKE 'order\\_%' ESCAPE '\\'" : `WHERE ${mine}`;
  const select = `SELECT c.*, e.name AS employee_name, o.customer_name FROM change_log c
      LEFT JOIN employees e ON e.id = c.employee_id LEFT JOIN orders o ON o.id = c.order_id`;
  const stmt = orderId
    ? env.DB.prepare(`${select} WHERE c.order_id = ? AND ${mine} ORDER BY c.id DESC LIMIT 200`).bind(wholeNumber(orderId, 'order_id'))
    : env.DB.prepare(`${select} ${where} ORDER BY c.id DESC LIMIT 300`);
  const { results } = await stmt.all();
  return json({ rows: results });
}

// A manual inventory correction (for example after a physical count or lost trees).
export async function adjustInventory(request, env, employee) {
  requireAny(employee, 'can_manage_orders');
  const body = await readJson(request);
  const rid = requestId(body.request_id);
  const varietyId = wholeNumber(body.variety_id, 'Variety');
  // Either a number of loose trees, or a number of bank boxes of a given size.
  let quantity, boxSize = null, boxes = null;
  if (body.boxes != null && body.boxes !== '') {
    boxes = wholeNumber(body.boxes, 'Number of boxes', { min: -1000, max: 1000 });
    boxSize = wholeNumber(body.box_size, 'Box size', { max: 10_000 });
    quantity = boxes * boxSize;
  } else {
    quantity = wholeNumber(body.quantity, 'Change', { min: -1_000_000, max: 1_000_000 });
  }
  if (quantity === 0) throw new HttpError(400, 'The change cannot be zero.');
  const reason = text(body.reason, 'Reason', { required: true, max: 300 });
  const variety = await env.DB.prepare('SELECT id, name, standard_box_size FROM varieties WHERE id = ?').bind(varietyId).first();
  if (!variety) throw new HttpError(400, 'Unknown variety.');
  // Removing loose trees takes them from the opened bank box; when that box doesn't
  // have enough, whole bank boxes are opened (the size the person picked, if asked).
  const openings = boxes == null && quantity < 0
    ? await planBoxOpenings(env, [{ part: 'tote', variety_id: varietyId, quantity }],
      body.open_box_sizes || {}, new Map([[varietyId, variety]]), '', null)
    : [];
  const statements = [
    env.DB.prepare(
      `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, request_id, box_size, boxes)
       VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?)`,
    ).bind(
      employee.id,
      varietyId,
      quantity,
      `Inventory adjustment${boxes ? ` (${boxes > 0 ? '+' : '−'}${Math.abs(boxes)} bank box${Math.abs(boxes) === 1 ? '' : 'es'} of ${boxSize})` : ''}: ${reason}`,
      rid,
      boxSize,
      boxes,
    ),
    ...openings.map((o) =>
      env.DB.prepare(
        `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, request_id, box_size, boxes)
         VALUES (?, ?, 0, 'box_opened', ?, ?, ?, ?)`,
      // request_id "<adjustment's>:open:<size>" ties the opened box to its adjustment
      // (deleting the adjustment in History deletes it too).
      ).bind(employee.id, varietyId, `Opened ${o.boxes} bank box${o.boxes === 1 ? '' : 'es'} of ${o.box_size} for loose trees removed: ${reason}`, `${rid}:open:${o.box_size}`, o.box_size, -o.boxes),
    ),
  ];
  try {
    await env.DB.batch(statements);
  } catch (err) {
    if (isUniqueViolation(err, 'request_id')) return json({ ok: true, duplicate: true });
    throw err;
  }
  return json({ ok: true });
}

// POST /api/inventory/box-choices — { variety_id, trees }: when removing this many loose
// trees needs a bank box opened and the yard has 2+ sizes, the choices to ask about.
export async function adjustBoxChoices(request, env, employee) {
  requireAny(employee, 'can_manage_orders');
  const body = await readJson(request);
  const varietyId = wholeNumber(body.variety_id, 'Variety');
  const trees = wholeNumber(body.trees, 'Trees', { max: 1_000_000 });
  return json({ choices: await boxChoices(env, new Map([[varietyId, trees]])) });
}
