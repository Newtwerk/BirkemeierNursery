// Who is making this request, and what are they allowed to do?
//
// Current sign-in method (chosen by Tyler): the employee picks their name, and
// the website sends that employee's id in the X-Employee-Id header. The Worker
// looks the person up and enforces their permissions here, on the server.
//
// LIMITATION: anyone who knows the website address can pick any name. To make
// sign-in secure later, put Cloudflare Access in front of the Worker and change
// only identify() below to look the employee up from the verified Access
// identity instead of the header. Nothing else in the app needs to change.
import { HttpError } from './http.js';

export async function identify(request, env) {
  const id = Number(request.headers.get('X-Employee-Id'));
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(401, 'Please choose your name first.');
  const employee = await env.DB.prepare('SELECT * FROM employees WHERE id = ?').bind(id).first();
  if (!employee || !employee.active) throw new HttpError(401, 'Please choose your name first.');
  return employee;
}

// Throws unless the employee has at least one of the listed permissions.
// Administrators can do everything.
// Permission names: 'can_pack', 'can_manage_orders', 'is_admin'.
export function requireAny(employee, ...permissions) {
  if (employee.is_admin) return;
  if (permissions.some((p) => p !== 'is_admin' && employee[p])) return;
  throw new HttpError(403, "You don't have permission to do that.");
}
