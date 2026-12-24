// SPDX-License-Identifier: MIT OR Apache-2.0
// Tools ▸ Get runtimes: every engine runtime, downloaded straight from the release that matches
// this editor (so exports and runtimes always agree), or installed into a Godot or Cocos project.

import { LINKS, VERSION, dialog } from './helpui.js';
import { statusMessage, t } from './i18n.js';
import { engineIcon, icon } from './icons.js';
import { fetchBytes, isDesktop, openExternal, pickFolder, saveDownload, writeFilesTo } from './platform.js';
import { h } from './widgets.js';
import { unzip } from './zip.js';

/** The release this editor belongs to (the latest release for development builds). */
const release = (file) => (VERSION ? `${LINKS.repo}/releases/download/v${VERSION}/${file}` : `${LINKS.repo}/releases/latest/download/${file}`);
const V = VERSION || 'latest';

/** The Godot library for the computer the editor runs on. */
function godotPlatform() {
  const p = `${navigator.userAgentData?.platform ?? ''} ${navigator.platform ?? ''} ${navigator.userAgent}`.toLowerCase();
  if (p.includes('mac')) return 'macos';
  if (p.includes('linux') && !p.includes('android')) return 'linux-x64';
  return 'windows-x64';
}

const PLATFORM_NAMES = { 'windows-x64': 'Windows', macos: 'macOS', 'linux-x64': 'Linux' };
const UNITY_GIT = `${LINKS.repo}.git?path=/runtimes/unity/com.rigby2d.unity${VERSION ? `#v${VERSION}` : ''}`;
/** Defold dependency URL: a library zip that Defold's build server compiles for every platform. */
const DEFOLD_LIBRARY = release('rigby2d-defold.zip');
const docs = (section) => `${LINKS.docs}runtimes.html#${section}`;

