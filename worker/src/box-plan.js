// Which whole bank boxes to open to fill a custom box (kept the same as docs/js/box-plan.js).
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
