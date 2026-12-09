// Packing entries made in the shed, and corrections to them.
import { json, HttpError, readJson, isUniqueViolation } from '../http.js';
import { requireAny } from '../auth.js';
import { wholeNumber, text, requestId } from '../validate.js';
import { updateOrder, boxChoices, toteTotals } from './orders.js';

const fmt = (n) => n.toLocaleString('en-US');

// Turns { box_size, boxes } or { custom_trees } into the values stored on an entry.
function readQuantity(body, { allowZero = false } = {}) {
  if (body.custom_trees != null && body.custom_trees !== '') {
    const trees = wholeNumber(body.custom_trees, 'Number of trees', { min: allowZero ? 0 : 1 });
    return { box_size: null, boxes: null, trees };
  }
  const boxSize = wholeNumber(body.box_size, 'Box size', { max: 10_000 });
  const boxes = wholeNumber(body.boxes, 'Number of boxes', { max: 1_000 });
  return { box_size: boxSize, boxes, trees: boxSize * boxes };
}

function describeQuantity(q) {
  return q.boxes == null ? `${fmt(q.trees)} trees (custom quantity)` : `${q.boxes} box${q.boxes === 1 ? '' : 'es'} of ${fmt(q.box_size)} = ${fmt(q.trees)} trees`;
}

async function activeVariety(env, id) {
  const variety = await env.DB.prepare('SELECT * FROM varieties WHERE id = ?').bind(id).first();
  if (!variety || !variety.active) throw new HttpError(400, 'Please choose a variety.');
  return variety;
}

// POST /api/packing
export async function createEntry(request, env, employee) {
  requireAny(employee, 'can_pack');
  const body = await readJson(request);
  const rid = requestId(body.request_id);
  const variety = await activeVariety(env, wholeNumber(body.variety_id, 'Variety'));
  const q = readQuantity(body);

  // Both rows are written together or not at all. The unique request id means a
  // second tap on Save (or a retry after a dropped connection) is ignored.
  try {
    await env.DB.batch([
      env.DB.prepare(
        // Joins the same person's entry of this variety from the last 2 minutes, if any.
        `INSERT INTO packing_entries (request_id, employee_id, variety_id, box_size, boxes, trees, group_id)
         VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(g.group_id, g.id) FROM packing_entries g
                                     WHERE g.employee_id = ? AND g.variety_id = ? AND g.corrects_id IS NULL AND g.superseded_by IS NULL
                                       AND g.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 minutes')
                                     ORDER BY g.id DESC LIMIT 1))`,
      ).bind(rid, employee.id, variety.id, q.box_size, q.boxes, q.trees, employee.id, variety.id),
      env.DB.prepare(
        `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, packing_entry_id, box_size, boxes)
         SELECT ?, ?, ?, 'packed', ?, id, ?, ? FROM packing_entries WHERE request_id = ?`,
      ).bind(employee.id, variety.id, q.trees, `Packed ${describeQuantity(q)}`, q.box_size, q.boxes, rid),
    ]);
  } catch (err) {
    if (isUniqueViolation(err, 'request_id')) return json({ ok: true, duplicate: true });
    throw err;
  }
  return json({ ok: true, trees: q.trees });
}

// GET /api/packing/mine — recent entries and remembered choices for the packing screen.
export async function myEntries(request, env, employee) {
  const [recent, remembered, everyone] = await env.DB.batch([
    env.DB.prepare(
      `SELECT p.*, v.name AS variety_name FROM packing_entries p JOIN varieties v ON v.id = p.variety_id
        WHERE p.employee_id = ? AND p.corrects_id IS NULL
        ORDER BY p.id DESC LIMIT 8`,
    ).bind(employee.id),
    // Latest standard-box entry this person made for each variety.
    env.DB.prepare(
      `SELECT p.variety_id, p.box_size, p.boxes, p.created_at FROM packing_entries p
        WHERE p.id IN (SELECT MAX(id) FROM packing_entries
                        WHERE employee_id = ? AND box_size IS NOT NULL AND corrects_id IS NULL
                        GROUP BY variety_id)`,
    ).bind(employee.id),
    // The latest entries by everyone, so anyone can see what was packed recently.
    env.DB.prepare(
      `SELECT p.*, v.name AS variety_name, e.name AS employee_name FROM packing_entries p
         JOIN varieties v ON v.id = p.variety_id JOIN employees e ON e.id = p.employee_id
        WHERE p.corrects_id IS NULL ORDER BY p.id DESC LIMIT 20`,
    ),
  ]);
  return json({ recent: recent.results, remembered: remembered.results, everyone: everyone.results });
}