export function openRuntimes(app) {
  const { body } = dialog('runtimes-dialog', t('Get runtimes'), t('Play your exports in games and apps. These runtimes match this editor ({version}).', { version: VERSION || 'dev' }));
  const status = (text) => app.setStatus(text);

  /** Runs `fn` with the button showing progress. */
  const busy = (button, fn) => async () => {
    button.disabled = true;
    button.classList.add('busy');
    try {
      await fn();
    } finally {
      button.disabled = false;
      button.classList.remove('busy');
    }
  };

  const download = async (file) => {
    try {
      status(statusMessage('Downloading {file}…', { file }));
      const saved = await saveDownload(release(file), file);
      status(saved ? statusMessage('Saved {file}', { file: saved }) : statusMessage('Download cancelled'));
    } catch (e) {
      status(statusMessage('Could not download {file}: {error}', { file, error: e.message }));
    }
  };

  const installGodot = async () => {
    const dir = await pickFolder(t('Choose your Godot project folder (the one with project.godot)'));
    if (!dir) return;
    const file = `rigby2d-godot-addon-${VERSION}-${godotPlatform()}.zip`;
    try {
      status(statusMessage('Downloading {file}…', { file }));
      const files = [...unzip(await fetchBytes(release(file)))].filter(([p]) => !p.endsWith('/')).map(([path, bytes]) => ({ path, bytes }));
      await writeFilesTo(dir, files);
      status(statusMessage('Installed the Godot runtime into {folder} (addons/rigby2d). Open the project in Godot.', { folder: dir }));
    } catch (e) {
      status(statusMessage('Could not install the Godot runtime: {error}', { error: e.message }));
    }
  };

  const installCocos = async () => {
    const dir = await pickFolder(t('Choose your Cocos Creator project folder (the one with assets)'));
    if (!dir) return;
    const file = `rigby2d-cocos-${VERSION}.zip`;
    try {
      status(statusMessage('Downloading {file}…', { file }));
      const files = [...unzip(await fetchBytes(release(file)))].filter(([p]) => !p.endsWith('/')).map(([path, bytes]) => ({ path, bytes }));
      const sep = dir.includes('\\') ? '\\' : '/';
      await writeFilesTo(`${dir.replace(/[\\/]$/, '')}${sep}assets`, files);
      status(statusMessage('Installed the Cocos Creator runtime into {folder} (assets/rigby2d). Open the project in Cocos Creator.', { folder: dir }));
    } catch (e) {
      status(statusMessage('Could not install the Cocos Creator runtime: {error}', { error: e.message }));
    }
  };

  const installRenpy = async () => {
    const dir = await pickFolder(t("Choose your Ren'Py project folder (the one with the game folder)"));
    if (!dir) return;
    const file = `rigby2d-renpy-${VERSION}.zip`;
    try {
      status(statusMessage('Downloading {file}…', { file }));
      // Only the runtime: game/rigby2d and game/rigby2d.rpy (not the README and licences).
      const files = [...unzip(await fetchBytes(release(file)))].filter(([p]) => p.startsWith('game/') && !p.endsWith('/')).map(([path, bytes]) => ({ path, bytes }));
      await writeFilesTo(dir, files);
      status(statusMessage("Installed the Ren'Py runtime into {folder} (game/rigby2d). Show your characters with Rigby().", { folder: dir }));
    } catch (e) {
      status(statusMessage("Could not install the Ren'Py runtime: {error}", { error: e.message }));
    }
  };

  const copy = async (text, button) => {
    await navigator.clipboard?.writeText(text);
    status(statusMessage('Copied {text}', { text }));
    const label = button.querySelector('span');
    const before = label.textContent;
    label.textContent = t('Copied');
    setTimeout(() => (label.textContent = before), 1500);
  };

  /** A button with an icon: `kind` is 'primary', 'secondary' or 'ghost'. */
  const action = (iconName, label, onclick, kind = 'secondary') => {
    const b = h('button', { class: `rt-btn ${kind}` }, icon(iconName, 15), h('span', null, label));
    b.addEventListener('click', busy(b, () => onclick(b)));
    return b;
  };

  const card = ({ id, name, badge, text, primary, secondary = [], guide }) =>
    h(
      'article',
      { class: `rt-card rt-${id}` },
      h('div', { class: 'rt-logo' }, engineIcon(id, 30)),
      h(
        'div',
        { class: 'rt-body' },
        h('div', { class: 'rt-title' }, h('h4', null, name), badge ? h('span', { class: 'rt-badge' }, badge) : null),
        h('p', null, text),
        h('div', { class: 'rt-actions' }, primary, ...secondary, guide ? action('external-link', t('Guide'), () => openExternal(guide), 'ghost') : null),
      ),
    );

  const godot = godotPlatform();
  body.append(
    h('div', { class: 'rt-version' }, icon('package', 15), h('span', null, t('Release {version}', { version: VERSION || 'latest' })), h('span', { class: 'rt-dot' }), h('span', null, t('Free to ship: MIT or Apache-2.0'))),
    h(
      'div',
      { class: 'rt-grid' },
      card({
        id: 'unity',
        name: 'Unity',
        badge: t('2021.3+ · Unity 6'),
        text: t('Add it from its git URL in the Package Manager, or install the package file.'),
        primary: action('copy', t('Copy git URL'), (b) => copy(UNITY_GIT, b), 'primary'),
        secondary: [action('download', '.tgz', () => download(`rigby2d-unity-${V}.tgz`))],
        guide: docs('unity'),
      }),
      card({
        id: 'godot',
        name: 'Godot',
        badge: `4.3+ · ${PLATFORM_NAMES[godot]}`,
        text: t('The addon goes into your project as addons/rigby2d, with RigbySkeleton2D and RigbyScene2D nodes.'),
        primary: isDesktop && VERSION ? action('folder-open', t('Install into a project…'), installGodot, 'primary') : action('download', t('Download addon'), () => download(`rigby2d-godot-addon-${V}-${godot}.zip`), 'primary'),
        secondary: [isDesktop && VERSION ? action('download', t('Addon .zip'), () => download(`rigby2d-godot-addon-${V}-${godot}.zip`)) : null, action('gamepad-2', t('Demo'), () => download(`rigby2d-godot-demo-${V}-${godot}.zip`))].filter(Boolean),
        guide: docs('godot'),
      }),
      card({
        id: 'defold',
        name: 'Defold',
        badge: '1.14+',
        text: t('A native extension for every platform: add the library URL to the dependencies of your project.'),
        primary: action('copy', t('Copy library URL'), (b) => copy(DEFOLD_LIBRARY, b), 'primary'),
        secondary: [action('gamepad-2', t('Demo'), () => download(`rigby2d-defold-demo-${V}.zip`))],
        guide: docs('defold'),
      }),
      card({
        id: 'cocos',
        name: 'Cocos Creator',
        badge: '3.8',
        text: t('A RigbySkeleton component for 2D scenes: drop in the exported files and pick an animation.'),
        primary: isDesktop && VERSION ? action('folder-open', t('Install into a project…'), installCocos, 'primary') : action('download', t('Download .zip'), () => download(`rigby2d-cocos-${V}.zip`), 'primary'),
        secondary: isDesktop && VERSION ? [action('download', '.zip', () => download(`rigby2d-cocos-${V}.zip`))] : [],
        guide: docs('cocos-creator'),
      }),
      card({
        id: 'phaser',
        name: 'Phaser',
        badge: '3.60+ · 4',
        text: t('this.load.rigby() and this.add.rigby(): one file for your game.'),
        primary: action('download', t('ES module'), () => download(`rigby2d-phaser-${V}.mjs`), 'primary'),
        secondary: [action('download', t('Script tag'), () => download(`rigby2d-phaser-${V}.js`))],
        guide: docs('phaser'),
      }),
      card({
        id: 'pixijs',
        name: 'PixiJS',
        badge: '8 · WebGL · WebGPU',
        text: t('Native PixiJS display objects, batched with your sprites. One file for your game.'),
        primary: action('download', t('ES module'), () => download(`rigby2d-pixi-${V}.mjs`), 'primary'),
        secondary: [action('download', t('Script tag'), () => download(`rigby2d-pixi-${V}.js`)), action('download', t('WebAssembly core'), () => download(`rigby2d-pixi-${V}.wasm`))],
        guide: docs('pixijs'),
      }),
      card({
        id: 'renpy',
        name: "Ren'Py",
        badge: '8.3+',
        text: t('A Rigby displayable for visual novels: animations as image attributes, lip-sync from dialogue and voice, blinks and gaze.'),
        primary: isDesktop && VERSION ? action('folder-open', t('Install into a project…'), installRenpy, 'primary') : action('download', t('Download .zip'), () => download(`rigby2d-renpy-${V}.zip`), 'primary'),
        secondary: [isDesktop && VERSION ? action('download', '.zip', () => download(`rigby2d-renpy-${V}.zip`)) : null, action('gamepad-2', t('Demo'), () => download(`rigby2d-renpy-demo-${V}.zip`))].filter(Boolean),
        guide: docs('renpy'),
      }),
      card({
        id: 'javascript',
        name: 'JavaScript',
        badge: t('Web'),
        text: t('The runtime and WebGL renderer, with no dependencies, for any web engine.'),
        primary: action('external-link', t('Source'), () => openExternal(`${LINKS.repo}/tree/develop/src/core`), 'primary'),
        guide: docs('javascript'),
      }),
      card({
        id: 'rust',
        name: 'Rust',
        badge: t('Native'),
        text: t('The rigby-runtime crate: the same animation as the editor, 3 to 4 times faster.'),
        primary: action('external-link', t('Source'), () => openExternal(`${LINKS.repo}/tree/develop/runtimes/rust`), 'primary'),
        guide: docs('rust'),
      }),
    ),
  );
  if (!VERSION) body.append(h('p', { class: 'pref-note' }, t('Development build: downloads come from the latest release.')));
}
