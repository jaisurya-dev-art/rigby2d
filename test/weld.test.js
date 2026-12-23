// SPDX-License-Identifier: MIT OR Apache-2.0
// Vertex welding: chosen vertices of two meshes stay together through weights, moves and corrective
// shapes, whichever side is edited. The rig is a sleeve elbow: two meshes, a helper bone and a slider.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Animation, emptyBoneTimeline, setKey } from '../src/core/animation.js';
import { transform } from '../src/core/math.js';
import { Skeleton, makeBone, makeSlot } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { editWeights, meshState, writeMesh } from '../src/editor/meshdata.js';
import { nearestPairs, syncWelds, unweld, weldBase, weldPreview, weldTargets, weldVertices } from '../src/editor/weld.js';

const ROOT = 0;
const [UPPER, FORE, HELPER] = [1, 2, 3];
const UPPER_POINTS = [[-30, 100], [30, 100], [-90, -6], [-28, -11], [10, 16.5], [40, 0]];
const FORE_POINTS = [[-90, -6], [-28, -11], [10, 16.5], [35, -120], [-60, -120]];

const seg = (time, vertices, curve = 'linear') => ({ time, value: { offset: 0, vertices }, curve });

/** The rig. `helper` 100% on the seam; the corrective animation runs from the forearm's rotation. */
function rig() {
  const sk = new Skeleton();
  sk.addBone(makeBone('upper', ROOT, transform(0, 120, -90), 120));
  sk.addBone(makeBone('fore', UPPER, transform(120, 0, 20), 120));
  sk.addBone(makeBone('helper', UPPER, transform(120, 0, 90), 20));
  const pose = new Pose(sk);
  const mesh = (name, points, triangles, hull, weights) => ({
    name, type: 'mesh', image: name, hull, triangles, width: 100, height: 100,
    uvs: points.flatMap(([x, y]) => [(x + 100) / 200, (120 - y) / 250]),
    weights: points.map((p, i) => weights[i].map(([bone, weight]) => {
      const [x, y] = pose.world[bone].inverse().apply(p);
      return { bone, x, y, weight };
    })),
  });
  const H = [[HELPER, 1]];
  // The upper arm's outline is 0 2 3 5 1; vertex 4 is inside.
  const upper = mesh('upper', [0, 2, 3, 5, 1, 4].map((i) => UPPER_POINTS[i]), [0, 1, 5, 1, 2, 5, 2, 3, 5, 3, 4, 5, 4, 0, 5], 5, [[[UPPER, 1]], H, H, [[UPPER, 1]], [[UPPER, 1]], H]);
  const fore = mesh('fore', FORE_POINTS, [0, 1, 4, 1, 2, 3, 1, 3, 4], 5, [H, H, H, [[FORE, 1]], [[FORE, 1]]]);
  sk.slots.push(makeSlot('upper', UPPER, upper), makeSlot('fore', FORE, fore));
  for (const name of ['upper', 'fore']) sk.images.push({ name, path: `${name}.png`, width: 100, height: 100 });
  const anim = new Animation('bend', 2);
  const n = (att) => att.weights.reduce((s, v) => s + 2 * v.length, 0);
  const shape = (att, list) => {
    const out = new Array(n(att)).fill(0);
    for (const [v, x, y] of list) [out[2 * v], out[2 * v + 1]] = [x, y];
    return out;
  };
  anim.bones.push({ ...emptyBoneTimeline(HELPER), rotate: [{ time: 0, value: 0, curve: 'linear' }, { time: 1, value: 50, curve: 'linear' }] });
  // Seam vertices 1, 2, 5 on the upper arm and 0, 1, 2 on the forearm move alike; each mesh has a shape of its own too.
  anim.deform.push({ slot: 0, attachment: 'upper', skin: null, keys: [seg(0, shape(upper, [])), seg(1, shape(upper, [[1, 6, 2], [2, 3, 1], [5, -4, 2], [3, 9, 9]]))] });
  anim.deform.push({ slot: 1, attachment: 'fore', skin: null, keys: [seg(0, shape(fore, [])), seg(1, shape(fore, [[0, 6, 2], [1, 3, 1], [2, -4, 2], [4, -7, 5]]))] });
  sk.animations.push(anim);
  sk.extra = { ...sk.extra, constraints: [{ index: 0, data: { type: 'slider', name: 'bend', animation: 'bend', bone: 'fore', property: 'rotate', local: true, scale: 0.01 } }] };
  return sk;
}
/** Seam pairs: [vertex on the upper arm, vertex on the forearm]. The last one is inside the upper arm. */
const SEAM = [[1, 0], [2, 1], [5, 2]];

