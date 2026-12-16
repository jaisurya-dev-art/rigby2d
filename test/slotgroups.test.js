// SPDX-License-Identifier: MIT OR Apache-2.0
// Slot groups: folders in the Draw order list, kept in work files only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { transform } from '../src/core/math.js';
import { Skeleton, makeAttachment, makeBone, makeSlot } from '../src/core/model.js';
import { renameSlotRefs } from '../src/core/constraintdata.js';
import { addToGroup, createGroup, groupColor, groupOf, groupSlots, placeSlots, pruneGroups, stepGroup, ungroupSlots } from '../src/editor/slotgroups.js';
import { writeSkeletonJson } from '../src/core/interop.js';

function rig(names = ['a', 'b', 'c', 'd', 'e']) {
  const doc = new Skeleton();
  doc.addBone(makeBone('arm', 0, transform(), 50));
  for (const name of names) doc.slots.push(makeSlot(name, 0, makeAttachment(name, name, transform(), 10, 10)));
  return doc;
}
const order = (doc) => doc.slots.map((s) => s.name).join('');

test('placing slots keeps their order and puts them in front of a slot', () => {
  const doc = rig();
  assert.deepEqual(placeSlots(doc, [0, 3], 4), [3, 4]);
  assert.equal(order(doc), 'bcead');
  const back = rig();
  placeSlots(back, [2, 4], null);
  assert.equal(order(back), 'ceabd');
});

test('a group gathers its slots behind its frontmost one', () => {
  const doc = rig();
  const g = createGroup(doc, [0, 3]);
  assert.equal(g.name, 'Group');
  assert.equal(order(doc), 'bcade');
  assert.deepEqual(groupSlots(doc, g), [2, 3]);
  assert.equal(groupOf(doc, 2), g);
  assert.equal(groupOf(doc, 0), null);
  assert.equal(createGroup(doc, [4]).name, 'Group 2');
});

test('keys and clipping ends follow the slots a group moves', () => {
  const doc = rig();
  doc.slots[1].attachments.push({ type: 'clipping', name: 'mask', vertices: [0, 0, 1, 0, 1, 1], vertexCount: 3, end: 4 });
  createGroup(doc, [0, 4]);
  // e is the group's front, so a moves up next to it.
  assert.equal(order(doc), 'bcdae');
  assert.equal(doc.slots[doc.slotIndex('b')].attachments[1].end, doc.slotIndex('e'));
});

test('adding to a group puts the slot at its front; ungrouping keeps the order', () => {
  const doc = rig();
  const g = createGroup(doc, [1, 2]);
  addToGroup(doc, 4, g);
  assert.equal(order(doc), 'abced');
  assert.deepEqual(g.slots, ['b', 'c', 'e']);
  ungroupSlots(doc, [doc.slotIndex('c')]);
  assert.deepEqual(g.slots, ['b', 'e']);
  assert.equal(order(doc), 'abced');
});

test('a group steps past a whole neighbouring group', () => {
  const doc = rig();
  const g1 = createGroup(doc, [0, 1], 'low');
  createGroup(doc, [2, 3], 'high');
  stepGroup(doc, g1, 1);
  assert.equal(order(doc), 'cdabe');
  stepGroup(doc, g1, 1);
  assert.equal(order(doc), 'cdeab');
  stepGroup(doc, g1, -1);
  assert.equal(order(doc), 'cdabe');
});

test('groups survive save and undo, follow renames, and never reach exports', () => {
  const doc = rig();
  createGroup(doc, [1, 2], 'Hair');
  const back = Skeleton.fromObject(JSON.parse(doc.toSnapshot()));
  assert.deepEqual(back.slotGroups, [{ name: 'Hair', slots: ['b', 'c'] }]);
  renameSlotRefs(back, 'b', 'fringe');
  assert.deepEqual(back.slotGroups[0].slots, ['fringe', 'c']);
  assert.ok(!JSON.stringify(writeSkeletonJson(doc)).includes('Hair'));
  back.slots.splice(back.slotIndex('c'), 1);
  back.slots.splice(back.slotIndex('fringe'), 1);
  pruneGroups(back);
  assert.deepEqual(back.slotGroups, []);
});

test('a group color is saved, and nested groups without one show the color around them', () => {
  const doc = new Skeleton();
  doc.slotGroups = [{ name: 'Head', slots: [], color: 'green' }, { name: 'Eyes', slots: [], parent: 'Head' }];
  assert.equal(groupColor(doc, doc.slotGroups[1]), 'green');
  doc.slotGroups[1].color = 'blue';
  assert.equal(groupColor(doc, doc.slotGroups[1]), 'blue');
  const back = Skeleton.fromObject(JSON.parse(doc.toSnapshot()));
  assert.deepEqual(back.slotGroups.map((g) => g.color), ['green', 'blue']);
});