// GET /api/packing/last — the single most recent packing entry and the most recent
// inventory adjustment, by anyone. The website warns (in red) before saving an entry
// identical to the last one, so the same batch isn't added or removed twice.
export async function lastEntries(request, env) {
  const [packing, adjustment] = await env.DB.batch([
    env.DB.prepare(
      `SELECT p.id, p.created_at, p.boxes, p.box_size, p.trees, p.variety_id, v.name AS variety_name, e.name AS employee_name
         FROM packing_entries p JOIN varieties v ON v.id = p.variety_id JOIN employees e ON e.id = p.employee_id
        WHERE p.corrects_id IS NULL ORDER BY p.id DESC LIMIT 1`,
    ),
    env.DB.prepare(
      `SELECT l.id, l.created_at, l.quantity, l.boxes, l.box_size, l.variety_id, v.name AS variety_name, e.name AS employee_name
         FROM inventory_ledger l JOIN varieties v ON v.id = l.variety_id JOIN employees e ON e.id = l.employee_id
        WHERE l.kind = 'adjustment' ORDER BY l.id DESC LIMIT 1`,
    ),
  ]);
  return json({ packing: packing.results[0] || null, adjustment: adjustment.results[0] || null });
}

// GET /api/packing/daily?offset=<minutes>&day=YYYY-MM-DD
// Trees packed per day (in the phone's time zone; offset is JavaScript's
// getTimezoneOffset(), e.g. 480 for Pacific Standard Time). A corrected entry
// counts on the day it was first packed, with its corrected numbers.
// Returns: days [{ day, variety_id, trees, boxes, entries }] for the last 400 days,
// and, when day is given, that day's entries.
export async function daily(request, env) {
  const url = new URL(request.url);
  const offset = Number(url.searchParams.get('offset') || 0);
  if (!Number.isInteger(offset) || Math.abs(offset) > 14 * 60) throw new HttpError(400, 'Bad time zone.');
  const shift = `${-offset} minutes`;
  const chain = `WITH RECURSIVE chain(id, first_at) AS (
      SELECT id, created_at FROM packing_entries WHERE corrects_id IS NULL
      UNION ALL
      SELECT p.id, c.first_at FROM packing_entries p JOIN chain c ON p.corrects_id = c.id)`;
  const days = await env.DB.prepare(
    `${chain}
     SELECT date(c.first_at, ?) AS day, p.variety_id, SUM(p.trees) AS trees, SUM(COALESCE(p.boxes, 0)) AS boxes, COUNT(*) AS entries
       FROM packing_entries p JOIN chain c ON c.id = p.id
      WHERE p.superseded_by IS NULL AND p.trees > 0 AND c.first_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-400 days')
      GROUP BY day, p.variety_id
      ORDER BY day DESC`,
  )
    .bind(shift)
    .all();
  // Bank boxes per day, variety and box size (e.g. 6 boxes of 500 and 3 of 600).
  const sizes = await env.DB.prepare(
    `${chain}
     SELECT date(c.first_at, ?) AS day, p.variety_id, p.box_size, SUM(p.boxes) AS boxes
       FROM packing_entries p JOIN chain c ON c.id = p.id
      WHERE p.superseded_by IS NULL AND p.boxes > 0 AND p.box_size IS NOT NULL
        AND c.first_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-400 days')
      GROUP BY day, p.variety_id, p.box_size
      ORDER BY day DESC, p.box_size`,
  )
    .bind(shift)
    .all();
  let entries = [];
  const day = url.searchParams.get('day');
  if (day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'Bad date.');
    entries = (
      await env.DB.prepare(
        `${chain}
         SELECT p.id, c.first_at, p.variety_id, p.box_size, p.boxes, p.trees, e.name AS employee_name, p.corrects_id
           FROM packing_entries p JOIN chain c ON c.id = p.id JOIN employees e ON e.id = p.employee_id
          WHERE p.superseded_by IS NULL AND p.trees > 0 AND date(c.first_at, ?) = ?
          ORDER BY c.first_at`,
      )
        .bind(shift, day)
        .all()
    ).results;
  }
  // Customer orders marked Packed each day (a count only), from the order history.
  const packedOrders = await env.DB.prepare(
    `SELECT date(c.created_at, ?) AS day, COUNT(DISTINCT c.order_id) AS orders
       FROM change_log c JOIN orders o ON o.id = c.order_id
      WHERE c.action = 'order_status' AND (c.description LIKE '% to Packed' OR c.description LIKE '%from Not Packed to Delivered') AND o.deleted_at IS NULL
        AND c.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-400 days')
      GROUP BY day`,
  )
    .bind(shift)
    .all();
  return json({ days: days.results, sizes: sizes.results, entries, packed_orders: packedOrders.results });
}

