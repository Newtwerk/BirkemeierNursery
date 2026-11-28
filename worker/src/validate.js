// Input checks. Every value from the browser goes through one of these before
// it reaches the database, so the website alone can never write bad numbers.
import { HttpError } from './http.js';

export function wholeNumber(value, label, { min = 1, max = 1_000_000 } = {}) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(n) || n < min || n > max) {
    const range = min === 1 ? 'greater than 0' : `between ${min} and ${max}`;
    throw new HttpError(400, `${label} must be a whole number ${range}.`);
  }
  return n;
}

export function text(value, label, { required = false, max = 200 } = {}) {
  const s = value == null ? '' : String(value).trim();
  if (required && !s) throw new HttpError(400, `${label} is required.`);
  if (s.length > max) throw new HttpError(400, `${label} is too long.`);
  return s || null;
}

export function optionalDate(value, label) {
  if (value == null || value === '') return null;
  const s = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) {
    throw new HttpError(400, `${label} must be a valid date.`);
  }
  return s;
}

export function requestId(value) {
  const s = value == null ? '' : String(value);
  if (s.length < 8 || s.length > 100) throw new HttpError(400, 'Missing request id.');
  return s;
}

export function flag(value) {
  return value ? 1 : 0;
}

export function color(value) {
  const s = String(value || '');
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) throw new HttpError(400, 'Color must look like #ff0000.');
  return s.toLowerCase();
}
