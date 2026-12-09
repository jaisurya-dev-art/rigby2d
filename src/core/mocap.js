// SPDX-License-Identifier: MIT OR Apache-2.0
// Video to skeleton: turns body points tracked in a video (MediaPipe Pose's 33 points, one set per
// frame) into keys on any rig. The tracking is cleaned (gaps filled, zero-lag smoothing), feet are
// found where they rest on the ground, bones are solved by angle so the rig keeps its own
// proportions, planted feet are pinned with two-bone IK, and the dense result is reduced to a few
// curved keys an animator can still edit. No DOM and no dependencies: runs wherever the core runs.

import { Animation, makeKey } from './animation.js';
import { ease } from './curve.js';
import { Pose } from './pose.js';
import { classify, words } from './bodyparts.js';

/** MediaPipe Pose point indices (left and right are the actor's own). */
export const POINTS = {
  nose: 0, earL: 7, earR: 8,
  shoulderL: 11, shoulderR: 12, elbowL: 13, elbowR: 14, wristL: 15, wristR: 16,
  pinkyL: 17, pinkyR: 18, indexL: 19, indexR: 20,
  hipL: 23, hipR: 24, kneeL: 25, kneeR: 26, ankleL: 27, ankleR: 28,
  heelL: 29, heelR: 30, toeL: 31, toeR: 32,
};
const COUNT = 33;
const P = POINTS;

/**
 * Body parts the solver drives. `mode` 'direction' makes the bone point the way the actor's limb
 * points (limbs and torso: their bones run along the limb in every rig); 'delta' turns the bone by
 * as much as the actor's part turned since the rest frame (feet, neck and head, whose bones point
 * any which way). Points are indices, or pairs of indices meaning their midpoint.
 */
export const PARTS = [
  { part: 'torso', from: [P.hipL, P.hipR], to: [P.shoulderL, P.shoulderR], mode: 'direction' },
  { part: 'neck', from: [P.shoulderL, P.shoulderR], to: [P.earL, P.earR], mode: 'delta' },
  { part: 'head', from: [P.earL, P.earR], to: P.nose, mode: 'delta' },
  ...['L', 'R'].flatMap((s) => {
    const side = s.toLowerCase();
    return [
      { part: `upperarm_${side}`, from: P[`shoulder${s}`], to: P[`elbow${s}`], mode: 'direction' },
      { part: `forearm_${side}`, from: P[`elbow${s}`], to: P[`wrist${s}`], mode: 'direction' },
      { part: `hand_${side}`, from: P[`wrist${s}`], to: [P[`index${s}`], P[`pinky${s}`]], mode: 'direction' },
      { part: `thigh_${side}`, from: P[`hip${s}`], to: P[`knee${s}`], mode: 'direction' },
      { part: `shin_${side}`, from: P[`knee${s}`], to: P[`ankle${s}`], mode: 'direction' },
      { part: `foot_${side}`, from: P[`heel${s}`], to: P[`toe${s}`], mode: 'delta' },
    ];
  }),
];
const PART_NAMES = ['hips', ...PARTS.map((p) => p.part)];

// ---- cleaning --------------------------------------------------------------------------------

/**
 * Cleans a track `{ width, height, fps, frames: [{ image: [[x, y, z, visibility] x 33] } | null] }`
 * (pixels, y down). Points under `minVisibility` and missing frames are filled from their
 * neighbours; then each coordinate is smoothed with a One Euro filter run forwards and backwards
 * (no lag, which only an offline filter can give). `mirror` flips the video left to right.
 * Returns { fps, frames: [[[x, y] x 33]] } in pixels with y up, `depth` [[z x 33]] in pixels
 * (smaller is nearer the camera; 0 is about the hips) and `size`, the actor's height in pixels.
 */
export function cleanTrack(track, options = {}) {
  const { minVisibility = 0.35, minCutoff = 1.2, beta = 0.6, spike = 0.12, mirror = false, fixSwaps = true } = options;
  if (fixSwaps) track = { ...track, frames: unswap(track.frames).frames };
  const fps = track.fps || 30;
  const n = track.frames.length;
  if (!n) throw new Error('The track has no frames');
  const xs = [];
  const ys = [];
  const zs = [];
  const oks = [];
  for (let j = 0; j < COUNT; j++) {
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    const z = new Float64Array(n);
    const ok = new Uint8Array(n);
    const vis = [];
    for (let f = 0; f < n; f++) {
      const p = track.frames[f]?.image?.[j];
      if (!p) continue;
      x[f] = mirror ? track.width - p[0] : p[0];
      y[f] = track.height - p[1];
      z[f] = p[2] ?? 0;
      ok[f] = 1;
      vis[f] = p[3] ?? 1;
    }
    // Visibility is relative: a limb hidden behind the body in a side view is low all the time but
    // still well placed. Only a dip well below the point's own usual visibility is a gap.
    const usual = median(vis.filter((v, f) => ok[f]));
    const cut = Math.min(minVisibility, usual * 0.5);
    for (let f = 0; f < n; f++) if (ok[f] && vis[f] < cut) ok[f] = 0;
    oks.push(ok);
    xs.push(x);
    ys.push(y);
    zs.push(z);
  }
  // The filter works in body heights per second, so the settings suit any video size.
  const size = bodySize(xs, ys, oks) || track.height || 1;
  for (let j = 0; j < COUNT; j++) {
    // Spikes: a point far from the median of its neighbours for a frame or two is a tracking slip.
    const ok = oks[j];
    for (let f = 0; f < n; f++) {
      if (!ok[f]) continue;
      const win = [];
      for (let g = Math.max(0, f - 3); g <= Math.min(n - 1, f + 3); g++) if (ok[g]) win.push(g);
      const mx = median(win.map((g) => xs[j][g]));
      const my = median(win.map((g) => ys[j][g]));
      if (Math.hypot(xs[j][f] - mx, ys[j][f] - my) > spike * size) ok[f] = 0;
    }
    // A point never seen clearly is still better than nothing: take whatever was tracked.
    if (!ok.some(Boolean)) track.frames.forEach((fr, f) => (ok[f] = fr?.image?.[j] ? 1 : 0));
    fillGaps(xs[j], ok);
    fillGaps(ys[j], ok);
    fillGaps(zs[j], ok);
  }
  // Depth comes as a fraction of the picture's width: make it pixels like x and y.
  const zScale = track.width || 1;
  for (let j = 0; j < COUNT; j++) for (let f = 0; f < n; f++) zs[j][f] *= zScale;
  for (let j = 0; j < COUNT; j++) {
    for (const ch of [xs[j], ys[j], zs[j]]) {
      for (let f = 0; f < n; f++) ch[f] /= size;
      zeroLag(ch, fps, minCutoff, beta);
      for (let f = 0; f < n; f++) ch[f] *= size;
    }
  }
  const frames = [];
  const depth = [];
  for (let f = 0; f < n; f++) {
    frames.push(xs.map((x, j) => [x[f], ys[j][f]]));
    depth.push(zs.map((z) => z[f]));
  }
  return { fps, frames, depth, size, worldDepth: worldDepth(track, fps) };
}

