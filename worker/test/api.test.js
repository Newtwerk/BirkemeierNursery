// End-to-end test against a real local Worker and local D1 database.
// Runs `wrangler dev` with a fresh, throwaway database each time.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const persist = mkdtempSync(join(tmpdir(), 'nursery-test-'));
let server;
let ids = {};
let adminToken = null;
// A day n days from today (Pacific), so tests keep working as the calendar moves.
const day = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + n * 864e5));

const wrangler = (args) =>
  execFileSync('npx', ['wrangler', ...args, '--persist-to', persist], { stdio: 'pipe', cwd: new URL('..', import.meta.url) });

before(async () => {
  wrangler(['d1', 'migrations', 'apply', 'birkemeier-nursery', '--local']);
  server = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', persist, '--var', 'ADMIN_PASSWORD:test-pass'], {
    cwd: new URL('..', import.meta.url),
    stdio: 'pipe',
    detached: true,
  });
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${BASE}/api/bootstrap`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  const boot = await (await fetch(`${BASE}/api/bootstrap`)).json();
  for (const e of boot.employees) ids[e.name] = e.id;
  for (const v of boot.varieties) ids[v.name] = v.id;
  const login = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ employee_id: ids.Tyler, password: 'test-pass' }),
  });
  adminToken = (await login.json()).admin_token;
});

after(() => {
  try { process.kill(-server.pid); } catch {}
  rmSync(persist, { recursive: true, force: true });
});

let n = 0;
const rid = () => `test-${Date.now()}-${n++}-${Math.random().toString(36).slice(2)}`;

async function call(who, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(who ? { 'X-Employee-Id': String(ids[who]) } : {}),
      ...(who === 'Tyler' ? { 'X-Admin-Token': adminToken } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

async function yard(name) {
  const { body } = await call('Nancy', 'GET', '/api/inventory');
  return body.inventory.find((r) => r.variety_id === ids[name]);
}

test('Main scenario: pack, order, packed, delivered', async () => {
  // 1-2. Trent packs 4 × 500 McDonald.
  const p = await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.McDonald, box_size: 500, boxes: 4 });
  assert.equal(p.status, 200);
  assert.equal((await yard('McDonald')).in_yard, 2000);

  // 3-4. Nancy creates an order: 200 tote + 2 bank boxes of 500.
  const o = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(),
    customer_name: 'Smith',
    lines: [
      { kind: 'tote', variety_id: ids.McDonald, trees: 200 },
      { kind: 'bank', variety_id: ids.McDonald, boxes: 2 },
    ],
  });
  assert.equal(o.status, 200);
  const orderId = o.body.id;
  let inv = await yard('McDonald');
  assert.equal(inv.in_yard, 2000);
  assert.equal(inv.reserved_bank, 1000);
  assert.equal(inv.totes_to_pack, 200);

  // 5-7. Packed: minus 200, bank boxes still in the yard.
  let r = await call('Nancy', 'PUT', `/api/orders/${orderId}`, { version: 1, status: 'packed' });
  assert.equal(r.status, 200);
  inv = await yard('McDonald');
  assert.equal(inv.in_yard, 1800);
  assert.equal(inv.reserved_bank, 1000);
  assert.equal(inv.totes_to_pack, 0);

  // Same click again with the old version: rejected, no second deduction.
  r = await call('Nancy', 'PUT', `/api/orders/${orderId}`, { version: 1, status: 'packed' });
  assert.equal(r.status, 409);
  assert.equal((await yard('McDonald')).in_yard, 1800);

  // 8-10. Delivered: minus 1,000. Final 800.
  r = await call('Nancy', 'PUT', `/api/orders/${orderId}`, { version: 2, status: 'delivered' });
  assert.equal(r.status, 200);
  inv = await yard('McDonald');
  assert.equal(inv.in_yard, 800);
  assert.equal(inv.reserved_bank, 0);
  // Total packed still counts the delivered and custom box trees.
  assert.equal(inv.total_packed, 2000);

  // 11. History shows the three records.
  const h = await call('Nancy', 'GET', `/api/history?variety_id=${ids.McDonald}`);
  const kinds = h.body.rows.map((x) => [x.kind, x.quantity, x.employee_name]).reverse();
  assert.deepEqual(kinds, [
    ['packed', 2000, 'Trent'],
    ['box_opened', 0, 'Nancy'],
    ['totes_packed', -200, 'Nancy'],
    ['bank_delivered', -1000, 'Nancy'],
  ]);
  assert.equal(h.body.total, 800);
  const descriptions = h.body.rows.map((x) => x.description);
  assert.ok(descriptions.includes('Trees packed into custom box for Smith (order #1)'));
  assert.ok(descriptions.includes('2 bank boxes of 500 delivered to Smith (order #1)'));
});

test('Double-tapped Save on packing counts once', async () => {
  const id = rid();
  const body = { request_id: id, variety_id: ids.York, box_size: 600, boxes: 2 };
  const [a, b] = await Promise.all([call('Loren', 'POST', '/api/packing', body), call('Loren', 'POST', '/api/packing', body)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal((await yard('York')).in_yard, 1200);
});

test('Four packers saving at the same moment are all counted', async () => {
  const before = (await yard('Felix')).in_yard;
  const results = await Promise.all(
    ['Trent', 'Loren', 'Rich', 'Tyler'].map((who) =>
      call(who, 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Felix, box_size: 500, boxes: 1 }),
    ),
  );
  assert.ok(results.every((r) => r.status === 200));
  assert.equal((await yard('Felix')).in_yard, before + 2000);
});

test('Custom quantity packing', async () => {
  const r = await call('Rich', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Theta, custom_trees: 137 });
  assert.equal(r.status, 200);
  assert.equal((await yard('Theta')).in_yard, 137);
});

test('Multiple varieties, tote-only and bank-only orders', async () => {
  for (const [name, boxes] of [['Jefferson', 4], ['Dorris', 4], ['Wepster', 4]]) {
    await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: ids[name], box_size: 500, boxes });
  }
  const multi = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(), customer_name: 'Multi',
    lines: [
      { kind: 'tote', variety_id: ids.Jefferson, trees: 150 },
      { kind: 'tote', variety_id: ids.Dorris, trees: 100 },
      { kind: 'bank', variety_id: ids.Jefferson, boxes: 1 },
      { kind: 'bank', variety_id: ids.Wepster, boxes: 2 },
    ],
  });
  await call('Nancy', 'PUT', `/api/orders/${multi.body.id}`, { version: 1, status: 'packed' });
  assert.equal((await yard('Jefferson')).in_yard, 1850);
  assert.equal((await yard('Dorris')).in_yard, 1900);
  assert.equal((await yard('Wepster')).in_yard, 2000);
  await call('Nancy', 'PUT', `/api/orders/${multi.body.id}`, { version: 2, status: 'delivered' });
  assert.equal((await yard('Jefferson')).in_yard, 1350);
  assert.equal((await yard('Wepster')).in_yard, 1000);

  // Tote-only: Delivered adds no second deduction.
  const totes = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(), customer_name: 'TotesOnly', lines: [{ kind: 'tote', variety_id: ids.Dorris, trees: 100 }],
  });
  await call('Nancy', 'PUT', `/api/orders/${totes.body.id}`, { version: 1, status: 'packed' });
  assert.equal((await yard('Dorris')).in_yard, 1800);
  await call('Nancy', 'PUT', `/api/orders/${totes.body.id}`, { version: 2, status: 'delivered' });
  assert.equal((await yard('Dorris')).in_yard, 1800);

  // Bank-only: Packed changes nothing, Delivered deducts.
  const bank = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(), customer_name: 'BankOnly', lines: [{ kind: 'bank', variety_id: ids.Dorris, boxes: 1 }],
  });
  await call('Nancy', 'PUT', `/api/orders/${bank.body.id}`, { version: 1, status: 'packed' });
  assert.equal((await yard('Dorris')).in_yard, 1800);
  await call('Nancy', 'PUT', `/api/orders/${bank.body.id}`, { version: 2, status: 'delivered' });
  assert.equal((await yard('Dorris')).in_yard, 1300);
});

test('Changing an order after it was packed adjusts inventory with a record', async () => {
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Yamhill, box_size: 500, boxes: 2 });
  const o = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(), customer_name: 'Changer', lines: [{ kind: 'tote', variety_id: ids.Yamhill, trees: 200 }],
  });
  await call('Nancy', 'PUT', `/api/orders/${o.body.id}`, { version: 1, status: 'packed' });
  assert.equal((await yard('Yamhill')).in_yard, 800);
  // Change 200 → 300 totes after packing.
  const r = await call('Nancy', 'PUT', `/api/orders/${o.body.id}`, {
    version: 2, lines: [{ kind: 'tote', variety_id: ids.Yamhill, trees: 300 }],
  });
  assert.equal(r.status, 200);
  assert.equal((await yard('Yamhill')).in_yard, 700);
  // Back to Not Packed returns all 300.
  await call('Nancy', 'PUT', `/api/orders/${o.body.id}`, { version: 3, status: 'not_packed' });
  assert.equal((await yard('Yamhill')).in_yard, 1000);
  const detail = await call('Nancy', 'GET', `/api/orders/${o.body.id}`);
  assert.deepEqual(detail.body.ledger.filter((l) => l.kind !== 'box_opened').map((l) => l.quantity).reverse(), [-200, -100, 300]);
  assert.ok(detail.body.changes.some((c) => c.description.includes('Contents changed')));
  const orderLog = (await call('Tyler', 'GET', '/api/changes?kind=orders')).body.rows;
  assert.ok(orderLog.length > 0 && orderLog.every((c) => c.action.startsWith('order_')));
  assert.ok(orderLog.some((c) => c.action === 'order_created'));
  const otherLog = (await call('Tyler', 'GET', '/api/changes?kind=other')).body.rows;
  assert.ok(otherLog.every((c) => !c.action.startsWith('order_')));
  // Now it can be deleted.
  const del = await call('Nancy', 'DELETE', `/api/orders/${o.body.id}`, { version: 4 });
  assert.equal(del.status, 200);
});

test('Two people changing the same order at once: only one wins', async () => {
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: ids['Polly-O'], box_size: 500, boxes: 2 });
  const o = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(), customer_name: 'Race', lines: [{ kind: 'tote', variety_id: ids['Polly-O'], trees: 100 }],
  });
  const results = await Promise.all([
    call('Nancy', 'PUT', `/api/orders/${o.body.id}`, { version: 1, status: 'packed' }),
    call('Tyler', 'PUT', `/api/orders/${o.body.id}`, { version: 1, status: 'packed' }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await yard('Polly-O')).in_yard, 900);
});

test('Changing standard box size keeps old records', async () => {
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.ETA, box_size: 500, boxes: 3 });
  const r = await call('Trent', 'PUT', `/api/varieties/${ids.ETA}/box-size`, { box_size: 600 });
  assert.equal(r.status, 200);
  assert.equal((await yard('ETA')).in_yard, 1500);
  // A new bank box line uses the new size; the old packing entry is unchanged.
  const o = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(), customer_name: 'Sizes', lines: [{ kind: 'bank', variety_id: ids.ETA, boxes: 1 }],
  });
  const detail = await call('Nancy', 'GET', `/api/orders/${o.body.id}`);
  assert.equal(detail.body.order.lines[0].trees, 600);
  const mine = await call('Trent', 'GET', '/api/packing/mine');
  const eta = mine.body.recent.find((e) => e.variety_id === ids.ETA);
  assert.equal(eta.box_size, 500);
  assert.equal(eta.trees, 1500);
});

test('Correcting a packing entry keeps the original and records the difference', async () => {
  const before = (await yard('McDonald')).in_yard;
  await call('Rich', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.McDonald, box_size: 500, boxes: 5 });
  const mine = await call('Rich', 'GET', '/api/packing/mine');
  const entry = mine.body.recent[0];
  const fix = { request_id: rid(), variety_id: ids.McDonald, box_size: 500, boxes: 4, reason: 'miscounted' };
  const [a, b] = await Promise.all([
    call('Rich', 'POST', `/api/packing/${entry.id}/correct`, fix),
    call('Trent', 'POST', `/api/packing/${entry.id}/correct`, { ...fix, request_id: rid() }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal((await yard('McDonald')).in_yard, before + 2000);
  const h = await call('Rich', 'GET', `/api/history?variety_id=${ids.McDonald}`);
  assert.equal(h.body.rows[0].kind, 'pack_correction');
  assert.equal(h.body.rows[0].quantity, -500);
  assert.equal(h.body.rows[1].quantity, 2500);
});

test('Permissions are enforced by the server', async () => {
  assert.equal((await call('Nancy', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.York, box_size: 500, boxes: 1 })).status, 403);
  // Everyone has Orders permission by default; when it is taken away, orders are refused.
  const trent = { name: 'Trent', is_admin: 0, can_pack: 1 };
  assert.equal((await call('Tyler', 'PUT', `/api/employees/${ids.Trent}`, { ...trent, can_manage_orders: 0 })).status, 200);
  assert.equal((await call('Trent', 'POST', '/api/orders', { request_id: rid(), customer_name: 'X', lines: [] })).status, 403);
  assert.equal((await call('Tyler', 'PUT', `/api/employees/${ids.Trent}`, { ...trent, can_manage_orders: 1 })).status, 200);
  assert.equal((await call('Loren', 'POST', '/api/varieties', { name: 'New', color_name: 'Red', color_hex: '#ff0000', standard_box_size: 500 })).status, 403);
  assert.equal((await call('Nancy', 'PUT', '/api/settings', { site_name: 'x', box_size_choices: '500' })).status, 403);
  assert.equal((await call(null, 'GET', '/api/inventory')).status, 401);
  // Tyler cannot remove the only administrator (himself).
  const r = await call('Tyler', 'PUT', `/api/employees/${ids.Tyler}`, { name: 'Tyler', is_admin: 0, can_pack: 1, can_manage_orders: 1 });
  assert.equal(r.status, 400);
  // Tyler can add a variety.
  const v = await call('Tyler', 'POST', '/api/varieties', { name: 'Newbie', color_name: 'Teal', color_hex: '#14b8a6', standard_box_size: 600 });
  assert.equal(v.status, 200);
});

test('Bank boxes are counted by their real size', async () => {
  const boxesOf = async (name) =>
    Object.fromEntries((await yard(name)).bank_boxes.map((b) => [b.box_size, b.boxes]));
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Theta, box_size: 500, boxes: 3 });
  await call('Trent', 'PUT', `/api/varieties/${ids.Theta}/box-size`, { box_size: 400 });
  await call('Loren', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Theta, box_size: 400, boxes: 2 });
  assert.deepEqual(await boxesOf('Theta'), { 500: 3, 400: 2 });
  const inv = await yard('Theta');
  assert.equal(inv.in_yard, 137 + 1500 + 800); // 137 loose trees from the custom-quantity test

  // Deliver an order with 1 box of 500 and 1 box of 400.
  const o = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(), customer_name: 'Mixed',
    lines: [
      { kind: 'bank', variety_id: ids.Theta, boxes: 1, box_size: 500 },
      { kind: 'bank', variety_id: ids.Theta, boxes: 1, box_size: 400 },
    ],
  });
  let reserved = (await yard('Theta')).reserved_boxes;
  assert.deepEqual(reserved.map((b) => [b.box_size, b.boxes]), [[500, 1], [400, 1]]);
  await call('Nancy', 'PUT', `/api/orders/${o.body.id}`, { version: 1, status: 'delivered' });
  assert.deepEqual(await boxesOf('Theta'), { 500: 2, 400: 1 });
  const h = await call('Nancy', 'GET', `/api/history?order_id=${o.body.id}`);
  assert.deepEqual(h.body.rows.map((r) => r.description).sort(), [
    '1 bank box of 400 delivered to Mixed (order #' + o.body.id + ')',
    '1 bank box of 500 delivered to Mixed (order #' + o.body.id + ')',
  ]);

  // Correct Loren's entry: it was really 2 boxes of 500, not 400.
  const mine = await call('Loren', 'GET', '/api/packing/mine');
  const entry = mine.body.recent.find((e) => e.variety_id === ids.Theta);
  const fix = await call('Loren', 'POST', `/api/packing/${entry.id}/correct`, {
    request_id: rid(), variety_id: ids.Theta, box_size: 500, boxes: 2,
  });
  assert.equal(fix.status, 200);
  assert.deepEqual(await boxesOf('Theta'), { 500: 4, 400: -1 });

  // A recount adjustment in bank boxes.
  const adj = await call('Nancy', 'POST', '/api/inventory/adjust', {
    request_id: rid(), variety_id: ids.Theta, boxes: 1, box_size: 400, reason: 'recount',
  });
  assert.equal(adj.status, 200);
  assert.deepEqual(await boxesOf('Theta'), { 500: 4 });
});

test('Opening bank boxes for custom boxes', async () => {
  const boxesOf = async (name) =>
    Object.fromEntries((await yard(name)).bank_boxes.map((b) => [b.box_size, b.boxes]));
  // Two sizes of Newbie (added by the permissions test) in the yard.
  const v = (await (await fetch(`${BASE}/api/bootstrap`)).json()).varieties.find((x) => x.name === 'Newbie').id;
  ids.Newbie = v;
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 500, boxes: 2 });
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 400, boxes: 2 });
  const order = async (trees) =>
    (await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'C', lines: [{ kind: 'tote', variety_id: v, trees }] })).body.id;

  // 300 trees, person says a 400 box was opened: 100 left in it.
  const a = await order(300);
  await call('Nancy', 'PUT', `/api/orders/${a}`, { version: 1, status: 'packed', open_box_sizes: { [v]: 400 } });
  assert.deepEqual(await boxesOf('Newbie'), { 500: 2, 400: 1 });
  // 50 more: comes out of the opened box, nothing new opened.
  const b = await order(50);
  await call('Nancy', 'PUT', `/api/orders/${b}`, { version: 1, status: 'packed' });
  assert.deepEqual(await boxesOf('Newbie'), { 500: 2, 400: 1 });
  // 100 more: 50 left in the open box, so one more box opens; nothing chosen, so the size
  // that leaves the fewest trees over (400 leaves 350, 500 would leave 450).
  const c = await order(100);
  await call('Nancy', 'PUT', `/api/orders/${c}`, { version: 1, status: 'packed' });
  assert.deepEqual(await boxesOf('Newbie'), { 500: 2 });
  assert.equal((await yard('Newbie')).in_yard, 1800 - 450);
  const h = await call('Nancy', 'GET', `/api/history?order_id=${a}`);
  assert.ok(h.body.rows.some((r) => r.kind === 'box_opened' && r.description.startsWith('Opened 1 bank box of 400')));
  // Moving an order back does not double-count or break box numbers.
  await call('Nancy', 'PUT', `/api/orders/${c}`, { version: 2, status: 'not_packed' });
  assert.equal((await yard('Newbie')).in_yard, 1800 - 350);
  assert.deepEqual(await boxesOf('Newbie'), { 500: 2 });
  // Order c went back to Not Packed, so 450 trees are loose. 1,250 trees needs 800 more:
  // 1 of 500 and 1 of 400 (100 over) beats 2 of 500 (200 over).
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 400, boxes: 1 });
  // (A new order turns full 500s into bank boxes, so these big custom amounts are set
  // in the same step as marking the order Packed.)
  const big = (trees) => [{ kind: 'tote', variety_id: v, trees }];
  const d = await order(100);
  await call('Nancy', 'PUT', `/api/orders/${d}`, { version: 1, status: 'packed', lines: big(1250) });
  assert.deepEqual(await boxesOf('Newbie'), { 500: 1 });
  // A confirmed mix is used exactly, even when another mix would fit better.
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 500, boxes: 1 });
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 400, boxes: 1 });
  const e = await order(100);
  await call('Nancy', 'PUT', `/api/orders/${e}`, { version: 1, status: 'packed', lines: big(900), open_box_sizes: { [v]: { 500: 2 } } });
  assert.deepEqual(await boxesOf('Newbie'), { 400: 1 });
});

test('Administrator password', async () => {
  const post = (body) =>
    fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(adminToken, 'right password gives an admin pass');
  assert.equal((await post({ employee_id: ids.Tyler, password: 'wrong' })).status, 401);
  assert.equal((await post({ employee_id: ids.Trent, password: 'test-pass' })).status, 400);
  // Without a pass, or with a made-up one, Tyler is turned away.
  const as = (token) =>
    fetch(`${BASE}/api/inventory`, { headers: { 'X-Employee-Id': String(ids.Tyler), ...(token ? { 'X-Admin-Token': token } : {}) } });
  const none = await as(null);
  assert.equal(none.status, 401);
  assert.equal((await none.json()).code, 'password');
  const [id, exp] = adminToken.split('.');
  assert.equal((await as(`${id}.${Number(exp) + 1000}.${adminToken.split('.')[2]}`)).status, 401);
  assert.equal((await as(adminToken)).status, 200);
  // Packers are not affected.
  assert.equal((await call('Trent', 'GET', '/api/inventory')).status, 200);
  // The lock-out state is never sent to the website.
  const boot = await (await fetch(`${BASE}/api/bootstrap`)).json();
  assert.ok(!Object.keys(boot.settings).some((k) => k.startsWith('_')));
});

test('Deleting history entries (administrator only)', async () => {
  const before = (await yard('York')).in_yard;
  await call('Loren', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.York, box_size: 500, boxes: 3 });
  const entry = (await call('Loren', 'GET', '/api/packing/mine')).body.recent[0];
  await call('Loren', 'POST', `/api/packing/${entry.id}/correct`, { request_id: rid(), variety_id: ids.York, box_size: 500, boxes: 2 });
  assert.equal((await yard('York')).in_yard, before + 1000);
  const rows = (await call('Tyler', 'GET', `/api/history?variety_id=${ids.York}`)).body.rows;
  const fixRow = rows.find((r) => r.kind === 'pack_correction');
  // Packers and office staff cannot delete.
  assert.equal((await call('Loren', 'DELETE', `/api/history/${fixRow.id}`)).status, 403);
  assert.equal((await call('Nancy', 'DELETE', `/api/history/${fixRow.id}`)).status, 403);
  // Deleting the fix row deletes the whole entry; the trees leave the total.
  const del = await call('Tyler', 'DELETE', `/api/history/${fixRow.id}`);
  assert.equal(del.status, 200);
  assert.equal(del.body.trees, 1000);
  assert.equal((await yard('York')).in_yard, before);
  assert.equal((await call('Tyler', 'DELETE', `/api/history/${fixRow.id}`)).status, 404);
  const changes = (await call('Tyler', 'GET', '/api/changes')).body.rows;
  assert.match(changes[0].description, /Deleted Loren's packing entry #\d+ and its fixes \(1,000 York trees/);
  // A manual adjustment can be deleted.
  await call('Nancy', 'POST', '/api/inventory/adjust', { request_id: rid(), variety_id: ids.York, quantity: -7, reason: 'test' });
  const adj = (await call('Tyler', 'GET', `/api/history?variety_id=${ids.York}`)).body.rows[0];
  assert.equal((await call('Tyler', 'DELETE', `/api/history/${adj.id}`)).status, 200);
  assert.equal((await yard('York')).in_yard, before);
  // Rows from orders cannot be deleted here.
  const orderRow = (await call('Tyler', 'GET', '/api/history')).body.rows.find((r) => r.order_id);
  assert.equal((await call('Tyler', 'DELETE', `/api/history/${orderRow.id}`)).status, 400);
});

test('Last packing entry and last adjustment (identical-entry warning)', async () => {
  await call('Rich', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Dorris, box_size: 500, boxes: 3 });
  let last = (await call('Nancy', 'GET', '/api/packing/last')).body;
  assert.equal(last.packing.variety_id, ids.Dorris);
  assert.equal(last.packing.boxes, 3);
  assert.equal(last.packing.employee_name, 'Rich');
  await call('Tyler', 'POST', '/api/inventory/adjust', { request_id: rid(), variety_id: ids.Dorris, boxes: -1, box_size: 500, reason: 'damaged' });
  last = (await call('Trent', 'GET', '/api/packing/last')).body;
  assert.equal(last.adjustment.boxes, -1);
  assert.equal(last.adjustment.quantity, -500);
  assert.equal(last.adjustment.employee_name, 'Tyler');
});


test('Daily packing totals', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const get = () => call('Nancy', 'GET', `/api/packing/daily?offset=0&day=${today}`);
  const before = (await get()).body;
  const yamToday = (b) => b.days.find((d) => d.day === today && d.variety_id === ids.Yamhill)?.trees || 0;
  const t0 = yamToday(before);
  await call('Loren', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Yamhill, box_size: 500, boxes: 2 });
  const entry = (await call('Loren', 'GET', '/api/packing/mine')).body.recent[0];
  // A fix counts on the original day with the corrected number, not twice.
  await call('Loren', 'POST', `/api/packing/${entry.id}/correct`, { request_id: rid(), variety_id: ids.Yamhill, box_size: 500, boxes: 3 });
  const after = (await get()).body;
  assert.equal(yamToday(after), t0 + 1500);
  assert.ok(after.entries.some((e) => e.variety_id === ids.Yamhill && e.trees === 1500 && e.employee_name === 'Loren'));
  const yam500 = (b) => b.sizes.find((d) => d.day === today && d.variety_id === ids.Yamhill && d.box_size === 500)?.boxes || 0;
  assert.equal(yam500(after), yam500(before) + 3);
  assert.equal((await call('Nancy', 'GET', '/api/packing/daily?offset=0&day=bad')).status, 400);
});

test('Draft orders are private until shared', async () => {
  const before = await yard('Jefferson');
  const lines = [{ kind: 'tote', variety_id: ids.Jefferson, trees: 50 }, { kind: 'bank', variety_id: ids.Jefferson, boxes: 1, box_size: 500 }];
  const a = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'DraftA', lines, draft: true });
  const b = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'DraftB', lines, draft: true });
  const c = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'DraftC', lines, draft: true });
  const names = async (who) => (await call(who, 'GET', '/api/orders')).body.orders.map((o) => o.customer_name);
  // Only Nancy sees them, but Inventory counts them as promised (Tyler, 2026-12-02).
  assert.ok((await names('Nancy')).includes('DraftA'));
  assert.ok(!(await names('Loren')).includes('DraftA'));
  assert.equal((await call('Loren', 'GET', `/api/orders/${a.body.id}`)).status, 404);
  // Tyler and Trent ("See drafts") see them, labeled with whose draft, but can't change them.
  const seen = (await call('Trent', 'GET', '/api/orders')).body.orders.find((o) => o.id === a.body.id);
  assert.equal(seen.draft_by_name, 'Nancy');
  assert.equal(seen.lines.length, 2);
  assert.equal((await call('Tyler', 'GET', `/api/orders/${a.body.id}`)).body.order.draft_by_name, 'Nancy');
  assert.equal((await call('Tyler', 'PUT', `/api/orders/${a.body.id}`, { version: 1, notes: 'x' })).status, 404);
  const hist = (await call('Tyler', 'GET', '/api/changes?kind=orders')).body.rows;
  assert.ok(!hist.some((r) => r.order_id === a.body.id));
  const during = await yard('Jefferson');
  assert.equal(during.reserved_bank, before.reserved_bank + 1500);
  assert.equal(during.totes_to_pack, before.totes_to_pack + 150);
  // Nancy can edit her draft, but not pack it before sharing.
  assert.equal((await call('Nancy', 'PUT', `/api/orders/${a.body.id}`, { version: 1, notes: 'edited' })).status, 200);
  assert.equal((await call('Nancy', 'PUT', `/api/orders/${a.body.id}`, { version: 2, status: 'packed' })).status, 400);
  // Someone else cannot share Nancy's drafts.
  assert.equal((await call('Tyler', 'POST', '/api/orders/share-drafts', {})).body.shared, 0);
  // Share one, then the rest.
  assert.equal((await call('Nancy', 'POST', '/api/orders/share-drafts', { id: a.body.id })).body.shared, 1);
  // Shared orders are listed for everyone once their box tag is marked printed.
  await call('Nancy', 'POST', `/api/orders/${a.body.id}/printed`, { printed: true });
  assert.ok((await names('Loren')).includes('DraftA'));
  assert.ok(!(await names('Loren')).includes('DraftB'));
  assert.equal((await yard('Jefferson')).reserved_bank, before.reserved_bank + 1500);
  assert.equal((await call('Nancy', 'POST', '/api/orders/share-drafts', {})).body.shared, 2);
  await call('Nancy', 'POST', `/api/orders/${c.body.id}/printed`, { printed: true });
  assert.ok((await names('Loren')).includes('DraftC'));
  const shared = (await call('Tyler', 'GET', '/api/changes?kind=orders')).body.rows.filter((r) => r.action === 'order_shared' && [a.body.id, b.body.id, c.body.id].includes(r.order_id));
  // Shared 3 times, and marked Printed twice.
  assert.equal(shared.length, 5);
  // Nancy can delete orders.
  const v = (await call('Nancy', 'GET', `/api/orders/${b.body.id}`)).body.order.version;
  assert.equal((await call('Nancy', 'DELETE', `/api/orders/${b.body.id}`, { version: v })).status, 200);
  assert.equal(c.status, 200);
});

test('Delivery notes are flagged until marked seen', async () => {
  const o = await call('Tyler', 'POST', '/api/orders', { request_id: rid(), customer_name: 'NotesCo', lines: [] });
  const id = o.body.id;
  assert.equal((await call('Tyler', 'PUT', `/api/orders/${id}`, { version: 1, status: 'delivered', delivery_notes: 'Will bring back 2 totes' })).status, 200);
  const boot = await (await fetch(`${BASE}/api/bootstrap`)).json();
  assert.equal(boot.employees.find((e) => e.name === 'Nancy').delivery_alerts, 1);
  let alerts = (await call('Nancy', 'GET', '/api/delivery-alerts')).body.alerts;
  assert.ok(alerts.some((a) => a.id === id && a.delivery_notes === 'Will bring back 2 totes'));
  // Packers without alerts can't clear it; Nancy can.
  assert.equal((await call('Trent', 'POST', `/api/orders/${id}/notes-seen`, {})).status, 403);
  assert.equal((await call('Nancy', 'POST', `/api/orders/${id}/notes-seen`, {})).status, 200);
  alerts = (await call('Nancy', 'GET', '/api/delivery-alerts')).body.alerts;
  assert.ok(!alerts.some((a) => a.id === id));
  // Changing the notes flags them again; the history records both.
  assert.equal((await call('Nancy', 'PUT', `/api/orders/${id}`, { version: 2, delivery_notes: 'Changed: only 1 tote back' })).status, 200);
  alerts = (await call('Nancy', 'GET', '/api/delivery-alerts')).body.alerts;
  assert.ok(alerts.some((a) => a.id === id));
  const hist = (await call('Tyler', 'GET', `/api/changes?order_id=${id}`)).body.rows.map((r) => r.action);
  assert.equal(hist.filter((a) => a === 'order_delivery').length, 2);
  assert.ok(hist.includes('order_notes_seen'));
});

test('Tote returns are recorded and flagged until seen', async () => {
  assert.equal((await call('Trent', 'POST', '/api/tote-returns', { request_id: rid(), customer_name: 'Bob', totes: 0 })).status, 400);
  const req = rid();
  assert.equal((await call('Trent', 'POST', '/api/tote-returns', { request_id: req, customer_name: 'Bob', totes: 3, notes: 'two broken' })).status, 200);
  await call('Trent', 'POST', '/api/tote-returns', { request_id: req, customer_name: 'Bob', totes: 3 }); // double tap
  const list = (await call('Nancy', 'GET', '/api/tote-returns')).body.returns.filter((r) => r.customer_name === 'Bob');
  assert.equal(list.length, 1);
  assert.equal(list[0].employee_name, 'Trent');
  let alerts = (await call('Nancy', 'GET', '/api/delivery-alerts')).body.returns;
  assert.ok(alerts.some((r) => r.id === list[0].id));
  assert.equal((await call('Trent', 'POST', `/api/tote-returns/${list[0].id}/seen`, {})).status, 403);
  assert.equal((await call('Nancy', 'POST', `/api/tote-returns/${list[0].id}/seen`, {})).status, 200);
  alerts = (await call('Nancy', 'GET', '/api/delivery-alerts')).body.returns;
  assert.ok(!alerts.some((r) => r.id === list[0].id));
  // Tote returns are kept in the change log, but not in the order history.
  const hist = (await call('Tyler', 'GET', '/api/changes')).body.rows.map((r) => r.action);
  assert.ok(hist.includes('order_tote_return') && hist.includes('order_tote_seen'));
});

test('Voice notes for Nancy, and Rich gets the simple screen', async () => {
  const boot = await (await fetch(`${BASE}/api/bootstrap`)).json();
  assert.equal(boot.employees.find((e) => e.name === 'Rich').simple_home, 1);
  assert.equal(boot.employees.find((e) => e.name === 'Trent').pickup_banner, 1);
  assert.equal(boot.employees.find((e) => e.name === 'Loren').pickup_banner, 1);
  const sound = Buffer.from('fake-audio-bytes-'.repeat(50)).toString('base64');
  const req = rid();
  assert.equal((await call('Rich', 'POST', '/api/voice-notes', { request_id: req, audio: sound, mime: 'audio/mp4', seconds: 7.4 })).status, 200);
  await call('Rich', 'POST', '/api/voice-notes', { request_id: req, audio: sound, mime: 'audio/mp4', seconds: 7 }); // double tap
  assert.equal((await call('Rich', 'POST', '/api/voice-notes', { request_id: rid(), audio: sound, mime: 'text/html', seconds: 3 })).status, 400);
  const notes = (await call('Nancy', 'GET', '/api/voice-notes')).body.notes;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].seconds, 7);
  assert.equal(notes[0].employee_name, 'Rich');
  const got = (await call('Nancy', 'GET', `/api/voice-notes/${notes[0].id}`)).body;
  assert.equal(got.mime, 'audio/mp4');
  assert.equal(got.audio, sound);
  assert.ok((await call('Nancy', 'GET', '/api/delivery-alerts')).body.voice.some((v) => v.id === notes[0].id));
  assert.equal((await call('Rich', 'POST', `/api/voice-notes/${notes[0].id}/seen`, {})).status, 403);
  assert.equal((await call('Nancy', 'POST', `/api/voice-notes/${notes[0].id}/seen`, {})).status, 200);
  assert.equal((await call('Nancy', 'GET', '/api/delivery-alerts')).body.voice.length, 0);
  // Notes older than 7 days are deleted automatically.
  wrangler(['d1', 'execute', 'birkemeier-nursery', '--local', '--command',
    `UPDATE voice_notes SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-8 days') WHERE id = ${notes[0].id}`]);
  assert.equal((await call('Nancy', 'GET', '/api/voice-notes')).body.notes.length, 0);
});

