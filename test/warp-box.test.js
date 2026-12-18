// SPDX-License-Identifier: MIT OR Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pointsInBox } from '../src/editor/warp.js';

test('a lattice box picks the points inside it, dragged from either corner', () => {
  const pts = [[0, 0], [10, 0], [20, 0], [0, 10], [10, 10], [20, 10]];
  assert.deepEqual(pointsInBox(pts, [-1, -1], [11, 11]), [0, 1, 3, 4]);
  assert.deepEqual(pointsInBox(pts, [21, 11], [9, -1]), [1, 2, 4, 5]);
  assert.deepEqual(pointsInBox(pts, [3, 3], [3, 3]), []);
});