/** Left and right point pairs, by body region: the tracker can swap one region and not another. */
const SWAP_GROUPS = [
  [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10]],
  [[11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22]],
  [[23, 24], [25, 26], [27, 28], [29, 30], [31, 32]],
];

/**
 * Undoes left/right swaps. A tracker can't always tell a body's front from its back (a faceless
 * figure, a dancer turning), so it may label the left limbs as right for a while. Most reference
 * clips face one way, so the way the shoulders (and hips) are ordered across the picture in most
 * frames is taken as the truth; a frame where they are clearly the other way round has that
 * region's labels swapped back. Frames seen from the side, where shoulders overlap, are left alone.
 * Returns { frames, swapped } (frames copied where changed; swapped counts corrected regions).
 */
export function unswap(frames, { margin = 0.08 } = {}) {
  const out = frames.slice();
  let swapped = 0;
  const groups = [
    { anchor: [11, 12], pairs: [...SWAP_GROUPS[0], ...SWAP_GROUPS[1]] },
    { anchor: [23, 24], pairs: SWAP_GROUPS[2] },
  ];
  const sizes = frames.filter((fr) => fr?.image).map((fr) => Math.hypot(fr.image[11][0] - fr.image[27][0], fr.image[11][1] - fr.image[27][1]));
  const size = median(sizes) || 1;
  for (const { anchor, pairs } of groups) {
    const dx = (fr) => fr.image[anchor[0]][0] - fr.image[anchor[1]][0];
    const dominant = Math.sign(frames.reduce((sum, fr) => sum + (fr?.image ? dx(fr) : 0), 0));
    if (!dominant) continue;
    out.forEach((fr, f) => {
      if (!fr?.image) return;
      const d = dx(fr);
      if (Math.sign(d) === dominant || Math.abs(d) < margin * size) return;
      const image = fr.image.slice();
      for (const [a, b] of pairs) [image[a], image[b]] = [fr.image[b], fr.image[a]];
      let world = fr.world;
      if (world) {
        world = world.slice();
        for (const [a, b] of pairs) [world[a], world[b]] = [fr.world[b], fr.world[a]];
      }
      out[f] = { ...fr, image, ...(world ? { world } : {}) };
      swapped++;
    });
  }
  return { frames: out, swapped };
}

/** Fills samples where `ok` is 0 by linear interpolation, holding the nearest value at the ends. */
function fillGaps(v, ok) {
  const n = v.length;
  let prev = -1;
  for (let f = 0; f <= n; f++) {
    if (f < n && !ok[f]) continue;
    if (f - prev > 1) {
      for (let g = prev + 1; g < f; g++) {
        if (prev < 0 && f >= n) v[g] = 0;
        else if (prev < 0) v[g] = v[f];
        else if (f >= n) v[g] = v[prev];
        else v[g] = v[prev] + ((v[f] - v[prev]) * (g - prev)) / (f - prev);
      }
    }
    prev = f;
  }
}

/**
 * Depth from the tracker's 3D pose (MediaPipe's world points, in meters about the hips), in torso
 * lengths, smoothed; steadier than the per-picture depth. null when the track has none.
 */
function worldDepth(track, fps) {
  const frames = track.frames;
  if (!frames.some((fr) => fr?.world)) return null;
  const n = frames.length;
  const torso = median(frames.filter((fr) => fr?.world).map(({ world: w }) => {
    const mid = (a, b) => [0, 1, 2].map((k) => (w[a][k] + w[b][k]) / 2);
    const s = mid(11, 12);
    const h = mid(23, 24);
    return Math.hypot(s[0] - h[0], s[1] - h[1], s[2] - h[2]);
  })) || 0.5;
  const out = Array.from({ length: n }, () => new Array(COUNT).fill(0));
  for (let j = 0; j < COUNT; j++) {
    const z = new Float64Array(n);
    const ok = new Uint8Array(n);
    frames.forEach((fr, f) => {
      if (fr?.world?.[j]) [z[f], ok[f]] = [fr.world[j][2] / torso, 1];
    });
    fillGaps(z, ok);
    zeroLag(z, fps, 1, 0.3);
    for (let f = 0; f < n; f++) out[f][j] = z[f];
  }
  return out;
}