test('Inventory holds bank boxes only for packed orders', async () => {
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Theta, box_size: 500, boxes: 3 });
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'HeldCo', lines: [{ kind: 'bank', variety_id: ids.Theta, boxes: 2, box_size: 500 }] });
  let t = await yard('Theta');
  assert.equal(t.held_bank, 0);
  assert.deepEqual(t.held_boxes, []);
  assert.equal(t.reserved_bank, 1000);
  await call('Nancy', 'PUT', `/api/orders/${o.body.id}`, { version: 1, status: 'packed' });
  t = await yard('Theta');
  assert.equal(t.held_bank, 1000);
  assert.deepEqual(t.held_boxes, [{ box_size: 500, boxes: 2 }]);
});

test('Custom trees over 500 become bank boxes of 500', async () => {
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'Matt', lines: [
    { kind: 'tote', variety_id: ids.McDonald, trees: 6460 }, { kind: 'tote', variety_id: ids.York, trees: 200 },
    { kind: 'tote', variety_id: ids.Wepster, trees: 1000 }, { kind: 'bank', variety_id: ids.McDonald, boxes: 1, box_size: 500 }] });
  const lines = (await call('Nancy', 'GET', `/api/orders/${o.body.id}`)).body.order.lines;
  const find = (kind, v) => lines.filter((l) => l.kind === kind && l.variety_id === ids[v]);
  assert.deepEqual(find('bank', 'McDonald').map((l) => [l.boxes, l.box_size, l.trees]), [[13, 500, 6500]]);
  assert.deepEqual(find('tote', 'McDonald').map((l) => l.trees), [460]);
  assert.deepEqual(find('tote', 'York').map((l) => l.trees), [200]);
  // Wepster uses bank boxes of 600: 1,000 trees is 1 box of 600 and 400 custom.
  assert.deepEqual(find('bank', 'Wepster').map((l) => [l.boxes, l.box_size]), [[1, 600]]);
  assert.deepEqual(find('tote', 'Wepster').map((l) => l.trees), [400]);
});

