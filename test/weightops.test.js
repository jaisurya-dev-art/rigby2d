// SPDX-License-Identifier: MIT OR Apache-2.0
// Weight tools for bound meshes (#55).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { limitBones, mirrorName, mirrorWeights, normalizeWeights, pruneWeights, setWeight, smoothWeights } from '../src/editor/weightops.js';

const sum = (list) => list.reduce((s, w) => s + w.weight, 0);
const weightOf = (list, bone) => list.find((w) => w.bone === bone)?.weight ?? 0;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('normalize makes weights add up to 1', () => {
  const w = [[{ bone: 0, weight: 2 }, { bone: 1, weight: 2 }], [{ bone: 0, weight: 0 }]];
  normalizeWeights(w);
  close(weightOf(w[0], 0), 0.5);
  close(sum(w[1]), 1);
});

test('prune drops small weights but always keeps a bone', () => {
  const w = [
    [{ bone: 0, weight: 0.9 }, { bone: 1, weight: 0.08 }, { bone: 2, weight: 0.02 }],
    [{ bone: 0, weight: 0.04 }, { bone: 1, weight: 0.03 }],
  ];
  pruneWeights(w, 0.05);
  assert.deepEqual(w[0].map((x) => x.bone), [0, 1]);
  close(sum(w[0]), 1);
  assert.deepEqual(w[1], [{ bone: 0, weight: 1 }]);
});

test('limit keeps the heaviest bones per vertex', () => {
  const w = [[0.1, 0.4, 0.2, 0.25, 0.05].map((weight, bone) => ({ bone, weight }))];
  limitBones(w, 2);
  assert.deepEqual(w[0].map((x) => x.bone).sort(), [1, 3]);
  close(sum(w[0]), 1);
});

test('smooth blends with neighbours and respects the selection', () => {
  // A strip of 3 vertices: 0 - 1 - 2, all bone 0 except the middle on bone 1.
  const w = [[{ bone: 0, weight: 1 }], [{ bone: 1, weight: 1 }], [{ bone: 0, weight: 1 }]];
  smoothWeights(w, [0, 1, 2], 0.5, 1, new Set([1]));
  close(weightOf(w[1], 0), 0.5);
  close(weightOf(w[1], 1), 0.5);
  assert.deepEqual(w[0], [{ bone: 0, weight: 1 }], 'unselected vertices stay');
});

test('an exact weight scales the other bones to fill the rest', () => {
  const w = [[{ bone: 0, weight: 0.5 }, { bone: 1, weight: 0.3 }, { bone: 2, weight: 0.2 }], [{ bone: 0, weight: 1 }]];
  setWeight(w, 0, 0.8);
  close(weightOf(w[0], 0), 0.8);
  close(weightOf(w[0], 1), 0.12);
  close(weightOf(w[0], 2), 0.08);
  assert.deepEqual(w[1], [{ bone: 0, weight: 1 }], 'with no other bone the weight stays whole');
  setWeight(w, 2, 0);
  close(weightOf(w[0], 2), 0);
  close(sum(w[0]), 1);
});

test('mirrored bone names', () => {
  for (const [a, b] of [['arm_l', 'arm_r'], ['L_hand', 'R_hand'], ['leg.L', 'leg.R'], ['upperLeftArm', 'upperRightArm'], ['footR', 'footL'], ['hair', 'hair'], ['spine', 'spine']]) {
    assert.equal(mirrorName(a), b);
    assert.equal(mirrorName(b), a);
  }
});

test('mirror copies one side onto the other with bones swapped', () => {
  const names = ['root', 'arm_l', 'arm_r'];
  const points = [[-10, 0], [10, 0], [0, 5]];
  const w = [[{ bone: 0, weight: 1 }], [{ bone: 2, weight: 0.75 }, { bone: 0, weight: 0.25 }], [{ bone: 0, weight: 1 }]];
  const n = mirrorWeights(points, w, names, 0, true);
  assert.equal(n, 1);
  close(weightOf(w[0], 1), 0.75);
  close(weightOf(w[0], 0), 0.25);
  assert.deepEqual(w[2], [{ bone: 0, weight: 1 }], 'vertices on the axis stay');
});