/** Median shoulder-to-ankle height over frames where those points are seen: the actor's size. */
function bodySize(xs, ys, oks) {
  const n = xs[0].length;
  const h = [];
  for (let f = 0; f < n; f++) {
    if (![P.shoulderL, P.shoulderR, P.ankleL, P.ankleR].every((j) => oks[j][f])) continue;
    const sy = (ys[P.shoulderL][f] + ys[P.shoulderR][f]) / 2;
    const sx = (xs[P.shoulderL][f] + xs[P.shoulderR][f]) / 2;
    const ay = (ys[P.ankleL][f] + ys[P.ankleR][f]) / 2;
    const ax = (xs[P.ankleL][f] + xs[P.ankleR][f]) / 2;
    h.push(Math.hypot(sx - ax, sy - ay));
  }
  return median(h);
}

function oneEuro(v, fps, minCutoff, beta, dCutoff = 1) {
  const alpha = (cutoff) => {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau * fps);
  };
  const out = new Float64Array(v.length);
  let prev = v[0];
  let dPrev = 0;
  out[0] = prev;
  for (let i = 1; i < v.length; i++) {
    const d = (v[i] - prev) * fps;
    const ad = alpha(dCutoff);
    dPrev = dPrev + ad * (d - dPrev);
    const a = alpha(minCutoff + beta * Math.abs(dPrev));
    prev = prev + a * (v[i] - prev);
    out[i] = prev;
  }
  return out;
}

/** One Euro forwards and backwards, averaged: the lags cancel. */
function zeroLag(v, fps, minCutoff, beta) {
  const fwd = oneEuro(v, fps, minCutoff, beta);
  const back = oneEuro(Float64Array.from(v).reverse(), fps, minCutoff, beta).reverse();
  for (let i = 0; i < v.length; i++) v[i] = (fwd[i] + back[i]) / 2;
}

