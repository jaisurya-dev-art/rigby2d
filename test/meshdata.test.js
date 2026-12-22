// SPDX-License-Identifier: MIT OR Apache-2.0
// Mesh writes keep deform keys: a weight edit that gives a vertex another bone rewrites the
// corrective shapes for the new bones instead of deleting them.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Animation } from '../src/core/animation.js';
import { transform } from '../src/core/math.js';
import { Skeleton, makeBone, makeSlot } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { bindMesh, editWeights, meshState, writeMesh } from '../src/editor/meshdata.js';

const POINTS = [
  [-90, -6],
  [-28, -11],
  [10, 16.5],
  [40, -20],
];

/** An elbow: an upper arm bone and a helper bone under it, and a 4-vertex mesh on the upper arm. */
function rig({ weighted = true } = {}) {
  const sk = new Skeleton();
  sk.addBone(makeBone('upper', 0, transform(0, 0, 30), 100));
  sk.addBone(makeBone('helper', sk.boneIndex('upper'), transform(20, 0, 50), 40));
  const upper = sk.boneIndex('upper');
  const helper = sk.boneIndex('helper');
  const pose = new Pose(sk);
  const local = (bone, p) => pose.world[bone].inverse().apply(p);
  const mesh = {
    name: 'sleeve',
    type: 'mesh',
    image: 'sleeve',
    uvs: [0, 0, 1, 0, 1, 1, 0, 1],
    triangles: [0, 1, 2, 0, 2, 3],
    hull: 4,
    width: 100,
    height: 100,
  };
  if (weighted) {
    const on = (p, list) => list.map(([bone, weight]) => ({ bone, ...Object.fromEntries(['x', 'y'].map((k, i) => [k, local(bone, p)[i]])), weight }));
    mesh.weights = [on(POINTS[0], [[helper, 1]]), on(POINTS[1], [[helper, 1]]), on(POINTS[2], [[helper, 0.5], [upper, 0.5]]), on(POINTS[3], [[upper, 1]])];
  } else {
    mesh.vertices = POINTS.flatMap((p) => local(upper, p));
  }
  sk.slots.push(makeSlot('sleeve', upper, mesh));
  sk.images.push({ name: 'sleeve', path: 'sleeve.png', width: 100, height: 100 });
  return sk;
}

/** A corrective key at 1 s that moves vertex 0 by (5, 0) and vertex 2 by (0, 3) in the world. */
function corrective(sk) {
  const slot = 0;
  const att = sk.slots[slot].attachments[0];
  const pose = new Pose(sk);
  const turn = (bone, [x, y]) => {
    const inv = pose.world[bone].inverse();
    const [ox, oy] = inv.apply([0, 0]);
    const [px, py] = inv.apply([x, y]);
    return [px - ox, py - oy];
  };
  const moves = [[5, 0], [0, 0], [0, 3], [0, 0]];
  const vertices = att.weights
    ? att.weights.flatMap((v, i) => v.flatMap((w) => turn(w.bone, moves[i])))
    : moves.flatMap((m) => turn(sk.slots[slot].bone, m));
  const anim = new Animation('bend', 2);
  anim.deform.push({ slot, attachment: 'sleeve', skin: 'default', keys: [{ time: 0, value: { offset: 0, vertices: vertices.map(() => 0) }, curve: 'linear' }, { time: 1, value: { offset: 0, vertices }, curve: 'linear' }] });
  sk.animations.push(anim);
  return anim;
}

/** The mesh's world points at `time` of `anim`. */
function at(sk, anim, time) {
  const pose = new Pose(sk);
  pose.reset(sk);
  pose.apply(sk, anim, time, 1);
  pose.updateWorld(sk);
  const att = sk.slots[0].attachments[0];
  const out = pose.worldVertices(sk, 0, att);
  return Array.from({ length: out.length / 2 }, (_, i) => [out[2 * i], out[2 * i + 1]]);
}

const near = (a, b, what) => a.forEach((p, i) => assert.ok(Math.hypot(p[0] - b[i][0], p[1] - b[i][1]) < 1e-4, `${what}: vertex ${i} moved from ${b[i]} to ${p}`));

test('a vertex that gains a bone keeps its corrective shape', () => {
  const sk = rig();
  const anim = corrective(sk);
  const att = sk.slots[0].attachments[0];
  const before = at(sk, anim, 1);
  const halfway = at(sk, anim, 0.5);
  const old = anim.deform[0].keys[1].value.vertices;
  // Offsets per influence: vertex 0 at 0-1, vertex 1 at 2-3, vertex 2 at 4-7 (two bones).
  const kept = [old.slice(2, 4), old.slice(4, 8)];
  const helper = sk.boneIndex('helper');
  const upper = sk.boneIndex('upper');
  // Vertex 0 goes from 100% helper to 80% helper and 20% upper arm.
  const { removed } = editWeights(sk, 0, att, (state) => {
    state.weights[0] = [{ bone: helper, weight: 0.8 }, { bone: upper, weight: 0.2 }];
  });
  assert.equal(removed, 0, 'no timeline removed');
  assert.equal(anim.deform.length, 1, 'the corrective timeline is still there');
  assert.equal(att.weights[0].length, 2, 'the vertex has two bones now');
  near(at(sk, anim, 1), before, 'at the key');
  near(at(sk, anim, 0.5), halfway, 'between keys');
  // Vertices 1 and 2 kept their bones: their offsets are exactly what they were (now after vertex
  // 0's two pairs).
  const now = anim.deform[0].keys[1].value.vertices;
  assert.deepEqual([now.slice(4, 6), now.slice(6, 10)], kept);
});