// POST /api/packing/:id/correct — replaces an entry with corrected values.
// The original stays in the database, marked as corrected, and the inventory
// difference is recorded as its own history row.
export async function correctEntry(request, env, employee, params) {
  requireAny(employee, 'can_pack');
  const originalId = wholeNumber(params.id, 'Entry');
  const body = await readJson(request);
  const rid = requestId(body.request_id);
  const reason = text(body.reason, 'Reason', { max: 300 });

  const original = await env.DB.prepare(
    `SELECT p.*, e.name AS employee_name, v.name AS variety_name FROM packing_entries p
       JOIN employees e ON e.id = p.employee_id JOIN varieties v ON v.id = p.variety_id WHERE p.id = ?`,
  )
    .bind(originalId)
    .first();
  if (!original) throw new HttpError(404, 'That packing entry was not found.');
  if (original.superseded_by) throw new HttpError(409, 'That entry was already corrected. Please refresh.');

  const variety =
    Number(body.variety_id) === original.variety_id
      ? await env.DB.prepare('SELECT * FROM varieties WHERE id = ?').bind(original.variety_id).first()
      : await activeVariety(env, wholeNumber(body.variety_id, 'Variety'));
  const q = readQuantity(body, { allowZero: true });

  const label = `Correction to ${original.employee_name}'s packing entry #${original.id}` + (reason ? ` (${reason})` : '');
  // Rows: [variety, trees, box size, boxes, description]. Same variety and box size gives one
  // row with the difference; otherwise the original is taken back out and the new one put in.
  const ledgerRows = [];
  const before = describeQuantity(original);
  const after = describeQuantity(q);
  if (variety.id === original.variety_id && q.box_size === original.box_size) {
    if (q.trees !== original.trees || q.boxes !== original.boxes) {
      const boxDiff = q.box_size ? q.boxes - original.boxes : null;
      ledgerRows.push([variety.id, q.trees - original.trees, q.box_size, boxDiff, `${label}: ${before} → ${after}`]);
    }
  } else {
    const change = `${label}: ${original.variety_name} ${before} → ${variety.name} ${after}`;
    ledgerRows.push([original.variety_id, -original.trees, original.box_size, original.boxes == null ? null : -original.boxes, change]);
    if (q.trees) ledgerRows.push([variety.id, q.trees, q.box_size, q.boxes, change]);
  }

  // Written as one all-or-nothing batch. Each step only happens if the original
  // was still uncorrected, so two people correcting at once cannot both apply.
  const newIdSql = '(SELECT id FROM packing_entries WHERE request_id = ?)';
  const statements = [
    env.DB.prepare(
      `INSERT INTO packing_entries (request_id, employee_id, variety_id, box_size, boxes, trees, corrects_id, note)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM packing_entries WHERE id = ? AND superseded_by IS NULL)`,
    ).bind(rid, employee.id, variety.id, q.box_size, q.boxes, q.trees, original.id, reason, original.id),
    env.DB.prepare(`UPDATE packing_entries SET superseded_by = ${newIdSql} WHERE id = ? AND superseded_by IS NULL`).bind(
      rid,
      original.id,
    ),
    ...ledgerRows.map(([varietyId, quantity, boxSize, boxes, description]) =>
      env.DB.prepare(
        `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, packing_entry_id, box_size, boxes)
         SELECT ?, ?, ?, 'pack_correction', ?, ${newIdSql}, ?, ?
          WHERE EXISTS (SELECT 1 FROM packing_entries WHERE id = ? AND superseded_by = ${newIdSql})`,
      ).bind(employee.id, varietyId, quantity, description, rid, boxSize, boxes, original.id, rid),
    ),
  ];

  let results;
  try {
    results = await env.DB.batch(statements);
  } catch (err) {
    if (isUniqueViolation(err, 'request_id')) return json({ ok: true, duplicate: true });
    throw err;
  }
  if (results[1].meta.changes !== 1) throw new HttpError(409, 'That entry was already corrected. Please refresh.');
  return json({ ok: true });
}