function median(list) {
  const s = Array.from(list).filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

// ---- reading the clean track -----------------------------------------------------------------

const at = (pts, ref) => (Array.isArray(ref) ? [(pts[ref[0]][0] + pts[ref[1]][0]) / 2, (pts[ref[0]][1] + pts[ref[1]][1]) / 2] : pts[ref]);
const angleOf = (a, b) => (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

/** Which way the actor faces in frame `f`: 1 to the right, -1 to the left, 0 toward the camera. */
export function facing(clean, f = 0) {
  const pts = clean.frames[f];
  const ears = at(pts, [P.earL, P.earR]);
  const dx = pts[P.nose][0] - ears[0];
  const span = Math.abs(pts[P.shoulderL][0] - pts[P.shoulderR][0]);
  if (Math.abs(dx) < span * 0.25) return 0;
  return dx > 0 ? 1 : -1;
}

/**
 * The frame where the actor stands most upright with straight legs: the reference for 'delta'
 * parts and root motion.
 */
export function restFrame(clean) {
  let best = 0;
  let score = -Infinity;
  clean.frames.forEach((pts, f) => {
    const hips = at(pts, [P.hipL, P.hipR]);
    const shoulders = at(pts, [P.shoulderL, P.shoulderR]);
    const ankles = at(pts, [P.ankleL, P.ankleR]);
    const upright = Math.abs(wrap(angleOf(hips, shoulders) - 90));
    const legs = Math.hypot(hips[0] - ankles[0], hips[1] - ankles[1]) / (legLength(pts) || 1);
    const s = legs * 100 - upright;
    if (s > score) [score, best] = [s, f];
  });
  return best;
}

function legLength(pts) {
  const one = (s) => {
    const h = pts[P[`hip${s}`]];
    const k = pts[P[`knee${s}`]];
    const a = pts[P[`ankle${s}`]];
    return Math.hypot(h[0] - k[0], h[1] - k[1]) + Math.hypot(k[0] - a[0], k[1] - a[1]);
  };
  return Math.max(one('L'), one('R'));
}

/**
 * Frames where each foot rests on the ground: { l: bool[], r: bool[], ground: { l, r } }. A foot
 * rests when its lowest point is near its ground line (the lowest that foot gets: in a side view
 * the far foot sits higher in the picture) and it barely moves; short flickers are dropped so a
 * contact is at least `minFrames` long.
 */
export function footContacts(clean, options = {}) {
  const { height = 0.06, speed = 0.9, minFrames = 3 } = options;
  const n = clean.frames.length;
  const leg = median(clean.frames.map(legLength)) || 1;
  const low = (pts, s) => Math.min(pts[P[`heel${s}`]][1], pts[P[`toe${s}`]][1]);
  const out = { ground: {}, l: [], r: [] };
  for (const s of ['L', 'R']) {
    const lows = clean.frames.map((pts) => low(pts, s)).sort((a, b) => a - b);
    const ground = lows[Math.floor(lows.length * 0.05)];
    out.ground[s.toLowerCase()] = ground;
    const flags = [];
    for (let f = 0; f < n; f++) {
      const pts = clean.frames[f];
      const prev = clean.frames[Math.max(0, f - 1)];
      const next = clean.frames[Math.min(n - 1, f + 1)];
      const foot = (q) => at(q, [P[`heel${s}`], P[`toe${s}`]]);
      const v = (Math.hypot(foot(next)[0] - foot(prev)[0], foot(next)[1] - foot(prev)[1]) * clean.fps) / Math.max(1, Math.min(n - 1, f + 1) - Math.max(0, f - 1));
      flags.push(low(pts, s) - ground < height * leg && v < speed * leg);
    }
    // Drop contacts shorter than minFrames.
    for (let f = 0; f < n; ) {
      if (!flags[f]) {
        f++;
        continue;
      }
      let e = f;
      while (e < n && flags[e]) e++;
      if (e - f < minFrames) for (let g = f; g < e; g++) flags[g] = false;
      f = e;
    }
    out[s.toLowerCase()] = flags;
  }
  return out;
}

// ---- mapping to the rig ----------------------------------------------------------------------

/**
 * Finds the target bone for each body part from the rig's bone names ('UpperArm_L', 'thigh.r'...).
 * `mapping` ({ part: boneName | null }) overrides. Rigs drawn from the side often name sides front
 * and rear; `near` ('l' or 'r') says which of the actor's sides faces the camera, which becomes
 * 'front'. Returns { part: boneIndex }.
 */
export function mapParts(target, mapping = {}, near = 'l') {
  const out = {};
  const used = new Set();
  for (const [part, name] of Object.entries(mapping)) {
    if (name === null) continue;
    const i = target.boneIndex(name);
    if (i === null) throw new Error(`Mapping: the rig has no bone '${name}'`);
    out[part] = i;
    used.add(i);
  }
  const far = near === 'l' ? 'r' : 'l';
  const roleOf = { upperarm: 'upperarm', forearm: 'forearm', hand: 'hand', thigh: 'thigh', shin: 'shin', foot: 'foot', neck: 'neck', head: 'head', torso: 'torso', pelvis: 'hips' };
  const depth = (i) => {
    let d = 0;
    for (let p = target.bones[i].parent; p !== null; p = target.bones[p].parent) d++;
    return d;
  };
  const best = {};
  target.bones.forEach((b, i) => {
    if (used.has(i)) return;
    const w = words(b.name);
    // IK targets and other control bones only carry the limb, they are not the limb.
    if (w.some((t) => CONTROL.has(t))) return;
    const c = classify(b.name);
    if (!c || !roleOf[c.role]) return;
    let side = c.side;
    if (!side) {
      if (w.some((t) => t === 'front' || t === 'near')) side = near;
      else if (w.some((t) => t === 'rear' || t === 'back' || t === 'far')) side = far;
    }
    const part = ['upperarm', 'forearm', 'hand', 'thigh', 'shin', 'foot'].includes(c.role) ? (side ? `${c.role}_${side}` : null) : roleOf[c.role];
    if (!part || part in out || mapping[part] === null) return;
    // Prefer bones with a length (a "shoulder" pivot is not the upper arm), then the one nearest
    // the root (torso over torso2, foot over foot-tip).
    const score = (b.length > 0 ? 1000 : 0) - depth(i) - (/\d/.test(b.name) ? 0.5 : 0);
    if (!best[part] || score > best[part].score) best[part] = { bone: i, score };
  });
  for (const [part, { bone }] of Object.entries(best)) out[part] = bone;
  return out;
}

const CONTROL = new Set(['ik', 'target', 'ctrl', 'control', 'goal', 'handle', 'pole', 'tip', 'end']);

// ---- solving ---------------------------------------------------------------------------------

/**
 * Makes animation `name` on `target` from a clean track. Options:
 * - mapping: { part: boneName | null }, see mapParts and PARTS (plus 'hips' for root motion);
 * - rest: the actor's rest frame (default: restFrame);
 * - view: 'side' or 'front' (default: from which way the actor faces in the rest frame). Facing
 *   the camera, the nose and toes point into the picture, so the head tilts by the line between the
 *   ears and the feet stay level;
 * - near: the actor's side facing the camera ('l' or 'r'; default from tracked depth);
 * - scale: rig units per video pixel (default: the rig's leg length over the actor's);
 * - lockFeet: pin resting feet with two-bone IK (default true). The pin is soft: within `slide`
 *   (a fraction of the rig's leg, default 0.12) the foot holds still, which removes tracking jitter;
 *   a foot that really slides (a dance pivot) drags its pin along;
 * - rootMotion: move the hips (default true);
 * - tolerance: { rotate (degrees, the most any bone may be off), translate (rig units), reach (rig
 *   units: the most the tip of any chain, a foot or a hand, may move) } for key reduction; a long
 *   leg gets a finer angle than a hand so feet stay planted. A number scales the defaults (2: half
 *   the keys, looser; 0.5: closer to the video). null keeps every frame;
 * - drawOrder: false to leave layering alone (default: key it from depth, see depthDrawOrder);
 * - replace: overwrite an animation with the same name.
 * Rig IK constraints that drive mapped bones get a mix 0 key, so the captured keys show.
 * Returns { animation, report }.
 */
export function solveMotion(clean, target, options = {}) {
  const name = options.name ?? 'mocap';
  const existing = target.animations.findIndex((a) => a.name === name);
  if (existing >= 0 && !options.replace) throw new Error(`The rig already has an animation '${name}' (pass replace to overwrite it)`);
  const n = clean.frames.length;
  const fps = clean.fps;
  const rest = options.rest ?? restFrame(clean);
  const near = options.near ?? nearSide(clean);
  const parts = mapParts(target, options.mapping ?? {}, near);
  if (options.mapping?.hips === undefined && parts.hips === undefined) {
    const root = target.bones.findIndex((b) => b.parent === null);
    const hips = target.bones.findIndex((b) => classify(b.name)?.role === 'pelvis' || /^(hip|hips|pelvis)$/i.test(b.name));
    parts.hips = hips >= 0 ? hips : root;
  }
  const lockFeet = options.lockFeet ?? true;
  const slide = options.slide ?? 0.12;
  const view = options.view ?? (facing(clean, rest) === 0 ? 'front' : 'side');
  const rootMotion = options.rootMotion ?? true;

  const setup = new Pose(target);
  const worldLen = (i) => {
    const w = setup.world[i];
    const a = w.apply([0, 0]);
    const b = w.apply([target.bones[i].length, 0]);
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  };
  const actorLeg = median(clean.frames.map(legLength));
  const rigLeg = ['l', 'r']
    .map((s) => (parts[`thigh_${s}`] !== undefined && parts[`shin_${s}`] !== undefined ? worldLen(parts[`thigh_${s}`]) + worldLen(parts[`shin_${s}`]) : 0))
    .reduce((a, b) => Math.max(a, b), 0);
  const scale = options.scale ?? (rigLeg > 0 && actorLeg > 0 ? rigLeg / actorLeg : 1);

  const driven = new Map(); // bone -> part definition
  for (const def of PARTS) if (parts[def.part] !== undefined) driven.set(parts[def.part], def);
  const contacts = lockFeet ? footContacts(clean, options.contacts) : null;
  const restPts = clean.frames[rest];
  // Facing the camera, a part seen end-on gets another line to turn by (or none: it stays level).
  const line = (def) => {
    if (view !== 'front') return def;
    // The line between the ears flips when the head turns: tilt with the neck line instead.
    if (def.part === 'head') return { ...def, from: [P.shoulderL, P.shoulderR], to: [P.earL, P.earR] };
    if (def.part.startsWith('foot_')) return null;
    return def;
  };
  const restAngle = new Map(PARTS.map((d) => [d.part, line(d) ? angleOf(at(restPts, line(d).from), at(restPts, line(d).to)) : 0]));
  const hipsPath = rootPath(clean, contacts ?? footContacts(clean, options.contacts), rest);

  // Dense values per bone and channel, one per frame.
  const rot = new Map();
  const pos = new Map();
  const locks = { l: null, r: null };
  const ankles = new Map();
  // Which way each knee bends (twoBone's side), kept while a leg is almost straight and its own
  // bend says little.
  const bends = { l: 0, r: 0 };
  const pose = new Pose(target);
  for (let f = 0; f < n; f++) {
    const pts = clean.frames[f];
    pose.reset(target);
    for (let i = 0; i < target.bones.length; i++) pose.applied[i] = { ...pose.local[i] };
    // Desired world directions, with planted feet pinned by bending thigh and shin.
    const wantDir = new Map();
    for (const [bone, def] of driven) {
      if (def.mode !== 'direction') continue;
      wantDir.set(bone, angleOf(at(pts, def.from), at(pts, def.to)));
    }
    for (let i = 0; i < target.bones.length; i++) {
      const parent = target.bones[i].parent;
      const pw = parent === null ? null : pose.world[parent];
      if (i === parts.hips && rootMotion) {
        const sw = setup.world[i].apply([0, 0]);
        const want = [sw[0] + hipsPath[f][0] * scale, sw[1] + hipsPath[f][1] * scale];
        // A rig standing with softer knees than the actor can't always reach a pinned foot: lower
        // the hips just enough that every planted leg reaches (the pelvis drop of game foot IK).
        if (contacts) {
          let drop = 0;
          for (const s of ['l', 'r']) {
            const th = parts[`thigh_${s}`];
            const sh = parts[`shin_${s}`];
            if (!locks[s] || !contacts[s][f] || th === undefined || sh === undefined) continue;
            const t0 = setup.world[th].apply([0, 0]);
            const top = [want[0] + t0[0] - sw[0], want[1] + t0[1] - sw[1]];
            const r = 0.995 * (worldLen(th) + worldLen(sh));
            const dx = locks[s][0] - top[0];
            if (Math.abs(dx) >= r) continue;
            const highest = locks[s][1] + Math.sqrt(r * r - dx * dx);
            drop = Math.max(drop, top[1] - highest);
          }
          want[1] -= drop;
        }
        const local = pw ? pw.inverse().apply(want) : want;
        pose.applied[i].x = local[0];
        pose.applied[i].y = local[1];
        series(pos, i, n)[f] = [local[0] - pose.local[i].x, local[1] - pose.local[i].y];
      }
      const def = driven.get(i);
      if (def) {
        let world;
        if (def.mode === 'direction') world = wantDir.get(i);
        else {
          const l = line(def);
          // Turns past 75 degrees from rest are tracking flips, not poses.
          const turn = l ? wrap(angleOf(at(pts, l.from), at(pts, l.to)) - restAngle.get(def.part)) : 0;
          world = setup.world[i].rotation() + Math.max(-75, Math.min(75, turn));
        }
        // Planted foot: solve thigh and shin together when the thigh comes up.
        const side = def.part.endsWith('_l') ? 'l' : 'r';
        if (contacts && def.part === `thigh_${side}` && parts[`shin_${side}`] !== undefined) {
          const shin = parts[`shin_${side}`];
          if (contacts[side][f]) {
            const hip = (pw ? pw.apply([pose.applied[i].x, pose.applied[i].y]) : [pose.applied[i].x, pose.applied[i].y]);
            const l1 = worldLen(i);
            const l2 = worldLen(shin);
            const knee = add(hip, polar(l1, world));
            const ankle = add(knee, polar(l2, wantDir.get(shin)));
            // A foot comes down on the rig's own ground: the ankle height of its setup pose.
            const groundY = setup.world[shin].apply([target.bones[shin].length, 0])[1];
            if (!locks[side]) locks[side] = [ankle[0], groundY];
            // Soft pin: past `slide`, the pin is dragged along the ground after the foot.
            const dx = ankle[0] - locks[side][0];
            const reach = slide * (l1 + l2);
            if (Math.abs(dx) > reach) locks[side] = [ankle[0] - Math.sign(dx) * reach, groundY];
            // The knee bends the way the actor's does. twoBone's side is the opposite sign of the
            // cross product (knee - hip) x (ankle - hip).
            const c = cross(sub(knee, hip), sub(ankle, hip)) / (l1 * l2);
            if (Math.abs(c) > 0.1 || !bends[side]) bends[side] = c >= 0 ? -1 : 1;
            const solved = twoBone(hip, locks[side], l1, l2, bends[side]);
            if (solved) {
              world = solved[0];
              wantDir.set(shin, solved[1]);
            }
          } else locks[side] = null;
        }
        const dir = polar(1, world);
        const local = pw ? pw.inverse().applyVector(dir) : dir;
        const angle = (Math.atan2(local[1], local[0]) * 180) / Math.PI;
        pose.applied[i].rotation = angle;
        const list = series(rot, i, n);
        let value = angle - pose.local[i].rotation;
        const prev = f > 0 ? list[f - 1] : null;
        value = prev === null ? wrap(value) : prev + wrap(value - prev);
        list[f] = value;
      }
      pose.updateBone(target, i);
    }
    for (const side of ['l', 'r']) {
      const shin = parts[`shin_${side}`];
      if (shin !== undefined) series(ankles, side, n)[f] = pose.world[shin].apply([target.bones[shin].length, 0]);
    }
  }

  const unit = rigLeg || skeletonReach(target, setup, 0) || 100;
  const k = typeof options.tolerance === 'number' ? options.tolerance : 1;
  const tol = options.tolerance === undefined || typeof options.tolerance === 'number' ? { rotate: k, translate: 0.003 * unit * k, reach: 0.004 * unit * k } : options.tolerance;
  const anim = new Animation(name, (n - 1) / fps);
  // Mute rig IK that would fight the captured angles.
  const drivenBones = new Set([...driven.keys()]);
  const muted = [];
  target.ik.forEach((c, ci) => {
    if (!c.bones.some((b) => drivenBones.has(b))) return;
    anim.ik.push({ constraint: ci, keys: [makeKey(0, { mix: 0, softness: c.softness ?? 0, bendPositive: c.bendPositive ?? true, compress: c.compress ?? false, stretch: c.stretch ?? false })] });
    muted.push(c.name);
  });
  const layering = options.drawOrder === false ? { keys: [], changed: 0 } : depthDrawOrder(clean, target, parts, { view, ...options.drawOrderOptions });
  anim.drawOrder = layering.keys;
  // Frames that must keep a key, per bone: found where reduced keys let a planted foot drift.
  const forced = new Map();
  const reduceAll = () => {
    let kept = 0;
    for (const [bone, values] of rot) {
      // An angle error swings everything below the bone: hold the chain's tip within `reach`.
      const reach = skeletonReach(target, setup, bone);
      const angle = tol && tol.reach && reach > 0 ? Math.min(tol.rotate, (Math.atan((4 * tol.reach) / reach) * 180) / Math.PI) : tol?.rotate;
      const keys = tol ? reduceKeys(values, fps, angle, forced.get(bone)) : values.map((v, f) => makeKey(f / fps, v));
      anim.boneTimelineMut(bone).rotate = keys;
      kept += keys.length;
    }
    for (const [bone, values] of pos) {
      const keys = tol ? reduceKeys(values, fps, tol.translate, forced.get(bone)) : values.map((v, f) => makeKey(f / fps, v));
      anim.boneTimelineMut(bone).translate = keys;
      kept += keys.length;
    }
    return kept;
  };
  let kept = reduceAll();
  const dense = n * (rot.size + pos.size);
  if (tol && contacts && tol.reach) {
    const check = new Pose(target);
    for (let pass = 0; pass < 8; pass++) {
      let added = 0;
      for (const side of ['l', 'r']) {
        const shin = parts[`shin_${side}`];
        if (shin === undefined || !ankles.has(side)) continue;
        // Keyed bones that move this ankle: the shin and its ancestors.
        const chain = [...new Set([...rot.keys(), ...pos.keys()])].filter((b) => target.isDescendant(shin, b));
        for (let f = 0; f < n; f++) {
          if (!contacts[side][f]) continue;
          check.reset(target);
          check.apply(target, anim, f / fps, 1);
          check.updateWorld(target);
          const got = check.world[shin].apply([target.bones[shin].length, 0]);
          const want = ankles.get(side)[f];
          if (Math.hypot(got[0] - want[0], got[1] - want[1]) <= tol.reach) continue;
          for (const b of chain) {
            if (!forced.has(b)) forced.set(b, new Set());
            if (!forced.get(b).has(f)) {
              forced.get(b).add(f);
              added++;
            }
          }
        }
      }
      if (!added) break;
      kept = reduceAll();
    }
  }
  anim.prune();
  if (existing >= 0) target.animations[existing] = anim;
  else target.animations.push(anim);
  const err = target.validate();
  if (err) throw new Error(`Motion capture made invalid data: ${err}`);
  return {
    animation: anim,
    report: {
      animation: name,
      frames: n,
      rest,
      view,
      near,
      scale,
      mapped: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, target.bones[v].name])),
      unmapped: PART_NAMES.filter((p) => parts[p] === undefined),
      contacts: contacts ? { l: contacts.l.filter(Boolean).length, r: contacts.r.filter(Boolean).length } : null,
      keys: { dense, kept },
      mutedIk: muted,
      drawOrder: { keys: layering.keys.length, frames: layering.changed },
    },
  };
}

