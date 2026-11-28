// "Who are you?" — tap your name.
import { session } from '../session.js?v=7bac51916833';
import { api } from '../api.js?v=7bac51916833';
import { h, field, openDialog } from '../ui.js?v=7bac51916833';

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
              onclick: async () => {
                let token = null;
                if (e.is_admin) {
                  token = await askPassword(e);
                  if (!token) return;
                }
                session.signIn(e.id, token);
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

// Administrators type their password. Returns the server's admin pass, or null if cancelled.
function askPassword(e) {
  const input = h('input', { type: 'password', inputMode: 'numeric', autocomplete: 'current-password', required: true });
  setTimeout(() => input.focus(), 50);
  return openDialog({
    title: `Password for ${e.name}`,
    body: field('Password', input),
    confirmLabel: 'Sign in',
    onConfirm: async () => (await api.login(e.id, input.value)).admin_token,
  });
}
