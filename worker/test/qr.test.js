// The QR code maker used on box tags, checked against worked examples from the QR standard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix, _internals } from '../../docs/js/qr.js';

test('QR error correction codewords', () => {
  // "HELLO WORLD", version 1-M (a well-known worked example).
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(_internals.ecCodewords(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('QR format and version information', () => {
  // Level M with mask 0 is 101010000010010; version 7 is 000111110010010100.
  assert.equal(_internals.bch(0, 0x537, 10) ^ 0x5412, 0b101010000010010);
  assert.equal(_internals.bch(7, 0x1f25, 12), 0b000111110010010100);
});

test('QR code for an order link', () => {
  const m = qrMatrix('https://newtwerk.github.io/BirkemeierNursery/#/orders/123/scan');
  assert.equal(m.length, 33); // version 4 (62 characters)
  assert.ok(m.every((row) => row.every((v) => v === true || v === false)));
  // Finder pattern corners and the always-dark module.
  assert.equal(m[0][0], true);
  assert.equal(m[0][32], true);
  assert.equal(m[32][0], true);
  assert.equal(m[33 - 8][8], true);
});