/**
 * Where the hips go, in video pixels relative to the rest frame, with the camera's own movement
 * taken out. While a foot rests on the ground it cannot move, so the hips are followed relative to
 * the resting feet: a camera that pans or follows the actor changes both alike and cancels out.
 * In the air (no foot down) the hips move as they do in the picture.
 */
export function rootPath(clean, contacts, rest = 0) {
  const n = clean.frames.length;
  const hips = (f) => at(clean.frames[f], [P.hipL, P.hipR]);
  const foot = (f, s) => at(clean.frames[f], [P[`heel${s}`], P[`toe${s}`]]);
  const path = [[0, 0]];
  for (let f = 1; f < n; f++) {
    const down = ['L', 'R'].filter((s) => contacts[s.toLowerCase()][f] && contacts[s.toLowerCase()][f - 1]);
    const h0 = hips(f - 1);
    const h1 = hips(f);
    let d = [h1[0] - h0[0], h1[1] - h0[1]];
    if (down.length) {
      const anchor = (g) => down.map((s) => foot(g, s)).reduce((a, b) => [a[0] + b[0] / down.length, a[1] + b[1] / down.length], [0, 0]);
      const a0 = anchor(f - 1);
      const a1 = anchor(f);
      d = [h1[0] - a1[0] - (h0[0] - a0[0]), h1[1] - a1[1] - (h0[1] - a0[1])];
    }
    path.push([path[f - 1][0] + d[0], path[f - 1][1] + d[1]]);
  }
  const r = path[rest];
  return path.map((p) => [p[0] - r[0], p[1] - r[1]]);
}

