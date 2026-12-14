// SPDX-License-Identifier: MIT OR Apache-2.0
// Edit ▸ Preferences (Ctrl+,): the editor's settings in pages (Interface, Editing, Files and
// recovery, Add-ons). Values live in prefs.js, or in the settings the menus already keep (shortcut
// set, viewport drawing, default workspace).

import { isDesktop } from './platform.js';
import { dialog, openShortcuts } from './helpui.js';
import { PRESETS, newCustom } from './keymap.js';
import { saveSetting } from './app.js';
import { WORKSPACES } from './workspaces.js';
import { PREFS } from './prefs.js';
import { h, select } from './widgets.js';
import { renderAddonsPage } from './addonui.js';
import { LANGUAGES, t } from './i18n.js';
import { icon } from './icons.js';
import { allThemes } from './themes.js';
import { openThemes, savedTheme, useTheme } from './themeui.js';

/** Applies the interface scale (desktop: the window's zoom, like Blender's resolution scale). */
export async function applyInterfaceScale(app) {
  if (!isDesktop) return;
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  await getCurrentWebview()
    .setZoom(app.prefs.get('interface.scale'))
    .catch(() => {});
}

/** A labelled row: label and hint on the left, the control on the right. */
const row = (label, hint, control) => h('div', { class: 'pref-row' }, h('div', null, h('div', { class: 'pref-label' }, t(label)), hint ? h('div', { class: 'pref-hint' }, t(hint)) : null), control);

/** A choice: the editor's shared dropdown (values come back as strings, as preferences store them). */
const choice = (options, value, onChange) => select(options, value, (v) => onChange(String(v)));

/** The shortcut set, and Customize… to change any shortcut (the choice updates when it closes). */
function shortcutControl(app) {
  const wrap = h('span', { class: 'pref-shortcuts' });
  const draw = () =>
    wrap.replaceChildren(
      choice(Object.entries(PRESETS).map(([id, p]) => [id, t(p.label)]), app.keymap, (v) => app.setKeymap(v)),
      h(
        'button',
        {
          onclick: () => {
            if (!app.customKeymap) app.setCustomKeymap(newCustom(app.keymap));
            else app.setKeymap('custom');
            openShortcuts(app, { onClose: draw });
            draw();
          },
        },
        t('Customize…'),
      ),
    );
  draw();
  return wrap;
}

/** The theme, and Themes… to make or import one (the choice updates when it closes). */
function themeControl(app) {
  const wrap = h('span', { class: 'pref-shortcuts' });
  const draw = () =>
    wrap.replaceChildren(
      choice(
        allThemes(app.prefs.get('themes.custom')).map((th) => [th.id, th.custom ? th.name : t(th.name)]),
        savedTheme(app).id,
        (v) => useTheme(app, v),
      ),
      h('button', { onclick: () => openThemes(app, { onClose: draw }) }, t('Themes…')),
    );
  draw();
  return wrap;
}

function checkbox(value, onChange) {
  return h('input', { type: 'checkbox', checked: value, onchange: (e) => onChange(e.target.checked) });
}

function number(app, key, unit) {
  const def = PREFS[key];
  return h(
    'span',
    { class: 'pref-number' },
    h('input', {
      type: 'number',
      min: def.min,
      max: def.max,
      value: app.prefs.get(key),
      onchange: (e) => {
        app.prefs.set(key, Number(e.target.value));
        e.target.value = app.prefs.get(key);
      },
    }),
    unit ? h('span', { class: 'weak' }, ` ${unit}`) : null,
  );
}

/** Interface scale as a slider (5% steps); the window zooms when the slider is let go. */
function scaleSlider(app) {
  const def = PREFS['interface.scale'];
  const pct = (v) => `${Math.round(v * 100)}%`;
  const label = h('span', { class: 'pref-scale-value' }, pct(app.prefs.get('interface.scale')));
  const input = h('input', {
    type: 'range',
    min: def.min,
    max: def.max,
    step: 0.05,
    value: app.prefs.get('interface.scale'),
    oninput: (e) => (label.textContent = pct(Number(e.target.value))),
    onchange: (e) => {
      app.prefs.set('interface.scale', Number(e.target.value));
      applyInterfaceScale(app);
    },
  });
  return h('span', { class: 'pref-scale' }, input, label);
}

