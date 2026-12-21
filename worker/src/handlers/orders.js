// Customer orders: create, edit, change status, delete (only before packing).
import { planBoxes } from '../box-plan.js';
import { deleteOldNotes } from './voice.js';
import { returnsFor, returnedByVariety, unseenReturns } from './returns.js';
import { deliveriesFor, deliveredLines, checkNotBelowDelivered } from './deliveries.js';
import { json, HttpError, readJson, isUniqueViolation, nowIso } from '../http.js';
import { requireAny } from '../auth.js';
import { wholeNumber, text, optionalDate, requestId } from '../validate.js';
import {
  STATUSES,
  STATUS_LABELS,
  desiredEffect,
  currentEffect,
  planAdjustments,
  summarizeLines,
} from '../order-logic.js';

const MAX_LINES = 60;

async function varietyMap(env) {
  const { results } = await env.DB.prepare('SELECT * FROM varieties').all();
  return new Map(results.map((v) => [v.id, v]));
}

// Checks the lines sent by the browser. Bank box trees are always worked out here.
function readLines(rawLines, varieties) {
  if (!Array.isArray(rawLines)) throw new HttpError(400, 'Order contents are missing.');
  if (rawLines.length > MAX_LINES) throw new HttpError(400, 'Too many lines in one order.');
  return rawLines.map((raw) => {
    const variety = varieties.get(Number(raw.variety_id));
    if (!variety) throw new HttpError(400, 'Please choose a variety for every line.');
    if (raw.kind === 'tote') {
      return { kind: 'tote', variety_id: variety.id, boxes: null, box_size: null, trees: wholeNumber(raw.trees, `${variety.name} custom box trees`) };
    }
    if (raw.kind === 'bank') {
      const boxes = wholeNumber(raw.boxes, `${variety.name} bank boxes`, { max: 1_000 });
      const boxSize = raw.box_size ? wholeNumber(raw.box_size, `${variety.name} box size`, { max: 10_000 }) : variety.standard_box_size;
      return { kind: 'bank', variety_id: variety.id, boxes, box_size: boxSize, trees: boxes * boxSize };
    }
    throw new HttpError(400, 'Each line must be a custom box or bank boxes.');
  });
}

// Full bank boxes made from custom trees: 500 trees, except Wepster at 600 (Tyler's rule).
export const splitBoxSize = (variety) => (/^wepster$/i.test(variety?.name?.trim() || '') ? 600 : 500);

// Every full bank box worth of custom trees of a variety becomes a bank box (added to
// that variety's line of that size), and the rest stays custom.
// E.g. 6,460 McDonald custom: 12 bank boxes of 500 and 460 custom trees.
export function splitFullTotes(lines, varieties) {
  const out = lines.map((l) => ({ ...l }));
  for (const l of out) {
    const size = splitBoxSize(varieties.get(l.variety_id));
    if (l.kind !== 'tote' || l.trees < size) continue;
    const boxes = Math.floor(l.trees / size);
    l.trees -= boxes * size;
    const bank = out.find((b) => b.kind === 'bank' && b.variety_id === l.variety_id && b.box_size === size);
    if (bank) {
      bank.boxes += boxes;
      bank.trees = bank.boxes * size;
    } else {
      out.push({ kind: 'bank', variety_id: l.variety_id, boxes, box_size: size, trees: boxes * size });
    }
  }
  return out.filter((l) => l.kind !== 'tote' || l.trees > 0);
}

function readStatus(value) {
  if (!STATUSES.includes(value)) throw new HttpError(400, 'Unknown order status.');
  return value;
}

// Orders this person may see: everyone's shared orders plus their own drafts.
const VISIBLE = '(draft_by IS NULL OR draft_by = ?)';
// To look at (not change): people with "See drafts" also see everyone's drafts.
const VIEWABLE = '(draft_by IS NULL OR draft_by = ? OR ? = 1)';
const seesDrafts = (employee) => (employee.see_drafts || employee.is_admin ? 1 : 0);

// Orders whose box tag isn't printed yet show in the list only for Nancy (people with
// "New orders start as drafts" in Settings). Everyone else sees an order once it is
// marked Printed (Tyler's rule). A direct link or the tag's QR code still opens any
// shared order.
const LISTED = `(status != 'not_packed' OR tag_printed_at IS NOT NULL OR ? = 1)`;