/**
 * Draw order from depth. A 2D rig layers each arm once, for its usual pose (Klea's right arm behind
 * her body, her left forearm between torso and head), but an arm swung in front of the face or
 * across the chest must be drawn over the body. Tracked depth says when: an arm clearly nearer the
 * camera than the body gets its forearm and hand drawn above every body slot (the upper arm stays,
 * so the shoulder joint stays hidden); one clearly farther goes wholly below the body. Nothing is
 * keyed while the setup order already shows it that way. Hysteresis and a minimum hold keep it from
 * flickering. Returns draw order keys ([{ time, value: offsets | null }]) and the frames changed.
 */
export function depthDrawOrder(clean, target, parts, options = {}) {
  const { margin = 0.3, hold = 4, view = 'front' } = options;
  const n = clean.frames.length;
  const world = clean.worldDepth;
  if (!world && !clean.depth?.length) return { keys: [], changed: 0 };
  // Slots that show something in the setup pose (not effects shown only now and then).
  const visible = (slot) => {
    const att = slot.attachment ? (slot.attachments ?? []).find((a) => a.name === slot.attachment) : null;
    return !!att && ['region', 'mesh', 'linkedmesh'].includes(att.type ?? 'region');
  };
  const limbRoots = ['upperarm_l', 'upperarm_r', 'thigh_l', 'thigh_r'].map((p) => parts[p]).filter((b) => b !== undefined);
  const inLimb = (b) => limbRoots.some((r) => target.isDescendant(b, r));
  const coreBones = ['hips', 'torso', 'neck', 'head'].map((p) => parts[p]).filter((b) => b !== undefined);
  const torso = parts.torso ?? parts.hips;
  const isBody = (b) => !inLimb(b) && (coreBones.includes(b) || (torso !== undefined && target.isDescendant(b, torso)));
  const body = [];
  target.slots.forEach((s, i) => {
    if (visible(s) && isBody(s.bone)) body.push(i);
  });
  if (!body.length) return { keys: [], changed: 0 };
  const top = Math.max(...body);
  const bottom = Math.min(...body);
  // Depth in torso lengths: world depth already is; picture depth is in pixels.
  const torsoLen = world ? 1 : median(clean.frames.map((pts) => {
    const h = at(pts, [P.hipL, P.hipR]);
    const sh = at(pts, [P.shoulderL, P.shoulderR]);
    return Math.hypot(sh[0] - h[0], sh[1] - h[1]);
  })) || 1;
  const depth = world ?? clean.depth;
  const arms = [];
  for (const side of ['l', 'r']) {
    const upper = parts[`upperarm_${side}`];
    const fore = parts[`forearm_${side}`];
    if (upper === undefined) continue;
    const all = [];
    const tip = [];
    target.slots.forEach((s, i) => {
      if (!target.isDescendant(s.bone, upper)) return;
      all.push(i);
      if (fore !== undefined ? target.isDescendant(s.bone, fore) : s.bone !== upper) tip.push(i);
    });
    const shown = all.filter((i) => visible(target.slots[i]));
    if (!shown.length) continue;
    const tipShown = tip.filter((i) => visible(target.slots[i]));
    const setup = tipShown.length && Math.min(...tipShown) > top ? 'front' : Math.max(...shown) < bottom ? 'back' : 'mixed';
    const S = side.toUpperCase();
    // Nearness of the arm relative to the body, in torso lengths (positive = nearer the camera).
    const near = depth.map((z) => {
      const arm = (z[P[`elbow${S}`]] + z[P[`wrist${S}`]]) / 2;
      const core = (z[P.shoulderL] + z[P.shoulderR] + z[P.hipL] + z[P.hipR]) / 4;
      return (core - arm) / torsoLen;
    });
    // Facing the camera, a hand raised above the chest is drawn over the body and hair unless depth
    // says plainly it is behind (hands to the face, waves, fists up): how a 2D animator layers it.
    const raised = clean.frames.map((pts) => {
      const chest = (at(pts, [P.shoulderL, P.shoulderR])[1] * 2 + at(pts, [P.hipL, P.hipR])[1]) / 3;
      return pts[P[`wrist${S}`]][1] > chest;
    });
    const state = [];
    let cur = 'setup';
    for (let f = 0; f < n; f++) {
      let want = cur;
      if (near[f] > margin) want = 'front';
      else if (near[f] < -margin) want = 'back';
      else if (Math.abs(near[f]) < margin * 0.6) want = view === 'front' && raised[f] ? 'front' : 'setup';
      cur = want;
      state.push(want === setup ? 'setup' : want);
    }
    // Drop states held for fewer than `hold` frames.
    for (let f = 0; f < n; ) {
      let e = f;
      while (e < n && state[e] === state[f]) e++;
      if (state[f] !== 'setup' && e - f < hold) for (let g = f; g < e; g++) state[g] = f > 0 ? state[f - 1] : 'setup';
      f = e;
    }
    arms.push({ all, tip, state });
  }
  const offsetsFor = (f) => {
    let order = target.slots.map((_, i) => i);
    for (const arm of arms) {
      const st = arm.state[f];
      if (st === 'setup') continue;
      const moving = st === 'front' ? arm.tip : arm.all;
      const rest = order.filter((i) => !moving.includes(i));
      const anchor = st === 'front' ? rest.indexOf(top) + 1 : rest.indexOf(bottom);
      order = [...rest.slice(0, anchor), ...order.filter((i) => moving.includes(i)), ...rest.slice(anchor)];
    }
    const offsets = [];
    order.forEach((slot, pos) => {
      if (slot !== pos) offsets.push({ slot, offset: pos - slot });
    });
    return offsets.length ? offsets.sort((a, b) => a.slot - b.slot) : null;
  };
  const keys = [];
  let last;
  let changed = 0;
  for (let f = 0; f < n; f++) {
    const value = offsetsFor(f);
    if (value) changed++;
    const sig = JSON.stringify(value);
    if (sig === last) continue;
    if (!(f === 0 && value === null)) keys.push({ time: f / clean.fps, value });
    last = sig;
  }
  return { keys, changed };
}

