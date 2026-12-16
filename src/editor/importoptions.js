// SPDX-License-Identifier: MIT OR Apache-2.0
// File ▸ Import ▸ Import options…: how files come in, kept between sessions (preferences import.*).

import { t } from './i18n.js';
import { button, dialog } from './ui.js';
import { h, select } from './widgets.js';

const row = (label, hint, control) => h('div', { class: 'pref-row' }, h('div', null, h('div', { class: 'pref-label' }, label), hint ? h('div', { class: 'pref-hint' }, hint) : null), control);
const check = (app, key) => h('input', { type: 'checkbox', checked: app.prefs.get(key), onchange: (e) => app.prefs.set(key, e.target.checked) });

/** Opens the Import options dialog. */
export function openImportOptions(app) {
  const done = button(t('Done'), { kind: 'primary', onclick: () => close() });
  const { body, close } = dialog({ title: t('Import options'), subtitle: t('Used by every import from now on, for every project.'), className: 'import-options', footer: [done] });
  body.append(
    h('h4', null, t('Photoshop (PSD)')),
    row(
      t('Clipped layers'),
      t('Layers clipped to the one below: painted into it, or parts you can animate, clipped by a mask.'),
      select([['bake', t('Painted into the layer below')], ['parts', t('As parts, with a clipping mask')]], app.prefs.get('import.psdClipped'), (v) => app.prefs.set('import.psdClipped', String(v))),
    ),
    row(t('Hidden layers'), t('Come in as hidden parts you can show later. Off: they are left out.'), check(app, 'import.psdHidden')),
    row(t('Groups as folders'), t('Each PSD group becomes a folder in Draw order.'), check(app, 'import.psdGroups')),
    row(t('Image folders from groups'), t('The images of each PSD group go into a folder in the Images list, nested like the groups.'), check(app, 'import.psdImageFolders')),
    h('h4', null, t('All imports')),
    row(t('Detect pixel art'), t('When the art is pixel art, the pixel grid is turned on and textures stay sharp.'), check(app, 'import.pixelArt')),
  );
}