test('Clearing history (runs last: it empties the test database)', async () => {
  assert.equal((await call('Nancy', 'POST', '/api/history/clear', { scope: 'everything', confirm: 'CLEAR' })).status, 403);
  assert.equal((await call('Tyler', 'POST', '/api/history/clear', { scope: 'packing', confirm: 'nope' })).status, 400);
  const ordersBefore = (await call('Tyler', 'GET', '/api/orders')).body.orders.length;
  assert.equal((await call('Tyler', 'POST', '/api/history/clear', { scope: 'packing', confirm: 'CLEAR' })).status, 200);
  const h = (await call('Tyler', 'GET', '/api/history')).body.rows;
  assert.ok(h.length > 0 && h.every((r) => !r.packing_entry_id));
  assert.equal((await call('Tyler', 'GET', '/api/orders')).body.orders.length, ordersBefore);
  assert.equal((await call('Tyler', 'POST', '/api/history/clear', { scope: 'everything', confirm: 'CLEAR' })).status, 200);
  assert.equal((await call('Tyler', 'GET', '/api/history')).body.rows.length, 0);
  assert.equal((await call('Tyler', 'GET', '/api/orders')).body.orders.length, 0);
  const inv = (await call('Tyler', 'GET', '/api/inventory')).body.inventory;
  assert.ok(inv.every((r) => r.in_yard === 0 && r.bank_boxes.length === 0));
  assert.equal((await call('Tyler', 'GET', '/api/changes')).body.rows.length, 1);
});

