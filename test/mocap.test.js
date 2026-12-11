// SPDX-License-Identifier: MIT OR Apache-2.0
// Video to skeleton (core/mocap.js): cleaning tracked points, foot contacts, camera-free root
// motion, mapping body parts to rig bones, solving angles with pinned feet, key reduction, left/right
// swap repair and draw order from depth.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { makeBone, Skeleton } from '../src/core/model.js';
import { transform } from '../src/core/math.js';
import { Pose } from '../src/core/pose.js';
import { makeAttachment, makeSlot } from '../src/core/model.js';
import { POINTS as P, cleanTrack, depthDrawOrder, footContacts, mapParts, reduceKeys, rootPath, solveMotion, twoBone, unswap } from '../src/core/mocap.js';

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/**
 * A synthetic side-view actor facing right (pixels, y down). `pose(f)` gives { crouch (0..1), lift
 * (pixels off the ground), arm (degrees from hanging, forward), pan (camera movement in pixels),
 * armNear (meters the right arm is nearer the camera than the body) }. Frames also carry `world`
 * points (meters, about the hips) like MediaPipe's.
 */
function actor(n, pose, { width = 1000, height = 1000, fps = 30 } = {}) {
  const frames = [];
  for (let f = 0; f < n; f++) {
    const { crouch = 0, lift = 0, arm = 0, pan = 0, armNear = 0 } = pose(f);
    const pts = Array.from({ length: 33 }, () => [0, 0, 0, 0.9]);
    const set = (i, x, y, z = 0) => (pts[i] = [x + pan, y, z, pts[i][3]]);
    // Legs: knee forward by the crouch, ankle under the hip's start.
    const ground = 900 - lift;
    const knee = rad(60 * crouch); // thigh turns forward from straight down
    const ankleX = 400;
    const shinAngle = Math.asin(Math.min(1, Math.sin(knee))); // shin leans back as much
    const kneeX = ankleX + 100 * Math.sin(shinAngle);
    const kneeY = ground - 20 - 100 * Math.cos(shinAngle);
    const hipX = kneeX - 100 * Math.sin(knee);
    const hipY = kneeY - 100 * Math.cos(knee);
    for (const [s, z] of [['L', 0.1], ['R', -0.1]]) {
      set(P[`ankle${s}`], ankleX, ground - 20, z);
      set(P[`heel${s}`], ankleX - 15, ground, z);
      set(P[`toe${s}`], ankleX + 35, ground, z);
      set(P[`knee${s}`], kneeX, kneeY, z);
      set(P[`hip${s}`], hipX, hipY, z);
      set(P[`shoulder${s}`], hipX + 20, hipY - 150, z);
      const a = rad(arm);
      const ex = hipX + 20 + 70 * Math.sin(a);
      const ey = hipY - 150 + 70 * Math.cos(a);
      set(P[`elbow${s}`], ex, ey, z);
      set(P[`wrist${s}`], ex + 60 * Math.sin(a), ey + 60 * Math.cos(a), z);
      set(P[`index${s}`], ex + 80 * Math.sin(a), ey + 80 * Math.cos(a), z);
      set(P[`pinky${s}`], ex + 78 * Math.sin(a), ey + 78 * Math.cos(a), z);
      set(P[`ear${s}`], hipX + 22, hipY - 190, z);
    }
    set(P.nose, hipX + 45, hipY - 185);
    const world = pts.map(([x, y, z]) => [(x - pan - hipX) / 400, (y - hipY) / 400, z]);
    for (const j of [P.elbowR, P.wristR]) world[j][2] = -armNear;
    frames.push({ image: pts, world });
  }
  return { width, height, fps, frames };
}

