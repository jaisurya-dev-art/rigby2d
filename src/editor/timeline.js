// SPDX-License-Identifier: MIT OR Apache-2.0
// Bottom panel: animation list, transport controls and the dopesheet (the graph editor is graph.js).

import { has, timecode } from './workspaces.js';
import { Animation } from '../core/animation.js';
import { listConstraints } from '../core/constraintdata.js';
import { animationNameTaken, renameAnimation } from '../core/machinerefs.js';
import { keyedChannels, setConstraintCurve } from '../core/constraintkeys.js';
import { EASE_IN, EASE_IN_OUT, EASE_OUT, LINEAR, STEPPED, cloneCurve, isBezier } from '../core/curve.js';
import { uniqueName } from '../core/model.js';
import { FPS, Mode, saveSetting, selBone, selSlot, snap } from './app.js';
import * as edit from './edit.js';
import { clearSpan, findTrack, makeClipboard, pasteClipboard, planPaste, previewKeys, reverseClipboard, trackRef } from './keyclip.js';
import { dragValue, h, isMenuOpen, popupMenu, select } from './widgets.js';
import { framesText, parseFrames, playBounds, scrubTime } from './playrange.js';
import { button, dialog, iconButton, segmented, toggleButton, uiIcon } from './ui.js';
// The dopesheet's row order and key-selection-by-index live in keyorder.js (core-only, so the
// selection round trip can be tested in Node). Re-exported here so the windows import them as before.
import { shownTracks as tracks, trackKeys, tweenSpans } from './keyorder.js';
import { askText } from './resultui.js';
import { breakdownPose, deleteTime, insertTime, offFrameKeysIn, snapKeysToFrames } from './timeops.js';
import { applyAutoCurves } from './curveauto.js';
import { drawLanes, laneActors, pressLane } from './sceneui.js';
import { statusMessage, t, tn } from './i18n.js';
import { FPS_PRESETS, formatFps } from './output.js';
import { shortcutLabel, withShortcut } from './keymap.js';
import { canvasColor } from './canvascolors.js';
export { orderedKeys, keySelectionIndices, applyKeySelection } from './keyorder.js';

const GUTTER = 170;
const ROW = 20;
const RULER = 22;

/**
 * The time readout: timecode and frame in the Film workspace, frame and seconds in Game. Numbers
 * are padded to the animation's length and the box has one width in both workspaces, so nothing
 * next to it moves while playing or when switching workspaces.
 */
function timeReadout(app, anim) {
  const frames = Math.round(app.time * FPS);
  const width = String(Math.max(1, Math.round((anim?.duration ?? 0) * FPS))).length;
  const frame = t('frame {frame}', { frame: String(frames).padStart(width, ' ') });
  const film = has(app, 'timecode');
  const text = film ? `${timecode(app.time, FPS)}  ${frame}` : `${frame}  ${app.time.toFixed(2).padStart(String(Math.floor(anim?.duration ?? 0)).length + 3, ' ')}s`;
  return h('span', { class: 'mono time-readout', title: film ? t('Timecode (minutes:seconds:frames) and frame') : t('Frame and seconds') }, text);
}

/** The animation frame rate (a project setting, also written to exports), as on most timelines. */
function fpsSelect(app) {
  const s = app.doc.settings;
  const options = FPS_PRESETS.includes(s.fps) ? FPS_PRESETS : [...FPS_PRESETS, s.fps].sort((a, b) => a - b);
  const el = select(
    options.map((f) => [f, `${formatFps(f)} fps`]),
    s.fps,
    (v) => {
      s.fps = v;
      app.changed();
      noteOffFrameKeys(app);
    },
  );
  el.classList.add('fps');
  el.title = t('Frame rate of the project (also written to exports)');
  return el;
}

/** The playback speed menu: as narrow as its longest choice, with a tooltip. */
function speedSelect(...args) {
  const el = select(...args);
  el.classList.add('speed');
  el.title = t('Playback speed');
  return el;
}

/**
 * Transport and animation controls (rebuilt when the app changes), in groups: the animation, playback,
 * keys and the view. The bar stays on one line: when it is narrow, labels hide (tooltips keep them).
 */
export function renderControls(app, el) {
  const anim = app.currentAnimation();
  const names = app.doc.animations.map((a, i) => [i, a.name]);
  const changed = (fn) => (...args) => {
    fn(...args);
    app.changed();
  };
  const group = (cls, ...children) => h('div', { class: `tl-group ${cls}` }, ...children.flat().filter(Boolean));
  const tut = (el, id) => {
    el.dataset.tut = id;
    return el;
  };

  // Renaming swaps the animation menu for a name field in place. Enter or leaving it saves, Escape cancels.
  const rename = () => {
    const menu = animation.querySelector('select');
    if (!anim || !menu) return;
    const input = h('input', { type: 'text', value: anim.name, spellcheck: false, class: 'tl-rename', title: t('Animation name') });
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (save && name && name !== anim.name && animationNameTaken(app.doc, name, anim)) {
        // Two animations can't share a name: exports and state machines find them by it.
        app.setStatus(statusMessage('An animation named {name} already exists. Pick another name', { name }));
        input.replaceWith(menu);
        return;
      }
      if (save && name && name !== anim.name) {
        input.blur(); // the bar is not rebuilt while a field in it has focus
        renameAnimation(app.doc, anim, name);
        app.changed();
      } else input.replaceWith(menu);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    menu.replaceWith(input);
    input.focus();
    input.select();
  };

  const animation = group(
    'tl-animation',
    names.length
      ? select(
          names,
          app.anim ?? 0,
          (i) => {
            app.anim = i;
            app.time = 0;
            app.selectedKeys.clear();
            app.changed();
          },
          { tut: 'timeline:animations' },
        )
      : h('span', { class: 'tl-empty' }, t('(no animation)')),
    tut(
      iconButton('plus', {
        title: t('New animation'),
        onclick: changed(() => {
          app.doc.animations.push(new Animation(uniqueName('animation', (n) => app.doc.animations.some((a) => a.name === n)), 1));
          app.anim = app.doc.animations.length - 1;
          app.mode = Mode.Animate;
          app.time = 0;
          renameNext = true;
        }),
      }),
      'timeline:new',
    ),
    anim
      ? [
          iconButton('pencil', { title: t('Rename animation (or double-click its name)'), onclick: rename }),
          h('span', { class: 'tl-label' }, t('Length')),
          // Frames, with the seconds in brackets. Typing "3s" sets 3 seconds (in frames at the project rate).
          Object.assign(
            dragValue(Math.max(1, Math.round(anim.duration * FPS)), changed((v) => (anim.duration = v / FPS)), {
              speed: 0.25, min: 1, max: 600 * FPS, decimals: 0, format: (v) => framesText(v, FPS), parse: (text) => parseFrames(text, FPS),
            }),
            { title: t('Length in frames. Type 3s for 3 seconds.'), style: 'width: 104px' },
          ),
          ...playRangeFields(app, anim, changed),
          iconButton('trash-2', {
            title: t('Delete animation'),
            onclick: changed(() => {
              app.doc.animations.splice(app.anim, 1);
              app.anim = app.doc.animations.length ? 0 : null;
              app.selectedKeys.clear();
            }),
          }),
        ]
      : null,
  );

  animation.querySelector('select')?.addEventListener('dblclick', rename);

  const noAnim = app.anim === null;
  const playback = group(
    'tl-playback',
    iconButton('skip-back', {
      title: withShortcut(t('Go to start'), app.keymap, 'time.start'),
      onclick: changed(() => {
        app.time = 0;
        app.playing = false;
      }),
    }),
    iconButton('chevron-left', { title: withShortcut(t('Previous frame'), app.keymap, 'frame.previous'), onclick: () => app.stepFrame(-1) }),
    tut(iconButton(app.playing ? 'pause' : 'play', { title: withShortcut(t('Play / pause'), app.keymap, 'play.forward'), disabled: noAnim, active: app.playing, onclick: () => app.togglePlay() }), 'timeline:play'),
    tut(iconButton('chevron-right', { title: withShortcut(t('Next frame'), app.keymap, 'frame.next'), onclick: () => app.stepFrame(1) }), 'timeline:next'),
    toggleButton(t('Loop'), app.looping, changed((on) => (app.looping = on)), { icon: 'repeat', title: withShortcut(t('Toggle looping'), app.keymap, 'loop.toggle') }),
    toggleButton(t('Boomerang'), app.boomerang, changed((on) => (app.boomerang = on)), {
      icon: 'arrow-left-right',
      disabled: !app.looping,
      title: t('Boomerang: with Loop on, plays to the end and back (only a preview: exports are unchanged)'),
    }),
    fpsSelect(app),
  );

  const keys = group(
    'tl-keys',
    tut(button(t('Key'), { icon: 'diamond', shortcut: 'K', title: t('Key the selection'), disabled: app.mode !== Mode.Animate, onclick: () => edit.keySelection(app) }), 'timeline:key'),
    iconButton('copy', { title: t('Copy selected keys (Ctrl+C)'), disabled: !app.selectedKeys.size, onclick: () => copySelectedKeys(app) }),
    iconButton('clipboard-paste', { title: t('Paste keys at the playhead (Ctrl+V)'), disabled: !hasClipboard(), onclick: () => pasteKeys(app) }),
    iconButton('columns-3', {
      title: t('Select whole frame columns: drag to select a range, Alt+drag to add another. Click again for key select.'),
      active: frameSelectActive(),
      onclick: () => toggleFrameSelect(app),
    }),
    iconButton('copy-plus', {
      title: t('Multi-select: each drag adds another area (keys or columns) without holding Ctrl/Alt. Copy or Escape ends it.'),
      active: multiAddActive(),
      onclick: () => toggleMultiAdd(app),
    }),
    button(pasteModeLabel(), {
      kind: 'ghost',
      title: t('How paste treats keys already there: Merge, Overwrite (the copied tracks) or Overwrite all (the whole area). Click to switch.'),
      onclick: () => cyclePasteMode(app),
    }),
    iconButton('git-commit-horizontal', {
      title: t('Breakdown: pose the selected bones part of the way between their previous and next keys'),
      disabled: app.mode !== Mode.Animate,
      onclick: (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        breakdownMenu(app, r.left, r.bottom + 4);
      },
    }),
    iconButton('move-horizontal', {
      title: t('Retime (scale the selected keys’ timing): show the drag handles for one use. Or right-click + drag anytime.'),
      active: retimeArmedActive(),
      onclick: () => toggleRetime(app),
    }),
  );
  if (pasteModeActive()) keys.querySelector('.ui-btn-ghost').classList.add('active');

  const view = group(
    'tl-view',
    segmented(
      [
        ['dopesheet', t('Dopesheet')],
        ['graph', t('Graph')],
      ],
      app.timelineView,
      changed((id) => (app.timelineView = id)),
      { title: t('Timeline view') },
    ),
    // Only the selected bones' and slots' rows (all of them when nothing is selected).
    iconButton('filter', {
      title: app.dopesheetSelectedOnly ? t('Showing the selection’s tracks only. Click to show every track.') : t('Show only the selected bones’ and slots’ tracks'),
      active: !!app.dopesheetSelectedOnly,
      onclick: () => {
        app.dopesheetSelectedOnly = !app.dopesheetSelectedOnly;
        saveSetting('rigby.timeline.selectedOnly', app.dopesheetSelectedOnly ? '1' : '0');
        app.changed();
      },
    }),
    // The time readout last, where the eye ends up after the tools, with the playback speed next to it.
    anim ? timeReadout(app, anim) : null,
    speedSelect(
      [
        [0.1, '0.1×'],
        [0.25, '0.25×'],
        [0.5, '0.5×'],
        [1, '1×'],
        [1.5, '1.5×'],
        [2, '2×'],
      ],
      app.playSpeed ?? 1,
      changed((v) => (app.playSpeed = v)),
      { tut: 'timeline:speed' },
    ),
  );

  el.replaceChildren(animation, h('span', { class: 'vsep' }), playback, h('span', { class: 'vsep' }), keys, h('span', { class: 'tl-spacer' }), view);
  // A new animation opens straight into its name field.
  if (renameNext && el.isConnected) {
    renameNext = false;
    rename();
  }
}