test('Printing the box tag marks it printed and shares the draft', async () => {
  const boot = await (await fetch(`${BASE}/api/bootstrap`)).json();
  assert.equal(boot.employees.find((e) => e.name === 'Nancy').drafts_first, 1);
  assert.equal(boot.employees.find((e) => e.name === 'Tyler').drafts_first, 0);
  const lines = [{ kind: 'tote', variety_id: 1, trees: 30 }];
  const d = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'PrintDraft', lines, draft: true });
  // Others can't see or print it yet.
  assert.equal((await call('Tyler', 'POST', `/api/orders/${d.body.id}/printed`, {})).status, 404);
  const r = await call('Nancy', 'POST', `/api/orders/${d.body.id}/printed`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.shared, true);
  const seen = (await call('Tyler', 'GET', '/api/orders')).body.orders.find((o) => o.id === d.body.id);
  assert.ok(seen && !seen.draft_by && seen.tag_printed_at);
  // Moving back to Not Printed, and printing again.
  assert.equal((await call('Nancy', 'POST', `/api/orders/${d.body.id}/printed`, { printed: false })).body.tag_printed_at, null);
  assert.equal((await call('Nancy', 'GET', '/api/orders')).body.orders.find((o) => o.id === d.body.id).tag_printed_at, null);
  await call('Nancy', 'POST', `/api/orders/${d.body.id}/printed`, {});
  seen.tag_printed_at = (await call('Tyler', 'GET', '/api/orders')).body.orders.find((o) => o.id === d.body.id).tag_printed_at;
  const again = await call('Trent', 'POST', `/api/orders/${d.body.id}/printed`, {});
  assert.equal(again.body.shared, false);
  assert.equal(again.body.tag_printed_at, seen.tag_printed_at);
});

