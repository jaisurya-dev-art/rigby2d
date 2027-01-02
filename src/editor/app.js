// SPDX-License-Identifier: MIT OR Apache-2.0
// Editor state, history and document commands.

import { Pose } from '../core/pose.js';
import { invalidateConstraints } from '../core/constraints.js';
import { listConstraints } from '../core/constraintdata.js';
import { explicitKeyTimes } from '../core/constraintkeys.js';
import { loadCustom, loadPreset, onKeymapStorage, saveCustom, savePreset } from './keymap.js';
import { Skeleton } from '../core/model.js';
import { remEuclid } from '../core/state.js';
import { playBounds } from './playrange.js';
import * as edit from './edit.js';
import { Images } from './images.js';
import { poseSvg } from './posesvg.js';
import * as io from './io.js';
import * as folders from './imagefolders.js';
import * as platform from './platform.js';
import { freeVersion, saveAsName, splitPath } from './savename.js';
import { askChoice, askOption, askText, showResult } from './resultui.js';
import { defoldFolderOf, defoldModelFiles } from './defold.js';
import { addSound, sounds, stopAudio } from './audio.js';
import { WORKSPACES, workspace as workspaceDef } from './workspaces.js';
import * as onion from './onion.js';
import { track } from './analytics.js';
import { forgetProject, rememberProject } from './recent.js';
import { fetchCommunityDemos, isCommunityId } from './communitydemos.js';
import { DEMOS_REMOTE, demoById } from './demos.js';
import { actorEntries, actors, imageKey, loadActors, poseActors } from './actors.js';
import { applyParallax, setupCameraPosition } from '../core/scene.js';
import { createPrefs } from './prefs.js';
import { isBackup } from './recovery.js';
import { joinStatus, language, renderStatus, statusMessage, t, tn } from './i18n.js';
import { uniqueAnimationNames } from '../core/machinerefs.js';
import { applyForEditing } from './corrective.js';
import { firstPaintBone, selectionExists } from './selection.js';
import { syncWelds, weldBase } from './weld.js';

/** Default onion-skin tint colors (future = cool, past = warm), shared with the UI. */
export const ONION_DEFAULTS = { futureColor: [0.55, 0.75, 1], pastColor: [1, 0.55, 0.55] };

/**
 * Default guide colors, shared with the UI. Real-time guides are drawn while a bone is transformed
 * (rotate defaults to fluorescent green); static guides are the Photoshop-style ruler guides. Solid,
 * bright colors so they read over the artwork. Each `[r, g, b]` is 0..1.
 */
export const GUIDES_DEFAULTS = {
  rotate: [0.25, 1, 0.3],
  translate: [0.3, 0.7, 1],
  scale: [1, 0.8, 0.2],
  shear: [1, 0.4, 0.85],
  vertical: [0.2, 0.9, 0.95],
  horizontal: [1, 0.6, 0.25],
  diagonal: [0.51, 0.82, 0.63],
  antidiagonal: [0.82, 0.59, 0.9],
};

/**
 * Frame rate of the open project (its output settings). A live binding: modules importing it see
 * the current project's value.
 */
export let FPS = 30;

/** Setup: edits change the setup (rest) pose. Animate: edits create keyframes at the current time. */
export const Mode = Object.freeze({ Setup: 'setup', Animate: 'animate' });

export const TOOLS = [
  { id: 'pose', label: tn('Pose'), icon: 'hand' },
  { id: 'create', label: tn('Create'), icon: 'bone' },
  { id: 'translate', label: tn('Translate'), icon: 'move' },
  { id: 'rotate', label: tn('Rotate'), icon: 'rotate-cw' },
  { id: 'scale', label: tn('Scale'), icon: 'maximize-2' },
  { id: 'shear', label: tn('Shear'), icon: 'shear' },
];


/** Snaps a time to the frame grid. */
export function snap(t) {
  return Math.round(t * FPS) / FPS;
}

// Selection is null, { bone: index } or { slot: index }.
export const selBone = (sel) => (sel && sel.bone !== undefined ? sel.bone : null);
export const selSlot = (sel) => (sel && sel.slot !== undefined ? sel.slot : null);

// Dopesheet tracks: { bone, channel }, { slot, channel }, { deform }, { ik }, { drawOrder } or { events }.

const errorText = (e) => (e && e.message) || String(e);

