// Small helpers shared by every request handler.

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'The request could not be read.');
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function isUniqueViolation(err, column) {
  const msg = String(err && (err.message || err));
  return msg.includes('UNIQUE constraint failed') && (!column || msg.includes(column));
}
