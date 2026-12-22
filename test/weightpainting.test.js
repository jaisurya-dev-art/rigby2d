// SPDX-License-Identifier: MIT OR Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identityTransform } from '../src/core/math.js';
import { paintWeights } from '../src/core/meshgeom.js';
import { makeBone, makeSlot, Skeleton } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { setWeight } from '../src/editor/weightops.js';
import { bindMesh, meshState, unbindMesh, writeMesh } from '../src/editor/meshdata.js';

test('one stroke covers gaps and has the same strength at any pointer event rate', () => {
  const points = [[0, 0], [0, 5], [0, 10]];
  const paint = (xs) => {
    const weights = points.map(() => [{ bone: 1, weight: 1 }]);
    const stroke = {};
    for (const x of xs) paintWeights(points, weights, 2, [x, 0], 10, 0.125, false, stroke);
    return weights;
  };
  const w = paint([-20, 20]);
  assert.deepEqual(w, paint(Array.from({ length: 41 }, (_, i) => i - 20)));
  assert.deepEqual(w, paint(Array(60).fill(0)));
  assert.equal(w[0][1].weight, 0.125);
  assert.equal(w[1][1].weight, 0.0625);
  assert.equal(w[2].length, 1);
  const subtract = {};
  for (let i = 0; i < 10; i++) paintWeights(points, w, 2, [0, 0], 10, 0.5, true, subtract);
  assert.equal(w[0][1].weight, 0.0625);
});

test('setting an exact weight keeps the order used by deform keys', () => {
  const weights = [[{ bone: 1, weight: 0.6 }, { bone: 2, weight: 0.4 }]];
  setWeight(weights, 2, 0.75);
  assert.deepEqual(weights[0], [{ bone: 1, weight: 0.25 }, { bone: 2, weight: 0.75 }]);
});

test('painting a fifth bone works without silently pruning the others', () => {
  const w = [[0, 1, 2, 3].map((bone) => ({ bone, weight: 0.25 }))];
  assert.deepEqual(paintWeights([[0, 0]], w, 4, [0, 0], 10, 0.125), [0]);
  assert.deepEqual(w[0].map((v) => v.bone), [0, 1, 2, 3, 4]);
  assert.equal(w[0][4].weight, 0.125);
  assert.equal(w[0].reduce((sum, v) => sum + v.weight, 0), 1);
});

test('a saturated, absent or sole influence does not cause a spurious edit', () => {
  const w = [[{ bone: 1, weight: 1 }]];
  for (const [bone, subtract] of [[1, false], [2, true], [1, true]]) {
    assert.deepEqual(paintWeights([[0, 0]], w, bone, [0, 0], 10, 0.5, subtract), []);
  }
});

test('binding and painting preserve setup positions and move vertices proportionally in a test pose', () => {
  const doc = new Skeleton();
  for (const x of [0, 100]) doc.bones.push(makeBone('bone' + x, 0, { ...identityTransform(), x }, 10));
  const mesh = { type: 'mesh', name: 'cloth', vertices: [0, 0, 100, 0, 0, 10], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2], hull: 3 };
  doc.slots.push(makeSlot('slot', 0, mesh));
  const before = meshState(doc, 0, mesh).points;
  bindMesh(doc, 0, mesh, [2, 1]);
  const state = meshState(doc, 0, mesh);
  assert.deepEqual(state.points, before);
  assert.deepEqual(state.weights.map((list) => list[0].bone), [1, 2, 1]);
  paintWeights(state.points, state.weights, 2, [0, 0], 5, 0.25);
  const untouched = mesh.weights[1];
  writeMesh(doc, 0, mesh, state, { topology: false, painted: new Set([0]) });
  assert.equal(mesh.weights[1], untouched);
  assert.deepEqual(meshState(doc, 0, mesh).points, before);
  const pose = new Pose(doc);
  pose.local[2].y += 40;
  pose.updateWorld(doc);
  assert.deepEqual(pose.worldVertices(doc, 0, mesh), [0, 10, 100, 40, ...before[2]]);
  unbindMesh(doc, 0, mesh);
  assert.deepEqual(meshState(doc, 0, mesh).points, before);
});
