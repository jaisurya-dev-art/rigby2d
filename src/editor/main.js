// SPDX-License-Identifier: MIT OR Apache-2.0
// Rigby2D: open-source 2D skeletal animation for games, films and interactive experiences.
// Copyright (c) 2026 jaisurya-dev-art and Rigby2D contributors

import { VectorResolution } from './vectorart.js';
import { WORKSPACES, has } from './workspaces.js';
import { emit } from '@tauri-apps/api/event';
import { Window, getCurrentWindow } from '@tauri-apps/api/window';

import './style.css';
import { App, Mode, saveSetting, saveShapes, selBone } from './app.js';
import { ACTIONS as KEY_ACTIONS, shortcutLabel, withShortcut } from './keymap.js';
import { icon } from './icons.js';
import { installKeyboard, isTyping, runAction } from './keys.js';
import { openRenderDialog } from './renderui.js';
import { openSpriteSheetDialog } from './spritesheetui.js';
import { openAtlasOptions } from './atlasui.js';
import { openShareDialog } from './shareui.js';
import { installNudges } from './nudgeui.js';
import { openAutoRig, openRetarget } from './rigui.js';
import { startAudio, stopAudio } from './audio.js';
import { clipTracks } from './actors.js';
import { blockNativeContextMenu, desktopFile, isDesktop, launchFile, memoryFs, onFileDrop, openExternal } from './platform.js';
import * as edit from './edit.js';
import * as toolbar from './toolbar.js';
import { menuCommands } from './commandmatch.js';
import { openCommandSearch } from './commandsearch.js';
import * as tree from './tree.js';
import { clearViewState, hasViewState } from './visibility.js';
import * as inspector from './inspector.js';
import * as rigPanel from './rigpanel.js';
import * as machineUi from './machineui.js';
import * as playMode from './playmode.js';
import { poseFromWire } from './posewire.js';
import { findPanel } from './docklayout.js';
import { GraphEditor } from './graph.js';
import { Dopesheet, copySelectedKeys, cutSelectedKeys, deleteSelectedKeys, exitSelectModes, pasteKeys, renderControls, setPastePreviewReversed } from './timeline.js';
import { Viewport } from './viewport.js';
import { checkItem, closeMenu, h, isMenuOpen, menuHeading, menuNote, popupMenu, submenuItem, widgetState } from './widgets.js';
import { uiIcon } from './ui.js';
import * as log from './log.js';
import { toggleLogWindow, windowOpen as logOpen } from './logwindow.js';
import { Scripts } from './scripting/scriptui.js';
import { createTutorials } from './tutorials/index.js';
import { openAiConnect } from './aiconnect.js';
import { installPanelSync } from './panelsync.js';
import { windowLayoutsSubmenu } from './layoutui.js';
import { installDock } from './dockui.js';
import { openDemoPicker } from './demoui.js';
import { DEMOS } from './demos.js';
import { newScene } from './sceneui.js';
import { ago, clearRecentProjects, recentProjects, splitPath } from './recent.js';
import { LINKS, VERSION, openAbout, openShortcuts, openSupporters } from './helpui.js';
import { installRecovery } from './recoveryui.js';
import { openMotionFromVideo } from './mocapui.js';
import { applyInterfaceScale, openPreferences } from './prefsui.js';
import { initThemes, openThemes } from './themeui.js';
import { AddonManager } from './addonui.js';
import { languageFor, setLanguage, statusMessage, t } from './i18n.js';
import { openRuntimes } from './runtimeui.js';
import { checkForUpdates, scheduleUpdateCheck, updateBadge } from './updateui.js';
import { openWelcome } from './welcomeui.js';
import { TOUR_RELEASE, openWhatsNew, shouldShowWhatsNew } from './whatsnewui.js';
import { COMMUNITY_URL, DEVLOG_URL } from './news.js';
import { openMigrationCheck } from './migrationui.js';
import { brandMark } from './brandmark.js';
import { startAnalytics } from './analytics.js';

// The desktop app has its own menus: no WebView right-click menu outside text fields.
blockNativeContextMenu({ dev: import.meta.env.DEV });

// Anonymous visit and feature counts, only on the public website's browser editor (analytics.js).
startAnalytics();

const app = new App();
// While the State machine panel previews a machine, the viewport shows its pose (App.pose). Popped
// out into its own window, the panel runs the preview there and sends the pose (posewire.js).
let remoteMachinePose = null;
// Play mode (playmode.js) runs the preview in this window, so its pose wins over a popped-out panel's.
const remotePose = () => (playMode.playing() ? null : remoteMachinePose);
app.machinePreview = {
  get pose() {
    return remotePose() ?? machineUi.preview.pose;
  },
  get doc() {
    return remotePose() ? app.doc : machineUi.preview.doc;
  },
};
// Play mode: F5 and the viewport toolbar's Play button (Game workspace).
app.playMode = {
  get on() {
    return playMode.playing();
  },
  toggle: () => has(app, 'play') && playMode.toggle(app),
  stop: () => playMode.stop(app),
  overlay: () => playMode.overlay(app),
  /** The viewport's canvases, bottom first (what a recording copies). */
  layers: () => [$('#viewport-gl'), $('#viewport')],
};
// Errors anywhere in the editor, and status messages, go to the log (View ▸ Log).
log.installCapture(app);
// The interface language: the preference, or the system's.
const applyLanguage = () => setLanguage(app.prefs.get('interface.language') || languageFor(navigator.languages ?? [navigator.language]));
applyLanguage();
/** Static text in index.html, marked data-i18n (text) and data-i18n-title. */
const translateStatic = () => {
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t((el.dataset.i18n ||= el.textContent));
  for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t((el.dataset.i18nTitle ||= el.title));
};
translateStatic();
const scripts = new Scripts(app);
const recovery = installRecovery(app);
const addons = new AddonManager(app, scripts);
scripts.afterStop = () => addons.loadEnabled();
const showPreferences = (page) => openPreferences(app, addons, page);
// The launch tour of this release (Help ▸ What's new, and What's new on the welcome screen).
const whatsNew = () => openWhatsNew(app, { showPreferences });
applyInterfaceScale(app);
initThemes(app);
const inTauri = '__TAURI_INTERNALS__' in window;
const $ = (sel) => document.querySelector(sel);


// Detaching panels into their own OS windows, syncing them and the saved window layouts all live
// in panelsync.js (it was growing here). `sync` is created once the viewport exists (below).
let sync = null;

// ---- menu bar ---------------------------------------------------------------------------------