/** A rig with plain body-part names, standing in its setup pose (y up, feet at 0). */
function rig({ knee = 0 } = {}) {
  const doc = new Skeleton();
  const add = (name, parent, x, y, rot, len) => doc.bones.push(makeBone(name, parent === null ? null : doc.boneIndex(parent), transform(x, y, rot), len));
  add('root', null, 0, 0, 0, 0);
  add('hips', 'root', 0, 230, 0, 10);
  add('torso', 'hips', 0, 0, 90, 140);
  add('neck', 'torso', 140, 0, 0, 20);
  add('head', 'neck', 20, 0, 0, 50);
  for (const s of ['l', 'r']) {
    add(`upperarm_${s}`, 'torso', 140, 0, 180, 65);
    add(`forearm_${s}`, `upperarm_${s}`, 65, 0, 0, 55);
    add(`hand_${s}`, `forearm_${s}`, 55, 0, 0, 20);
    add(`thigh_${s}`, 'hips', 0, 0, -90, 105);
    add(`shin_${s}`, `thigh_${s}`, 105, 0, knee, 105);
    add(`foot_${s}`, `shin_${s}`, 105, 0, 90 - knee, 35);
  }
  add('foot_target_l', 'root', 0, 20, 0, 0);
  doc.ik.push({ name: 'leg-ik', order: 0, skinRequired: false, bones: [doc.boneIndex('thigh_l'), doc.boneIndex('shin_l')], target: doc.boneIndex('foot_target_l'), mix: 1, softness: 0, bendPositive: true, compress: false, stretch: false, uniform: false });
  return doc;
}

test('cleaning fills missing frames, ignores steady low visibility and drops spikes', () => {
  const track = actor(30, () => ({}));
  track.frames[10] = null;
  for (const fr of track.frames) if (fr) fr.image[P.kneeL][3] = 0.05; // hidden behind the body all along
  track.frames[20].image[P.wristR] = [900, 100, 0, 0.9]; // a one-frame slip
  const clean = cleanTrack(track);
  assert.equal(clean.frames.length, 30);
  const [x, y] = clean.frames[10][P.hipL];
  assert.ok(Math.abs(x - 400) < 2 && Math.abs(y - (1000 - track.frames[0].image[P.hipL][1])) < 2, 'the missing frame is filled from its neighbours');
  assert.ok(Math.abs(clean.frames[15][P.kneeL][0] - track.frames[15].image[P.kneeL][0]) < 1, 'a point that is always faint is still used');
  assert.ok(Math.abs(clean.frames[20][P.wristR][0] - track.frames[19].image[P.wristR][0]) < 5, 'the spike is gone');
});

test('feet rest on the ground until they leave it', () => {
  const lift = (f) => (f >= 20 && f < 30 ? 120 * Math.sin(((f - 20) / 10) * Math.PI) : 0);
  const clean = cleanTrack(actor(40, (f) => ({ lift: lift(f) })));
  const c = footContacts(clean);
  assert.ok(c.l.slice(0, 18).every(Boolean) && c.r.slice(0, 18).every(Boolean), 'standing');
  assert.ok(!c.l[25] && !c.r[25], 'in the air');
  assert.ok(c.l[38] && c.r[38], 'landed');
});

test('root motion follows the hips relative to the planted feet, so a camera pan cancels', () => {
  // The actor crouches in place while the camera pans 200 px.
  const track = actor(40, (f) => ({ crouch: f / 40, pan: f * 5 }));
  const clean = cleanTrack(track);
  const path = rootPath(clean, footContacts(clean), 0);
  const end = path[39];
  const hipsDrop = track.frames[39].image[P.hipL][1] - track.frames[0].image[P.hipL][1];
  const hipsForward = track.frames[39].image[P.hipL][0] - 5 * 39 - track.frames[0].image[P.hipL][0];
  assert.ok(Math.abs(end[0] - hipsForward) < 8, `x ${end[0]} follows the body, not the pan`);
  assert.ok(Math.abs(end[1] + hipsDrop) < 8, `y ${end[1]} drops with the crouch`);
});

test('two-bone IK reaches the goal and bends to the chosen side', () => {
  for (const bend of [1, -1]) {
    const [a, b] = twoBone([0, 0], [120, -60], 100, 80, bend);
    const knee = [100 * Math.cos(rad(a)), 100 * Math.sin(rad(a))];
    const end = [knee[0] + 80 * Math.cos(rad(b)), knee[1] + 80 * Math.sin(rad(b))];
    assert.ok(Math.hypot(end[0] - 120, end[1] + 60) < 1e-6);
    assert.equal(Math.sign(knee[0] * -60 - knee[1] * 120), -bend, 'knee on the asked side');
  }
  const [a] = twoBone([0, 0], [500, 0], 100, 80, 1);
  assert.ok(Math.abs(a) < 0.5, 'out of reach: points at the goal');
});

