// Who is making this request, and what are they allowed to do?
//
// Current sign-in method (chosen by Tyler): the employee picks their name, and
// the website sends that employee's id in the X-Employee-Id header. The Worker
// looks the person up and enforces their permissions here, on the server.
//
// Administrators must also enter a password. The password is NOT in this code
// (the code is public): it is a Cloudflare secret named ADMIN_PASSWORD, set in
// the Cloudflare dashboard (see SETUP.md). After a correct password the Worker
// hands out a signed admin pass, good for 30 days, which the website sends in
// the X-Admin-Token header. Changing the password cancels every existing pass.
// If ADMIN_PASSWORD is not set, administrators cannot sign in at all.
//
// LIMITATION: packers and office staff still just pick their name. To make
// that secure later, put Cloudflare Access in front of the Worker and change
// only identify() below.
import { HttpError } from './http.js';

const PASS_DAYS = 30;
const enc = new TextEncoder();

async function sign(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
  return btoa(String.fromCharCode(...mac)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Same-length, constant-time comparison of two strings.
function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function makeAdminPass(env, employeeId) {
  const expires = Date.now() + PASS_DAYS * 24 * 60 * 60 * 1000;
  const body = `${employeeId}.${expires}`;
  return `${body}.${await sign(env.ADMIN_PASSWORD, 'admin-pass:' + body)}`;
}

async function validAdminPass(env, employeeId, token) {
  if (!env.ADMIN_PASSWORD || !token) return false;
  const [id, expires, mac] = token.split('.');
  if (Number(id) !== employeeId || !(Number(expires) > Date.now()) || !mac) return false;
  return same(mac, await sign(env.ADMIN_PASSWORD, `admin-pass:${id}.${expires}`));
}

export async function checkPassword(env, password) {
  if (!env.ADMIN_PASSWORD) return false;
  // Compare signatures rather than the raw strings so timing reveals nothing.
  const [a, b] = await Promise.all([sign(env.ADMIN_PASSWORD, 'pw:' + String(password ?? '')), sign(env.ADMIN_PASSWORD, 'pw:' + env.ADMIN_PASSWORD)]);
  return same(a, b);
}

export async function identify(request, env) {
  const id = Number(request.headers.get('X-Employee-Id'));
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(401, 'Please choose your name first.');
  const employee = await env.DB.prepare('SELECT * FROM employees WHERE id = ?').bind(id).first();
  if (!employee || !employee.active || employee.is_system) throw new HttpError(401, 'Please choose your name first.');
  if (employee.is_admin && !(await validAdminPass(env, employee.id, request.headers.get('X-Admin-Token')))) {
    throw new HttpError(401, 'Please sign in again with your password.', 'password');
  }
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
