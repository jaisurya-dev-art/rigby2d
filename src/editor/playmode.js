// SPDX-License-Identifier: MIT OR Apache-2.0
// Play mode: try the character with game controls, right in the viewport. Play (F5, Game
// workspace) runs a state machine of the document, as the State machine panel's preview does, and
// the keyboard drives its inputs (playcontrols.js). Editing is locked while it plays and nothing in
// the document changes: Esc or F5 stops. A HUD shows what each layer is in, the inputs, the events
// and the frame rate, and a card lists the controls.
//
// The character plays in place, or moves on the stage driven by its inputs (playmotion.js): the
// ground, backgrounds and a camera that follows it (playstage.js, drawn by glview.js). Its
// bounding boxes show as hitboxes and hurtboxes, a dummy stands in front of it to hit, and event
// keys pop up by the character (drawn by viewport.js from `overlay`).
//
// A gamepad drives the inputs too (Back stops, Start pauses). F6 pauses, F7 steps one frame and
// F8 slows the play down (1×, 0.5×, 0.25×); the banner has the same buttons.
//
// Every play is recorded as a debugger session: with the State machine panel open, the play stays
// there after it stops, paused, so its timeline can be scrubbed and saved like any preview.

import { PAD, PlayControls, bindingRows, bindingsFor, keyLabel, padLabel } from './playcontrols.js';
import { PlayMotion, motionFor, rootBoneOf, rootOffset, takeRootMotion } from './playmotion.js';
import { Dummy, follow, hitboxes, stageFor } from './playstage.js';
import * as machineUi from './machineui.js';
import { h } from './widgets.js';
import { iconButton, uiIcon } from './ui.js';
import { statusMessage, t } from './i18n.js';
import { has } from './workspaces.js';

/** Interface parts that stay out of reach while playing (editing is locked). */
const LOCKED = ['#menubar', '#dock-left', '#dock-right', '#dock-bottom', '#split-left', '#split-right', '#split-bottom'];
/** Seconds between HUD redraws. */
const HUD_EVERY = 0.1;
/** Events kept in the HUD. */
const EVENTS_SHOWN = 4;
/** Play speeds F8 goes through. */
const SPEEDS = [1, 0.5, 0.25];
/** Seconds of a frame step. */
const FRAME = 1 / 60;
/** Seconds an event pop-up stays. */
const POPUP_TIME = 1.2;
/** Event pop-ups shown at once. */
const POPUPS_SHOWN = 4;

const play = {
  on: false,
  /** The machine played (a name). */
  machine: null,
  /** PlayControls for it. */
  controls: null,
  /** PlayMotion: where the character is. */
  motion: null,
  /** The operations the keys ran this frame (the motion reads the jump from them). */
  frameOps: [],
  /** Input changes the motion asked for, run before the next update. */
  motionOps: [],
  /** The root motion bone (an index, -1 for none). */
  rootBone: -1,
  /** Half the character's height: the camera follows its middle. */
  middle: 0,
  /** The view before play (the camera may follow the character away). */
  view: null,
  app: null,
  hud: null,
  sinceHud: 0,
  frames: 0,
  frameTime: 0,
  fps: 0,
  /** What hideOverlays was before play. */
  overlays: false,
  /** The preview's speed before play (Play mode has its own). */
  speedBefore: 1,
  /** The gamepad's id, or null when none is connected. */
  pad: null,
  /** The character's bounding boxes this frame (playstage.hitboxes). */
  boxes: [],
  /** The dummy, or null. */
  dummy: null,
  /** Event keys popping up: { text, age, hit }. */
  popups: [],
  /** The preview's logCount already turned into pop-ups. */
  logSeen: 0,
  /** The character's height (from its setup pose). */
  height: 0,
};

/** Whether Play mode is running. */
export function playing() {
  return play.on;
}

/** The machine Play would run: the one chosen in the State machine panel, else the first. */
function machineToPlay(app) {
  const list = (app.doc.stateMachines?.machines ?? []).filter((m) => m && typeof m.name === 'string' && Array.isArray(m.layers));
  const chosen = machineUi.selectedMachine?.();
  return list.find((m) => m.name === chosen) ?? list[0] ?? null;
}

export function toggle(app) {
  if (play.on) stop(app);
  else start(app);
}