// Orders not packed yet whose custom trees are mostly this variety (by any order,
// including ones without a printed tag and drafts), for "Show <variety> custom
// orders" on Pack Trees, leaving out bags-only orders. Printed orders first, then soonest pickup.
// GET /api/packing/custom-orders?variety_id=
// Keep in step with BAG_ONLY_MAX in docs/js/orders-common.js.
const BAG_ONLY_MAX = 240;

export async function customOrders(request, env, employee) {
  requireAny(employee, 'can_pack');
  const varietyId = wholeNumber(new URL(request.url).searchParams.get('variety_id'), 'Variety');
  return json({ orders: await customOrderList(env, varietyId) });
}

// "Recommended to print" on the Notes tab (Nancy, Tyler 2026-12-07): first, every order
// not printed yet that is packed or partly packed; then the variety of the latest full
// bank boxes packed by Tyler or Trent (people with "See drafts"), and the first 5 orders
// not printed yet from that variety's Pack Trees custom orders list.
// GET /api/packing/recommended-print
export async function recommendedPrint(request, env, employee) {
  requireAny(employee, 'can_manage_orders', 'delivery_alerts', 'is_admin');
  const last = await env.DB.prepare(
    `SELECT p.variety_id, p.box_size, p.boxes, p.created_at, e.name AS employee_name, v.name AS variety_name
       FROM packing_entries p JOIN employees e ON e.id = p.employee_id JOIN varieties v ON v.id = p.variety_id
      WHERE e.see_drafts = 1 AND p.box_size IS NOT NULL AND p.boxes > 0
        AND p.corrects_id IS NULL AND p.superseded_by IS NULL
      ORDER BY p.id DESC LIMIT 1`,
  ).first();
  // Orders not printed yet that are already packed, or partly checked off as packed, come
  // first every time, whatever the variety (Tyler, 2026-12-07).
  const started = await startedUnprinted(env);
  const startedIds = new Set(started.map((o) => o.id));
  const orders = last
    ? (await customOrderList(env, last.variety_id)).filter((o) => !o.printed && !startedIds.has(o.id)).slice(0, 5)
    : [];
  return json({ packed: last || null, started, orders });
}

