// SPDX-License-Identifier: MIT OR Apache-2.0
// The Play controls of a state machine input, in the State machine panel's Inspector: which keys
// drive it in Play mode (playmode.js). An input with no keys set uses the guess from its name
// (playcontrols.js). Keys are kept in the work file only (doc.playControls).

import { RESERVED_KEYS, bindingKeys, bindingRows, bindingsFor, isCustom, keyLabel, withKey } from './playcontrols.js';
import { fieldRow, fields, hint, iconButton, section, segmented } from './ui.js';
import { dragValue, h } from './widgets.js';
import { t, tn } from './i18n.js';

const PART_LABELS = {
  keys: tn('Keys'),
  pos: tn('Higher'),
  neg: tn('Lower'),
  up: tn('Up'),
  down: tn('Down'),
  left: tn('Left'),
  right: tn('Right'),
};

/** The input waiting for a key ({ machine, input, row }), or null. */
let capturing = null;

/** Stores `binding` as input `name`'s keys (null goes back to the guess). */
function store(app, machine, name, binding) {
  const all = (app.doc.playControls ??= {});
  if (binding) (all[machine] ??= {})[name] = binding;
  else if (all[machine]) {
    delete all[machine][name];
    if (!Object.keys(all[machine]).length) delete all[machine];
  }
  app.changed();
}

/** Waits for the next key press and adds it to `row`. Escape cancels. */
function captureKey(app, m, input, binding, row, done) {
  capturing = { machine: m.name, input: input.name, row };
  const finish = (code) => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('pointerdown', onPointer, true);
    capturing = null;
    if (code) store(app, m.name, input.name, withKey(binding, row, code));
    done();
  };
  const onKey = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key) && !e.code) return;
    finish(e.key === 'Escape' || RESERVED_KEYS.has(e.code) ? null : e.code);
  };
  const onPointer = () => finish(null);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pointerdown', onPointer, true);
}

/** The Play controls section for input `input` of machine `m`. `refresh` redraws the panel. */
export function playControlsSection(app, m, input, refresh) {
  const custom = isCustom(app.doc.playControls, m.name, input.name);
  const all = bindingsFor(m, app.doc.playControls);
  const binding = all[input.name];
  if (!binding) return null;
  const set = (b) => store(app, m.name, input.name, b);
  const rows = [];
  for (const row of bindingRows(input, binding)) {
    const waiting = capturing && capturing.machine === m.name && capturing.input === input.name && capturing.row.part === row.part && capturing.row.value === row.value;
    const chips = row.keys.map((code) =>
      h(
        'span',
        { class: 'play-chip' },
        h('kbd', null, keyLabel(code)),
        iconButton('x', { size: 'sm', title: t('Remove {key}', { key: keyLabel(code) }), onclick: () => set(withKey(binding, row, code, true)) }),
      ),
    );
    const add = waiting
      ? h('span', { class: 'play-chip-wait', role: 'status' }, t('Press a key'))
      : iconButton('plus', {
          size: 'sm',
          title: t('Add a key'),
          onclick: () => {
            captureKey(app, m, input, binding, row, refresh);
            refresh();
          },
        });
    const label = row.value !== undefined ? row.value : t(PART_LABELS[row.part]);
    rows.push(fieldRow(label, h('span', { class: 'play-chips' }, ...chips, add)));
  }
  if (input.type === 'bool') {
    rows.push(
      fieldRow(
        t('Keys work'),
        segmented(
          [
            ['hold', t('Hold')],
            ['toggle', t('Toggle')],
          ],
          binding.mode,
          (mode) => set({ ...binding, mode }),
          { title: t('Hold: changes while a key is down. Toggle: each press flips it.') },
        ),
      ),
    );
  }
  if (input.type === 'number' || input.type === 'vector2') {
    rows.push(fieldRow(t('Ramp'), dragValue(binding.ramp, (v) => set({ ...binding, ramp: Math.max(0, v) }), { speed: 0.01, decimals: 2, min: 0, max: 10, suffix: ' s' })));
  }
  // A key on two inputs drives both: say which.
  const mine = new Set(bindingKeys(binding));
  const shared = Object.entries(all)
    .filter(([name, b]) => name !== input.name && bindingKeys(b).some((k) => mine.has(k)))
    .map(([name]) => name);
  const notes = [hint(custom ? t('Keys for Play mode (F5). Saved with the project, never exported.') : t('Guessed from the name. Change any key to set your own.'))];
  if (shared.length) notes.push(hint(t('Some keys also drive {names}.', { names: shared.join(', ') }), { tone: 'warning' }));
  return section(t('Play controls'), [fields(...rows), ...notes], {
    actions: custom ? iconButton('rotate-ccw', { size: 'sm', title: t('Back to the guessed keys'), onclick: () => set(null) }) : null,
  });
}