test("Nancy's Notes tab counts new changes by others until she opens it", async () => {
  await call('Nancy', 'POST', '/api/inbox/seen', {});
  assert.equal((await call('Nancy', 'GET', '/api/inbox/count')).body.new_count, 0);
  const lines = [{ kind: 'tote', variety_id: 1, trees: 40 }];
  const o = await call('Trent', 'POST', '/api/orders', { request_id: rid(), customer_name: 'InboxFarm', lines });
  await call('Trent', 'POST', '/api/tote-returns', { request_id: rid(), customer_name: 'InboxFarm', totes: 2 });
  // Her own changes and other people's drafts don't count.
  await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'MineToo', lines });
  await call('Tyler', 'POST', '/api/orders', { request_id: rid(), customer_name: 'TylerDraft', lines, draft: true });
  assert.equal((await call('Nancy', 'GET', '/api/inbox/count')).body.new_count, 2);
  const box = (await call('Nancy', 'GET', '/api/inbox')).body.changes;
  assert.ok(box.some((c) => c.order_id === o.body.id && c.is_new && c.employee_name === 'Trent'));
  assert.ok(!box.some((c) => /TylerDraft|MineToo/.test(c.description)));
  // The banner opens the oldest new one; seeing just that one leaves the other new.
  const { oldest } = (await call('Nancy', 'GET', '/api/inbox/count')).body;
  assert.equal(oldest.order_id, o.body.id);
  await call('Nancy', 'POST', '/api/inbox/seen', { through: oldest.created_at });
  assert.equal((await call('Nancy', 'GET', '/api/inbox/count')).body.new_count, 1);
  await call('Nancy', 'POST', '/api/inbox/seen', {});
  assert.equal((await call('Nancy', 'GET', '/api/inbox/count')).body.new_count, 0);
});

test('Orders without a printed box tag are listed for Nancy, Tyler and Trent', async () => {
  const lines = [{ kind: 'tote', variety_id: 1, trees: 25 }];
  const o = await call('Loren', 'POST', '/api/orders', { request_id: rid(), customer_name: 'UnprintedFarm', lines });
  const listed = async (who) => (await call(who, 'GET', '/api/orders')).body.orders.some((x) => x.id === o.body.id);
  assert.equal(await listed('Rich'), false);
  assert.equal(await listed('Loren'), false);
  assert.equal(await listed('Nancy'), true);
  assert.equal(await listed('Tyler'), true);
  assert.equal(await listed('Trent'), true);
  // The tag's QR code still opens it.
  assert.equal((await call('Loren', 'GET', `/api/orders/${o.body.id}`)).status, 200);
  await call('Nancy', 'POST', `/api/orders/${o.body.id}/printed`, { printed: true });
  assert.equal(await listed('Loren'), true);
  await call('Nancy', 'POST', `/api/orders/${o.body.id}/printed`, { printed: false });
  assert.equal(await listed('Loren'), false);
});

test('Box tag QR codes: no sign-in, forward-only Packed and Delivered', async () => {
  const lines = [{ kind: 'tote', variety_id: 1, trees: 30 }];
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'ScanFarm', lines });
  const token = (await call('Nancy', 'GET', `/api/orders/${o.body.id}`)).body.order.scan_token;
  assert.match(token, /^[0-9a-f]{32}$/);
  const anon = (method, path, body) => fetch(`${BASE}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  // A wrong or made-up code finds nothing.
  assert.equal((await anon('GET', '/api/scan/' + '0'.repeat(32))).status, 404);
  assert.equal((await anon('GET', `/api/scan/${o.body.id}`)).status, 404);
  const seen = await anon('GET', `/api/scan/${token}`);
  assert.equal(seen.body.order.customer_name, 'ScanFarm');
  assert.equal(seen.body.order.status, 'not_packed');
  assert.equal((await anon('POST', `/api/scan/${token}`, { status: 'packed' })).body.order.status, 'packed');
  // Never backwards.
  assert.equal((await anon('POST', `/api/scan/${token}`, { status: 'not_packed' })).status, 400);
  assert.equal((await anon('POST', `/api/scan/${token}`, { status: 'packed' })).status, 400);
  assert.equal((await anon('POST', `/api/scan/${token}`, { status: 'delivered' })).body.order.status, 'delivered');
  assert.equal((await anon('POST', `/api/scan/${token}`, { status: 'packed' })).status, 400);
  // A box tag can never make a delivered order undelivered (Tyler, 2026-12-11).
  assert.equal((await anon('POST', `/api/scan/${token}`, { status: 'not_packed' })).status, 400);
  // History names the QR code, and it can't be used to sign in or seen in the people list.
  const hist = (await call('Tyler', 'GET', '/api/changes?kind=orders')).body.rows.filter((r) => r.order_id === o.body.id);
  assert.ok(hist.some((r) => r.employee_name === 'Box tag QR code'));
  const boot = await (await fetch(`${BASE}/api/bootstrap`)).json();
  assert.ok(!boot.employees.some((e) => e.name === 'Box tag QR code'));
});

test('Bank boxes are locked in once the box tag is printed', async () => {
  const lockedYork = async () => ((await call('Nancy', 'GET', '/api/inventory')).body.inventory.find((r) => r.variety_id === ids.York).locked_boxes);
  const before = (await lockedYork()).find((b) => b.box_size === 400)?.boxes || 0;
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'LockFarm', lines: [{ kind: 'bank', variety_id: ids.York, boxes: 3, box_size: 400 }] });
  assert.equal((await lockedYork()).find((b) => b.box_size === 400)?.boxes || 0, before);
  await call('Nancy', 'POST', `/api/orders/${o.body.id}/printed`, { printed: true });
  assert.equal((await lockedYork()).find((b) => b.box_size === 400)?.boxes || 0, before + 3);
});

test('Packing asks which bank box was opened when the yard has two sizes', async () => {
  await call('Tyler', 'POST', '/api/varieties', { name: 'TwoSize', color_name: 'Gray', color_hex: '#888888', standard_box_size: 500 });
  const v = (await call('Nancy', 'GET', '/api/bootstrap')).body.varieties.find((x) => x.name === 'TwoSize').id;
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 500, boxes: 2 });
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 400, boxes: 2 });
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'OpenFarm', lines: [{ kind: 'tote', variety_id: v, trees: 300 }] });
  const choices = (await call('Nancy', 'POST', `/api/orders/${o.body.id}/box-choices`, {})).body.choices;
  assert.deepEqual(choices.find((c) => c.variety_id === v).options.map((x) => x.label), ['1 box of 500', '1 box of 400']);
  const token = (await call('Nancy', 'GET', `/api/orders/${o.body.id}`)).body.order.scan_token;
  const anon = (method, path, body) => fetch(`${BASE}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal((await anon('GET', `/api/scan/${token}`)).body.order.box_choices.length, 1);
  assert.equal((await anon('POST', `/api/scan/${token}`, { status: 'packed', open_box_sizes: { [v]: { 400: 1 } } })).status, 200);
  const boxes = (await call('Nancy', 'GET', '/api/inventory')).body.inventory.find((r) => r.variety_id === v).bank_boxes;
  assert.deepEqual(boxes.map((b) => [b.box_size, b.boxes]), [[500, 2], [400, 1]]);
});

test('Packing the same variety within 2 minutes joins one group', async () => {
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Dorris, box_size: 500, boxes: 3 });
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Dorris, custom_trees: 346 });
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.York, box_size: 500, boxes: 1 });
  const [york, custom, boxes] = (await call('Trent', 'GET', '/api/packing/mine')).body.everyone;
  assert.equal(custom.group_id, boxes.group_id || boxes.id);
  assert.notEqual(york.group_id || york.id, boxes.group_id || boxes.id);
});

test('Pack Trees lists custom orders that are mostly one variety, and can mark them Packed', async () => {
  const mk = (name, lines, extra = {}) => call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: name, lines, ...extra });
  const t = (v, trees) => ({ kind: 'tote', variety_id: ids[v], trees });
  const late = await mk('CO Late', [t('Yamhill', 400), t('York', 20)], { pickup_date: day(17) });
  const soon = await mk('CO Soon', [t('Yamhill', 350)], { pickup_date: day(2) });
  const printed = await mk('CO Printed', [t('Yamhill', 300), t('York', 50)], { pickup_date: day(27) });
  const draft = await mk('CO Draft', [t('Yamhill', 290)], { draft: true });
  await mk('CO Other', [t('York', 300), t('Yamhill', 100)]);
  // Bags only (240 custom trees or fewer): left off the list.
  await mk('CO Bags', [t('Yamhill', 200), t('York', 40)], { pickup_date: day(1) });
  await call('Nancy', 'POST', `/api/orders/${printed.body.id}/printed`, { printed: true });
  const list = (await call('Trent', 'GET', `/api/packing/custom-orders?variety_id=${ids.Yamhill}`)).body.orders.filter((o) => o.customer_name.startsWith('CO '));
  assert.deepEqual(list.map((o) => o.customer_name), ['CO Printed', 'CO Soon', 'CO Late', 'CO Draft']);
  assert.equal(list.find((o) => o.id === draft.body.id).draft, true);
  const v = list.find((o) => o.id === soon.body.id).version;
  assert.equal((await call('Trent', 'POST', `/api/packing/custom-orders/${soon.body.id}/packed`, { version: v, open_box_sizes: {} })).status, 200);
  assert.equal((await call('Nancy', 'GET', `/api/orders/${soon.body.id}`)).body.order.status, 'packed');
  assert.equal(late.status, 200);
});

test('Undelivered orders with a past pickup day move to today', async () => {
  const pacific = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const today = pacific(new Date());
  const lastWeek = pacific(new Date(Date.now() - 7 * 864e5));
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'LateFarm', lines: [{ kind: 'tote', variety_id: 1, trees: 20 }], pickup_date: lastWeek });
  assert.equal(o.status, 200);
  const got = (await call('Nancy', 'GET', `/api/orders/${o.body.id}`)).body.order;
  assert.equal(got.pickup_date, today);
});