export function start(app) {
  if (play.on) return;
  const m = machineToPlay(app);
  if (!m) {
    app.setStatus(statusMessage('Play mode needs a state machine. Add one in the State machine panel.'));
    return;
  }
  const preview = machineUi.preview;
  preview.start(app.doc, m.name, app.version);
  if (!preview.sm) {
    const problems = preview.error ?? [];
    preview.stop();
    app.setStatus(statusMessage('{name} has problems to fix before it can play: {problem}', { name: m.name, problem: problems[0] ?? '' }));
    return;
  }
  if (app.playing) app.togglePlay(app.playDirection);
  app.finishPick?.(null);
  play.on = true;
  play.app = app;
  play.machine = m.name;
  play.controls = new PlayControls(m, bindingsFor(m, app.doc.playControls));
  play.motion = new PlayMotion(m, motionFor(m, app.doc.playMotion));
  play.rootBone = rootBoneOf(app.doc, play.motion.settings);
  play.view = { panX: app.view.panX, panY: app.view.panY };
  play.frameOps = [];
  play.motionOps = [];
  const ys = preview.pose.world.map((w) => w.apply([0, 0])[1]);
  play.middle = ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
  play.height = ys.length ? Math.max(...ys) - Math.min(0, ...ys) : 0;
  const stage = stageFor(app.doc.playStage);
  play.dummy = stage.dummy ? new Dummy(stage.dummyDistance, Math.max(120, play.height * 0.9), Math.max(50, play.height * 0.3)) : null;
  play.boxes = [];
  play.popups = [];
  play.logSeen = preview.logCount;
  preview.adjust = (pose, step) => {
    const motion = play.motion;
    if (!motion?.moving) return;
    const values = new Map([motion.settings.move, motion.settings.jump, motion.settings.grounded].filter(Boolean).map((n) => [n, preview.get(n)]));
    const root = motion.rooted ? takeRootMotion(app.doc, preview.sm, pose, play.rootBone) : 0;
    play.motionOps.push(...motion.update(step, values, play.frameOps, root));
    play.frameOps = [];
    rootOffset(app.doc, pose, motion.x, motion.y, motion.facing);
  };
  play.frames = 0;
  play.frameTime = 0;
  play.fps = 0;
  play.sinceHud = HUD_EVERY;
  play.overlays = app.hideOverlays;
  app.hideOverlays = true;
  play.speedBefore = preview.speed;
  preview.speed = 1;
  play.pad = null;
  document.activeElement?.blur?.();
  for (const sel of LOCKED) document.querySelector(sel)?.setAttribute('inert', '');
  document.querySelector('#app')?.classList.add('play-mode');
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onBlur);
  buildHud(app, m);
  app.setStatus(statusMessage('Playing {name}. Esc or F5 stops.', { name: m.name }));
}

export function stop(app) {
  if (!play.on) return;
  play.on = false;
  window.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('keyup', onKeyUp, true);
  window.removeEventListener('blur', onBlur);
  for (const sel of LOCKED) document.querySelector(sel)?.removeAttribute('inert');
  document.querySelector('#app')?.classList.remove('play-mode');
  play.hud?.remove();
  play.hud = null;
  app.hideOverlays = play.overlays;
  const preview = machineUi.preview;
  preview.adjust = null;
  preview.speed = play.speedBefore;
  preview.stepOnce = 0;
  // Back where it started: the character at its place (the pose without the play's movement) and the view.
  if (play.motion?.moving) {
    if (preview.pose) preview.pose.placement = null;
    if (preview.sm && preview.pose) preview.sm.apply(preview.pose);
    if (play.view) Object.assign(app.view, play.view);
  }
  // With the State machine panel on screen the play stays there, paused, for its debugger.
  const panel = document.querySelector('#machine');
  if (preview.on && panel?.offsetParent) {
    preview.paused = true;
    app.setStatus(statusMessage('Play stopped. The State machine panel has the recording.'));
  } else {
    preview.stop();
    app.setStatus(statusMessage('Play stopped'));
  }
  play.controls = null;
  play.motion = null;
  play.dummy = null;
  play.boxes = [];
  play.popups = [];
  app.changed();
}