// GET /api/orders
export async function listOrders(request, env, employee) {
  const [orders, lines, checks, returned, delivered] = await env.DB.batch([
    env.DB.prepare(
      `SELECT o.*, d.name AS draft_by_name FROM orders o LEFT JOIN employees d ON d.id = o.draft_by
        WHERE o.deleted_at IS NULL AND ${VIEWABLE.replace(/draft_by/g, 'o.draft_by')} AND ${LISTED.replace(/(status|tag_printed_at)/g, 'o.$1')}
        ORDER BY CASE o.status WHEN 'not_packed' THEN 0 WHEN 'packed' THEN 1 ELSE 2 END,
                 o.pickup_date IS NULL, o.pickup_date, o.id DESC`,
    ).bind(employee.id, seesDrafts(employee), employee.drafts_first || seesDrafts(employee) ? 1 : 0),
    env.DB.prepare(
      'SELECT ol.* FROM order_lines ol JOIN orders o ON o.id = ol.order_id WHERE o.deleted_at IS NULL AND (o.draft_by IS NULL OR o.draft_by = ? OR ? = 1) ORDER BY ol.id',
    ).bind(employee.id, seesDrafts(employee)),
    // Check-offs, so the list can show "Partially packed" (Tyler, 2026-12-07).
    env.DB.prepare('SELECT order_id, variety_id, trees, packed FROM order_checks'),
    // Trees and tote boxes customers brought back after delivery (Tyler, 2026-12-17).
    env.DB.prepare(
      `SELECT r.order_id, rl.variety_id, SUM(rl.trees) AS trees FROM order_returns r JOIN order_return_lines rl ON rl.return_id = r.id
        WHERE r.undone_at IS NULL GROUP BY r.order_id, rl.variety_id`,
    ),
    // What went out so far on orders delivered in part ("Partially delivered", Tyler 2026-12-21).
    env.DB.prepare('SELECT * FROM partly_delivered'),
  ]);
  const byOrder = new Map();
  for (const line of lines.results) {
    if (!byOrder.has(line.order_id)) byOrder.set(line.order_id, []);
    byOrder.get(line.order_id).push(line);
  }
  const checksBy = new Map();
  for (const c of checks.results) {
    if (!checksBy.has(c.order_id)) checksBy.set(c.order_id, []);
    checksBy.get(c.order_id).push({ variety_id: c.variety_id, trees: c.trees, packed: c.packed });
  }
  const returnedBy = new Map();
  for (const r of returned.results) {
    if (!returnedBy.has(r.order_id)) returnedBy.set(r.order_id, []);
    returnedBy.get(r.order_id).push({ variety_id: r.variety_id, trees: r.trees });
  }
  const deliveredBy = new Map();
  for (const d of delivered.results) {
    if (!deliveredBy.has(d.order_id)) deliveredBy.set(d.order_id, []);
    deliveredBy.get(d.order_id).push({ kind: d.kind, variety_id: d.variety_id, box_size: d.box_size, boxes: d.boxes, trees: d.trees });
  }
  return json({ orders: orders.results.map((o) => ({ ...o, lines: byOrder.get(o.id) || [], checks: checksBy.get(o.id) || [], returned: returnedBy.get(o.id) || [], delivered: deliveredBy.get(o.id) || [] })) });
}

// GET /api/orders/:id
export async function getOrder(request, env, employee, params) {
  const id = wholeNumber(params.id, 'Order');
  const [order, lines, ledger, changes, checks] = await env.DB.batch([
    env.DB.prepare(
      `SELECT o.*, d.name AS draft_by_name, n.name AS customer_notified_name FROM orders o LEFT JOIN employees d ON d.id = o.draft_by
        LEFT JOIN employees n ON n.id = o.customer_notified_by
        WHERE o.id = ? AND o.deleted_at IS NULL AND ${VIEWABLE.replace(/draft_by/g, 'o.draft_by')}`,
    ).bind(id, employee.id, seesDrafts(employee)),
    env.DB.prepare('SELECT * FROM order_lines WHERE order_id = ? ORDER BY id').bind(id),
    env.DB.prepare(
      `SELECT l.*, e.name AS employee_name, v.name AS variety_name FROM inventory_ledger l
         JOIN employees e ON e.id = l.employee_id JOIN varieties v ON v.id = l.variety_id
        WHERE l.order_id = ? ORDER BY l.id DESC`,
    ).bind(id),
    env.DB.prepare(
      `SELECT c.*, e.name AS employee_name FROM change_log c LEFT JOIN employees e ON e.id = c.employee_id
        WHERE c.order_id = ? ORDER BY c.id DESC`,
    ).bind(id),
    checkQuery(env, id),
  ]);
  if (!order.results[0]) throw new HttpError(404, 'That order was not found.');
  const [returns, deliveries, delivered] = await Promise.all([returnsFor(env, id), deliveriesFor(env, id), deliveredLines(env, id)]);
  return json({ order: { ...order.results[0], lines: lines.results, checks: checks.results, returns, deliveries, delivered }, ledger: ledger.results, changes: changes.results });
}

// Last day of a pickup range: only with a first day, and not before it.
function readPickupEnd(value, start) {
  const end = optionalDate(value, 'Last pickup day');
  if (!end || !start || end === start) return null;
  if (end < start) throw new HttpError(400, 'The last pickup day is before the first one.');
  return end;
}

// A new or changed pickup day must be within a year of today, which catches a year
// changed by accident on the phone's date wheel. Saved days that didn't change pass.
function checkPickupYear(day, before) {
  if (!day || day === before) return;
  const year = Number(day.slice(0, 4));
  const now = new Date().getUTCFullYear();
  if (year < now - 1 || year > now + 1) throw new HttpError(400, `The pickup date's year (${year}) looks wrong. Pick ${now} or ${now + 1}.`);
}

// The secret code in the box tag's QR link (see scan.js).
const newScanToken = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