const sc = (action) => shortcutLabel(app.keymap, action);

function zoomActual() {
  app.view.panX *= 1 / app.view.zoom;
  app.view.panY *= 1 / app.view.zoom;
  app.view.zoom = 1;
  app.changed();
}

function menus() {
  return {
    // Grouped so the menu stays short as features grow: New, Import and Export open submenus.
    File: [
      submenuItem(t('New'), [
        { label: t('Game project'), action: () => app.newDocument('game') },
        { label: t('Film project'), action: () => app.newDocument('film') },
        { label: t('Scene (several characters)'), action: () => newScene(app) },
      ]),
      { label: t('Open…'), shortcut: 'Ctrl+O', title: t('Open a .rigby work file, or import a skeleton .json / .skel'), action: () => app.openDialog() },
      submenuItem(t('Open recent'), recentItems),
      submenuItem(t('Recover'), () => recovery.menu(), { title: t('Unsaved work kept by auto-save, or discarded at the last quit') }),
      { label: t('Open demo…'), action: () => openDemoPicker(app) },
      'separator',
      { label: t('Save'), shortcut: t('Ctrl+S'), action: () => app.save(false) },
      { label: t('Save as…'), shortcut: t('Ctrl+Shift+S'), action: () => app.save(true) },
      { label: t('Save incremental'), shortcut: t('Ctrl+Alt+S'), title: t('Save the next version beside this file (walk_v005 to walk_v006) and keep working in it'), action: () => app.saveIncremental() },
      'separator',
      submenuItem(t('Import'), [
        { label: t('PSD…'), action: () => app.importPsd() },
        { label: t('Reimport PSD…'), title: t('New art from the PSD the parts came from, keeping bones, meshes and animations'), action: () => app.reimportPsd() },
        { label: t('Aseprite…'), title: t('Each layer becomes a part, and frames and tags become animations that swap its pictures'), action: () => app.importAseprite() },
        { label: t('SVG…'), title: t('An Inkscape, Affinity or Illustrator drawing: each layer becomes a part, placed where it was drawn'), action: () => app.importSvg() },
        { label: t('PNG images…'), action: () => app.importImages() },
        ...(has(app, 'audio') ? [{ label: t('Audio…'), action: () => app.importAudio() }] : []),
        'separator',
        { label: t('Check a skeleton file…'), title: t('What a skeleton .json or .skel holds, and how it carries over to Rigby2D'), action: () => openMigrationCheck(app) },
      ]),
      { label: t('AutoRig artwork…'), action: () => openAutoRig(app) },
      { label: t('Retarget animations…'), title: t('Copy animations from another character onto this one'), action: () => openRetarget(app) },
      { label: t('Motion from video…'), title: t('Track an actor in a video and key the movement onto this rig'), action: () => openMotionFromVideo(app) },
      'separator',
      // Film renders video; skeleton exports (for game engines) are in both workspaces.
      ...(has(app, 'render') ? [{ label: t('Render animation…'), title: t('PNG sequence, WebM or MP4'), action: () => openRenderDialog(app) }] : []),
      { label: t('Share to Discord…'), title: t('Render a GIF or MP4 and post it to the community'), action: () => openShareDialog(app) },
      submenuItem(t('Export'), [
        { label: t('JSON + atlas…'), shortcut: t('Ctrl+E'), action: () => app.exportSkeletonJson(app.saveVersion()) },
        { label: t('Binary .skel + atlas (4.3)…'), action: () => app.exportSkeletonBinary() },
        { label: t('Defold model…'), title: t('A Rigby2D model component for Defold: the Defold editor plays it live, and the game plays it natively'), action: () => app.exportDefold() },
        ...(app.doc.scene ? [] : [{ label: t('Sprite sheet…'), title: t('Animations as frames: a packed sheet with JSON, a Defold atlas, or PNG frames'), action: () => openSpriteSheetDialog(app) }]),
        { label: t('Atlas options…'), title: t('Page size, image scale, padding, trimming and premultiplied alpha for the JSON and .skel atlas'), action: () => openAtlasOptions(app) },
        'separator',
        { label: t('JSON format 3.8…'), action: () => app.exportSkeletonJson('3.8') },
        { label: t('JSON format 4.2…'), action: () => app.exportSkeletonJson('4.2') },
        { label: t('JSON format 4.3…'), action: () => app.exportSkeletonJson('4.3') },
        ...(app.doc.scene ? ['separator', { label: t('Scene for runtimes…'), title: t('The stage, every character and their clips, for the JavaScript, Rust and Godot runtimes'), action: () => app.exportScene() }] : []),
      ]),
      { label: t('Get runtimes…'), title: t('Unity, Godot, Defold, Cocos Creator, Phaser, JavaScript and Rust runtimes for this version'), action: () => openRuntimes(app) },
      'separator',
      { label: t('Quit'), action: () => (inTauri ? getCurrentWindow().close() : window.close()) },
    ],
    Edit: [
      { label: t('Undo'), shortcut: sc('edit.undo'), disabled: !app.history.undo.length, action: () => app.undo() },
      { label: t('Redo'), shortcut: sc('edit.redo'), disabled: !app.history.redo.length, action: () => app.redo() },
      // Every step with what it did; pick one to go back (or forward) to it.
      submenuItem(t('Undo history'), () => {
        const { done, undone } = app.historyEntries();
        const items = [
          ...done.slice(-24).map((e) => ({ label: e.label, title: t('Go back to before this step'), action: () => app.jumpHistory(e.offset) })),
          { label: t('Now'), checked: true, disabled: true, action: () => {} },
          ...undone.slice(0, 12).map((e) => ({ label: e.label, class: 'weak', title: t('Redo up to this step'), action: () => app.jumpHistory(e.offset) })),
        ];
        return done.length || undone.length ? items : [{ label: t('Nothing to undo yet'), disabled: true, action: () => {} }];
      }),
      'separator',
      { label: t('Key changed properties'), shortcut: sc('key.changed'), action: () => edit.keyChanged(app) },
      { label: t("Key the current tool's property"), shortcut: sc('key.tool'), action: () => edit.keyTool(app) },
      { label: t('Key all transforms of the selection'), shortcut: sc('key.transforms'), action: () => edit.keyTransforms(app) },
      { label: t('Key everything shown'), shortcut: sc('key.shown'), action: () => edit.keyShown(app) },
      'separator',
      { label: t('Cut keys'), shortcut: sc('edit.cutKeys'), disabled: !app.selectedKeys.size, action: () => cutSelectedKeys(app) },
      { label: t('Copy keys'), shortcut: sc('edit.copyKeys'), disabled: !app.selectedKeys.size, action: () => copySelectedKeys(app) },
      { label: t('Paste keys'), shortcut: sc('edit.pasteKeys'), action: () => pasteKeys(app) },
      { label: t('Paste keys reversed'), shortcut: sc('edit.pasteKeysReversed'), action: () => pasteKeys(app, { reversed: true }), onpreview: setPastePreviewReversed },
      'separator',
      { label: t('Copy pose'), shortcut: sc('pose.copy'), title: t('The selected bones (or every bone) as they are posed now'), action: () => edit.copyPoseOfSelection(app) },
      { label: t('Paste pose'), shortcut: sc('pose.paste'), disabled: !app.poseClipboard, action: () => edit.pastePoseHere(app) },
      { label: t('Paste pose flipped'), shortcut: sc('pose.pasteFlipped'), disabled: !app.poseClipboard, title: t('Left and right swapped (bones named _l/_r, .L/.R, left/right), centre bones turned the other way'), action: () => edit.pastePoseHere(app, { flipped: true }) },
      'separator',
      { label: t('Duplicate bone'), shortcut: sc('edit.duplicate'), disabled: app.mode !== Mode.Setup || !(selBone(app.sel) > 0), title: t('The selected bone with every bone below it and their slots'), action: () => edit.duplicateSelection(app) },
      { label: t('Mirror to the other side'), shortcut: sc('edit.mirrorDuplicate'), disabled: app.mode !== Mode.Setup || !(selBone(app.sel) > 0), title: t('A copy of the selected branch on the other side: arm_l becomes arm_r, mirrored'), action: () => edit.duplicateSelection(app, { mirror: true }) },
      'separator',
      { label: t('Select all bones'), shortcut: sc('select.all'), action: () => edit.selectRelated(app, 'all') },
      { label: t('Deselect'), shortcut: sc('select.none'), action: () => app.deselect() },
      submenuItem(t('Select related'), [
        { label: t('Parent'), shortcut: sc('select.parent'), action: () => edit.selectRelated(app, 'parent') },
        { label: t('Children'), shortcut: sc('select.children'), action: () => edit.selectRelated(app, 'children') },
        { label: t('Whole branch'), shortcut: sc('select.branch'), action: () => edit.selectRelated(app, 'branch') },
      ]),
      { label: t('Delete selection'), shortcut: sc('edit.delete'), action: () => edit.deleteSelection(app) },
      'separator',
      { label: t('Preferences…'), shortcut: sc('app.preferences'), action: () => showPreferences() },
    ],
    // Three groups, each under a heading: what the viewport draws, the timeline, and the window.
    View: [
      menuHeading(t('Viewport')),
      checkItem(t('Show bones'), app.showBones, (on) => {
        app.showBones = on;
        app.changed();
      }),
      // A live slider: the menu leaves the viewport in view, so the bones resize as it moves.
      submenuItem(t('Bone size'), () => {
        const pct = (v) => `${Math.round(v * 100)}%`;
        const value = h('span', { class: 'menu-slider-value' }, pct(app.prefs.get('view.boneSize')));
        const input = h('input', {
          type: 'range',
          min: 0.5,
          max: 2.5,
          step: 0.1,
          value: app.prefs.get('view.boneSize'),
          'aria-label': t('Bone size'),
          oninput: (e) => {
            app.prefs.set('view.boneSize', Number(e.target.value));
            value.textContent = pct(app.prefs.get('view.boneSize'));
            app.changed();
          },
        });
        return [
          h('div', { class: 'item menu-slider', title: t('How big bones are drawn in the viewport. Smaller for tiny characters, bigger for large ones.') }, input, value),
          {
            label: t('Normal size (100%)'),
            action: () => {
              app.prefs.reset('view.boneSize');
              app.changed();
            },
          },
        ];
      }),
      // Attachment shapes over the art, one switch per kind (remembered between sessions).
      submenuItem(
        t('Shapes'),
        () =>
          [
            ['clipping', t('Clipping masks')],
            ['boundingbox', t('Bounding boxes')],
            ['path', t('Paths')],
            ['point', t('Points')],
          ].map(([kind, label]) =>
            checkItem(label, app.showShapes[kind], (on) => {
              app.showShapes[kind] = on;
              saveShapes(app.showShapes);
              app.changed();
            }),
          ),
        { title: t('Which attachment shapes are drawn over the art. A selected shape always shows.') },
      ),
      has(app, 'outputFrame') &&
        checkItem(t('Show output frame'), app.showFrame, (on) => {
          app.showFrame = on;
          app.changed();
        }),
      checkItem(
        t('Motion paths'),
        app.motionPaths,
        (on) => {
          app.motionPaths = on;
          saveSetting('rigby.view.motionPaths', on ? '1' : '0');
          app.changed();
        },
        { title: t('In Animate mode, draws where the tips of the selected bones go over the animation, with a dot per key') },
      ),
      submenuItem(t('Bone links'), () => {
        // One of three: picking one unticks the others (and the ticked one can't be unticked).
        const choices = [
          ['off', t('Off'), t('No links between bones')],
          ['selected', t('Selected branch'), t('Links from the selected bones up to the root and down to their children')],
          ['all', t('All bones'), t('A link from every bone to its parent')],
        ];
        const items = choices.map(([value, label, title]) =>
          checkItem(label, app.boneLinks === value, () => {
            app.boneLinks = value;
            saveSetting('rigby.view.boneLinks', value);
            items.forEach((item, k) => (item.querySelector('input').checked = choices[k][0] === value));
            app.changed();
          }, { title }),
        );
        return items;
      }),
      checkItem(
        t('Hide overlays'),
        app.hideOverlays,
        (on) => {
          app.hideOverlays = on;
          app.changed();
        },
        { shortcut: sc('view.overlays'), title: t('Hides bones, shapes, selection outlines and guides at once, to watch the animation as it renders') },
      ),
      ...(has(app, 'filmFx')
        ? [
            checkItem(
            t('Preview film effects'),
            app.filmPreview !== false,
            (on) => {
              app.filmPreview = on;
              app.changed();
            },
            { title: t('Shows layer effects, particles and depth of field in the viewport. Turn off if playback slows down. Renders always include them.') },
            ),
          ]
        : []),
      {
        label: t('Show and unlock all'),
        title: t('Shows every bone and image hidden from the tree, and unlocks every locked one'),
        disabled: !hasViewState(app.doc),
        action: () => {
          if (clearViewState(app.doc)) app.changed();
        },
      },
      'separator',
      menuHeading(t('Timeline')),
      checkItem(
        t('Timeline in Setup mode'),
        app.timelineInSetup,
        (on) => {
          app.timelineInSetup = on;
          saveSetting('rigby.view.timelineInSetup', on ? '1' : '0');
          app.changed();
        },
        { title: t('Off: the timeline hides in Setup mode, so the viewport gets its room') },
      ),
      checkItem(
        t('Tween lines'),
        app.tweenLines,
        (on) => {
          app.tweenLines = on;
          saveSetting('rigby.view.tweenLines', on ? '1' : '0');
          app.changed();
        },
        { title: t('Draws a thin line in the dopesheet between keys that blend into each other. Stepped keys and image switches get none') },
      ),
      'separator',
      menuHeading(t('Window')),
      // Everything about where panels sit: the optional Rig panel, saved layouts, and the reset.
      submenuItem(t('Panels'), () => [
        checkItem(t('Rig panel'), dock.has('rig'), (on) => (on ? dock.open('rig') : dock.close('rig'))),
        menuNote(t('Skins, constraints, meshes and events in a panel of their own, left of the viewport, out of the tree')),
        checkItem(t('State machine'), dock.has('machine'), (on) => (on ? dock.open('machine') : dock.close('machine'))),
        menuNote(t('Build what decides which animation plays in the game, and try it in the viewport')),
        // Save and recall where the panels sit and their sizes (on the desktop, the popped-out windows too).
        ...(sync ? ['separator', menuHeading(t('Saved layouts')), ...windowLayoutsSubmenu({ app, sync })] : []),
        'separator',
        { label: t('Reset panels'), title: t('Put the panels back in their default places and sizes'), action: () => resetLayout() },
      ]),
      { label: t('Themes…'), title: t('Make your own theme, or import one'), action: () => openThemes(app) },
      { label: logOpen() ? t('Hide log') : t('Log'), action: () => toggleLogWindow() },
      'separator',
      { label: t('Fit the skeleton in view'), shortcut: sc('view.fit'), action: () => (app.frameRequest = true) },
      { label: t('Frame the selection'), shortcut: sc('view.frameSelected'), action: () => viewport.frameSelected() },
      { label: t('Zoom to 100%'), shortcut: sc('view.actual'), action: () => zoomActual() },
      // The renderer and the shortcut preset are in Preferences (Interface, Keyboard).
    ],
    Scripts: scripts.menu(),
    Help: [
      // Four groups: what's new, learning, the community and problems, then Rigby2D itself.
      { label: t("What's new in {version}…", { version: TOUR_RELEASE }), action: whatsNew },
      'separator',
      { label: t('Welcome screen…'), action: () => openWelcome(app, { tutorials, whatsNew }) },
      { label: t('Tutorials…'), action: () => tutorials.open() },
      { label: t('Find a command…'), shortcut: sc('app.commands'), action: () => openCommands() },
      { label: t('Keyboard shortcuts…'), action: () => openShortcuts(app) },
      { label: t('Documentation'), shortcut: '↗', action: () => openExternal(LINKS.docs) },
      { label: t('Connect an AI assistant…'), action: () => openAiConnect() },
      'separator',
      submenuItem(t('Community'), [
        { label: t('Discord'), shortcut: '↗', title: t('Show your work, get help, and hear about every release first.'), action: () => openExternal(COMMUNITY_URL) },
        { label: t('Devlog'), shortcut: '↗', title: t('Releases and news on rigby2d.com'), action: () => openExternal(DEVLOG_URL) },
        { label: t('Release notes'), shortcut: '↗', action: () => openExternal(LINKS.releaseNotes) },
      ]),
      submenuItem(t('Report a problem'), [
        { label: t('Report an issue'), shortcut: '↗', action: () => openExternal(LINKS.issues) },
        { label: t('Report a crash…'), title: t('A report of the recent errors, to copy or post'), action: () => recovery.openCrashReport() },
      ]),
      'separator',
      { label: t('Support Rigby2D…'), title: t('Rigby2D is free. Supporters fund its development.'), action: () => openSupporters() },
      ...(inTauri ? [{ label: t('Check for updates…'), action: () => checkForUpdates(app) }] : []),
      { label: t('About Rigby2D'), action: () => openAbout() },
    ],
  };
}