test('Pickup can be a range of days with a note', async () => {
  const lines = [{ kind: 'tote', variety_id: 1, trees: 20 }];
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'RangeFarm', lines, pickup_date: day(7), pickup_end: day(9), pickup_note: 'Call first' });
  let got = (await call('Nancy', 'GET', `/api/orders/${o.body.id}`)).body.order;
  assert.equal(got.pickup_end, day(9));
  assert.equal(got.pickup_note, 'Call first');
  assert.equal((await call('Nancy', 'PUT', `/api/orders/${o.body.id}`, { version: got.version, pickup_date: day(7), pickup_end: day(6) })).status, 400);
  assert.equal((await call('Nancy', 'PUT', `/api/orders/${o.body.id}`, { version: got.version, pickup_date: day(8), pickup_end: null, pickup_note: '' })).status, 200);
  got = (await call('Nancy', 'GET', `/api/orders/${o.body.id}`)).body.order;
  assert.equal(got.pickup_end, null);
  assert.equal(got.pickup_note, null);
});

test('Order history lists created, edited, shared, packed and delivered only', async () => {
  const lines = [{ kind: 'tote', variety_id: 1, trees: 15 }];
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'HistFarm', lines });
  await call('Nancy', 'POST', `/api/orders/${o.body.id}/printed`, { printed: true });
  await call('Trent', 'POST', '/api/tote-returns', { request_id: rid(), customer_name: 'HistFarm', totes: 1 });
  const rows = (await call('Tyler', 'GET', '/api/changes?kind=orders')).body.rows;
  const mine = rows.filter((r) => r.order_id === o.body.id).map((r) => r.action);
  assert.deepEqual(mine.sort(), ['order_created', 'order_shared']);
  assert.ok(!rows.some((r) => ['order_tote_return', 'order_tote_seen', 'order_notes_seen'].includes(r.action)));
});

test('Custom tree lines can be checked off as packed without changing the order', async () => {
  const boot = await (await fetch(`${BASE}/api/bootstrap`)).json();
  assert.equal(boot.employees.find((e) => e.name === 'Loren').check_packed, 1);
  assert.equal(boot.employees.find((e) => e.name === 'Nancy').check_packed, 0);
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'CheckFarm', lines: [{ kind: 'tote', variety_id: 1, trees: 120 }, { kind: 'tote', variety_id: 2, trees: 80 }] });
  const id = o.body.id;
  assert.equal((await call('Nancy', 'POST', `/api/orders/${id}/checks`, { variety_id: 1, trees: 120, checked: true })).status, 403);
  const r = await call('Loren', 'POST', `/api/orders/${id}/checks`, { variety_id: 1, trees: 120, checked: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.checks.length, 1);
  assert.equal(r.body.checks[0].employee_name, 'Loren');
  let got = (await call('Loren', 'GET', `/api/orders/${id}`)).body.order;
  assert.equal(got.status, 'not_packed');
  assert.deepEqual(got.checks.map((c) => [c.variety_id, c.trees]), [[1, 120]]);
  // Unchecking removes it; marking Packed clears the checks.
  await call('Loren', 'POST', `/api/orders/${id}/checks`, { variety_id: 1, checked: false });
  assert.equal((await call('Loren', 'GET', `/api/orders/${id}`)).body.order.checks.length, 0);
  await call('Loren', 'POST', `/api/orders/${id}/checks`, { variety_id: 2, trees: 80, checked: true });
  got = (await call('Loren', 'GET', `/api/orders/${id}`)).body.order;
  assert.equal((await call('Loren', 'PUT', `/api/orders/${id}`, { version: got.version, status: 'packed' })).status, 200);
  got = (await call('Loren', 'GET', `/api/orders/${id}`)).body.order;
  assert.equal(got.checks.length, 0);
  assert.equal((await call('Loren', 'POST', `/api/orders/${id}/checks`, { variety_id: 2, trees: 80, checked: true })).status, 400);
});

test('Removing more loose trees than the opened box has opens the bank box size picked', async () => {
  const boot = await (await fetch(`${BASE}/api/bootstrap`)).json();
  const name = 'LooseTest';
  await call('Tyler', 'POST', '/api/varieties', { name, color_name: 'Gray', color_hex: '#888888', standard_box_size: 500 });
  const vid = (await (await fetch(`${BASE}/api/bootstrap`)).json()).varieties.find((v) => v.name === name).id;
  const add = (boxes, box_size) => call('Tyler', 'POST', '/api/inventory/adjust', { request_id: rid(), variety_id: vid, boxes, box_size, reason: 'count' });
  await add(2, 500);
  await add(2, 400);
  await call('Tyler', 'POST', '/api/inventory/adjust', { request_id: rid(), variety_id: vid, quantity: 30, reason: 'loose' });
  const ch = await call('Tyler', 'POST', '/api/inventory/box-choices', { variety_id: vid, trees: 100 });
  assert.equal(ch.body.choices.length, 1);
  assert.equal(ch.body.choices[0].short, 70);
  const r = await call('Tyler', 'POST', '/api/inventory/adjust', { request_id: rid(), variety_id: vid, quantity: -100, reason: 'damaged', open_box_sizes: { [vid]: { 400: 1 } } });
  assert.equal(r.status, 200);
  const row = (await call('Tyler', 'GET', '/api/inventory')).body.inventory.find((x) => x.variety_id === vid);
  assert.equal(row.in_yard, 2 * 500 + 2 * 400 + 30 - 100);
  const sizes = Object.fromEntries(row.bank_boxes.map((b) => [b.box_size, b.boxes]));
  assert.ok(boot);
  assert.deepEqual(sizes, { 500: 2, 400: 1 });
  // A small removal needs no box and no question.
  assert.equal((await call('Tyler', 'POST', '/api/inventory/box-choices', { variety_id: vid, trees: 100 })).body.choices.length, 0);
});

test('Part of a variety can be checked off as packed', async () => {
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'PartFarm', lines: [{ kind: 'tote', variety_id: 1, trees: 200 }] });
  const id = o.body.id;
  let r = await call('Loren', 'POST', `/api/orders/${id}/checks`, { variety_id: 1, trees: 200, checked: true, packed: 60 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.checks.map((c) => [c.trees, c.packed]), [[200, 60]]);
  r = await call('Loren', 'POST', `/api/orders/${id}/checks`, { variety_id: 1, trees: 200, checked: true, packed: 200 });
  assert.equal(r.body.checks[0].packed, null);
  r = await call('Loren', 'POST', `/api/orders/${id}/checks`, { variety_id: 1, trees: 200, checked: true });
  assert.equal(r.body.checks[0].packed, null);
  assert.equal((await call('Loren', 'GET', `/api/orders/${id}`)).body.order.status, 'not_packed');
});

test('Daily view counts customer orders marked Packed that day', async () => {
  const daily = async () => (await call('Loren', 'GET', '/api/packing/daily?offset=0')).body.packed_orders;
  const today = new Date().toISOString().slice(0, 10);
  const count = async () => (await daily()).find((d) => d.day === today)?.orders || 0;
  const before = await count();
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'CountFarm', lines: [{ kind: 'tote', variety_id: 1, trees: 10 }] });
  const got = (await call('Loren', 'GET', `/api/orders/${o.body.id}`)).body.order;
  await call('Loren', 'PUT', `/api/orders/${o.body.id}`, { version: got.version, status: 'packed' });
  assert.equal(await count(), before + 1);
});

test("Drafts can be checked off by people who can see them", async () => {
  const d = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'DraftCheck', lines: [{ kind: 'tote', variety_id: 1, trees: 120 }], draft: true });
  const r = await call('Trent', 'POST', `/api/orders/${d.body.id}/checks`, { variety_id: 1, trees: 120, checked: true, packed: 60 });
  assert.equal(r.status, 200);
  assert.equal(r.body.checks[0].packed, 60);
  assert.equal((await call('Loren', 'POST', `/api/orders/${d.body.id}/checks`, { variety_id: 1, trees: 120, checked: true })).status, 404);
});

test('Pack Trees custom orders list shows what is checked off', async () => {
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'ProgFarm', lines: [{ kind: 'tote', variety_id: 1, trees: 460 }, { kind: 'tote', variety_id: 2, trees: 100 }] });
  await call('Tyler', 'POST', `/api/orders/${o.body.id}/checks`, { variety_id: 1, trees: 460, checked: true, packed: 200 });
  const list = (await call('Loren', 'GET', '/api/packing/custom-orders?variety_id=1')).body.orders;
  const mine = list.find((x) => x.id === o.body.id);
  assert.deepEqual(mine.checks.map((c) => [c.variety_id, c.trees, c.packed, c.employee_name]), [[1, 460, 200, 'Tyler']]);
});

test('Packing from the custom orders list checks the variety off for any packer', async () => {
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'AutoCheck', lines: [{ kind: 'tote', variety_id: 1, trees: 300 }], draft: true });
  assert.equal((await call('Rich', 'POST', `/api/orders/${o.body.id}/checks`, { variety_id: 1, trees: 300, checked: true })).status, 403);
  const r = await call('Rich', 'POST', `/api/orders/${o.body.id}/checks`, { variety_id: 1, trees: 300, checked: true, packed: 300, from_pack: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.checks[0].packed, null);
});

test('Customer notified order ready can be checked and unchecked', async () => {
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'NotifyFarm', lines: [{ kind: 'tote', variety_id: 1, trees: 30 }] });
  const before = (await call('Tyler', 'GET', `/api/orders/${o.body.id}`)).body.order;
  let r = await call('Tyler', 'POST', `/api/orders/${o.body.id}/notified`, { notified: true });
  assert.equal(r.status, 200);
  assert.ok(r.body.customer_notified_at);
  assert.equal(r.body.customer_notified_name, 'Tyler');
  const after = (await call('Tyler', 'GET', `/api/orders/${o.body.id}`)).body.order;
  assert.equal(after.version, before.version);
  assert.equal(after.status, 'not_packed');
  assert.equal(after.customer_notified_name, 'Tyler');
  r = await call('Tyler', 'POST', `/api/orders/${o.body.id}/notified`, { notified: false });
  assert.equal(r.body.customer_notified_at, null);
});

