// SPDX-License-Identifier: MIT OR Apache-2.0
// Typing exact weights: typed values hold, the rest make room, and the total is always 100%.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shareWeight, weightRows, withoutBone } from '../src/editor/weightops.js';

const L = (...values) => values.flatMap((weight, bone) => (weight === null ? [] : [{ bone, weight }]));
const of = (list) => Object.fromEntries(list.map((w) => [w.bone, +w.weight.toFixed(6)]));
const sum = (list) => list.reduce((s, w) => s + w.weight, 0);

test('three values typed one after another all come out exact', () => {
  const locked = new Set();
  let list = L(0.2, 0.3, 0.5);
  for (const [bone, v] of [[0, 0.55], [1, 0.3], [2, 0.15]]) {
    list = shareWeight(list, bone, v, locked);
    locked.add(bone);
    assert.ok(Math.abs(sum(list) - 1) < 1e-12);
  }
  assert.deepEqual(of(list), { 0: 0.55, 1: 0.3, 2: 0.15 });
});

test('unlocked bones share the rest in proportion', () => {
  assert.deepEqual(of(shareWeight(L(0.2, 0.2, 0.6), 0, 0.6)), { 0: 0.6, 1: 0.1, 2: 0.3 });
});

test('locked values give way only when there is no room', () => {
  assert.deepEqual(of(shareWeight(L(0.5, 0.3, 0.2), 1, 0.4, new Set([0]))), { 0: 0.5, 1: 0.4, 2: 0.1 });
  assert.deepEqual(of(shareWeight(L(0.7, 0.3), 1, 0.5, new Set([0]))), { 0: 0.5, 1: 0.5 });
  assert.deepEqual(of(shareWeight(L(0.6, 0.2, 0.2), 1, 0.8, new Set([0]))), { 0: 0.15, 1: 0.8, 2: 0.05 });
});

test('adds a bone, removes one at 0, and never leaves a vertex without bones', () => {
  assert.deepEqual(of(shareWeight(L(1), 3, 0.25)), { 0: 0.75, 3: 0.25 });
  assert.deepEqual(of(shareWeight(L(0.4, 0.6), 0, 0)), { 1: 1 });
  assert.deepEqual(of(shareWeight(L(1), 0, 0.3)), { 0: 1 });
  assert.deepEqual(of(withoutBone(L(0.5, 0.25, 0.25), 0)), { 1: 0.5, 2: 0.5 });
  assert.deepEqual(of(withoutBone(L(1), 0)), { 0: 1 });
  assert.deepEqual(shareWeight(L(0.2, 0.3, 0.5), 1, 0.4).map((w) => w.bone), [0, 1, 2], 'the order of the bones is kept');
});

test('the table lists every bone of the selection, with averages where vertices differ', () => {
  const weights = [L(1), L(0.5, 0.5), L(0.5, 0.5)];
  assert.deepEqual(weightRows(weights, [1, 2]), [{ bone: 0, weight: 0.5, mixed: false }, { bone: 1, weight: 0.5, mixed: false }]);
  assert.deepEqual(weightRows(weights, [0, 1], [4]), [{ bone: 0, weight: 0.75, mixed: true }, { bone: 1, weight: 0.25, mixed: true }, { bone: 4, weight: 0, mixed: false }]);
});
