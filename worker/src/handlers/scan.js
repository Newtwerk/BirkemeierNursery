// The box tag's QR code: a locked screen for one order, with no sign-in. It can only
// move the order forward (Not Packed to Packed or Delivered, Packed to Delivered),
// never back, and shows nothing else. The link holds a long secret code, not the
// order number, so other orders can't be reached by guessing.
import { json, HttpError, readJson } from '../http.js';
import { updateOrder } from './orders.js';

const FORWARD = { not_packed: ['packed', 'delivered'], packed: ['delivered'], delivered: [] };

async function findOrder(env, token) {
  if (!/^[0-9a-f]{32}$/.test(token || '')) throw new HttpError(404, 'This box tag code was not found.');
  const order = await env.DB.prepare('SELECT * FROM orders WHERE scan_token = ? AND deleted_at IS NULL AND draft_by IS NULL').bind(token).first();
  if (!order) throw new HttpError(404, 'This box tag code was not found. The order may have been deleted.');
  return order;
}

async function view(env, order) {
  const { results } = await env.DB.prepare(
    `SELECT l.kind, l.trees, l.boxes, l.box_size, v.name, v.color_hex FROM order_lines l JOIN varieties v ON v.id = l.variety_id
      WHERE l.order_id = ? ORDER BY l.id`,
  ).bind(order.id).all();
  return { id: order.id, customer_name: order.customer_name, status: order.status, lines: results };
}

// GET /api/scan/:token
export async function getScan(request, env, _employee, params) {
  return json({ order: await view(env, await findOrder(env, params.token)) });
}

// POST /api/scan/:token — { status: 'packed' | 'delivered' }
export async function scanStatus(request, env, _employee, params) {
  const order = await findOrder(env, params.token);
  const body = await readJson(request);
  if (!FORWARD[order.status]?.includes(body.status)) {
    throw new HttpError(400, order.status === body.status ? 'It is already marked that way.' : 'From a box tag, an order can only be moved forward.');
  }
  const qr = await env.DB.prepare('SELECT * FROM employees WHERE is_system = 1 ORDER BY id LIMIT 1').first();
  if (!qr) throw new HttpError(500, 'Box tag codes are not set up yet.');
  const inner = new Request('https://internal/', { method: 'PUT', body: JSON.stringify({ version: order.version, status: body.status }) });
  await updateOrder(inner, env, { ...qr, is_admin: 0 }, { id: String(order.id) });
  return json({ ok: true, order: await view(env, await findOrder(env, params.token)) });
}