test('Recommended to print: next 5 unprinted orders for the variety Tyler or Trent last packed in bank boxes', async () => {
  const mk = (name, trees, extra = {}) => call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: name, lines: [{ kind: 'tote', variety_id: ids.Dorris, trees }], ...extra });
  const made = [];
  for (let i = 0; i < 7; i++) made.push(await mk(`RP ${i}`, 300 + i, { pickup_date: day(3 + i) }));
  await mk('RP Bags', 200, { pickup_date: day(1) });
  await call('Nancy', 'POST', `/api/orders/${made[0].body.id}/printed`, { printed: true });
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Dorris, box_size: 500, boxes: 2 });
  // Someone without "See drafts" packing later doesn't change it.
  await call('Loren', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.York, box_size: 500, boxes: 1 });
  // Partly packed and not printed: listed first, whatever the variety.
  await call('Trent', 'POST', `/api/orders/${made[2].body.id}/checks`, { variety_id: ids.Dorris, trees: 302, checked: true, packed: 100 });
  const r = await call('Nancy', 'GET', '/api/packing/recommended-print');
  assert.equal(r.status, 200);
  assert.ok(r.body.started.some((o) => o.id === made[2].body.id));
  assert.ok(!r.body.orders.some((o) => o.id === made[2].body.id));
  assert.equal(r.body.packed.variety_id, ids.Dorris);
  assert.equal(r.body.packed.employee_name, 'Trent');
  const names = r.body.orders.map((o) => o.customer_name).filter((n) => n.startsWith('RP '));
  assert.deepEqual(names, ['RP 1', 'RP 3', 'RP 4', 'RP 5', 'RP 6'].slice(0, names.length));
  assert.ok(r.body.orders.length <= 5 && r.body.orders.every((o) => !o.printed));
});

test('Adjust packing: Tyler and Trent move trees between boxes, totals locked, inventory follows', async () => {
  const v = ids.Felix;
  const sizes = async () => Object.fromEntries((await yard('Felix')).bank_boxes.map((b) => [b.box_size, b.boxes]));
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 500, boxes: 4 });
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 400, boxes: 2 });
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'AdjFarm', lines: [{ kind: 'bank', variety_id: v, boxes: 2, box_size: 500 }, { kind: 'tote', variety_id: v, trees: 300 }] });
  const id = o.body.id;
  const get = async () => (await call('Tyler', 'GET', `/api/orders/${id}`)).body.order;
  let order = await get();
  // Delivered: both bank boxes of 500 leave the yard.
  assert.equal((await call('Tyler', 'PUT', `/api/orders/${id}`, { version: order.version, status: 'delivered' })).status, 200);
  const before = await sizes();
  order = await get();
  // Loren can't; tree totals can't change.
  assert.equal((await call('Loren', 'PUT', `/api/orders/${id}`, { version: order.version, packing: 'manual', lines: order.lines })).status, 403);
  const bad = await call('Trent', 'PUT', `/api/orders/${id}`, { version: order.version, packing: 'manual', lines: [{ kind: 'bank', variety_id: v, boxes: 3, box_size: 500 }] });
  assert.equal(bad.status, 400);
  // One 500 and one 400 instead of two 500s; 400 custom trees in two totes by hand.
  const ok = await call('Trent', 'PUT', `/api/orders/${id}`, {
    version: order.version, packing: 'manual',
    lines: [{ kind: 'bank', variety_id: v, boxes: 1, box_size: 500 }, { kind: 'bank', variety_id: v, boxes: 1, box_size: 400 }, { kind: 'tote', variety_id: v, trees: 400 }],
    tote_plan: { totes: [[{ variety_id: v, trees: 250 }], [{ variety_id: v, trees: 100 }]], bags: [{ variety_id: v, trees: 50 }] },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const after = await sizes();
  assert.equal(after[500] - (before[500] || 0), 1);
  // One 400 goes out as a bank box (another may be opened for the 100 more custom trees).
  assert.ok((after[400] || 0) - (before[400] || 0) <= -1);
  order = await get();
  assert.ok(order.auto_lines);
  assert.equal(JSON.parse(order.tote_plan).totes.length, 2);
  // A plan that doesn't place every custom tree is refused.
  const wrong = await call('Trent', 'PUT', `/api/orders/${id}`, { version: order.version, packing: 'manual', lines: order.lines, tote_plan: { totes: [[{ variety_id: v, trees: 10 }]], bags: [] } });
  assert.equal(wrong.status, 400);
  // Back to automatic puts the original boxes back.
  assert.equal((await call('Tyler', 'PUT', `/api/orders/${id}`, { version: order.version, packing: 'automatic' })).status, 200);
  order = await get();
  assert.equal(order.auto_lines, null);
  assert.equal(order.tote_plan, null);
  assert.equal((await sizes())[500] || 0, before[500] || 0);
  assert.deepEqual(order.lines.filter((l) => l.kind === 'bank').map((l) => [l.boxes, l.box_size]), [[2, 500]]);
});

test('Adjust packing: an edit that changes the trees sets packing back to automatic', async () => {
  const v = ids.York;
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'AdjEdit', lines: [{ kind: 'tote', variety_id: v, trees: 300 }] });
  const id = o.body.id;
  let order = (await call('Tyler', 'GET', `/api/orders/${id}`)).body.order;
  assert.equal((await call('Tyler', 'PUT', `/api/orders/${id}`, { version: order.version, packing: 'manual', lines: order.lines, tote_plan: { totes: [[{ variety_id: v, trees: 200 }]], bags: [{ variety_id: v, trees: 100 }] } })).status, 200);
  order = (await call('Tyler', 'GET', `/api/orders/${id}`)).body.order;
  // Same trees: kept.
  assert.equal((await call('Nancy', 'PUT', `/api/orders/${id}`, { version: order.version, notes: 'hi', lines: [{ kind: 'tote', variety_id: v, trees: 300 }] })).status, 200);
  order = (await call('Tyler', 'GET', `/api/orders/${id}`)).body.order;
  assert.ok(order.tote_plan);
  // More trees: back to automatic.
  assert.equal((await call('Nancy', 'PUT', `/api/orders/${id}`, { version: order.version, lines: [{ kind: 'tote', variety_id: v, trees: 350 }] })).status, 200);
  order = (await call('Tyler', 'GET', `/api/orders/${id}`)).body.order;
  assert.equal(order.tote_plan, null);
  assert.equal(order.auto_lines, null);
});

test('Box tag QR codes and status changes never add trees to inventory', async () => {
  const v = ids.Theta;
  await call('Tyler', 'POST', '/api/packing', { request_id: rid(), variety_id: v, box_size: 500, boxes: 2 });
  const before = (await yard('Theta')).in_yard;
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'StraightDel', lines: [{ kind: 'tote', variety_id: v, trees: 300 }] });
  await call('Nancy', 'POST', `/api/orders/${o.body.id}/printed`, { printed: true });
  const order = (await call('Tyler', 'GET', `/api/orders/${o.body.id}`)).body.order;
  const r = await call('Tyler', 'PUT', `/api/orders/${o.body.id}`, { version: order.version, status: 'delivered' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // Not Packed straight to Delivered: the 300 custom trees leave the yard; nothing is added.
  assert.equal((await yard('Theta')).in_yard, before - 300);
  const mine = (await call('Tyler', 'GET', '/api/packing/mine')).body.everyone;
  assert.ok(!mine.some((e) => e.variety_id === v && e.trees === 300));
});

test('Order numbers can be changed; taking a used number swaps the two', async () => {
  const a = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'NumA', lines: [{ kind: 'tote', variety_id: ids.York, trees: 50 }] });
  const b = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'NumB', lines: [{ kind: 'tote', variety_id: ids.York, trees: 50 }] });
  const get = async (id) => (await call('Tyler', 'GET', `/api/orders/${id}`)).body.order;
  const na = (await get(a.body.id)).order_number;
  const nb = (await get(b.body.id)).order_number;
  assert.equal(nb, na + 1);
  assert.equal((await call('Loren', 'POST', `/api/orders/${a.body.id}/number`, { number: 5000 })).status, 403);
  const r = await call('Trent', 'POST', `/api/orders/${a.body.id}/number`, { number: nb });
  assert.equal(r.status, 200);
  assert.equal(r.body.swapped.customer_name, 'NumB');
  assert.equal((await get(a.body.id)).order_number, nb);
  assert.equal((await get(b.body.id)).order_number, na);
  assert.equal((await call('Trent', 'POST', `/api/orders/${a.body.id}/number`, { number: 9000 })).body.swapped, null);
  const c = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'NumC', lines: [{ kind: 'tote', variety_id: ids.York, trees: 50 }] });
  assert.equal((await get(c.body.id)).order_number, 9001);
});

test('Box location: Loren’s by default, can be set to Obrist', async () => {
  const o = await call('Nancy', 'POST', '/api/orders', { request_id: rid(), customer_name: 'LocFarm', lines: [{ kind: 'tote', variety_id: ids.York, trees: 50 }] });
  assert.equal((await call('Tyler', 'GET', `/api/orders/${o.body.id}`)).body.order.box_location, 'loren');
  assert.equal((await call('Nancy', 'POST', `/api/orders/${o.body.id}/location`, { location: 'mars' })).status, 400);
  assert.equal((await call('Nancy', 'POST', `/api/orders/${o.body.id}/location`, { location: 'obrist' })).body.box_location, 'obrist');
  assert.equal((await call('Tyler', 'GET', `/api/orders/${o.body.id}`)).body.order.box_location, 'obrist');
});

