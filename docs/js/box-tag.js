// "Print box tag": a full letter-size page for an order, readable from across the
// yard. The customer's name huge at the top, then each custom box variety in its
// color with the number of trees, then the bank boxes. The text is made as large
// as the page allows.
import { session } from './session.js?v=1aa98fb01818';
import { h, fmt } from './ui.js?v=1aa98fb01818';
import { qrSvg } from './qr.js?v=1aa98fb01818';
import { toteCount } from './orders-common.js?v=1aa98fb01818';

// The tag's size in inches: a little inside US letter (8.5 by 11), so any printer's
// margins fit around it.
const PAGE_W = 7.4;
const PAGE_H = 9.9;

// The link in the tag's QR code: this website's address, opening the order's scan screen.
export function scanLink(order) {
  return `${location.origin}${location.pathname}#/orders/${order.id}/scan`;
}

export function tagPage(order) {
  const totes = order.lines.filter((l) => l.kind === 'tote');
  const banks = order.lines.filter((l) => l.kind === 'bank');
  const t = toteCount(order.lines);
  const band = (variety, text, kind) =>
    h('div', { class: `tag-band ${kind}`, style: { color: variety?.color_hex || '#dddddd' } },
      h('span', { class: 'tag-fit' }, text));

  return h('div', { class: 'tag-page' },
    h('div', { class: 'tag-name' }, h('span', { class: 'tag-fit' }, order.customer_name)),
    totes.length > 0 && [
      totes.map((l) => {
        const v = session.variety(l.variety_id);
        return band(v, `${v?.name || 'Unknown'}  ${fmt(l.trees)}`, 'custom');
      }),
    ],
    banks.length > 0 && [
      h('div', { class: 'tag-head' }, h('span', { class: 'tag-fit' }, 'Bank boxes')),
      banks.map((l) => {
        const v = session.variety(l.variety_id);
        return band(v, `${v?.name || 'Unknown'}  ${l.boxes} - ${fmt(l.box_size)}`, 'bank');
      }),
    ],
    h('div', { class: 'tag-foot' },
      h('div', { class: 'tag-foot-row' },
        h('div', { class: 'tag-qr' }, qrSvg(scanLink(order))),
        h('div', { class: 'tag-totes' }, h('span', { class: 'tag-fit' }, `Total Totes: ${t.totes}`))),
      h('div', { class: 'tag-scan' }, `Scan the code to mark Packed or Delivered · Order #${order.id}`)),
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
  // Totes line and the QR code beside it, the same height.
  const totes = same(all('.tag-totes .tag-fit'), 0.9, PAGE_W - 1.4);
  const qr = page.querySelector('.tag-qr');
  qr.style.width = qr.style.height = `calc(${(totes * 1.15).toFixed(3)}in * var(--s))`;
  let s = 1;
  for (let i = 0; i < 60 && page.scrollHeight > page.clientHeight + 2; i++) {
    s *= 0.97;
    page.style.setProperty('--s', String(s));
  }
}

export function printTag(order) {
  const page = tagPage(order);
  const overlay = h('div', { class: 'tag-overlay' },
    h('div', { class: 'tag-bar no-print' },
      h('button', { class: 'btn primary', onclick: () => window.print() }, 'Print'),
      h('button', { class: 'btn', onclick: () => close() }, 'Close')),
    h('div', { class: 'tag-preview' }, h('div', { class: 'tag-scale' }, page)));
  const close = () => {
    overlay.remove();
    document.body.classList.remove('printing-tag');
  };
  window.addEventListener('hashchange', close, { once: true });
  document.body.append(overlay);
  document.body.classList.add('printing-tag');
  fitTag(page);
  // Show the whole page on a phone screen.
  const scale = Math.min(1, (window.innerWidth - 24) / (8.5 * 96));
  overlay.querySelector('.tag-scale').style.transform = `scale(${scale})`;
  overlay.querySelector('.tag-preview').style.height = `${11 * 96 * scale + 8}px`;
}
