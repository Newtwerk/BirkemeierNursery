// Varieties, employees and settings.
import { json, HttpError, readJson, isUniqueViolation, nowIso } from '../http.js';
import { requireAny } from '../auth.js';
import { wholeNumber, text, flag, color } from '../validate.js';

function log(env, employee, action, description, varietyId = null) {
  return env.DB.prepare('INSERT INTO change_log (employee_id, action, description, variety_id) VALUES (?, ?, ?, ?)').bind(
    employee.id,
    action,
    description,
    varietyId,
  );
}

async function findVariety(env, id) {
  const variety = await env.DB.prepare('SELECT * FROM varieties WHERE id = ?').bind(wholeNumber(id, 'Variety')).first();
  if (!variety) throw new HttpError(404, 'That variety was not found.');
  return variety;
}

// PUT /api/varieties/:id/box-size — packers and Tyler.
// Old packing entries and orders keep the box size they were recorded with.
export async function setBoxSize(request, env, employee, params) {
  requireAny(employee, 'can_pack');
  const variety = await findVariety(env, params.id);
  const body = await readJson(request);
  const size = wholeNumber(body.box_size, 'Box size', { max: 10_000 });
  if (size === variety.standard_box_size) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare('UPDATE varieties SET standard_box_size = ?, box_size_changed_at = ? WHERE id = ?').bind(size, nowIso(), variety.id),
    log(env, employee, 'box_size', `${variety.name} standard box size changed from ${variety.standard_box_size} to ${size}`, variety.id),
  ]);
  return json({ ok: true });
}

function readVariety(body) {
  return {
    name: text(body.name, 'Variety name', { required: true, max: 60 }),
    color_name: text(body.color_name, 'Color name', { required: true, max: 30 }),
    color_hex: color(body.color_hex),
    standard_box_size: wholeNumber(body.standard_box_size, 'Box size', { max: 10_000 }),
  };
}

// POST /api/varieties — Tyler only.
export async function createVariety(request, env, employee) {
  requireAny(employee, 'is_admin');
  const v = readVariety(await readJson(request));
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO varieties (name, color_name, color_hex, standard_box_size, sort_order)
         VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM varieties))`,
      ).bind(v.name, v.color_name, v.color_hex, v.standard_box_size),
      log(env, employee, 'variety_added', `Variety ${v.name} added (${v.color_name}, ${v.standard_box_size} per box)`),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(400, 'A variety with that name already exists.');
    throw err;
  }
  return json({ ok: true });
}

// PUT /api/varieties/:id — Tyler only. Setting active to false hides ("removes")
// the variety from new entries while keeping it in old records.
export async function updateVariety(request, env, employee, params) {
  requireAny(employee, 'is_admin');
  const old = await findVariety(env, params.id);
  const body = await readJson(request);
  const v = readVariety(body);
  const active = body.active === undefined ? old.active : flag(body.active);
  const sortOrder = body.sort_order === undefined ? old.sort_order : wholeNumber(body.sort_order, 'Order', { min: 0, max: 1000 });

  const changes = [];
  if (v.name !== old.name) changes.push(`renamed from ${old.name} to ${v.name}`);
  if (v.color_name !== old.color_name || v.color_hex !== old.color_hex) changes.push(`color set to ${v.color_name}`);
  if (v.standard_box_size !== old.standard_box_size) changes.push(`box size ${old.standard_box_size} → ${v.standard_box_size}`);
  if (active !== old.active) changes.push(active ? 'restored' : 'removed from lists');
  if (sortOrder !== old.sort_order) changes.push('list position changed');
  if (!changes.length) return json({ ok: true });

  try {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE varieties SET name = ?, color_name = ?, color_hex = ?, standard_box_size = ?, active = ?, sort_order = ?,
                box_size_changed_at = CASE WHEN standard_box_size != ? THEN ? ELSE box_size_changed_at END
          WHERE id = ?`,
      ).bind(v.name, v.color_name, v.color_hex, v.standard_box_size, active, sortOrder, v.standard_box_size, nowIso(), old.id),
      log(env, employee, 'variety_changed', `Variety ${old.name}: ${changes.join(', ')}`, old.id),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(400, 'A variety with that name already exists.');
    throw err;
  }
  return json({ ok: true });
}