test('Returns on a delivered order: extra lines, trees back in the yard, not counted again, tote ticket', async () => {
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Jefferson, custom_trees: 400 });
  await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.Yamhill, custom_trees: 400 });
  const o = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(), customer_name: 'Returner',
    lines: [{ kind: 'tote', variety_id: ids.Jefferson, trees: 300 }, { kind: 'tote', variety_id: ids.Yamhill, trees: 300 }],
  });
  const id = o.body.id;
  const startJ = await yard('Jefferson');
  // Not delivered yet: no returns.
  let r = await call('Nancy', 'POST', `/api/orders/${id}/returns`, { request_id: rid(), lines: [{ variety_id: ids.Jefferson, trees: 10 }] });
  assert.equal(r.status, 400);
  await call('Nancy', 'PUT', `/api/orders/${id}`, { version: 1, status: 'delivered' });
  const deliveredJ = await yard('Jefferson');
  assert.equal(deliveredJ.in_yard, startJ.in_yard - 300);

  // Too many trees back is refused.
  r = await call('Nancy', 'POST', `/api/orders/${id}/returns`, { request_id: rid(), lines: [{ variety_id: ids.Jefferson, trees: 301 }] });
  assert.equal(r.status, 400);

  const req = rid();
  const body = { request_id: req, lines: [{ variety_id: ids.Jefferson, trees: 125 }, { variety_id: ids.Yamhill, trees: 125 }], totes: 2, notes: 'too many' };
  const [a, b] = await Promise.all([call('Nancy', 'POST', `/api/orders/${id}/returns`, body), call('Nancy', 'POST', `/api/orders/${id}/returns`, body)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const afterJ = await yard('Jefferson');
  assert.equal(afterJ.in_yard, deliveredJ.in_yard + 125);
  assert.equal(afterJ.total_packed, deliveredJ.total_packed, 'returned trees are not counted again');

  // The order keeps its lines and gets the return as extra lines.
  const g = await call('Nancy', 'GET', `/api/orders/${id}`);
  assert.deepEqual(g.body.order.lines.map((l) => l.trees).sort(), [300, 300]);
  assert.equal(g.body.order.returns.length, 1);
  assert.equal(g.body.order.returns[0].lines.length, 2);
  assert.ok(g.body.order.returns[0].tote_return_id);
  assert.ok(g.body.ledger.some((l) => l.kind === 'order_return' && l.quantity === 125));

  // A tote return ticket linked to the order.
  const t = await call('Nancy', 'GET', '/api/tote-returns');
  const ticket = t.body.returns.find((x) => x.order_id === id);
  assert.equal(ticket.totes, 2);
  assert.equal(ticket.unseen, 1);

  // Red for Nancy until she marks it seen.
  let alerts = await call('Nancy', 'GET', '/api/delivery-alerts');
  assert.equal(alerts.body.tree_returns.filter((x) => x.order_id === id).length, 1);
  assert.ok((await call('Nancy', 'GET', '/api/inbox/count')).body.tree_returns >= 1);
  r = await call('Loren', 'POST', `/api/orders/${id}/returns/${g.body.order.returns[0].id}/seen`, {});
  assert.equal(r.status, 403);
  r = await call('Nancy', 'POST', `/api/orders/${id}/returns/${g.body.order.returns[0].id}/seen`, {});
  assert.equal(r.status, 200);
  alerts = await call('Nancy', 'GET', '/api/delivery-alerts');
  assert.equal(alerts.body.tree_returns.filter((x) => x.order_id === id).length, 0);

  // The list shows what came back.
  const list = await call('Nancy', 'GET', '/api/orders');
  assert.equal(list.body.orders.find((x) => x.id === id).returned.length, 2);

  // Can't leave Delivered while a return stands.
  r = await call('Nancy', 'PUT', `/api/orders/${id}`, { version: g.body.order.version, status: 'packed' });
  assert.equal(r.status, 400);

  // Only 175 more Jefferson can come back.
  r = await call('Nancy', 'POST', `/api/orders/${id}/returns`, { request_id: rid(), lines: [{ variety_id: ids.Jefferson, trees: 176 }] });
  assert.equal(r.status, 400);

  // Someone else can't undo it; Nancy can. Trees leave again, ticket goes, history keeps both rows.
  r = await call('Loren', 'POST', `/api/orders/${id}/returns/${g.body.order.returns[0].id}/undo`, {});
  assert.equal(r.status, 403);
  r = await call('Nancy', 'POST', `/api/orders/${id}/returns/${g.body.order.returns[0].id}/undo`, {});
  assert.equal(r.status, 200);
  await call('Nancy', 'POST', `/api/orders/${id}/returns/${g.body.order.returns[0].id}/undo`, {});
  assert.equal((await yard('Jefferson')).in_yard, deliveredJ.in_yard);
  const t2 = await call('Nancy', 'GET', '/api/tote-returns');
  assert.ok(!t2.body.returns.some((x) => x.order_id === id));
  const g2 = await call('Nancy', 'GET', `/api/orders/${id}`);
  assert.equal(g2.body.ledger.filter((l) => l.kind === 'order_return').length, 4);
  assert.ok(g2.body.order.returns[0].undone_at);
});

test('Partially delivered: bank boxes leave the yard, the rest stays promised', async () => {
  const pk = await call('Trent', 'POST', '/api/packing', { request_id: rid(), variety_id: ids.York, box_size: 500, boxes: 4 });
  assert.equal(pk.status, 200);
  const start = await yard('York');
  const o = await call('Nancy', 'POST', '/api/orders', {
    request_id: rid(),
    customer_name: 'Partial Pat',
    lines: [{ kind: 'bank', variety_id: ids.York, boxes: 3, box_size: 500 }, { kind: 'tote', variety_id: ids.York, trees: 300 }],
  });
  const id = o.body.id;
  const get = async () => (await call('Nancy', 'GET', `/api/orders/${id}`)).body.order;
  let order = await get();
  // Custom trees can't be partly delivered before the order is Packed.
  let r = await call('Nancy', 'POST', `/api/orders/${id}/deliveries`, { request_id: rid(), version: order.version, lines: [{ kind: 'tote', variety_id: ids.York, trees: 100 }] });
  assert.equal(r.status, 400);
  // 2 of the 3 bank boxes go out on a Not Packed order: they leave the yard now.
  const req = rid();
  r = await call('Nancy', 'POST', `/api/orders/${id}/deliveries`, { request_id: req, version: order.version, notes: 'rest Friday', lines: [{ kind: 'bank', variety_id: ids.York, box_size: 500, boxes: 2 }] });
  assert.equal(r.status, 200);
  await call('Nancy', 'POST', `/api/orders/${id}/deliveries`, { request_id: req, version: order.version, lines: [{ kind: 'bank', variety_id: ids.York, box_size: 500, boxes: 2 }] }); // double tap
  let inv = await yard('York');
  assert.equal(inv.in_yard, start.in_yard - 1000);
  assert.equal(inv.reserved_bank, start.reserved_bank + 500);
  order = await get();
  assert.equal(order.status, 'not_packed');
  assert.equal(order.deliveries.length, 1);
  assert.deepEqual(order.delivered.map((d) => [d.kind, d.boxes, d.trees]), [['bank', 2, 1000]]);
  // Too many: only 1 box left.
  r = await call('Nancy', 'POST', `/api/orders/${id}/deliveries`, { request_id: rid(), version: order.version, lines: [{ kind: 'bank', variety_id: ids.York, box_size: 500, boxes: 2 }] });
  assert.equal(r.status, 400);
  // The order can't drop below what went out.
  r = await call('Nancy', 'PUT', `/api/orders/${id}`, { version: order.version, lines: [{ kind: 'bank', variety_id: ids.York, boxes: 1, box_size: 500 }, { kind: 'tote', variety_id: ids.York, trees: 300 }] });
  assert.equal(r.status, 400);
  // Packed: custom trees leave; bank boxes already delivered stay out.
  r = await call('Nancy', 'PUT', `/api/orders/${id}`, { version: order.version, status: 'packed' });
  assert.equal(r.status, 200);
  inv = await yard('York');
  assert.equal(inv.in_yard, start.in_yard - 1300);
  order = await get();
  // Some custom trees go out now: no change in the yard (they left at Packed).
  r = await call('Nancy', 'POST', `/api/orders/${id}/deliveries`, { request_id: rid(), version: order.version, lines: [{ kind: 'tote', variety_id: ids.York, trees: 100 }] });
  assert.equal(r.status, 200);
  assert.equal((await yard('York')).in_yard, start.in_yard - 1300);
  order = await get();
  // Everything left at once is a full delivery, not a partial one.
  r = await call('Nancy', 'POST', `/api/orders/${id}/deliveries`, { request_id: rid(), version: order.version, lines: [{ kind: 'bank', variety_id: ids.York, box_size: 500, boxes: 1 }, { kind: 'tote', variety_id: ids.York, trees: 200 }] });
  assert.equal(r.status, 400);
  // Can't delete an order that went out in part (after moving back to Not Packed).
  r = await call('Nancy', 'PUT', `/api/orders/${id}`, { version: order.version, status: 'not_packed' });
  assert.equal(r.status, 200);
  inv = await yard('York');
  assert.equal(inv.in_yard, start.in_yard - 1000 - 100); // the 100 custom delivered stay out
  order = await get();
  assert.equal((await call('Nancy', 'DELETE', `/api/orders/${id}`, { version: order.version })).status, 400);
  // Undo the bank box delivery (Nancy entered it): the 2 boxes come back.
  const bankDelivery = order.deliveries.find((d) => d.lines[0].kind === 'bank');
  assert.equal((await call('Rich', 'POST', `/api/orders/${id}/deliveries/${bankDelivery.id}/undo`, {})).status, 403);
  r = await call('Nancy', 'POST', `/api/orders/${id}/deliveries/${bankDelivery.id}/undo`, {});
  assert.equal(r.status, 200);
  inv = await yard('York');
  assert.equal(inv.in_yard, start.in_yard - 100);
  assert.equal(inv.reserved_bank, start.reserved_bank + 1500);
  // Delivered: the rest goes out, nothing twice.
  order = await get();
  r = await call('Nancy', 'PUT', `/api/orders/${id}`, { version: order.version, status: 'delivered' });
  assert.equal(r.status, 200);
  inv = await yard('York');
  assert.equal(inv.in_yard, start.in_yard - 1800);
  assert.equal(inv.reserved_bank, start.reserved_bank);
  const listed = (await call('Nancy', 'GET', '/api/orders')).body.orders.find((x) => x.id === id);
  assert.deepEqual(listed.delivered.map((d) => [d.kind, d.trees]), [['tote', 100]]);
});