test('a vertex that loses a bone keeps its corrective shape', () => {
  const sk = rig();
  const anim = corrective(sk);
  const att = sk.slots[0].attachments[0];
  const before = at(sk, anim, 1);
  editWeights(sk, 0, att, (state) => {
    state.weights[2] = [{ bone: sk.boneIndex('upper'), weight: 1 }];
  });
  assert.equal(anim.deform.length, 1);
  near(at(sk, anim, 1), before, 'at the key');
});

test('binding a mesh to bones keeps its corrective shapes', () => {
  const sk = rig({ weighted: false });
  const anim = corrective(sk);
  const att = sk.slots[0].attachments[0];
  const before = at(sk, anim, 1);
  const removed = bindMesh(sk, 0, att, [sk.boneIndex('upper'), sk.boneIndex('helper')]);
  assert.equal(removed, 0);
  assert.ok(att.weights, 'bound');
  near(at(sk, anim, 1), before, 'at the key');
});

test('removing a vertex still drops keys that can no longer match', () => {
  const sk = rig();
  const anim = corrective(sk);
  const att = sk.slots[0].attachments[0];
  const state = meshState(sk, 0, att);
  state.points.pop();
  state.uvs.pop();
  state.weights.pop();
  state.hull = 3;
  state.edges = null;
  const removed = writeMesh(sk, 0, att, state);
  assert.equal(removed, 1);
  assert.equal(anim.deform.length, 0);
});

/** The elbow with its corrective animation driven by a slider that is already on in the setup pose. */
function sliderRig() {
  const sk = rig();
  corrective(sk);
  const helper = sk.boneIndex('helper');
  sk.addBone(makeBone('driver', sk.boneIndex('upper'), transform(0, 0, 40), 10));
  sk.animations[0].bones.push({ bone: helper, rotate: [{ time: 0, value: 0, curve: 'linear' }, { time: 1, value: 30, curve: 'linear' }] });
  sk.extra = { ...sk.extra, constraints: [{ index: 0, data: { type: 'slider', name: 'bend', animation: 'bend', bone: 'driver', property: 'rotate', local: true, scale: 0.01 } }] };
  assert.ok(new Pose(sk).deform.size, 'the slider bends the mesh in the setup pose');
  return sk;
}

/** The mesh as shown with the driver bone turned `degrees` from its setup rotation. */
function bent(doc, degrees) {
  const anim = new Animation('probe', 1);
  anim.bones.push({ bone: doc.boneIndex('driver'), rotate: [{ time: 0, value: degrees, curve: 'linear' }] });
  return at(doc, anim, 0);
}

const BENDS = [-40, 0, 25, 60];

test('writing a mesh back unchanged leaves it exactly as it was, with a slider on in the setup pose', () => {
  const doc = sliderRig();
  const att = doc.slots[0].attachments[0];
  const before = structuredClone(att.weights);
  for (let n = 0; n < 3; n++) editWeights(doc, 0, att, () => {});
  assert.deepEqual(att.weights, before);
});

test('a weight edit moves no other vertex, and the edited one stays put in the setup pose', () => {
  const doc = sliderRig();
  const att = doc.slots[0].attachments[0];
  const before = BENDS.map((d) => bent(doc, d));
  editWeights(doc, 0, att, (s) => {
    s.weights[0] = [{ bone: doc.boneIndex('helper'), weight: 0.8 }, { bone: doc.boneIndex('upper'), weight: 0.2 }];
  });
  BENDS.forEach((d, i) => near(bent(doc, d).slice(1), before[i].slice(1), `at ${d}`));
  near(bent(doc, 0), before[1], 'setup pose');
});

test('moving a vertex moves it exactly as far as it was dragged, and only that one', () => {
  const doc = sliderRig();
  const att = doc.slots[0].attachments[0];
  const want = bent(doc, 0);
  for (const i of [0, 2]) {
    const state = meshState(doc, 0, att);
    state.points[i] = [state.points[i][0] + 7, state.points[i][1] - 3];
    want[i] = state.points[i].slice();
    writeMesh(doc, 0, att, state, { topology: false });
    near(bent(doc, 0), want, `after moving vertex ${i}`);
  }
});

test('adding a vertex keeps the others where they were bound', () => {
  const doc = sliderRig();
  const att = doc.slots[0].attachments[0];
  const before = structuredClone(att.weights);
  const state = meshState(doc, 0, att);
  const mid = (list) => [0, 1].map((k) => (list[0][k] + list[2][k]) / 2);
  state.points.push(mid(state.points));
  state.uvs.push(mid(state.uvs));
  state.weights.push([{ bone: doc.boneIndex('upper'), weight: 1 }]);
  writeMesh(doc, 0, att, state);
  assert.deepEqual(att.weights.slice(0, 4), before);
  // The new vertex sits halfway along the edge once the corrective shape is off.
  const pose = new Pose(doc);
  pose.deform.clear();
  const flat = pose.worldVertices(doc, 0, att);
  for (const k of [0, 1]) assert.ok(Math.abs(flat[8 + k] - (flat[k] + flat[4 + k]) / 2) < 1e-6);
});
