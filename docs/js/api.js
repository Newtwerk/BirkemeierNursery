// Talks to the Cloudflare Worker. Every screen goes through here.
import { API_URL } from './config.js?v=dec4eee60961';
import { session } from './session.js?v=dec4eee60961';

function baseUrl() {
  if (API_URL) return API_URL.replace(/\/$/, '');
  // Running on this computer for testing.
  return `${location.protocol}//${location.hostname}:8787`;
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// Custom totes set by hand (Adjust packing) travel with the order's lines as lines.plan,
// so everything that works out totes from the lines (box tag, Total tote boxes) uses them.
function attachPlan(o) {
  if (!o || !Array.isArray(o.lines)) return;
  let plan = null;
  try { plan = o.tote_plan ? JSON.parse(o.tote_plan) : null; } catch {}
  Object.defineProperty(o.lines, 'plan', { value: plan, writable: true, configurable: true });
}

async function request(method, path, body) {
  const headers = { 'content-type': 'application/json' };
  if (session.employeeId) headers['X-Employee-Id'] = String(session.employeeId);
  if (session.adminToken) headers['X-Admin-Token'] = session.adminToken;
  let res;
  try {
    res = await fetch(baseUrl() + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  } catch {
    throw new ApiError('No connection to the server. Nothing was saved. Check the signal and try again.', 0);
  }
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (res.status === 401 && data.code === 'password' && session.employeeId) {
    // The admin pass ran out or the password was changed: back to the name screen.
    session.signOut();
    window.dispatchEvent(new Event('nursery:signed-out'));
  }
  if (!res.ok) throw new ApiError(data.error || `Server error (${res.status}).`, res.status);
  for (const o of [data.order, ...(Array.isArray(data.orders) ? data.orders : [])]) attachPlan(o);
  return data;
}

export const api = {
  bootstrap: () => request('GET', '/api/bootstrap'),
  scanOrder: (token) => request('GET', `/api/scan/${encodeURIComponent(token)}`),
  scanMark: (token, status, open_box_sizes) => request('POST', `/api/scan/${encodeURIComponent(token)}`, { status, open_box_sizes }),
  login: (employeeId, password) => request('POST', '/api/login', { employee_id: employeeId, password }),
  inventory: () => request('GET', '/api/inventory'),
  adjustInventory: (body) => request('POST', '/api/inventory/adjust', body),
  adjustBoxChoices: (body) => request('POST', '/api/inventory/box-choices', body),
  history: (params = {}) => request('GET', '/api/history?' + new URLSearchParams(params)),
  changes: (params = {}) => request('GET', '/api/changes?' + new URLSearchParams(params)),
  deleteHistory: (id) => request('DELETE', `/api/history/${id}`),
  clearHistory: (scope) => request('POST', '/api/history/clear', { scope, confirm: 'CLEAR' }),

  myPacking: () => request('GET', '/api/packing/mine'),
  customOrders: (varietyId) => request('GET', `/api/packing/custom-orders?variety_id=${varietyId}`),
  recommendedPrint: () => request('GET', '/api/packing/recommended-print'),
  customBoxChoices: (id) => request('POST', `/api/packing/custom-orders/${id}/box-choices`, {}),
  markCustomPacked: (id, version, open_box_sizes) => request('POST', `/api/packing/custom-orders/${id}/packed`, { version, open_box_sizes }),
  lastEntries: () => request('GET', '/api/packing/last'),
  dailyPacking: (params) => request('GET', '/api/packing/daily?' + new URLSearchParams(params)),
  pack: (body) => request('POST', '/api/packing', body),
  correctPacking: (id, body) => request('POST', `/api/packing/${id}/correct`, body),

  orders: ({ unprinted = false } = {}) => request('GET', `/api/orders${unprinted ? '?unprinted=1' : ''}`),
  order: (id) => request('GET', `/api/orders/${id}`),
  createOrder: (body) => request('POST', '/api/orders', body),
  updateOrder: (id, body) => request('PUT', `/api/orders/${id}`, body),
  deleteOrder: (id, body) => request('DELETE', `/api/orders/${id}`, body),
  shareDrafts: (body) => request('POST', '/api/orders/share-drafts', body),
  inbox: () => request('GET', '/api/inbox'),
  inboxCount: () => request('GET', '/api/inbox/count'),
  inboxSeen: (through) => request('POST', '/api/inbox/seen', through ? { through } : {}),
  checkLine: (id, body) => request('POST', `/api/orders/${id}/checks`, body),
  boxChoices: (id, lines) => request('POST', `/api/orders/${id}/box-choices`, lines ? { lines } : {}),
  setOrderNumber: (id, number) => request('POST', `/api/orders/${id}/number`, { number }),
  setBoxLocation: (id, location) => request('POST', `/api/orders/${id}/location`, { location }),
  customerNotified: (id, notified) => request('POST', `/api/orders/${id}/notified`, { notified }),
  tagPrinted: (id, printed = true) => request('POST', `/api/orders/${id}/printed`, { printed }),
  deliveryAlerts: () => request('GET', '/api/delivery-alerts'),
  toteReturns: () => request('GET', '/api/tote-returns'),
  voiceNotes: () => request('GET', '/api/voice-notes'),
  voiceNote: (id) => request('GET', `/api/voice-notes/${id}`),
  createVoiceNote: (body) => request('POST', '/api/voice-notes', body),
  voiceNoteSeen: (id) => request('POST', `/api/voice-notes/${id}/seen`, {}),
  createToteReturn: (body) => request('POST', '/api/tote-returns', body),
  toteReturnSeen: (id) => request('POST', `/api/tote-returns/${id}/seen`, {}),
  createOrderReturn: (id, body) => request('POST', `/api/orders/${id}/returns`, body),
  orderReturnSeen: (id, returnId) => request('POST', `/api/orders/${id}/returns/${returnId}/seen`, {}),
  undoOrderReturn: (id, returnId) => request('POST', `/api/orders/${id}/returns/${returnId}/undo`, {}),
  createOrderDelivery: (id, body) => request('POST', `/api/orders/${id}/deliveries`, body),
  undoOrderDelivery: (id, deliveryId) => request('POST', `/api/orders/${id}/deliveries/${deliveryId}/undo`, {}),
  deliveryNotesSeen: (id) => request('POST', `/api/orders/${id}/notes-seen`, {}),

  setBoxSize: (id, boxSize) => request('PUT', `/api/varieties/${id}/box-size`, { box_size: boxSize }),
  createVariety: (body) => request('POST', '/api/varieties', body),
  updateVariety: (id, body) => request('PUT', `/api/varieties/${id}`, body),
  createEmployee: (body) => request('POST', '/api/employees', body),
  updateEmployee: (id, body) => request('PUT', `/api/employees/${id}`, body),
  updateSettings: (body) => request('PUT', '/api/settings', body),
};
