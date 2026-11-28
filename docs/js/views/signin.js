// "Who are you?" — tap your name.
import { session } from '../session.js';
import { h } from '../ui.js';

function roleText(e) {
  if (e.is_admin) return 'Administrator';
  if (e.can_manage_orders && e.can_pack) return 'Packing and orders';
  if (e.can_manage_orders) return 'Office: inventory and orders';
  if (e.can_pack) return 'Packing';
  return 'View only';
}

export function signInView(onDone) {
  return h(
    'section',
    { class: 'signin' },
    h('h1', {}, session.settings.site_name || 'Birkemeier Nursery'),
    h('p', { class: 'muted' }, 'Tap your name to start.'),
    h(
      'div',
      { class: 'name-grid' },
      session.employees
        .filter((e) => e.active)
        .map((e) =>
          h(
            'button',
            {
              class: 'name-btn',
              onclick: () => {
                session.signIn(e.id);
                session.employee = e;
                onDone();
              },
            },
            h('span', { class: 'name' }, e.name),
            h('span', { class: 'role' }, roleText(e)),
          ),
        ),
    ),
  );
}