function readEmployee(body) {
  return {
    name: text(body.name, 'Name', { required: true, max: 40 }),
    is_admin: flag(body.is_admin),
    can_pack: flag(body.can_pack),
    can_manage_orders: body.can_manage_orders === undefined ? 1 : flag(body.can_manage_orders),
    active: body.active === undefined ? 1 : flag(body.active),
    delivery_alerts: body.delivery_alerts === undefined ? null : flag(body.delivery_alerts),
    simple_home: body.simple_home === undefined ? null : flag(body.simple_home),
    pickup_banner: body.pickup_banner === undefined ? null : flag(body.pickup_banner),
    drafts_first: body.drafts_first === undefined ? null : flag(body.drafts_first),
    check_packed: body.check_packed === undefined ? null : flag(body.check_packed),
    see_drafts: body.see_drafts === undefined ? null : flag(body.see_drafts),
    adjust_packing: body.adjust_packing === undefined ? null : flag(body.adjust_packing),
  };
}

function describePerms(e) {
  const list = [e.is_admin && 'administrator', e.can_pack && 'packing', e.can_manage_orders && 'orders', e.delivery_alerts && 'delivery note alerts', e.simple_home && 'simple screen'].filter(Boolean);
  return list.length ? list.join(', ') : 'view only';
}

// POST /api/employees — Tyler only.
export async function createEmployee(request, env, employee) {
  requireAny(employee, 'is_admin');
  const e = readEmployee(await readJson(request));
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO employees (name, is_admin, can_pack, can_manage_orders, active, delivery_alerts, simple_home, pickup_banner, drafts_first, check_packed, see_drafts, adjust_packing, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM employees))`,
      ).bind(e.name, e.is_admin, e.can_pack, e.can_manage_orders, e.active, e.delivery_alerts || 0, e.simple_home || 0, e.pickup_banner || 0, e.drafts_first || 0, e.check_packed || 0, e.see_drafts || 0, e.adjust_packing || 0),
      log(env, employee, 'employee_added', `Employee ${e.name} added (${describePerms(e)})`),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(400, 'Someone with that name already exists.');
    throw err;
  }
  return json({ ok: true });
}

// PUT /api/employees/:id — Tyler only. Removing someone sets them inactive; their history stays.
export async function updateEmployee(request, env, employee, params) {
  requireAny(employee, 'is_admin');
  const id = wholeNumber(params.id, 'Employee');
  const old = await env.DB.prepare('SELECT * FROM employees WHERE id = ?').bind(id).first();
  if (!old) throw new HttpError(404, 'That employee was not found.');
  const e = readEmployee(await readJson(request));

  // Never allow the last active administrator to be removed or demoted.
  const statements = [
    env.DB.prepare(
      `UPDATE employees SET name = ?, is_admin = ?, can_pack = ?, can_manage_orders = ?, active = ?,
                            delivery_alerts = COALESCE(?, delivery_alerts), simple_home = COALESCE(?, simple_home), pickup_banner = COALESCE(?, pickup_banner), drafts_first = COALESCE(?, drafts_first), check_packed = COALESCE(?, check_packed), see_drafts = COALESCE(?, see_drafts), adjust_packing = COALESCE(?, adjust_packing)
        WHERE id = ?
          AND ((? = 1 AND ? = 1) OR EXISTS (SELECT 1 FROM employees WHERE id != ? AND is_admin = 1 AND active = 1))`,
    ).bind(e.name, e.is_admin, e.can_pack, e.can_manage_orders, e.active, e.delivery_alerts, e.simple_home, e.pickup_banner, e.drafts_first, e.check_packed, e.see_drafts, e.adjust_packing, id, e.is_admin, e.active, id),
  ];
  let results;
  try {
    results = await env.DB.batch(statements);
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(400, 'Someone with that name already exists.');
    throw err;
  }
  if (results[0].meta.changes !== 1) throw new HttpError(400, 'At least one active administrator is required.');
  const what = e.active ? describePerms(e) : 'removed (cannot sign in)';
  await log(env, employee, 'employee_changed', `Employee ${old.name}${old.name !== e.name ? ` renamed to ${e.name}` : ''}: ${what}`).run();
  return json({ ok: true });
}

// PUT /api/settings — Tyler only.
export async function updateSettings(request, env, employee) {
  requireAny(employee, 'is_admin');
  const body = await readJson(request);
  const siteName = text(body.site_name, 'Website name', { required: true, max: 60 });
  const choices = String(body.box_size_choices || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => wholeNumber(s, 'Box size choice', { max: 10_000 }));
  if (!choices.length || choices.length > 6) throw new HttpError(400, 'Enter between 1 and 6 box sizes, separated by commas.');
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('site_name', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(siteName),
    env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('box_size_choices', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(choices.join(',')),
    log(env, employee, 'settings', `Settings saved: name "${siteName}", box sizes ${choices.join(', ')}`),
  ]);
  return json({ ok: true });
}
