// Deleting history (administrators only). Unlike corrections, these really remove
// rows, so the trees they added or removed leave the yard totals too. A short
// note of what was deleted is kept under "Other changes".
import { json, HttpError, readJson } from '../http.js';
import { requireAny } from '../auth.js';
import { wholeNumber } from '../validate.js';

const fmt = (n) => Number(n).toLocaleString('en-US');

function log(env, employee, description, varietyId = null) {
  return env.DB.prepare(
    "INSERT INTO change_log (employee_id, action, description, variety_id) VALUES (?, 'history_deleted', ?, ?)",
  ).bind(employee.id, description, varietyId);
}

// DELETE /api/history/:id — one inventory history row.
// A packing entry is deleted together with any fixes made to it. A manual
// inventory adjustment is deleted on its own. Rows made by orders cannot be
// deleted here: change or delete the order instead, so the two stay in step.
export async function deleteRow(request, env, employee, params) {
  requireAny(employee, 'is_admin');
  const id = wholeNumber(params.id, 'Entry');
  let row = await env.DB.prepare(
    `SELECT l.*, v.name AS variety_name, e.name AS employee_name FROM inventory_ledger l
       JOIN varieties v ON v.id = l.variety_id JOIN employees e ON e.id = l.employee_id WHERE l.id = ?`,
  )
    .bind(id)
    .first();
  if (!row) throw new HttpError(404, 'That entry was already deleted. Please refresh.');

  // A bank box opened for an adjustment goes with that adjustment.
  if (row.kind === 'box_opened' && /:open:\d+$/.test(row.request_id || '')) {
    const parent = await env.DB.prepare(
      `SELECT l.*, v.name AS variety_name, e.name AS employee_name FROM inventory_ledger l
         JOIN varieties v ON v.id = l.variety_id JOIN employees e ON e.id = l.employee_id WHERE l.request_id = ?`,
    ).bind(row.request_id.replace(/:open:\d+$/, '')).first();
    if (parent) row = parent;
  }

  if (row.kind === 'adjustment') {
    const res = await env.DB.batch([
      env.DB.prepare('DELETE FROM inventory_ledger WHERE id = ?').bind(row.id),
      env.DB.prepare("DELETE FROM inventory_ledger WHERE kind = 'box_opened' AND request_id LIKE ? || ':open:%'").bind(row.request_id || '-'),
      log(env, employee, `Deleted ${row.employee_name}'s inventory adjustment (${fmt(row.quantity)} ${row.variety_name} trees): ${row.description}`, row.variety_id),
    ]);
    if (res[0].meta.changes !== 1) throw new HttpError(409, 'That entry was already deleted. Please refresh.');
    return json({ ok: true });
  }

  if (!row.packing_entry_id) {
    throw new HttpError(400, 'This row comes from an order. To undo it, change or delete the order instead.');
  }

  // Find the whole chain: the first entry and every fix made after it.
  const entries = (await env.DB.prepare('SELECT id, corrects_id, employee_id, trees, variety_id FROM packing_entries').all()).results;
  const byId = new Map(entries.map((e) => [e.id, e]));
  let root = byId.get(row.packing_entry_id);
  while (root?.corrects_id && byId.get(root.corrects_id)) root = byId.get(root.corrects_id);
  if (!root) throw new HttpError(404, 'That entry was already deleted. Please refresh.');
  const chain = [root.id];
  for (let next = entries.find((e) => e.corrects_id === root.id); next; next = entries.find((e) => e.corrects_id === next.id)) {
    chain.push(next.id);
  }
  const marks = chain.map(() => '?').join(',');
  const total = await env.DB.prepare(`SELECT COALESCE(SUM(quantity),0) AS trees FROM inventory_ledger WHERE packing_entry_id IN (${marks})`)
    .bind(...chain)
    .first();
  const packer = (await env.DB.prepare('SELECT name FROM employees WHERE id = ?').bind(root.employee_id).first())?.name || 'someone';

  const res = await env.DB.batch([
    env.DB.prepare(`DELETE FROM inventory_ledger WHERE packing_entry_id IN (${marks})`).bind(...chain),
    env.DB.prepare(`DELETE FROM packing_entries WHERE id IN (${marks})`).bind(...chain),
    log(
      env,
      employee,
      `Deleted ${packer}'s packing entry #${root.id}${chain.length > 1 ? ' and its fixes' : ''} (${fmt(total.trees)} ${row.variety_name} trees taken out of the yard total)`,
      root.variety_id,
    ),
  ]);
  if (res[1].meta.changes === 0) throw new HttpError(409, 'That entry was already deleted. Please refresh.');
  return json({ ok: true, trees: total.trees });
}

// POST /api/history/clear — body { scope: 'packing' | 'everything' }.
// packing:    every packing entry and fix (and their history rows). Orders and manual adjustments stay.
// everything: start fresh. Packing, orders, adjustments, and the "Other changes" list are all removed,
//             so every variety goes back to 0 trees. Employees, varieties and settings stay.
export async function clear(request, env, employee) {
  requireAny(employee, 'is_admin');
  const body = await readJson(request);
  if (body.confirm !== 'CLEAR') throw new HttpError(400, 'Type CLEAR to confirm.');
  if (body.scope === 'packing') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM inventory_ledger WHERE packing_entry_id IS NOT NULL'),
      env.DB.prepare('DELETE FROM packing_entries'),
      log(env, employee, 'Cleared all packing history (packing entries and their fixes)'),
    ]);
  } else if (body.scope === 'everything') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM inventory_ledger'),
      env.DB.prepare('DELETE FROM packing_entries'),
      env.DB.prepare('DELETE FROM order_lines'),
      env.DB.prepare('DELETE FROM change_log'),
      env.DB.prepare('DELETE FROM order_return_lines'),
      env.DB.prepare('DELETE FROM order_returns'),
      env.DB.prepare('DELETE FROM order_delivery_lines'),
      env.DB.prepare('DELETE FROM order_deliveries'),
      env.DB.prepare('DELETE FROM tote_returns'),
      env.DB.prepare('DELETE FROM voice_notes'),
      env.DB.prepare('DELETE FROM orders'),
      log(env, employee, 'Cleared all history and orders (started fresh)'),
    ]);
  } else {
    throw new HttpError(400, 'Choose what to clear.');
  }
  return json({ ok: true });
}