let renameNext = false;

/** Deletes every selected key. */
export function deleteSelectedKeys(app) {
  const anim = app.currentAnimation();
  if (!anim || !app.selectedKeys.size) return;
  const drop = (keys) => {
    for (let i = keys.length - 1; i >= 0; i--) if (app.selectedKeys.has(keys[i])) keys.splice(i, 1);
  };
  for (const tl of [...anim.bones, ...anim.slots]) for (const v of Object.values(tl)) if (Array.isArray(v)) drop(v);
  for (const tl of [...anim.deform, ...anim.ik]) drop(tl.keys);
  drop(anim.drawOrder);
  drop(anim.events);
  for (const t of keyedChannels(anim, listConstraints(app.doc))) drop(t.keys);
  for (const keys of sequenceLists(anim)) drop(keys);
  pruneConstraintKeys(anim);
  const count = app.selectedKeys.size;
  app.selectedKeys.clear();
  anim.prune();
  app.setStatus(count === 1 ? statusMessage('Deleted 1 key') : statusMessage('Deleted {count} keys', { count }));
}

// ---- copy and paste ---------------------------------------------------------------------------
// The selected keys are copied with their absolute times; on paste the earliest lands on the
// playhead. The clipboard lives for the editor session (not the OS clipboard): keys hold arbitrary
// values (vectors, deform meshes, event fields) that do not round-trip as text. The paste math and
// the overflow decision are in keyclip.js (pure, unit-tested); this file supplies the track lookup.

// `clipboard` holds the copied keys; while it is set the copy is "armed": the source keys and their
// frame span are drawn green and a pulsing purple preview of the paste follows the playhead. Pasting
// or Escape disarms it (the green and the preview disappear); so does starting a fresh selection.
let clipboard = null;
let copiedSource = null; // the original key objects a copy marks green while armed
// The paste preview shows the keys reversed while Shift is held (Ctrl+Shift+V pastes reversed) or
// the pointer is over a "Paste reversed" menu item.
let previewReversed = false;
let previewMenuReversed = false;
// The menu flag only counts while a menu is open (Escape can close it under the pointer).
const reversedPreview = () => previewReversed || (previewMenuReversed && isMenuOpen());
/** Shows (or stops showing) the paste preview reversed, for menu items that paste reversed. */
export function setPastePreviewReversed(on) {
  previewMenuReversed = on;
}
if (typeof window !== 'undefined') {
  const shift = (e) => (previewReversed = e.shiftKey);
  window.addEventListener('keydown', shift, true);
  window.addEventListener('keyup', shift, true);
  window.addEventListener('blur', () => (previewReversed = false));
}
let frameSelect = false; // true while the dopesheet is armed to select whole frame columns
let multiAdd = false; // true makes every selection gesture add to the selection (multi-region)
// How paste treats existing keys in the pasted area: 'none' merges, 'overwrite' clears the span in
// the copied tracks, 'full' clears it in every track the selection spanned (even empty ones).
let pasteMode = 'none';
/** Start and end frame of the play range (editor only: playback loops inside it), and a reset. */
function playRangeFields(app, anim, changed) {
  const total = Math.max(1, Math.round(anim.duration * FPS));
  const [lo, hi] = playBounds(anim).map((v) => Math.round(v * FPS));
  const setRange = (a, b) => {
    a = Math.max(0, Math.min(a, total - 1));
    b = Math.max(a + 1, Math.min(b, total));
    anim.range = a === 0 && b === total ? undefined : [a / FPS, b / FPS];
    if (anim.range) app.time = Math.min(Math.max(app.time, anim.range[0]), anim.range[1]);
  };
  const field = (v, on, title) =>
    Object.assign(dragValue(v, changed(on), { speed: 0.25, min: 0, max: total, decimals: 0, parse: (text) => parseFrames(text, FPS) }), { title, style: 'width: 44px' });
  const fields = [
    h('span', { class: 'tl-label', title: t('Playback loops between these frames. Only in the editor: exports play the whole animation.') }, t('Play')),
    field(lo, (v) => setRange(v, hi), t('Play from frame')),
    h('span', { class: 'tl-dash' }, '-'),
    field(hi, (v) => setRange(lo, v), t('Play to frame')),
  ];
  if (anim.range) fields.push(iconButton('x', { title: t('Play the whole animation'), onclick: changed(() => (anim.range = undefined)) }));
  return fields;
}

const PASTE_MODES = ['none', 'overwrite', 'full'];
const PASTE_LABELS = { none: tn('Merge'), overwrite: tn('Overwrite'), full: tn('Overwrite all') };
let selectionIsColumns = false; // the current selection came from the ruler (whole columns), not a box
let retimeArmed = false; // true shows the retiming handles for one use (otherwise hidden)
// The areas the current selection was built from, each { f0, f1, r0, r1, full } in frames/rows, so the
// copy preview can draw one coloured band per section instead of one band across the gaps.
let selectionRegions = [];
// The app.docEpoch this window last reconciled to. When a project is opened/created the epoch bumps
// (it rides the state snapshot, so a detached window sees it too) and reconcileToDocument disarms the
// copy: its clipboard holds keys from the old project, so pasting them — or showing their preview
// over the new one — would be wrong.
let docEpochSeen = 0;

/** Drops the armed copy and select modes when the open document was replaced (open/new/sample). */
function reconcileToDocument(app) {
  if (app.docEpoch === docEpochSeen) return;
  docEpochSeen = app.docEpoch;
  exitSelectModes();
}

// The app.timelineClipStamp this window last reconciled. The clipboard is module-local for fast draws,
// but it is mirrored on `app` (serializable) so it crosses windows in the state snapshot.
let clipStampSeen = 0;

/** Keeps the module clipboard in step with the shared app.timelineClip, both ways: adopt a copy that
 *  arrived from the other window (stamp moved), else publish a copy made here (the vars diverged). So
 *  detaching/docking the timeline carries the armed copy and its preview to the window that now shows
 *  the dopesheet. The per-diamond green source tint (copiedSource) stays window-local — the green band
 *  from clipboard.regions still marks the source area. */
function syncClipboard(app) {
  if (app.timelineClipStamp !== clipStampSeen) {
    clipStampSeen = app.timelineClipStamp;
    clipboard = app.timelineClip;
    copiedSource = null;
  } else if (clipboard !== app.timelineClip) {
    app.timelineClip = clipboard;
    app.timelineClipStamp++;
    clipStampSeen = app.timelineClipStamp;
  }
}

/** Whether there is something to paste (drives the Paste button and menu item). */
export function hasClipboard() {
  return clipboard !== null;
}

/** Disarms the copy without a message (a fresh selection replaces it). */
function endCopyArming() {
  clipboard = null;
  copiedSource = null;
}

/** Copies the selected keys to the dopesheet clipboard, grouped by their track, and arms the copy. */
/** Copies the selected keys, then deletes them. */
export function cutSelectedKeys(app) {
  if (!app.currentAnimation() || !app.selectedKeys.size) {
    app.setStatus(statusMessage('Select keys to cut'));
    return;
  }
  copySelectedKeys(app);
  deleteSelectedKeys(app);
  app.changed();
}

export function copySelectedKeys(app) {
  const anim = app.currentAnimation();
  if (!anim || !app.selectedKeys.size) {
    app.setStatus(statusMessage('Select keys to copy'));
    return;
  }
  const groups = [];
  const source = new Set();
  for (const { track } of tracks(app, anim)) {
    const picked = (trackKeys(anim, track) ?? []).filter((k) => app.selectedKeys.has(k));
    if (picked.length) groups.push({ track, keys: picked });
    for (const k of picked) source.add(k);
  }
  // The clipboard names its tracks (trackRef), so a paste after bones were added or deleted, or into
  // another animation, still lands on the same bone, slot, deform or IK track.
  clipboard = makeClipboard(groups.map((g) => ({ track: trackRef(app.doc, anim, g.track), keys: g.keys })).filter((g) => g.track));
  if (clipboard) {
    clipboard.rowRange = rowSpanOf(app, anim, groups); // copied rows, for the fallback region below
    // One coloured band per copied section (fall back to a single band over the whole copy).
    clipboard.regions = selectionRegions.length
      ? selectionRegions.map((r) => ({ ...r }))
      : [{ f0: Math.round(clipboard.origin * FPS), f1: Math.round((clipboard.origin + clipboard.span) * FPS), r0: clipboard.rowRange.min, r1: clipboard.rowRange.max, full: selectionIsColumns }];
    // The copied AREA's frame span (the green band, blank columns the box swept included), stored as
    // times relative to the paste origin, so overwrite clears/marks the whole band — not just the keys.
    const originFrame = Math.round(clipboard.origin * FPS);
    let minF = Infinity;
    let maxF = -Infinity;
    for (const r of clipboard.regions) {
      minF = Math.min(minF, r.f0);
      maxF = Math.max(maxF, r.f1);
    }
    if (!Number.isFinite(minF)) {
      minF = originFrame;
      maxF = originFrame + Math.round(clipboard.span * FPS);
    }
    clipboard.cover = { start: (minF - originFrame) / FPS, end: (maxF - originFrame) / FPS };
    // The tracks the area spans, by name, for 'full' overwrite: rows sit in a different order in
    // another animation, so clearing by row number would hit unrelated tracks. null: every track
    // (a column selection from the ruler).
    const rowsNow = tracks(app, anim);
    const { lo, hi } = coverRowBounds(clipboard, rowsNow.length);
    clipboard.area = clipboard.regions.some((r) => r.full)
      ? null
      : rowsNow.slice(lo, hi + 1).map(({ track }) => trackRef(app.doc, anim, track)).filter(Boolean);
  }
  copiedSource = clipboard ? source : null;
  // Copying ends the selection gestures (Frames and Multi): the mouse is now free to pick a paste
  // spot without the next click being read as a new selection that would cancel the copy.
  frameSelect = false;
  multiAdd = false;
  clearRegions(); // the copy snapshotted them; the next selection gesture starts fresh
  const n = clipboard?.count ?? 0;
  app.setStatus(statusMessage('Copied {count} key(s): move the playhead and paste (Ctrl+V), or press Escape to cancel', { count: n }));
}