// POST /api/orders — new orders always start as Not Packed, so no inventory changes yet.
export async function createOrder(request, env, employee) {
  requireAny(employee, 'can_manage_orders');
  const body = await readJson(request);
  const rid = requestId(body.request_id);
  const customer = text(body.customer_name, 'Customer name', { required: true, max: 120 });
  const pickup = optionalDate(body.pickup_date, 'Pickup date');
  const pickupEnd = readPickupEnd(body.pickup_end, pickup);
  checkPickupYear(pickup);
  checkPickupYear(pickupEnd);
  const pickupNote = text(body.pickup_note, 'Pickup note', { max: 300 }) || null;
  const notes = text(body.notes, 'Notes', { max: 1000 });
  const varieties = await varietyMap(env);
  const lines = splitFullTotes(readLines(body.lines || [], varieties), varieties);
  const summary = summarizeLines(lines, (id) => varieties.get(id).name);
  const draft = body.draft === true;

  const orderIdSql = '(SELECT id FROM orders WHERE request_id = ?)';
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO orders (customer_name, pickup_date, pickup_end, pickup_note, notes, created_by, request_id, draft_by, scan_token, order_number)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(order_number), MAX(id), 0) + 1 FROM orders))`,
      ).bind(customer, pickup, pickupEnd, pickupNote, notes, employee.id, rid, draft ? employee.id : null, newScanToken()),
      ...lines.map((l) =>
        env.DB.prepare(
          `INSERT INTO order_lines (order_id, kind, variety_id, boxes, box_size, trees) VALUES (${orderIdSql}, ?, ?, ?, ?, ?)`,
        ).bind(rid, l.kind, l.variety_id, l.boxes, l.box_size, l.trees),
      ),
      env.DB.prepare(
        `INSERT INTO change_log (employee_id, action, description, order_id) VALUES (?, 'order_created', ?, ${orderIdSql})`,
      ).bind(employee.id, `${draft ? 'Draft order' : 'Order'} created for ${customer}. ${summary}`, rid),
    ]);
  } catch (err) {
    if (!isUniqueViolation(err, 'request_id')) throw err;
  }
  const created = await env.DB.prepare('SELECT id FROM orders WHERE request_id = ?').bind(rid).first();
  return json({ ok: true, id: created.id });
}

// Trees of each variety in a set of lines (bank boxes and custom together).
function treesByVariety(lines) {
  const m = new Map();
  for (const l of lines) m.set(l.variety_id, (m.get(l.variety_id) || 0) + Number(l.trees || 0));
  for (const [k, v] of m) if (!v) m.delete(k);
  return m;
}
function sameTotals(a, b) {
  const x = treesByVariety(a);
  const y = treesByVariety(b);
  return x.size === y.size && [...x].every(([k, v]) => y.get(k) === v);
}
const sameLines = (a, b) => sameTotals(a, b);

// A hand-made custom tote plan: every custom tree of each variety placed exactly once,
// in a tote or a bag.
function readTotePlan(raw, lines, varieties) {
  const item = (x) => {
    const variety = varieties.get(Number(x?.variety_id));
    if (!variety) throw new HttpError(400, 'Please choose a variety for every tote.');
    return { variety_id: variety.id, trees: wholeNumber(x.trees, `${variety.name} trees in a tote`) };
  };
  if (!raw || !Array.isArray(raw.totes) || raw.totes.length > 40) throw new HttpError(400, 'The custom totes are missing.');
  const totes = raw.totes.map((t) => (Array.isArray(t) ? t : []).map(item).filter((x) => x.trees > 0)).filter((t) => t.length);
  const bags = (Array.isArray(raw.bags) ? raw.bags : []).map(item).filter((x) => x.trees > 0);
  const placed = [...totes.flat(), ...bags].map((x) => ({ variety_id: x.variety_id, trees: x.trees }));
  if (!sameTotals(placed, lines.filter((l) => l.kind === 'tote'))) {
    throw new HttpError(400, 'Every custom tree has to be in a tote or a bag, and no more than the order has.');
  }
  return { totes, bags };
}
function describeTotePlan(plan, varieties) {
  const list = (items) => items.map((x) => `${x.trees} ${varieties.get(x.variety_id)?.name || 'trees'}`).join(', ');
  return [...plan.totes.map((t, i) => `tote ${i + 1}: ${list(t)}`), plan.bags.length ? `bags: ${list(plan.bags)}` : null].filter(Boolean).join('; ');
}

// PUT /api/orders/:id — edit details, contents and/or status in one safe step.
export async function updateOrder(request, env, employee, params) {
  requireAny(employee, 'can_manage_orders');
  const id = wholeNumber(params.id, 'Order');
  const body = await readJson(request);
  const version = wholeNumber(body.version, 'Version');

  const [orderRes, linesRes, ledgerRes] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND ${VISIBLE}`).bind(id, employee.id),
    env.DB.prepare('SELECT * FROM order_lines WHERE order_id = ? ORDER BY id').bind(id),
    env.DB.prepare(
      'SELECT variety_id, part, box_size, SUM(quantity) AS quantity FROM inventory_ledger WHERE order_id = ? AND part IS NOT NULL GROUP BY variety_id, part, box_size',
    ).bind(id),
  ]);
  const order = orderRes.results[0];
  if (!order) throw new HttpError(404, 'That order was not found.');
  if (order.version !== version) throw staleError();

  const varieties = await varietyMap(env);
  const name = (vid) => varieties.get(vid).name;
  const oldLines = linesRes.results;
  const status = body.status !== undefined ? readStatus(body.status) : order.status;
  // Adjust packing (Tyler, 2026-12-07): moving trees between bank boxes, custom totes and
  // bags by hand. The trees of each variety can't change this way, only through an edit.
  const packingMode = body.packing === 'manual' || body.packing === 'automatic' ? body.packing : null;
  if (packingMode) requireAny(employee, 'adjust_packing');
  const manualBefore = order.auto_lines != null;
  let autoLines = order.auto_lines;
  let totePlan = order.tote_plan;
  let packingNote = null;
  let newLines;
  if (packingMode === 'manual') {
    if (!Array.isArray(body.lines)) throw new HttpError(400, 'Order contents are missing.');
    newLines = readLines(body.lines, varieties).filter((l) => l.trees > 0);
    if (!sameTotals(oldLines, newLines)) throw new HttpError(400, 'Adjust packing can only move trees between boxes. To change how many trees there are, edit the order.');
    totePlan = body.tote_plan == null ? null : JSON.stringify(readTotePlan(body.tote_plan, newLines, varieties));
    autoLines = order.auto_lines ?? JSON.stringify(oldLines.map(({ kind, variety_id, boxes, box_size, trees }) => ({ kind, variety_id, boxes, box_size, trees })));
    packingNote = `Packing adjusted by hand: ${summarizeLines(newLines, (vid) => varieties.get(vid).name)}${totePlan ? `. Custom totes: ${describeTotePlan(JSON.parse(totePlan), varieties)}` : ''}`;
  } else if (packingMode === 'automatic') {
    const saved = order.auto_lines ? JSON.parse(order.auto_lines) : null;
    newLines = saved && sameTotals(oldLines, saved) ? saved : oldLines;
    autoLines = null;
    totePlan = null;
    packingNote = 'Packing set back to automatic';
  } else if (Array.isArray(body.lines)) {
    const raw = readLines(body.lines, varieties);
    if (manualBefore && sameTotals(oldLines, raw)) {
      // Packing was set by hand and the trees didn't change: keep the hand-made boxes.
      newLines = raw;
      if (!sameLines(oldLines.filter((l) => l.kind === 'tote'), raw.filter((l) => l.kind === 'tote'))) totePlan = null;
    } else {
      // Only before packing (afterwards the trees have already left in custom boxes).
      newLines = status === 'not_packed' ? splitFullTotes(raw, varieties) : raw;
      if (manualBefore && !sameTotals(oldLines, raw)) {
        autoLines = null;
        totePlan = null;
        packingNote = 'Trees changed, so the packing set by hand went back to automatic';
      }
    }
  } else {
    newLines = oldLines;
  }
  const linesChanged = newLines !== oldLines;
  // Trees returned after delivery stay as their own lines (see returns.js). While a
  // return stands, the order can't leave Delivered or drop below what came back,
  // or the same trees would come back to the yard twice.
  if (order.status === 'delivered' && (status !== 'delivered' || linesChanged)) {
    const returned = await returnedByVariety(env, id);
    if (returned.size) {
      if (status !== 'delivered') throw new HttpError(400, 'Trees were returned on this order. Undo the return first (in Returns on this order), then change the status.');
      const now = treesByVariety(newLines);
      for (const [vid, trees] of returned) {
        if ((now.get(vid) || 0) < trees) throw new HttpError(400, `${name(vid)}: ${trees} trees were returned, so the order can't have fewer than that.`);
      }
    }
  }
  // Partly delivered (Tyler, 2026-12-21): what already went out stays out whatever the
  // status, and the order can't drop below it.
  const delivered = await deliveredLines(env, id);
  if (linesChanged) checkNotBelowDelivered(newLines, delivered, name);
  if (order.draft_by && status !== 'not_packed') {
    throw new HttpError(400, 'This is a draft. Share it with everyone before marking it Packed or Delivered.');
  }
  const customer = body.customer_name !== undefined
    ? text(body.customer_name, 'Customer name', { required: true, max: 120 })
    : order.customer_name;
  const pickup = body.pickup_date !== undefined ? optionalDate(body.pickup_date, 'Pickup date') : order.pickup_date;
  const pickupEnd = body.pickup_end !== undefined || body.pickup_date !== undefined ? readPickupEnd(body.pickup_end, pickup) : order.pickup_end;
  checkPickupYear(pickup, order.pickup_date);
  checkPickupYear(pickupEnd, order.pickup_end);
  const pickupNote = body.pickup_note !== undefined ? text(body.pickup_note, 'Pickup note', { max: 300 }) || null : order.pickup_note;
  const notes = body.notes !== undefined ? text(body.notes, 'Notes', { max: 1000 }) : order.notes;
  const deliveryNotes = body.delivery_notes !== undefined
    ? text(body.delivery_notes, 'Delivery notes', { max: 1000 }) || null
    : order.delivery_notes;
  const deliveryChanged = (deliveryNotes || null) !== (order.delivery_notes || null);

  // Work out exactly which inventory rows are needed (see order-logic.js).
  const adjustments = planAdjustments(currentEffect(ledgerRes.results), desiredEffect(newLines, status, delivered), {
    fromStatus: order.status,
    toStatus: status,
    customer,
    orderId: order.order_number ?? id,
  });

  // Custom box trees are taken out of bank boxes. When an order needs more trees than
  // are left in already-opened boxes, record which bank boxes were opened.
  const openings = await planBoxOpenings(env, adjustments, body.open_box_sizes || {}, varieties, customer, id);

  // What changed, in plain words, for the order's history.
  const changeNotes = [];
  if (status !== order.status) changeNotes.push(['status', `Status changed from ${STATUS_LABELS[order.status]} to ${STATUS_LABELS[status]}`]);
  if (customer !== order.customer_name) changeNotes.push(['details', `Customer name changed from "${order.customer_name}" to "${customer}"`]);
  const when = (a, b) => (a ? (b ? `${a} to ${b}` : a) : 'none');
  if (pickup !== order.pickup_date || (pickupEnd || null) !== (order.pickup_end || null)) changeNotes.push(['details', `Pickup date changed from ${when(order.pickup_date, order.pickup_end)} to ${when(pickup, pickupEnd)}`]);
  if ((pickupNote || null) !== (order.pickup_note || null)) changeNotes.push(['details', pickupNote ? `Pickup note: "${pickupNote}"` : 'Pickup note removed']);
  const short = (t) => (t ? `"${t.length > 80 ? t.slice(0, 80) + '…' : t}"` : 'none');
  if (notes !== order.notes) changeNotes.push(['details', `Notes changed from ${short(order.notes)} to ${short(notes)}`]);
  const before = summarizeLines(oldLines, name);
  const after = summarizeLines(newLines, name);
  if (linesChanged && !packingMode && before !== after) changeNotes.push(['contents', `Contents changed from "${before}" to "${after}"`]);
  if (packingNote) changeNotes.push(['contents', packingNote]);
  if (deliveryChanged) changeNotes.push(['delivery', deliveryNotes ? `Delivery notes: "${deliveryNotes}"` : 'Delivery notes removed']);

  // All statements run as one transaction. The first one only succeeds if nobody
  // else saved this order since it was loaded; it stamps a fresh token, and every
  // following statement only runs when that token is present. A stale or repeated
  // save therefore changes nothing at all.
  const token = crypto.randomUUID();
  const guard = 'EXISTS (SELECT 1 FROM orders WHERE id = ? AND edit_token = ?)';
  const statements = [
    env.DB.prepare(
      `UPDATE orders SET customer_name = ?, pickup_date = ?, pickup_end = ?, pickup_note = ?, notes = ?, status = ?, updated_at = ?,
                         delivery_notes = ?, delivery_notes_unseen = ?, tote_plan = ?, auto_lines = ?,
                         version = version + 1, edit_token = ?
        WHERE id = ? AND version = ? AND deleted_at IS NULL`,
    ).bind(customer, pickup, pickupEnd, pickupNote, notes, status, nowIso(), deliveryNotes,
      deliveryChanged ? (deliveryNotes ? 1 : 0) : order.delivery_notes_unseen, totePlan, autoLines, token, id, version),
  ];
  // Checked-off lines only matter while the order is being packed.
  if (status !== 'not_packed') statements.push(env.DB.prepare(`DELETE FROM order_checks WHERE order_id = ? AND ${guard}`).bind(id, id, token));
  if (linesChanged) {
    statements.push(env.DB.prepare(`DELETE FROM order_lines WHERE order_id = ? AND ${guard}`).bind(id, id, token));
    for (const l of newLines) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO order_lines (order_id, kind, variety_id, boxes, box_size, trees) SELECT ?, ?, ?, ?, ?, ? WHERE ${guard}`,
        ).bind(id, l.kind, l.variety_id, l.boxes, l.box_size, l.trees, id, token),
      );
    }
  }
  for (const o of openings) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, order_id, box_size, boxes)
         SELECT ?, ?, 0, 'box_opened', ?, ?, ?, ? WHERE ${guard}`,
      ).bind(employee.id, o.variety_id, o.description, id, o.box_size, -o.boxes, id, token),
    );
  }
  for (const a of adjustments) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO inventory_ledger (employee_id, variety_id, quantity, kind, description, order_id, part, box_size, boxes)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard}`,
      ).bind(employee.id, a.variety_id, a.quantity, a.kind, a.description, id, a.part, a.box_size, a.boxes, id, token),
    );
  }
  for (const [action, description] of changeNotes) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO change_log (employee_id, action, description, order_id) SELECT ?, ?, ?, ? WHERE ${guard}`,
      ).bind(employee.id, `order_${action}`, description, id, id, token),
    );
  }

  const results = await env.DB.batch(statements);
  if (results[0].meta.changes !== 1) throw staleError();
  return json({ ok: true, version: version + 1, inventory_changes: adjustments.length });
}