async function startedUnprinted(env) {
  const [orders, lines, checks] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, order_number, customer_name, pickup_date, pickup_end, pickup_note, status, draft_by IS NOT NULL AS draft FROM orders
        WHERE deleted_at IS NULL AND tag_printed_at IS NULL AND status IN ('not_packed', 'packed')
        ORDER BY status = 'packed' DESC, pickup_date IS NULL, pickup_date, id`,
    ),
    env.DB.prepare(
      `SELECT ol.order_id, ol.kind, ol.variety_id, ol.trees FROM order_lines ol JOIN orders o ON o.id = ol.order_id
        WHERE o.deleted_at IS NULL AND o.tag_printed_at IS NULL AND o.status IN ('not_packed', 'packed')`,
    ),
    env.DB.prepare('SELECT order_id, variety_id, trees, packed FROM order_checks'),
  ]);
  const custom = new Map(); // order -> [{ variety_id, trees }] custom trees per variety
  const totals = new Map(); // order -> variety -> all trees of it (how unprinted orders are checked)
  for (const l of lines.results) {
    if (!totals.has(l.order_id)) totals.set(l.order_id, new Map());
    const t = totals.get(l.order_id);
    t.set(l.variety_id, (t.get(l.variety_id) || 0) + l.trees);
    if (l.kind === 'tote') {
      if (!custom.has(l.order_id)) custom.set(l.order_id, []);
      const c = custom.get(l.order_id).find((x) => x.variety_id === l.variety_id);
      if (c) c.trees += l.trees;
      else custom.get(l.order_id).push({ variety_id: l.variety_id, trees: l.trees });
    }
  }
  const checked = new Set(checks.results
    .filter((c) => (c.packed == null || c.packed > 0) && totals.get(c.order_id)?.get(c.variety_id) === c.trees)
    .map((c) => c.order_id));
  return orders.results
    .filter((o) => o.status === 'packed' || checked.has(o.id))
    .map((o) => ({ ...o, draft: !!o.draft, custom: (custom.get(o.id) || []).sort((a, b) => b.trees - a.trees) }));
}

async function customOrderList(env, varietyId) {
  const { results } = await env.DB.prepare(
    `SELECT o.id, o.order_number, o.customer_name, o.pickup_date, o.pickup_end, o.pickup_note, o.version,
            o.tag_printed_at IS NOT NULL AS printed, o.draft_by IS NOT NULL AS draft, o.auto_lines IS NOT NULL AS manual,
            ol.kind, ol.variety_id, SUM(ol.trees) AS trees
       FROM orders o JOIN order_lines ol ON ol.order_id = o.id
      WHERE o.status = 'not_packed' AND o.deleted_at IS NULL
      GROUP BY o.id, ol.kind, ol.variety_id`,
  ).all();
  const byOrder = new Map();
  for (const r of results) {
    const o = byOrder.get(r.id) || { ...r, custom: [], totals: [] };
    if (r.kind === 'tote') o.custom.push({ variety_id: r.variety_id, trees: r.trees });
    // The order's total trees of each variety (custom and bank boxes together), never
    // added up across varieties.
    const t = o.totals.find((x) => x.variety_id === r.variety_id);
    if (t) t.trees += r.trees;
    else o.totals.push({ variety_id: r.variety_id, trees: r.trees });
    byOrder.set(r.id, o);
  }
  // Varieties checked off as packed on the order (all or part), so nothing is packed twice.
  const checks = await env.DB.prepare(
    `SELECT c.order_id, c.variety_id, c.trees, c.packed, e.name AS employee_name
       FROM order_checks c JOIN orders o ON o.id = c.order_id JOIN employees e ON e.id = c.employee_id
      WHERE o.status = 'not_packed' AND o.deleted_at IS NULL`,
  ).all();
  for (const c of checks.results) {
    const o = byOrder.get(c.order_id);
    if (o) (o.checks ||= []).push({ variety_id: c.variety_id, trees: c.trees, packed: c.packed, employee_name: c.employee_name });
  }
  const orders = [];
  for (const o of byOrder.values()) {
    o.checks ||= [];
    o.custom.sort((a, b) => b.trees - a.trees);
    o.totals.sort((a, b) => b.trees - a.trees);
    if (!o.custom.length || o.custom[0].variety_id !== varietyId) continue;
    // Bags only (240 custom trees or fewer, see BAG_ONLY_MAX in docs/js/orders-common.js):
    // no custom tote to pack, so it is left off this list (Tyler, 2026-12-07). The total is
    // only used for this check and never shown.
    if (o.custom.reduce((s, c) => s + c.trees, 0) <= BAG_ONLY_MAX) continue;
    delete o.kind;
    delete o.variety_id;
    delete o.trees;
    orders.push({ ...o, printed: !!o.printed, draft: !!o.draft, manual: !!o.manual });
  }
  orders.sort((a, b) => (b.printed - a.printed) || (a.pickup_date || '9999').localeCompare(b.pickup_date || '9999') || a.id - b.id);
  return orders;
}

// POST /api/packing/custom-orders/:id/packed — { version, open_box_sizes } marks an order
// Packed from Pack Trees, for anyone who packs (the same as on the order screen).
export async function markCustomPacked(request, env, employee, params) {
  requireAny(employee, 'can_pack');
  const body = await readJson(request);
  const inner = new Request('https://internal/', { method: 'PUT', body: JSON.stringify({ version: body.version, status: 'packed', open_box_sizes: body.open_box_sizes || {} }) });
  return updateOrder(inner, env, { ...employee, can_manage_orders: 1 }, { id: params.id });
}

// POST /api/packing/custom-orders/:id/box-choices — which bank box was opened (see orders.js).
export async function customBoxChoices(request, env, employee, params) {
  requireAny(employee, 'can_pack');
  const lines = (await env.DB.prepare('SELECT * FROM order_lines WHERE order_id = ?').bind(wholeNumber(params.id, 'Order')).all()).results;
  return json({ choices: await boxChoices(env, toteTotals(lines)) });
}
