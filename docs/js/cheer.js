// Tyler's request: every time Trent saves a packing entry, a cheerful note pops up.
// Tap anywhere (or wait a few seconds) to close it.
import { h } from './ui.js?v=23ad841e2aee';

const SAYINGS = [
  'Great packing, handsome boy!',
  'Look at you go, you handsome boy!',
  'Another box done. Handsome AND hardworking!',
  'Those trees are lucky to be packed by such a handsome boy.',
  'Nice work, handsome! The yard looks better with you in it.',
  'You make packing look good, handsome boy!',
  'Handsome boy packs again! Way to go!',
  'Top-notch packing from the most handsome boy on the farm.',
  'Keep it up, handsome! You are crushing it today.',
  'Wow! Strong, fast and handsome. Nice box!',
  'The hazelnuts are proud of you, handsome boy.',
  'Handsome boy alert! Another one packed perfectly.',
  'You are doing amazing, handsome. Thank you!',
  'Best packer in the shed, and the most handsome too!',
  'Packed like a pro. Looking sharp, handsome boy!',
];
const EMOJI = ['🌳', '💪', '⭐', '🌰', '😎', '🎉', '🏆', '👏'];

function next(list, key) {
  let i;
  try { i = (Number(localStorage.getItem(key)) + 1) % list.length; localStorage.setItem(key, String(i)); }
  catch { i = Math.floor(Math.random() * list.length); }
  return list[i || 0];
}

export const wantsCheer = (employee) => /^trent\b/i.test(employee?.name?.trim() || '');

export function showCheer() {
  document.querySelector('.cheer')?.remove();
  const box = h('div', { class: 'cheer', role: 'status', onclick: () => box.remove() },
    h('div', { class: 'cheer-card' },
      h('div', { class: 'cheer-emoji' }, next(EMOJI, 'nursery.cheerEmoji')),
      h('p', {}, next(SAYINGS, 'nursery.cheer')),
      h('small', {}, 'Tap to close')));
  document.body.append(box);
  setTimeout(() => box.remove(), 4000);
}
