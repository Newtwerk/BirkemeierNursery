// Notes tab (Nancy): voice notes, tote returns and order notes or changes made by
// other people. Anything newer than the last time she opened the tab counts as new.
import { json, nowIso } from '../http.js';

// Order changes and voice notes, not the "marked as seen" housekeeping, and never
// someone else's private draft.
const ROWS = `FROM change_log c
  LEFT JOIN orders o ON o.id = c.order_id
  WHERE (c.action LIKE 'order_%' OR c.action = 'voice_note')
    AND c.action NOT IN ('order_notes_seen', 'order_tote_seen')
    AND (c.employee_id IS NULL OR c.employee_id != ?)
    AND (o.id IS NULL OR o.draft_by IS NULL OR o.draft_by = ?)`;

const seenAt = async (env, employee) =>
  (await env.DB.prepare('SELECT inbox_seen_at FROM employees WHERE id = ?').bind(employee.id).first())?.inbox_seen_at || '';

// GET /api/inbox/count — how many new things (for the banner).
export async function inboxCount(request, env, employee) {
  const seen = await seenAt(env, employee);
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n ${ROWS} AND c.created_at > ?`).bind(employee.id, employee.id, seen).first();
  return json({ new_count: row?.n || 0 });
}

// GET /api/inbox — the last 30 days of changes by others, newest first.
export async function inbox(request, env, employee) {
  const seen = await seenAt(env, employee);
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.created_at, c.action, c.description, c.order_id, o.customer_name, e.name AS employee_name
       ${ROWS.replace('LEFT JOIN orders', 'LEFT JOIN employees e ON e.id = c.employee_id LEFT JOIN orders')}
       AND c.created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')
     ORDER BY c.id DESC LIMIT 200`,
  ).bind(employee.id, employee.id).all();
  return json({ seen_at: seen, changes: results.map((r) => ({ ...r, is_new: r.created_at > seen })) });
}

// POST /api/inbox/seen — the tab was opened; everything up to now is seen.
export async function inboxSeen(request, env, employee) {
  await env.DB.prepare('UPDATE employees SET inbox_seen_at = ? WHERE id = ?').bind(nowIso(), employee.id).run();
  return json({ ok: true });
}