const side = (sk, slot) => ({ slot, att: sk.slots[slot].attachments[0] });
const weld = (sk, from = 0, pairs = SEAM) => {
  const list = from === 0 ? pairs : pairs.map(([a, b]) => [b, a]);
  assert.equal(weldVertices(sk, side(sk, from), side(sk, 1 - from), list), null);
};

/** Runs an edit the way the editor does: the welds are brought in step right after it. */
function edit(sk, fn, prefer = null) {
  const base = weldBase(sk);
  fn();
  return syncWelds(sk, base, prefer);
}

const world = (pose, sk, slot) => {
  const flat = pose.worldVertices(sk, slot, side(sk, slot).att);
  return Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]);
};

/** Both meshes with the forearm at `bend` degrees and the shoulder turned, or at `time` of an animation. */
function at(sk, { bend = 0, shoulder = 0, anim = null, time = 0 }) {
  const probe = new Animation('probe', 1);
  probe.bones.push({ bone: FORE, rotate: [{ time: 0, value: bend, curve: 'linear' }] }, { bone: UPPER, rotate: [{ time: 0, value: shoulder, curve: 'linear' }] });
  const pose = new Pose(sk);
  pose.reset(sk);
  pose.apply(sk, probe, 0, 1);
  if (anim) pose.apply(sk, anim, time, 1);
  pose.updateWorld(sk);
  return [world(pose, sk, 0), world(pose, sk, 1)];
}

const POSES = [...Array.from({ length: 28 }, (_, i) => ({ bend: -20 + i * 6.5 })), { bend: 70, shoulder: 45 }, { bend: 120, shoulder: -60 }];
const gap = (sk, pairs = SEAM, poses = POSES) =>
  Math.max(...poses.flatMap((p) => {
    const [a, b] = at(sk, p);
    return pairs.map(([i, j]) => Math.hypot(a[i][0] - b[j][0], a[i][1] - b[j][1]));
  }));
const together = (sk, what, pairs, poses) => assert.ok(gap(sk, pairs, poses) < 1e-9, `${what}: gap ${gap(sk, pairs, poses)}`);
const farthest = (p, q, skip = []) => Math.max(0, ...p.map((v, i) => (skip.includes(i) ? 0 : Math.hypot(v[0] - q[i][0], v[1] - q[i][1]))));

test('finds the meshes and the nearest vertices to weld', () => {
  const sk = rig();
  assert.deepEqual(weldTargets(sk, 0, side(sk, 0).att).map((x) => x.slot), [1]);
  const pairs = nearestPairs(sk, 0, side(sk, 0).att, side(sk, 1), [1, 2, 5]);
  assert.deepEqual(pairs.map((p) => [p.vertex, p.other]), SEAM);
  assert.ok(pairs.every((p) => p.distance < 1e-9));
  assert.deepEqual(weldPreview(sk, side(sk, 0), side(sk, 1), SEAM), { moved: 0, weights: 0, shapes: 0, timing: 0 });
});