/** Every frame (main.js), before the preview runs: the keys set the inputs. */
export function tick(app, dt) {
  if (!play.on) return;
  const preview = machineUi.preview;
  // The machine was deleted or renamed, or the document replaced: nothing left to play.
  if (!has(app, 'play') || !preview.on || preview.machine !== play.machine || !app.doc.stateMachines?.machines?.some((m) => m?.name === play.machine)) {
    stop(app);
    return;
  }
  readPad(app);
  if (!play.on) return;
  // Paused, the controls move on only with a frame step (so keys ramp as they would have).
  const seconds = preview.paused ? preview.stepOnce : Math.min(dt, 0.1) * preview.speed;
  const ops = [...play.motionOps, ...play.controls.update(seconds)];
  play.motionOps = [];
  for (const op of ops) {
    if (op[0] === 'fire') preview.fire(op[1]);
    else preview.set(op[1], op[2]);
  }
  play.frameOps.push(...ops);
  watchHits(app, seconds);
  followCamera(app, dt);
  play.frames++;
  play.frameTime += dt;
  if (play.frameTime >= 0.5) {
    play.fps = Math.round(play.frames / play.frameTime);
    play.frames = 0;
    play.frameTime = 0;
  }
  play.sinceHud += dt;
  if (play.sinceHud >= HUD_EVERY) {
    play.sinceHud = 0;
    updateHud(app);
  }
}

/**
 * The hitboxes of the pose shown, the dummy's reaction to them, and pop-ups for the events the
 * machine fired (and the hits that landed).
 */
function watchHits(app, seconds) {
  const preview = machineUi.preview;
  play.boxes = preview.pose ? hitboxes(app.doc, preview.pose) : [];
  if (play.dummy?.update(seconds, play.boxes)) play.popups.push({ text: t('Hit'), age: 0, hit: true, x: play.dummy.x, y: play.dummy.height });
  const fresh = Math.min(preview.logCount - play.logSeen, preview.log.length);
  play.logSeen = preview.logCount;
  for (const e of preview.log.slice(preview.log.length - Math.max(0, fresh))) {
    // An event is "state › name": the name pops up.
    if (e.kind === 'event') play.popups.push({ text: e.text.split(' › ').pop(), age: 0, hit: false });
  }
  for (const p of play.popups) p.age += seconds;
  play.popups = play.popups.filter((p) => p.age < POPUP_TIME).slice(-POPUPS_SHOWN);
}

/**
 * What the viewport draws over the play: the bounding boxes, the dummy and the pop-ups, or null
 * when not playing. Pop-ups without a place go above the character.
 */
export function overlay(app) {
  if (!play.on) return null;
  const stage = stageFor(app.doc.playStage);
  const motion = play.motion;
  const head = [motion?.moving ? motion.x : 0, (motion?.moving ? motion.y : 0) + play.height + 20];
  return {
    boxes: stage.hitboxes ? play.boxes : [],
    shown: stage.hitboxes,
    touching: play.dummy?.touching ?? new Set(),
    dummy: play.dummy,
    popups: play.popups.map((p) => ({ text: p.text, hit: p.hit, at: p.x !== undefined ? [p.x, p.y + 20] : head, life: p.age / POPUP_TIME })),
  };
}

/** The first gamepad connected, or null. */
function gamepad() {
  try {
    return [...(navigator.getGamepads?.() ?? [])].find((g) => g && g.connected) ?? null;
  } catch {
    return null;
  }
}

/** Feeds the gamepad to the controls; its Back button stops and Start pauses. */
function readPad(app) {
  const g = gamepad();
  const id = g?.id ?? null;
  if (id !== play.pad) {
    play.pad = id;
    if (id) app.setStatus(statusMessage('Gamepad connected: {name}', { name: id }));
    const m = app.doc.stateMachines?.machines?.find((x) => x?.name === play.machine);
    if (m) buildHud(app, m);
  }
  play.controls.setPad(g ? { buttons: g.buttons.map((b) => b.pressed), axes: [...g.axes] } : null);
  const pressed = play.controls.padPressed;
  if (pressed.has(PAD.back)) stop(app);
  else if (pressed.has(PAD.start)) togglePause(app);
}

/** Pauses or resumes the play. */
function togglePause(app) {
  const preview = machineUi.preview;
  if (preview.paused) preview.goLive();
  preview.paused = !preview.paused;
  updateTransport(app);
}