// POST /api/orders/share-drafts — { id } shares one of my drafts, no id shares all of them.
// Shared orders show for everyone and count toward promised trees and boxes.
export async function shareDrafts(request, env, employee) {
  requireAny(employee, 'can_manage_orders');
  const body = await readJson(request);
  const one = body.id != null ? wholeNumber(body.id, 'Order') : null;
  const drafts = (
    await env.DB.prepare(
      `SELECT id, customer_name FROM orders WHERE draft_by = ? AND deleted_at IS NULL ${one ? 'AND id = ?' : ''}`,
    ).bind(...(one ? [employee.id, one] : [employee.id])).all()
  ).results;
  if (!drafts.length) return json({ ok: true, shared: 0 });
  const statements = [];
  for (const d of drafts) {
    statements.push(
      env.DB.prepare(
        `UPDATE orders SET draft_by = NULL, version = version + 1, updated_at = ? WHERE id = ? AND draft_by = ?`,
      ).bind(nowIso(), d.id, employee.id),
      env.DB.prepare(
        `INSERT INTO change_log (employee_id, action, description, order_id) VALUES (?, 'order_shared', ?, ?)`,
      ).bind(employee.id, `Draft order for ${d.customer_name} shared with everyone`, d.id),
    );
  }
  await env.DB.batch(statements);
  return json({ ok: true, shared: drafts.length });
}

