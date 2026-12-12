// SPDX-License-Identifier: MIT OR Apache-2.0
// Detached panel window: a real OS window (e.g. on a second monitor) that shows and edits one
// editor panel — chosen by ?panel=<id> in the URL. The editor window is the single authority (it
// owns the document, the undo history and the selection); this window forwards its shortcuts there
// and mirrors the state that comes back (see app.snapshotState / applyStateSnapshot and dock.js).
// Pointer edits run locally for instant feedback and are shipped to the editor, which records them
// as one undo step. To add a panel: register it in dock.js PANELS and add a builder below.

import './style.css';
import { App } from './app.js';
import { Dopesheet, renderControls, keySelectionIndices, applyKeySelection, copySelectedKeys, cutSelectedKeys, pasteKeys, exitSelectModes } from './timeline.js';
import { GraphEditor } from './graph.js';
import * as tree from './tree.js';
import * as inspector from './inspector.js';
import * as rigPanel from './rigpanel.js';
import * as machineUi from './machineui.js';
import { poseToWire } from './posewire.js';
import { installKeyboard } from './keys.js';
import { closeMenu, isMenuOpen, widgetState, h } from './widgets.js';
import { uiIcon } from './ui.js';
import { EV_SYNC, EV_CONTROL, EV_CLOSED, EV_IMAGE, EV_PICK, PANELS } from './dock.js';
import { layoutHotkeyDigit, listenForPlacement } from './panelsync.js';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { blockNativeContextMenu } from './platform.js';
import { emit, listen } from '@tauri-apps/api/event';
import { language, languageFor, setLanguage, t } from './i18n.js';
import { initThemes } from './themeui.js';

blockNativeContextMenu({ dev: import.meta.env.DEV });

// ---- panel views ------------------------------------------------------------------------------
// A builder returns { el, draw?(), rebuild?(), followsTime?, every? }: el is inserted into the
// window; draw runs every frame (canvas panels); rebuild runs when the document changes (DOM
// panels). followsTime panels also rebuild while playing, at most every `every` ms.

function buildTimeline(app) {
  const controls = h('div', { id: 'controls' });
  const dopeDiv = h('div', { id: 'dopesheet' }, h('canvas'));
  const graphDiv = h('div', { id: 'graph', hidden: true }, h('canvas'));
  const empty = h('div', { class: 'empty' });
  const wrap = h('div', { class: 'dopesheet-wrap' }, empty, dopeDiv, graphDiv);
  const el = h('section', { id: 'timeline' }, controls, wrap);
  const dopesheet = new Dopesheet(app, dopeDiv, dopeDiv.querySelector('canvas'));
  const graph = new GraphEditor(app, graphDiv, graphDiv.querySelector('canvas'));
  return {
    el,
    followsTime: true,
    every: 66,
    draw() {
      const showGraph = app.timelineView === 'graph' && !!app.currentAnimation();
      graphDiv.hidden = !showGraph;
      if (showGraph) {
        dopeDiv.hidden = true;
        empty.hidden = true;
        graph.draw();
      } else {
        dopesheet.draw();
      }
    },
    rebuild() {
      setText(empty, t('No animation. Create one in the editor window.'));
      renderControls(app, controls);
    },
  };
}

function buildTree(app) {
  const el = h('section', { id: 'tree', class: 'panel' });
  return { el, rebuild: () => tree.render(app, el) };
}

function buildInspector(app) {
  const content = h('div', { class: 'content scroll' });
  const el = h('section', { id: 'properties', class: 'panel' }, content);
  return { el, followsTime: true, every: 200, rebuild: () => inspector.render(app, content) };
}

function buildRig(app) {
  const el = h('section', { id: 'rig', class: 'panel' });
  return { el, rebuild: () => rigPanel.render(app, el) };
}

/**
 * The State machine panel. Its preview runs here (with the debugger), and the pose it shows goes to
 * the editor window, whose viewport draws it, once per change.
 */
function buildMachine(app) {
  const el = h('section', { id: 'machine', class: 'panel' });
  let last = performance.now();
  let sent = '';
  return {
    el,
    draw() {
      const now = performance.now();
      machineUi.tick(app, (now - last) / 1000, true);
      last = now;
      const p = machineUi.preview;
      const key = p.on && p.pose ? `${p.machine}|${p.revision}|${p.cursor}|${p.time}|${p.version}` : '';
      if (key === sent) return;
      sent = key;
      emit(EV_CONTROL, { machinePose: key ? poseToWire(p.pose) : null });
    },
    rebuild: () => machineUi.render(app, el),
  };
}