/** Runs one frame (pausing first). */
function frameStep(app) {
  const preview = machineUi.preview;
  if (!preview.paused) preview.paused = true;
  preview.goLive();
  preview.stepOnce = FRAME;
  updateTransport(app);
}

/** Sets the play speed, or the next of SPEEDS when `speed` is not given. */
function setSpeed(app, speed) {
  const preview = machineUi.preview;
  preview.speed = speed ?? SPEEDS[(SPEEDS.indexOf(preview.speed) + 1) % SPEEDS.length];
  updateTransport(app);
}

/** Keeps the moving character in view (Stage: Camera follows). */
function followCamera(app, dt) {
  const motion = play.motion;
  if (!motion?.moving || !stageFor(app.doc.playStage).follow) return;
  const center = document.querySelector('#center');
  if (!center) return;
  const v = app.view;
  const point = [v.panX + motion.x * v.zoom, v.panY - (motion.y + play.middle) * v.zoom];
  const next = follow(v, point, [center.clientWidth, center.clientHeight], dt);
  if (next.panX !== v.panX || next.panY !== v.panY) {
    v.panX = next.panX;
    v.panY = next.panY;
  }
}

function onKeyDown(e) {
  const app = play.app;
  if (!play.on || !app) return;
  if (e.key === 'Escape' || e.key === 'F5') {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) stop(app);
    return;
  }
  const own = { F6: togglePause, F7: frameStep, F8: (a) => setSpeed(a) }[e.code];
  if (own) {
    e.preventDefault();
    e.stopImmediatePropagation();
    // Holding F7 steps on, frame by frame.
    if (!e.repeat || e.code === 'F7') own(app);
    return;
  }
  // The editor's shortcuts are off while playing: only the game's keys do something.
  e.stopImmediatePropagation();
  if (play.controls.has(e.code)) {
    e.preventDefault();
    if (!e.repeat) play.controls.keyDown(e.code);
  }
}

function onKeyUp(e) {
  if (!play.on) return;
  if (play.controls.has(e.code)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    play.controls.keyUp(e.code);
  }
}

function onBlur() {
  play.controls?.releaseAll();
}

// ---- HUD ----

const kbd = (code) => h('kbd', null, keyLabel(code));

/** The keys of one input, compact: "W A S D" for a direction, the first key of each part. */
function inputKeys(input, binding) {
  const rows = bindingRows(input, binding).filter((r) => r.keys.length);
  if (!rows.length) return null;
  if (input.type === 'vector2') {
    const by = Object.fromEntries(rows.map((r) => [r.part, r.keys[0]]));
    return h('span', { class: 'play-keys' }, ...['up', 'left', 'down', 'right'].filter((p) => by[p]).map((p) => kbd(by[p])));
  }
  if (input.type === 'enum') {
    // One key per value: the keys in a row, each value in its key's tooltip.
    return h('span', { class: 'play-keys' }, ...rows.map((r) => h('kbd', { title: r.value }, keyLabel(r.keys[0]))));
  }
  if (input.type === 'number') {
    return h('span', { class: 'play-keys' }, ...rows.map((r) => kbd(r.keys[0])));
  }
  return h('span', { class: 'play-keys' }, ...rows[0].keys.map(kbd));
}

/** The gamepad buttons or stick of one input, while a gamepad is connected. */
function padKeys(p) {
  if (!play.pad || !p) return null;
  const parts = [];
  if (p.stick) parts.push(p.stick === 'right' ? t('Right stick') : t('Left stick'));
  else parts.push(...p.buttons.map(padLabel));
  return parts.length ? h('span', { class: 'play-keys play-pad' }, ...parts.map((x) => h('kbd', null, x))) : null;
}