test('body parts map to bones by name, with front and rear sides and no control bones', () => {
  const doc = new Skeleton();
  const names = [['root', null, 0], ['hip', 'root', 0], ['front-thigh', 'hip', 70], ['front-shin', 'front-thigh', 120], ['front-foot', 'front-shin', 40], ['front-foot-tip', 'front-foot', 50], ['front-foot-target', 'root', 0],
    ['rear-thigh', 'hip', 70], ['torso', 'hip', 40], ['torso2', 'torso', 40], ['front-shoulder', 'torso2', 0], ['front-upper-arm', 'front-shoulder', 60], ['UpperArm_L', 'torso2', 60], ['head', 'torso2', 100]];
  for (const [n, p, len] of names) doc.bones.push(makeBone(n, p === null ? null : doc.boneIndex(p), transform(), len));
  const parts = mapParts(doc, {}, 'r');
  const name = (part) => doc.bones[parts[part]]?.name;
  assert.equal(name('thigh_r'), 'front-thigh', 'front is the side facing the camera');
  assert.equal(name('thigh_l'), 'rear-thigh');
  assert.equal(name('foot_r'), 'front-foot', 'not the IK target or the toe tip');
  assert.equal(name('upperarm_r'), 'front-upper-arm', 'not the zero-length shoulder pivot');
  assert.equal(name('upperarm_l'), 'UpperArm_L');
  assert.equal(name('torso'), 'torso', 'the first spine bone');
  assert.equal(name('head'), 'head');
  assert.equal(name('hips'), 'hip');
  assert.equal(mapParts(doc, { head: null }, 'r').head, undefined, 'a part can be left out');
});

test('key reduction keeps every frame within tolerance with far fewer keys', () => {
  const values = Array.from({ length: 120 }, (_, f) => 40 * Math.sin(f / 12) + 10 * Math.sin(f / 3));
  const keys = reduceKeys(values, 30, 0.5);
  assert.ok(keys.length < 60, `${keys.length} keys`);
  const sample = (t) => {
    const k = keys.findLastIndex((key) => key.time <= t + 1e-9);
    if (k === keys.length - 1) return keys[k].value;
    const a = keys[k];
    const b = keys[k + 1];
    const u = (t - a.time) / (b.time - a.time);
    // Bezier with x handles at 1/3 and 2/3 is linear in x, so u is the curve parameter.
    const [, y1, , y2] = a.curve === 'linear' ? [0, 1 / 3, 0, 2 / 3] : a.curve.bezier;
    const y = 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u ** 2 * y2 + u ** 3;
    return a.value + (b.value - a.value) * y;
  };
  for (let f = 0; f < 120; f++) assert.ok(Math.abs(sample(f / 30) - values[f]) <= 0.5 + 1e-6, `frame ${f}`);
  const pairs = reduceKeys(values.map((v) => [v, -v]), 30, 0.5);
  assert.ok(Array.isArray(pairs[0].value) && pairs.length < 60, 'two-component values (translation)');
});

