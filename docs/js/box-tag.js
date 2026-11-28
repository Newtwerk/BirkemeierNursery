// "Print box tag": a full letter-size page for an order, readable from across the
// yard. The customer's name huge at the top, then each custom box variety in its
// color with the number of trees, then the bank boxes. The text is made as large
// as the page allows.
import { session } from './session.js?v=ad432d0f03b3';
import { h, fmt } from './ui.js?v=ad432d0f03b3';
import { qrSvg } from './qr.js?v=ad432d0f03b3';
import { toteCount } from './orders-common.js?v=ad432d0f03b3';

// Page area inside the printer margins, in inches (US letter 8.5 by 11).
const PAGE_W = 7.9;
const PAGE_H = 10.3;

// The link in the tag's QR code: this website's address, opening the order's scan screen.
export function scanLink(order) {
  return `${location.origin}${location.pathname}#/orders/${order.id}/scan`;
}

export function tagPage(order) {
  const totes = order.lines.filter((l) => l.kind === 'tote');
  const banks = order.lines.filter((l) => l.kind === 'bank');
  const t = toteCount(order.lines);
  const band = (variety, text) =>
    h('div', { class: 'tag-band', style: { color: variety?.color_hex || '#dddddd' } },
      h('span', { class: 'tag-fit' }, text));

  return h('div', { class: 'tag-page' },
    h('div', { class: 'tag-name' }, h('span', { class: 'tag-fit' }, order.customer_name)),
    totes.length > 0 && [
      totes.map((l) => {
        const v = session.variety(l.variety_id);
        return band(v, `${v?.name || 'Unknown'}  ${fmt(l.trees)}`);
      }),
    ],
    banks.length > 0 && [
      h('div', { class: 'tag-head' }, h('span', { class: 'tag-fit' }, 'Bank boxes')),
      banks.map((l) => {
        const v = session.variety(l.variety_id);
        return band(v, `${v?.name || 'Unknown'}  ${l.boxes} of ${fmt(l.box_size)}`);
      }),
    ],
    h('div', { class: 'tag-foot' },
      h('div', { class: 'tag-qr' }, qrSvg(scanLink(order))),
      h('div', { class: 'tag-foot-text' },
        h('div', {}, h('span', { class: 'tag-fit' }, `Total tote boxes: ${t.totes}`)),
        h('div', { class: 'tag-scan' }, h('span', { class: 'tag-fit' }, 'Scan to mark Packed or Delivered')),
        h('div', { class: 'tag-scan' }, h('span', { class: 'tag-fit' }, `Order #${order.id}`)))),
  );
}

// Make the text as big as fits: each line as wide as the page allows (all the
// variety lines the same size), then everything scaled down together until the
// page height fits.
export function fitTag(page) {
  const inch = 96;
  page.style.setProperty('--s', '1');
  const size = (el, inches) => (el.style.fontSize = `calc(${inches.toFixed(3)}in * var(--s))`);
  const fitWidth = (el, max, room) => {
    size(el, max);
    return el.scrollWidth > room * inch ? (max * room * inch) / el.scrollWidth : max;
  };
  const one = (sel, max, room) => page.querySelectorAll(sel).forEach((el) => size(el, fitWidth(el, max, room)));
  one('.tag-name .tag-fit', 2.0, PAGE_W);
  one('.tag-head .tag-fit', 0.55, PAGE_W);
  // Every variety line the same size: as big as the longest line allows.
  const bands = [...page.querySelectorAll('.tag-band .tag-fit')];
  const bandSize = Math.min(1.6, ...bands.map((el) => fitWidth(el, 1.6, PAGE_W - 0.2)));
  bands.forEach((el) => size(el, bandSize));
  const textRoom = PAGE_W - 2.4;
  one('.tag-foot-text > div:first-child .tag-fit', 0.6, textRoom);
  one('.tag-scan .tag-fit', 0.34, textRoom);
  let s = 1;
  for (let i = 0; i < 40 && page.scrollHeight > page.clientHeight + 1; i++) {
    s *= 0.96;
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