// POST /api/orders/:id/printed — { printed: true } moves the order to Printed (a draft
// of mine is shared with everyone at the same time); { printed: false } moves it back
// to Not Printed.
export async function tagPrinted(request, env, employee, params) {
  const id = wholeNumber(params.id, 'Order');
  const body = await readJson(request).catch(() => ({}));
  if (body?.printed === false) {
    const before = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND ${VISIBLE}`).bind(id, employee.id).first();
    if (!before) throw new HttpError(404, 'That order was not found.');
    if (before.tag_printed_at) {
      await env.DB.batch([
        env.DB.prepare('UPDATE orders SET tag_printed_at = NULL WHERE id = ?').bind(id),
        env.DB.prepare(`INSERT INTO change_log (employee_id, action, description, order_id) VALUES (?, 'order_shared', ?, ?)`)
          .bind(employee.id, `Moved back to Not Printed; ${before.customer_name} is hidden from everyone but Nancy`, id),
      ]);
    }
    return json({ ok: true, shared: false, tag_printed_at: null });
  }
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND ${VISIBLE}`).bind(id, employee.id).first();
  if (!order) throw new HttpError(404, 'That order was not found.');
  const now = nowIso();
  const share = order.draft_by === employee.id;
  if (share) requireAny(employee, 'can_manage_orders');
  const statements = [
    env.DB.prepare(
      `UPDATE orders SET tag_printed_at = COALESCE(tag_printed_at, ?), draft_by = ${share ? 'NULL' : 'draft_by'}${share ? ', version = version + 1, updated_at = ?' : ''} WHERE id = ?`,
    ).bind(...(share ? [now, now, id] : [now, id])),
  ];
  // Marked Printed: the order now shows for everyone (see LISTED).
  if (share || !order.tag_printed_at) {
    statements.push(env.DB.prepare(
      `INSERT INTO change_log (employee_id, action, description, order_id) VALUES (?, 'order_shared', ?, ?)`,
    ).bind(employee.id, `Marked Printed; ${order.customer_name} shared with everyone`, id));
  }
  await env.DB.batch(statements);
  return json({ ok: true, shared: share, tag_printed_at: order.tag_printed_at || now });
}

