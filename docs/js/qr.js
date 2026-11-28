// A small QR code maker for the box tags. Runs in the browser: no outside service.
// Byte mode, error correction level M, versions 1 to 10 (up to 213 characters,
// plenty for a link to an order). Follows the QR code standard (ISO/IEC 18004).
// qrMatrix(text) returns rows of true (dark) / false (light) modules.

// [error correction codewords per block, [blocks, data codewords per block], ...] for level M.
const BLOCKS = [
  null,
  [10, [1, 16]],
  [16, [1, 28]],
  [26, [1, 44]],
  [18, [2, 32]],
  [24, [2, 43]],
  [16, [4, 27]],
  [18, [4, 31]],
  [22, [2, 38], [2, 39]],
  [22, [3, 36], [2, 37]],
  [26, [4, 43], [1, 44]],
];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

// Arithmetic in GF(256) with the QR polynomial 0x11D.
const EXP = new Array(512);
const LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const gmul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function ecCodewords(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gmul(gen[j], EXP[i]);
    }
    gen = next;
  }
  const res = [...data, ...new Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const c = res[i];
    if (c) for (let j = 0; j < gen.length; j++) res[i + j] ^= gmul(gen[j], c);
  }
  return res.slice(data.length);
}

const digits = (n) => (n ? 32 - Math.clz32(n) : 0);
function bch(data, gen, shift) {
  let d = data << shift;
  while (digits(d) - digits(gen) >= 0) d ^= gen << (digits(d) - digits(gen));
  return (data << shift) | d;
}

const MASKS = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
];

function codewords(bytes, version) {
  const [ecLen, ...groups] = BLOCKS[version];
  const dataTotal = groups.reduce((s, [n, k]) => s + n * k, 0);
  const bits = [];
  const put = (value, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, dataTotal * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((v, b) => (v << 1) | b, 0));
  for (let pad = 0xec; data.length < dataTotal; pad ^= 0xec ^ 0x11) data.push(pad);
  // Split into blocks, add error correction, then interleave.
  const blocks = [];
  let at = 0;
  for (const [n, k] of groups) {
    for (let b = 0; b < n; b++) {
      const d = data.slice(at, at + k);
      at += k;
      blocks.push({ d, e: ecCodewords(d, ecLen) });
    }
  }
  const out = [];
  const maxData = Math.max(...blocks.map((b) => b.d.length));
  for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.e[i]);
  return out;
}

function build(version, data, mask) {
  const size = version * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(null));
  const finder = (r, c) => {
    for (let i = -1; i <= 7; i++) {
      for (let j = -1; j <= 7; j++) {
        if (r + i < 0 || r + i >= size || c + j < 0 || c + j >= size) continue;
        const ring = (i >= 0 && i <= 6 && (j === 0 || j === 6)) || (j >= 0 && j <= 6 && (i === 0 || i === 6));
        m[r + i][c + j] = ring || (i >= 2 && i <= 4 && j >= 2 && j <= 4);
      }
    }
  };
  finder(0, 0);
  finder(size - 7, 0);
  finder(0, size - 7);
  for (const r of ALIGN[version]) {
    for (const c of ALIGN[version]) {
      if (m[r][c] !== null) continue;
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) m[r + i][c + j] = Math.max(Math.abs(i), Math.abs(j)) !== 1;
    }
  }
  for (let i = 8; i < size - 8; i++) {
    if (m[i][6] === null) m[i][6] = i % 2 === 0;
    if (m[6][i] === null) m[6][i] = i % 2 === 0;
  }
  // Format information (level M = 0b00), and the always-dark module.
  const fmt = bch(mask, 0x537, 10) ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const bit = ((fmt >> i) & 1) === 1;
    if (i < 6) m[i][8] = bit;
    else if (i < 8) m[i + 1][8] = bit;
    else m[size - 15 + i][8] = bit;
    if (i < 8) m[8][size - i - 1] = bit;
    else if (i < 9) m[8][15 - i] = bit;
    else m[8][15 - i - 1] = bit;
  }
  m[size - 8][8] = true;
  if (version >= 7) {
    const v = bch(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const bit = ((v >> i) & 1) === 1;
      m[Math.floor(i / 3)][(i % 3) + size - 11] = bit;
      m[(i % 3) + size - 11][Math.floor(i / 3)] = bit;
    }
  }
  // Data, in two-module columns zigzagging up and down from the bottom right.
  const fn = MASKS[mask];
  let inc = -1;
  let row = size - 1;
  let bitIndex = 7;
  let byteIndex = 0;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (;;) {
      for (let c = 0; c < 2; c++) {
        if (m[row][col - c] === null) {
          let dark = byteIndex < data.length && ((data[byteIndex] >>> bitIndex) & 1) === 1;
          if (fn(row, col - c)) dark = !dark;
          m[row][col - c] = dark;
          if (--bitIndex === -1) {
            byteIndex++;
            bitIndex = 7;
          }
        }
      }
      row += inc;
      if (row < 0 || row >= size) {
        row -= inc;
        inc = -inc;
        break;
      }
    }
  }
  return m;
}

// The standard's penalty score; the mask with the lowest score is used.
function penalty(m) {
  const size = m.length;
  let score = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      let same = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if ((dr || dc) && r + dr >= 0 && r + dr < size && c + dc >= 0 && c + dc < size && m[r + dr][c + dc] === m[r][c]) same++;
        }
      }
      if (same > 5) score += 3 + same - 5;
    }
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const n = m[r][c] + m[r + 1][c] + m[r][c + 1] + m[r + 1][c + 1];
      if (n === 0 || n === 4) score += 3;
    }
  }
  const pattern = (get) => {
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size - 6; j++) {
        if (get(i, j) && !get(i, j + 1) && get(i, j + 2) && get(i, j + 3) && get(i, j + 4) && !get(i, j + 5) && get(i, j + 6)) score += 40;
      }
    }
  };
  pattern((i, j) => m[i][j]);
  pattern((i, j) => m[j][i]);
  let dark = 0;
  for (const row of m) for (const v of row) if (v) dark++;
  score += (Math.abs((100 * dark) / size / size - 50) / 5) * 10;
  return score;
}

export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  let version = 1;
  while (version <= 10) {
    const [, ...groups] = BLOCKS[version];
    const capacity = groups.reduce((s, [n, k]) => s + n * k, 0) - (version < 10 ? 2 : 3);
    if (bytes.length <= capacity) break;
    version++;
  }
  if (version > 10) throw new Error('That link is too long for a QR code.');
  const data = codewords(bytes, version);
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const m = build(version, data, mask);
    const p = penalty(m);
    if (!best || p < best.p) best = { m, p };
  }
  return best.m;
}

// An <svg> QR code with a white border ("quiet zone") of `quiet` modules around it.
export function qrSvg(text, quiet = 4) {
  const m = qrMatrix(text);
  const n = m.length + 2 * quiet;
  let d = '';
  m.forEach((row, r) => row.forEach((dark, c) => { if (dark) d += `M${c + quiet} ${r + quiet}h1v1h-1z`; }));
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.innerHTML = `<rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/>`;
  return svg;
}

// For the tests only.
export const _internals = { ecCodewords, bch };