test('solving points the rig limbs like the actor, mutes rig IK and pins planted feet', () => {
  const n = 30;
  const track = actor(n, (f) => ({ crouch: f / n, arm: 90 * (f / n) }));
  const clean = cleanTrack(track);
  const doc = rig();
  const { animation, report } = solveMotion(clean, doc, { tolerance: null, rest: 0, lockFeet: false });
  assert.deepEqual(report.unmapped, []);
  assert.deepEqual(report.mutedIk, ['leg-ik']);
  const pose = new Pose(doc);
  const f = n - 1;
  pose.reset(doc);
  pose.apply(doc, animation, f / clean.fps, 1);
  pose.updateWorld(doc);
  const pts = clean.frames[f];
  const angle = (a, b) => deg(Math.atan2(pts[b][1] - pts[a][1], pts[b][0] - pts[a][0]));
  const close = (bone, want) => {
    const got = pose.world[doc.boneIndex(bone)].rotation();
    assert.ok(Math.abs(((got - want + 540) % 360) - 180) < 0.5, `${bone}: ${got.toFixed(1)} vs ${want.toFixed(1)}`);
  };
  close('thigh_l', angle(P.hipL, P.kneeL));
  close('shin_r', angle(P.kneeR, P.ankleR));
  close('upperarm_l', angle(P.shoulderL, P.elbowL));

  // With feet pinned, the ankle stays put while the actor crouches.
  const pinned = rig();
  const solved = solveMotion(clean, pinned, { tolerance: null, rest: 0 });
  const ankle = (t) => {
    const p = new Pose(pinned);
    p.reset(pinned);
    p.apply(pinned, solved.animation, t, 1);
    p.updateWorld(pinned);
    const shin = pinned.boneIndex('shin_l');
    return p.world[shin].apply([pinned.bones[shin].length, 0]);
  };
  const a0 = ankle(0);
  const a1 = ankle((n - 1) / clean.fps);
  assert.ok(Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) < 1, `ankle moved ${a0} -> ${a1}`);
  assert.ok(solved.report.keys.kept <= solved.report.keys.dense);
});

test('pinned legs bend their knees the way the actor does, and hips drop so planted feet reach', () => {
  // The actor crouches deep with feet planted; the rig stands with softer knees than the actor.
  const n = 40;
  const clean = cleanTrack(actor(n, (f) => ({ crouch: 0.9 * Math.sin((f / (n - 1)) * Math.PI) })));
  for (const knee of [0, 25]) {
    const doc = rig({ knee });
    const { animation } = solveMotion(clean, doc, { rest: 0, drawOrder: false });
    const pose = new Pose(doc);
    let first = null;
    for (let f = 0; f < n; f++) {
      pose.reset(doc);
      pose.apply(doc, animation, f / clean.fps, 1);
      pose.updateWorld(doc);
      const th = doc.boneIndex('thigh_l');
      const sh = doc.boneIndex('shin_l');
      const hip = pose.world[th].apply([0, 0]);
      const kneeAt = pose.world[sh].apply([0, 0]);
      const ankle = pose.world[sh].apply([doc.bones[sh].length, 0]);
      first ??= ankle;
      const pts = clean.frames[f];
      const actorSide = Math.sign((pts[P.kneeL][0] - pts[P.hipL][0]) * (pts[P.ankleL][1] - pts[P.hipL][1]) - (pts[P.kneeL][1] - pts[P.hipL][1]) * (pts[P.ankleL][0] - pts[P.hipL][0]));
      const rigSide = Math.sign((kneeAt[0] - hip[0]) * (ankle[1] - hip[1]) - (kneeAt[1] - hip[1]) * (ankle[0] - hip[0]));
      if (Math.abs(pts[P.kneeL][0] - (pts[P.hipL][0] + pts[P.ankleL][0]) / 2) > 10) assert.equal(rigSide, actorSide, `knee ${knee}, frame ${f}: the knee bends the actor's way`);
      assert.ok(Math.hypot(ankle[0] - first[0], ankle[1] - first[1]) < 3, `knee ${knee}, frame ${f}: the planted ankle holds (${ankle} vs ${first})`);
    }
  }
});