// GET /api/delivery-alerts — orders with new delivery notes nobody has marked seen yet.
export async function deliveryAlerts(request, env) {
  const { results } = await env.DB.prepare(
    `SELECT id, order_number, customer_name, delivery_notes, updated_at FROM orders
      WHERE delivery_notes_unseen = 1 AND deleted_at IS NULL AND draft_by IS NULL ORDER BY updated_at DESC`,
  ).all();
  const returns = await env.DB.prepare(
    `SELECT t.*, e.name AS employee_name FROM tote_returns t JOIN employees e ON e.id = t.employee_id
      WHERE t.unseen = 1 ORDER BY t.id DESC`,
  ).all();
  await deleteOldNotes(env);
  const voice = await env.DB.prepare(
    `SELECT n.id, n.seconds, n.created_at, e.name AS employee_name FROM voice_notes n
       JOIN employees e ON e.id = n.employee_id WHERE n.unseen = 1 ORDER BY n.id DESC`,
  ).all();
  return json({ alerts: results, returns: returns.results, voice: voice.results, tree_returns: await unseenReturns(env) });
}

// POST /api/orders/:id/notes-seen — someone who gets delivery alerts has read the notes.
export async function deliveryNotesSeen(request, env, employee, params) {
  if (!employee) throw new HttpError(401, 'Please choose your name first.');
  if (!employee.delivery_alerts && !employee.is_admin) throw new HttpError(403, 'Only people who get delivery note alerts can mark them seen.');
  const id = wholeNumber(params.id, 'Order');
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND delivery_notes_unseen = 1').bind(id).first();
  if (!order) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare('UPDATE orders SET delivery_notes_unseen = 0 WHERE id = ?').bind(id),
    env.DB.prepare(`INSERT INTO change_log (employee_id, action, description, order_id) VALUES (?, 'order_notes_seen', ?, ?)`)
      .bind(employee.id, `Delivery notes for ${order.customer_name} marked seen`, id),
  ]);
  return json({ ok: true });
}

// DELETE /api/orders/:id — only for orders that never took trees from the yard.
export async function deleteOrder(request, env, employee, params) {
  requireAny(employee, 'can_manage_orders');
  const id = wholeNumber(params.id, 'Order');
  const body = await readJson(request);
  const version = wholeNumber(body.version, 'Version');
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND ${VISIBLE}`).bind(id, employee.id).first();
  if (!order) throw new HttpError(404, 'That order was not found.');
  if (order.status !== 'not_packed') {
    throw new HttpError(400, 'Only Not Packed orders can be deleted. Change the status back to Not Packed first.');
  }
  if ((await deliveredLines(env, id)).length) {
    throw new HttpError(400, 'Some of this order was already delivered. Undo the partial delivery first (in Deliveries on this order).');
  }
  const token = crypto.randomUUID();
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE orders SET deleted_at = ?, version = version + 1, edit_token = ?
        WHERE id = ? AND version = ? AND status = 'not_packed' AND deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM inventory_ledger WHERE order_id = ? GROUP BY variety_id, part HAVING SUM(quantity) != 0)`,
    ).bind(nowIso(), token, id, version, id),
    env.DB.prepare(
      `INSERT INTO change_log (employee_id, action, description, order_id)
       SELECT ?, 'order_deleted', ?, ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND edit_token = ?)`,
    ).bind(employee.id, `${order.draft_by ? 'Draft order' : 'Order'} for ${order.customer_name} deleted`, id, id, token),
  ]);
  if (results[0].meta.changes !== 1) throw staleError();
  return json({ ok: true });
}

// For each variety whose custom box trees are leaving the yard, works out how many
// bank boxes have to be opened. chosenSizes: { varietyId: boxSize } picked by the person
// when the variety has bank boxes of more than one size; otherwise the only size in the
// yard is used (or the standard size first, then the largest).
// When custom trees are packed and the yard's opened boxes don't hold enough, a bank
// box gets opened. For a variety with more than one box size in the yard, the person
// packing is asked which box they opened. totes: Map variety_id -> custom trees.
// Returns [{ variety_id, name, color_hex, options: [{ label, mix: { size: boxes } }] }].
export async function boxChoices(env, totes) {
  const out = [];
  for (const [varietyId, treesWanted] of totes) {
    const [trees, boxes, variety] = await env.DB.batch([
      env.DB.prepare('SELECT COALESCE(SUM(quantity), 0) AS n FROM inventory_ledger WHERE variety_id = ?').bind(varietyId),
      env.DB.prepare(
        `SELECT box_size, SUM(boxes) AS n FROM inventory_ledger WHERE variety_id = ? AND boxes IS NOT NULL
          GROUP BY box_size HAVING SUM(boxes) > 0 ORDER BY box_size DESC`,
      ).bind(varietyId),
      env.DB.prepare('SELECT id, name, color_hex FROM varieties WHERE id = ?').bind(varietyId),
    ]);
    const stock = boxes.results.map((b) => ({ box_size: b.box_size, boxes: b.n }));
    if (stock.length < 2 || !variety.results[0]) continue;
    const loose = trees.results[0].n - stock.reduce((s, b) => s + b.boxes * b.box_size, 0);
    const short = treesWanted - Math.max(0, loose);
    if (short <= 0) continue;
    const mixes = stock.map((b) => ({ [b.box_size]: Math.min(b.boxes, Math.ceil(short / b.box_size)) }));
    const best = planBoxes(short, stock);
    if (best.boxes.length > 1) mixes.push(Object.fromEntries(best.boxes.map((b) => [b.box_size, b.boxes])));
    const label = (mix) => Object.entries(mix).sort((x, y) => y[0] - x[0])
      .map(([size, n]) => `${n} box${n === 1 ? '' : 'es'} of ${Number(size).toLocaleString('en-US')}`).join(' and ');
    const seen = new Set();
    const options = [];
    for (const mix of mixes) {
      const l = label(mix);
      if (seen.has(l)) continue;
      seen.add(l);
      options.push({ label: l, mix });
    }
    out.push({ variety_id: varietyId, name: variety.results[0].name, color_hex: variety.results[0].color_hex, short, options });
  }
  return out;
}