/** The dopesheet track id a copied track has in `anim` now (its row, if it has one). */
function copiedId(app, anim, ref) {
  return trackId(findTrack(app.doc, anim, ref) ?? ref);
}

/** The rows of `rows` (this animation's dopesheet) that 'full' overwrite clears: the tracks the
 *  copied area spanned, found by name. */
function areaRows(app, anim, rows) {
  if (!clipboard.area) return rows.map((_, r) => r);
  const ids = new Set(clipboard.area.map((ref) => copiedId(app, anim, ref)));
  return rows.flatMap(({ track }, r) => (ids.has(trackId(track)) ? [r] : []));
}

/** The min/max dopesheet row the copied tracks occupy (so 'full' overwrite can clear between them). */
function rowSpanOf(app, anim, groups) {
  const rows = tracks(app, anim);
  const idx = new Map(rows.map(({ track }, r) => [trackId(track), r]));
  let min = Infinity;
  let max = -Infinity;
  for (const g of groups) {
    const r = idx.get(trackId(g.track));
    if (r === undefined) continue;
    min = Math.min(min, r);
    max = Math.max(max, r);
  }
  return max >= min ? { min, max } : { min: 0, max: 0 };
}

/** The row range the copied AREA covers (its selection regions), so 'full' overwrite clears/marks the
 *  whole area's height — every row the selection spanned, not only the ones with a copied key. */
function coverRowBounds(clipboard, rowCount) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of clipboard.regions ?? []) {
    if (r.full) return { lo: 0, hi: rowCount - 1 };
    lo = Math.min(lo, r.r0);
    hi = Math.max(hi, r.r1);
  }
  if (!Number.isFinite(lo)) return { lo: 0, hi: rowCount - 1 };
  return { lo: Math.max(0, lo), hi: Math.min(rowCount - 1, hi) };
}

/** Escape's reset for the timeline: cancels any armed copy and leaves the Frames/Multi/Retime modes. */
export function exitSelectModes() {
  endCopyArming();
  clearRegions();
  frameSelect = false;
  multiAdd = false;
  retimeArmed = false;
}

/** Whether the retiming handles are shown (drives the ⇔ Retime button). */
export function retimeArmedActive() {
  return retimeArmed;
}

/** Arms (or disarms) the retiming handles. They scale the selected keys' timing, then disarm. */
export function toggleRetime(app) {
  retimeArmed = !retimeArmed;
  app.setStatus(retimeArmed ? statusMessage('Retime: drag an end of the selected range to scale its timing (one use). Right-drag works anytime.') : statusMessage('Retime off.'));
}

/** Records a selection area so the copy preview can colour each copied section on its own. */
function setRegion(region, add) {
  if (add) selectionRegions.push(region);
  else selectionRegions = [region];
}

function clearRegions() {
  selectionRegions = [];
}

/** The dopesheet row a pixel y falls on. */
function rowAt(y) {
  return Math.max(0, Math.floor((y - RULER) / ROW));
}

/** Whether frame-column selection is armed (drives the ▦ Frames button). */
export function frameSelectActive() {
  return frameSelect;
}

/** Toggles frame-column selection: drag selects whole columns instead of key boxes. */
export function toggleFrameSelect(app) {
  frameSelect = !frameSelect;
  if (frameSelect) endCopyArming(); // re-arming a column selection drops any pending copy
  app.setStatus(frameSelect ? statusMessage('Frame columns: drag (or Alt+drag) to select. Alt or Multi add more.') : statusMessage('Key select: drag a box over the keys.'));
}

/** Whether multi-region add is on (drives the Multi button). */
export function multiAddActive() {
  return multiAdd;
}

/** Toggles multi-region select: every box or column adds to the selection, no Ctrl/Alt needed. */
export function toggleMultiAdd(app) {
  multiAdd = !multiAdd;
  if (multiAdd) endCopyArming();
  app.setStatus(multiAdd ? statusMessage('Multi-select: each drag adds another area. Copy or Escape to finish.') : statusMessage('Single select.'));
}

/** The paste mode's button label (changes as it cycles). */
export function pasteModeLabel() {
  return t(PASTE_LABELS[pasteMode]);
}

/** Whether paste is in an overwriting mode (drives the button's active state). */
export function pasteModeActive() {
  return pasteMode !== 'none';
}

/** Cycles paste between Merge, Overwrite (copied tracks) and Overwrite all (whole area). */
export function cyclePasteMode(app) {
  pasteMode = PASTE_MODES[(PASTE_MODES.indexOf(pasteMode) + 1) % PASTE_MODES.length];
  const msg = {
    none: statusMessage('Paste merges: existing keys between the pasted ones are kept.'),
    overwrite: statusMessage('Paste overwrites: clears existing keys in the pasted area, in the copied tracks.'),
    full: statusMessage('Paste overwrites all: clears the whole pasted area, even tracks with no copied key.'),
  };
  app.setStatus(msg[pasteMode]);
}

/** The key list a copied track pastes into, creating bone/slot timelines as needed. Other track
 *  kinds (deform, IK, constraints, sequences, draw order, events) paste only where they exist. */
function resolveTrackKeys(anim, track) {
  if (track.bone !== undefined && track.channel) return anim.boneTimelineMut(track.bone)[track.channel];
  if (track.slot !== undefined) return anim.slotTimelineMut(track.slot)[track.channel ?? 'attachment'];
  return trackKeys(anim, track) ?? null;
}

/**
 * Pastes the clipboard at the playhead. Prompts when the keys would run past the animation's end.
 * `reversed` pastes the keys back to front, so the copied motion plays backwards.
 */
export function pasteKeys(app, { reversed = false } = {}) {
  reconcileToDocument(app); // never paste the old project's keys if a new one was opened (e.g. in graph view)
  const anim = app.currentAnimation();
  if (!anim) {
    app.setStatus(statusMessage('Select an animation to paste into'));
    return;
  }
  if (!clipboard) {
    app.setStatus(statusMessage('Nothing to paste: copy keys first (Ctrl+C)'));
    return;
  }
  const clip = reversed ? reverseClipboard(clipboard) : clipboard;
  const pasteTime = snap(app.time);
  const plan = planPaste(clip, pasteTime, anim.duration, FPS);
  if (plan.fits) {
    applyPaste(app, anim, pasteTime, { mode: 'all' }, clip);
    return;
  }
  overflowDialog(plan.extraFrames, {
    expand: () => {
      anim.duration = plan.lastTime;
      applyPaste(app, anim, pasteTime, { mode: 'all' }, clip);
    },
    clip: () => applyPaste(app, anim, pasteTime, { mode: 'clip', limit: anim.duration }, clip),
    cancel: () => app.setStatus(statusMessage('Paste cancelled')),
  });
}

function applyPaste(app, anim, pasteTime, opts, clip) {
  app.playing = false;
  app.mode = Mode.Animate;
  // 'full' clears the whole pasted area first, including tracks the copy did not touch. The span is
  // the copied AREA (blank columns included), matching the preview, not just the keys' extent.
  if (pasteMode === 'full') {
    const from = pasteTime + (clip.cover?.start ?? 0);
    const end0 = pasteTime + (clip.cover?.end ?? clip.span);
    const end = opts.mode === 'clip' ? Math.min(end0, opts.limit) : end0;
    const rows = tracks(app, anim);
    const copied = new Set(clip.groups.map((g) => copiedId(app, anim, g.track)));
    for (const r of areaRows(app, anim, rows)) {
      const track = rows[r].track;
      if (!track || copied.has(trackId(track))) continue; // copied tracks are cleared by pasteClipboard
      const keys = resolveTrackKeys(anim, track);
      if (keys) clearSpan(keys, from, end);
    }
  }
  const pasted = pasteClipboard(clip, pasteTime, { ...opts, snap, replace: pasteMode !== 'none' }, (ref) => {
    const track = findTrack(app.doc, anim, ref, true);
    return track ? resolveTrackKeys(anim, track) : null;
  });
  resortAnimation(anim);
  endCopyArming(); // paste disarms the copy: the green source and the preview go away
  clearRegions(); // and the next selection gesture starts fresh, not adding to the pasted area
  app.selectedKeys = new Set(pasted); // select what was pasted, ready to nudge
  const n = pasted.length;
  app.setStatus(n ? statusMessage('Pasted {count} key(s) at frame {frame}', { count: n, frame: Math.round(pasteTime * FPS) }) : statusMessage('Nothing pasted (no keys fit)'));
  app.changed();
}

/** Asks how to handle a paste that overflows the animation: extend, paste what fits, or cancel. */
function overflowDialog(extraFrames, actions) {
  let chosen = actions.cancel;
  const choose = (fn) => () => {
    chosen = fn;
    close();
  };
  const { body, close } = dialog({
    title: t('Paste runs past the end'),
    className: 'choice-dialog',
    onClose: () => chosen(),
    footer: [
      button(t('Cancel'), { onclick: choose(actions.cancel) }),
      button(t('Paste what fits'), { onclick: choose(actions.clip) }),
      button(t('Extend by {count} frame(s)', { count: extraFrames }), { kind: 'primary', onclick: choose(actions.expand) }),
    ],
  });
  body.append(h('p', null, t("The pasted keys extend {count} frame(s) beyond the animation's length.", { count: extraFrames })));
}

function keyFill(selected, curve) {
  if (selected) return 'rgb(255,190,60)';
  // Stepped ("stopped") keys are marine cyan. They used to be purple, but copy/paste now owns purple
  // for the paste preview, so the two no longer clash.
  if (curve === STEPPED) return 'rgb(60,170,205)';
  if (isBezier(curve)) return 'rgb(120,220,140)';
  return canvasColor('--tl-key', 'rgb(230,230,230)');
}

/** Timeline markers: amber flags on the ruler. */
const MARKER = 'orange';

/** A copied track's label: purple, like the paste preview. */
const COPIED_TEXT = 'rgb(185,135,255)';

/** The track label colour (the tween lines use it too, fainter). */
const tlText = () => canvasColor('--tl-text', 'rgb(200,200,200)');