function buildHud(app, m) {
  play.hud?.remove();
  const center = document.querySelector('#center');
  if (!center) return;
  const bindings = play.controls.bindings;
  const controls = (m.inputs ?? [])
    .map((input) => {
      const keys = inputKeys(input, bindings[input.name]);
      const pad = padKeys(play.controls.pad[input.name]);
      return keys || pad ? h('div', { class: 'play-control' }, keys, pad, h('span', { class: 'play-control-name' }, input.name)) : null;
    })
    .filter(Boolean);
  play.hud = h(
    'div',
    { class: 'play-hud', 'aria-live': 'off' },
    h(
      'div',
      { class: 'play-banner', role: 'status' },
      h('span', { class: `play-banner-icon${play.pad ? ' pad-on' : ''}`, title: play.pad ? t('Gamepad connected: {name}', { name: play.pad }) : t('Keyboard. Connect a gamepad to play with it.') }, uiIcon('gamepad-2', 'sm')),
      h('span', { class: 'play-banner-name' }, m.name),
      h('span', { class: 'play-banner-hint' }, t('Esc or F5 stops')),
      h('span', { class: 'play-transport' }),
    ),
    h('div', { class: 'play-card play-state' }, h('div', { class: 'play-card-title' }, t('State')), h('div', { class: 'play-layers' }), h('div', { class: 'play-inputs' }), h('div', { class: 'play-events' }), h('div', { class: 'play-fps' })),
    h(
      'div',
      { class: 'play-card play-controls' },
      h('div', { class: 'play-card-title' }, t('Controls')),
      controls.length ? h('div', { class: 'play-control-list' }, controls) : h('div', { class: 'play-empty' }, t('No keys yet. Set them in the State machine panel: select an input.')),
    ),
  );
  center.append(play.hud);
  updateTransport(app);
  updateHud(app);
}

/** The banner's pause, frame step and speed buttons. */
function updateTransport(app) {
  const el = play.hud?.querySelector('.play-transport');
  if (!el) return;
  const preview = machineUi.preview;
  // Redrawn only when it changed (the State machine panel can pause too), so clicks land.
  const key = `${preview.paused}|${preview.speed}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.replaceChildren(
    iconButton(preview.paused ? 'play' : 'pause', { size: 'sm', title: preview.paused ? t('Resume') : t('Pause'), shortcut: 'F6', onclick: () => togglePause(app) }),
    iconButton('step-forward', { size: 'sm', title: t('Next frame'), shortcut: 'F7', onclick: () => frameStep(app) }),
    ...SPEEDS.map((v) =>
      h(
        'button',
        {
          type: 'button',
          class: `play-speed${preview.speed === v ? ' active' : ''}`,
          'aria-pressed': preview.speed === v ? 'true' : 'false',
          title: t('Play speed. F8 goes through them.'),
          onclick: () => setSpeed(app, v),
        },
        `${v}×`,
      ),
    ),
  );
}

const fmt = (v) => {
  if (typeof v === 'boolean') return v ? t('on') : t('off');
  if (typeof v === 'number') return String(Math.round(v * 100) / 100);
  if (Array.isArray(v)) return `${fmt(v[0])}, ${fmt(v[1])}`;
  return v === null || v === undefined ? '' : String(v);
};

function updateHud(app) {
  const hud = play.hud;
  if (!hud) return;
  updateTransport(app);
  const preview = machineUi.preview;
  const layers = preview.layers().map((l) =>
    h(
      'div',
      { class: 'play-row' },
      h('span', { class: 'play-row-name' }, l.name),
      h('span', { class: 'play-row-value' }, l.transition ? `${l.transition.from} → ${l.transition.to}` : l.state ?? ''),
    ),
  );
  hud.querySelector('.play-layers').replaceChildren(...layers);
  const m = app.doc.stateMachines?.machines?.find((x) => x?.name === play.machine);
  const inputs = (m?.inputs ?? [])
    .filter((i) => i.type !== 'trigger')
    .map((i) => h('div', { class: 'play-row' }, h('span', { class: 'play-row-name' }, i.name), h('span', { class: 'play-row-value' }, fmt(preview.get(i.name)))));
  hud.querySelector('.play-inputs').replaceChildren(...inputs);
  // The preview's log starts with this play, so every event in it is from now.
  const events = preview.log.filter((e) => e.kind === 'event').slice(-EVENTS_SHOWN);
  hud.querySelector('.play-events').replaceChildren(...events.map((e) => h('div', { class: 'play-event' }, uiIcon('zap', 'sm'), h('span', null, e.text))));
  hud.querySelector('.play-fps').textContent = play.fps ? t('{fps} fps', { fps: play.fps }) : '';
}