test('welding pairs that already match changes nothing', () => {
  const sk = rig();
  const before = POSES.map((p) => at(sk, p));
  const keys = JSON.stringify(sk.animations[0].deform);
  weld(sk);
  POSES.forEach((p, i) => assert.deepEqual(at(sk, p), before[i]));
  assert.equal(JSON.stringify(sk.animations[0].deform), keys);
  assert.equal(sk.welds.length, 3);
});

test('without a weld the edits below open the seam', () => {
  const sk = rig();
  editWeights(sk, 0, side(sk, 0).att, (s) => (s.weights[5] = [{ bone: HELPER, weight: 0.8 }, { bone: UPPER, weight: 0.2 }]));
  assert.ok(gap(sk) > 1);
});

test('a weight edit on either side is copied to the other, and nothing else moves', () => {
  for (const [slot, v, twin] of [[0, 5, 2], [1, 1, 2]]) {
    const sk = rig();
    weld(sk);
    const before = POSES.map((p) => at(sk, p));
    const { written } = edit(sk, () => editWeights(sk, slot, side(sk, slot).att, (s) => (s.weights[v] = [{ bone: HELPER, weight: 0.8 }, { bone: UPPER, weight: 0.2 }])));
    assert.deepEqual([...written], [side(sk, 1 - slot).att]);
    together(sk, `weights on ${slot}`);
    assert.ok(farthest(at(sk, { bend: 100 })[slot], (() => { const o = rig(); weld(o); return at(o, { bend: 100 })[slot]; })()) > 0.5, 'the edit did something');
    POSES.forEach((p, i) => {
      const now = at(sk, p);
      assert.ok(farthest(now[slot], before[i][slot], [v]) < 1e-9);
      assert.ok(farthest(now[1 - slot], before[i][1 - slot], [twin]) < 1e-9);
    });
  }
});

test('moving a welded vertex moves its partner, and the image follows on both', () => {
  const sk = rig();
  weld(sk);
  const uvs = side(sk, 1).att.uvs.slice();
  for (let step = 1; step <= 4; step++) {
    edit(sk, () => {
      const s = meshState(sk, 0, side(sk, 0).att);
      s.points[2] = [s.points[2][0] + 2, s.points[2][1] - 1];
      writeMesh(sk, 0, side(sk, 0).att, s);
    });
  }
  together(sk, 'moved');
  const now = side(sk, 1).att.uvs;
  assert.notDeepEqual(now.slice(2, 4), uvs.slice(2, 4));
  assert.deepEqual([...now.slice(0, 2), ...now.slice(4)], [...uvs.slice(0, 2), ...uvs.slice(4)], 'other texture coordinates stay');
  assert.ok(Math.abs(now[2] - uvs[2] - 8 / 200) < 5e-3 && Math.abs(now[3] - uvs[3] - 4 / 250) < 5e-3, 'moved over the image');
});

/** Keys a corrective move of one vertex at `time`, as the deform tool does. */
function keyShape(sk, slot, v, [dx, dy], time) {
  const anim = sk.animations[0];
  let tl = anim.deform.find((d) => d.slot === slot);
  const att = side(sk, slot).att;
  if (!tl) anim.deform.push((tl = { slot, attachment: att.name, skin: null, keys: [] }));
  const pose = new Pose(sk);
  pose.reset(sk);
  pose.deform.clear();
  pose.apply(sk, anim, time, 1);
  const n = att.weights.reduce((s, x) => s + 2 * x.length, 0);
  const values = Array.from(pose.deform.get(`${slot}/${att.name}`) ?? new Array(n).fill(0));
  const start = att.weights.slice(0, v).reduce((s, x) => s + 2 * x.length, 0);
  values[start] += dx;
  values[start + 1] += dy;
  setKey(tl.keys, time, { offset: 0, vertices: values });
}

