// SPDX-License-Identifier: MIT OR Apache-2.0
// Play mode's settings, opened from the gear next to Play in the viewport toolbar: how the
// character moves (playmotion.js) and the stage (playstage.js). Both are kept in the work file only.

import { MOTION_DEFAULTS, groundedInputs, jumpInputs, motionFor, moveInputs, rootBoneOf } from './playmotion.js';
import { BACKGROUND_PREFIX, autoDummyDistance, characterBounds, hasHitbox, stageFor } from './playstage.js';
import { Pose } from '../core/pose.js';
import * as machineUi from './machineui.js';
import { decodeImage, stem } from './io.js';
import * as platform from './platform.js';
import { button, checkbox, fieldRow, fields, hint, iconButton, segmented } from './ui.js';
import { dragValue, h, popupMenu, select } from './widgets.js';
import { statusMessage, t } from './i18n.js';

/** The machine Play runs: the one chosen in the State machine panel, else the first. */
function machine(app) {
  const list = (app.doc.stateMachines?.machines ?? []).filter((m) => m && typeof m.name === 'string');
  const chosen = machineUi.selectedMachine?.();
  return list.find((m) => m.name === chosen) ?? list[0] ?? null;
}

/** Opens the settings at (x, y), the bottom left corner of the button that opened it. */
export function playSettingsPanel(app, x, y) {
  const node = h('div', { class: 'play-settings', onpointerdown: (e) => e.stopPropagation() });
  const redraw = () => node.replaceChildren(...content(app, redraw));
  redraw();
  popupMenu(x, y, [node]);
  // The viewport draws the stage while the panel is open, so backgrounds are set up by eye.
  app.stagePreview = node;
  // The panel opens upward from the toolbar at the bottom of the viewport, inside the window.
  const menu = node.closest('.popup');
  if (menu) {
    menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(4, y - menu.offsetHeight - 40)}px`;
  }
}

function content(app, redraw) {
  const m = machine(app);
  const changed = () => {
    app.changed();
    redraw();
  };
  const out = [h('div', { class: 'play-settings-title' }, t('Play settings'))];
  // Movement, per machine.
  out.push(h('div', { class: 'play-settings-subtitle' }, m ? t('Movement of {name}', { name: m.name }) : t('Movement')));
  if (!m) out.push(hint(t('Play mode needs a state machine. Add one in the State machine panel.')));
  else {
    const s = motionFor(m, app.doc.playMotion);
    const set = (key, value) => {
      const all = (app.doc.playMotion ??= {});
      (all[m.name] ??= {})[key] = value;
      changed();
    };
    const choose = (list, key) =>
      select([['', t('None')], ...list.map((i) => [i.name, i.name])], s[key] ?? '', (v) => set(key, v));
    const rows = [
      fieldRow(
        t('Moves'),
        segmented(
          [
            ['inPlace', t('In place')],
            ['input', t('By input')],
            ['root', t('Root motion')],
          ],
          s.mode,
          (v) => set('mode', v),
          { title: t('In place: it animates where it stands. By input: its inputs move it on the stage. Root motion: its animations move it, as far as they step.') },
        ),
      ),
    ];
    if (s.mode !== 'inPlace') {
      const number = (key, opts) => dragValue(s[key], (v) => set(key, Math.max(0, v)), { speed: 5, decimals: 0, min: 0, ...opts });
      const guessed = rootBoneOf(app.doc, { bone: null });
      if (s.mode === 'root') {
        rows.push(
          fieldRow(
            t('Root bone'),
            Object.assign(
              select([['', guessed >= 0 ? t('Guess ({name})', { name: app.doc.bones[guessed].name }) : t('None')], ...app.doc.bones.map((b) => [b.name, b.name])], s.bone ?? '', (v) => set('bone', v)),
              { title: t('The bone whose keyed movement moves the character. It stays in place in the pose.') },
            ),
          ),
        );
      }
      rows.push(
        fieldRow(t('Direction'), choose(moveInputs(m), 'move')),
        s.mode === 'input' ? fieldRow(t('Speed'), number('speed', { suffix: ' /s' })) : null,
        fieldRow(t('Jump'), choose(jumpInputs(m), 'jump')),
        fieldRow(t('Jump speed'), number('jumpSpeed', { suffix: ' /s' })),
        fieldRow(t('Gravity'), number('gravity', { speed: 10, suffix: ' /s²' })),
        fieldRow(t('Grounded'), choose(groundedInputs(m), 'grounded')),
        fieldRow('', checkbox(t('Face the way it moves'), s.face, (v) => set('face', v))),
      );
    }
    out.push(fields(...rows.filter(Boolean)));
    if (s.mode !== 'inPlace') {
      const custom = app.doc.playMotion?.[m.name];
      out.push(
        h(
          'div',
          { class: 'play-settings-actions' },
          hint(t('Grounded is set by Play mode when the character lands.')),
          custom
            ? button(t('Reset'), {
                size: 'sm',
                kind: 'ghost',
                title: t('Back to the guessed inputs and the default numbers'),
                onclick: () => {
                  app.doc.playMotion[m.name] = { mode: s.mode };
                  changed();
                },
              })
            : null,
        ),
      );
    }
  }
  // The stage, for every machine.
  const stage = stageFor(app.doc.playStage);
  const hitbox = hasHitbox(app.doc);
  const setStage = (key, value) => {
    app.doc.playStage = { ...(app.doc.playStage ?? {}), [key]: value };
    changed();
  };
  out.push(h('div', { class: 'play-settings-sep' }), h('div', { class: 'play-settings-subtitle' }, t('Stage')));
  out.push(
    fields(
      fieldRow('', checkbox(t('Ground'), stage.ground, (v) => setStage('ground', v), { title: t('A ground line under the character, where it lands') })),
      fieldRow('', checkbox(t('Camera follows'), stage.follow, (v) => setStage('follow', v), { title: t('The view follows the character when it moves') })),
      fieldRow(
        '',
        checkbox(t('Hitboxes'), stage.hitboxes, (v) => setStage('hitboxes', v), {
          title: t('Shows the bounding boxes: red ones deal hits (names starting with hit, attack or weapon), blue ones take them'),
        }),
      ),
      fieldRow('', checkbox(t('Dummy'), stage.dummy, (v) => setStage('dummy', v), { title: t('A target to walk up to and hit. It flinches when a hitbox touches it.') })),
      stage.dummy && hitbox
        ? fieldRow(
            t('Distance'),
            Object.assign(dragValue(stage.dummyDistance ?? autoDummyDistance(characterBounds(app.doc, new Pose(app.doc))), (v) => setStage('dummyDistance', v), { speed: 5, decimals: 0 }), {
              title: t('How far in front of the character the dummy stands'),
            }),
            stage.dummyDistance !== null ? button(t('Auto'), { size: 'sm', kind: 'ghost', title: t('Just clear of the character, from its size'), onclick: () => setStage('dummyDistance', null) }) : null,
          )
        : null,
    ),
  );
  out.push(
    fields(
      fieldRow(
        t('Input buffer'),
        Object.assign(dragValue(stage.buffer, (v) => setStage('buffer', Math.min(2, Math.max(0, v))), { speed: 0.01, decimals: 2, min: 0, max: 2, suffix: ' s' }), {
          title: t('How long a pressed trigger waits when the machine cannot take it yet, as games buffer input. 0 turns it off.'),
        }),
      ),
    ),
  );
  if (stage.dummy && !hitbox) out.push(hint(t('The dummy stands when the rig has a hitbox: a bounding box named hit, attack or weapon.')));
  const setBackgrounds = (list) => setStage('backgrounds', list);
  const rows = stage.backgrounds.map((b, i) => {
    const update = (key, value) => setBackgrounds(stage.backgrounds.map((x, k) => (k === i ? { ...x, [key]: value } : x)));
    return h(
      'div',
      { class: 'play-bg' },
      h(
        'div',
        { class: 'play-bg-head' },
        h('span', { class: 'play-bg-name', title: b.image }, b.image.slice(BACKGROUND_PREFIX.length) || b.image),
        iconButton('arrow-up', { size: 'sm', title: t('Draw in front'), disabled: i === stage.backgrounds.length - 1, onclick: () => setBackgrounds(swap(stage.backgrounds, i, i + 1)) }),
        iconButton('trash-2', { size: 'sm', title: t('Remove the background'), onclick: () => setBackgrounds(stage.backgrounds.filter((_, k) => k !== i)) }),
      ),
      fields(
        fieldRow(t('Parallax'), dragValue(b.parallax, (v) => update('parallax', Math.min(1, Math.max(0, v))), { speed: 0.01, decimals: 2, min: 0, max: 1 })),
        fieldRow(t('Bottom'), dragValue(b.y, (v) => update('y', v), { speed: 1, decimals: 0 })),
        fieldRow(t('Scale'), dragValue(b.scale, (v) => update('scale', Math.max(0.01, v)), { speed: 0.01, decimals: 2, min: 0.01 })),
      ),
    );
  });
  out.push(
    h('div', { class: 'play-settings-subtitle' }, t('Backgrounds')),
    rows.length ? h('div', { class: 'play-bgs' }, rows) : hint(t('Images behind the character. Parallax 1 moves with the ground, 0 stays put.')),
    h(
      'div',
      { class: 'play-settings-actions' },
      button(t('Add background'), {
        size: 'sm',
        icon: 'image-plus',
        onclick: async () => {
          const files = (await app.guard(() => platform.pickImportFiles(t('Images'), ['png', 'jpg', 'jpeg', 'webp'], true))) ?? [];
          const added = [];
          for (const f of files) {
            try {
              const canvas = await decodeImage(f.bytes);
              const name = unique(app, `${BACKGROUND_PREFIX}${stem(f.name)}`);
              app.images.insert(name, canvas);
              added.push({ image: name, parallax: 0.5, y: 0, scale: 1 });
            } catch (e) {
              app.setStatus(statusMessage('Could not read {file}: {error}', { file: f.name, error: String(e?.message ?? e) }));
            }
          }
          if (added.length) setBackgrounds([...stageFor(app.doc.playStage).backgrounds, ...added]);
        },
      }),
    ),
  );
  return out;
}

const swap = (list, i, j) => {
  const out = list.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
};

/** `name`, or `name 2`, `name 3`… so a new image never replaces another. */
function unique(app, name) {
  if (!app.images.get(name)) return name;
  for (let n = 2; ; n++) if (!app.images.get(`${name} ${n}`)) return `${name} ${n}`;
}
