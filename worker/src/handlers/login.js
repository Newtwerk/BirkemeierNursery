// Administrator password check. See auth.js for how the password is stored.
import { json, HttpError, readJson } from '../http.js';
import { checkPassword, makeAdminPass } from '../auth.js';
import { wholeNumber } from '../validate.js';

// After this many wrong passwords in a row, admin sign-in pauses for LOCK_MINUTES.
const MAX_TRIES = 8;
const LOCK_MINUTES = 15;
const STATE_KEY = '_admin_login'; // keys starting with _ are never sent to the website

// POST /api/login  { employee_id, password }  →  { admin_token }
export async function adminLogin(request, env) {
  const body = await readJson(request);
  const id = wholeNumber(body.employee_id, 'Employee');
  const employee = await env.DB.prepare('SELECT * FROM employees WHERE id = ? AND active = 1').bind(id).first();
  if (!employee || !employee.is_admin) throw new HttpError(400, 'Only administrators use a password.');
  if (!env.ADMIN_PASSWORD) {
    throw new HttpError(503, 'The administrator password has not been set up in Cloudflare yet (see SETUP.md).');
  }

  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(STATE_KEY).first();
  let state = { fails: 0, until: 0 };
  try {
    if (row) state = { ...state, ...JSON.parse(row.value) };
  } catch {}
  if (state.until > Date.now()) {
    const minutes = Math.ceil((state.until - Date.now()) / 60000);
    throw new HttpError(429, `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }

  const ok = await checkPassword(env, body.password);
  const fails = ok ? 0 : state.fails + 1;
  const next = { fails: fails >= MAX_TRIES ? 0 : fails, until: fails >= MAX_TRIES ? Date.now() + LOCK_MINUTES * 60000 : 0 };
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(STATE_KEY, JSON.stringify(next))
    .run();
  if (!ok) throw new HttpError(401, next.until ? `Wrong password. Admin sign-in is paused for ${LOCK_MINUTES} minutes.` : 'Wrong password.');
  return json({ admin_token: await makeAdminPass(env, employee.id) });
}