// POST /api/orders/:id/box-choices — { lines? } (the order's own lines if left out)
export async function orderBoxChoices(request, env, employee, params) {
  requireAny(employee, 'can_manage_orders');
  const body = await readJson(request).catch(() => ({}));
  const lines = Array.isArray(body.lines)
    ? body.lines
    : (await env.DB.prepare('SELECT * FROM order_lines WHERE order_id = ?').bind(Number(params.id)).all()).results;
  return json({ choices: await boxChoices(env, toteTotals(lines)) });
}

export function toteTotals(lines) {
  const totes = new Map();
  for (const l of lines) {
    const n = Number(l.trees) || 0;
    const v = Number(l.variety_id);
    if (l.kind === 'tote' && v && n > 0) totes.set(v, (totes.get(v) || 0) + n);
  }
  return totes;
}

export async function planBoxOpenings(env, adjustments, chosenSizes, varieties, customer, orderId) {
  const openings = [];
  for (const a of adjustments) {
    if (a.part !== 'tote' || a.quantity >= 0) continue;
    const [trees, boxes, promised] = await env.DB.batch([
      env.DB.prepare('SELECT COALESCE(SUM(quantity), 0) AS n FROM inventory_ledger WHERE variety_id = ?').bind(a.variety_id),
      env.DB.prepare(
        `SELECT box_size, SUM(boxes) AS n FROM inventory_ledger WHERE variety_id = ? AND boxes IS NOT NULL
          GROUP BY box_size HAVING SUM(boxes) > 0`,
      ).bind(a.variety_id),
      env.DB.prepare(
        `SELECT ol.box_size, SUM(ol.boxes) AS n FROM open_order_lines ol JOIN orders o ON o.id = ol.order_id
          WHERE ol.variety_id = ? AND ol.kind = 'bank' AND o.status IN ('not_packed','packed') AND o.deleted_at IS NULL AND o.draft_by IS NULL
          GROUP BY ol.box_size`,
      ).bind(a.variety_id),
    ]);
    const inBoxes = boxes.results.reduce((s, b) => s + b.n * b.box_size, 0);
    let short = -a.quantity - (trees.results[0].n - inBoxes);
    if (short <= 0) continue;
    const variety = varieties.get(a.variety_id);
    const stock = boxes.results.map((b) => ({ box_size: b.box_size, boxes: b.n }));
    const chosen = chosenSizes[a.variety_id];
    let picks = [];
    if (chosen && typeof chosen === 'object') {
      // The exact mix the person confirmed, e.g. { "500": 1, "600": 1 }, limited to what is in the yard.
      for (const b of stock) {
        const n = Math.max(0, Math.min(b.boxes, Math.floor(Number(chosen[b.box_size]) || 0)));
        if (n) picks.push({ box_size: b.box_size, boxes: n });
      }
    } else if (Number(chosen)) {
      // One size was chosen: open that size first, then the standard size, then the largest.
      const order = [...stock].sort((x, y) => {
        const rank = (b) => (b.box_size === Number(chosen) ? 0 : b.box_size === variety.standard_box_size ? 1 : 2);
        return rank(x) - rank(y) || y.box_size - x.box_size;
      });
      let left = short;
      for (const b of order) {
        if (left <= 0) break;
        const n = Math.min(b.boxes, Math.ceil(left / b.box_size));
        left -= n * b.box_size;
        if (n) picks.push({ box_size: b.box_size, boxes: n });
      }
    } else {
      // Best mix of whole boxes, using boxes not promised to bank box orders when possible.
      const held = (size) => promised.results.find((p) => p.box_size === size)?.n || 0;
      const free = stock.map((b) => ({ ...b, boxes: Math.max(0, b.boxes - held(b.box_size)) }));
      const plan = planBoxes(short, free);
      picks = plan.short ? planBoxes(short, stock).boxes : plan.boxes;
    }
    // Whatever is still missing (a mix that was too small) comes from the remaining boxes.
    let left = short - picks.reduce((s, b) => s + b.boxes * b.box_size, 0);
    if (left > 0) {
      const rest = stock.map((b) => ({ ...b, boxes: b.boxes - (picks.find((p) => p.box_size === b.box_size)?.boxes || 0) }));
      for (const b of planBoxes(left, rest).boxes) {
        const p = picks.find((x) => x.box_size === b.box_size);
        if (p) p.boxes += b.boxes;
        else picks.push({ ...b });
      }
    }
    for (const b of picks) {
      openings.push({
        variety_id: a.variety_id,
        box_size: b.box_size,
        boxes: b.boxes,
        description: `Opened ${b.boxes} bank box${b.boxes === 1 ? '' : 'es'} of ${b.box_size} for custom box for ${customer} (order #${orderId})`,
      });
    }
  }
  return openings;
}

function staleError() {
  return new HttpError(409, 'This order was just changed (maybe by someone else, or by a double tap). The latest version is shown now; please check it and try again if needed.');
}

const checkQuery = (env, id) =>
  env.DB.prepare(
    `SELECT c.variety_id, c.trees, c.packed, c.checked_at, e.name AS employee_name FROM order_checks c
       JOIN employees e ON e.id = c.employee_id WHERE c.order_id = ?`,
  ).bind(id);

