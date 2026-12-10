// "Print box tag": a full letter-size page for an order, readable from across the
// yard. The customer's name huge at the top, then each custom box variety in its
// color with the number of trees, then the bank boxes. The text is made as large
// as the page allows.
import { session } from './session.js?v=b31cda0840bd';
import { h, fmt } from './ui.js?v=b31cda0840bd';
import { verseFor } from './verses.js?v=b31cda0840bd';
import { qrSvg } from './qr.js?v=b31cda0840bd';
import { canSharePdf, sharePdf } from './tag-pdf.js?v=b31cda0840bd';
import { toteCount } from './orders-common.js?v=b31cda0840bd';

// The tag's size in inches: a little inside US letter (8.5 by 11), so any printer's
// margins fit around it.
const PAGE_W = 7.4;
const PAGE_H = 9.9;

// The link in the tag's QR code: a locked screen for this one order (no sign-in; it can
// only mark the order Packed or Delivered). Uses the order's secret code, not its number.
export function scanLink(order) {
  const token = order.tk || order.scan_token;
  return token ? `${location.origin}${location.pathname}#/s/${token}` : `${location.origin}${location.pathname}#/orders/${order.id}/scan`;
}

// Everything the tag shows, so a tag can also be drawn from a link without signing in
// (used when printing from the iPhone home-screen app, which cannot print itself).
export function tagData(order) {
  const line = (l) => {
    const v = session.variety(l.variety_id);
    return { k: l.kind, n: v?.name || 'Unknown', c: v?.color_hex || '#dddddd', t: l.trees, b: l.boxes, s: l.box_size };
  };
  const count = toteCount(order.lines);
  const data = {
    id: order.id,
    no: order.order_number ?? order.id,
    tk: order.scan_token,
    name: order.customer_name,
    totes: count.totes,
    bags: count.bagCount,
    lines: order.lines.filter((l) => l.kind === 'tote' || l.kind === 'bank').map(line),
  };
  // Two or more custom totes: one tag for each, showing what goes in that tote. The
  // first tag also lists the bank boxes and anything going in bags.
  const { plan } = count;
  if (plan.totes.length > 1) {
    const item = (k) => (x) => line({ kind: k, variety_id: x.variety_id, trees: x.trees });
    const banks = data.lines.filter((l) => l.k === 'bank');
    data.p = plan.totes.map((items, i) => ({
      label: `Custom tote ${i + 1} of ${plan.totes.length}`,
      lines: [...items.map(item('tote')), ...(i === 0 ? [...banks, ...plan.bags.map(item('bag'))] : [])],
    }));
  }
  return data;
}

// The tags to print for an order: usually one, or one per custom tote.
export const tagSheets = (data) => (data.p?.length ? data.p.map((p) => ({ ...data, label: p.label, lines: p.lines })) : [data]);

export function tagPage(data) {
  const totes = data.lines.filter((l) => l.k === 'tote');
  const banks = data.lines.filter((l) => l.k === 'bank');
  const bags = data.lines.filter((l) => l.k === 'bag');
  const band = (l, text, kind) =>
    h('div', { class: `tag-band ${kind}`, style: { color: l.c } }, h('span', { class: 'tag-fit' }, text));

  return h('div', { class: 'tag-page' },
    h('div', { class: 'tag-name' }, h('span', { class: 'tag-fit' }, data.name)),
    data.label && h('div', { class: 'tag-head tag-label' }, h('span', { class: 'tag-fit' }, data.label)),
    totes.map((l) => band(l, `${l.n}  ${fmt(l.t)}`, 'custom')),
    banks.length > 0 && [
      h('div', { class: 'tag-head' }, h('span', { class: 'tag-fit' }, 'Bank boxes')),
      banks.map((l) => band(l, `${l.n}  ${l.b} - ${fmt(l.s)}`, 'bank')),
    ],
    bags.length > 0 && [
      h('div', { class: 'tag-head' }, h('span', { class: 'tag-fit' }, 'In bags')),
      bags.map((l) => band(l, `${l.n}  ${fmt(l.t)}`, 'bank')),
    ],
    h('div', { class: 'tag-foot' },
      h('div', { class: 'tag-foot-row' },
        h('div', { class: 'tag-qr' }, qrSvg(scanLink(data), 2)),
        h('div', { class: 'tag-totes' }, h('span', { class: 'tag-fit' }, `Total Totes: ${data.totes}`, data.bags ? `  +  ${data.bags} Bag${data.bags === 1 ? '' : 's'}` : ''))),
      // Bottom left (under the QR code): how to use it. Bottom right: a short verse.
      h('div', { class: 'tag-foot-text' },
        h('div', { class: 'tag-scan' }, `Scan the code to mark Packed or Delivered · Order #${data.no ?? data.id}`),
        h('div', { class: 'tag-verse' }, `“${verseFor(data.id).text}” ${verseFor(data.id).ref}`))),
  );
}

