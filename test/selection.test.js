// SPDX-License-Identifier: MIT OR Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Skeleton } from '../src/core/model.js';
import { addIk } from '../src/core/constraintdata.js';
import { firstPaintBone, selectionExists } from '../src/editor/selection.js';

const rig = () =>
  Skeleton.fromObject({
    name: 'rig',
    bones: [{ name: 'root', parent: null }, { name: 'arm', parent: 0, length: 50 }, { name: 'target', parent: 0 }],
    slots: [],
    animations: [],
    images: [],
  });

test('a constraint that undo took away is no longer selected', () => {
  const doc = rig();
  const before = doc.toSnapshot();
  addIk(doc, { name: 'arm-ik', bones: [1], target: 2 });
  assert.equal(selectionExists(doc, { constraint: 'arm-ik' }), true);
  const undone = Skeleton.fromObject(JSON.parse(before));
  assert.equal(selectionExists(undone, { constraint: 'arm-ik' }), false);
});

test('selections that still exist are kept', () => {
  const doc = rig();
  assert.equal(selectionExists(doc, null), true);
  assert.equal(selectionExists(doc, { bone: 2 }), true);
  assert.equal(selectionExists(doc, { bone: 3 }), false);
  assert.equal(selectionExists(doc, { slot: 0 }), false);
  assert.equal(selectionExists(doc, { skin: 'default' }), true);
  assert.equal(selectionExists(doc, { skin: 'gone' }), false);
  assert.equal(selectionExists(doc, { event: 'gone' }), false);
});

test('painting weights starts with the last selected bone when it moves the mesh', () => {
  const doc = rig();
  const mesh = { type: 'mesh', weights: [[{ bone: 0, weight: 1 }], [{ bone: 0, weight: 0.5 }, { bone: 1, weight: 0.5 }]] };
  assert.equal(firstPaintBone(doc, mesh, 'arm'), 1);
  assert.equal(firstPaintBone(doc, mesh, null), 0);
  assert.equal(firstPaintBone(doc, mesh, 'target'), 0); // painting must not add a bone by accident
  assert.equal(firstPaintBone(doc, mesh, 'gone'), 0);
  assert.equal(firstPaintBone(doc, { type: 'mesh', vertices: [] }, 'arm'), null);
  assert.equal(firstPaintBone(doc, null, 'arm'), null);
});
