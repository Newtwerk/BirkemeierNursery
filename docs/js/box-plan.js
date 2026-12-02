// Which whole bank boxes to open to fill a custom box (kept the same as worker/src/box-plan.js).
// need: trees still needed after the loose trees in already-opened boxes.
// stock: [{ box_size, boxes }] that may be opened.
// Picks the mix that covers the need with the fewest trees left over, then the fewest
// boxes. Example: 1,100 trees with boxes of 500 and 600 gives 1 of 500 and 1 of 600.
// If the stock can't cover the need, it uses everything and reports the shortfall.
export function planBoxes(need, stock) {
  const sizes = stock.filter((s) => s.boxes > 0 && s.box_size > 0).sort((a, b) => b.box_size - a.box_size);
  if (need <= 0 || !sizes.length) return { boxes: [], trees: 0, leftover: 0, short: Math.max(0, need) };
  const pick = sizes.map(() => 0);
  let best = null;
  let tries = 0;
  const better = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
    return false;
  };
  const walk = (i, sum) => {
    if (tries > 200000) return;
    if (i === sizes.length) {
      tries += 1;
      const count = pick.reduce((s, k) => s + k, 0);
      const covers = sum >= need;
      const score = [covers ? 0 : 1, covers ? sum - need : need - sum, count];
      if (!best || better(score, best.score)) best = { score, pick: [...pick], trees: sum };
      return;
    }
    const max = Math.min(sizes[i].boxes, Math.ceil(Math.max(0, need - sum) / sizes[i].box_size));
    for (let k = max; k >= 0; k--) {
      pick[i] = k;
      walk(i + 1, sum + k * sizes[i].box_size);
    }
    pick[i] = 0;
  };
  walk(0, 0);
  const boxes = sizes.map((s, i) => ({ box_size: s.box_size, boxes: best.pick[i] })).filter((b) => b.boxes > 0);
  return { boxes, trees: best.trees, leftover: Math.max(0, best.trees - need), short: Math.max(0, need - best.trees) };
}

// "1 box of 600 and 1 box of 500"
export function planText(plan) {
  const parts = plan.boxes.map((b) => `${b.boxes.toLocaleString('en-US')} box${b.boxes === 1 ? '' : 'es'} of ${b.box_size.toLocaleString('en-US')}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] || '';
}

// The most trees that fit in whole bank boxes without going over `trees`, from the
// boxes in `stock` ([{ box_size, boxes }]). Fewer boxes wins a tie.
// Example: 1,222 trees with boxes of 600 gives 2 boxes of 600 (22 trees left over).
export function fillBoxes(trees, stock) {
  const sizes = stock.filter((s) => s.boxes > 0 && s.box_size > 0).sort((a, b) => b.box_size - a.box_size);
  const pick = sizes.map(() => 0);
  let best = { sum: 0, count: 0, pick: [...pick] };
  let tries = 0;
  const walk = (i, sum, count) => {
    if (tries++ > 200000) return;
    if (i === sizes.length) {
      if (sum > best.sum || (sum === best.sum && count < best.count)) best = { sum, count, pick: [...pick] };
      return;
    }
    const max = Math.min(sizes[i].boxes, Math.floor((trees - sum) / sizes[i].box_size));
    for (let k = max; k >= 0; k--) {
      pick[i] = k;
      walk(i + 1, sum + k * sizes[i].box_size, count + k);
    }
    pick[i] = 0;
  };
  walk(0, 0, 0);
  return { boxes: sizes.map((s, i) => ({ box_size: s.box_size, boxes: best.pick[i] })).filter((b) => b.boxes > 0), trees: best.sum };
}

// The bank boxes for an order of `trees` trees of one variety, picked from the boxes
// free in the yard (stock: [{ box_size, boxes }]): the mix that leaves the fewest trees
// for a custom tote or bags, then the fewest boxes, then the bigger boxes. Example:
// 1,300 trees with 500s and 400s gives 1 box of 500 and 2 boxes of 400.
// When the yard doesn't have enough boxes, the rest is counted in boxes of the standard
// size (500, or 600 for Wepster) that still need packing ("short").
// Returns { boxes: [{ box_size, boxes, short }], custom }.
export function fitBoxes(trees, stock, standard) {
  const sizes = stock.filter((s) => s.boxes > 0 && s.box_size > 0).sort((a, b) => b.box_size - a.box_size);
  const pick = sizes.map(() => 0);
  let best = { left: trees, count: 0, pick: [...pick] };
  let tries = 0;
  const walk = (i, sum, count) => {
    if (tries > 200000) return;
    if (i === sizes.length) {
      tries += 1;
      const left = trees - sum;
      if (left < best.left || (left === best.left && count < best.count)) best = { left, count, pick: [...pick] };
      return;
    }
    const max = Math.min(sizes[i].boxes, Math.floor((trees - sum) / sizes[i].box_size));
    for (let k = max; k >= 0; k--) {
      pick[i] = k;
      walk(i + 1, sum + k * sizes[i].box_size, count + k);
    }
    pick[i] = 0;
  };
  walk(0, 0, 0);
  const boxes = new Map();
  sizes.forEach((s, i) => { if (best.pick[i]) boxes.set(s.box_size, { box_size: s.box_size, boxes: best.pick[i], short: 0 }); });
  let custom = best.left;
  const extra = standard > 0 ? Math.floor(custom / standard) : 0;
  if (extra) {
    const b = boxes.get(standard) || { box_size: standard, boxes: 0, short: 0 };
    b.boxes += extra;
    b.short += extra;
    boxes.set(standard, b);
    custom -= extra * standard;
  }
  return { boxes: [...boxes.values()].sort((a, b) => b.box_size - a.box_size), custom };
}