test('a corrective key on one side is keyed on the other, between keys too', () => {
  for (const [slot, v] of [[0, 5], [1, 2]]) {
    const sk = rig();
    weld(sk);
    const own = at(sk, { bend: 80 })[1 - slot];
    edit(sk, () => keyShape(sk, slot, v, [5, 0], 1));
    together(sk, 'existing key');
    edit(sk, () => keyShape(sk, slot, v, [0, 4], 0.4));
    together(sk, 'new key in between');
    assert.deepEqual(sk.animations[0].deform.map((d) => d.keys.length), [3, 3]);
    assert.ok(farthest(at(sk, { bend: 80 })[1 - slot], own, [SEAM[2][1 - slot]]) < 1e-9, 'its other vertices keep their shapes');
  }
});

test('a side without corrective keys gets them', () => {
  const sk = rig();
  sk.animations[0].deform = [];
  weld(sk);
  edit(sk, () => keyShape(sk, 1, 0, [7, 3], 0.5));
  assert.equal(sk.animations[0].deform.length, 2);
  together(sk, 'new timeline');
});

test('retiming, easing and deleting a key apply to both sides', () => {
  const sk = rig();
  weld(sk);
  edit(sk, () => keyShape(sk, 0, 1, [3, 3], 0.6));
  const [p, q] = sk.animations[0].deform;
  const twin = q.keys[1];
  edit(sk, () => (p.keys[1].time = 0.45));
  assert.equal(q.keys[1], twin, 'the same key moved');
  assert.equal(twin.time, 0.45);
  edit(sk, () => (q.keys[0].curve = { bezier: [0.4, 0, 0.2, 1] }));
  assert.deepEqual(p.keys[0].curve, { bezier: [0.4, 0, 0.2, 1] });
  together(sk, 'retimed and eased');
  edit(sk, () => p.keys.splice(1, 1));
  assert.equal(q.keys.length, 2);
  together(sk, 'deleted');
});

test('welding sides that differ takes the chosen side and keeps every other shape', () => {
  for (const from of [0, 1]) {
    const sk = rig();
    editWeights(sk, 1, side(sk, 1).att, (s) => (s.weights[1] = [{ bone: HELPER, weight: 0.5 }, { bone: FORE, weight: 0.5 }]));
    const anim = sk.animations[0];
    anim.deform[0].keys[0].curve = { bezier: [0.42, 0, 0.58, 1] };
    keyShape(sk, 1, 2, [5, 5], 0.7);
    const preview = weldPreview(sk, side(sk, 0), side(sk, 1), SEAM);
    assert.equal(preview.weights, 1);
    assert.equal(preview.timing, 1);
    const free = (slot) => at(sk, { anim, time: 0.35 })[slot];
    const before = [free(0), free(1)];
    weld(sk, from);
    together(sk, `from ${from}`, SEAM, [...POSES, ...Array.from({ length: 21 }, (_, i) => ({ anim, time: i / 20 }))]);
    // The side that was chosen plays exactly as before, also at the times it got keys for.
    assert.ok(farthest(free(from), before[from]) < 1e-3);
  }
});

test('welding pulls the other side to the chosen one', () => {
  const sk = rig();
  const s = meshState(sk, 1, side(sk, 1).att);
  s.points[2] = [s.points[2][0] + 6, s.points[2][1] + 2];
  writeMesh(sk, 1, side(sk, 1).att, s);
  assert.equal(weldPreview(sk, side(sk, 0), side(sk, 1), SEAM).moved, 1);
  const upper = at(sk, {})[0];
  weld(sk);
  together(sk, 'aligned');
  assert.ok(farthest(at(sk, {})[0], upper) < 1e-9);
});