function loadSetting(key, fallback) {
  try {
    return globalThis.localStorage?.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

/** The kinds of attachment shapes the viewport can show over the art. */
export const SHAPE_KINDS = ['clipping', 'boundingbox', 'path', 'point'];

/** Which attachment shapes the viewport shows (all by default), as last chosen. */
function loadShapes() {
  const out = Object.fromEntries(SHAPE_KINDS.map((k) => [k, true]));
  try {
    const saved = JSON.parse(loadSetting('rigby.view.shapes', '{}'));
    for (const k of SHAPE_KINDS) if (typeof saved?.[k] === 'boolean') out[k] = saved[k];
  } catch {
    // A damaged setting shows everything.
  }
  return out;
}

/** The Show and select panel's state as last left (everything shown and pickable by default). */
function loadViewFilter() {
  const out = { showImages: true, pick: { bones: true, images: true }, names: false };
  try {
    const s = JSON.parse(loadSetting('rigby.view.filter', '{}'));
    if (typeof s?.showImages === 'boolean') out.showImages = s.showImages;
    if (typeof s?.names === 'boolean') out.names = s.names;
    for (const k of ['bones', 'images']) if (typeof s?.pick?.[k] === 'boolean') out.pick[k] = s.pick[k];
  } catch {
    // A damaged setting keeps the defaults.
  }
  return out;
}

/** Remembers which attachment shapes the viewport shows. */
export function saveShapes(shapes) {
  saveSetting('rigby.view.shapes', JSON.stringify(shapes));
}

export function saveSetting(key, value) {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Settings are a convenience; ignore storage errors.
  }
}

/** The mesh being edited as plain data: a Set would reach a detached window as an empty object. */
const plainMeshEdit = (e) => e && { ...e, selection: [...(e.selection ?? [])] };

export class App {
  constructor() {
    this.doc = new Skeleton();
    this.path = null;
    /** Where Ctrl+S writes without asking: { path, fs }, or null. */
    this.saveTarget = null;
    this.images = new Images();
    /** Mirror windows only: fetch an image's pixels from the authority on demand (images are not in
     *  the shared state snapshot). Null in the editor window, where every image is already loaded. */
    this.onMissingImage = null;
    this.sel = null;
    /**
     * Bone the cursor is over in the viewport, the tree or the timeline (index), or null. Shared so
     * the same bone lights up in all three at once, wherever the pointer is. Transient and local to
     * this window: it never touches the document or `version` (so the tree is not rebuilt) and is
     * not sent to detached windows. The viewport and dopesheet read it directly each frame; the tree
     * updates its row classes through `onHoverChange`. Set it through `setHover`.
     */
    this.hoverBone = null;
    /** The tree registers a callback here on each rebuild so hover updates track the live DOM. */
    this.onHoverChange = null;
    /**
     * Draw-order images to glow in the viewport while a draw-order row is dragged: `{ main, slots }`,
     * where `slots` are the lit slot indices (the dragged row and its two new neighbours) and `main`
     * is the dragged one (a stronger glow). Null when not dragging. Transient like `hoverBone` and
     * shared the same way, so the glow shows in the editor's viewport even while the Tree is detached.
     * The viewport reads it each frame; set it through `setImageGlow`.
     */
    this.imageGlow = null;
    /** Mesh being edited: { slot, name, mode: 'vertices' | 'weights', bone, radius, strength, subtract, selected }. */
    this.meshEdit = null;
    /**
     * Test pose while painting weights (Setup mode): local transforms by bone that override the
     * setup pose for display only, so a bone can be turned to see the weights work. Never saved;
     * cleared when weight painting ends. `wiggle` swings the paint bone back and forth.
     */
    this.testPose = new Map();
    this.wiggle = { on: false, angle: 20, speed: 0.8 };
    /** Picking a bone for a field: { prompt, done(bone) }; the next bone clicked goes to `done`. */
    this.pick = null;
    /** Warp deformer being edited (editor/warp.js): { name, selected point }. */
    this.warpEdit = null;
    /** Shape being edited (bounding box, clipping or path): { slot, name, selected }. */
    this.shapeEdit = null;
    /** Editing a vector image in the viewport (vectortool.js): { slot, tool, selected: [ids], point }. */
    this.vectorEdit = null;
    /** Whether the Rig panel is open (rigpanel.js): the tree then leaves skins, constraints and events to it. */
    this.rigPanel = false;
    /** Physics simulation state kept between frames while playing, and the time to simulate. */
    this.physics = new Map();
    this.physicsDelta = 0;
    /** Events recently crossed during playback: [{ name, at }] (performance.now() times). */
    this.firedEvents = [];
    /** Bottom panel view: 'dopesheet' or 'graph'. */
    this.timelineView = 'dopesheet';
    /** Selected dopesheet keys (the key objects themselves). */
    this.selectedKeys = new Set();
    /** Additionally selected bones (the primary selection is `sel`). */
    this.multi = new Set();
    /** Name of the last selected bone, kept while a slot is selected: painting weights starts with it. */
    this.lastBone = null;
    this.mode = Mode.Setup;
    this.tool = 'rotate';
    /** Keyboard shortcut preset id. */
    this.keymap = loadPreset();
    /** The user's own keymap (preset 'custom'), or null. */
    this.customKeymap = loadCustom();
    // Another window (a detached panel) changed the shortcuts: use them here too.
    onKeymapStorage(() => {
      this.customKeymap = loadCustom();
      this.keymap = loadPreset();
      this.changed();
    });
    /** Animate mode: key every edit immediately (on, the default), or keep edits as unkeyed changes (off). */
    this._autoKey = loadSetting('rigby.animate.autoKey', '1') === '1';
    /** Unkeyed changes in animate mode: bone index -> { channel -> partial local transform }. */
    this.pending = new Map();
    /** Axes for numeric transform values: 'local', 'parent' or 'world'. */
    this.axis = 'parent';
    /** Playback direction: 1 forward, -1 backward. */
    this.playDirection = 1;
    /** Screen offset of the world origin from the viewport center, and zoom. */
    this.view = { panX: 0, panY: 200, zoom: 1 };
    this.anim = null;
    this.time = 0;
    this.playing = false;
    this.looping = true;
    /** Boomerang (ping-pong) preview: with Loop on, playback runs to the end and back. */
    this.boomerang = false;
    this.selectedKeys.clear();
    this._status = statusMessage('Welcome to Rigby2D. Open a demo (File ▸ Open demo), or import a PSD, an SVG or PNGs.');
    this.showBones = true;
    /**
     * Dashed links from each bone to its parent in the viewport (View ▸ Bones ▸ Bone links): 'off', 'selected'
     * (the selected bones' branch: up to the root and down to their children) or 'all'.
     */
    this.boneLinks = ['off', 'selected', 'all'].includes(loadSetting('rigby.view.boneLinks', 'selected')) ? loadSetting('rigby.view.boneLinks', 'selected') : 'selected';
    /** Shows the output frame (resolution and framing) in the viewport. */
    this.showFrame = false;
    /**
     * Attachment shapes drawn over the art, by kind (View menu): clipping masks, bounding boxes,
     * paths and points. The selected one shows either way, so it can still be edited.
     */
    this.showShapes = loadShapes();
    // The viewport toolbar's Show and select popover (viewfilter.js): images drawn or not, what a
    // click can pick, bone names; remembered between sessions.
    const filter = loadViewFilter();
    this.showImages = filter.showImages;
    this.pickable = filter.pick;
    this.showNames = filter.names;
    /** Motion paths of the selected bones in Animate mode (View menu), remembered. */
    this.motionPaths = loadSetting('rigby.view.motionPaths', '0') === '1';
    /** The dopesheet shows only the selection's tracks (its filter button). */
    this.dopesheetSelectedOnly = loadSetting('rigby.timeline.selectedOnly', '0') === '1';
    /** Hides every overlay at once (View ▸ Hide overlays), to watch the animation as it renders. */
    this.hideOverlays = false;
    /**
     * Keeps the timeline on screen in Setup mode (View menu). Off by default: keys are only made in
     * Animate mode, so Setup gives the viewport that room.
     */
    this.timelineInSetup = loadSetting('rigby.view.timelineInSetup', '0') === '1';
    /**
     * Setup mode: moving, turning or scaling a bone leaves its child bones and images in place. Off
     * by default, so a dragged bone carries its art like in other tools; on to fix a joint.
     */
    this._boneOnly = loadSetting('rigby.setup.boneOnly', '0') === '1';
    /** The one-time tip that explains Bone only when a bone is first moved with it on (toolbar.js). */
    this.boneOnlyTipDone = loadSetting('rigby.tip.boneOnly', '0') === '1';
    /** Tween lines in the dopesheet: a thin line between keys that blend into each other (View menu). */
    this.tweenLines = loadSetting('rigby.view.tweenLines', '1') === '1';
    /**
     * Onion skinning: ghost poses of nearby frames drawn behind the current one. `future` / `past`
     * are the default frame counts and the colors tint them. `perBone` (bone name -> partial
     * override) limits the ghosts to those bones and their descendants; empty = the whole skeleton.
     * It is keyed by name, not index: indices shift when bones are deleted or reparented and when
     * undo rebuilds the document, names do not. Read and write it through onionOverride /
     * setOnionOverride / onionOverrideCount. Disabled costs one `if` per frame.
     */
    this.onion = {
      enabled: false,
      showFuture: true,
      showPast: true,
      future: 3,
      past: 3,
      /** Frames between ghosts (1 = every frame; more spreads the ghosts out at high frame rates). */
      step: 1,
      loop: true,
      pastColor: [...ONION_DEFAULTS.pastColor],
      futureColor: [...ONION_DEFAULTS.futureColor],
      /** bone name -> { future?, past?, showFuture?, showPast?, futureColor?, pastColor? }. */
      perBone: new Map(),
    };
    /**
     * Guides: visual aids drawn over the viewport. `realtime` guides trace a transform while a bone
     * is being rotated/translated/scaled/sheared; `static` are the ruler guides the user drops from
     * the rulers. Each type has its own enable flag and color. These display options are session
     * state, toggled from the "Guides" toolbar button. The placed guides themselves are part of the
     * document (`doc.guides`), so moving one is an undo step and they are saved with the work file.
     */
    this.guides = {
      enabled: true,
      realtime: {
        rotate: { enabled: true, color: [...GUIDES_DEFAULTS.rotate] },
        translate: { enabled: true, color: [...GUIDES_DEFAULTS.translate] },
        scale: { enabled: true, color: [...GUIDES_DEFAULTS.scale] },
        shear: { enabled: true, color: [...GUIDES_DEFAULTS.shear] },
      },
      static: {
        vertical: { enabled: true, color: [...GUIDES_DEFAULTS.vertical] },
        horizontal: { enabled: true, color: [...GUIDES_DEFAULTS.horizontal] },
        diagonal: { enabled: true, color: [...GUIDES_DEFAULTS.diagonal] },
        antidiagonal: { enabled: true, color: [...GUIDES_DEFAULTS.antidiagonal] },
      },
    };
    /** Playback speed multiplier (1 = real time). */
    this.playSpeed = 1;
    /** Edit ▸ Preferences (prefs.js). */
    this.prefs = createPrefs();
    /** Viewport drawing: 'webgl' (default when available) or 'canvas'. */
    this.renderer = loadSetting('rigby.renderer', 'webgl');
    this.frameRequest = false;
    /** Bumped on every state change so panels know to refresh. */
    this.version = 0;
    /** Bumps on every change except pose-only ones (a bone moved, rotated, scaled): panels that show
     *  no transform values (the tree) rebuild on this instead of on `version`. */
    this.structureVersion = 0;
    /** Bumped when playback moves the time: only time-dependent views need to follow it. */
    this.timeVersion = 0;
    this.history = { undo: [], redo: [], undoLabels: [], redoLabels: [] };
    this.labelledSerial = this.statusSerial;
    /** JSON of the last committed document state, used to coalesce edits into undo steps. */
    this.baseline = this.doc.toSnapshot();
    this.saved = this.baseline;
    this.docJson = this.baseline;
    this.committedVersion = 0;
    /** Bumps on every project load (open/new/sample), so a view can drop state tied to the old
     *  document — e.g. the timeline's armed copy. Rides the state snapshot to the detached windows. */
    this.docEpoch = 0;
    /** The dopesheet's armed copy as plain data, shared across windows so detaching the timeline keeps
     *  the copy and its preview. timeline.js owns it; the stamp bumps on every change. */
    this.timelineClip = null;
    this.timelineClipStamp = 0;
  }

  /** "Bone only" (Setup mode toolbar): remembered between sessions. */
  get boneOnly() {
    return this._boneOnly;
  }

  set boneOnly(on) {
    this._boneOnly = !!on;
    saveSetting('rigby.setup.boneOnly', on ? '1' : '0');
  }

  /** Auto key (Animate mode): remembered between sessions. */
  get autoKey() {
    return this._autoKey;
  }

  set autoKey(on) {
    if (this._autoKey === !!on) return;
    this._autoKey = !!on;
    saveSetting('rigby.animate.autoKey', on ? '1' : '0');
  }

  /** Copies an edit on one side of a weld to the other (editor/weld.js), whichever tool made it. */
  keepWelds() {
    if (!this.doc.welds.length) {
      this.weldBase = null;
      return;
    }
    const { lost } = syncWelds(this.doc, this.weldBase, this.meshEdit ? this.doc.attachment(this.meshEdit.slot, this.meshEdit.name) : null);
    if (lost) this.setStatus(statusMessage('Unwelded {count} pair(s): a welded vertex, mesh or its weights are gone', { count: lost }));
    this.weldBase = weldBase(this.doc);
  }

  /** Marks the app changed. `pose`: only bone transforms changed (a drag), not structure or selection. */
  changed({ pose = false } = {}) {
    if (this.vectorEdit && (this.mode !== Mode.Setup || selSlot(this.sel) !== this.vectorEdit.slot || this.meshEdit || this.shapeEdit || this.warpEdit)) {
      this.vectorTool?.reset();
      this.vectorEdit = null;
    }
    if (!pose) this.keepWelds();
    this.lastBone = this.doc.bones[selBone(this.sel)]?.name ?? this.lastBone;
    invalidateConstraints(this.doc);
    FPS = this.doc.settings?.fps ?? 30;
    this.version++;
    if (!pose) this.structureVersion++;
  }

  setStatus(text) {
    this.status = text;
    this.changed();
  }

  /** Counts status changes, so a history step only takes the status line as its label when the
   *  status changed since the last step (an edit that says nothing is labelled "Edit"). */
  statusSerial = 0;
  labelledSerial = 0;

  get status() {
    return renderStatus(this._status);
  }

  set status(text) {
    this._status = text;
    this.statusSerial++;
    this.statusAt = Date.now();
  }

  /** Workspace of the open project: its own, or the user's default for projects without one. */
  get workspace() {
    return this.doc.workspace ?? workspaceDef(loadSetting('rigby.workspace', 'game')).id;
  }

  /** Switches the project's workspace (which tools are shown; the animation data is untouched). */
  setWorkspace(id) {
    const ws = workspaceDef(id);
    this.doc.workspace = ws.id;
    saveSetting('rigby.workspace', ws.id);
    this.showFrame = ws.features.has('outputFrame');
    this.setStatus(statusMessage('{name} workspace: {description}', { name: statusMessage(ws.label), description: statusMessage(ws.description) }));
  }

  /** Replaces the document (new/open/sample) and resets editor state. */
  loadDocument(doc, path) {
    this.meshEdit = null;
    this.shapeEdit = null;
    this.vectorTool?.reset();
    this.vectorEdit = null;
    this.anim = doc.animations.length ? 0 : null;
    this.doc = doc;
    FPS = doc.settings?.fps ?? 30;
    this.showFrame = workspaceDef(this.workspace).features.has('outputFrame');
    this.path = path;
    this.sel = null;
    this.lastBone = null;
    this.multi.clear();
    this.pending.clear();
    this.selectedKeys.clear();
    this.docEpoch++; // a new project: views drop state tied to the old document (e.g. the armed copy)
    this.timelineClip = null; // and the armed copy's data is cleared authoritatively (propagates to panels)
    this.timelineClipStamp++;
    // Per-bone onion settings belong to the document they were made for.
    this.onion.perBone.clear();
    this._onionCache = null;
    this.time = 0;
    this.playing = false;
    this.history = { undo: [], redo: [], undoLabels: [], redoLabels: [] };
    this.labelledSerial = this.statusSerial;
    // Keys saved without a time get it written out now, not on the timeline's first look.
    explicitKeyTimes(doc, listConstraints(doc));
    this.docJson = this.baseline = this.saved = doc.toSnapshot();
    this.frameRequest = true;
    this.changed();
  }

  dirty() {
    return this.docJson !== this.saved;
  }

  currentAnimation() {
    return this.anim === null ? undefined : this.doc.animations[this.anim];
  }

  /** Pose shown in the viewport: setup pose, or the current animation frame in animate mode. */
  /** Whether bone edits go to the test pose: painting weights in Setup mode. */
  get testPosing() {
    return this.mode === Mode.Setup && this.meshEdit?.mode === 'weights';
  }

  /** Binding selects bones. Leave the mesh selected so Weights can reopen it. */
  finishMeshEdit() {
    const edit = this.meshEdit;
    this.meshEdit = null;
    if (edit && (this.sel === null || selBone(this.sel) !== null)) {
      this.sel = { slot: edit.slot };
      this.multi.clear();
    }
  }

  /** The bone weights are painted for (the wiggle swings it): the chosen one, else see firstPaintBone. */
  paintBone() {
    const e = this.meshEdit;
    if (!e) return null;
    if (this.doc.bones[e.bone]) return e.bone;
    return firstPaintBone(this.doc, this.doc.attachment(e.slot, e.name), this.lastBone);
  }

  /** Puts the test pose back to the setup pose (and stops the wiggle). */
  resetTestPose() {
    this.testPose.clear();
    this.wiggle.on = false;
    this.changed();
  }

  /**
   * Starts picking a bone: the next bone clicked in the viewport or tree goes to `done`.
   * `cancelled` runs when the pick ends without a bone (Esc, the button again, or another pick).
   */
  startPick(prompt, done, vars, cancelled) {
    const previous = this.pick;
    this.pick = { prompt, done, cancelled };
    previous?.cancelled?.();
    this.setStatus(statusMessage('{prompt} (Esc cancels)', { prompt: statusMessage(prompt, vars) }));
    this.changed();
  }

  /** Ends picking with `bone` (or cancels with null). */
  finishPick(bone) {
    const p = this.pick;
    this.pick = null;
    if (p && bone !== null && bone !== undefined) p.done(bone);
    else if (p) {
      this.setStatus(statusMessage('Picking cancelled'));
      p.cancelled?.();
    }
    this.changed();
  }

  pose() {
    // A state machine previewed in its panel (machinepreview.js) poses the skeleton instead.
    const machine = this.machinePreview;
    if (machine?.pose && machine.doc === this.doc) return machine.pose;
    const pose = new Pose(this.doc);
    if (this.testPose.size || this.wiggle.on) {
      // Kept while painting weights, or while shaping one side of a 2.5D turn (warpEdit.preview).
      if (!this.testPosing && !this.warpEdit?.preview) {
        this.testPose.clear();
        this.wiggle.on = false;
      } else {
        for (const [bone, local] of this.testPose) if (pose.local[bone]) Object.assign(pose.local[bone], local);
        const b = this.wiggle.on ? this.paintBone() : null;
        if (b !== null && pose.local[b]) {
          const swing = Math.sin((performance.now() / 1000) * this.wiggle.speed * 2 * Math.PI);
          // A bone in an IK chain follows its target: swing the target instead (up and down).
          const ik = this.doc.ik.find((k) => k.bones.includes(b));
          if (ik && pose.local[ik.target]) pose.local[ik.target].y += swing * (this.doc.bones[b].length || 100) * (this.wiggle.angle / 90);
          else pose.local[b].rotation += this.wiggle.angle * swing;
        }
        pose.deform.clear();
        pose.updateWorld(this.doc);
      }
    }
    const anim = this.currentAnimation();
    if (this.mode === Mode.Animate && anim) {
      // Physics simulates while playing (state kept across frames) and rests otherwise.
      if (this.playing) {
        pose.physics = this.physics;
        pose.physicsDelta = this.physicsDelta;
        this.physicsDelta = 0;
      } else if (this.physics.size) {
        this.physics.clear();
      }
      applyForEditing(this.doc, pose, anim, this.time, () => {
        // Unkeyed changes override the animated values until they are keyed or discarded.
        for (const [bone, channels] of this.pending) {
          if (!pose.local[bone]) continue;
          for (const values of Object.values(channels)) Object.assign(pose.local[bone], values);
        }
      });
      // Scenes: deep layers drift behind near ones as the camera moves (see core/scene.js).
      if (this.doc.scene) {
        if (this._cameraVersion !== this.version) {
          this._setupCamera = setupCameraPosition(this.doc);
          this._cameraVersion = this.version;
        }
        applyParallax(this.doc, this.doc.scene, pose, this._setupCamera);
      }
    }
    return pose;
  }

  /**
   * The scene's actors posed for the stage pose `stagePose` (see actors.js): Map actor name ->
   * { actor, doc, pose }. Empty for projects without a scene.
   */
  actorPoses(stagePose) {
    if (!this.doc.scene?.actors.length) return new Map();
    // Drawing, outlines and hit tests ask for the same frame: pose the actors once per stage pose.
    if (this._actorPoses?.stage === stagePose) return this._actorPoses.map;
    const delta = this.actorPhysicsDelta ?? 0;
    this.actorPhysicsDelta = 0;
    const map = poseActors(this, stagePose, delta);
    this._actorPoses = { stage: stagePose, map };
    return map;
  }

  /** A bone's own onion override (by bone index), or undefined. */
  onionOverride(bone) {
    return onion.onionOverride(this.doc, this.onion, bone);
  }

  /** Sets a bone's own onion override (by bone index), or removes it when `entry` is null. */
  setOnionOverride(bone, entry) {
    onion.setOnionOverride(this.doc, this.onion, bone, entry);
  }

  /** How many bones of this document have their own onion settings (see onion.js). */
  onionOverrideCount() {
    return onion.onionOverrideCount(this.doc, this.onion);
  }

  /** The onion settings in effect for a bone, or null when it is not ghosted (see onion.js). */
  onionFor(bone, overrides) {
    return onion.onionFor(this.doc, this.onion, bone, overrides);
  }

  /** True when any bone is currently showing onion ghosts (for the "predictions active" notice). */
  onionActive() {
    const o = this.onion;
    if (!o.enabled || this.mode !== Mode.Animate || !this.currentAnimation()) return false;
    if (this.onionOverrideCount() === 0) return (o.showFuture && o.future > 0) || (o.showPast && o.past > 0);
    return true;
  }

  /**
   * Draw instructions for onion skinning: an array of { pose, tint, skip } to draw behind the
   * current pose, nearest frames brightest, grouped so each bone gets its own frame count and
   * color. Returns [] when disabled or not animating. Cached while the time and config hold.
   */
  onionDraws() {
    const o = this.onion;
    if (!o.enabled || this.mode !== Mode.Animate) return [];
    const anim = this.currentAnimation();
    if (!anim) return [];
    const bones = this.doc.bones;
    // Resolve each bone's effective settings once.
    const overrides = this.onionOverrideCount();
    const cfg = bones.map((_, b) => this.onionFor(b, overrides));
    let maxPast = 0;
    let maxFuture = 0;
    for (const c of cfg) {
      if (!c) continue;
      maxPast = Math.max(maxPast, c.past);
      maxFuture = Math.max(maxFuture, c.future);
    }
    if (maxPast === 0 && maxFuture === 0) return [];
    const key = [this.version, this.timeVersion, this.time, overrides, maxPast, maxFuture, JSON.stringify([...o.perBone]), o.pastColor.join(','), o.futureColor.join(','), o.step].join('|');
    if (this._onionCache?.key === key) return this._onionCache.draws;

    const draws = [];
    const dur = anim.duration;
    const dt = Math.max(1, Math.round(o.step ?? 1)) / FPS;
    // One distance in one direction: the ghosted bones at that distance, grouped by color, each
    // group drawn as one skeleton masked to its bones. Nearer frames are brighter.
    const addDistance = (dir, d) => {
      const maxN = dir > 0 ? maxFuture : maxPast;
      const groups = new Map();
      bones.forEach((_, b) => {
        const c = cfg[b];
        if (!c || (dir > 0 ? c.future : c.past) < d) return;
        const color = dir > 0 ? c.futureColor : c.pastColor;
        const ckey = color.join(',');
        if (!groups.has(ckey)) groups.set(ckey, { color, bones: new Set() });
        groups.get(ckey).bones.add(b);
      });
      if (!groups.size) return;
      const pose = this.ghostPose(anim, this.time + dir * d * dt, dur, o.loop);
      if (!pose) return;
      const alpha = 0.5 * (1 - (d - 1) / Math.max(1, maxN));
      for (const g of groups.values()) {
        const skip = overrides === 0 ? null : (slot) => !g.bones.has(this.doc.slots[slot]?.bone);
        draws.push({ pose, tint: [g.color[0], g.color[1], g.color[2], alpha], skip });
      }
    };
    // Farthest first so nearer (brighter) ghosts land on top; past then future at each distance.
    for (let d = Math.max(maxPast, maxFuture); d >= 1; d--) {
      if (d <= maxPast) addDistance(-1, d);
      if (d <= maxFuture) addDistance(1, d);
    }
    this._onionCache = { key, draws };
    return draws;
  }

  /** A posed skeleton at time `t` (looping or clamped), or null when outside a non-looping clip. */
  ghostPose(anim, t, dur, loop) {
    let tt = t;
    if (dur > 0 && loop) tt = remEuclid(t, dur);
    else if (t < 0 || (dur > 0 && t > dur)) return null;
    const pose = new Pose(this.doc);
    applyForEditing(this.doc, pose, anim, tt);
    return pose;
  }

  /** Bones that tools and keying act on: the primary selection plus any additional ones. */
  selectedBones() {
    const out = [...this.multi].filter((b) => b < this.doc.bones.length);
    const primary = selBone(this.sel);
    if (primary !== null && primary < this.doc.bones.length && !out.includes(primary)) out.unshift(primary);
    return out;
  }

  /** Selects one item (bone or slot), or toggles a bone in the selection when `add` is true. */
  select(item, add = false) {
    const bone = selBone(item);
    if (add && bone !== null) {
      const bones = new Set(this.selectedBones());
      if (bones.has(bone)) bones.delete(bone);
      else bones.add(bone);
      this.multi = bones;
      this.sel = bones.size ? { bone: bones.has(bone) ? bone : [...bones][0] } : null;
    } else {
      this.sel = item;
      this.multi.clear();
    }
    // The clicked bone, not `sel`: Ctrl+click on a selected bone (every bound one, right after
    // binding) takes it out of the selection and leaves another there.
    if (this.testPosing && bone !== null) this.meshEdit.bone = bone;
    this.changed();
  }

  /** Selects these bones (indices); `active` becomes the one the inspector shows. */
  selectBones(bones, active = bones[0]) {
    const set = new Set(bones);
    this.multi = set.size > 1 ? set : new Set();
    this.sel = set.size ? { bone: set.has(active) ? active : [...set][0] } : null;
    this.selectedKeys.clear();
    this.changed();
  }

  deselect() {
    this.sel = null;
    this.multi.clear();
    this.selectedKeys.clear();
    this.changed();
  }

  /** Lights up `bone` (index, or null to clear) in the viewport, tree and timeline at once. */
  setHover(bone) {
    const b = bone !== null && bone !== undefined && bone >= 0 && bone < this.doc.bones.length ? bone : null;
    if (b === this.hoverBone) return;
    this.hoverBone = b;
    this.onHoverChange?.(b);
  }

  /** Sets which draw-order images glow in the viewport (`{ above, dragged, below }` slot indices, any
   *  of them null, or the whole thing null to clear). Shared across windows like the bone hover, so
   *  the editor's viewport lights up from a detached Tree. */
  setImageGlow(glow) {
    this.imageGlow = glow && glow.dragged !== null && glow.dragged !== undefined ? glow : null;
  }

  /** Drops unkeyed changes (they only live until the time, animation or mode changes). */
  discardPending(reason = '') {
    if (!this.pending.size) return;
    this.pending.clear();
    if (reason) this.status = statusMessage('Unkeyed changes discarded ({reason}). Key them with K or turn on Auto key.', { reason });
    this.changed();
  }

  setKeymap(id) {
    this.keymap = id;
    savePreset(id);
    this.changed();
  }

  /** Saves the user's own keymap and makes it the active shortcut set. */
  setCustomKeymap(custom) {
    this.customKeymap = custom;
    saveCustom(custom);
    this.setKeymap('custom');
  }

  undo() {
    this.syncJson();
    const prev = this.history.undo.pop();
    if (prev === undefined) return;
    this.history.redo.push(this.docJson);
    this.history.redoLabels.push(this.history.undoLabels.pop() ?? t('Edit'));
    this.restore(prev);
  }

  redo() {
    this.syncJson();
    const next = this.history.redo.pop();
    if (next === undefined) return;
    this.history.undo.push(this.docJson);
    this.history.undoLabels.push(this.history.redoLabels.pop() ?? t('Edit'));
    this.restore(next);
  }

  /** Keeps the undo list within Preferences ▸ Editing ▸ Undo steps (labels alongside). */
  trimHistory() {
    while (this.history.undo.length > this.prefs.get('editing.undoSteps')) {
      this.history.undo.shift();
      this.history.undoLabels.shift();
    }
    // Labels can fall out of step if something else touched the lists: pad or trim to match.
    while (this.history.undoLabels.length < this.history.undo.length) this.history.undoLabels.unshift(t('Edit'));
    this.history.undoLabels.length = this.history.undo.length;
  }

  /**
   * The undo history for Edit ▸ Undo history: the steps done (oldest first) and those undone, each
   * { label, offset }: -n is n steps back, 0 where you are, +n is n steps redone.
   */
  historyEntries() {
    const done = this.history.undoLabels.map((label, i) => ({ label, offset: i - this.history.undoLabels.length }));
    const undone = [...this.history.redoLabels].reverse().map((label, i) => ({ label, offset: i + 1 }));
    return { done, undone };
  }

  /** Jumps `offset` steps through the history (negative: undo, positive: redo). */
  jumpHistory(offset) {
    for (let i = 0; i < -offset; i++) this.undo();
    for (let i = 0; i < offset; i++) this.redo();
  }

  /** The status line's text now (status is text or a function that renders it in the language). */
  statusText() {
    const s = this.status;
    try {
      return String(typeof s === 'function' ? s() : (s ?? '')).trim();
    } catch {
      return '';
    }
  }

  restore(json) {
    this.vectorTool?.reset();
    const before = this.doc;
    this.doc = Skeleton.fromObject(JSON.parse(json));
    // A re-import replaced pixels: show the ones this version of the document had.
    this.images.syncRevs(this.doc.images);
    onion.followBoneRenames(this.onion, before, this.doc);
    FPS = this.doc.settings?.fps ?? 30;
    this.docJson = this.baseline = json;
    this.selectedKeys.clear();
    // Undoing what made the selected constraint, skin or event leaves nothing to show for it.
    if (!selectionExists(this.doc, this.sel)) this.sel = null;
    this.sanitize();
    if (this.vectorEdit && selSlot(this.sel) !== this.vectorEdit.slot) this.vectorEdit = null;
    this.structureVersion++;
    this.committedVersion = ++this.version;
  }

  syncJson() {
    this.docJson = this.doc.toSnapshot();
  }

  /** Clamps selections that may point past the end of the document after structural edits. */
  sanitize() {
    const b = selBone(this.sel);
    const s = selSlot(this.sel);
    if ((b !== null && b >= this.doc.bones.length) || (s !== null && s >= this.doc.slots.length)) this.sel = null;
    if (this.hoverBone !== null && this.hoverBone >= this.doc.bones.length) this.hoverBone = null;
    if (this.imageGlow) {
      const n = this.doc.slots.length;
      const g = this.imageGlow;
      if ([g.above, g.dragged, g.below].some((i) => i !== null && i !== undefined && i >= n)) this.imageGlow = null;
    }
    if (this.anim !== null && this.anim >= this.doc.animations.length) {
      this.anim = this.doc.animations.length ? this.doc.animations.length - 1 : null;
    }
  }

  /** Records an undo step once an edit gesture has finished (`busy` while dragging or typing). */
  commitHistory(busy) {
    // Commit only when the document changed since the last commit and no gesture is in flight. We do
    // NOT skip this while playing: playback alone never bumps `version` (advancePlayback calls
    // changed() only when stopped), but an edit made while the timeline runs does — and it must still
    // settle into docJson so dirty() shows the `*` and undo records it. (A former `this.playing`
    // guard here dropped edits made during playback until you stopped.)
    if (busy || this.committedVersion === this.version) return;
    this.committedVersion = this.version;
    this.syncJson();
    if (this.docJson !== this.baseline) {
      this.history.undo.push(this.baseline);
      // What the step did, for Edit ▸ Undo history: the status line the edit left, as it reads now.
      // The status line names the step only when the edit itself just set it (not a notice from opening).
      const fresh = this.statusSerial !== this.labelledSerial && Date.now() - (this.statusAt ?? 0) < 2000;
      this.history.undoLabels.push((fresh && this.statusText()) || t('Edit'));
      this.labelledSerial = this.statusSerial;
      this.baseline = this.docJson;
      this.history.redo = [];
      this.history.redoLabels = [];
      this.trimHistory();
    }
  }

  /** Opens a .rigby work file, or imports skeleton JSON, from `path` on the file system `fs`. */
  async openFrom(path, fs) {
    try {
      const { doc, warnings, imported, audio, actorFiles } = await io.openProject(path, fs, this.images);
      stopAudio();
      sounds.clear();
      for (const [name, bytes] of audio ?? []) await addSound(name, bytes).catch(() => warnings.push(t("sound '{name}' cannot be decoded", { name })));
      warnings.push(...(await loadActors(actorFiles ?? new Map(), this.images)));
      // Skeleton exports come from game workflows: open them in the game workspace.
      if (imported) doc.workspace = WORKSPACES.game.id;
      // Animations sharing a name (a hand-edited file) get their own names: an export keeps one per name.
      const renamed = uniqueAnimationNames(doc);
      if (renamed.length) warnings.push(t('animations sharing a name were renamed: {names}', { names: renamed.map((r) => r.to).join(', ') }));
      // Imported files are not work files: the first Save asks where to put the .rigby file.
      this.loadDocument(doc, imported ? null : path);
      if (renamed.length) this.saved = null; // unsaved, so the fix is kept on the next save
      // A backup (walk.rigby1) opens as a copy: Save asks where to keep it instead of overwriting it.
      const backup = isBackup(path);
      this.saveTarget = !imported && !backup && fs.reusable ? { path, fs } : null;
      const what = statusMessage(imported ? tn('Imported') : backup ? tn('Opened the backup') : tn('Opened'));
      if (platform.isDesktop && fs.reusable) rememberProject({ kind: 'file', path });
      track(imported ? 'editor-import-skeleton' : 'editor-open');
      const note = backup ? statusMessage(' (Save asks where to keep it)') : '';
      this.setStatus(warnings.length ? statusMessage('{what} with warnings: {warnings}', { what, warnings: warnings.join('; ') }) : joinStatus(what, ' ', path, note));
      return { ok: true, warnings };
    } catch (e) {
      this.setStatus(statusMessage('Could not open {path}: {error}', { path, error: errorText(e) }));
      return { ok: false, error: e };
    }
  }

  /**
   * Browser: opens the project among picked or dropped files (a work file, a skeleton .json/.skel,
   * a DragonBones _ske.json), reading its images and atlas from the same files. When files it needs
   * are missing, names them and asks for just those. `path` keeps the project chosen before.
   */
  async openFiles(files, path = null) {
    let chosen = path ? files.find((f) => f.name === path) : null;
    if (!chosen) {
      const ranked = [];
      let texAtlas = false;
      for (const f of files) {
        const text = /\.json$/i.test(f.name) ? await f.text() : null;
        const kind = io.projectKind(f.name, text);
        if (kind) ranked.push({ file: f, ...kind });
        else if (text !== null && io.isDragonBonesAtlasText(text)) texAtlas = true;
      }
      if (!ranked.length) {
        return showResult(this, {
          ok: false,
          title: statusMessage('Nothing to open'),
          detail: texAtlas
            ? statusMessage('That is the DragonBones texture atlas (_tex.json). Pick the skeleton (_ske.json) with it, and its image.')
            : statusMessage('Pick a Rigby2D work file (.rigby), a skeleton (.json or .skel) or a DragonBones skeleton (_ske.json), together with its images and atlas.'),
        });
      }
      // Best kind first; among equals the plainest name (hero_ske.json before hero_show_ske.json).
      ranked.sort((a, b) => a.rank - b.rank || a.file.name.length - b.file.name.length || a.file.name.localeCompare(b.file.name));
      const best = ranked.filter((r) => r.rank === ranked[0].rank);
      chosen = best[0].file;
      if (best.length > 1) {
        chosen = await askChoice({
          title: t('Which one?'),
          detail: t('These files are all {kind} files. Pick the one to open.', { kind: best[0].kind }),
          choices: best.map((r, i) => ({ label: r.file.name, value: r.file, primary: i === 0 })),
        });
        if (!chosen) return;
      }
    }
    const opened = await this.openFrom(chosen.name, platform.memoryFs(files));
    if (!opened.ok || /\.rigby\d?$/i.test(chosen.name)) return;
    // Imported skeletons read their images from the other picked files: ask for any that weren't.
    const { names, dragonBonesAtlas } = io.missingFiles(opened.warnings);
    if (!names.length && !dragonBonesAtlas) return;
    const list = [...(dragonBonesAtlas ? [chosen.name.replace(/_ske\.json$/i, '_tex.json')] : []), ...names.map((n) => (/\.\w+$/.test(n) ? n : `${n}.png`))];
    const more = await askChoice({
      title: t('Some files are missing'),
      detail: t("{name} opened, but these files weren't picked with it. Add them to see the whole character.", { name: chosen.name }),
      list: list.length > 12 ? [...list.slice(0, 12), t('… and {count} more', { count: list.length - 12 })] : list,
      choices: [
        { label: t('Continue without'), value: false },
        { label: t('Add files…'), value: true, primary: true },
      ],
    });
    if (!more) return;
    const added = await platform.pickProjectFiles();
    if (!added.length) return;
    // The new files win over same-named earlier ones; the project stays the one chosen.
    const replaced = new Set(added.map((f) => f.name));
    await this.openFiles([...files.filter((f) => !replaced.has(f.name)), ...added], chosen.name);
  }

  async confirmDiscard() {
    this.syncJson();
    if (!this.dirty()) return true;
    return platform.confirmDialog(t('Discard unsaved changes?'), t('Unsaved changes'));
  }

  /** Starts an empty project in workspace `id` (default: the last one used). */
  async newDocument(id) {
    if (!(await this.confirmDiscard())) return;
    const ws = workspaceDef(id ?? this.workspace);
    const doc = new Skeleton();
    doc.workspace = ws.id;
    doc.settings.fps = ws.fps;
    saveSetting('rigby.workspace', ws.id);
    this.images.clear();
    actors.clear();
    this.loadDocument(doc, null);
    this.saveTarget = null;
    this.setStatus(() => t('New {name} project', { name: t(ws.label).toLowerCase() }));
  }

  /** A bundled demo project (see demos.js) with its images loaded; the open document is not replaced. */
  async demoDocument(id = 'rigbytron') {
    const demo = demoById(id);
    const blob = await demoBlob(demo);
    return io.openProject(demo.file, platform.memoryFs([new File([blob], demo.file)]), this.images);
  }

  /**
   * Opens a bundled demo project (with its sounds), playing its animation. It is not tied to a file:
   * Save asks where to keep a copy. `ask` confirms discarding unsaved changes.
   */
  async openDemo(id = 'rigbytron', ask = true) {
    if (ask && !(await this.confirmDiscard())) return;
    const demo = demoById(id);
    try {
      if (!(await this.playDemo(demo))) return;
      this.setStatus(statusMessage('{name} demo. Save keeps a copy. Demo content is for learning only (license in File ▸ Open demo).', { name: demo.name, description: statusMessage(demo.description) }));
    } catch (e) {
      const note = DEMOS_REMOTE ? joinStatus(' ', statusMessage('Demos download from the Rigby2D website: check the internet connection.')) : '';
      this.setStatus(joinStatus(statusMessage('Could not open the demo: {error}', { error: errorText(e) }), note));
    }
  }

  /** Opens demo `demo` and plays it. False when its file did not open (openFrom says why). */
  async playDemo(demo) {
    const blob = await demoBlob(demo);
    await this.openFrom(demo.file, platform.memoryFs([new File([blob], demo.file)]));
    if (this.path !== demo.file) return false;
    this.saveTarget = null;
    this.anim = Math.max(0, this.doc.animations.findIndex((a) => a.name === demo.animation));
    this.mode = Mode.Animate;
    this.playing = true;
    this.playDirection = 1;
    this.frameRequest = true;
    rememberProject({ kind: 'demo', id: demo.id, name: demo.name });
    return true;
  }

  /** Opens a demo the community shares on the website: an entry of communitydemos.js, or its id. */
  async openCommunityDemo(demo) {
    if (!(await this.confirmDiscard())) return;
    try {
      if (typeof demo === 'string') {
        const id = demo;
        demo = (await fetchCommunityDemos()).find((d) => d.id === id && d.url);
        if (!demo) {
          forgetProject({ kind: 'demo', id });
          this.setStatus(statusMessage('This community demo is no longer on the website.'));
          return;
        }
      }
      this.setStatus(statusMessage('Downloading {name}…', { name: demo.name }));
      if (!(await this.playDemo(demo))) return;
      this.setStatus(statusMessage('{name} by {author} ({license}). Save keeps a copy.', { name: demo.name, author: demo.author, license: demo.license }));
    } catch (e) {
      this.setStatus(joinStatus(statusMessage('Could not open the demo: {error}', { error: errorText(e) }), ' ', statusMessage('Demos download from the Rigby2D website: check the internet connection.')));
    }
  }

  /** Reopens an entry of File ▸ Open recent; one that cannot be opened any more leaves the list. */
  async openRecent(entry) {
    if (entry.kind === 'demo') return isCommunityId(entry.id) ? this.openCommunityDemo(entry.id) : this.openDemo(entry.id);
    const file = platform.desktopFile(entry.path);
    if (!file || !(await this.confirmDiscard())) return;
    await this.openFrom(file.path, file.fs);
    if (this.path !== entry.path && !this.status.startsWith('Imported')) {
      forgetProject(entry);
      this.setStatus(joinStatus(this._status, ' ', statusMessage('It was removed from the recent projects.')));
    }
  }

  async openDialog() {
    if (!(await this.confirmDiscard())) return;
    if (!platform.isDesktop) {
      const files = await platform.pickProjectFiles();
      if (files.length) await this.openFiles(files);
      return;
    }
    const picked = await this.guard(() => platform.pickProject());
    if (picked) await this.openFrom(picked.path, picked.fs);
  }

  /** Export format version: the imported file's version, or 4.3 for new work. */
  saveVersion() {
    const v = String(this.doc.header?.version ?? '');
    if (v.startsWith('3.')) return '3.8';
    if (/^4.[0-2](.|$)/.test(v)) return '4.2';
    return '4.3';
  }

  /**
   * Saves the `.rigby` work file (the complete document and its images in one file). Save as
   * suggests the open work file's own name and folder. `to`: write there without asking.
   */
  async save(saveAs, to = null) {
    let target = to ?? (saveAs ? null : this.saveTarget);
    if (!target) {
      const name = saveAsName(this.saveTarget ? this.path : null, this.doc.name, io.WORKFILE_EXT);
      target = await this.guard(() => platform.pickSaveTarget(name, t('Rigby2D work file'), io.WORKFILE_EXT, { single: true }));
      if (!target) return;
    }
    try {
      const { warnings } = await this.writeWorkfile(target.path, target.fs, { backups: this.prefs.get('files.backups') });
      await target.fs.finish();
      this.path = target.path;
      this.saveTarget = target.fs.reusable ? target : null;
      this.syncJson();
      this.baseline = this.saved = this.docJson;
      if (platform.isDesktop && target.fs.reusable) rememberProject({ kind: 'file', path: target.path });
      const note = warnings.length ? statusMessage(' (warnings: {warnings})', { warnings: warnings.join('; ') }) : '';
      track('editor-save');
      this.setStatus(joinStatus(statusMessage('Saved {file}', { file: target.path }), note));
    } catch (e) {
      this.setStatus(statusMessage('Save failed: {error}', { error: errorText(e) }));
    }
  }

  /**
   * Saves the next version of the work file beside it (walk_v005.rigby -> walk_v006.rigby, skipping
   * versions already there) and goes on working in it. A project not saved yet asks where, as Save.
   */
  async saveIncremental() {
    const current = this.saveTarget;
    if (!current) return this.save(true);
    const { dir } = splitPath(current.path);
    const names = new Set((await current.fs.list(dir.replace(/[\\/]$/, '') || dir)).map((n) => n.toLowerCase()));
    const fileName = (p) => {
      const f = splitPath(p);
      return (f.stem + f.ext).toLowerCase();
    };
    const path = await freeVersion(current.path, (p) => names.has(fileName(p)));
    if (!path) return this.save(true);
    return this.save(false, { path, fs: current.fs });
  }

  /**
   * Writes the open project as a `.rigby` work file with its sounds and scene characters (Save, and
   * the auto-saves in recoveryui.js). `backups`: previous versions to keep (desktop).
   */
  writeWorkfile(path, fs, { backups = 0 } = {}) {
    const used = new Set(this.doc.audio.map((t) => t.sound));
    const audioFiles = [...sounds].filter(([name]) => used.has(name)).map(([name, s]) => ({ path: `audio/${name}`, bytes: s.bytes }));
    return io.saveWorkfile(path, fs, this.doc, this.images, [...audioFiles, ...actorEntries(this.doc)], { backups });
  }

  /** Capture the pose before the file picker, even when playback is running. */
  async exportPoseSvg() {
    try {
      const view = this.viewport;
      const pose = this.playing && view?.lastPoseDoc === this.doc && view.lastPose ? view.lastPose : this.pose();
      const svg = poseSvg(this.doc, pose, this.images);
      if (!svg) return this.setStatus(statusMessage('No visible artwork to export'));
      const target = await platform.pickSaveTarget((this.doc.name || 'skeleton') + '-pose.svg', 'SVG', 'svg', { single: true, download: true });
      if (!target) return;
      await target.fs.writeFile(target.path, new TextEncoder().encode(svg));
      await target.fs.finish();
      this.setStatus(statusMessage('Pose exported to {path}', { path: target.path }));
    } catch (e) {
      showResult(this, { ok: false, title: statusMessage('SVG export failed'), detail: errorText(e) });
    }
  }

  /** The sounds a skeleton export writes as sound events (name -> file bytes), or null when that is off. */
  exportSounds() {
    if (!this.prefs.get('export.soundEvents') || !this.doc.audio?.length) return null;
    return new Map([...sounds].filter(([, s]) => s.bytes).map(([name, s]) => [name, s.bytes]));
  }

  /** Writes skeleton JSON (.json + .atlas + .png). `version` is "3.8" or "4.2". */
  async exportSkeletonJson(version) {
    const target = await this.guard(() => platform.pickSaveTarget(`${this.doc.name || 'skeleton'}.json`, t('Skeleton JSON'), 'json'));
    if (!target) return;
    try {
      const { atlasPath, warnings } = await io.exportSkeletonJson(target.path, target.fs, this.doc, this.images, version, this.exportSounds());
      await target.fs.finish();
      const note = warnings.length ? statusMessage(' (warnings: {warnings})', { warnings: warnings.join('; ') }) : '';
      track('editor-export-json');
      showResult(this, { ok: true, title: statusMessage('Skeleton JSON {version} exported', { version }), detail: joinStatus(statusMessage('With its atlas {path}.', { path: atlasPath }), note), path: target.path });
    } catch (e) {
      showResult(this, { ok: false, title: statusMessage('Skeleton JSON export failed'), detail: errorText(e) });
    }
  }

  /** Exports the scene for runtimes: a manifest plus the stage and every character as skeleton JSON. */
  async exportScene() {
    if (!this.doc.scene) return this.setStatus(statusMessage('This project has no scene to export (File ▸ New ▸ Scene)'));
    const target = await this.guard(() => platform.pickSaveTarget(`${this.doc.name || 'scene'}.scene.json`, t('Rigby2D scene'), 'json'));
    if (!target) return;
    try {
      const list = this.doc.scene.actors
        .filter((a) => actors.get(a.id))
        .map((a) => ({ id: a.id, doc: actors.get(a.id).doc, images: { get: (name) => this.images.get(imageKey(a.id, name)) } }));
      const { files, warnings } = await io.exportScene(target.path, target.fs, this.doc, this.images, list);
      await target.fs.finish();
      const note = warnings.length ? statusMessage(' (warnings: {warnings})', { warnings: warnings.join('; ') }) : '';
      track('editor-export-scene');
      showResult(this, { ok: true, title: statusMessage('Scene exported'), detail: joinStatus(`${files.length} files.`, note), path: files[0] });
    } catch (e) {
      showResult(this, { ok: false, title: statusMessage('Scene export failed'), detail: errorText(e) });
    }
  }

  /** Writes a binary skeleton (.skel format 4.3 + .atlas + .png). */
  async exportSkeletonBinary() {
    const target = await this.guard(() => platform.pickSaveTarget(`${this.doc.name || 'skeleton'}.skel`, t('Binary skeleton'), 'skel'));
    if (!target) return;
    try {
      const { atlasPath, warnings } = await io.exportSkeletonBinary(target.path, target.fs, this.doc, this.images, this.exportSounds());
      await target.fs.finish();
      const note = warnings.length ? statusMessage(' (warnings: {warnings})', { warnings: warnings.join('; ') }) : '';
      track('editor-export-skel');
      showResult(this, { ok: true, title: statusMessage('Binary skeleton exported'), detail: joinStatus(statusMessage('With its atlas {path}.', { path: atlasPath }), note), path: target.path });
    } catch (e) {
      showResult(this, { ok: false, title: statusMessage('Binary export failed'), detail: errorText(e) });
    }
  }

  /**
   * Writes a Rigby2D model for Defold (defold.js): the skeleton, its images in a Defold atlas, the
   * .rigbymodel component and a game object holding it. With the rigby2d library, the Defold editor
   * plays the model live in the scene view, and the game plays it natively.
   */
  async exportDefold() {
    const target = await this.guard(() => platform.pickSaveTarget(`${this.doc.name || 'skeleton'}.rigbymodel`, t('Rigby2D model'), 'rigbymodel'));
    if (!target) return;
    try {
      const name = io.stem(target.path);
      const dir = io.dirname(target.path);
      // The folder's path in the Defold project: from the game.project above it (desktop), or asked.
      let folder = platform.isDesktop ? await defoldFolderOf(dir, (root) => target.fs.readText(`${root}/game.project`).then(() => true, () => false)) : null;
      if (!folder) {
        folder = await askText({
          title: t('Folder in your Defold project'),
          detail: platform.isDesktop
            ? t('No game.project was found above this folder. Where will these files sit in your Defold project?')
            : t('Where will these files sit in your Defold project? The model refers to them by this path.'),
          value: `/assets/${name}`,
          okLabel: t('Export'),
        });
        if (!folder) return;
        folder = `/${folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}`;
      }
      const images = new Map();
      for (const image of io.usedImages(this.doc)) {
        const canvas = this.images.get(image);
        if (canvas) images.set(image, canvas);
      }
      const files = defoldModelFiles({ doc: this.doc, images, name, folder, animation: this.currentAnimation()?.name ?? '', skin: this.doc.skin ?? '' });
      const at = (p) => (dir === '.' ? p : io.joinPath(dir, p));
      await target.fs.mkdir?.(at('images'));
      for (const f of files) {
        if (f.png) await target.fs.writeFile(at(f.path), await io.encodePng(f.png));
        else if (f.bytes) await target.fs.writeFile(at(f.path), f.bytes);
        else await target.fs.writeText(at(f.path), f.text);
      }
      await target.fs.finish();
      track('editor-export-defold');
      showResult(this, {
        ok: true,
        title: statusMessage('Rigby2D model exported'),
        detail: statusMessage('Add {go} to a collection, or {model} to a game object: the Defold editor plays it in the scene view, and the game plays it. The project needs the rigby2d library.', { go: `${folder}/${name}.go`, model: `${folder}/${name}.rigbymodel` }),
        path: target.path,
      });
    } catch (e) {
      showResult(this, { ok: false, title: statusMessage('Defold export failed'), detail: errorText(e) });
    }
  }

  /** Turns on the pixel grid for pixel art imported into a project without images; the status note. */
  pixelArtNote(hadImages, scale) {
    if (this.prefs?.get('import.pixelArt') === false) return '';
    const grid = io.applyPixelArt(this.doc, hadImages, scale);
    if (!grid) return '';
    return joinStatus('. ', statusMessage('Pixel art: the pixel grid is on ({units} unit(s) per pixel) to keep it sharp. Change it in the Project panel', { units: grid }));
  }

  /** Imports a PSD, as Import options say (clipped and hidden layers, groups). */
  async importPsd() {
    const [file] = (await this.guard(() => platform.pickImportFiles(t('Photoshop'), ['psd'], false))) ?? [];
    if (!file) return;
    try {
      const had = this.doc.images.length > 0;
      const info = {};
      const pref = (key) => this.prefs?.get(key);
      const n = await io.importPsd(file, this.doc, this.images, info, { keepClipped: pref('import.psdClipped') === 'parts', hidden: pref('import.psdHidden') !== false, groups: pref('import.psdGroups') !== false, imageFolders: pref('import.psdImageFolders') !== false });
      this.frameRequest = true;
      this.changed();
      this.commitHistory?.();
      track('editor-import-psd');
      if (info.animations && this.anim === null) this.anim = this.doc.animations.length - info.animations;
      const notes = [statusMessage('Imported {count} layers from {file}', { count: n, file: io.basename(file.name) })];
      if (info.frames?.length) notes.push(statusMessage('Frame sequences: {names}, with the timeline as an animation', { names: info.frames.join(', ') }));
      if (info.clipped) notes.push(statusMessage('Clipped layers painted in: {count}', { count: info.clipped }));
      if (info.masks) notes.push(statusMessage('Clipping masks traced: {count}', { count: info.masks }));
      if (info.clipApproximated?.length) notes.push(statusMessage('Clipped blend modes painted as the closest one: {list}', { list: info.clipApproximated.map((a) => `${a.name} (${a.mode})`).join(', ') }));
      if (info.approximated?.length) notes.push(statusMessage('Blend modes drawn as the closest a slot has: {list}', { list: () => info.approximated.map((a) => `${a.name} (${a.mode}: ${t({ normal: 'Normal', additive: 'Additive', multiply: 'Multiply', screen: 'Screen' }[a.blend])})`).join(', ') }));
      this.setStatus(joinStatus(...notes.flatMap((p, i) => (i ? ['. ', p] : [p])), this.pixelArtNote(had, info.pixelScale)));
    } catch (e) {
      this.setStatus(`PSD import failed: ${errorText(e)}`);
    }
  }

  /**
   * Re-imports a PSD the parts came from: new pixels for each layer's image, keeping the rig and
   * animations. Layers the project doesn't have come in as new parts. One undo step.
   */
  async reimportPsd() {
    const [file] = (await this.guard(() => platform.pickImportFiles(t('Photoshop'), ['psd'], false))) ?? [];
    if (!file) return;
    try {
      const info = {};
      const r = await io.reimportPsd(file, this.doc, this.images, info);
      this.frameRequest = true;
      this.changed();
      this.commitHistory?.();
      track('editor-reimport-psd');
      const parts = [statusMessage('Reimported {file}: {updated} updated, {unchanged} unchanged', { file: io.basename(file.name), updated: r.updated, unchanged: r.unchanged })];
      if (r.added.length) parts.push(statusMessage('New parts: {names}', { names: r.added.join(', ') }));
      if (r.missing.length) parts.push(statusMessage('Not in the PSD any more (kept): {names}', { names: r.missing.join(', ') }));
      // Parts from clipped layers imported before baking now also show in the layer they clip to.
      if (info.clipped) parts.push(statusMessage('Clipped layers painted in: {count}', { count: info.clipped }));
      this.setStatus(joinStatus(...parts.flatMap((p, i) => (i ? ['. ', p] : [p]))));
    } catch (e) {
      this.setStatus(joinStatus(statusMessage('PSD reimport failed'), ': ', errorText(e)));
    }
  }

  /** Removes the project's images that no part, skin or effect uses (Images list). One undo step. */
  removeUnusedImages() {
    const gone = io.removeUnusedImages(this.doc);
    if (!gone.length) return this.setStatus(statusMessage('Every image is in use'));
    this.changed();
    this.commitHistory?.();
    this.setStatus(statusMessage('Removed {count} unused image(s)', { count: gone.length }));
  }

  /** Deletes images from the Images list. Images a part still uses stay. One undo step. */
  deleteImages(names) {
    const { removed, kept } = io.deleteImages(this.doc, names);
    if (removed.length) {
      this.changed();
      this.commitHistory?.();
    }
    if (!kept.length) return this.setStatus(statusMessage('Deleted {count} image(s)', { count: removed.length }));
    const used = kept.length === 1 ? statusMessage('{name} is in use: remove its parts first', { name: kept[0] }) : statusMessage('{count} image(s) are in use: remove their parts first', { count: kept.length });
    this.setStatus(removed.length ? joinStatus(statusMessage('Deleted {count} image(s)', { count: removed.length }), '. ', used) : used);
  }

  /** Lists images under a folder of the Images list ('' takes them out). One undo step. */
  moveImagesToFolder(names, folder) {
    if (!folders.moveImages(this.doc, names, folder)) return false;
    this.#imagesEdited();
    return true;
  }

  /** Makes a folder in the Images list ("New folder", or the next free name) inside `parent`, moving
   *  `names` into it. Returns its path. One undo step. */
  newImageFolder(parent = '', names = []) {
    const path = folders.uniqueFolder(this.doc, parent, t('New folder'));
    folders.addFolder(this.doc, path);
    folders.moveImages(this.doc, names, path);
    this.#imagesEdited();
    return path;
  }

  /** Renames or moves an Images list folder. False (and nothing changes) when the name is taken. */
  renameImageFolder(from, to) {
    if (!folders.renameFolder(this.doc, from, to)) return false;
    this.#imagesEdited();
    return true;
  }

  /** Moves a folder into `parent` ('' for the top). False when it can't go there. */
  moveImageFolder(path, parent) {
    if (!folders.moveFolder(this.doc, path, parent)) return false;
    this.#imagesEdited();
    return true;
  }

  /** Removes a folder, keeping what is in it (it moves up a level). One undo step. */
  removeImageFolder(path) {
    if (!folders.removeFolder(this.doc, path)) return;
    this.#imagesEdited();
  }

  /** Deletes a folder and its images. Images a part still uses stay, in their folder. One undo step. */
  deleteImageFolder(path) {
    const { removed, kept } = folders.deleteFolder(this.doc, path, io.imagesInUse(this.doc));
    this.#imagesEdited();
    this.setStatus(kept.length
      ? joinStatus(statusMessage('Deleted {count} image(s)', { count: removed.length }), '. ', statusMessage('{count} image(s) are in use: remove their parts first', { count: kept.length }))
      : statusMessage('Deleted {count} image(s)', { count: removed.length }));
  }

  #imagesEdited() {
    this.changed();
    this.commitHistory?.();
  }

  /** Imports an Aseprite file: each layer becomes a part; its frames and tags become animations. */
  async importAseprite() {
    const [file] = (await this.guard(() => platform.pickImportFiles('Aseprite', ['aseprite', 'ase'], false))) ?? [];
    if (!file) return;
    try {
      const had = this.doc.images.length > 0;
      const info = {};
      const r = await io.importAseprite(file, selBone(this.sel) ?? 0, this.doc, this.images, info);
      this.frameRequest = true;
      if (r.animations && this.anim === null) this.anim = this.doc.animations.length - r.animations;
      this.changed();
      this.commitHistory?.();
      track('editor-import-aseprite');
      const what = r.animations
        ? statusMessage('Imported {layers} layer(s) and {count} animation(s) from {file}', { layers: r.layers, count: r.animations, file: io.basename(file.name) })
        : statusMessage('Imported {count} layers from {file}', { count: r.layers, file: io.basename(file.name) });
      const baked = r.baked.length ? joinStatus('. ', statusMessage('Blend layers baked into the layers below: {names}', { names: r.baked.join(', ') })) : '';
      const left = r.skipped.length ? joinStatus('. ', statusMessage('Left out: {what}', { what: () => r.skipped.map((x) => t(x)).join(', ') })) : '';
      this.setStatus(joinStatus(what, this.pixelArtNote(had, info.pixelScale), baked, left));
    } catch (e) {
      this.setStatus(joinStatus(statusMessage('Aseprite import failed'), ': ', errorText(e)));
    }
  }

  async reimportSvg() {
    const [file] = (await this.guard(() => platform.pickImportFiles('SVG', ['svg'], false))) ?? [];
    if (!file) return;
    try {
      this.vectorTool?.finishPen();
      const result = await io.reimportSvg(file, this.doc, this.images);
      if (!result) return this.setStatus(statusMessage('Choose the original SVG file with the same name'));
      this.vectorTool?.reset();
      this.vectorEdit = null;
      this.changed();
      this.commitHistory();
      this.setStatus(statusMessage('SVG layers updated: {updated}. Skipped: {skipped}', result));
    } catch (e) {
      showResult(this, { ok: false, title: statusMessage('SVG import failed'), detail: errorText(e) });
    }
  }

  /** Imports an SVG drawing (Inkscape, Affinity…): each layer becomes a part, placed where it was drawn. */
  async importSvg() {
    const [file] = (await this.guard(() => platform.pickImportFiles('SVG drawing', ['svg'], false))) ?? [];
    if (!file) return;
    try {
      const { svgSize } = await import('./svgimport.js');
      const root = /<svg\b[^>]*>/i.exec(new TextDecoder().decode(file.bytes))?.[0] ?? '';
      const attr = (n) => new RegExp(`\\s${n}\\s*=\\s*["']([^"']*)["']`, 'i').exec(root)?.[1] ?? null;
      const size = svgSize({ width: attr('width'), height: attr('height'), viewBox: attr('viewBox') });
      if (!size) throw new Error('the SVG has no size (width, height or viewBox)');
      // Vector art draws sharp at any size: pick how many pixels the parts get.
      const px = (k) => {
        const f = Math.min(k, io.SVG_MAX_SIDE / Math.max(size.width, size.height));
        return `${Math.round(size.width * f)}×${Math.round(size.height * f)} px`;
      };
      const big = Math.max(size.width, size.height);
      const preferred = big <= 1024 ? 2 : big <= 3000 ? 1 : 0.5;
      const scale = await askOption({
        title: t('Import {file}', { file: file.name }),
        detail: t('Each layer becomes a part, placed where you drew it. Vector art stays sharp at any size: choose how large to draw it.'),
        options: [0.5, 1, 2, 4].map((k) => ({ label: `${k * 100}% · ${px(k)}`, value: k })),
        value: preferred,
        okLabel: t('Import'),
      });
      if (!scale) return;
      const n = await io.importSvg(file, selBone(this.sel) ?? 0, this.doc, this.images, { scale });
      this.frameRequest = true;
      this.changed();
      this.commitHistory?.();
      track('editor-import-svg');
      this.setStatus(statusMessage('Imported {count} layers from {file}', { count: n, file: file.name }));
    } catch (e) {
      this.setStatus(`SVG import failed: ${errorText(e)}`);
    }
  }

  /** Film: adds sound files as audio tracks of the current animation, starting at frame 0. */
  async importAudio() {
    const anim = this.currentAnimation();
    if (!anim) return this.setStatus(statusMessage('Select an animation first: audio tracks belong to an animation'));
    const files = await this.guard(() => platform.pickImportFiles(t('Audio'), ['wav', 'mp3', 'ogg', 'm4a', 'aac', 'flac'], true));
    if (!files?.length) return;
    for (const f of files) {
      const name = io.basename(f.name);
      try {
        await addSound(name, f.bytes);
        this.doc.audio.push({ sound: name, animation: anim.name, offset: 0, volume: 1 });
      } catch (e) {
        this.setStatus(statusMessage('Cannot decode {name}: {error}', { name, error: errorText(e) }));
        return;
      }
    }
    this.setStatus(statusMessage("Added {count} audio track(s) to '{name}'", { count: files.length, name: anim.name }));
  }

  async importImages() {
    const files = (await this.guard(() => platform.pickImportFiles(t('Images'), ['png'], true))) ?? [];
    if (!files.length) return;
    try {
      const had = this.doc.images.length > 0;
      const info = {};
      const n = await io.importPngs(files, selBone(this.sel) ?? 0, this.doc, this.images, info);
      this.frameRequest = true;
      this.setStatus(joinStatus(statusMessage('Imported {count} images', { count: n }), this.pixelArtNote(had, info.pixelScale)));
    } catch (e) {
      this.setStatus(statusMessage('Image import failed: {error}', { error: errorText(e) }));
    }
  }

  /** Runs a dialog/picker, reporting failures in the status bar. */
  async guard(fn) {
    try {
      return await fn();
    } catch (e) {
      this.setStatus(statusMessage('Dialog failed: {error}', { error: errorText(e) }));
      return null;
    }
  }

  toggleMode() {
    this.discardPending('mode changed');
    if (this.mode === Mode.Setup) {
      edit.ensureAnimation(this);
      this.mode = Mode.Animate;
    } else {
      this.playing = false;
      this.mode = Mode.Setup;
    }
    this.changed();
  }

  /** Starts playing in `direction` (1 forward, -1 backward), or stops if already playing that way. */
  togglePlay(direction = 1) {
    // A boomerang turns around by itself: either play key stops it.
    const stop = this.playing && (this.playDirection === direction || (this.boomerang && this.looping));
    this.playing = !stop && this.anim !== null;
    this.playDirection = direction;
    if (this.playing) {
      this.discardPending('playback started');
      this.mode = Mode.Animate;
    }
    this.changed();
  }

  stepFrame(dir) {
    this.playing = false;
    this.discardPending('time changed');
    const dur = this.currentAnimation()?.duration ?? 0;
    this.time = Math.max(0, Math.round(this.time * FPS) + dir) / FPS;
    if (dur > 0) this.time = Math.min(this.time, dur);
    this.changed();
  }

  setTime(t) {
    this.playing = false;
    if (Math.abs(t - this.time) > 1e-9) this.discardPending('time changed');
    this.time = Math.max(0, t);
    this.changed();
  }

  /** Key times of the selected bones' timelines (all timelines when nothing is selected). */
  keyTimes() {
    const anim = this.currentAnimation();
    if (!anim) return [];
    const bones = new Set(this.selectedBones());
    const times = new Set();
    for (const tl of anim.bones) {
      if (bones.size && !bones.has(tl.bone)) continue;
      for (const [k, keys] of Object.entries(tl)) if (Array.isArray(keys)) for (const key of keys) times.add(snap(key.time));
    }
    if (!bones.size) {
      for (const tl of anim.slots) for (const keys of Object.values(tl)) if (Array.isArray(keys)) for (const key of keys) times.add(snap(key.time));
      for (const t of anim.deform) for (const key of t.keys) times.add(snap(key.time));
      for (const t of anim.ik) for (const key of t.keys) times.add(snap(key.time));
      for (const key of [...anim.drawOrder, ...anim.events]) times.add(snap(key.time));
    }
    return [...times].sort((a, b) => a - b);
  }

  /** Moves to the next (dir 1) or previous (dir -1) key. */
  stepKey(dir) {
    const now = snap(this.time);
    const times = this.keyTimes();
    const target = dir > 0 ? times.find((t) => t > now + 1e-6) : [...times].reverse().find((t) => t < now - 1e-6);
    if (target !== undefined) this.setTime(target);
  }

  jumpToEnd() {
    const anim = this.currentAnimation();
    if (anim) this.setTime(anim.lastKeyTime());
  }

  advancePlayback(dt) {
    if (!this.playing) return;
    const anim = this.currentAnimation();
    if (!anim) {
      this.playing = false;
      return;
    }
    const before = this.time;
    const step = Math.min(dt, 0.1) * (this.playSpeed || 1);
    this.physicsDelta += step;
    this.actorPhysicsDelta = (this.actorPhysicsDelta ?? 0) + step;
    // The play range (editor only) keeps playback between its start and end.
    const [lo, hi] = playBounds(anim);
    if (this.time < lo - 1e-9 || this.time > hi + 1e-9) this.time = lo;
    this.time += step * this.playDirection;
    let wrapped = false;
    if (this.time > hi || this.time < lo) {
      if (this.looping && this.boomerang && hi > lo) {
        // Boomerang: bounce off either end and play back the other way.
        while (this.time > hi || this.time < lo) {
          if (this.time > hi) {
            this.time = 2 * hi - this.time;
            this.playDirection = -1;
          } else {
            this.time = 2 * lo - this.time;
            this.playDirection = 1;
          }
        }
      } else if (this.looping && hi > lo) {
        this.time = lo + remEuclid(this.time - lo, hi - lo);
        wrapped = true;
      } else {
        this.time = Math.min(Math.max(this.time, lo), hi);
        this.playing = false;
      }
    }
    // Events crossed while playing forward are shown briefly in the viewport.
    if (this.playDirection > 0) {
      const crossed = (e) => (wrapped ? e.time > before || e.time <= this.time : e.time > before && e.time <= this.time);
      const now = performance.now();
      for (const e of anim.events) if (crossed(e)) this.firedEvents.push({ name: e.name, at: now });
      this.firedEvents = this.firedEvents.filter((f) => now - f.at < 1200).slice(-6);
    }
    // Only the time moved: the document is unchanged, so panels that do not show the time are
    // not rebuilt (rebuilding them every frame made the editor lag while playing).
    this.timeVersion++;
    if (!this.playing) this.changed();
  }

  /**
   * The editor state shared with the detached panel windows: the document plus what every window
   * must agree on. This is the single source of what crosses windows — the sync layer derives the
   * change signature and the message payload from it, so adding a field here (and reading it back in
   * applyStateSnapshot) shares it everywhere, with nothing else to wire. Status and viewport stay
   * local to each window; viewport-coupled modes (meshEdit/shapeEdit) are shared so a panel can enter
   * them on the authority, whose viewport then responds.
   */
  /**
   * Makes sure an image's pixels are available in this window, requesting them from the authority
   * the first time a detached panel needs to draw one. In the editor window every image is already
   * loaded, so this is a no-op (`onMissingImage` is null). Image pixels are deliberately not part of
   * snapshotState (they are large and rarely change), so a mirror window fetches each on demand.
   */
  ensureImage(name) {
    if (name && !this.images.contains(name)) this.onMissingImage?.(name);
  }

  snapshotState() {
    return {
      docJson: this.docJson,
      docEpoch: this.docEpoch,
      anim: this.anim,
      time: this.time,
      mode: this.mode,
      timelineView: this.timelineView,
      tweenLines: this.tweenLines,
      autoKey: this.autoKey,
      playing: this.playing,
      playSpeed: this.playSpeed,
      looping: this.looping,
      boomerang: this.boomerang,
      fps: FPS,
      language: language(),
      sel: this.sel,
      lastBone: this.lastBone,
      multi: [...this.multi],
      hoverBone: this.hoverBone,
      imageGlow: this.imageGlow,
      meshEdit: plainMeshEdit(this.meshEdit),
      shapeEdit: this.shapeEdit,
      vectorEdit: this.vectorEdit,
      vectorStyle: this.vectorTool?.style ?? this.vectorStyle,
      // Whether the Rig panel is open (the tree then leaves skins, constraints and events to it).
      rigPanel: this.rigPanel,
      // The dopesheet's armed copy (plain data), so detaching/docking the timeline carries the copy
      // and its paste preview across to whichever window now holds the dopesheet. Stamp marks real
      // changes, so the other window adopts only when it actually changed (see timeline.js).
      timelineClip: this.timelineClip,
      timelineClipStamp: this.timelineClipStamp,
    };
  }

  /**
   * Adopts a snapshot from the other window. `opts.undo` records one undo step for an adopted
   * document edit (the editor window, which owns the single history, passes it). The dopesheet key
   * selection is not here (it is addressed by index at the sync boundary); bone selection is.
   */
  applyStateSnapshot(s, opts = {}) {
    // What forces a full panel rebuild (vs. just a time-dependent redraw during playback).
    const struct = () => `${this.anim}|${this.mode}|${this.timelineView}|${this.autoKey}|${this.playing}|${JSON.stringify(this.sel)}|${[...this.multi]}|${JSON.stringify(plainMeshEdit(this.meshEdit))}|${JSON.stringify(this.shapeEdit)}|${JSON.stringify(this.vectorEdit)}|${this.rigPanel}`;
    const before = struct();
    const prevHover = this.hoverBone;
    let docChanged = false;
    if (s.docJson && s.docJson !== this.docJson) {
      docChanged = true;
      if (opts.undo) {
        this.syncJson();
        this.history.undo.push(this.docJson);
        this.history.undoLabels.push(t('Edit in another window'));
        this.trimHistory();
        this.history.redo = [];
        this.history.redoLabels = [];
      }
      const prev = this.doc;
      this.doc = Skeleton.fromObject(JSON.parse(s.docJson));
      onion.followBoneRenames(this.onion, prev, this.doc);
      // Keep our own canonical snapshot so the sync below is not mistaken for a fresh edit.
      // Like restore() (undo/redo), this does NOT touch `saved`: adopting an edit from another
      // window is a real change, so the editor (the authority) stays dirty until the user saves —
      // the title keeps its * and New/Open still warn. `saved` means "what is on disk", and only
      // new/open/save write it. Mirror windows never read dirty()/save, so their stale `saved` is
      // harmless.
      const canon = this.doc.toSnapshot();
      this.docJson = this.baseline = canon;
      this.selectedKeys.clear();
    }
    // Match the other window's frame rate so the ruler and the keys line up (changed() reads this).
    if (typeof s.fps === 'number' && this.doc.settings) this.doc.settings.fps = s.fps;
    if (typeof s.docEpoch === 'number') this.docEpoch = s.docEpoch; // a project load reached us: views reset
    // The armed copy rides the snapshot; adopt it only when its stamp moved, so a per-frame sync does
    // not clobber this window's own clipboard (timeline.js picks it up and draws its preview).
    if (typeof s.timelineClipStamp === 'number' && s.timelineClipStamp !== this.timelineClipStamp) {
      this.timelineClip = s.timelineClip ?? null;
      this.timelineClipStamp = s.timelineClipStamp;
    }
    if (s.anim !== undefined) this.anim = s.anim;
    if (typeof s.time === 'number') this.time = s.time;
    if (s.mode) this.mode = s.mode;
    if (s.timelineView) this.timelineView = s.timelineView;
    if (typeof s.tweenLines === 'boolean') this.tweenLines = s.tweenLines;
    if (typeof s.autoKey === 'boolean') this.autoKey = s.autoKey;
    if (typeof s.playing === 'boolean') this.playing = s.playing;
    if (typeof s.looping === 'boolean') this.looping = s.looping;
    if (typeof s.boomerang === 'boolean') this.boomerang = s.boomerang;
    if (typeof s.playSpeed === 'number') this.playSpeed = s.playSpeed; // the editor drives playback, so its speed must follow a panel's change
    if ('sel' in s) this.sel = s.sel;
    if ('lastBone' in s) this.lastBone = s.lastBone;
    if (s.multi) this.multi = new Set(s.multi);
    if ('hoverBone' in s) this.hoverBone = s.hoverBone;
    if ('imageGlow' in s) this.imageGlow = s.imageGlow; // shared like hoverBone; read by the viewport each frame
    if ('meshEdit' in s) this.meshEdit = s.meshEdit && { ...s.meshEdit, selection: new Set(s.meshEdit.selection) };
    if ('shapeEdit' in s) this.shapeEdit = s.shapeEdit;
    if ('vectorEdit' in s) this.vectorEdit = s.vectorEdit;
    if (s.vectorStyle && !this.vectorTool) this.vectorStyle = s.vectorStyle;
    if (typeof s.rigPanel === 'boolean') this.rigPanel = s.rigPanel;
    this.sanitize();
    // Hover is shared but must not trigger a full panel rebuild (it changes as the cursor sweeps):
    // the viewport and timeline canvases read hoverBone each frame; the tree updates its row class
    // through onHoverChange, so fire it here when an adopted snapshot moved the hover.
    if (this.hoverBone !== prevHover) this.onHoverChange?.(this.hoverBone);
    // Only the time moved (playback): bump timeVersion so heavy panels are not rebuilt every frame.
    if (docChanged || before !== struct()) this.changed();
    else this.timeVersion++;
    // This state came from the other window: mark it committed so it is not pushed straight back.
    this.committedVersion = this.version;
  }

  title() {
    const name = this.path ? io.basename(this.path) : 'untitled';
    return `Rigby2D - ${name}${this.dirty() ? ' *' : ''}`;
  }
}

/** A demo's work file (downloaded from the website by the desktop app; see demos.js). */
async function demoBlob(demo) {
  const res = await fetch(demo.url);
  if (!res.ok) throw new Error(`${demo.file}: HTTP ${res.status}`);
  return res.blob();
}
