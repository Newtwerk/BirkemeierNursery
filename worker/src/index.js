// Birkemeier Nursery API (Cloudflare Worker).
// The website on GitHub Pages calls these addresses; all data lives in D1.
import { json, HttpError } from './http.js';
import { identify } from './auth.js';
import * as general from './handlers/general.js';
import * as packing from './handlers/packing.js';
import * as orders from './handlers/orders.js';
import * as totes from './handlers/totes.js';
import * as returns from './handlers/returns.js';
import * as deliveries from './handlers/deliveries.js';
import * as inbox from './handlers/inbox.js';
import * as scan from './handlers/scan.js';
import * as voice from './handlers/voice.js';
import * as admin from './handlers/admin.js';
import * as cleanup from './handlers/cleanup.js';
import * as login from './handlers/login.js';

// [method, path pattern, handler, needs a signed-in employee?]
const routes = [
  ['GET', '/api/bootstrap', general.bootstrap, false],
  ['POST', '/api/login', login.adminLogin, false],
  ['GET', '/api/inventory', general.inventory, true],
  ['POST', '/api/inventory/adjust', general.adjustInventory, true],
  ['POST', '/api/inventory/box-choices', general.adjustBoxChoices, true],
  ['GET', '/api/history', general.history, true],
  ['GET', '/api/changes', general.changeLog, true],
  ['DELETE', '/api/history/:id', cleanup.deleteRow, true],
  ['POST', '/api/history/clear', cleanup.clear, true],

  ['GET', '/api/packing/mine', packing.myEntries, true],
  ['GET', '/api/packing/last', packing.lastEntries, true],
  ['GET', '/api/packing/daily', packing.daily, true],
  ['GET', '/api/packing/custom-orders', packing.customOrders, true],
  ['GET', '/api/packing/recommended-print', packing.recommendedPrint, true],
  ['POST', '/api/packing/custom-orders/:id/packed', packing.markCustomPacked, true],
  ['POST', '/api/packing/custom-orders/:id/box-choices', packing.customBoxChoices, true],
  ['POST', '/api/packing', packing.createEntry, true],
  ['POST', '/api/packing/:id/correct', packing.correctEntry, true],

  ['GET', '/api/orders', orders.listOrders, true],
  ['POST', '/api/orders', orders.createOrder, true],
  ['POST', '/api/orders/share-drafts', orders.shareDrafts, true],
  ['POST', '/api/orders/:id/notes-seen', orders.deliveryNotesSeen, true],
  ['POST', '/api/orders/:id/printed', orders.tagPrinted, true],
  ['POST', '/api/orders/:id/notified', orders.customerNotified, true],
  ['POST', '/api/orders/:id/location', orders.setBoxLocation, true],
  ['POST', '/api/orders/:id/number', orders.setOrderNumber, true],
  ['POST', '/api/orders/:id/box-choices', orders.orderBoxChoices, true],
  ['POST', '/api/orders/:id/checks', orders.checkLine, true],
  ['POST', '/api/orders/:id/returns', returns.createReturn, true],
  ['POST', '/api/orders/:id/returns/:rid/undo', returns.undoReturn, true],
  ['POST', '/api/orders/:id/returns/:rid/seen', returns.returnSeen, true],
  ['POST', '/api/orders/:id/deliveries', deliveries.createDelivery, true],
  ['POST', '/api/orders/:id/deliveries/:did/undo', deliveries.undoDelivery, true],
  ['GET', '/api/delivery-alerts', orders.deliveryAlerts, true],
  ['GET', '/api/inbox', inbox.inbox, true],
  ['GET', '/api/scan/:token', scan.getScan, false],
  ['POST', '/api/scan/:token', scan.scanStatus, false],
  ['GET', '/api/inbox/count', inbox.inboxCount, true],
  ['POST', '/api/inbox/seen', inbox.inboxSeen, true],
  ['GET', '/api/tote-returns', totes.listReturns, true],
  ['POST', '/api/tote-returns', totes.createReturn, true],
  ['POST', '/api/tote-returns/:id/seen', totes.returnSeen, true],
  ['GET', '/api/voice-notes', voice.listNotes, true],
  ['POST', '/api/voice-notes', voice.createNote, true],
  ['GET', '/api/voice-notes/:id', voice.getNote, true],
  ['POST', '/api/voice-notes/:id/seen', voice.noteSeen, true],
  ['GET', '/api/orders/:id', orders.getOrder, true],
  ['PUT', '/api/orders/:id', orders.updateOrder, true],
  ['DELETE', '/api/orders/:id', orders.deleteOrder, true],

  ['PUT', '/api/varieties/:id/box-size', admin.setBoxSize, true],
  ['POST', '/api/varieties', admin.createVariety, true],
  ['PUT', '/api/varieties/:id', admin.updateVariety, true],
  ['POST', '/api/employees', admin.createEmployee, true],
  ['PUT', '/api/employees/:id', admin.updateEmployee, true],
  ['PUT', '/api/settings', admin.updateSettings, true],
].map(([method, path, handler, auth]) => ({
  method,
  regex: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'),
  handler,
  auth,
}));

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const ok = allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return ok
    ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Employee-Id, X-Admin-Token',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      }
    : { Vary: 'Origin' };
}

// Orders not delivered never show a pickup day in the past: once the day has passed it
// moves to today (Pacific time), every day, until the order is delivered or someone
// changes the date. Checked on every request (one small database update).
async function rollPickupDates(env) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  await env.DB.batch([
    // A range that is still going on starts today; one that is over becomes just today.
    env.DB.prepare(
      `UPDATE orders SET pickup_date = ?1, pickup_end = CASE WHEN pickup_end > ?1 THEN pickup_end ELSE NULL END
        WHERE status != 'delivered' AND deleted_at IS NULL AND pickup_date IS NOT NULL AND pickup_date < ?1`,
    ).bind(today),
  ]);
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) {
    try { await rollPickupDates(env); } catch (err) { console.error(err); }
  }
  for (const route of routes) {
    if (route.method !== request.method) continue;
    const match = url.pathname.match(route.regex);
    if (!match) continue;
    const employee = route.auth ? await identify(request, env) : null;
    return route.handler(request, env, employee, match.groups || {});
  }
  throw new HttpError(404, 'Not found.');
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let response;
    try {
      response = await handle(request, env);
    } catch (err) {
      if (err instanceof HttpError) {
        response = json(err.code ? { error: err.message, code: err.code } : { error: err.message }, err.status);
      } else {
        console.error(err);
        response = json({ error: 'Something went wrong on the server. Nothing was saved. Please try again.' }, 500);
      }
    }
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, headers });
  },
};