const PAGES = [
  {
    id: 'general',
    label: 'General',
    render: (app) => [
      row(
        t('Language'),
        t('The language of the whole editor.'),
        choice([['', t('System ({language})', { language: navigator.language })], ...LANGUAGES], app.prefs.get('interface.language'), (v) => app.prefs.set('interface.language', v)),
      ),
      row('Welcome screen', 'Show the welcome screen when the editor starts.', checkbox(app.prefs.get('general.welcome'), (v) => app.prefs.set('general.welcome', v))),
      isDesktop ? row('Splash animation', 'Play an animation on the splash screen, then start the editor with Start. Off: the logo shows and the editor opens by itself.', checkbox(app.prefs.get('general.splashArt'), (v) => app.prefs.set('general.splashArt', v))) : null,
      isDesktop ? row('Check for updates', 'Look for a new version when the editor starts and every few hours, and show it in the menu bar.', checkbox(app.prefs.get('updates.check'), (v) => app.prefs.set('updates.check', v))) : null,
    ],
  },
  {
    id: 'interface',
    label: 'Interface',
    render(app) {
      return [
        isDesktop
          ? row('Interface scale', 'Size of all text and controls.', scaleSlider(app))
          : row(t('Interface scale'), "In the browser, use the browser's zoom (Ctrl + and Ctrl −).", h('span')),
        row(t('Theme'), t('The editor\'s colours: Rigby Dark, Mammoth, Mantis, Rigby Light or your own.'), themeControl(app)),
        row(t('Keyboard shortcuts'), t('Keys as in Spine, keys that follow Blender, or your own.'), shortcutControl(app)),
        row(
          t('Viewport drawing'),
          t('Canvas 2D is slower, for graphics drivers that have trouble with WebGL.'),
          choice(
            [
              ['webgl', t('WebGL')],
              ['canvas', t('Canvas 2D')],
            ],
            app.renderer,
            (v) => {
              app.renderer = v;
              saveSetting('rigby.renderer', v);
              app.changed();
            },
          ),
        ),
        row(
          t('New projects'),
          t('The workspace File ▸ New starts in by default.'),
          choice(
            Object.values(WORKSPACES).map((w) => [w.id, t(w.label)]),
            localStorage.getItem('rigby.workspace') ?? 'game',
            (v) => saveSetting('rigby.workspace', v),
          ),
        ),
      ];
    },
  },
  {
    id: 'editing',
    label: 'Editing',
    render: (app) => [
      row('Undo steps', 'How many steps Undo can go back. More steps use more memory on large projects.', number(app, 'editing.undoSteps')),
      row(
        'Curve of new keys',
        'The curve a new bone key starts with. Change any key later in the dopesheet or the graph.',
        choice(
          [
            ['linear', t('Linear')],
            ['ease', t('Ease in-out')],
            ['stepped', t('Stepped')],
          ],
          app.prefs.get('editing.keyCurve'),
          (v) => app.prefs.set('editing.keyCurve', v),
        ),
      ),
    ],
  },
  {
    id: 'files',
    label: 'Files and recovery',
    render: (app) => [
      row(
        t('Backup versions'),
        t('Saving keeps the previous versions next to the file: walk.rigby1 is the last one, walk.rigby2 the one before. Open them with File ▸ Open. 0 keeps none.'),
        number(app, 'files.backups'),
      ),
      row('Auto-save', 'Keeps a copy of unsaved work in the recovery folder, offered back after a crash (File ▸ Recover).', checkbox(app.prefs.get('files.autosave'), (v) => app.prefs.set('files.autosave', v))),
      row(t('Auto-save every'), null, number(app, 'files.autosaveMinutes', t('minutes'))),
      row(
        t('Audio as sound events'),
        t('JSON and .skel exports turn audio tracks into events that play the sound, and write the sounds to an audio folder next to the skeleton.'),
        checkbox(app.prefs.get('export.soundEvents'), (v) => app.prefs.set('export.soundEvents', v)),
      ),
      isDesktop ? row('Reopen the last project', 'Opens the most recent project when the editor starts.', checkbox(app.prefs.get('files.reopenLast'), (v) => app.prefs.set('files.reopenLast', v))) : null,
    ],
  },
  { id: 'addons', label: 'Add-ons' },
];

let current = 'general';

/** Opens the Preferences dialog; `page` picks the page shown first. */
export function openPreferences(app, addons, page = current) {
  let offAddons = null;
  const { body } = dialog('prefs-dialog', t('Preferences'), t('Saved as you change them, for every project.'), { onClose: () => offAddons?.() });
  const nav = h('nav', { class: 'prefs-nav' });
  const content = h('div', { class: 'prefs-page' });
  const show = (id) => {
    current = id;
    offAddons?.();
    offAddons = null;
    for (const b of nav.children) b.classList.toggle('active', b.dataset.page === id);
    content.replaceChildren();
    const def = PAGES.find((p) => p.id === id);
    if (id === 'addons') offAddons = renderAddonsPage(addons, content);
    else content.append(...def.render(app).filter(Boolean));
  };
  const ICONS = { general: 'settings-2', interface: 'monitor', editing: 'keyboard', files: 'save', addons: 'puzzle' };
  for (const p of PAGES) nav.append(h('button', { 'data-page': p.id, onclick: () => show(p.id) }, icon(ICONS[p.id], 16), h('span', null, t(p.label))));
  const reset = h(
    'button',
    {
      class: 'prefs-reset',
      title: t('Put the preferences on this page back to their defaults'),
      onclick: () => {
        const prefix = { general: 'general.', interface: 'interface.', editing: 'editing.', files: 'files.' }[current];
        if (!prefix) return;
        for (const key of Object.keys(PREFS)) if (key.startsWith(prefix)) app.prefs.reset(key);
        if (current === 'interface') applyInterfaceScale(app);
        show(current);
      },
    },
    t('Reset page'),
  );
  body.append(h('div', { class: 'prefs-layout' }, h('div', { class: 'prefs-side' }, nav, reset), content));
  show(PAGES.some((p) => p.id === page) ? page : 'general');
}
