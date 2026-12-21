// The rules for when an order takes trees out of the yard. Pure functions with
// no database access, so they are easy to read and to test.
//
//   Custom totes  leave the yard when the order is Packed (or Delivered).
//   Bank boxes    stay in the yard until the order is Delivered.
//
// Instead of remembering "did we already deduct this?", we compare what the
// order SHOULD have taken out of the yard (from its lines and status) with what
// the ledger says it HAS taken out, and record only the difference. That makes
// repeated clicks, status changes back and forth, and edits after packing all
// come out right without any double counting.

export const STATUSES = ['not_packed', 'packed', 'delivered'];

export const STATUS_LABELS = {
  not_packed: 'Not Packed',
  packed: 'Packed',
  delivered: 'Delivered',
};

const PART_LABELS = { tote: 'custom box trees', bank: 'bank box trees' };

function partIsOut(part, status) {
  if (part === 'tote') return status === 'packed' || status === 'delivered';
  if (part === 'bank') return status === 'delivered';
  return false;
}

// Bank boxes are kept apart by box size, so "2 boxes of 500" and "2 boxes of 400"
// are never mixed up. Custom box trees have no box size.
const key = (varietyId, part, boxSize) => `${varietyId}|${part}|${part === 'bank' && boxSize ? boxSize : ''}`;

// lines: [{ kind: 'tote'|'bank', variety_id, trees, box_size }]
// delivered: the same shape, what already went out through partial deliveries
// ("Partially delivered"): those trees are out of the yard whatever the status says.
// returns Map "varietyId|part|boxSize" -> signed quantity the order should have applied (<= 0)
export function desiredEffect(lines, status, delivered = []) {
  const effect = new Map();
  for (const line of lines) {
    if (!partIsOut(line.kind, status)) continue;
    const k = key(line.variety_id, line.kind, line.box_size);
    effect.set(k, (effect.get(k) || 0) - line.trees);
  }
  for (const line of delivered) {
    if (partIsOut(line.kind, status)) continue;
    const k = key(line.variety_id, line.kind, line.box_size);
    effect.set(k, (effect.get(k) || 0) - line.trees);
  }
  return effect;
}

// rows: [{ variety_id, part, box_size, quantity }] already in the ledger for this order
export function currentEffect(rows) {
  const effect = new Map();
  for (const row of rows) {
    const k = key(row.variety_id, row.part, row.box_size);
    effect.set(k, (effect.get(k) || 0) + row.quantity);
  }
  return effect;
}

// Returns the ledger rows needed to move from the current effect to the desired one.
// Bank box rows also say how many boxes (of which size) left or came back.
export function planAdjustments(current, desired, { fromStatus, toStatus, customer, orderId }) {
  const keys = new Set([...current.keys(), ...desired.keys()]);
  const rows = [];
  for (const k of [...keys].sort()) {
    const [varietyId, part, size] = k.split('|');
    const quantity = (desired.get(k) || 0) - (current.get(k) || 0);
    if (quantity === 0) continue;
    const boxSize = size ? Number(size) : null;
    const boxes = boxSize && quantity % boxSize === 0 ? quantity / boxSize : null;
    rows.push({
      variety_id: Number(varietyId),
      part,
      quantity,
      box_size: boxes == null ? null : boxSize,
      boxes,
      ...describe(part, quantity, { fromStatus, toStatus, customer, orderId, boxSize, boxes }),
    });
  }
  return rows;
}

const boxWords = (n, size) => `${Math.abs(n)} bank box${Math.abs(n) === 1 ? '' : 'es'} of ${size}`;

function describe(part, quantity, { fromStatus, toStatus, customer, orderId, boxSize, boxes }) {
  const who = `${customer} (order #${orderId})`;
  const statusChanged = fromStatus !== toStatus;
  const wasOut = partIsOut(part, fromStatus);
  const nowOut = partIsOut(part, toStatus);
  const what = part === 'bank' && boxes ? boxWords(boxes, boxSize) : PART_LABELS[part];

  if (statusChanged && !wasOut && nowOut && quantity < 0) {
    if (part === 'tote') {
      return { kind: 'totes_packed', description: `Trees packed into custom box for ${who}` };
    }
    return { kind: 'bank_delivered', description: `${boxes ? boxWords(boxes, boxSize) : 'Bank boxes'} delivered to ${who}` };
  }
  if (statusChanged && wasOut && !nowOut) {
    return {
      kind: 'order_change',
      description: `${who} moved from ${STATUS_LABELS[fromStatus]} back to ${STATUS_LABELS[toStatus]}: ${what} returned to the yard`,
    };
  }
  const direction = quantity < 0 ? 'more trees taken from the yard' : 'trees returned to the yard';
  return {
    kind: 'order_change',
    description: `${who} ${what} changed after ${STATUS_LABELS[toStatus].toLowerCase()}: ${direction}`,
  };
}

// Short human summary of an order's contents, e.g. "Totes: 200 McDonald · Bank boxes: 2 boxes of 500 York"
export function summarizeLines(lines, varietyName) {
  const totes = lines.filter((l) => l.kind === 'tote').map((l) => `${l.trees} ${varietyName(l.variety_id)} trees`);
  const banks = lines
    .filter((l) => l.kind === 'bank')
    .map((l) => `${l.boxes} box${l.boxes === 1 ? '' : 'es'} of ${l.box_size} ${varietyName(l.variety_id)}`);
  const parts = [];
  if (totes.length) parts.push(`Custom box: ${totes.join(', ')}`);
  if (banks.length) parts.push(`Bank boxes: ${banks.join(', ')}`);
  return parts.join(' · ') || 'Empty';
}