/** Farthest distance from bone `b`'s origin to the tip of it or any descendant, in the setup pose. */
function skeletonReach(sk, setup, b) {
  const o = setup.world[b].apply([0, 0]);
  let far = 0;
  sk.bones.forEach((bone, i) => {
    if (i !== b && !sk.isDescendant(i, b)) return;
    const tip = setup.world[i].apply([bone.length, 0]);
    far = Math.max(far, Math.hypot(tip[0] - o[0], tip[1] - o[1]));
  });
  return far;
}

/** The actor's side nearer the camera, from tracked depth (MediaPipe z: smaller is nearer). */
export function nearSide(clean) {
  let l = 0;
  let r = 0;
  for (const z of clean.depth ?? []) {
    l += z[P.shoulderL] + z[P.hipL];
    r += z[P.shoulderR] + z[P.hipR];
  }
  return l <= r ? 'l' : 'r';
}

function series(map, bone, n) {
  if (!map.has(bone)) map.set(bone, new Array(n).fill(null));
  return map.get(bone);
}

const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const polar = (len, deg) => [len * Math.cos((deg * Math.PI) / 180), len * Math.sin((deg * Math.PI) / 180)];

/**
 * Two-bone IK in the plane: world angles [upper, lower] that put the chain's end on `goal`, with
 * the middle joint bending to side `bend` (1 or -1). Out of reach: the chain points at the goal.
 */