/**
 * File ▸ Open recent: projects opened or saved here, newest first. The browser cannot reopen a file
 * it was given once, so there only demos are listed.
 */
function recentItems() {
  const list = recentProjects().filter((e) => e.kind === 'demo' || isDesktop);
  if (!list.length) return [{ label: isDesktop ? t('No recent projects') : t('No recent demos'), disabled: true, action: () => {} }];
  const entry = (e) => {
    const { name, folder } = e.kind === 'file' ? splitPath(e.path) : { name: t('{name} demo', { name: e.name ?? e.id }), folder: t('Demo project') };
    return h(
      'button',
      {
        class: 'item recent',
        title: e.kind === 'file' ? e.path : null,
        onclick: () => {
          closeMenu();
          app.openRecent(e);
        },
      },
      h('span', { class: 'recent-text' }, h('span', { class: 'recent-name' }, name), h('span', { class: 'recent-folder' }, folder)),
      h('span', { class: 'shortcut' }, ago(e.time)),
    );
  };
  return [...list.map(entry), 'separator', { label: t('Clear recent projects'), action: () => clearRecentProjects() }];
}

let openTitle = null;

function showMenu(title, button) {
  const r = button.getBoundingClientRect();
  const menu = popupMenu(r.left, r.bottom + 2, menus()[title]);
  menu.classList.add('menubar-popup');
  openTitle = title;
  // The title stays highlighted while its menu is open.
  for (const b of document.querySelectorAll('#menubar .menu-title')) b.classList.toggle('open', b === button);
  const watch = new MutationObserver(() => {
    if (menu.isConnected) return;
    button.classList.remove('open');
    watch.disconnect();
  });
  watch.observe(document.body, { childList: true });
}

