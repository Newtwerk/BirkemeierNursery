// The box tag as a one-page PDF (US letter), drawn in the browser. Printing a PDF
// from an iPhone leaves out the web address, date and page number that Safari adds
// when it prints a web page, and a PDF always comes out as exactly one page.
import { verseFor } from './verses.js?v=a4796c89d5fd';
import { qrMatrix } from './qr.js?v=a4796c89d5fd';

const DPI = 200;
const PAGE_W = 8.5;
const PAGE_H = 11;
// White space around the tag: the customer name sits near the top of the sheet.
const M_TOP = 0.3;
const M_SIDE = 0.5;
const M_BOTTOM = 0.4;
const FONT = '"Arial Black", "Helvetica Neue", Arial, sans-serif';
const SMALL_FONT = '"Helvetica Neue", Arial, sans-serif';

// Draws the tag on a canvas, laid out like the tag on screen: each kind of line as big
// as fits the width, then everything scaled down together until it fits the page
// height, with the space left over spread between the lines.
function drawTag(data, qrText) {
  const W = PAGE_W - 2 * M_SIDE;
  const H = PAGE_H - M_TOP - M_BOTTOM;
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W * DPI;
  canvas.height = PAGE_H * DPI;
  const ctx = canvas.getContext('2d');
  const px = (inches) => inches * DPI;
  const setFont = (size, weight = 900, family = FONT) => (ctx.font = `${weight} ${px(size)}px ${family}`);
  const widthAt = (text, size, weight, family) => { setFont(size, weight, family); return ctx.measureText(text).width / DPI; };
  // Largest size up to max at which every text fits the room.
  const fit = (texts, max, room) => Math.min(max, ...texts.map((t) => (max * room) / Math.max(widthAt(t, max), 0.01)));

  const customs = data.lines.filter((l) => l.k === 'tote');
  const banks = data.lines.filter((l) => l.k === 'bank');
  const bags = data.lines.filter((l) => l.k === 'bag');
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const customText = (l) => `${l.n}  ${fmt(l.t)}`;
  const bankText = (l) => `${l.n}  ${l.b} - ${fmt(l.s)}`;
  const totesText = `Total Totes: ${data.totes}${data.bags ? `  +  ${data.bags} Bag${data.bags === 1 ? '' : 's'}` : ''}`;
  const scanText = `Scan the code to mark Packed or Delivered · Order #${data.no ?? data.id}`;
  const verse = verseFor(data.id);
  const verseText = `\u201c${verse.text}\u201d ${verse.ref}`;
  // Bottom left: the scan message (under the QR code). Bottom right: the verse.
  // Both in small type, wrapped to their half of the page.
  const SMALL = 0.13;
  const wrap = (text, room) => {
    setFont(SMALL, 600, SMALL_FONT);
    const lines = [];
    let line = '';
    for (const word of text.split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width / DPI > room) { lines.push(line); line = word; } else line = next;
    }
    if (line) lines.push(line);
    return lines;
  };
  const scanLines = wrap(scanText, W * 0.42);
  const verseLines = wrap(verseText, W * 0.55);
  const footLines = Math.max(scanLines.length, verseLines.length);

  const nameSize = fit([data.name], 2.4, W);
  const customSize = customs.length ? fit(customs.map(customText), 2.4, W - 0.2) : 0;
  const smallBands = [...banks.map(bankText), ...bags.map(customText)];
  const bankSize = smallBands.length ? fit(smallBands, customs.length ? customSize * 0.8 : 2.0, W - 0.2) : 0;
  const headSize = fit(['BANK BOXES', 'IN BAGS', ...(data.label ? [data.label.toUpperCase()] : [])], 0.55, W);
  const totesSize = fit([totesText], 0.9, W - 1.4);
  const LH = 1.08;

  // Blocks top to bottom: [height at scale 1, draw(y, s)].
  const blocks = [];
  blocks.push([nameSize * LH + 0.06 + 0.08, (y, s) => {
    setFont(nameSize * s);
    ctx.fillStyle = '#000';
    ctx.fillText(data.name, px(PAGE_W / 2), px(y + (nameSize * s * LH) / 2));
    ctx.fillRect(px(M_SIDE), px(y + nameSize * s * LH + 0.06 * s), px(W), px(0.08 * s));
  }]);
  const head = (text) => [headSize * LH + 0.1, (y, s) => {
    setFont(headSize * s);
    ctx.fillStyle = '#000';
    ctx.fillText(text, px(PAGE_W / 2), px(y + 0.1 * s + (headSize * s * LH) / 2));
  }];
  if (data.label) blocks.push(head(data.label.toUpperCase()));
  const band = (text, color, size) => [size * LH + 0.04, (y, s) => {
    setFont(size * s);
    const cy = px(y + 0.02 * s + (size * s * LH) / 2);
    ctx.lineJoin = 'round';
    ctx.lineWidth = px(0.07 * s);
    ctx.strokeStyle = '#000';
    ctx.strokeText(text, px(PAGE_W / 2), cy);
    ctx.fillStyle = color;
    ctx.fillText(text, px(PAGE_W / 2), cy);
  }];
  customs.forEach((l) => blocks.push(band(customText(l), l.c, customSize)));
  if (banks.length) {
    blocks.push([headSize * LH + 0.1, (y, s) => {
      setFont(headSize * s);
      ctx.fillStyle = '#000';
      ctx.fillText('BANK BOXES', px(PAGE_W / 2), px(y + 0.1 * s + (headSize * s * LH) / 2));
    }]);
    banks.forEach((l) => blocks.push(band(bankText(l), l.c, bankSize)));
  }
  if (bags.length) {
    blocks.push(head('IN BAGS'));
    bags.forEach((l) => blocks.push(band(customText(l), l.c, bankSize)));
  }
  const qrSize = totesSize * 1.45;
  blocks.push([0.06 + 0.02 + Math.max(qrSize, totesSize * LH) + 0.04 + footLines * SMALL * 1.25, (y, s) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(px(M_SIDE), px(y), px(W), px(0.06 * s));
    const rowTop = y + 0.08 * s;
    const rowH = Math.max(qrSize, totesSize * LH) * s;
    setFont(totesSize * s);
    const tw = ctx.measureText(totesText).width / DPI;
    const gap = 0.25;
    const left = M_SIDE;
    // QR code, with a thin white border.
    const m = qrMatrix(qrText);
    const quiet = 2;
    const cell = (qrSize * s) / (m.length + 2 * quiet);
    const qx = left;
    const qy = rowTop + (rowH - qrSize * s) / 2;
    ctx.fillStyle = '#000';
    m.forEach((row, r) => row.forEach((dark, c) => {
      if (dark) ctx.fillRect(Math.floor(px(qx + (c + quiet) * cell)), Math.floor(px(qy + (r + quiet) * cell)), Math.ceil(px(cell)), Math.ceil(px(cell)));
    }));
    ctx.textAlign = 'left';
    ctx.fillText(totesText, px(left + qrSize * s + gap), px(rowTop + rowH / 2));
    setFont(SMALL, 600, SMALL_FONT);
    ctx.fillStyle = '#333';
    const textTop = rowTop + rowH + 0.04;
    scanLines.forEach((t, i) => ctx.fillText(t, px(M_SIDE), px(textTop + (i + 0.5) * SMALL * 1.25)));
    ctx.textAlign = 'right';
    setFont(SMALL, 'italic 600', SMALL_FONT);
    verseLines.forEach((t, i) => ctx.fillText(t, px(PAGE_W - M_SIDE), px(textTop + (i + 0.5) * SMALL * 1.25)));
    ctx.textAlign = 'center';
  }]);

  // Scale down until it fits, then spread the leftover space between the blocks.
  const total = blocks.reduce((t, [hgt]) => t + hgt, 0);
  const s = Math.min(1, H / total);
  const spare = blocks.length > 1 ? (H - total * s) / (blocks.length - 1) : 0;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let y = M_TOP;
  for (const [hgt, draw] of blocks) {
    draw(y, s);
    y += hgt * s + spare;
  }
  return canvas;
}

