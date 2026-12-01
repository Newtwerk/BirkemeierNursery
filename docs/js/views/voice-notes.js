// All voice notes for Nancy, newest first, each with a player.
import { api } from '../api.js?v=10e456919315';
import { session } from '../session.js?v=10e456919315';
import { h, toast, formatWhen } from '../ui.js?v=10e456919315';
import { render } from '../app.js?v=10e456919315';
import { voicePlayer } from './home.js?v=10e456919315';

export async function voiceNotesView() {
  const { notes } = await api.voiceNotes();
  const canSee = session.employee?.delivery_alerts || session.can('is_admin');
  const row = (n) => {
    const slot = h('div', { class: 'voice-slot' });
    const play = h('button', { class: 'btn small primary', onclick: async () => {
      play.disabled = true;
      try {
        const player = await voicePlayer(n.id);
        slot.replaceChildren(player);
        player.play().catch(() => {});
      } catch (err) {
        toast(err.message, 'error');
        play.disabled = false;
      }
    } }, '▶ Play');
    const seen = h('button', { class: 'btn small', onclick: async () => {
      seen.disabled = true;
      try {
        await api.voiceNoteSeen(n.id);
        render({ keepScroll: true });
      } catch (err) {
        toast(err.message, 'error');
        seen.disabled = false;
      }
    } }, 'Mark as seen');
    return h('li', { class: 'card' + (n.unseen ? ' delivery-card unseen' : '') },
      h('div', {}, h('strong', {}, n.employee_name), ` · ${n.seconds} sec · ${formatWhen(n.created_at)}`, n.unseen ? [' ', h('span', { class: 'badge st-alert' }, 'New')] : ''),
      h('div', { class: 'row-btns' }, play, n.unseen && canSee && seen),
      slot);
  };
  return h('section', { class: 'voice-notes' },
    h('a', { href: '#/orders', class: 'link' }, '← All orders'),
    h('h1', {}, 'Voice notes'),
    h('p', { class: 'muted small' }, 'Voice notes are kept for 7 days, then deleted automatically.'),
    notes.length ? h('ul', { class: 'plain' }, notes.map(row)) : h('p', { class: 'muted center' }, 'No voice notes yet.'));
}
