// Settings (Tyler only): varieties, employees, general settings.
import { api } from '../api.js?v=f9a33d6ca5a8';
import { session } from '../session.js?v=f9a33d6ca5a8';
import { h, toast, field, chip, formatWhen, noTimes } from '../ui.js?v=f9a33d6ca5a8';
import { refresh } from '../app.js?v=f9a33d6ca5a8';

async function saveWith(button, action, message) {
  button.disabled = true;
  try {
    await action();
    toast(message);
    await refresh();
  } catch (err) {
    toast(err.message, 'error');
    button.disabled = false;
  }
}

function varietyRow(v) {
  const name = h('input', { type: 'text', value: v?.name || '', maxLength: 60, placeholder: 'Name' });
  const colorName = h('input', { type: 'text', value: v?.color_name || '', maxLength: 30, placeholder: 'Color name' });
  const colorHex = h('input', { type: 'color', value: v?.color_hex || '#888888' });
  const size = h('input', { type: 'number', inputMode: 'numeric', min: 1, value: v?.standard_box_size || 500 });
  const order = h('input', { type: 'number', inputMode: 'numeric', min: 0, value: v?.sort_order ?? '', title: 'Position in lists' });
  const values = () => ({ name: name.value, color_name: colorName.value, color_hex: colorHex.value, standard_box_size: Number(size.value) });

  if (!v) {
    const add = h('button', { class: 'btn primary small' }, 'Add variety');
    add.onclick = () => saveWith(add, () => api.createVariety(values()), 'Variety added');
    return h('div', { class: 'admin-row new' }, name, colorName, colorHex, size, h('span'), add);
  }
  const save = h('button', { class: 'btn small' }, 'Save');
  save.onclick = () => saveWith(save, () => api.updateVariety(v.id, { ...values(), sort_order: Number(order.value) }), 'Variety saved');
  const toggle = h('button', { class: 'btn small ' + (v.active ? 'ghost' : '') }, v.active ? 'Remove' : 'Restore');
  toggle.onclick = () =>
    saveWith(toggle, () => api.updateVariety(v.id, { ...values(), sort_order: Number(order.value), active: !v.active }), v.active ? 'Variety removed from lists' : 'Variety restored');
  return h('div', { class: 'admin-row' + (v.active ? '' : ' inactive') }, name, colorName, colorHex, size, order, h('span', { class: 'row-btns' }, save, toggle));
}

function employeeRow(e) {
  const name = h('input', { type: 'text', value: e?.name || '', maxLength: 40, placeholder: 'Name' });
  const box = (checked, label) => {
    const input = h('input', { type: 'checkbox', checked: !!checked });
    return [input, h('label', { class: 'check' }, input, label)];
  };
  const [pack, packLabel] = box(e?.can_pack, 'Packing');
  const [orders, ordersLabel] = box(e ? e.can_manage_orders : true, 'Orders'); // new people get Orders by default
  const [admin, adminLabel] = box(e?.is_admin, 'Admin');
  const [alerts, alertsLabel] = box(e?.delivery_alerts, 'Delivery note alerts');
  const [simpleBox, simpleLabel] = box(e?.simple_home, 'Simple screen');
  const [pickupBox, pickupLabel] = box(e?.pickup_banner, 'Pickup banner');
  const [draftsBox, draftsLabel] = box(e?.drafts_first, 'New orders start as drafts');
  const [checkBox, checkLabel] = box(e?.check_packed, 'Check off packed');
  const [seeBox, seeLabel] = box(e?.see_drafts, 'See drafts');
  const [adjustBox, adjustLabel] = box(e?.adjust_packing, 'Adjust packing');
  const values = (active) => ({ name: name.value, can_pack: pack.checked, can_manage_orders: orders.checked, is_admin: admin.checked, delivery_alerts: alerts.checked, simple_home: simpleBox.checked, pickup_banner: pickupBox.checked, drafts_first: draftsBox.checked, check_packed: checkBox.checked, see_drafts: seeBox.checked, adjust_packing: adjustBox.checked, active });

  if (!e) {
    const add = h('button', { class: 'btn primary small' }, 'Add person');
    add.onclick = () => saveWith(add, () => api.createEmployee(values(true)), 'Person added');
    return h('div', { class: 'admin-row emp new' }, name, packLabel, ordersLabel, adminLabel, alertsLabel, simpleLabel, pickupLabel, draftsLabel, checkLabel, seeLabel, adjustLabel, add);
  }
  const save = h('button', { class: 'btn small' }, 'Save');
  save.onclick = () => saveWith(save, () => api.updateEmployee(e.id, values(!!e.active)), 'Saved');
  const toggle = h('button', { class: 'btn small ' + (e.active ? 'ghost' : '') }, e.active ? 'Remove' : 'Restore');
  toggle.onclick = () => saveWith(toggle, () => api.updateEmployee(e.id, values(!e.active)), e.active ? 'Removed' : 'Restored');
  return h('div', { class: 'admin-row emp' + (e.active ? '' : ' inactive') }, name, packLabel, ordersLabel, adminLabel, alertsLabel, simpleLabel, pickupLabel, draftsLabel, checkLabel, seeLabel, adjustLabel, h('span', { class: 'row-btns' }, save, toggle));
}