const BUILDERS = { timeline: buildTimeline, tree: buildTree, inspector: buildInspector, rig: buildRig, machine: buildMachine };

// ---- window setup -----------------------------------------------------------------------------

const panelId = new URLSearchParams(location.search).get('panel') || 'timeline';
const app = new App();
initThemes(app);
const $ = (sel) => document.querySelector(sel);
function applyLanguage(code) {
  setLanguage(code);
  const panel = PANELS[panelId] ?? PANELS.timeline;
  const title = `Rigby2D - ${t(panel.label)}`;
  document.title = title;
  $('#panel-dock').title = t('Dock this panel back into the editor');
  $('#panel-pin').title = t('Keep this window above other windows, other apps included');
  getCurrentWindow().setTitle(title).catch(() => {});
}
applyLanguage(app.prefs.get('interface.language') || languageFor(navigator.languages ?? [navigator.language]));
const body = $('#panel-body');
const view = (BUILDERS[panelId] ?? buildTimeline)(app);
body.replaceChildren(view.el);

// Image pixels are not part of the shared state (large, rarely needed), so fetch each one from the
// editor the first time a thumbnail here needs it, then cache it in this window's store and redraw.
const requestedImages = new Set();
app.onMissingImage = (name) => {
  if (requestedImages.has(name)) return;
  requestedImages.add(name);
  emit(EV_CONTROL, { needImage: name });
};
listen(EV_IMAGE, (e) => {
  const { name, url } = e.payload ?? {};
  if (!name || !url || app.images.contains(name)) return;
  const img = new Image();
  img.onload = () => {
    const c = h('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    app.images.insert(name, c);
    app.changed(); // the image arrived: rebuild so the thumbnail shows it
  };
  img.src = url;
});

// The shared state last seen, so a change coming from the editor is not echoed straight back.
let lastSync = '';
let lastSentDoc = null;
let gotFirst = false;
let built = -1;
let builtTime = -1;
let builtAt = 0;

// Derived from the snapshot so new shared fields are covered automatically; docJson excluded (huge,
// tracked separately) and the key selection folded in. Mirrors stateSignature in the editor window.
const signature = (s, keys) => JSON.stringify({ ...s, docJson: undefined, keys });

// Every shortcut (Delete, Ctrl+Z, K, …) is run by the editor window, which owns the document and
// the single undo history — so this window forwards the action instead of running it locally.
// A detached inspector has no viewport. The main window owns the Paper.js drawing.
app.sendVectorCommand = (vector) => emit(EV_CONTROL, { vector });
installKeyboard(app, {
  onAction: (action) => emit(EV_CONTROL, { action }),
  // Copy/paste act on this window's own dopesheet overlay, so they run here (not forwarded); the
  // paste's document change still ships to the editor as one undo step. Escape clears this window's
  // own copy/select modes before its deselect is forwarded.
  copySelectedKeys,
  cutSelectedKeys,
  pasteKeys,
  exitSelectModes,
  closeMenu,
  isMenuOpen,
});

// Ctrl+Alt+<digit> is not a keymap shortcut; forward it so a saved window layout loads even when a
// panel window (not the editor) has focus. The editor resolves the digit to a layout (panelsync).
// Capture phase: text fields stopPropagation() keydown, so a bubble listener would miss it when a
// field was focused.
window.addEventListener('keydown', (e) => {
  const digit = layoutHotkeyDigit(e);
  if (digit === null) return;
  e.preventDefault();
  emit(EV_CONTROL, { layoutHotkey: digit });
}, true);

// Reposition/resize this window when the editor loads a layout that moves an already-open panel.
listenForPlacement(panelId);

// Keep the panel from rebuilding mid-interaction (a held press inside it), so the click is not lost.
let pointersDown = 0;
let pressTarget = null;
window.addEventListener('pointerdown', (e) => ((pointersDown++), (pressTarget = e.target)), true);
window.addEventListener('pointerup', () => (pointersDown = Math.max(0, pointersDown - 1)), true);
window.addEventListener('pointercancel', () => (pointersDown = Math.max(0, pointersDown - 1)), true);
window.addEventListener('blur', () => (pointersDown = 0));

function busy() {
  const a = document.activeElement;
  if (pointersDown > 0 && pressTarget && body.contains(pressTarget)) return true;
  return widgetState.dragging || (a && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName));
}

