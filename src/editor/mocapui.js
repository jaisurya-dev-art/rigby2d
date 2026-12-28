// SPDX-License-Identifier: MIT OR Apache-2.0
// The Motion from video dialog: an actor filmed with any camera becomes an animation on this rig.
// MediaPipe Pose tracks the body in the video on this computer (videotrack.js), and core/mocap.js
// cleans the track, pins resting feet and reduces it to editable keys. This file is the UI.

import { PARTS, cleanTrack, mapParts, nearSide, solveMotion } from '../core/mocap.js';
import { track as count } from './analytics.js';
import { FPS, Mode } from './app.js';
import { canvasColor } from './canvascolors.js';
import * as io from './io.js';
import * as log from './log.js';
import * as platform from './platform.js';
import { BONES, openVideo, poseTracker, seek, trackVideo } from './videotrack.js';
import { h, select } from './widgets.js';
import { button, checkbox, dialog, fieldRow, fields, hint } from './ui.js';
import { statusMessage, t, tn } from './i18n.js';

const VIDEO_TYPES = ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv'];
const MIME = { webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg' };

/** Body parts in the order the mapping table lists them (left and right are the actor's own). */
const PART_LABELS = [
  ['hips', tn('Hips')],
  ['torso', tn('Torso')],
  ['neck', tn('Neck')],
  ['head', tn('Head')],
  ['upperarm_l', tn('Left upper arm')],
  ['forearm_l', tn('Left forearm')],
  ['hand_l', tn('Left hand')],
  ['upperarm_r', tn('Right upper arm')],
  ['forearm_r', tn('Right forearm')],
  ['hand_r', tn('Right hand')],
  ['thigh_l', tn('Left thigh')],
  ['shin_l', tn('Left shin')],
  ['foot_l', tn('Left foot')],
  ['thigh_r', tn('Right thigh')],
  ['shin_r', tn('Right shin')],
  ['foot_r', tn('Right foot')],
];

/** How closely the keys follow the video: a scale of the solver's tolerances. */
const DETAIL = [
  [2, tn('Light: fewest keys')],
  [1, tn('Balanced')],
  [0.5, tn('Close: more keys')],
];

const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;

/** Asks for a video and opens the dialog for it. */
export async function openMotionFromVideo(app) {
  const files = await app.guard(() => platform.pickImportFiles(t('Video'), VIDEO_TYPES, false));
  if (!files?.length) return;
  const file = files[0];
  const ext = file.name.split('.').pop().toLowerCase();
  let clip;
  try {
    clip = await openVideo(file.bytes, MIME[ext] ?? 'video/mp4');
  } catch (e) {
    return app.setStatus(statusMessage('Could not open {name}: {error}', { name: io.basename(file.name), error: log.errorMessage(e) }));
  }
  const { video } = clip;
  const base = io.basename(file.name).replace(/\.[^.]+$/, '') || 'mocap';
  const target = app.doc;
  const state = {
    name: uniqueName(target, base),
    start: 0,
    end: video.duration,
    fps: FPS,
    mirror: false,
    lockFeet: true,
    rootMotion: true,
    drawOrder: true,
    detail: 1,
    replace: false,
    mapping: {},
    track: null, // the raw track, for the current start, end and fps
    busy: null, // { done, total, found } while tracking
    stop: null, // AbortController while tracking
    error: '',
    time: 0,
    box: null, // { x, y, w, h } in video pixels: track only there
  };

  const { body, close, setFooter } = dialog({
    title: t('Motion from video'),
    subtitle: t('Tracks the actor in a video on this computer and keys the movement onto this rig. Film the whole body, with a still camera if you can.'),
    className: 'modal-wide mocap',
    onClose: () => {
      state.stop?.abort();
      clip.close();
    },
  });

  // The video and the tracked points over it stay in place while the settings redraw.
  const canvas = h('canvas', { class: 'mocap-overlay' });
  const scrub = h('input', { type: 'range', min: '0', max: String(video.duration), step: 'any', value: '0', 'aria-label': t('Time in the video') });
  const clock = h('span', { class: 'mocap-clock weak' }, fmt(0));
  const stage = h('div', { class: 'mocap-stage' }, h('div', { class: 'mocap-view', style: `aspect-ratio: ${video.videoWidth} / ${video.videoHeight}` }, video, canvas), h('div', { class: 'mocap-scrub' }, scrub, clock));
  const side = h('div', { class: 'mocap-side' });
  const table = h('div');
  body.append(h('div', { class: 'mocap-grid' }, stage, side), table);

  const frameAt = (time) => {
    if (!state.track) return null;
    const i = Math.round((time - state.start) * state.track.fps);
    return i >= 0 && i < state.track.frames.length ? state.track.frames[i] : null;
  };
  const paint = (frame) => {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const b = drag ?? state.box;
    if (b) {
      // Outside the box goes dark.
      ctx.fillStyle = 'black';
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.rect(0, 0, canvas.width, canvas.height);
      ctx.rect(b.x, b.y + b.h, b.w, -b.h);
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
      ctx.strokeStyle = canvasColor('--accent', 'white');
      ctx.lineWidth = Math.max(2, canvas.width / 400);
      ctx.setLineDash([ctx.lineWidth * 4, ctx.lineWidth * 3]);
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.setLineDash([]);
    }
    if (!frame) return;
    const w = Math.max(2, canvas.width / 220);
    const p = frame.image;
    const left = canvasColor('--track-left', 'deeppink');
    const right = canvasColor('--track-right', 'deepskyblue');
    const mid = canvasColor('--track-mid', 'white');
    const color = (i) => (i >= 11 && i % 2 === 1 ? left : i >= 11 ? right : mid);
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    for (const [a, b] of BONES) {
      ctx.strokeStyle = color(b);
      ctx.globalAlpha = Math.min(p[a][3], p[b][3]) < 0.35 ? 0.35 : 0.95;
      ctx.beginPath();
      ctx.moveTo(p[a][0], p[a][1]);
      ctx.lineTo(p[b][0], p[b][1]);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
      ctx.fillStyle = color(i);
      ctx.beginPath();
      ctx.arc(p[i][0], p[i][1], w * 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  const showTime = async (time) => {
    state.time = time;
    scrub.value = String(time);
    clock.textContent = fmt(time);
    await seek(video, Math.min(time, video.duration - 1e-3));
    paint(frameAt(time));
  };
  scrub.addEventListener('input', () => !state.busy && showTime(Number(scrub.value)));

  // Dragging on the video boxes the actor: only that part of the picture is tracked.
  let drag = null;
  let from = null;
  const toVideo = (e) => {
    const r = canvas.getBoundingClientRect();
    return [Math.max(0, Math.min(video.videoWidth, ((e.clientX - r.left) / r.width) * video.videoWidth)), Math.max(0, Math.min(video.videoHeight, ((e.clientY - r.top) / r.height) * video.videoHeight))];
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (state.busy || e.button !== 0) return;
    from = toVideo(e);
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointers cannot be captured: the box still follows while over the video.
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!from) return;
    const [x, y] = toVideo(e);
    drag = { x: Math.min(x, from[0]), y: Math.min(y, from[1]), w: Math.abs(x - from[0]), h: Math.abs(y - from[1]) };
    paint(frameAt(state.time));
  });
  canvas.addEventListener('pointerup', () => {
    if (!from) return;
    from = null;
    const small = !drag || drag.w < video.videoWidth / 20 || drag.h < video.videoHeight / 20;
    if (!small) {
      state.box = drag;
      forget();
    }
    drag = null;
    paint(frameAt(state.time));
    draw();
  });

  const forget = () => {
    state.track = null;
    paint(null);
  };

  const runTracking = async () => {
    state.error = '';
    state.stop = new AbortController();
    state.busy = { done: 0, total: Math.floor((state.end - state.start) * state.fps) + 1, found: 0, device: '' };
    draw();
    try {
      state.busy.device = (await poseTracker()).device;
      draw();
      const tracked = await trackVideo(video, {
        fps: state.fps,
        start: state.start,
        end: state.end,
        box: state.box,
        signal: state.stop.signal,
        onFrame: (time, frame) => {
          const done = Math.min(state.busy.total, Math.floor((time - state.start) * state.fps + 1e-6) + 1);
          if (frame) state.busy.found += done - state.busy.done;
          state.busy.done = done;
          scrub.value = String(time);
          clock.textContent = fmt(time);
          paint(frame);
          progress();
        },
      });
      if (tracked.frames.filter(Boolean).length < 2) throw new Error(t('No one was found in this part of the video.'));
      state.track = tracked;
      count('editor-mocap-track');
    } catch (e) {
      if (e.name !== 'AbortError') {
        state.error = log.errorMessage(e);
        log.exception(e, { source: 'mocap' });
      }
    } finally {
      state.busy = null;
      state.stop = null;
    }
    draw();
    showTime(state.start);
  };

  const run = () => {
    app.commitHistory(false);
    const before = target.toSnapshot();
    try {
      const clean = cleanTrack(state.track, { mirror: state.mirror });
      const { animation, report } = solveMotion(clean, target, {
        name: state.name,
        mapping: state.mapping,
        lockFeet: state.lockFeet,
        rootMotion: state.rootMotion,
        drawOrder: state.drawOrder,
        tolerance: state.detail,
        replace: state.replace,
      });
      app.anim = target.animations.indexOf(animation);
      app.mode = Mode.Animate;
      app.time = 0;
      app.changed();
      count('editor-mocap');
      log.info(`Motion from video '${animation.name}': ${report.frames} frames, ${report.keys.kept} of ${report.keys.dense} keys kept, ${Object.keys(report.mapped).length} parts mapped`, { source: 'mocap' });
      app.setStatus(statusMessage("Made '{name}' from the video: {frames} frames, {keys} keys. Undo reverts it.", { name: animation.name, frames: report.frames, keys: report.keys.kept }));
      close();
    } catch (e) {
      if (target.toSnapshot() !== before) app.restore(before);
      log.exception(e, { source: 'mocap' });
      state.error = log.errorMessage(e);
      draw();
    }
  };

  const bar = h('div', { class: 'progress' }, h('div', { class: 'bar' }));
  const note = h('div', { class: 'small weak' });
  const progress = () => {
    const b = state.busy;
    if (!b) return;
    bar.firstChild.style.width = `${(100 * b.done) / b.total}%`;
    note.textContent = b.device
      ? t('Tracking frame {done} of {total} ({device}). The actor was found in {found}.', { done: b.done, total: b.total, device: b.device, found: b.found })
      : t('Loading the pose tracker…');
  };

  const draw = () => {
    const busy = !!state.busy;
    const num = (value, onChange, { step = '0.01', min = '0', max, title = t('Seconds') } = {}) =>
      h('input', {
        type: 'number',
        class: 'frame-input',
        step,
        min,
        max,
        value: String(+value.toFixed(2)),
        title,
        disabled: busy,
        onchange: (e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(v);
          draw();
        },
      });
    const clash = target.animations.some((a) => a.name === state.name);
    const found = state.track ? state.track.frames.filter(Boolean).length : 0;
    const parts = [
      fields(
        ...fieldRow(t('Animation'), h('input', { type: 'text', value: state.name, disabled: busy, oninput: (e) => ((state.name = e.target.value.trim()), drawFooter()) })),
        ...fieldRow(
          t('Part of the video'),
          h(
            'div',
            { class: 'mocap-range' },
            num(state.start, (v) => ((state.start = Math.max(0, Math.min(v, state.end - 0.1))), forget()), { max: String(video.duration) }),
            h('span', { class: 'weak' }, t('to')),
            num(state.end, (v) => ((state.end = Math.min(video.duration, Math.max(v, state.start + 0.1))), forget()), { max: String(video.duration) }),
          ),
        ),
        ...fieldRow('', h('div', { class: 'mocap-range' }, button(t('From here'), { size: 'sm', disabled: busy, onclick: () => ((state.start = Math.min(state.time, state.end - 0.1)), forget(), draw()) }), button(t('To here'), { size: 'sm', disabled: busy, onclick: () => ((state.end = Math.max(state.time, state.start + 0.1)), forget(), draw()) }))),
        ...fieldRow(t('Frames per second'), num(state.fps, (v) => ((state.fps = Math.max(1, Math.min(120, Math.round(v)))), forget()), { step: '1', min: '1', max: '120', title: t('Frames per second') })),
        ...fieldRow(t('Key detail'), select(DETAIL.map(([v, l]) => [v, t(l)]), state.detail, (v) => (state.detail = v), { disabled: busy })),
      ),
      h(
        'div',
        { class: 'checks' },
        checkbox(t('Pin resting feet to the ground'), state.lockFeet, (on) => (state.lockFeet = on), { disabled: busy }),
        checkbox(t('Move the hips (root motion)'), state.rootMotion, (on) => (state.rootMotion = on), { disabled: busy }),
        checkbox(t('Key draw order when arms pass in front'), state.drawOrder, (on) => (state.drawOrder = on), { disabled: busy }),
        checkbox(t('Mirror (the actor moves the other way)'), state.mirror, (on) => (state.mirror = on), { disabled: busy }),
        clash ? checkbox(t('Replace {name}', { name: state.name }), state.replace, (on) => ((state.replace = on), drawFooter()), { disabled: busy }) : null,
      ),
      busy ? h('div', { class: 'mocap-busy' }, bar, note) : null,
      !busy && state.track ? hint(t('Tracked {frames} frames. The actor was found in {found}. Scrub the video to check the points.', { frames: state.track.frames.length, found })) : null,
      !busy && !state.track ? hint(t('Several people in the picture? Drag on the video to box the actor. Nothing is uploaded: the tracking runs on this computer.')) : null,
      !busy && state.box ? h('div', { class: 'mocap-range' }, button(t('Track the whole picture'), { size: 'sm', onclick: () => ((state.box = null), forget(), draw()) })) : null,
      state.error ? h('div', { class: 'lipsync-error' }, state.error) : null,
    ];
    side.replaceChildren(...parts.filter(Boolean));
    if (busy) progress();
    drawTable();
    drawFooter();
  };

  const drawTable = () => {
    const near = state.track ? nearSide(cleanTrack(state.track, { mirror: state.mirror })) : 'l';
    let auto = {};
    try {
      auto = mapParts(target, state.mapping, near);
    } catch {
      auto = {};
    }
    const options = [['', t('(none)')], ...target.bones.map((b) => [b.name, b.name])];
    const driven = new Set(PARTS.map((p) => p.part).concat('hips'));
    const rows = PART_LABELS.filter(([part]) => driven.has(part)).map(([part, label]) => {
      const set = state.mapping[part];
      const bone = set === null ? '' : set ?? (auto[part] !== undefined ? target.bones[auto[part]].name : '');
      return h(
        'tr',
        null,
        h('td', null, t(label)),
        h(
          'td',
          null,
          select(options, bone, (v) => {
            state.mapping[part] = v || null;
            drawTable();
          }, { disabled: !!state.busy }),
        ),
        h('td', { class: 'weak' }, set !== undefined ? t('chosen') : bone ? t('by name') : part === 'hips' ? t('the root bone') : t('not keyed')),
      );
    });
    table.replaceChildren(
      h('details', { class: 'mocap-parts' }, h('summary', null, t('Body parts and bones')), h('div', { class: 'autorig-table' }, h('table', null, h('thead', null, h('tr', null, h('th', null, t('Body part')), h('th', null, t('Bone')), h('th', null, t('Matched')))), h('tbody', null, rows)))),
    );
  };

  const drawFooter = () => {
    const clash = target.animations.some((a) => a.name === state.name);
    if (state.busy) return setFooter([button(t('Stop'), { onclick: () => state.stop?.abort() })]);
    setFooter([
      button(t('Cancel'), { onclick: () => close() }),
      button(state.track ? t('Track again') : t('Track'), { kind: state.track ? 'secondary' : 'primary', onclick: runTracking }),
      state.track ? button(t('Make animation'), { kind: 'primary', disabled: !state.name || (clash && !state.replace), onclick: run }) : null,
    ]);
  };

  draw();
  showTime(0);
}

/** `base`, or `base 2`, `base 3`… if the rig already has an animation by that name. */
function uniqueName(doc, base) {
  const taken = new Set(doc.animations.map((a) => a.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}