export async function adminView() {
  const { rows: log } = await api.changes({ kind: 'other' });
  const siteName = h('input', { type: 'text', value: session.settings.site_name || '', maxLength: 60 });
  const choices = h('input', { type: 'text', value: session.settings.box_size_choices || '500,600', inputMode: 'numeric' });
  const saveSettings = h('button', { class: 'btn primary small' }, 'Save settings');
  saveSettings.onclick = () =>
    saveWith(saveSettings, () => api.updateSettings({ site_name: siteName.value, box_size_choices: choices.value }), 'Settings saved');

  return h(
    'section',
    { class: 'admin' },
    h('div', { class: 'card' },
      h('h2', {}, 'Tree varieties'),
      h('p', { class: 'muted small' }, 'Removing a variety hides it from new entries. Its past records and history stay. Changing a box size never changes past entries or existing orders.'),
      h('div', { class: 'admin-row head' }, h('span', {}, 'Name'), h('span', {}, 'Color name'), h('span', {}, 'Color'), h('span', {}, 'Trees/box'), h('span', {}, 'Position'), h('span')),
      session.varieties.map(varietyRow),
      h('h3', {}, 'Add a variety'),
      varietyRow(null),
      h('div', { class: 'preview' }, session.activeVarieties().map((v) => chip(v))),
    ),
    h('div', { class: 'card' },
      h('h2', {}, 'People'),
      h('p', { class: 'muted small' }, 'Packing: enter packing records and change box sizes. Orders: customer orders and inventory adjustments. Admin: everything, including this page. Everyone can view inventory, orders and history.'),
      session.employees.map(employeeRow),
      h('h3', {}, 'Add a person'),
      employeeRow(null),
    ),
    h('div', { class: 'card' },
      h('h2', {}, 'General'),
      field('Website name', siteName),
      field('Box size buttons on the packing screen', choices, 'Separate with commas, for example 500,600'),
      saveSettings,
    ),
    h('div', { class: 'card' },
      h('h2', {}, 'Change log'),
      h('p', { class: 'muted small' }, 'Box size changes, deleted history, people and settings. Inventory and custom order changes are on the History page.'),
      log.length
        ? h('ul', { class: 'plain history-list' }, log.map((r) =>
            h('li', {}, h('span', { class: 'when' }, `${formatWhen(r.created_at)} · ${r.employee_name || ''}`), h('div', {}, noTimes(r.description)))))
        : h('p', { class: 'muted center' }, 'Nothing yet.'),
    ),
  );
}
