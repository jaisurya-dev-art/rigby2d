// SPDX-License-Identifier: MIT OR Apache-2.0
// The mesh panel's Weld section (weld.js): pair selected vertices with those of another mesh so both
// stay together, and list or remove the welds a mesh has.

import { statusMessage, t } from './i18n.js';
import { button, hint, section } from './ui.js';
import { h, select } from './widgets.js';
import { unweld, weldPlan, weldPreview, weldVertices, weldsOf } from './weld.js';

/** Ends setting up a weld (the form in the panel and the lines in the viewport). */
export function stopWelding(edit) {
  edit.welding = false;
  edit.weldPick = false;
  edit.weldTo = null;
  edit.weldPartner = null;
}

/** The Weld section for the mesh being edited (`e` is app.meshEdit). */
export function weldUi(app, e, att) {
  const doc = app.doc;
  const welds = weldsOf(doc, e.slot, att);
  const selection = e.selection ?? new Set();
  const free = [...selection].filter((v) => !welds.some((w) => w.vertex === v));
  const chosen = welds.filter((w) => selection.has(w.vertex));
  const remove = (list) => {
    unweld(doc, list.map((w) => w.index));
    app.setStatus(statusMessage('Unwelded {count} pair(s). Both meshes keep their weights and shapes', { count: list.length }));
    app.changed();
  };
  const listed = (chosen.length ? chosen : welds).slice(0, 12).map((w) => [
    h('button', { class: 'link-button', title: t('Select this vertex'), onclick: () => ((e.selection = new Set([w.vertex])), (e.selected = w.vertex), app.changed()) }, `${w.vertex} ↔ ${doc.slots[w.other.slot].name} ${w.otherVertex}`),
    h('div', { class: 'cell' }, h('button', { title: t('Removes this weld. Both meshes keep what they have'), onclick: () => remove([w]) }, t('Unweld'))),
  ]);
  const content = [];
  if (welds.length) {
    content.push(
      hint(t('Welded vertices share their place, bones, weights and corrective shapes. Edit either side and the other follows.')),
      h('div', { class: 'grid' }, listed),
    );
  }
  if (e.welding) content.push(...form(app, e, att, free));
  else {
    if (!welds.length) content.push(hint(t('Keeps vertices of two meshes together, like the seam of a sleeve at the elbow. Select them on this mesh, then choose the other one.')));
    content.push(
      h(
        'div',
        { class: 'buttons' },
        button(t('Weld selected…'), { disabled: !free.length, title: free.length ? undefined : t('Select the vertices to weld first'), onclick: () => ((e.welding = true), app.changed()) }),
        welds.length ? button(chosen.length ? t('Unweld selected ({count})', { count: chosen.length }) : t('Unweld all ({count})', { count: welds.length }), { onclick: () => remove(chosen.length ? chosen : welds) }) : null,
      ),
    );
  }
  return section(t('Weld'), content, { id: 'mesh-weld', open: true });
}

/** Choosing the other mesh, the pairs and the side that stays as it is. */
function form(app, e, att, free) {
  const doc = app.doc;
  const cancel = button(t('Cancel'), { onclick: () => (stopWelding(e), app.changed()) });
  const { target, targets, pairs } = weldPlan(doc, e, att);
  if (!targets.length) return [hint(t('There is no other mesh to weld to. Turn the other image into a mesh first.')), h('div', { class: 'buttons' }, cancel)];
  if (!free.length) return [hint(t('Select the vertices to weld first')), h('div', { class: 'buttons' }, cancel)];
  const here = { slot: e.slot, att };
  const other = !!e.weldFromOther;
  const list = pairs.map((p) => [p.vertex, p.other]);
  const see = other ? weldPreview(doc, target, here, list.map(([a, b]) => [b, a])) : weldPreview(doc, here, target, list);
  const follower = doc.slots[other ? e.slot : target.slot].name;
  const changes = [
    see.moved ? t('place ({count})', { count: see.moved }) : null,
    see.weights ? t('weights ({count})', { count: see.weights }) : null,
    see.shapes ? t('corrective shapes ({count})', { count: see.shapes }) : null,
    see.timing ? t('key times and easing ({count})', { count: see.timing }) : null,
  ].filter(Boolean);
  const key = (x) => `${x.slot}/${x.att.name}`;
  return [
    h(
      'div',
      { class: 'grid' },
      h('label', null, t('Weld to')),
      h('div', { class: 'cell' }, select(targets.map((x) => [key(x), doc.slots[x.slot].name]), key(target), (v) => {
        const x = targets.find((y) => key(y) === v);
        e.weldTo = { slot: x.slot, name: x.att.name };
        e.weldPartner = null;
        app.changed();
      })),
      pairs.slice(0, 12).map((p) => [h('label', null, `${p.vertex} ↔ ${p.other}`), h('div', { class: 'cell small weak' }, `${p.distance.toFixed(1)} px`)]),
      h('label', null, t('Keep')),
      h(
        'div',
        { class: 'cell' },
        h(
          'span',
          { class: 'segmented', title: t('The side that stays as it is. The other one takes its place, weights and corrective shapes') },
          h('button', { class: other ? '' : 'active', onclick: () => ((e.weldFromOther = false), app.changed()) }, t('This mesh')),
          h('button', { class: other ? 'active' : '', onclick: () => ((e.weldFromOther = true), app.changed()) }, doc.slots[target.slot].name),
        ),
      ),
    ),
    pairs.length > 12 ? hint(t('and {count} more', { count: pairs.length - 12 })) : null,
    hint(changes.length ? t('Changes on {name}: {changes}.', { name: follower, changes: changes.join(', ') }) : t('Both sides already match. Nothing changes until you edit one.')),
    free.length === 1
      ? button(e.weldPick ? t('Click a vertex of the other mesh') : t('Pick the other vertex'), { icon: 'crosshair', onclick: () => ((e.weldPick = !e.weldPick), app.changed()) })
      : null,
    h(
      'div',
      { class: 'buttons' },
      button(t('Weld {count} pair(s)', { count: pairs.length }), {
        kind: 'primary',
        disabled: !pairs.length,
        onclick: () => {
          const error = other ? weldVertices(doc, target, here, list.map(([a, b]) => [b, a])) : weldVertices(doc, here, target, list);
          if (!error) stopWelding(e);
          app.setStatus(error ? statusMessage(error) : statusMessage('Welded {count} pair(s). Editing either mesh now edits both sides', { count: list.length }));
          app.changed();
        },
      }),
      cancel,
    ),
  ];
}
