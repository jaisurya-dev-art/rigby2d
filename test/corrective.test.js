// SPDX-License-Identifier: MIT OR Apache-2.0
// Shaping a mesh in the animation a slider plays: the joint bends with the playhead, a drag shows and
// is saved exactly, and nothing a slider adds ends up in the key.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Animation, emptyBoneTimeline } from '../src/core/animation.js';
import { transform } from '../src/core/math.js';
import { Skeleton, makeBone, makeSlot } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { applyForEditing, keyShape, shapingSlider } from '../src/editor/corrective.js';

const [UPPER, FORE] = [1, 2];
const FPS = 30;
const SCALE = 0.01;

/** An elbow mesh: `fix` (its corrective shape, keyed at 0, 0.505 and 1) runs from the forearm. */
function rig(slider = {}) {
  const sk = new Skeleton();
  sk.addBone(makeBone('upper', 0, transform(0, 0, 0), 100));
  sk.addBone(makeBone('fore', UPPER, transform(100, 0, 20), 100));
  const half = (bone, x, y) => ({ bone, x, y, weight: 0.5 });
  const att = {
    name: 'arm', type: 'mesh', image: 'arm', hull: 3, triangles: [0, 1, 2], width: 10, height: 10, uvs: [0, 0, 1, 0, 1, 1],
    weights: [[{ bone: UPPER, x: 0, y: 0, weight: 1 }], [half(UPPER, 100, 10), half(FORE, 5, 10)], [{ bone: FORE, x: 80, y: 0, weight: 1 }]],
  };
  sk.slots.push(makeSlot('arm', UPPER, att));
  const key = (time, v) => ({ time, value: { offset: 0, vertices: v }, curve: 'linear' });
  const fix = new Animation('fix', 1);
  fix.deform.push({ slot: 0, attachment: 'arm', skin: null, keys: [key(0, [0, 0, 0, 0, 0, 0, 0, 0]), key(0.505, [0, 0, 4, 1, 4, 1, 0, 0]), key(1, [0, 0, 8, 2, 8, 2, 0, 3])] });
  const bend = new Animation('bend', 1);
  bend.bones.push({ ...emptyBoneTimeline(FORE), rotate: [{ time: 0, value: 0, curve: 'linear' }, { time: 1, value: 100, curve: 'linear' }] });
  sk.animations.push(fix, bend);
  sk.extra = { ...sk.extra, constraints: [{ index: 0, data: { type: 'slider', name: 'elbow', animation: 'fix', bone: 'fore', property: 'rotate', local: true, scale: SCALE, from: 0, to: 0, ...slider } }] };
  return sk;
}

const FIX = 0;
const BEND = 1;
function posed(sk, anim, time) {
  const pose = new Pose(sk);
  applyForEditing(sk, pose, sk.animations[anim], time);
  return pose;
}
const points = (sk, pose) => Array.from(pose.worldVertices(sk, 0, sk.slots[0].attachments[0]));
const close = (a, b, eps = 1e-6) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < eps), `${a} != ${b}`);
/** How the runtime shows the rig with the forearm turned to `rotation`. */
function runtime(sk, rotation) {
  const pose = new Pose(sk);
  pose.reset(sk);
  pose.local[FORE].rotation = rotation;
  pose.updateWorld(sk);
  return points(sk, pose);
}
const drag = (sk, anim, time, index, move) => keyShape(sk, posed(sk, anim, time), sk.animations[anim], 0, sk.slots[0].attachments[0], [[index, move]], time, FPS);

test('the joint bends as the slider animation is scrubbed, exactly as the runtime shows it', () => {
  for (const additive of [false, true]) {
    const sk = rig({ additive });
    for (const t of [0.1, 0.25, 0.505, 0.8, 0.99]) {
      const pose = posed(sk, FIX, t);
      close(points(sk, pose), runtime(sk, t / SCALE));
      assert.equal(pose.local[FORE].rotation, 20, 'the bone itself is not changed, so it cannot be keyed by accident');
    }
  }
});

test('a dragged vertex lands where it was dropped, however many small steps the drag had', () => {
  for (const additive of [false, true]) {
    const sk = rig({ additive });
    const before = points(sk, posed(sk, FIX, 0.505));
    for (let k = 0; k < 12; k++) drag(sk, FIX, 0.505, 1, [2, -1]);
    const want = before.slice();
    want[2] += 24;
    want[3] -= 12;
    close(points(sk, posed(sk, FIX, 0.505)), want);
    close(runtime(sk, 50.5), want);
    assert.deepEqual(sk.animations[FIX].deform[0].keys.map((k) => k.time), [0, 0.505, 1], 'the key between two frames was changed, not doubled');
  }
});

test('a key keeps only the shape of its own animation, not what an additive slider adds', () => {
  const sk = rig({ additive: true });
  drag(sk, BEND, 0.5, 1, [6, 0]);
  const { vertices } = sk.animations[BEND].deform[0].keys[0].value;
  assert.ok(vertices[7] === 0 && vertices[6] === 0, 'the slider shape of the last vertex is not in the key');
  assert.equal(shapingSlider(sk, posed(sk, BEND, 0.5), sk.animations[BEND], 0, 'arm'), null);
});

test('says which slider sets a shape, and where to edit it', () => {
  const sk = rig();
  const found = shapingSlider(sk, posed(sk, BEND, 0.4), sk.animations[BEND], 0, 'arm');
  assert.equal(found.name, 'elbow');
  assert.equal(found.animation, FIX);
  assert.ok(Math.abs(found.time - 0.6) < 1e-9); // 20 + 40 degrees
  close(points(sk, posed(sk, found.animation, found.time)), points(sk, posed(sk, BEND, 0.4)));
  assert.equal(shapingSlider(sk, posed(sk, FIX, 0.4), sk.animations[FIX], 0, 'arm'), null);
  assert.equal(shapingSlider(rig({ mix: 0.5 }), posed(rig({ mix: 0.5 }), BEND, 0.4), rig().animations[BEND], 0, 'arm'), null);
});

test('a bone the animation keys, or one being posed, is not overridden', () => {
  const sk = rig();
  sk.animations[FIX].bones.push({ ...emptyBoneTimeline(FORE), rotate: [{ time: 0, value: 15, curve: 'linear' }] });
  assert.equal(posed(sk, FIX, 0.8).applied[FORE].rotation, 35);
  const free = rig();
  const pose = new Pose(free);
  applyForEditing(free, pose, free.animations[FIX], 0.8, () => (pose.local[FORE].rotation = 50));
  assert.equal(pose.applied[FORE].rotation, 50);
  assert.equal(pose.local[FORE].rotation, 50);
});
