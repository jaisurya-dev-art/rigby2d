// SPDX-License-Identifier: MIT OR Apache-2.0
// 2D blend weights (src/core/blend2d.js): the triangulation is fixed by point order, weights sum to
// 1, a point's own position gives it weight 1, and inputs outside the hull clamp onto it.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { directionalWeights, directions, freeformWeights, triangulate } from '../src/core/blend2d.js';

const close = (a, b) => assert.deepEqual(Array.from(a, (v) => Math.round(v * 1e6) / 1e6), b);
const weigh = (pts, x, y) => freeformWeights(pts, triangulate(pts), x, y, new Float64Array(pts.length));

// Idle in the middle and four directions: every point on one circle around the centre.
const CROSS = [
  [0, 0],
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

test('triangulation: four triangles around the centre, the square as the hull', () => {
  const { triangles, edges } = triangulate(CROSS);
  assert.deepEqual(triangles, [
    [0, 1, 2],
    [0, 1, 4],
    [0, 2, 3],
    [0, 3, 4],
  ]);
  assert.deepEqual(edges, [
    [1, 2],
    [1, 4],
    [2, 3],
    [3, 4],
  ]);
  // Four points on one circle: two triangles, the first diagonal by point order.
  const square = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  assert.deepEqual(triangulate(square).triangles, [
    [0, 1, 2],
    [0, 2, 3],
  ]);
});

test('freeform: barycentric inside, exact on points, clamped onto the hull outside', () => {
  for (let i = 0; i < CROSS.length; i++) {
    const w = weigh(CROSS, ...CROSS[i]);
    assert.equal(w[i], 1);
  }
  close(weigh(CROSS, 0.5, 0), [0.5, 0.5, 0, 0, 0]);
  close(weigh(CROSS, 0.25, 0.25), [0.5, 0.25, 0.25, 0, 0]);
  // Far to the right: clamps to [1, 0].
  close(weigh(CROSS, 5, 0), [0, 1, 0, 0, 0]);
  // Up and right, outside: onto the edge between right and up.
  close(weigh(CROSS, 1, 1), [0, 0.5, 0.5, 0, 0]);
  const w = weigh(CROSS, 0.3, -0.6);
  assert.ok(Math.abs(w.reduce((s, v) => s + v, 0) - 1) < 1e-12);
});

test('freeform with one point, two points and points on a line', () => {
  close(weigh([[3, 4]], 0, 0), [1]);
  close(weigh([[0, 0], [2, 0]], 0.5, 9), [0.75, 0.25]);
  // On a line, in any file order: the nearest stretch between neighbours.
  const line = [
    [2, 2],
    [0, 0],
    [1, 1],
  ];
  assert.deepEqual(triangulate(line).edges, [
    [0, 2],
    [2, 1],
  ]);
  close(weigh(line, 1.5, 1.5), [0.5, 0, 0.5]);
  close(weigh(line, -3, 0), [0, 1, 0]);
});

test('directional: angle between neighbours, length from the origin point', () => {
  const prep = directions(CROSS);
  assert.equal(prep.origin, 0);
  assert.deepEqual(
    prep.dirs.map((d) => d.index),
    [1, 2, 3, 4],
  );
  const w = new Float64Array(5);
  close(directionalWeights(prep, 0, 0, w), [1, 0, 0, 0, 0]);
  close(directionalWeights(prep, 0.5, 0, w), [0.5, 0.5, 0, 0, 0]);
  close(directionalWeights(prep, 3, 0, w), [0, 1, 0, 0, 0]);
  // Halfway in angle between right and up, at full length.
  close(directionalWeights(prep, Math.SQRT1_2, Math.SQRT1_2, w), [0, 0.5, 0.5, 0, 0]);
  // Between down (270°) and right (360°): the wrap.
  close(directionalWeights(prep, 1, -1, w), [0, 0.5, 0, 0, 0.5]);
  // Without an origin point, only the angle counts.
  const ring = directions(CROSS.slice(1));
  close(directionalWeights(ring, 0.01, 0, new Float64Array(4)), [1, 0, 0, 0]);
  close(directionalWeights(ring, 0, 0, new Float64Array(4)), [1, 0, 0, 0]);
});
