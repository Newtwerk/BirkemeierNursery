// Voice notes for Nancy: short recordings made on a phone, stored in the database
// (small enough that no separate file storage is needed), flagged until marked seen.
import { json, HttpError, readJson, isUniqueViolation } from '../http.js';
import { wholeNumber, requestId } from '../validate.js';

const MAX_BYTES = 1_500_000; // about 3 minutes of phone-quality speech; D1 rows hold up to 2 MB
const MAX_SECONDS = 180;

// Voice notes are kept for 7 days, then deleted to keep the database small. This runs
// whenever voice notes or alerts are looked at or a new note is sent, so no scheduled job
// (or anything to set up) is needed.
export const KEEP_DAYS = 7;
export function deleteOldNotes(env) {
  return env.DB.prepare(`DELETE FROM voice_notes WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${KEEP_DAYS} days')`).run();
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// GET /api/voice-notes — the list, without the sound itself.
export async function listNotes(request, env) {
  await deleteOldNotes(env);
  const { results } = await env.DB.prepare(
    `SELECT n.id, n.employee_id, n.mime, n.seconds, n.created_at, n.unseen, e.name AS employee_name
       FROM voice_notes n JOIN employees e ON e.id = n.employee_id ORDER BY n.id DESC LIMIT 100`,
  ).all();
  return json({ notes: results });
}

// GET /api/voice-notes/:id — the sound, as base64.
export async function getNote(request, env, employee, params) {
  const id = wholeNumber(params.id, 'Voice note');
  const row = await env.DB.prepare('SELECT mime, audio FROM voice_notes WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'That voice note was not found.');
  return json({ mime: row.mime, audio: toBase64(new Uint8Array(row.audio)) });
}

// POST /api/voice-notes { audio (base64), mime, seconds, request_id }
export async function createNote(request, env, employee) {
  if (!employee) throw new HttpError(401, 'Please choose your name first.');
  const body = await readJson(request);
  const rid = requestId(body.request_id);
  const mime = String(body.mime || '');
  if (!/^audio\/[\w.+-]+(;[\w=.,\s-]*)?$/.test(mime) || mime.length > 80) throw new HttpError(400, 'That recording type is not supported.');
  const seconds = wholeNumber(Math.max(1, Math.round(Number(body.seconds) || 0)), 'Length', { max: MAX_SECONDS + 5 });
  const b64 = String(body.audio || '');
  if (!b64 || b64.length > Math.ceil(MAX_BYTES / 3) * 4) throw new HttpError(400, 'That recording is too long. Please keep voice notes under 3 minutes.');
  let bytes;
  try {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    throw new HttpError(400, 'The recording could not be read.');
  }
  await deleteOldNotes(env);
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO voice_notes (employee_id, audio, mime, seconds, request_id) VALUES (?, ?, ?, ?, ?)')
        .bind(employee.id, bytes, mime, seconds, rid),
      env.DB.prepare(`INSERT INTO change_log (employee_id, action, description) VALUES (?, 'voice_note', ?)`)
        .bind(employee.id, `Voice note for Nancy recorded (${seconds} second${seconds === 1 ? '' : 's'})`),
    ]);
  } catch (err) {
    if (!isUniqueViolation(err, 'request_id')) throw err;
  }
  return json({ ok: true });
}

// POST /api/voice-notes/:id/seen
export async function noteSeen(request, env, employee, params) {
  if (!employee) throw new HttpError(401, 'Please choose your name first.');
  if (!employee.delivery_alerts && !employee.is_admin) throw new HttpError(403, 'Only people who get delivery alerts can mark these seen.');
  const id = wholeNumber(params.id, 'Voice note');
  await env.DB.prepare('UPDATE voice_notes SET unseen = 0 WHERE id = ?').bind(id).run();
  return json({ ok: true });
}