test('adding or removing vertices keeps the welds on their vertices', () => {
  const sk = rig();
  weld(sk);
  const att = side(sk, 0).att;
  edit(sk, () => {
    const s = meshState(sk, 0, att);
    for (const [list, v] of [[s.points, [-62, 40]], [s.uvs, [0.19, 0.32]], [s.weights, [{ bone: UPPER, weight: 1 }]]]) list.splice(1, 0, v);
    s.hull++;
    writeMesh(sk, 0, att, s);
  });
  const shifted = SEAM.map(([i, j]) => [i + 1, j]);
  assert.deepEqual(sk.welds.map((w) => [w.a.vertex, w.b.vertex]), shifted);
  together(sk, 'after inserting', shifted);
  const { lost } = edit(sk, () => {
    const s = meshState(sk, 0, att);
    for (const list of [s.points, s.uvs, s.weights]) list.splice(2, 1);
    s.hull--;
    writeMesh(sk, 0, att, s);
  });
  assert.equal(lost, 1);
  assert.deepEqual(sk.welds.map((w) => [w.a.vertex, w.b.vertex]), [[2, 1], [5, 2]]);
  together(sk, 'after removing', [[2, 1], [5, 2]]);
});

test('unwelding keeps both sides and frees them', () => {
  const sk = rig();
  weld(sk);
  const before = JSON.stringify([sk.slots, sk.animations]);
  edit(sk, () => unweld(sk, [2]));
  assert.equal(JSON.stringify([sk.slots, sk.animations]), before);
  edit(sk, () => editWeights(sk, 0, side(sk, 0).att, (s) => (s.weights[5] = [{ bone: UPPER, weight: 1 }])));
  assert.ok(gap(sk, [SEAM[2]]) > 1);
  together(sk, 'the other pairs', SEAM.slice(0, 2));
});

test('three meshes in a row stay together', () => {
  const sk = rig();
  const copy = structuredClone(side(sk, 1).att);
  copy.name = 'cuff';
  sk.slots.push(makeSlot('cuff', FORE, copy));
  weld(sk);
  assert.equal(weldVertices(sk, side(sk, 1), side(sk, 2), [[3, 3]]), null);
  assert.equal(weldVertices(sk, side(sk, 1), side(sk, 2), [[0, 0]]), 'A vertex can be in one weld only');
  edit(sk, () => editWeights(sk, 2, side(sk, 2).att, (s) => (s.weights[3] = [{ bone: FORE, weight: 0.5 }, { bone: HELPER, weight: 0.5 }])));
  assert.deepEqual(side(sk, 1).att.weights[3], side(sk, 2).att.weights[3]);
  together(sk, 'unchanged seam');
});

test('welds survive saving, undo snapshots and renames, and bad ones are ignored', () => {
  const sk = rig();
  weld(sk);
  const again = Skeleton.fromObject(JSON.parse(sk.toSnapshot()));
  assert.deepEqual(again.welds, sk.welds);
  edit(again, () => {
    again.slots[0].name = 'arm';
    side(again, 1).att.name = 'sleeve';
    for (const d of again.animations[0].deform) if (d.slot === 1) d.attachment = 'sleeve';
  });
  assert.equal(again.welds[0].a.slot, 'arm');
  assert.equal(again.welds[0].b.attachment, 'sleeve');
  edit(again, () => editWeights(again, 0, side(again, 0).att, (s) => (s.weights[1] = [{ bone: UPPER, weight: 1 }])));
  together(again, 'after a rename');
  assert.deepEqual(Skeleton.fromObject({ ...JSON.parse(sk.toSnapshot()), welds: [{ a: {}, b: 3 }, null] }).welds, []);
  assert.ok(!('welds' in JSON.parse(rig().toSnapshot())));
});

test('unweighted meshes can be welded without moving', () => {
  const sk = rig();
  sk.animations = [];
  sk.extra = {};
  const pose = new Pose(sk);
  for (const slot of [0, 1]) {
    const att = side(sk, slot).att;
    const inv = pose.world[sk.slots[slot].bone].inverse();
    att.vertices = world(pose, sk, slot).flatMap((p) => inv.apply(p));
    delete att.weights;
  }
  const before = at(sk, {});
  weld(sk);
  const now = at(sk, {});
  assert.ok(farthest(now[0], before[0]) < 1e-9 && farthest(now[1], before[1]) < 1e-9);
  together(sk, 'bent');
});