function buildMenuBar() {
  const bar = $('#menubar');
  const titles = Object.keys(menus()).map((title) => {
    const btn = h('button', { class: 'menu-title', 'data-tut': `menu:${title}`, 'data-title': title }, t(title));
    btn.addEventListener('click', () => {
      if (isMenuOpen() && openTitle === title) {
        closeMenu();
        openTitle = null;
      } else showMenu(title, btn);
    });
    btn.addEventListener('pointerenter', () => {
      if (isMenuOpen() && openTitle !== null && openTitle !== title) showMenu(title, btn);
    });
    return btn;
  });
  // Setup and Animate as two tabs; clicking the other one switches (Tab does too).
  const modeButton = (m) => h('button', { onclick: () => app.mode !== m && app.toggleMode() });
  const setupTab = modeButton(Mode.Setup);
  const animateTab = modeButton(Mode.Animate);
  const mode = h('span', { class: 'mode-switch', role: 'tablist' }, setupTab, animateTab);
  // Undo, redo, fit and the bones overlay, one click away (also in the Edit and View menus).
  const quick = (name, onclick) => h('button', { class: 'quick-btn', onclick }, icon(name, 16));
  const undoBtn = quick('undo-2', () => app.undo());
  const redoBtn = quick('redo-2', () => app.redo());
  const fitBtn = quick('scan', () => (app.frameRequest = true));
  const bonesBtn = quick('bone', () => {
    app.showBones = !app.showBones;
    app.changed();
  });
  const quickBar = h('span', { class: 'quick-actions' }, undoBtn, redoBtn, fitBtn, bonesBtn);
  // Notice that onion-skin predictions are on, with a menu to turn them off (hidden otherwise).
  const onionNotice = h(
    'button',
    {
      class: 'onion-notice',
      hidden: true,
      title: t('Onion skin is on in the viewport. Click for options.'),
      onclick: (e) => {
        const r = e.target.getBoundingClientRect();
        popupMenu(r.left, r.bottom, [
          { label: t('Turn off all predictions'), action: () => { app.onion.enabled = false; app.changed(); } },
          app.onionOverrideCount() ? { label: t('Clear per-bone settings ({count})', { count: app.onionOverrideCount() }), action: () => { app.onion.perBone.clear(); app.changed(); } } : null,
        ].filter(Boolean));
      },
    },
    uiIcon('onion', 'sm'),
    h('span', null, t('Onion skin on')),
  );
  // Notice that Bone only is on (Setup mode): a dragged bone leaves its images and child bones
  // behind, so say so where it can't be missed, with a click to turn it off.
  const boneOnlyNotice = h(
    'button',
    {
      class: 'boneonly-notice',
      'data-tut': 'boneonly-notice',
      hidden: true,
      title: t('Bone only is on: a bone moves without its images and child bones. Click to turn it off.'),
      onclick: () => {
        app.boneOnly = false;
        app.changed();
      },
    },
    uiIcon('pin', 'sm'),
    h('span', null, t('Bone only on')),
  );
  // Workspace switcher: which tools the editor shows for this project.
  const workspaces = Object.values(WORKSPACES);
  const tabs = workspaces.map((ws) => h('button', { class: 'workspace-tab', 'data-tut': `workspace:${ws.id}`, title: t(ws.description), onclick: () => app.workspace !== ws.id && app.setWorkspace(ws.id) }, t(ws.label)));
  const switcher = h('div', { class: 'workspaces', 'data-tut': 'workspaces', role: 'tablist', title: t('Workspace') }, tabs);
  // In the browser: a way back to the website, and the open file's name (the desktop app shows it
  // in its own title bar).
  const home = inTauri
    ? null
    : h('a', { class: 'home-link', href: '../', title: t('Rigby2D website: home, documentation and downloads'), 'data-goatcounter-click': 'editor-home' }, brandMark(18, 'home-mark'), h('span', null, t('Rigby2D')));
  const docTitle = inTauri ? null : h('span', { class: 'doc-title' });
  bar.replaceChildren(
    ...[home, home && h('span', { class: 'vsep' }), ...titles, h('span', { class: 'vsep' }), mode, quickBar, onionNotice, boneOnlyNotice, h('span', { class: 'spacer' }), docTitle, docTitle && h('span', { class: 'spacer' }), updateBadge(app), switcher].filter(Boolean),
  );
  // Called every frame: touch the DOM only when something shown changed.
  let shown = '';
  let shownTitle = '';
  let shownLanguage = document.documentElement.lang;
  return () => {
    // Menu titles follow the interface language (Preferences ▸ General).
    if (document.documentElement.lang !== shownLanguage) {
      shownLanguage = document.documentElement.lang;
      for (const b of titles) b.textContent = t(b.dataset.title);
      for (const [i, ws] of workspaces.entries()) {
        tabs[i].textContent = t(ws.label);
        tabs[i].title = t(ws.description);
      }
      switcher.title = t('Workspace');
    }
    // Live states of the quick buttons (property writes only when they change).
    if (undoBtn.disabled !== !app.history.undo.length) undoBtn.disabled = !app.history.undo.length;
    if (redoBtn.disabled !== !app.history.redo.length) redoBtn.disabled = !app.history.redo.length;
    if (bonesBtn.classList.contains('on') !== app.showBones) {
      bonesBtn.classList.toggle('on', app.showBones);
      bonesBtn.setAttribute('aria-pressed', String(app.showBones));
    }
    // The notice follows the live onion state, independent of the cached menubar state below.
    onionNotice.hidden = !app.onionActive();
    const boneOnlyHidden = !(app.mode === Mode.Setup && app.boneOnly);
    if (boneOnlyNotice.hidden !== boneOnlyHidden) boneOnlyNotice.hidden = boneOnlyHidden;
    if (docTitle) {
      const name = app.path ? app.path.split(/[\\/]/).pop() : `${app.doc.name && app.doc.name !== 'untitled' ? app.doc.name : t('untitled')} ${t('(not saved yet)')}`;
      const dirty = app.dirty();
      const text = `${name}${dirty ? ' ●' : ''}`;
      if (text !== shownTitle) {
        shownTitle = text;
        docTitle.textContent = text;
        docTitle.title = dirty ? t('{name}: unsaved changes (File ▸ Save, Ctrl+S)', { name }) : name;
        docTitle.classList.toggle('dirty', dirty);
      }
    }
    const state = `${app.mode}|${app.workspace}|${app.keymap}|${document.documentElement.lang}`;
    if (state === shown) return;
    shown = state;
    const tip = `${t('Switch Setup / Animate')}${sc('mode.toggle') ? ` (${sc('mode.toggle')})` : ''}`;
    undoBtn.title = withShortcut(t('Undo'), app.keymap, 'edit.undo');
    redoBtn.title = withShortcut(t('Redo'), app.keymap, 'edit.redo');
    fitBtn.title = withShortcut(t('Fit the skeleton in view'), app.keymap, 'view.fit');
    bonesBtn.title = withShortcut(t('Show or hide bones'), app.keymap, 'view.bones');
    for (const [tab, m, label] of [
      [setupTab, Mode.Setup, t('SETUP')],
      [animateTab, Mode.Animate, t('ANIMATE')],
    ]) {
      tab.textContent = label;
      tab.className = `mode ${m}${app.mode === m ? ' active' : ''}`;
      tab.title = tip;
      tab.setAttribute('aria-selected', String(app.mode === m));
      // The lessons point at the tab that switches modes: the one not active.
      if (app.mode === m) tab.removeAttribute('data-tut');
      else tab.setAttribute('data-tut', 'mode');
    }
    Object.keys(WORKSPACES).forEach((id, i) => {
      tabs[i].className = `workspace-tab${app.workspace === id ? ' active' : ''}`;
      tabs[i].setAttribute('aria-selected', String(app.workspace === id));
    });
  };
}