test('left and right labels swapped by the tracker are swapped back, world points too', () => {
  const track = actor(20, () => ({}));
  // A front view: the actor's left shoulder and hip on the picture's right.
  for (const fr of track.frames) {
    for (const [l, r] of [[P.shoulderL, P.shoulderR], [P.hipL, P.hipR]]) {
      fr.image[l][0] += 60;
      fr.image[r][0] -= 60;
      fr.world[l][0] += 0.15;
      fr.world[r][0] -= 0.15;
    }
  }
  const swap = (fr) => {
    for (const [a, b] of [[11, 12], [13, 14], [15, 16], [23, 24], [25, 26]]) {
      [fr.image[a], fr.image[b]] = [fr.image[b], fr.image[a]];
      [fr.world[a], fr.world[b]] = [fr.world[b], fr.world[a]];
    }
  };
  for (const f of [7, 8, 9]) swap(track.frames[f]);
  const { frames, swapped } = unswap(track.frames);
  assert.equal(swapped, 6, 'upper and lower body in three frames');
  for (const f of [7, 8, 9]) {
    assert.ok(frames[f].image[P.shoulderL][0] > frames[f].image[P.shoulderR][0]);
    assert.ok(frames[f].world[P.hipL][0] > frames[f].world[P.hipR][0]);
  }
  assert.equal(frames[3], track.frames[3], 'untouched frames are kept as they are');
  const side = actor(10, () => ({}));
  assert.equal(unswap(side.frames).swapped, 0, 'a side view (shoulders overlapping) is left alone');
});

test('an arm nearer the camera than the body is drawn over it, with keys only when layering changes', () => {
  const doc = rig();
  const slot = (name, bone) => {
    const b = doc.boneIndex(bone);
    doc.slots.push(makeSlot(name, b, makeAttachment(name, name, transform(), 10, 10)));
  };
  // Setup layering: right arm wholly behind the body, left arm over it.
  for (const [name, bone] of [['upperarm R', 'upperarm_r'], ['forearm R', 'forearm_r'], ['hand R', 'hand_r'], ['torso', 'torso'], ['head', 'head'], ['upperarm L', 'upperarm_l'], ['forearm L', 'forearm_l']]) slot(name, bone);
  const n = 30;
  const clean = cleanTrack(actor(n, (f) => ({ armNear: f >= 10 && f < 20 ? 0.3 : 0 })));
  const parts = mapParts(doc, {}, 'l');
  const { keys } = depthDrawOrder(clean, doc, parts, { view: 'side' });
  assert.equal(keys.length, 2, 'one change in, one back to setup');
  assert.ok(Math.abs(keys[0].time - 10 / 30) < 0.15 && Math.abs(keys[1].time - 20 / 30) < 0.15);
  assert.equal(keys[1].value, null, 'back to the setup order');
  const order = (offsets) => {
    const out = doc.slots.map((_, i) => i);
    const placed = new Array(out.length).fill(-1);
    for (const { slot: s, offset } of offsets) placed[s + offset] = s;
    const rest = out.filter((i) => !offsets.some((o) => o.slot === i));
    return placed.map((v) => (v >= 0 ? v : rest.shift())).map((i) => doc.slots[i].name);
  };
  const names = order(keys[0].value);
  assert.ok(names.indexOf('forearm R') > names.indexOf('head') && names.indexOf('hand R') > names.indexOf('head'), names.join(', '));
  assert.ok(names.indexOf('upperarm R') < names.indexOf('torso'), 'the upper arm stays behind, so the shoulder joint stays hidden');
  // An arm already layered the way depth says gets no keys.
  const still = depthDrawOrder(cleanTrack(actor(n, () => ({ armNear: -0.3 }))), doc, parts, { view: 'side' });
  assert.equal(still.keys.length, 0);
});

test('forced frames keep their keys through reduction', () => {
  const values = Array.from({ length: 60 }, (_, f) => f * 2);
  const plain = reduceKeys(values, 30, 0.5);
  assert.equal(plain.length, 2, 'a straight line needs only its ends');
  const forced = reduceKeys(values, 30, 0.5, new Set([17, 40]));
  assert.deepEqual(forced.map((k) => Math.round(k.time * 30)), [0, 17, 40, 59]);
});

test('a number tolerance scales the key reduction: looser keeps fewer keys', () => {
  const n = 90;
  const clean = cleanTrack(actor(n, (f) => ({ crouch: 0.5 - 0.5 * Math.cos(f / 6), arm: 60 * Math.sin(f / 9) })));
  const count = (tolerance) => solveMotion(clean, rig(), { tolerance, rest: 0, drawOrder: false }).report.keys.kept;
  const close = count(0.5);
  const balanced = count(1);
  const light = count(2);
  assert.ok(close >= balanced && balanced >= light, `${close} ${balanced} ${light}`);
  assert.ok(close > light);
});