export function twoBone(root, goal, l1, l2, bend) {
  const dx = goal[0] - root[0];
  const dy = goal[1] - root[1];
  const d = Math.min(l1 + l2 - 1e-6, Math.max(Math.abs(l1 - l2) + 1e-6, Math.hypot(dx, dy)));
  if (!(d > 0)) return null;
  const base = Math.atan2(dy, dx);
  const a = Math.acos(Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d))));
  const upper = base + bend * a;
  const knee = [root[0] + l1 * Math.cos(upper), root[1] + l1 * Math.sin(upper)];
  const end = [root[0] + d * Math.cos(base), root[1] + d * Math.sin(base)];
  const lower = Math.atan2(end[1] - knee[1], end[0] - knee[0]);
  return [(upper * 180) / Math.PI, (lower * 180) / Math.PI];
}

// ---- key reduction ---------------------------------------------------------------------------

/**
 * Reduces one value per frame (numbers, or [x, y]) to keys with bezier curves that stay within
 * `tolerance` of every frame. Keys go where the motion changes most; each curve's handles follow
 * the motion's speed at its keys, so the result plays like the capture but edits like hand keys.
 * `forced` lists frames that must keep a key.
 */
export function reduceKeys(values, fps, tolerance, forced = null) {
  const n = values.length;
  const dims = Array.isArray(values[0]) ? values[0].length : 1;
  const comp = (f, c) => (dims === 1 ? values[f] : values[f][c]);
  if (n === 1) return [makeKey(0, copy(values[0]))];
  // Slope (value per frame) at each frame, from the neighbours.
  const slope = (f, c) => (comp(Math.min(n - 1, f + 1), c) - comp(Math.max(0, f - 1), c)) / (Math.min(n - 1, f + 1) - Math.max(0, f - 1));
  const kept = new Set([0, n - 1, ...(forced ?? [])].filter((f) => f >= 0 && f < n));
  const build = () => {
    const idx = [...kept].sort((a, b) => a - b);
    return idx.map((f, k) => {
      const g = idx[k + 1];
      if (g === undefined) return makeKey(f / fps, copy(values[f]));
      const beziers = [];
      let linear = true;
      for (let c = 0; c < dims; c++) {
        const span = g - f;
        const dv = comp(g, c) - comp(f, c);
        if (Math.abs(dv) < 1e-9) {
          beziers.push([1 / 3, 1 / 3, 2 / 3, 2 / 3]);
          continue;
        }
        const y1 = (slope(f, c) * span) / 3 / dv;
        const y2 = 1 - (slope(g, c) * span) / 3 / dv;
        // Handles far outside the value change overshoot wildly: keep them sane.
        const clampY = (y) => Math.max(-2, Math.min(3, y));
        beziers.push([1 / 3, clampY(y1), 2 / 3, clampY(y2)]);
        linear = false;
      }
      const curve = linear ? 'linear' : dims === 1 ? { bezier: beziers[0] } : { beziers };
      return makeKey(f / fps, copy(values[f]), curve);
    });
  };
  for (let guard = 0; guard < n; guard++) {
    const keys = build();
    let worst = -1;
    let worstErr = tolerance;
    for (let k = 0; k + 1 < keys.length; k++) {
      const f0 = Math.round(keys[k].time * fps);
      const f1 = Math.round(keys[k + 1].time * fps);
      for (let f = f0 + 1; f < f1; f++) {
        const t = (f - f0) / (f1 - f0);
        let err = 0;
        for (let c = 0; c < dims; c++) {
          const a = dims === 1 ? keys[k].value : keys[k].value[c];
          const b = dims === 1 ? keys[k + 1].value : keys[k + 1].value[c];
          err = Math.max(err, Math.abs(a + (b - a) * ease(keys[k].curve, t, c) - comp(f, c)));
        }
        if (err > worstErr) [worstErr, worst] = [err, f];
      }
    }
    if (worst < 0) return keys;
    kept.add(worst);
  }
  return build();
}

const copy = (v) => (Array.isArray(v) ? v.slice() : v);
