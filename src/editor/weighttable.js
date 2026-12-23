// SPDX-License-Identifier: MIT OR Apache-2.0
// The mesh panel's table of exact weights: every bone of the selected vertices with its value to type,
// a lock, and buttons to add or remove bones. Values always add up to 100%: the bones that were not
// typed make room for the one that is (shareWeight in weightops.js).

import { statusMessage, t } from './i18n.js';
import { editWeights } from './meshdata.js';
import { button, hint, iconButton, section } from './ui.js';
import { normalizeWeights, shareWeight, weightRows, withoutBone } from './weightops.js';
import { dragValue, h, select } from './widgets.js';

// Locks, and bones added at 0%, last while the same vertices are selected. Kept here and not in
// app.meshEdit, which is shared with detached windows as plain data.
let table = { key: '' };

/** The section for the mesh being edited (`e` is app.meshEdit). */
export function weightTableUi(app, e, att) {
  const doc = app.doc;
  const vertices = [...(e.selection ?? [])].filter((v) => att.weights[v]).sort((a, b) => a - b);
  const wrap = (content) => section(t('Vertex weights'), content, { id: 'mesh-weight-table', open: true });
  if (!vertices.length) return wrap([hint(e.mode === 'vertices' ? t('Select a vertex to see and type the weight of each of its bones.') : t('Select vertices in Vertices mode to see and type the weight of each of their bones.'))]);

  const key = JSON.stringify([app.docEpoch, e.slot, e.name, vertices]);
  if (table.key !== key) table = { key, locked: new Set(), extra: new Set(), focus: null };
  const { locked, extra } = table;
  for (const bone of extra) if (!doc.bones[bone]) extra.delete(bone); // undo can take a bone away
  // A drag calls back many times: each one starts from the weights the drag began with.
  const start = vertices.map((v) => att.weights[v].map(({ bone, weight }) => ({ bone, weight })));
  const rows = weightRows(att.weights, vertices, extra);
  const change = (fn) => {
    editWeights(doc, e.slot, att, (state) => vertices.forEach((v, i) => (state.weights[v] = fn(start[i]))));
    app.changed();
  };
  const percent = (v) => Math.round(v * 1e4) / 100;
  const show = (r) => `${r.mixed ? '~' : ''}${percent(r.weight)}%`;
  const inputs = new Map();
  const held = new Set(locked);
  const type = (bone, value) => {
    for (const r of rows) extra.add(r.bone); // a bone at 0% keeps its row until it is removed
    change((list) => shareWeight(list, bone, value, held));
    // Locked values that had to give way are no longer what was typed. The other fields follow a drag.
    locked.clear();
    for (const now of weightRows(att.weights, vertices, extra)) {
      const before = rows.find((r) => r.bone === now.bone);
      if (now.bone === bone || (held.has(now.bone) && before && Math.abs(now.weight - before.weight) < 5e-5)) locked.add(now.bone);
      if (now.bone !== bone && inputs.has(now.bone)) inputs.get(now.bone).value = show(now);
    }
  };
  // Tab goes from value to value. The panel is drawn again in between, so the next field is remembered.
  const field = (r, i) => {
    const input = dragValue(percent(r.weight), (v) => type(r.bone, v / 100), { speed: 0.5, min: 0, max: 100, decimals: 2, format: (v) => show({ weight: v / 100, mixed: r.mixed }) });
    input.setAttribute('aria-label', doc.bones[r.bone].name);
    input.addEventListener('keydown', (ev) => {
      const next = rows[i + (ev.shiftKey ? -1 : 1)];
      if (ev.key !== 'Tab' || !next) return;
      ev.preventDefault();
      table.focus = next.bone;
      input.blur();
      app.changed();
    });
    if (table.focus === r.bone) {
      table.focus = null;
      queueMicrotask(() => input.focus());
    }
    inputs.set(r.bone, input);
    return input;
  };
  const total = start.map((list) => list.reduce((s, w) => s + w.weight, 0));
  const even = total.every((s) => Math.abs(s - 1) < 5e-5);
  const free = doc.bones.map((b, i) => [i, b.name]).filter(([i]) => !rows.some((r) => r.bone === i));

  return wrap([
    hint(vertices.length === 1 ? t('Vertex {index}. The bones you have not typed share the rest.', { index: vertices[0] }) : t('{count} vertices. A value you type is set on all of them.', { count: vertices.length })),
    rows.some((r) => r.mixed) ? hint(t('They differ, so ~ marks an average.')) : null,
    h(
      'div',
      { class: 'grid' },
      rows.map((r, i) => [
        h('label', null, h('button', { class: 'weight-bone', title: t('Paint with this bone'), onclick: () => ((e.bone = r.bone), app.changed()) }, doc.bones[r.bone].name)),
        h(
          'div',
          { class: 'cell' },
          field(r, i),
          iconButton(locked.has(r.bone) ? 'lock' : 'lock-open', {
            size: 'sm',
            active: locked.has(r.bone),
            title: locked.has(r.bone) ? t('Stays as it is while you type the others. Click to let it change') : t('Changes to make room for the others. Click to keep it'),
            onclick: () => (locked.has(r.bone) ? locked.delete(r.bone) : locked.add(r.bone), app.changed()),
          }),
          iconButton('x', {
            size: 'sm',
            disabled: rows.length === 1,
            title: rows.length === 1 ? t('A vertex needs at least one bone') : t('Remove this bone. The others share its weight'),
            onclick: () => {
              extra.delete(r.bone);
              locked.delete(r.bone);
              change((list) => withoutBone(list, r.bone));
              if (att.weights.some((l, v) => vertices.includes(v) && l.some((w) => w.bone === r.bone))) app.setStatus(statusMessage('{bone} stays on vertices that have no other bone', { bone: doc.bones[r.bone].name }));
            },
          }),
        ),
      ]),
      h('label', null, t('Total')),
      h(
        'div',
        { class: 'cell' },
        h('span', { class: even ? 'small weak' : 'small error' }, total.length > 1 && !even ? t('not 100% everywhere') : `${percent(total[0])}%`),
        button(t('Normalize'), { size: 'sm', disabled: even, title: even ? t('Already adds up to 100%') : t('Makes every vertex add up to 100%'), onclick: () => change((list) => { const one = [list.map((w) => ({ ...w }))]; normalizeWeights(one); return one[0]; }) }),
      ),
    ),
    free.length ? select([['', t('Add a bone…')], ...free], '', (bone) => bone !== '' && (extra.add(Number(bone)), app.changed())) : null,
  ]);
}
