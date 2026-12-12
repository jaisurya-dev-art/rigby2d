// SPDX-License-Identifier: MIT OR Apache-2.0
// Adding an empty slot from the tree, and a clipping mask that clips one slot.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { transform } from '../src/core/math.js';
import { Skeleton, makeAttachment, makeBone, makeSlot } from '../src/core/model.js';
import { newSlot } from '../src/editor/slotops.js';

function rig() {
  const doc = new Skeleton();
  doc.addBone(makeBone('arm', 0, transform(), 50));
  for (const name of ['back', 'sleeve', 'front']) doc.slots.push(makeSlot(name, name === 'sleeve' ? 1 : 0, makeAttachment(name, name, transform(), 10, 10)));
  return doc;
}

test('a new slot goes on its bone, drawn in front, with no attachment', () => {
  const doc = rig();
  assert.equal(newSlot(doc, { bone: 1 }), 3);
  assert.deepEqual([doc.slots[3].name, doc.slots[3].bone, doc.slots[3].attachment], ['arm-slot', 1, null]);
});

test('behind a slot, the new slot is drawn just behind it', () => {
  const doc = rig();
  assert.equal(newSlot(doc, { bone: 1, behind: 1 }), 1);
  assert.deepEqual(doc.slots.map((s) => s.name), ['back', 'arm-slot', 'sleeve', 'front']);
});

test('a clipping mask clips only the slot it was made for, and keeps that after reordering', () => {
  const app = { doc: rig() };
  newSlot(app.doc, { bone: 1, behind: 1, mask: true });
  const mask = app.doc.slots[1];
  assert.equal(mask.name, 'sleeve-mask');
  assert.equal(mask.attachments[0].type, 'clipping');
  assert.equal(mask.attachment, 'sleeve-mask');
  // It starts around the sleeve's picture (10x10 at the bone), so nothing disappears.
  assert.deepEqual(mask.attachments[0].vertices, [-5, 5, 5, 5, 5, -5, -5, -5]);
  assert.equal(app.doc.slots[mask.attachments[0].end].name, 'sleeve');
  // The end follows its slot when the draw order changes.
  app.doc.moveSlot(3, 0);
  assert.equal(app.doc.slots[app.doc.slots[2].attachments[0].end].name, 'sleeve');
});

test('slot names stay unique', () => {
  const app = { doc: rig() };
  newSlot(app.doc, { bone: 0 });
  newSlot(app.doc, { bone: 0 });
  assert.deepEqual(app.doc.slots.slice(3).map((s) => s.name), ['root-slot', 'root-slot2']);
});
