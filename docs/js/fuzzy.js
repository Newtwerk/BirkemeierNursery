// Forgiving customer-name search: finds "Greg Harlow" from "greg", "harl", "gh",
// "grag harlo" or "harlowe". Lower scores are better matches; null means no match.

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Typos allowed for a word of this length.
const allowed = (n) => (n <= 2 ? 0 : n <= 4 ? 1 : n <= 8 ? 2 : 3);

// Edit distance (swapped letters count as one typo), stopping early past `max`.
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1);
      cur.push(d);
      best = Math.min(best, d);
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

// How well one typed word fits one word of the name (it may be only the start of it).
function wordScore(q, w) {
  if (w.startsWith(q)) return 0;
  if (w.includes(q)) return 1;
  const max = allowed(q.length);
  if (!max) return null;
  // Compare with the start of the name word (still typing) and the whole word.
  const d = Math.min(distance(q, w.slice(0, q.length), max), distance(q, w, max));
  return d <= max ? 1 + d : null;
}

export function matchScore(query, name) {
  const q = norm(query);
  const n = norm(name);
  if (!q) return 0;
  if (!n) return null;
  if (n.startsWith(q)) return 0;
  if (n.includes(q)) return 1;
  const words = n.split(' ');
  // Initials: "gh" for Greg Harlow.
  const qq = q.replace(/ /g, '');
  if (qq.length >= 2 && words.length >= 2 && words.map((w) => w[0]).join('').startsWith(qq)) return 1;
  // Every typed word fits some word of the name.
  let total = 0;
  for (const part of q.split(' ')) {
    const scores = words.map((w) => wordScore(part, w)).filter((s) => s != null);
    if (!scores.length) {
      // Maybe typed without the space: "gregharlow".
      const d = distance(qq, n.replace(/ /g, '').slice(0, qq.length), allowed(qq.length));
      return d <= allowed(qq.length) ? 2 + d : null;
    }
    total += Math.min(...scores);
  }
  return 1 + total;
}

// Two customer names that are probably the same customer (to warn before a duplicate
// order): the same words in any order ("Kempf, Danny" and "Danny Kempf"), a typo or
// two, or one name's words (two or more) all inside the other ("Danny Kempf Farms").
export function similarName(a, b) {
  const wa = norm(a).split(' ').filter(Boolean).sort();
  const wb = norm(b).split(' ').filter(Boolean).sort();
  if (!wa.length || !wb.length) return false;
  const sa = wa.join(' ');
  const sb = wb.join(' ');
  if (sa === sb) return true;
  const max = allowed(Math.min(sa.length, sb.length));
  if (max && distance(sa, sb, max) <= max) return true;
  const na = norm(a);
  const nb = norm(b);
  if (max && distance(na, nb, max) <= max) return true;
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  return short.length >= 2 && short.every((w) => long.includes(w));
}