listen(EV_SYNC, (e) => {
  if (e.payload.language && language() !== e.payload.language) applyLanguage(e.payload.language);
  app.applyStateSnapshot(e.payload);
  applyKeySelection(app, e.payload.keys);
  const s = app.snapshotState();
  lastSync = signature(s, keySelectionIndices(app));
  if (e.payload.docJson) lastSentDoc = s.docJson;
  gotFirst = true;
  built = -1;
});

// Docking (the ⤓ button) or closing the window both re-dock this panel into the editor.
function dockBack() {
  emit(EV_CLOSED, { panel: panelId });
  getCurrentWindow().destroy().catch(() => {});
}
$('#panel-dock').addEventListener('click', () => dockBack());

// Pin: keeps this window above every other window (other apps too), remembered per panel.
const PIN_KEY = `rigby.panel.pin.${panelId}`;
function setPinned(on) {
  const btn = $('#panel-pin');
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', String(on));
  getCurrentWindow().setAlwaysOnTop(on).catch(() => {});
  try {
    localStorage.setItem(PIN_KEY, on ? '1' : '0');
  } catch {}
}
$('#panel-pin').replaceChildren(uiIcon('pin', 'sm'));
$('#panel-pin').addEventListener('click', () => setPinned(!$('#panel-pin').classList.contains('on')));
let pinned = false;
try {
  pinned = localStorage.getItem(PIN_KEY) === '1';
} catch {}
if (pinned) setPinned(true);
getCurrentWindow().onCloseRequested(() => {
  if (panelId === 'machine') emit(EV_CONTROL, { machinePose: null });
  emit(EV_CLOSED, { panel: panelId });
});

/** Ships this window's edits and selection to the editor, once the first full state has arrived. */
function sendState() {
  if (!gotFirst) return;
  const s = app.snapshotState();
  const keys = keySelectionIndices(app);
  const sig = signature(s, keys);
  const docChanged = s.docJson !== lastSentDoc;
  if (sig === lastSync && !docChanged) return;
  lastSync = sig;
  // Payload is the snapshot itself plus the key selection; the document rides only when it changed.
  const payload = { ...s, keys };
  if (docChanged) lastSentDoc = s.docJson;
  else delete payload.docJson;
  emit(EV_CONTROL, payload);
}

/** Sets an element's text only when it differs (the loop runs 60 times a second). */
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function frame(now) {
  // The editor window drives playback and syncs the time here; this window never advances it.
  app.sanitize();
  view.draw?.();
  const timeMoved = view.followsTime && builtTime !== app.timeVersion && now - builtAt >= (view.every ?? 66);
  if ((built !== app.version || timeMoved) && !busy()) {
    built = app.version;
    builtTime = app.timeVersion;
    builtAt = now;
    view.rebuild?.();
  }
  setText($('#status-text'), app.status);
  setText($('#status-info'), t('{bones} bones · {slots} slots', { bones: app.doc.bones.length, slots: app.doc.slots.length }));

  // Settle a finished pointer edit into the document, then ship edits and selection to the editor.
  app.commitHistory(pointersDown > 0 || busy());
  sendState();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Picking a bone (a constraint's driver, a mask's bones): this window has no viewport, so the editor
// window picks. Its status line and highlight show the prompt; the bone clicked there comes back
// here, where `done` makes the edit like any other in this window.
{
  const finishHere = app.finishPick.bind(app);
  app.startPick = (prompt, done, vars) => {
    app.pick = { prompt, done };
    app.changed();
    emit(EV_CONTROL, { pickStart: { panel: panelId, prompt, vars } });
  };
  app.finishPick = (bone) => {
    if (app.pick && (bone === null || bone === undefined)) emit(EV_CONTROL, { pickCancel: panelId });
    finishHere(bone);
  };
  listen(EV_PICK, (e) => {
    if (e.payload?.panel !== panelId || !app.pick) return;
    const bone = e.payload.bone;
    if (bone === null || bone === undefined) {
      app.pick = null;
      app.changed();
    } else finishHere(bone);
  });
}

// Ask the editor for the first full state (it holds the open project).
emit(EV_CONTROL, { ready: true });