export class Dopesheet {
  constructor(app, scroller, canvas) {
    this.app = app;
    this.scroller = scroller;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    // The canvas covers only the visible part of the scroller (sticky at its top) and draws the rows
    // shifted by the scroll; a spacer below it gives the scroller its full height. A canvas as tall as
    // every row (thousands of pixels at high DPI) was re-uploaded on each frame.
    canvas.style.position = 'sticky';
    canvas.style.top = '0';
    this.spacer = document.createElement('div');
    scroller.appendChild(this.spacer);
    this.keyRects = [];
    this.layout = null;
    this.press = null;
    /** Zoomed time window { t0, t1 } (Ctrl+wheel zooms, Alt+wheel pans), or null for the whole animation. */
    this.view = null;
    canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    canvas.addEventListener('pointercancel', () => (this.press = null));
    canvas.addEventListener('pointerleave', () => app.setHover(null));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  draw() {
    const app = this.app;
    reconcileToDocument(app); // a project just opened? drop the armed copy before anything draws it
    syncClipboard(app); // adopt a copy from the other window, or publish one made here (detach/dock)
    const anim = app.currentAnimation();
    const empty = this.scroller.parentElement.querySelector('.empty');
    empty.hidden = !!anim;
    this.scroller.hidden = !anim;
    if (!anim) {
      this.rows = null;
      return;
    }

    // The selection's coloured areas live only as long as there are selected keys.
    if (!app.selectedKeys.size) selectionRegions = [];
    const wantCursor = frameSelect ? 'crosshair' : 'default';
    if (this.canvas.style.cursor !== wantCursor) this.canvas.style.cursor = wantCursor;

    const rows = tracks(app, anim);
    this.rows = rows; // kept so pointer hover can map a y position to a track's bone
    // Scenes: a clip lane per actor sits between the ruler and the key rows.
    const lanes = has(app, 'scene') ? laneActors(app).length : 0;
    const top = RULER + lanes * ROW;
    this.top = top;
    const duration = Math.max(anim.duration, 1 / FPS);
    const width = Math.max(1, this.scroller.clientWidth);
    const height = Math.max(top + Math.max(rows.length, 1) * ROW + 6, this.scroller.clientHeight);
    const dpr = window.devicePixelRatio || 1;
    const viewH = Math.max(1, Math.min(height, this.scroller.clientHeight || height));
    const scrollY = Math.max(0, Math.min(this.scroller.scrollTop, height - viewH));
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${viewH}px`;
    const spacerH = `${height - viewH}px`;
    if (this.spacer.style.height !== spacerH) this.spacer.style.height = spacerH;
    if (this.canvas.width !== Math.round(width * dpr) || this.canvas.height !== Math.round(viewH * dpr)) {
      this.canvas.width = Math.round(width * dpr);
      this.canvas.height = Math.round(viewH * dpr);
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, -scrollY * dpr); // draw in content coordinates
    ctx.fillStyle = canvasColor('--tl-bg', 'rgb(30,30,30)');
    ctx.fillRect(0, 0, width, height);

    const trackLeft = GUTTER;
    const trackW = Math.max(10, width - 12 - trackLeft);
    // The time window shown: the whole animation, or the zoomed part of it.
    const view = this.clampView(this.view, duration);
    const t0 = view ? view.t0 : 0;
    const viewSpan = view ? view.t1 - view.t0 : duration;
    const timeToX = (t) => trackLeft + ((t - t0) / viewSpan) * trackW;
    this.layout = { trackLeft, trackW, duration, t0, span: viewSpan };

    // Ruler with frame ticks, drawn last and pinned to the top of the view, so it stays visible while
    // the rows scroll (rows scrolled under it are hidden). Zoomed, everything right of the labels is
    // clipped to the track area. `marks` draw what sits on the ruler, over it.
    const frames = Math.round(duration * FPS);
    const pxPerFrame = trackW / (viewSpan * FPS);
    const drawRuler = (marks) => {
      const rulerBg = canvasColor('--tl-ruler', 'rgb(45,45,45)');
      ctx.fillStyle = rulerBg;
      ctx.fillRect(0, 0, width, RULER);
      ctx.save();
      if (view) {
        ctx.beginPath();
        ctx.rect(trackLeft - 7, 0, width - trackLeft + 7, height);
        ctx.clip();
      }
      const labelEvery = [1, 2, 5, 10, 15, 30, 60].find((n) => n * pxPerFrame >= 34) ?? 120;
      ctx.strokeStyle = canvasColor('--tl-tick', 'rgb(120,120,120)');
      ctx.lineWidth = 1;
      ctx.font = '10px ui-monospace, Consolas, monospace';
      ctx.textBaseline = 'top';
      ctx.fillStyle = canvasColor('--tl-label', 'rgb(170,170,170)');
      ctx.beginPath();
      for (let f = Math.max(0, Math.floor(t0 * FPS)); f <= Math.min(frames, Math.ceil((t0 + viewSpan) * FPS)); f++) {
        const x = Math.round(timeToX(f / FPS)) + 0.5;
        const major = f % labelEvery === 0;
        if (major || pxPerFrame >= 5) {
          ctx.moveTo(x, RULER - (major ? 10 : 5));
          ctx.lineTo(x, RULER);
        }
        if (major) ctx.fillText(String(f), x + 2, 2);
      }
      ctx.stroke();
      // Summary: a small mark on the ruler at every frame with a key in the rows shown, so the timing
      // of the whole animation reads at a glance (right-click the ruler to select those keys).
      const keyed = new Set();
      for (const { track } of rows) for (const k of trackKeys(anim, track) ?? []) keyed.add(Math.round((k.time ?? 0) * FPS));
      ctx.fillStyle = canvasColor('--tl-label', 'gray');
      for (const f of keyed) {
        const x = timeToX(f / FPS);
        ctx.beginPath();
        ctx.moveTo(x, RULER - 7);
        ctx.lineTo(x + 3, RULER - 4);
        ctx.lineTo(x, RULER - 1);
        ctx.lineTo(x - 3, RULER - 4);
        ctx.fill();
      }
      // Markers: a small flag and the name, at the top of the ruler.
      ctx.font = '10px system-ui, "Segoe UI", sans-serif';
      ctx.textBaseline = 'top';
      for (const m of anim.markers ?? []) {
        const x = timeToX(m.time);
        ctx.fillStyle = MARKER;
        ctx.fillRect(x - 0.5, 0, 1.5, RULER);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 7, 3.5);
        ctx.lineTo(x, 7);
        ctx.fill();
        if (m.name) {
          // On the ruler's own colour, so the frame numbers behind the name don't show through it.
          const w = ctx.measureText(m.name).width;
          ctx.fillStyle = rulerBg;
          ctx.fillRect(x + 8, 0, w + 4, 12);
          ctx.fillStyle = MARKER;
          ctx.fillText(m.name, x + 10, 1);
        }
      }
      for (const mark of marks) mark(); // the selection bars, retiming handles and the time cursor on it
      ctx.restore();
    };
    const rulerMarks = [];

    // Rows.
    const selectedBone = selBone(app.sel);
    const selectedSlot = selSlot(app.sel);
    // Tracks a live copy took from get a purple label, to match the purple paste preview.
    const copiedTrackIds = clipboard ? new Set(clipboard.groups.map((g) => copiedId(app, anim, g.track))) : null;
    this.keyRects = [];
    this.laneRects = lanes ? drawLanes(ctx, app, { top: RULER, row: ROW, width, gutter: GUTTER, timeToX }) : [];
    rows.forEach(({ track, label }, r) => {
      const y = top + r * ROW;
      const highlight = (track.bone !== undefined && track.bone === selectedBone) || (track.slot !== undefined && track.slot === selectedSlot);
      if (r % 2 === 1 || highlight) {
        ctx.fillStyle = highlight ? canvasColor('--tl-row-hi', 'rgb(55,50,40)') : canvasColor('--tl-row', 'rgb(34,34,34)');
        ctx.fillRect(0, y, width, ROW);
      }
      // Shared bone hover: tint the whole row background (magenta, matching the viewport glow and the
      // tree) rather than outlining it, so it reads clearly at a glance.
      if (track.bone !== undefined && track.bone === app.hoverBone) {
        ctx.fillStyle = 'rgba(255,70,205,0.22)';
        ctx.fillRect(0, y, width, ROW);
      }
      // Rows of one bone or slot are labelled once: its name on the first row, then just the
      // channel, indented, with a line above each new group.
      const row = rows[r];
      const first = r === 0 || rows[r - 1].group !== row.group;
      const copied = copiedTrackIds?.has(trackId(track));
      ctx.textBaseline = 'middle';
      if (first && r > 0) {
        ctx.fillStyle = canvasColor('--tl-line', 'gray');
        ctx.fillRect(0, y, GUTTER - 4, 1);
      }
      if (!row.part) {
        ctx.font = '12px system-ui, "Segoe UI", sans-serif';
        ctx.fillStyle = copied ? COPIED_TEXT : tlText();
        ctx.fillText(label, 8, y + ROW / 2, GUTTER - 14);
      } else if (first) {
        ctx.font = '600 12px system-ui, "Segoe UI", sans-serif';
        ctx.fillStyle = copied ? COPIED_TEXT : tlText();
        const ownerW = Math.min(ctx.measureText(row.owner).width, GUTTER - 60);
        ctx.fillText(row.owner, 8, y + ROW / 2, GUTTER - 60);
        ctx.font = '11px system-ui, "Segoe UI", sans-serif';
        ctx.fillStyle = canvasColor('--tl-label', 'gray');
        ctx.fillText(row.part, 14 + ownerW, y + ROW / 2, Math.max(10, GUTTER - 22 - ownerW));
      } else {
        ctx.font = '11px system-ui, "Segoe UI", sans-serif';
        ctx.fillStyle = copied ? COPIED_TEXT : canvasColor('--tl-label', 'gray');
        ctx.fillText(row.part, 20, y + ROW / 2, GUTTER - 26);
      }
    });
    // Keys and everything over them stay right of the labels when zoomed.
    ctx.save();
    if (view) {
      ctx.beginPath();
      ctx.rect(trackLeft - 7, RULER, width - trackLeft + 7, height);
      ctx.clip();
    }
    // Tween lines and key diamonds. While playing only the time moves, so this layer is drawn once into
    // an offscreen canvas and reused until anything it depends on changes; otherwise it is drawn live.
    const layerKey = app.playing
      ? [app.docEpoch, app.version, app.anim, scrollY, width, viewH, dpr, t0, viewSpan, top, rows.length,
          app.selectedKeys.size, copiedSource?.size ?? 0, !!app.tweenLines, tlText(), keyFill(false, LINEAR)].join('|')
      : null;
    if (layerKey === null || this.keyLayer?.key !== layerKey) {
      const live = layerKey === null;
      let layerCtx = ctx;
      if (!live) {
        const canvas = this.keyLayer?.canvas ?? document.createElement('canvas');
        if (canvas.width !== this.canvas.width || canvas.height !== this.canvas.height) [canvas.width, canvas.height] = [this.canvas.width, this.canvas.height];
        layerCtx = canvas.getContext('2d');
        layerCtx.setTransform(1, 0, 0, 1, 0, 0);
        layerCtx.clearRect(0, 0, canvas.width, canvas.height);
        layerCtx.setTransform(dpr, 0, 0, dpr, 0, -scrollY * dpr);
        this.keyLayer = { key: layerKey, canvas };
      } else this.keyLayer = null;
      this.drawKeyLayer(layerCtx, { app, anim, rows, top, trackLeft, trackW, timeToX });
      if (!live) this.keyLayer.rects = this.keyRects;
    }
    if (this.keyLayer) {
      this.keyRects = this.keyLayer.rects;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.keyLayer.canvas, 0, 0);
      ctx.restore();
    }
    ctx.strokeStyle = canvasColor('--tl-line', 'rgb(60,60,60)');
    ctx.beginPath();
    ctx.moveTo(trackLeft + 0.5, 0);
    ctx.lineTo(trackLeft + 0.5, height);
    ctx.stroke();

    // Selection box and retiming handles.
    if (this.press?.box) {
      const { from, to } = this.press.box;
      ctx.fillStyle = 'rgba(255,170,40,0.1)';
      ctx.strokeStyle = 'rgb(255,170,40)';
      ctx.lineWidth = 1;
      ctx.fillRect(Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]));
      ctx.strokeRect(Math.min(from[0], to[0]) + 0.5, Math.min(from[1], to[1]) + 0.5, Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]));
    }
    this.handles = null;
    // The retiming handles are hidden by default (they used to get in the way). They show when armed
    // with the ⇔ Retime button (one use), or while a right-drag retime is underway — so the right-drag
    // scales with visible feedback (the band and the two handles) instead of silently.
    const span = retimeArmed || (this.press?.right && this.press?.retime) ? this.selectionSpan() : null;
    if (span && span.max - span.min > 1e-6) {
      const x0 = timeToX(span.min);
      const x1 = timeToX(span.max);
      rulerMarks.push(() => {
        ctx.fillStyle = 'rgba(255,190,60,0.18)';
        ctx.fillRect(x0, RULER - 8, x1 - x0, 8);
        ctx.fillStyle = 'rgb(255,190,60)';
        for (const x of [x0, x1]) ctx.fillRect(x - 3, RULER - 12, 6, 12);
      });
      this.handles = { x0, x1, min: span.min, max: span.max };
    }

    const half = pxPerFrame / 2;
    // A shared per-frame budget so even large bands keep drawing hollow diamonds (they only stop once
    // this many have been drawn, instead of the whole band blanking out past a size threshold).
    let emptyBudget = 1600;
    const hollowAt = (x, y, stroke) => {
      if (emptyBudget <= 0) return;
      hollowDiamond(ctx, [x, y], 4.5, stroke);
      emptyBudget--;
    };
    // Hollow diamonds for the blank cells of a region (the frames with no key). `occFor(track)` gives
    // the frames that DO hold a key on that track (or null to skip the row — e.g. a non-copied row in
    // the paste preview); `offset` shifts the drawn column (the paste preview is offset by `delta`).
    const emptyCells = (reg, offset, stroke, occFor) => {
      const lo = reg.full ? 0 : Math.max(0, Math.min(reg.r0, reg.r1));
      const hi = reg.full ? rows.length - 1 : Math.min(rows.length - 1, Math.max(reg.r0, reg.r1));
      const a = Math.max(0, Math.min(reg.f0, reg.f1));
      const b = Math.min(frames, Math.max(reg.f0, reg.f1));
      if (hi < lo || b < a) return;
      for (let r = lo; r <= hi; r++) {
        const track = rows[r]?.track;
        if (!track) continue;
        const occ = occFor(track);
        if (!occ) continue;
        const cy = RULER + r * ROW + ROW / 2;
        for (let f = a; f <= b; f++) {
          if (occ.has(f)) continue;
          const tf = f + offset;
          if (tf < 0 || tf > frames) continue;
          hollowAt(timeToX(tf / FPS), cy, stroke);
        }
      }
    };
    const occCurrent = (track) => new Set((trackKeys(anim, track) ?? []).map((k) => Math.round(k.time * FPS)));
    const EMPTY_SEL = 'rgba(230,205,130,0.35)';

    const columnBand = (fromF, toF, top, fill, stroke) => {
      const bx0 = timeToX(Math.min(fromF, toF) / FPS) - half;
      const bx1 = timeToX(Math.max(fromF, toF) / FPS) + half;
      ctx.fillStyle = fill;
      ctx.fillRect(bx0, top, bx1 - bx0, height - top);
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.strokeRect(bx0 + 0.5, top + 0.5, bx1 - bx0, height - top - 1);
      }
    };

    // Committed selected areas (yellow), shown whenever no copy is armed. They stay visible while a
    // new Alt+drag adds another area; only a *replacing* drag (no Ctrl/Alt/Multi) hides them, since it
    // is about to replace them. One band per area, so several areas all show (not just the last).
    const dragging = this.press?.started && (this.press?.frameBox || this.press?.box);
    if (!clipboard && !(dragging && !this.press?.add)) {
      for (const reg of selectionRegions) {
        const rTop = reg.full ? RULER : RULER + Math.max(0, reg.r0) * ROW;
        const rBot = reg.full ? height : RULER + (Math.min(rows.length - 1, reg.r1) + 1) * ROW;
        const bx0 = timeToX(reg.f0 / FPS) - half;
        const bx1 = timeToX(reg.f1 / FPS) + half;
        ctx.fillStyle = 'rgba(255,170,40,0.10)';
        ctx.fillRect(bx0, rTop, Math.max(2, bx1 - bx0), rBot - rTop);
        rulerMarks.push(() => {
          ctx.fillStyle = 'rgba(255,170,40,0.85)';
          ctx.fillRect(bx0, RULER - 4, Math.max(2, bx1 - bx0), 4);
        });
        emptyCells(reg, 0, EMPTY_SEL, occCurrent);
      }
    }
    // Live frame-column drag on top (also a right-drag selecting columns to retime).
    if (this.press?.frameBox) {
      columnBand(this.press.frameBox.from, this.press.frameBox.to, 0, 'rgba(255,170,40,0.14)', 'rgb(255,170,40)');
      emptyCells({ f0: this.press.frameBox.from, f1: this.press.frameBox.to, r0: 0, r1: 0, full: true }, 0, EMPTY_SEL, occCurrent);
    }
    // Live key-box drag: hollow the empty cells the box currently sweeps (a box can include blanks).
    if (this.press?.box) {
      const { from, to } = this.press.box;
      const reg = this.boxRegion(Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.max(from[0], to[0]), Math.max(from[1], to[1]));
      if (reg) emptyCells(reg, 0, EMPTY_SEL, occCurrent);
    }

    // Armed copy: the source span in green, and a pulsing purple preview of the paste at the playhead.
    if (clipboard) {
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 300);
      const rowOf = new Map(rows.map(({ track }, r) => [trackId(track), r]));
      // The bands cover only the copied rows (a box selection is bounded to its pistas); a column
      // selection from the ruler spans every row.
      const copiedRows = clipboard.groups.map((g) => rowOf.get(copiedId(app, anim, g.track))).filter((r) => r !== undefined);
      // One band per copied section: green at the source, purple at the paste offset. Each section
      // keeps its own rectangle so disjoint copies don't share one band across the gap.
      const pasteTime = snap(app.time);
      const originFrame = Math.round(clipboard.origin * FPS);
      const delta = Math.round(pasteTime * FPS) - originFrame;
      const half = pxPerFrame / 2;
      const maxRow = rows.length - 1;
      const regionBand = (f0, f1, r0, r1, full, fill, barFill) => {
        const rTop = full ? RULER : RULER + Math.max(0, r0) * ROW;
        const rBot = full ? height : RULER + (Math.min(maxRow, r1) + 1) * ROW;
        const x0 = timeToX(f0 / FPS) - half;
        const x1 = timeToX(f1 / FPS) + half;
        ctx.fillStyle = fill;
        ctx.fillRect(x0, rTop, Math.max(2, x1 - x0), rBot - rTop);
        rulerMarks.push(() => {
          ctx.fillStyle = barFill;
          ctx.fillRect(x0, RULER - 4, Math.max(2, x1 - x0), 4);
        });
      };
      // A reversed paste mirrors each section within the copied span.
      const reversed = reversedPreview();
      const spanFrames = Math.round(clipboard.span * FPS);
      for (const reg of clipboard.regions) {
        regionBand(reg.f0, reg.f1, reg.r0, reg.r1, reg.full, 'rgba(60,220,110,0.10)', 'rgba(60,220,110,0.9)');
        const [p0, p1] = reversed ? [originFrame + spanFrames - (reg.f1 - originFrame), originFrame + spanFrames - (reg.f0 - originFrame)] : [reg.f0, reg.f1];
        regionBand(p0 + delta, p1 + delta, reg.r0, reg.r1, reg.full, `rgba(180,120,255,${0.08 + 0.08 * pulse})`, `rgba(180,120,255,${0.6 + 0.3 * pulse})`);
      }
      const alpha = 0.3 + 0.5 * pulse;
      const shown = reversed ? reverseClipboard(clipboard) : clipboard;
      const preview = previewKeys(shown, pasteTime);
      // Purple ghosts of the pasted keys (red when they would land past the end).
      for (const g of preview) {
        const r = rowOf.get(copiedId(app, anim, g.track));
        if (r === undefined) continue;
        const cy = RULER + r * ROW + ROW / 2;
        for (const t of g.times) {
          const over = t > duration + 1e-6;
          ghostDiamond(ctx, [timeToX(t), cy], 5.5, over ? `rgba(255,90,120,${alpha})` : `rgba(180,120,255,${alpha})`);
        }
      }
      // Overwrite preview, over the copied AREA (the green band's frame span, blank columns included —
      // not just the keys' extent). On each affected row, a cell a pasted key lands on keeps its ghost,
      // an existing key a blank would erase gets a red ✕, and a doubly-blank cell gets a hollow purple
      // diamond. Merge erases nothing, so it shows neither. 'overwrite' marks the copied tracks; 'full'
      // marks every row of the area (the empty intermediate tracks too).
      if (pasteMode !== 'none') {
        const ghostBy = new Map(preview.map((g) => [copiedId(app, anim, g.track), new Set(g.times.map((t) => Math.round(snap(t) * FPS)))]));
        let markRows;
        if (pasteMode === 'full') markRows = areaRows(app, anim, rows);
        else markRows = copiedRows;
        const cf0 = Math.max(0, Math.round((pasteTime + (shown.cover?.start ?? 0)) * FPS));
        const cf1 = Math.min(frames, Math.round((pasteTime + (shown.cover?.end ?? shown.span)) * FPS));
        for (const r of markRows) {
          const track = rows[r]?.track;
          if (!track) continue;
          const ghosts = ghostBy.get(trackId(track)) ?? new Set();
          const existing = occCurrent(track);
          const cy = RULER + r * ROW + ROW / 2;
          for (let f = cf0; f <= cf1; f++) {
            if (ghosts.has(f)) continue; // a pasted key will sit here (its ghost already shows)
            const x = timeToX(f / FPS);
            if (existing.has(f)) redCross(ctx, [x, cy], 4);
            else hollowAt(x, cy, 'rgba(180,120,255,0.38)');
          }
        }
      }
    }

    // Outside the play range: dimmed, so the part that plays stands out.
    if (anim.range) {
      const [lo, hi] = playBounds(anim);
      ctx.save();
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = canvasColor('--tl-bg', 'black');
      const left = Math.max(trackLeft, timeToX(0));
      if (timeToX(lo) > left) ctx.fillRect(left, 0, timeToX(lo) - left, height);
      const right = Math.min(trackLeft + trackW, timeToX(duration));
      if (right > timeToX(hi)) ctx.fillRect(timeToX(hi), 0, right - timeToX(hi), height);
      ctx.restore();
    }

    // Time cursor.
    const cx = timeToX(Math.min(app.time, duration));
    const cursorColor = 'rgb(255,90,70)';
    ctx.strokeStyle = cursorColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, height);
    ctx.stroke();
    ctx.restore();
    rulerMarks.push(() => {
      ctx.strokeStyle = cursorColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, RULER);
      ctx.stroke();
    });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); // view coordinates: the ruler stays at the top
    drawRuler(rulerMarks);
  }

  /** `view` kept inside the animation and at least 4 frames wide; null when it shows all of it. */
  clampView(view, duration) {
    if (!view) return null;
    const span = Math.max(4 / FPS, view.t1 - view.t0);
    if (span >= duration - 1e-9) return null;
    const t0 = Math.min(Math.max(0, view.t0), duration - span);
    return { t0, t1: t0 + span };
  }

  /** Ctrl+wheel zooms time around the cursor, Alt+wheel pans it (as in the graph editor). */
  onWheel(e) {
    if (!this.layout || !(e.ctrlKey || e.metaKey || e.altKey)) return; // plain wheel scrolls the rows
    e.preventDefault();
    const { t0, span, duration, trackLeft, trackW } = this.layout;
    let a = t0;
    let b = t0 + span;
    if (e.ctrlKey || e.metaKey) {
      const at = t0 + ((this.pos(e)[0] - trackLeft) / trackW) * span;
      const f = Math.exp(Math.sign(e.deltaY) * 0.15);
      a = at + (a - at) * f;
      b = at + (b - at) * f;
    } else {
      const shift = (Math.sign(e.deltaY || e.deltaX) * span) / 10;
      a += shift;
      b += shift;
    }
    this.view = this.clampView({ t0: a, t1: b }, duration);
    this.app.changed();
  }

  /** Tween lines and key diamonds (see draw), filling this.keyRects. */
  drawKeyLayer(ctx, { app, anim, rows, top, trackLeft, trackW, timeToX }) {
    // Tween lines: a thin line from each key to the next where the values blend (under the diamonds).
    if (app.tweenLines) {
      ctx.save();
      ctx.strokeStyle = tlText();
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      ctx.beginPath();
      rows.forEach(({ track }, r) => {
        const keys = trackKeys(anim, track);
        const y = Math.round(top + r * ROW + ROW / 2) + 0.5;
        for (const [a, b] of tweenSpans(track, keys)) {
          const x0 = timeToX(keys[a].time ?? 0) + 6;
          const x1 = timeToX(keys[b].time ?? 0) - 6;
          if (x1 - x0 < 2) continue;
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y);
        }
      });
      ctx.stroke();
      ctx.restore();
    }
    // Diamonds are drawn only for rows scrolled into view and keys inside the time window, one path per
    // colour, and once per pixel column (dense tracks put many keys on the same spot). Hit rects are kept
    // for every key, as before. With tens of thousands of keys this was most of the frame time.
    const visTop = this.scroller.scrollTop - ROW, visBottom = this.scroller.scrollTop + this.scroller.clientHeight + ROW;
    const xMin = trackLeft - 8, xMax = trackLeft + trackW + 8;
    const byFill = new Map(); // fill -> flat [x, y, x, y, ...]
    let selectedFills = null;
    rows.forEach(({ track }, r) => {
      const y = top + r * ROW;
      const cy = y + ROW / 2;
      const keys = trackKeys(anim, track) ?? [];
      const visible = y + ROW >= visTop && y <= visBottom;
      let lastX = -Infinity, lastFill = null;
      keys.forEach((k, index) => {
        const x = timeToX(k.time);
        this.keyRects.push({ x0: x - 6, x1: x + 6, y0: cy - 7, y1: cy + 7, key: k, keys, index, time: k.time });
        if (!visible || x < xMin || x > xMax) return;
        const selected = app.selectedKeys.has(k);
        const fill = copiedSource?.has(k) ? 'rgb(60,220,110)' : keyFill(selected, k.curve);
        if (fill === lastFill && x - lastX < 1) return; // same colour on the same pixel: already drawn
        lastX = x;
        lastFill = fill;
        if (selected) (selectedFills ??= new Set()).add(fill);
        let pts = byFill.get(fill);
        if (!pts) byFill.set(fill, (pts = []));
        pts.push(x, cy);
      });
    });
    // Selected (and copied) colours last, so they sit on top as when each key was drawn in order.
    const fills = [...byFill.keys()].sort((a, b) => (selectedFills?.has(a) ? 1 : 0) - (selectedFills?.has(b) ? 1 : 0));
    for (const fill of fills) diamonds(ctx, byFill.get(fill), 5.5, fill);
  }

  pos(e) {
    const r = this.canvas.getBoundingClientRect(); // the sticky canvas shows the rows from scrollTop down
    const y = e.clientY - r.top;
    // The ruler is pinned at the top, so a point on it keeps its ruler y (it is not over the rows
    // scrolled under it). A drag that began on the rows keeps row coordinates as it crosses the ruler.
    if (y <= RULER && !(this.press && !this.press.inRuler)) return [e.clientX - r.left, y];
    return [e.clientX - r.left, y + this.scroller.scrollTop];
  }

  hit(p) {
    return this.keyRects.find((k) => p[0] >= k.x0 && p[0] <= k.x1 && p[1] >= k.y0 && p[1] <= k.y1) ?? null;
  }

  xToTime(x) {
    const { trackLeft, trackW, duration, t0, span } = this.layout;
    return Math.min(duration, Math.max(0, t0 + ((x - trackLeft) / trackW) * span));
  }

  /** The time at x without clamping to the animation (for scrubbing past its ends). */
  xToRawTime(x) {
    const { trackLeft, trackW, t0, span } = this.layout;
    return t0 + ((x - trackLeft) / trackW) * span;
  }

  /** The frame number under x, clamped to the animation. */
  xToFrame(x) {
    const frames = Math.round(this.layout.duration * FPS);
    return Math.max(0, Math.min(frames, Math.round(this.xToTime(x) * FPS)));
  }

  /** The band (frames × rows) a drag box covers, by midpoint inclusion: a column or row joins the
   *  band only once the box reaches past its centre. So the yellow band matches the keys the box
   *  actually selects, yet can still span the blank columns between them (overwrite-all needs those).
   *  Returns null when the box is too thin to cover any cell centre. */
  boxRegion(x0, y0, x1, y1) {
    const frames = Math.round(this.layout.duration * FPS);
    const f0 = Math.max(0, Math.ceil(this.xToTime(x0) * FPS - 1e-6));
    const f1 = Math.min(frames, Math.floor(this.xToTime(x1) * FPS + 1e-6));
    const r0 = Math.ceil((y0 - RULER - ROW / 2) / ROW - 1e-6);
    const r1 = Math.floor((y1 - RULER - ROW / 2) / ROW + 1e-6);
    if (f1 < f0 || r1 < r0) return null;
    return { f0, f1, r0: Math.max(0, r0), r1: Math.max(0, r1), full: false };
  }

  /** Selects every key sitting on frames [from, to] (across all tracks). `add` keeps the current selection. */
  selectFrames(from, to, add = false) {
    const app = this.app;
    const anim = app.currentAnimation();
    if (!anim) return;
    const next = new Set(add ? app.selectedKeys : []);
    for (const { track } of tracks(app, anim)) {
      for (const k of trackKeys(anim, track) ?? []) {
        const f = Math.round(k.time * FPS);
        if (f >= from && f <= to) next.add(k);
      }
    }
    app.selectedKeys = next;
    const span = from === to ? statusMessage('frame {frame}', { frame: from }) : statusMessage('frames {from}–{to}', { from, to });
    app.setStatus(statusMessage('Selected {span}: {count} key(s)', { span, count: next.size }));
  }

  /** Time range covered by the selected keys, or null. */
  selectionSpan() {
    if (this.app.selectedKeys.size < 2) return null;
    let min = Infinity;
    let max = -Infinity;
    for (const k of this.app.selectedKeys) {
      min = Math.min(min, k.time);
      max = Math.max(max, k.time);
    }
    return { min, max };
  }

  onPointerDown(e) {
    if (!this.layout) return;
    const app = this.app;
    const p = this.pos(e);
    const add = e.ctrlKey || e.metaKey;
    // Actor clip lanes (scenes): move or trim a clip, or right-click for its menu.
    if (p[1] > RULER && p[1] < (this.top ?? RULER) && (e.button === 0 || e.button === 2)) {
      const lane = pressLane(app, this.laneRects ?? [], p, e, (x) => this.xToTime(x), RULER, ROW);
      if (lane === 'handled') return;
      if (lane) {
        this.canvas.setPointerCapture(e.pointerId);
        this.press = { lane, pos: p, started: false };
        app.changed();
        return;
      }
      if (e.button === 2) return;
    }
    if (e.button === 2) {
      // Right button: a plain click opens the curve menu; a drag retimes the selection (handled in
      // onPointerMove/Up). Captured so the drag keeps coming even past the canvas edge.
      this.canvas.setPointerCapture(e.pointerId);
      this.press = { right: true, pos: p, started: false, clientX: e.clientX, clientY: e.clientY };
      return;
    }
    if (e.button !== 0) return;
    this.canvas.setPointerCapture(e.pointerId);
    // Frame-column selection: the Frames mode, or a one-off Alt+drag in key mode (a quick way to
    // grab a range of columns across every track so the retiming handles can then spread them).
    // Either way the whole drag picks columns, so key boxes and retiming are off for this gesture.
    if (frameSelect || e.altKey) {
      // Columns add when Multi/Ctrl is held, or when Alt continues an already-started selection
      // (so chained Alt+drags accumulate, but the first one after a copy/paste/cancel starts fresh).
      const addColumns = add || multiAdd || (e.altKey && selectionRegions.length > 0);
      this.press = { frameMode: true, pos: p, started: false, add: addColumns, startFrame: this.xToFrame(p[0]) };
      return;
    }
    const hit = this.hit(p);
    const handle = this.handles && p[1] <= RULER && [this.handles.x0, this.handles.x1].findIndex((x) => Math.abs(p[0] - x) <= 5);
    this.press = { pos: p, started: false, add: add || multiAdd, hit, handle: handle >= 0 ? handle : null, inRuler: p[1] <= RULER };
  }

  /** Lights up the bone of the row under the cursor, synced with the viewport and tree. */
  hoverAt(p) {
    const app = this.app;
    const top = this.top ?? RULER;
    if (!this.rows || p[1] < top) {
      app.setHover(null);
      return;
    }
    const track = this.rows[Math.floor((p[1] - top) / ROW)]?.track;
    app.setHover(track && track.bone !== undefined ? track.bone : null);
  }

  onPointerMove(e) {
    const app = this.app;
    const p = this.pos(e);
    if (this.press?.lane && e.buttons & 1) {
      this.press.started = true;
      this.press.lane.move(p[0]);
      return;
    }
    const press = this.press;
    if (!press || !(e.buttons & (press.right ? 2 : 1))) {
      this.hoverAt(p);
      return;
    }
    if (press.right) {
      // A right-drag retimes the current selection by scaling from its nearer edge. With nothing to
      // scale yet, it instead sweeps a column range (shown as an orange band), and on release selects
      // those columns and arms the handles — so a right-drag always "opens an area to retime".
      if (!press.started) {
        if (Math.hypot(p[0] - press.pos[0], p[1] - press.pos[1]) <= 3) return;
        press.started = true;
        app.playing = false;
        app.mode = Mode.Animate;
        const r = this.beginRetime(press.pos[0]);
        if (r) Object.assign(press, r);
        else {
          press.selectColumns = true;
          press.startFrame = this.xToFrame(press.pos[0]);
        }
      }
      if (press.retime) {
        this.applyRetime(press, snap(this.xToTime(p[0])));
        app.changed();
      } else if (press.selectColumns) {
        const f = this.xToFrame(p[0]);
        press.frameBox = { from: press.startFrame, to: f };
        app.time = f / FPS;
        app.changed();
      }
      return;
    }
    if (press.frameMode) {
      if (!press.started) {
        if (Math.abs(p[0] - press.pos[0]) <= 3 && Math.abs(p[1] - press.pos[1]) <= 3) return;
        press.started = true;
        app.playing = false;
      }
      const f = this.xToFrame(p[0]);
      press.frameBox = { from: press.startFrame, to: f };
      app.time = f / FPS; // scrub to the dragging edge for feedback
      app.changed();
      return;
    }
    if (!press.started) {
      if (Math.hypot(p[0] - press.pos[0], p[1] - press.pos[1]) <= 3) return;
      press.started = true;
      app.playing = false;
      app.mode = Mode.Animate;
      if (press.handle !== null && press.handle !== undefined) {
        press.retime = this.beginEdit();
        press.span = { ...this.handles };
      } else if (press.hit) {
        if (!app.selectedKeys.has(press.hit.key)) app.selectedKeys = press.add ? new Set([...app.selectedKeys, press.hit.key]) : new Set([press.hit.key]);
        press.move = this.beginEdit();
        press.grabTime = press.hit.time;
      } else if (!press.inRuler) {
        press.box = { from: press.pos, to: p };
      }
    }
    const t = snap(this.xToTime(p[0]));
    if (press.move) {
      const dt = t - press.grabTime;
      for (const m of press.move) m.key.time = Math.max(0, snap(m.time + dt));
      app.time = Math.max(0, snap(press.grabTime + dt));
    } else if (press.retime) {
      this.applyRetime(press, t);
    } else if (press.box) {
      press.box.to = p;
    } else {
      app.time = scrubTime(app.currentAnimation(), this.xToRawTime(p[0]), app.looping, FPS); // scrubbing the ruler or empty space
    }
    app.changed();
  }

  /** Remembers the selected keys' times before a move or retime. */
  beginEdit() {
    return [...this.app.selectedKeys].map((key) => ({ key, time: key.time }));
  }

  /** Sets up a retime grabbing the selection edge nearer to pixel x, or null if there's no span. */
  beginRetime(px) {
    const span = this.selectionSpan();
    if (!span || span.max - span.min <= 1e-6) return null;
    const { trackLeft, trackW, t0, span: viewSpan } = this.layout;
    const timeToX = (time) => trackLeft + ((time - t0) / viewSpan) * trackW;
    const handle = Math.abs(px - timeToX(span.min)) <= Math.abs(px - timeToX(span.max)) ? 0 : 1;
    return { retime: this.beginEdit(), span, handle };
  }

  /** Scales the retimed keys so the grabbed edge follows time t (the opposite edge stays fixed). */
  applyRetime(press, t) {
    const { min, max } = press.span;
    const fixed = press.handle === 0 ? max : min;
    const moving = press.handle === 0 ? min : max;
    const factor = Math.abs(moving - fixed) > 1e-6 ? (t - fixed) / (moving - fixed) : 1;
    for (const m of press.retime) m.key.time = Math.max(0, snap(fixed + (m.time - fixed) * factor));
    this.app.time = t;
  }

  onPointerUp(e) {
    if (!this.press) return;
    const app = this.app;
    const press = this.press;
    if (press.right) {
      this.press = null;
      if (!press.started) {
        // On the ruler: select the keys at that frame, or every key shown.
        if (press.pos[1] < RULER) {
          const l = this.layout;
          rulerMenu(app, press.clientX, press.clientY, Math.round(this.xToTime(press.pos[0]) * FPS), l ? (l.span * FPS) / l.trackW : 1);
          return;
        }
        // A plain right-click: select the key under it if needed, then open the curve menu.
        const hit = this.hit(press.pos);
        if (hit && !app.selectedKeys.has(hit.key)) app.selectedKeys = new Set([hit.key]);
        // On empty space too when keys are copied: Paste here.
        if (app.selectedKeys.size || hasClipboard()) curveMenu(app, press.clientX, press.clientY, { pasteAt: snap(this.xToTime(press.pos[0])) });
      } else if (press.retime) {
        resortAnimation(app.currentAnimation());
        clearRegions();
        app.setStatus(statusMessage('Retimed {count} key(s)', { count: app.selectedKeys.size }));
      } else if (press.selectColumns) {
        // Right-drag over nothing to retime: select the swept columns and arm the handles so the very
        // next drag of an end scales them.
        const endF = press.frameBox ? press.frameBox.to : press.startFrame;
        const from = Math.min(press.startFrame, endF);
        const to = Math.max(press.startFrame, endF);
        app.time = endF / FPS;
        endCopyArming();
        selectionIsColumns = true;
        this.selectFrames(from, to, false);
        setRegion({ f0: from, f1: to, r0: 0, r1: 0, full: true }, false);
        retimeArmed = true;
        app.setStatus(statusMessage('Retime: drag an end of the marked range to scale it.'));
      }
      app.changed();
      return;
    }
    if (e.button !== 0) return;
    this.press = null;
    if (press.lane) {
      if (press.started) press.lane.end();
      app.changed();
      return;
    }
    if (press.frameMode) {
      app.playing = false;
      app.mode = Mode.Animate;
      // A drag selects the columns it swept; a plain click picks one column.
      const endF = press.started ? press.frameBox.to : press.startFrame;
      const from = Math.min(press.startFrame, endF);
      const to = Math.max(press.startFrame, endF);
      app.time = endF / FPS;
      endCopyArming();
      selectionIsColumns = true;
      this.selectFrames(from, to, press.add);
      setRegion({ f0: from, f1: to, r0: 0, r1: 0, full: true }, press.add);
      app.changed();
      return;
    }
    // A click on a track's name selects its bone or slot (Ctrl adds), as in the tree.
    const top = this.top ?? RULER;
    if (!press.started && !press.hit && this.layout && press.pos[0] < this.layout.trackLeft && press.pos[1] >= top) {
      const track = this.rows?.[Math.floor((press.pos[1] - top) / ROW)]?.track;
      const item = track?.bone !== undefined ? { bone: track.bone } : track?.slot !== undefined ? { slot: track.slot } : null;
      if (item) {
        app.select(item, press.add);
        app.changed();
        return;
      }
    }
    if (!press.started) {
      if (press.hit) {
        endCopyArming();
        selectionIsColumns = false;
        const k = press.hit.key;
        const reg = { f0: Math.round(press.hit.time * FPS), f1: Math.round(press.hit.time * FPS), r0: rowAt(press.pos[1]), r1: rowAt(press.pos[1]), full: false };
        if (press.add) {
          const next = new Set(app.selectedKeys);
          if (next.has(k)) next.delete(k);
          else next.add(k);
          app.selectedKeys = next;
          setRegion(reg, true);
        } else {
          app.selectedKeys = new Set([k]);
          app.time = press.hit.time;
          setRegion(reg, false);
        }
      } else {
        if (!press.add) {
          app.selectedKeys = new Set();
          clearRegions();
        }
        app.time = snap(this.xToTime(press.pos[0]));
      }
      app.playing = false;
      app.mode = Mode.Animate;
    } else if (press.move || press.retime) {
      resortAnimation(app.currentAnimation());
      clearRegions(); // the keys moved; a copy would re-derive its band from the new positions
      if (press.retime) retimeArmed = false; // one-shot: the armed handles switch off after a retime
      const n = app.selectedKeys.size;
      app.setStatus(press.move ? statusMessage('Moved {count} key(s)', { count: n }) : statusMessage('Retimed {count} key(s)', { count: n }));
    } else if (press.box) {
      const { from, to } = press.box;
      const [x0, x1] = [Math.min(from[0], to[0]), Math.max(from[0], to[0])];
      const [y0, y1] = [Math.min(from[1], to[1]), Math.max(from[1], to[1])];
      const inside = this.keyRects.filter((r) => (r.x0 + r.x1) / 2 >= x0 && (r.x0 + r.x1) / 2 <= x1 && (r.y0 + r.y1) / 2 >= y0 && (r.y0 + r.y1) / 2 <= y1);
      const next = new Set(press.add ? app.selectedKeys : []);
      for (const r of inside) next.add(r.key);
      endCopyArming();
      selectionIsColumns = false;
      app.selectedKeys = next;
      // The band follows the box by midpoint inclusion, so it hugs the selected keys (and the blank
      // columns the box truly swept) instead of the raw drag corners.
      const reg = this.boxRegion(x0, y0, x1, y1);
      if (inside.length && reg) setRegion(reg, press.add);
      else if (!press.add) clearRegions();
      app.setStatus(statusMessage('{count} key(s) selected', { count: next.size }));
    }
    app.changed();
  }
}

/** Removes constraint channels whose keys were all deleted. */
function pruneConstraintKeys(anim) {
  for (const type of ['transform', 'path', 'physics', 'slider']) {
    const byName = anim.extra?.[type];
    if (!byName) continue;
    for (const [name, v] of Object.entries(byName)) {
      if (Array.isArray(v)) {
        if (!v.length) delete byName[name];
        continue;
      }
      for (const [ch, keys] of Object.entries(v)) if (Array.isArray(keys) && !keys.length) delete v[ch];
      if (!Object.keys(v).length) delete byName[name];
    }
    if (!Object.keys(byName).length) delete anim.extra[type];
  }
}

/** Keeps every key list sorted by time after keys moved. */
export function resortAnimation(anim) {
  if (!anim) return;
  const sort = (keys) => keys.sort((a, b) => a.time - b.time);
  for (const tl of [...anim.bones, ...anim.slots]) for (const v of Object.values(tl)) if (Array.isArray(v)) sort(v);
  for (const tl of [...anim.deform, ...anim.ik]) sort(tl.keys);
  sort(anim.drawOrder);
  sort(anim.events);
  for (const tl of anim.extra ? keyedChannels(anim, listConstraintsOf(anim)) : []) sort(tl.keys);
  for (const keys of sequenceLists(anim)) sort(keys);
  const last = anim.lastKeyTime();
  if (last > anim.duration) anim.duration = last;
}

/** Every sequence key list of an animation. */
function sequenceLists(anim) {
  const out = [];
  for (const slots of Object.values(anim.extra?.attachments ?? {})) {
    for (const atts of Object.values(slots)) for (const t of Object.values(atts)) if (Array.isArray(t.sequence)) out.push(t.sequence);
  }
  return out;
}

/** Constraint names keyed in an animation (for sorting without the document). */
function listConstraintsOf(anim) {
  const out = [];
  for (const type of ['transform', 'path', 'physics', 'slider']) for (const name of Object.keys(anim.extra?.[type] ?? {})) out.push({ type, name });
  return out;
}

/** Curve presets and delete for the selected keys. */
/** Selects the keys at frame `frame` in the rows the dopesheet shows (every key with `frame` null). */
export function selectKeysAt(app, frame) {
  const anim = app.currentAnimation();
  if (!anim) return 0;
  const keys = [];
  for (const { track } of tracks(app, anim)) for (const k of trackKeys(anim, track) ?? []) if (frame === null || Math.round((k.time ?? 0) * FPS) === frame) keys.push(k);
  app.selectedKeys = new Set(keys);
  app.setStatus(statusMessage('Selected {count} key(s)', { count: keys.length }));
  app.changed();
  return keys.length;
}

/**
 * The breakdown slider: drag it to pose the selected bones (every keyed bone when none is selected)
 * that far between their previous and next keys, keyed at the playhead. 50% is the halfway pose.
 */
function breakdownMenu(app, x, y) {
  const anim = app.currentAnimation();
  if (!anim) return;
  const chosen = app.selectedBones();
  const bones = chosen.length ? chosen : anim.bones.map((tl) => tl.bone);
  const value = h('span', { class: 'menu-slider-value' }, '50%');
  const apply = (f) => {
    const poses = breakdownPose(app.doc, anim, bones, snap(app.time), f);
    for (const [b, local] of poses) edit.keyBoneTransform(app, b, { ...app.pose().local[b], ...local });
    value.textContent = `${Math.round(f * 100)}%`;
    app.setStatus(poses.length ? statusMessage('Breakdown at {pct}% on {count} bone(s)', { pct: Math.round(f * 100), count: poses.length }) : statusMessage('No bone has keys on both sides of the playhead'));
    app.changed();
  };
  const input = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: 0.5, 'aria-label': t('Breakdown'), oninput: (e) => apply(Number(e.target.value)) });
  popupMenu(x, y, [
    h('div', { class: 'item menu-slider', title: t('0%: the previous key. 100%: the next key.') }, input, value),
    ...[0.25, 0.5, 0.75].map((f) => ({ label: t('{pct}% of the way', { pct: f * 100 }), action: () => apply(f) })),
  ]);
}

/** Asks for a whole number of frames (1 or more), or null when cancelled. */
async function askFrames(title, value = '1') {
  const text = await askText({ title, value, okLabel: 'OK' });
  const n = Math.round(Number(text));
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/** Inserts `frames` frames after `frame` in the current animation (every track and marker). */
function insertFrames(app, frame, frames) {
  const anim = app.currentAnimation();
  if (!anim || !frames) return;
  insertTime(anim, frame / FPS, frames / FPS);
  app.setStatus(statusMessage('Inserted {count} frame(s) after frame {frame}', { count: frames, frame }));
  app.changed();
}

/** After a frame rate change: says how many keys now sit between frames, and how to snap them. */
export function noteOffFrameKeys(app) {
  const n = offFrameKeysIn(app.doc, app.doc.settings.fps);
  if (n) app.setStatus(statusMessage('{count} key(s) are now between frames. Right-click the timeline ruler and choose Snap keys to frames.', { count: n }));
}

/** Moves every key of every animation onto a whole frame. */
export function snapKeys(app) {
  let moved = 0;
  let merged = 0;
  for (const anim of app.doc.animations) {
    const r = snapKeysToFrames(anim, FPS);
    moved += r.moved;
    merged += r.merged;
  }
  app.selectedKeys = new Set();
  app.setStatus(merged
    ? statusMessage('Snapped {count} key(s) to frames, merged {merged} that landed on the same frame', { count: moved, merged })
    : statusMessage('Snapped {count} key(s) to frames', { count: moved }));
  app.changed();
}

/** Deletes `frames` frames after `frame` (the keys on them go, later keys move back). */
function deleteFrames(app, frame, frames) {
  const anim = app.currentAnimation();
  if (!anim || !frames) return;
  const { removed } = deleteTime(anim, frame / FPS, (frame + frames) / FPS);
  app.selectedKeys.clear();
  app.setStatus(statusMessage('Deleted {count} frame(s) after frame {frame} ({keys} key(s) removed)', { count: frames, frame, keys: removed }));
  app.changed();
}

/** The marker of the current animation within `px` pixels of frame `frame` at this zoom, or null. */
function markerNear(anim, frame, framesPerPx) {
  return anim?.markers?.find((m) => Math.abs(m.time * FPS - frame) <= Math.max(1, 4 * framesPerPx)) ?? null;
}

/** The ruler's right-click menu: keys at a frame, inserting and deleting time, markers. */
function rulerMenu(app, x, y, frame, framesPerPx = 1) {
  const anim = app.currentAnimation();
  const marker = markerNear(anim, frame, framesPerPx);
  popupMenu(x, y, [
    { label: t('Select the keys at frame {frame}', { frame }), action: () => selectKeysAt(app, frame) },
    { label: t('Select every key shown'), action: () => selectKeysAt(app, null) },
    'separator',
    { label: t('Insert a frame after frame {frame}', { frame }), title: t('Every key after it moves one frame later, and the animation grows'), action: () => insertFrames(app, frame, 1) },
    { label: t('Insert frames…'), action: async () => insertFrames(app, frame, await askFrames(t('Insert how many frames after frame {frame}?', { frame }))) },
    { label: t('Delete the frame after frame {frame}', { frame }), title: t('Keys on it are removed and later keys move one frame back'), action: () => deleteFrames(app, frame, 1) },
    { label: t('Delete frames…'), action: async () => deleteFrames(app, frame, await askFrames(t('Delete how many frames after frame {frame}?', { frame }))) },
    offFrameKeysIn(app.doc, FPS)
      ? { label: t('Snap keys to frames ({count} between frames)', { count: offFrameKeysIn(app.doc, FPS) }), title: t('Moves every key onto the nearest whole frame'), action: () => snapKeys(app) }
      : null,
    'separator',
    marker
      ? { label: t('Rename marker…'), action: async () => {
          const name = await askText({ title: t('Marker name'), value: marker.name, okLabel: 'Rename' });
          if (name !== null) {
            marker.name = name;
            app.changed();
          }
        } }
      : { label: t('Add a marker at frame {frame}…', { frame }), title: t('A named frame on the timeline, for timing (kept in the work file, not exported)'), action: async () => {
          const name = await askText({ title: t('Marker name'), value: '', okLabel: 'Add' });
          if (name === null || !anim) return;
          anim.markers.push({ time: frame / FPS, name });
          anim.markers.sort((a, b) => a.time - b.time);
          app.changed();
        } },
    marker && { label: t('Delete marker'), action: () => {
      anim.markers.splice(anim.markers.indexOf(marker), 1);
      app.changed();
    } },
  ]);
}

export function curveMenu(app, x, y, { pasteAt = null } = {}) {
  const setCurve = (curve) => () => {
    const anim = app.currentAnimation();
    if (!anim) return;
    // Constraint keys store absolute curves per value.
    const raw = new Set();
    for (const t of keyedChannels(anim, listConstraints(app.doc))) {
      t.keys.forEach((k, i) => {
        if (!app.selectedKeys.has(k)) return;
        raw.add(k);
        setConstraintCurve(t.keys, i, t.fields, t.defaults, curve);
      });
    }
    // Attachment, draw order and event keys have no curve.
    const skip = new Set([...raw, ...anim.events, ...anim.drawOrder, ...anim.slots.flatMap((s) => s.attachment ?? []), ...sequenceLists(anim).flat()]);
    for (const k of app.selectedKeys) if (!skip.has(k)) k.curve = cloneCurve(curve);
    app.changed();
  };
  const sc = (action) => shortcutLabel(app.keymap, action) || undefined;
  const selected = app.selectedKeys.size > 0;
  // Copy and paste, as on the buttons (Paste here: at the frame right-clicked in the dopesheet).
  const paste = (reversed) => {
    if (pasteAt !== null) {
      app.time = pasteAt;
      app.changed();
    }
    pasteKeys(app, { reversed });
  };
  const clipboard = [
    selected && { label: t('Cut'), shortcut: sc('edit.cutKeys'), action: () => cutSelectedKeys(app) },
    selected && { label: t('Copy'), shortcut: sc('edit.copyKeys'), action: () => copySelectedKeys(app) },
    hasClipboard() && { label: pasteAt !== null ? t('Paste here') : t('Paste'), shortcut: sc('edit.pasteKeys'), action: () => paste(false) },
    hasClipboard() && { label: pasteAt !== null ? t('Paste reversed here') : t('Paste reversed'), shortcut: sc('edit.pasteKeysReversed'), action: () => paste(true), onpreview: setPastePreviewReversed },
  ].filter(Boolean);
  if (!selected) return popupMenu(x, y, clipboard);
  popupMenu(x, y, [
    ...clipboard,
    clipboard.length && 'separator',
    { label: t('Linear'), action: setCurve(LINEAR) },
    {
      label: t('Auto smooth (no overshoot)'),
      title: t('Each curve shaped from the keys around it: the motion flows through keys and never goes past them'),
      action: () => {
        const anim = app.currentAnimation();
        if (!anim) return;
        let n = 0;
        for (const { track } of tracks(app, anim)) {
          const keys = trackKeys(anim, track);
          if (keys?.some((k) => app.selectedKeys.has(k))) n += applyAutoCurves(keys, app.selectedKeys);
        }
        app.setStatus(statusMessage('Auto smooth on {count} key(s)', { count: n }));
        app.changed();
      },
    },
    { label: t('Ease in-out'), action: setCurve(EASE_IN_OUT) },
    { label: t('Ease in'), action: setCurve(EASE_IN) },
    { label: t('Ease out'), action: setCurve(EASE_OUT) },
    { label: t('Stepped'), action: setCurve(STEPPED) },
    'separator',
    { label: app.selectedKeys.size > 1 ? t('Delete {count} keys', { count: app.selectedKeys.size }) : t('Delete key'), action: () => deleteSelectedKeys(app) },
  ].filter(Boolean));
}

function diamond(ctx, c, r, fill) {
  ctx.beginPath();
  ctx.moveTo(c[0], c[1] - r);
  ctx.lineTo(c[0] + r, c[1]);
  ctx.lineTo(c[0], c[1] + r);
  ctx.lineTo(c[0] - r, c[1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = 'black';
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** Many diamonds of one colour in one path: `pts` is a flat [x, y, x, y, ...] list of centres. */
function diamonds(ctx, pts, r, fill) {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i], y = pts[i + 1];
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  }
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = 'black';
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** A translucent diamond with a soft outline of the same colour, for the ghostly paste preview. */
function ghostDiamond(ctx, c, r, fill) {
  ctx.beginPath();
  ctx.moveTo(c[0], c[1] - r);
  ctx.lineTo(c[0] + r, c[1]);
  ctx.lineTo(c[0], c[1] + r);
  ctx.lineTo(c[0] - r, c[1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = fill;
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** An outline-only diamond marking an empty cell inside a selection or the paste preview, so the
 *  blanks (the frames overwrite-all would use) are visible without crowding the view. */
function hollowDiamond(ctx, c, r, stroke) {
  ctx.beginPath();
  ctx.moveTo(c[0], c[1] - r);
  ctx.lineTo(c[0] + r, c[1]);
  ctx.lineTo(c[0], c[1] + r);
  ctx.lineTo(c[0] - r, c[1]);
  ctx.closePath();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** A small, discreet red cross marking an existing key an overwrite paste would erase. */
function redCross(ctx, c, r) {
  ctx.strokeStyle = 'rgba(255,70,70,0.85)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(c[0] - r, c[1] - r);
  ctx.lineTo(c[0] + r, c[1] + r);
  ctx.moveTo(c[0] + r, c[1] - r);
  ctx.lineTo(c[0] - r, c[1] + r);
  ctx.stroke();
}

/** A stable string id for a dopesheet track descriptor, to match preview keys to their row. */
function trackId(track) {
  return JSON.stringify(track);
}

