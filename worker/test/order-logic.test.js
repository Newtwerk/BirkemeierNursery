import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desiredEffect, currentEffect, planAdjustments } from '../src/order-logic.js';

const lines = [
  { kind: 'tote', variety_id: 1, trees: 200 },
  { kind: 'bank', variety_id: 1, trees: 1000 },
];
const ctx = (fromStatus, toStatus) => ({ fromStatus, toStatus, customer: 'Smith', orderId: 1 });
const total = (rows) => rows.reduce((s, r) => s + r.quantity, 0);

test('Not Packed takes nothing out of the yard', () => {
  assert.equal(desiredEffect(lines, 'not_packed').size, 0);
});

test('Packed takes only the custom totes', () => {
  const rows = planAdjustments(new Map(), desiredEffect(lines, 'packed'), ctx('not_packed', 'packed'));
  assert.deepEqual(rows.map((r) => [r.part, r.quantity, r.kind]), [['tote', -200, 'totes_packed']]);
});

test('Delivered after Packed takes only the bank boxes', () => {
  const current = currentEffect([{ variety_id: 1, part: 'tote', quantity: -200 }]);
  const rows = planAdjustments(current, desiredEffect(lines, 'delivered'), ctx('packed', 'delivered'));
  assert.deepEqual(rows.map((r) => [r.part, r.quantity, r.kind]), [['bank', -1000, 'bank_delivered']]);
});

test('Repeating the same status changes nothing', () => {
  const current = currentEffect([{ variety_id: 1, part: 'tote', quantity: -200 }]);
  assert.equal(planAdjustments(current, desiredEffect(lines, 'packed'), ctx('packed', 'packed')).length, 0);
});

test('Moving back to Not Packed returns the totes', () => {
  const current = currentEffect([{ variety_id: 1, part: 'tote', quantity: -200 }]);
  const rows = planAdjustments(current, desiredEffect(lines, 'not_packed'), ctx('packed', 'not_packed'));
  assert.equal(total(rows), 200);
  assert.equal(rows[0].kind, 'order_change');
});

test('Editing tote quantity after packing records only the difference', () => {
  const current = currentEffect([{ variety_id: 1, part: 'tote', quantity: -200 }]);
  const edited = [{ kind: 'tote', variety_id: 1, trees: 250 }, lines[1]];
  const rows = planAdjustments(current, desiredEffect(edited, 'packed'), ctx('packed', 'packed'));
  assert.deepEqual(rows.map((r) => r.quantity), [-50]);
});

test('Order with no totes: Packed changes nothing', () => {
  const bankOnly = [lines[1]];
  assert.equal(planAdjustments(new Map(), desiredEffect(bankOnly, 'packed'), ctx('not_packed', 'packed')).length, 0);
});

test('Not Packed straight to Delivered takes totes and bank boxes', () => {
  const rows = planAdjustments(new Map(), desiredEffect(lines, 'delivered'), ctx('not_packed', 'delivered'));
  assert.equal(total(rows), -1200);
});