// ---- panel splitters --------------------------------------------------------------------------

// Drag a splitter to resize the panels on either side; double-click restores the default size.
// Sizes are remembered on this machine. `max()` keeps room for the panel on the other side.
function splitter(el, cssVar, axis, sign, min, max) {
  // Set on the editor grid, not the document root: a drag then restyles the grid, not every element.
  const root = $('#app');
  const key = `rigby.layout${cssVar}`;
  const fallback = getComputedStyle(root).getPropertyValue(cssVar).trim();
  const apply = (px) => root.style.setProperty(cssVar, `${Math.round(Math.max(min, Math.min(max(), px)))}px`);
  try {
    const saved = parseFloat(localStorage.getItem(key));
    if (Number.isFinite(saved)) apply(saved);
  } catch {
    // Storage disabled: default sizes.
  }
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const start = axis === 'x' ? e.clientX : e.clientY;
    // A default in % (the tree's share of the side column) starts from the panel's measured size.
    const value = getComputedStyle(root).getPropertyValue(cssVar).trim();
    const size = value.endsWith('px') ? parseFloat(value) : el.previousElementSibling.getBoundingClientRect()[axis === 'x' ? 'width' : 'height'];
    const move = (ev) => apply(size + sign * ((axis === 'x' ? ev.clientX : ev.clientY) - start));
    const up = () => {
      el.classList.remove('dragging');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      try {
        localStorage.setItem(key, String(parseFloat(getComputedStyle(root).getPropertyValue(cssVar))));
      } catch {
        // Not remembered.
      }
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
  const reset = () => {
    root.style.setProperty(cssVar, fallback);
    try {
      localStorage.removeItem(key);
    } catch {
      // Nothing stored.
    }
  };
  el.addEventListener('dblclick', reset);
  el.title = t('Drag to resize · double-click to reset');
  // For saved layouts: the size now (px, or null while it is the default) and setting one.
  const get = () => {
    const v = root.style.getPropertyValue(cssVar).trim();
    return v.endsWith('px') ? parseFloat(v) : null;
  };
  const set = (px) => {
    if (!Number.isFinite(px)) return reset();
    apply(px);
    try {
      localStorage.setItem(key, String(parseFloat(getComputedStyle(root).getPropertyValue(cssVar))));
    } catch {
      // Not remembered.
    }
  };
  return { reset, get, set, name: cssVar.slice(2) };
}

const SPLITTERS = [
  [$('#split-left'), '--left', 'x', 1, 200, () => window.innerWidth - $('#dock-right').clientWidth - 360],
  [$('#split-right'), '--right', 'x', -1, 220, () => window.innerWidth - $('#dock-left').clientWidth - 360],
  [$('#split-bottom'), '--bottom', 'y', -1, 120, () => window.innerHeight - 220],
];
const splitters = SPLITTERS.map((args) => splitter(...args));
// The panel sizes for a saved layout: { left, right, bottom } in px (null keeps the default).
const regionSizes = {
  capture: () => Object.fromEntries(splitters.map((s) => [s.name, s.get()])),
  apply: (sizes) => {
    if (!sizes) return;
    for (const s of splitters) if (s.name in sizes) s.set(sizes[s.name]);
    window.dispatchEvent(new Event('resize'));
  },
};

// Where the panels sit (dockui.js): tab groups to the left, right and bottom of the viewport. A
// panel's tab drags it to another group or region; its pop-out button opens it in its own window.
// The Rig panel, while open, takes skins, constraints and events over from the tree.
const dock = installDock({
  appEl: $('#app'),
  onPopOut: inTauri ? (id) => sync?.detachPanel(id) : null,
  onChange: (layout) => {
    app.rigPanel = !!findPanel(layout, 'rig');
    app.changed();
  },
});

app.prefs.onChange((key) => {
  if (key !== 'interface.language' && key !== null) return;
  const before = document.documentElement.lang;
  applyLanguage();
  if (before !== document.documentElement.lang) {
    translateStatic();
    dock.refresh();
  }
  app.changed();
});

/** View ▸ Panels ▸ Reset panels: today's arrangement and region sizes. */
function resetLayout() {
  dock.reset();
  for (const s of splitters) s.reset();
  window.dispatchEvent(new Event('resize'));
  app.setStatus(statusMessage('Panels back in their default places'));
}

// ---- main loop --------------------------------------------------------------------------------

const viewport = new Viewport(app, $('#viewport'), $('#viewport-gl'));
// Vector images are drawn again from their source as sharp as the zoom needs (vectorart.js).
const vectorRes = new VectorResolution(app);
app.viewport = viewport;
// Panel detaching / sync / window layouts, now that the viewport exists (shortcuts forwarded from a
// detached window run against the authoritative editor App, which owns the undo history).
sync = installPanelSync(app, {
  inTauri,
  appEl: $('#app'),
  dock,
  sizes: regionSizes,
  runForwardedAction: (action) => runAction(app, action, { viewport, zoomActual, deleteSelectedKeys, closeMenu }),
  onMachinePose: (wire) => {
    remoteMachinePose = wire ? poseFromWire(app.doc, wire) : null;
  },
});
const dopesheet = new Dopesheet(app, $('#dopesheet'), $('#dopesheet canvas'));
const graph = new GraphEditor(app, $('#graph'), $('#graph canvas'));
const keyCtx = { viewport, zoomActual, deleteSelectedKeys, copySelectedKeys, cutSelectedKeys, pasteKeys, exitSelectModes, closeMenu, isMenuOpen, openPreferences: () => showPreferences(), openCommands: () => openCommands() };
installKeyboard(app, keyCtx);

/** Command search: every menu item (with its menu as the path) and every keyboard action not already in a menu. */
function openCommands() {
  closeMenu();
  openCommandSearch(() => {
    const out = [];
    for (const [title, items] of Object.entries(menus())) out.push(...menuCommands(items, [t(title)]));
    const named = new Set(out.map((c) => c.label));
    for (const [id, label] of KEY_ACTIONS) {
      if (named.has(t(label)) || id === 'app.commands' || id === 'menu.close') continue;
      out.push({ label: t(label), path: [t('Keyboard')], shortcut: shortcutLabel(app.keymap, id), run: () => runAction(app, id, keyCtx) });
    }
    return out;
  });
}
const renderMenuBar = buildMenuBar();

// In the browser, leaving the page (the home link, closing the tab) asks first when there are unsaved
// changes; a page closed with unsaved work keeps its auto-save for File ▸ Recover. The desktop
// app asks Save / Don't save / Cancel when its window closes (File ▸ Quit too).
if (!inTauri) {
  window.addEventListener('beforeunload', (e) => {
    if (!app.dirty()) return;
    e.preventDefault();
    e.returnValue = '';
  });
  window.addEventListener('pagehide', () => {
    if (!app.dirty()) recovery.endSession();
  });
} else {
  let closing = false;
  getCurrentWindow().onCloseRequested(async (e) => {
    e.preventDefault();
    if (closing) return;
    closing = true;
    try {
      if (!(await recovery.confirmQuit())) return;
      sync.closePanels();
      await getCurrentWindow().destroy();
    } finally {
      closing = false;
    }
  });
}
const tutorials = createTutorials(app, viewport, { refresh: () => renderNow() });

let pointersDown = 0;
let audioPlaying = false;
/** Element under the last press: its panel must not be rebuilt before the release, or the click is lost. */
let pressTarget = null;
window.addEventListener('pointerdown', (e) => {
  pointersDown++;
  pressTarget = e.target;
}, true);
window.addEventListener('pointerup', () => (pointersDown = Math.max(0, pointersDown - 1)), true);
window.addEventListener('pointercancel', () => (pointersDown = Math.max(0, pointersDown - 1)), true);
window.addEventListener('blur', () => (pointersDown = 0));

/** Panels are rebuilt when the app changes, except while the user is editing a field or pressing in them. */
/**
 * Panels are rebuilt when the app changes. While playing, the time moves every frame: panels that
 * show it (`every`: at most every that many ms) follow it; the others wait for a real change.
 * `structural`: rebuilt only when more than bone transforms changed (the tree shows no transform
 * values, so a drag doesn't rebuild it). `poseEvery`: while only transforms change (a drag), rebuilt
 * at most every that many ms; the last value always lands once the drag stops.
 */
const panels = [
  { el: $('#tree'), render: tree.render, built: -1, structural: true },
  { el: $('#rig'), render: rigPanel.render, built: -1 },
  { el: $('#machine'), render: machineUi.render, built: -1 },
  { el: $('#properties .content'), render: inspector.render, built: -1, every: 200, poseEvery: 66 },
  // The bar swaps to the Stop button when Play starts, which is not an edit: `stamp` rebuilds it.
  { el: $('#viewbar'), render: toolbar.render, built: -1, stamp: () => !!app.playMode?.on },
  { el: $('#controls'), render: renderControls, built: -1, every: 66 },
];

function editingIn(el) {
  const active = document.activeElement;
  // Keep a panel while a press inside it is held (playback otherwise rebuilds it every frame).
  if (pointersDown > 0 && pressTarget && el.contains(pressTarget)) return true;
  return widgetState.dragging || (active && el.contains(active) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName));
}