// A PDF with one page per tag (each tag as a picture). sheets: one tag's data, or a list.
export function tagPdf(sheets, qrText) {
  const list = Array.isArray(sheets) ? sheets : [sheets];
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;
  const add = (chunk) => {
    const bytes = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
    parts.push(bytes);
    length += bytes.length;
  };
  const obj = (n, body) => { offsets[n] = length; add(`${n} 0 obj\n${body}\nendobj\n`); };
  const w = PAGE_W * 72;
  const hgt = PAGE_H * 72;
  const content = `q ${w} 0 0 ${hgt} 0 0 cm /Im0 Do Q`;
  // Objects: 1 catalog, 2 page list, then for each page: page, contents, picture.
  const pageNum = (i) => 3 + i * 3;
  add('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${list.map((_, i) => `${pageNum(i)} 0 R`).join(' ')}] /Count ${list.length} >>`);
  list.forEach((sheet, i) => {
    const canvas = drawTag(sheet, qrText);
    const jpeg = Uint8Array.from(atob(canvas.toDataURL('image/jpeg', 0.92).split(',')[1]), (c) => c.charCodeAt(0));
    const n = pageNum(i);
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${hgt}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    offsets[n + 2] = length;
    add(`${n + 2} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
    add(jpeg);
    add('\nendstream\nendobj\n');
  });
  const size = 3 + list.length * 3;
  const xref = length;
  add(`xref\n0 ${size}\n0000000000 65535 f \n${offsets.slice(1, size).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  add(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}

// iPhone and iPad: print through the Share sheet with the PDF (no web address on it).
export const canSharePdf = () => {
  if (!/iPhone|iPad|iPod/.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))) return false;
  try {
    return !!navigator.canShare?.({ files: [new File(['x'], 'tag.pdf', { type: 'application/pdf' })] });
  } catch {
    return false;
  }
};

export async function sharePdf(sheets, qrText) {
  const blob = tagPdf(sheets, qrText);
  const first = Array.isArray(sheets) ? sheets[0] : sheets;
  const name = `Box tag ${first.name}`.replace(/[^\w\- #]+/g, '').trim() || 'Box tag';
  const file = new File([blob], `${name}.pdf`, { type: 'application/pdf' });
  try {
    await navigator.share({ files: [file], title: name });
  } catch (err) {
    if (err?.name !== 'AbortError') throw err;
  }
}
