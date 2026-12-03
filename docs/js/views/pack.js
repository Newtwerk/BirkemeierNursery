// Pack Trees: the screen used on phones in the packing shed.
// Choose variety → box size → number of boxes → Save. Everything else is automatic.
import { api } from '../api.js?v=96af84f989ae';
import { session } from '../session.js?v=96af84f989ae';
import { h, fill, fmt, chip, textOn, toast, formatWhen, newRequestId, openDialog, boxesOf } from '../ui.js?v=96af84f989ae';
import { wantsCheer, showCheer } from '../cheer.js?v=96af84f989ae';

// "Today" on this phone, as YYYY-MM-DD (pickup dates are saved that way).
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function packView() {
  const showPickups = !!session.employee?.pickup_banner;
  const [mine, orderList] = await Promise.all([api.myPacking(), showPickups ? api.orders().catch(() => null) : null]);
  // Red banner (for people with "Pickup banner" in Settings): orders to pick up today
  // that are not packed yet. Worked out fresh each time the screen opens.
  const today = localToday();
  const dueToday = (orderList?.orders || []).filter((o) => o.status === 'not_packed' && !o.draft_by && o.pickup_date && o.pickup_date <= today && today <= (o.pickup_end || o.pickup_date));
  const pickupBanner = () =>
    dueToday.length > 0 &&
    h('a', { class: 'pickup-banner', href: '#/orders?show=all&sort=pickup' },
      `⚠ ${dueToday.length} unpacked order${dueToday.length === 1 ? '' : 's'} to pick up today`);
  const root = h('section', { class: 'pack' });

  // Remembered choices from this person's own past entries (stored on the server,
  // so they follow the person to any phone).
  const remembered = new Map(mine.remembered.map((r) => [r.variety_id, r]));
  const last = mine.recent[0];
  const state = {
    varietyId: last && session.variety(last.variety_id)?.active ? last.variety_id : null,
    boxSize: null,
    boxes: last?.boxes || 1,
    custom: false,
    customTrees: '',
    requestId: null, // kept while retrying the same entry so it can never be saved twice
    saving: false,
    // Once a variety is chosen it fills the top and the others hide; tap it to choose again.
    pickVariety: false,
  };

  function defaultBoxSize(varietyId) {
    const v = session.variety(varietyId);
    const r = remembered.get(varietyId);
    // A remembered size only counts if it was used after the standard size was last changed.
    if (r && r.created_at >= v.box_size_changed_at) return r.box_size;
    return v.standard_box_size;
  }
  if (state.varietyId) state.boxSize = defaultBoxSize(state.varietyId);

  function changed() {
    state.requestId = null;
    draw();
  }

  function total() {
    if (state.custom) return Number(state.customTrees) || 0;
    return state.boxSize && state.boxes ? state.boxSize * state.boxes : 0;
  }

  async function save() {
    if (state.saving) return;
    const variety = session.variety(state.varietyId);
    if (!variety) return toast('Choose a variety first.', 'error');
    if (!total()) return toast(state.custom ? 'Enter the number of trees.' : 'Enter the number of boxes.', 'error');
    state.saving = true;
    draw();
    // Warn in red when this entry is identical to the most recent packing entry (by
    // anyone), so the same batch isn't added twice.
    if (!state.requestId) {
      const last = (await api.lastEntries().catch(() => null))?.packing;
      const same = last && last.variety_id === variety.id &&
        (state.custom ? last.box_size == null && last.trees === total() : last.box_size === state.boxSize && last.boxes === state.boxes);
      if (same) {
        const what = last.box_size ? boxesOf(last.boxes, last.box_size) : `${fmt(last.trees)} trees`;
        const ok = await openDialog({
          title: '⚠ Identical entry was just made',
          body: [
            h('div', { class: 'dup-warn' },
              h('p', {}, h('strong', {}, `${last.employee_name} added ${last.variety_name}: ${what}`)),
              h('p', {}, formatWhen(last.created_at)),
              h('p', {}, 'That was the last entry, and it is the same as this one.')),
            h('p', { class: 'muted small' }, 'Only add it if it is a different batch.'),
          ],
          confirmLabel: 'Yes, save anyway',
          danger: true,
          className: 'dup-dialog',
        });
        if (!ok) {
          state.saving = false;
          draw();
          return toast('Not saved');
        }
      }
    }
    state.requestId ||= newRequestId();
    const body = state.custom
      ? { request_id: state.requestId, variety_id: variety.id, custom_trees: Number(state.customTrees) }
      : { request_id: state.requestId, variety_id: variety.id, box_size: state.boxSize, boxes: state.boxes };
    try {
      await api.pack(body);
      toast(`Saved ✓ ${fmt(total())} ${variety.name}`);
      if (wantsCheer(session.employee)) showCheer();
      if (!state.custom) remembered.set(variety.id, { box_size: state.boxSize, boxes: state.boxes, created_at: new Date().toISOString() });
      state.requestId = null;
      state.custom = false;
      state.customTrees = '';
      const fresh = await api.myPacking().catch(() => null);
      if (fresh) Object.assign(mine, { recent: fresh.recent, everyone: fresh.everyone });
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      state.saving = false;
      draw();
    }
  }

  async function makeStandard(variety, size) {
    await openDialog({
      title: `Change ${variety.name} standard box size?`,
      body: h('p', {}, `New entries and new bank box orders for ${variety.name} will use ${fmt(size)} trees per box. Past entries keep their own size.`),
      confirmLabel: `Use ${fmt(size)}`,
      onConfirm: async () => {
        await api.setBoxSize(variety.id, size);
        variety.standard_box_size = size;
        variety.box_size_changed_at = new Date().toISOString();
        toast(`${variety.name} standard is now ${fmt(size)}`);
        draw();
      },
    });
  }

  // "Show McDonald custom orders (4)": orders whose custom tote is mostly this variety.
  const customCounts = new Map();
  function customOrdersBtn(variety) {
    const n = customCounts.get(variety.id);
    if (n === undefined) {
      customCounts.set(variety.id, null);
      api.customOrders(variety.id).then((r) => { customCounts.set(variety.id, r.orders.length); draw(); }).catch(() => {});
    }
    return h('a', { class: 'show-custom', href: `#/pack/custom?v=${variety.id}` },
      `Show ${variety.name} custom orders`, typeof n === 'number' ? ` (${n})` : '');
  }

  function draw() {
    const variety = session.variety(state.varietyId);
    const sizes = new Set(session.boxSizeChoices());
    if (variety) sizes.add(variety.standard_box_size);
    if (state.boxSize) sizes.add(state.boxSize);

    fill(root,
      pickupBanner(),
      h('h2', { class: 'step' }, '1. Variety'),
      variety && !state.pickVariety
        ? h('button', {
          class: 'variety-btn variety-chosen',
          style: { background: variety.color_hex, color: textOn(variety.color_hex) },
          onclick: () => { state.pickVariety = true; draw(); },
        }, variety.name, h('small', {}, 'Tap to change variety'))
        : h(
        'div',
        { class: 'variety-grid' },
        session.activeVarieties().map((v) =>
          h(
            'button',
            {
              class: 'variety-btn' + (v.id === state.varietyId ? ' selected' : ''),
              style: { background: v.color_hex, color: textOn(v.color_hex) },
              'aria-pressed': v.id === state.varietyId ? 'true' : 'false',
              onclick: () => {
                state.varietyId = v.id;
                state.boxSize = defaultBoxSize(v.id);
                state.pickVariety = false;
                changed();
              },
            },
            v.name,
          ),
        ),
      ),

      variety && !state.pickVariety && customOrdersBtn(variety),
      variety &&
        h(
          'div',
          {},
          h('h2', { class: 'step' }, '2. Box size'),
          h(
            'div',
            { class: 'seg' },
            [...sizes].sort((a, b) => a - b).map((size) =>
              h(
                'button',
                {
                  class: !state.custom && state.boxSize === size ? 'selected' : '',
                  onclick: () => {
                    state.custom = false;
                    state.boxSize = size;
                    changed();
                  },
                },
                fmt(size),
                size === variety.standard_box_size && h('small', {}, 'standard'),
              ),
            ),
            h('button', { class: state.custom ? 'selected' : '', onclick: () => { state.custom = true; changed(); } }, 'Custom', h('small', {}, 'any amount')),
          ),
          !state.custom &&
            state.boxSize !== variety.standard_box_size &&
            session.can('can_pack') &&
            h('button', { class: 'link', onclick: () => makeStandard(variety, state.boxSize) }, `Make ${fmt(state.boxSize)} the standard for ${variety.name}`),

          state.custom
            ? h(
                'div',
                {},
                h('h2', { class: 'step' }, '3. Number of trees'),
                h('input', {
                  class: 'big-input',
                  type: 'number',
                  inputMode: 'numeric',
                  min: 1,
                  placeholder: 'Trees',
                  value: state.customTrees,
                  oninput: (e) => {
                    state.customTrees = e.target.value.replace(/\D/g, '');
                    state.requestId = null;
                    updateTotal();
                  },
                }),
              )
            : h(
                'div',
                {},
                h('h2', { class: 'step' }, '3. Number of boxes'),
                h(
                  'div',
                  { class: 'stepper' },
                  h('button', { 'aria-label': 'One less', onclick: () => { state.boxes = Math.max(1, (state.boxes || 1) - 1); changed(); } }, '−'),
                  h('input', {
                    type: 'number',
                    inputMode: 'numeric',
                    min: 1,
                    value: state.boxes || '',
                    oninput: (e) => {
                      state.boxes = Math.max(0, parseInt(e.target.value, 10) || 0);
                      state.requestId = null;
                      updateTotal();
                    },
                  }),
                  h('button', { 'aria-label': 'One more', onclick: () => { state.boxes = (state.boxes || 0) + 1; changed(); } }, '+'),
                ),
              ),
        ),

      h(
        'div',
        { class: 'save-bar' },
        h('button', { class: 'btn primary huge', id: 'save-btn', disabled: state.saving || !variety, onclick: save }),
      ),

      recentList(),
    );
    updateTotal();
  }

  // The button shows exactly what will be saved, e.g. "Finish packing McDonald" / "4 boxes of 500 = 2,000 trees".
  function updateTotal() {
    const btn = root.querySelector('#save-btn');
    const variety = session.variety(state.varietyId);
    if (!btn) return;
    if (state.saving) return fill(btn, 'Saving…');
    if (!variety) return fill(btn, 'Choose a variety');
    const detail = state.custom ? `${fmt(total())} trees (custom)` : `${boxesOf(state.boxes || 0, state.boxSize)} = ${fmt(total())} trees`;
    fill(btn, `Finish packing ${variety.name}`, h('span', { class: 'save-total' }, detail));
  }

  // Entries of one variety by one person within 2 minutes of each other (the server
  // gives them the same group) show as one line, e.g. "3 boxes of 500 + 346 trees".
  // Corrected entries stay on their own. Oldest part first.
  function combine(list) {
    const groups = new Map();
    for (const e of list) {
      const key = e.superseded_by ? `x${e.id}` : `g${e.group_id || e.id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    return [...groups.values()].map((g) => g.sort((a, b) => a.id - b.id))
      .sort((a, b) => b[b.length - 1].id - a[a.length - 1].id);
  }

  function recentList() {
    // Recent packing by everyone, with who packed it.
    const list = mine.everyone || mine.recent;
    if (!list.length) return null;
    return h(
      'div',
      { class: 'recent' },
      h('h3', {}, 'Recent packing (everyone)'),
      h(
        'ul',
        { class: 'plain' },
        combine(list).slice(0, 15).map((g) => {
          const e = g[0];
          const parts = g.map((x) => (x.boxes ? boxesOf(x.boxes, x.box_size) : `${fmt(x.trees)} trees`));
          const trees = g.reduce((n, x) => n + x.trees, 0);
          const what = g.length === 1 && !e.boxes ? fmt(e.trees) : `${parts.join(' + ')} = ${fmt(trees)}`;
          return h(
            'li',
            { class: e.superseded_by ? 'struck' : '' },
            h('span', { class: 'when' }, formatWhen(e.created_at)),
            e.employee_name && h('strong', { class: 'who-packed' }, `${e.employee_name} `),
            chip(session.variety(e.variety_id)),
            ` ${what}`,
            e.superseded_by && h('small', {}, ' corrected'),
          );
        }),
      ),
      h('a', { href: '#/history', class: 'link' }, 'Made a mistake? Fix it in History'),
    );
  }

  draw();
  return root;
}