let lastFrame = performance.now();
let lastTitle = '';

let lastTime = 0;
let lastAnim = null;
let lastStatus = '';
let statusAt = 0;

/** Redraws everything at once (the tutorial arena uses it; the frame loop normally does this). */
function renderNow() {
  for (const p of panels) {
    p.builtStamp = p.stamp?.();
    p.built = app.version;
    p.builtStructure = app.structureVersion;
    p.builtTime = app.timeVersion;
    p.render(app, p.el);
  }
  viewport.draw();
  renderMenuBar();
}

/** Sets an element's text only when it differs (the frame loop runs 60 times a second). */
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function frame(now) {
  const dt = (now - lastFrame) / 1000;
  lastFrame = now;
  app.advancePlayback(dt);
  app.sanitize();
  // The State machine panel: its preview runs and its graph redraws (only while it is on screen).
  // Play mode sets the inputs from the keys first; its preview runs even with the panel closed.
  playMode.tick(app, dt);
  machineUi.tick(app, dt, $('#machine').offsetParent !== null, playMode.playing());
  // Audio tracks (Film) start with playback, and restart when the time jumps or loops.
  const jumped = app.playing && (!audioPlaying || app.anim !== lastAnim || app.time < lastTime || app.time - lastTime > 0.25);
  if (jumped && has(app, 'audio') && app.playDirection > 0) startAudio(app.doc, app.currentAnimation()?.name, app.time, clipTracks(app.doc, app.currentAnimation()?.name));
  if (!app.playing && audioPlaying) stopAudio();
  audioPlaying = app.playing && app.playDirection > 0;
  if (app.time !== lastTime || app.anim !== lastAnim) {
    if (!app.playing) app.discardPending(app.anim !== lastAnim ? 'animation changed' : 'time changed');
    lastTime = app.time;
    lastAnim = app.anim;
  }

  vectorRes.update();
  viewport.draw();
  // Play mode's recording copies the frame just drawn (a WebGL canvas is readable only now).
  playMode.recordFrame();
  // Picking a bone for a field: a crosshair over the viewport and the tree.
  if ($('#app').classList.contains('picking') !== !!app.pick) $('#app').classList.toggle('picking', !!app.pick);
  // Setup mode hides the timeline (keys are made in Animate), unless kept on or a lesson runs.
  const hideTimeline = app.mode === Mode.Setup && !app.timelineInSetup && !tutorials.coach?.running;
  if ($('#app').classList.contains('setup-hides-timeline') !== hideTimeline) {
    $('#app').classList.toggle('setup-hides-timeline', hideTimeline);
    window.dispatchEvent(new Event('resize'));
  }
  const showGraph = app.timelineView === 'graph' && !!app.currentAnimation();
  $('#graph').hidden = !showGraph;
  if (showGraph) {
    $('#dopesheet').hidden = true;
    $('.dopesheet-wrap .empty').hidden = true;
    graph.draw();
  } else {
    dopesheet.draw();
  }
  for (const p of panels) {
    const structureChanged = p.builtStructure !== app.structureVersion;
    const poseOnly = !structureChanged && p.built !== app.version;
    const changed = p.structural ? structureChanged : structureChanged || (poseOnly && (!p.poseEvery || now - (p.builtAt ?? 0) >= p.poseEvery));
    const timeMoved = p.every && p.builtTime !== app.timeVersion && now - (p.builtAt ?? 0) >= p.every;
    const stamp = p.stamp?.();
    if ((changed || timeMoved || stamp !== p.builtStamp) && !editingIn(p.el)) {
      p.builtStamp = stamp;
      p.built = app.version;
      p.builtStructure = app.structureVersion;
      p.builtTime = app.timeVersion;
      p.builtAt = now;
      p.render(app, p.el);
    }
  }
  renderMenuBar();
  // A message dims once it is old, so advice about an earlier action doesn't read as current.
  const status = app.status;
  if (status !== lastStatus) {
    lastStatus = status;
    statusAt = now;
  }
  setText($('#status-text'), status);
  const stale = now - statusAt > 8000;
  if ($('#status-text').classList.contains('stale') !== stale) $('#status-text').classList.toggle('stale', stale);
  const errors = log.unreadErrors;
  const badge = $('#status-log');
  setText(badge, errors ? `⚠ ${t('{count} error(s)', { count: errors })}` : t('Log'));
  badge.classList.toggle('has-errors', errors > 0);
  setText($('#status-info'), `${t('{bones} bones · {slots} slots', { bones: app.doc.bones.length, slots: app.doc.slots.length })} · ${Math.round(app.view.zoom * 100)}%`);

  app.commitHistory(pointersDown > 0 || isTyping(document.activeElement));
  const title = app.title();
  if (title !== lastTitle) {
    lastTitle = title;
    document.title = title;
    if (inTauri) getCurrentWindow().setTitle(title).catch(() => {});
  }
  sync.syncPanels();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

// Desktop: the splash screen shows this window once the panels are built, so it never opens blank.
// (Built here, not in the frame loop: a hidden window may not get animation frames.)
if (inTauri) {
  setTimeout(() => {
    try {
      renderNow();
    } finally {
      emit('editor-ready').catch(() => {});
    }
  }, 0);
}

// The editor starts with an empty project (demos are under File > Open demo); new users are
// offered the tour once. A link such as editor/?demo=nila (the website's Demos page) opens that
// demo instead.
// Work from an editor that crashed is offered back first; otherwise the last project reopens when
// that preference is on, or the welcome screen shows (Preferences ▸ General). Then, on the desktop,
// quiet update checks (a found update shows in the menu bar).
const linkedDemo = new URLSearchParams(location.search).get('demo');
if (linkedDemo && DEMOS.some((d) => d.id === linkedDemo)) app.openDemo(linkedDemo, false);
else {
  recovery.offerRecovery().then(async (offered) => {
    if (offered) return;
    const launched = await launchFile();
    if (launched) return openDesktopPaths([launched]);
    const last = recentProjects()[0];
    if (inTauri && app.prefs.get('files.reopenLast') && last?.kind === 'file') await app.openRecent(last);
    else {
      // A new release opens with its tour (once), then the welcome screen as usual.
      const welcome = () => app.prefs.get('general.welcome') && openWelcome(app, { tutorials, whatsNew });
      if (shouldShowWhatsNew() || new URLSearchParams(location.search).has('whatsnew')) openWhatsNew(app, { showPreferences, onClose: welcome });
      else welcome();
    }
  });
}

// The window starts hidden while the splash screen plays; the splash opens it when done. Show it
// anyway if the splash never does (unless it is still open, waiting for Start).
if (inTauri) {
  setTimeout(async () => {
    const splash = await Window.getByLabel('splash').catch(() => null);
    if (splash && (await splash.isVisible().catch(() => false))) return;
    getCurrentWindow().maximize().catch(() => {}).finally(() => getCurrentWindow().show().catch(() => {}));
  }, 10000);
}

/**
 * Desktop: opens the project among files dropped on the window or passed at launch (a work file
 * first, then a .skel, a skeleton .json, a backup); its images are read from next to it.
 */
async function openDesktopPaths(paths) {
  const rank = (p) => [/\.rigby$/i, /\.skel$/i, /\.json$/i, /\.rigby\d$/i].findIndex((re) => re.test(p));
  const path = paths.filter((p) => rank(p) >= 0).sort((a, b) => rank(a) - rank(b))[0];
  if (!path) return app.setStatus(statusMessage('Nothing to open: drop a Rigby2D work file (.rigby) or a skeleton (.json or .skel).'));
  if (!(await app.confirmDiscard())) return;
  const file = desktopFile(path);
  await app.openFrom(file.path, file.fs);
}

// Desktop: drop a project on the window to open it (as File ▸ Open).
document.body.dataset.dropHint = isDesktop ? t('Drop to open') : t('Drop to open: a project with its images and atlas');
onFileDrop({ hover: (on) => document.body.classList.toggle('drop-open', on), drop: openDesktopPaths });

// Browser: drop a project with its images and atlas on the window to open it (as File ▸ Open).
if (!isDesktop) {
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  const hint = (on) => document.body.classList.toggle('drop-open', on);
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    hint(true);
  });
  window.addEventListener('dragleave', (e) => {
    if (hasFiles(e) && --depth <= 0) (depth = 0), hint(false);
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    hint(false);
    const files = [...e.dataTransfer.files];
    if (!files.length || !(await app.confirmDiscard())) return;
    await app.openFiles(files);
  });
}

// Development builds expose the editor for debugging from the console.
if (import.meta.env.DEV) window.rigby = { app, dock, memoryFs, dopesheet, graph, viewport, scripts, log, tutorials, recovery, addons, machineUi };

// Scripts in the library load in the background, adding their tools to the Scripts menu.
// Enabled add-ons too (Edit ▸ Preferences ▸ Add-ons).
if (scripts.library.length) setTimeout(() => scripts.loadAll({ quiet: true }), 1500);
setTimeout(() => addons.loadEnabled(), 1500);
scheduleUpdateCheck(app);
installNudges({ share: () => openShareDialog(app), star: () => openExternal(LINKS.repo), fund: () => openExternal(LINKS.fund) });

// The editor's version at the right of the status bar; it opens About.
$('#status-version').textContent = VERSION ? `v${VERSION}` : 'dev';
$('#status-version').addEventListener('click', () => openAbout());
$('#status-log').addEventListener('click', () => toggleLogWindow());
$('#status-community').addEventListener('click', () => openExternal(COMMUNITY_URL));