// Make the text as big as fits. Each kind of line is as wide as the page allows:
// all custom lines one size (set by the longest), bank box lines a bit smaller, the
// totes line and its QR code the same height. Then everything is scaled down together
// until the page height fits, and the leftover space is spread between the lines.
export function fitTag(page) {
  const inch = 96;
  page.style.setProperty('--s', '1');
  const size = (el, inches) => (el.style.fontSize = `calc(${inches.toFixed(3)}in * var(--s))`);
  const fitWidth = (el, max, room) => {
    size(el, max);
    return el.scrollWidth > room * inch ? (max * room * inch) / el.scrollWidth : max;
  };
  const same = (els, max, room) => {
    const n = Math.min(max, ...els.map((el) => fitWidth(el, max, room)));
    els.forEach((el) => size(el, n));
    return n;
  };
  const all = (sel) => [...page.querySelectorAll(sel)];
  same(all('.tag-name .tag-fit'), 2.4, PAGE_W);
  same(all('.tag-head .tag-fit'), 0.55, PAGE_W);
  const custom = same(all('.tag-band.custom .tag-fit'), 2.4, PAGE_W - 0.2);
  const bankMax = all('.tag-band.custom').length ? custom * 0.8 : 2.0;
  same(all('.tag-band.bank .tag-fit'), bankMax, PAGE_W - 0.2);
  // Totes line and the QR code beside it, the code a bit taller so it scans easily.
  const totes = same(all('.tag-totes .tag-fit'), 0.9, PAGE_W - 1.4);
  const qr = page.querySelector('.tag-qr');
  qr.style.width = qr.style.height = `calc(${(totes * 1.45).toFixed(3)}in * var(--s))`;
  let s = 1;
  for (let i = 0; i < 60 && page.scrollHeight > page.clientHeight + 2; i++) {
    s *= 0.97;
    page.style.setProperty('--s', String(s));
  }
}

// The iPhone home-screen app (and some other installed web apps) cannot print.
const cannotPrint = () => navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
// The link carries this version's stamp, so Safari loads the current website, not an old
// copy from its cache.
const VERSION = new URL(import.meta.url).searchParams.get('v') || '';
const tagLink = (data) =>
  `${location.origin}${location.pathname}${VERSION ? `?v=${VERSION}` : ''}#/tag?d=${encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify(data)))))}`;
export function tagFromLink(param) {
  try {
    return JSON.parse(decodeURIComponent(escape(atob(param))));
  } catch {
    return null;
  }
}

// onDone: called when the person comes back from the tag (closes it, or returns to
// the home-screen app from Safari).
export function printTag(order, onDone) {
  const data = tagData(order);
  // From the home-screen app, open the tag in Safari, which can print (unless the
  // phone can print the tag as a PDF from the Share sheet, which works in the app too).
  if (cannotPrint() && !canSharePdf()) {
    if (window.open(tagLink(data), '_blank')) {
      if (onDone) {
        const back = () => {
          if (document.visibilityState !== 'visible') return;
          document.removeEventListener('visibilitychange', back);
          window.removeEventListener('focus', back);
          onDone();
        };
        setTimeout(() => {
          document.addEventListener('visibilitychange', back);
          window.addEventListener('focus', back);
        }, 500);
      }
      return;
    }
  }
  showTag(data, undefined, onDone);
}

// Shows the tag full screen with Print and Close buttons. onClose: where to go after
// Close when the tag was opened from a link.
export function showTag(data, onClose, onClosed) {
  const pages = tagSheets(data).map(tagPage);
  const overlay = h('div', { class: 'tag-overlay' },
    h('div', { class: 'tag-bar no-print' },
      h('button', { class: 'btn primary', onclick: () => {
        // iPhone: print a PDF of the tag from the Share sheet, so no web address or
        // footer is added and it always fits one page. Elsewhere, the browser's Print.
        if (canSharePdf()) sharePdf(tagSheets(data), scanLink(data)).catch(() => window.print());
        else window.print();
      } }, 'Print'),
      h('button', { class: 'btn', onclick: () => (onClose ? onClose() : close()) }, 'Close')),
    /iPhone|iPad/.test(navigator.userAgent) &&
      h('p', { class: 'tag-hint no-print' }, canSharePdf() ? 'Tap Print, then choose Print in the list that opens.' : 'If no print window opens, tap the Share button, then Print.'),
    pages.length > 1 && h('p', { class: 'tag-hint no-print' }, `${pages.length} tags: one for each custom tote.`),
    pages.map((page) => h('div', { class: 'tag-preview' }, h('div', { class: 'tag-scale' }, page))));
  // Only the customer's name in the page title (some printers print the title).
  const oldTitle = document.title;
  document.title = data.name || 'Box tag';
  const close = () => {
    overlay.remove();
    document.body.classList.remove('printing-tag');
    document.title = oldTitle;
    if (onClosed) setTimeout(onClosed, 0);
  };
  window.addEventListener('hashchange', close, { once: true });
  document.body.append(overlay);
  document.body.classList.add('printing-tag');
  pages.forEach(fitTag);
  // Show the whole page on a phone screen.
  const scale = Math.min(1, (window.innerWidth - 24) / (8.5 * 96));
  overlay.querySelectorAll('.tag-scale').forEach((el) => (el.style.transform = `scale(${scale})`));
  overlay.querySelectorAll('.tag-preview').forEach((el) => (el.style.height = `${11 * 96 * scale + 8}px`));
}