// POST /api/orders/:id/checks — { variety_id, trees, checked, packed? }: check a custom
// tree line off as packed, or part of it (packed = trees so far), or undo it. Changes neither the status nor inventory.
export async function checkLine(request, env, employee, params) {
  const id = wholeNumber(params.id, 'Order');
  const body = await readJson(request);
  // Packing a variety from Pack Trees' custom orders checks it off for anyone who packs.
  if (body.from_pack) requireAny(employee, 'check_packed', 'can_pack');
  else requireAny(employee, 'check_packed');
  const varietyId = wholeNumber(body.variety_id, 'Variety');
  // Drafts too: people who can see someone's draft can check it off (Tyler, 2026-12-04).
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND ${VIEWABLE}`).bind(id, employee.id, body.from_pack ? 1 : seesDrafts(employee)).first();
  if (!order) throw new HttpError(404, 'That order was not found.');
  if (order.status !== 'not_packed') throw new HttpError(400, 'This order is already packed.');
  if (body.checked) {
    const trees = wholeNumber(body.trees, 'Trees');
    // packed: how many of them are packed so far (left out = all of them).
    let packed = body.packed == null || body.packed === '' ? null : wholeNumber(body.packed, 'Trees packed', { min: 1, max: 1_000_000 });
    if (packed != null && packed >= trees) packed = null;
    await env.DB.prepare(
      `INSERT INTO order_checks (order_id, variety_id, trees, packed, employee_id, checked_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (order_id, variety_id) DO UPDATE SET trees = excluded.trees, packed = excluded.packed, employee_id = excluded.employee_id, checked_at = excluded.checked_at`,
    ).bind(id, varietyId, trees, packed, employee.id, nowIso()).run();
  } else {
    await env.DB.prepare('DELETE FROM order_checks WHERE order_id = ? AND variety_id = ?').bind(id, varietyId).run();
  }
  return json({ checks: (await checkQuery(env, id).all()).results });
}

// POST /api/orders/:id/notified — { notified: true|false }: the "Customer notified order
// ready" checkbox. Doesn't change the status, inventory or the order's version.
export async function customerNotified(request, env, employee, params) {
  requireAny(employee, 'can_manage_orders');
  const id = wholeNumber(params.id, 'Order');
  const body = await readJson(request).catch(() => ({}));
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND ${VISIBLE}`).bind(id, employee.id).first();
  if (!order) throw new HttpError(404, 'That order was not found.');
  const on = !!body.notified;
  if (on !== !!order.customer_notified_at) {
    await env.DB.batch([
      env.DB.prepare('UPDATE orders SET customer_notified_at = ?, customer_notified_by = ? WHERE id = ?').bind(on ? nowIso() : null, on ? employee.id : null, id),
      env.DB.prepare(`INSERT INTO change_log (employee_id, action, description, order_id) VALUES (?, 'order_notified', ?, ?)`)
        .bind(employee.id, on ? `Customer notified order ready (${order.customer_name})` : `Customer notified unchecked (${order.customer_name})`, id),
    ]);
  }
  const row = await env.DB.prepare('SELECT o.customer_notified_at, e.name AS customer_notified_name FROM orders o LEFT JOIN employees e ON e.id = o.customer_notified_by WHERE o.id = ?').bind(id).first();
  return json({ ok: true, ...row });
}

// POST /api/orders/:id/number — { number }: change the order's number (Tyler, 2026-12-09).
// If another order already has that number, the two swap numbers.
export async function setOrderNumber(request, env, employee, params) {
  requireAny(employee, 'adjust_packing');
  const id = wholeNumber(params.id, 'Order');
  const body = await readJson(request).catch(() => ({}));
  const number = wholeNumber(body.number, 'Order number', { max: 999_999 });
  if (number < 1) throw new HttpError(400, 'Order numbers start at 1.');
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND ${VISIBLE}`).bind(id, employee.id).first();
  if (!order) throw new HttpError(404, 'That order was not found.');
  const old = order.order_number ?? order.id;
  if (old === number) return json({ ok: true, order_number: number, swapped: null });
  const other = await env.DB.prepare('SELECT id, customer_name FROM orders WHERE order_number = ? AND deleted_at IS NULL AND id != ?').bind(number, id).first();
  const log = (oid, text) => env.DB.prepare(`INSERT INTO change_log (employee_id, action, description, order_id) VALUES (?, 'order_number', ?, ?)`).bind(employee.id, text, oid);
  const statements = [
    env.DB.prepare('UPDATE orders SET order_number = ? WHERE id = ?').bind(number, id),
    log(id, `Order number changed from #${old} to #${number} (${order.customer_name})${other ? `, swapped with ${other.customer_name}` : ''}`),
  ];
  if (other) {
    statements.push(
      env.DB.prepare('UPDATE orders SET order_number = ? WHERE id = ?').bind(old, other.id),
      log(other.id, `Order number changed from #${number} to #${old} (${other.customer_name}), swapped with ${order.customer_name}`),
    );
  }
  await env.DB.batch(statements);
  return json({ ok: true, order_number: number, swapped: other ? { id: other.id, customer_name: other.customer_name, order_number: old } : null });
}

// POST /api/orders/:id/location — { location: 'loren' | 'obrist' }: where the order's boxes
// are kept (Tyler, 2026-12-10). Doesn't change the status, inventory or the order's version.
export const BOX_LOCATIONS = { loren: 'Loren’s', obrist: 'Obrist' };
export async function setBoxLocation(request, env, employee, params) {
  requireAny(employee, 'can_manage_orders');
  const id = wholeNumber(params.id, 'Order');
  const body = await readJson(request).catch(() => ({}));
  const location = String(body.location || '');
  if (!BOX_LOCATIONS[location]) throw new HttpError(400, 'Choose where the boxes are.');
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND ${VISIBLE}`).bind(id, employee.id).first();
  if (!order) throw new HttpError(404, 'That order was not found.');
  if (order.box_location !== location) {
    await env.DB.batch([
      env.DB.prepare('UPDATE orders SET box_location = ? WHERE id = ?').bind(location, id),
      env.DB.prepare(`INSERT INTO change_log (employee_id, action, description, order_id) VALUES (?, 'order_location', ?, ?)`)
        .bind(employee.id, `Box location changed from ${BOX_LOCATIONS[order.box_location] || order.box_location} to ${BOX_LOCATIONS[location]} (${order.customer_name})`, id),
    ]);
  }
  return json({ ok: true, box_location: location });
}
