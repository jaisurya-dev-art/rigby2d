// SPDX-License-Identifier: MIT OR Apache-2.0
// Vector art kept in the editor: the source is saved in work files only, and drawn as sharp as needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Skeleton } from '../src/core/model.js';
import { writeSkeletonJson } from '../src/core/interop.js';
import { VECTOR_MAX_SIDE, hash, vectorScale } from '../src/editor/vectorart.js';

test('the on-screen resolution is the zoom rounded up to a power of two, within the size limit', () => {
  assert.equal(vectorScale(0.5, 100, 100), 1);
  assert.equal(vectorScale(1, 100, 100), 1);
  assert.equal(vectorScale(1.3, 100, 100), 2);
  assert.equal(vectorScale(5, 100, 100), 8);
  assert.equal(vectorScale(100, 100, 100), 16);
  assert.ok(vectorScale(16, 1000, 300) * 1000 <= VECTOR_MAX_SIDE);
});

test('a vector source is kept in work files and undo, never in exports', () => {
  const doc = new Skeleton();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
  doc.images.push({ name: 'head', path: 'head.png', width: 10, height: 10, vector: svg });
  const back = Skeleton.fromObject(JSON.parse(doc.toSnapshot()));
  assert.equal(back.images[0].vector, svg);
  assert.ok(!JSON.stringify(writeSkeletonJson(doc)).includes('circle'));
  assert.notEqual(hash(svg), hash(svg.replace('r="4"', 'r="3"')));
});
