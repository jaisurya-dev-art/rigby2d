// SPDX-License-Identifier: MIT OR Apache-2.0
// Deleting parts frees their image names, and re-importing art keeps it where it was drawn.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { transform } from '../src/core/math.js';
import { Skeleton, makeAttachment, makeSlot } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { deleteImages, dropUnusedImages, refitAttachments, removeUnusedImages, usedImages } from '../src/editor/io.js';
import { Images } from '../src/editor/images.js';

function rig() {
  const doc = new Skeleton();
  for (const [name, w, h] of [['Head', 40, 30], ['Arm', 20, 50]]) {
    doc.images.push({ name, path: null, width: w, height: h });
    doc.slots.push(makeSlot(name, 0, makeAttachment(name, name, transform(10, 20, 0), w, h)));
  }
  doc.images.push({ name: 'Spare', path: null, width: 8, height: 8 }); // never used by a part
  return doc;
}

test('deleting a part removes its image, so importing again reuses the name', () => {
  const doc = rig();
  const before = usedImages(doc);
  doc.removeSlot(doc.slots.findIndex((s) => s.name === 'Head'));
  assert.deepEqual(dropUnusedImages(doc, before), ['Head']);
  assert.deepEqual(doc.images.map((i) => i.name), ['Arm', 'Spare']);
});

test('an image a film emitter still shows is kept', () => {
  const doc = rig();
  doc.film = { emitters: [{ image: 'Head' }] };
  const before = usedImages(doc);
  doc.removeSlot(doc.slots.findIndex((s) => s.name === 'Head'));
  assert.deepEqual(dropUnusedImages(doc, before), []);
});

test('remove unused images drops only images nothing shows', () => {
  const doc = rig();
  assert.deepEqual(removeUnusedImages(doc), ['Spare']);
  assert.deepEqual(removeUnusedImages(doc), []);
});

test('deleting images keeps the ones a part still uses', () => {
  const doc = rig();
  assert.deepEqual(deleteImages(doc, ['Head', 'Spare', 'Missing']), { removed: ['Spare'], kept: ['Head'] });
  assert.deepEqual(doc.images.map((i) => i.name), ['Head', 'Arm']);
});

test('image revision and PSD position survive a work file round trip', () => {
  const doc = rig();
  Object.assign(doc.images[0], { rev: 2, source: { x: 5, y: 7 } });
  const back = Skeleton.fromJson(doc.toJson());
  assert.deepEqual(back.images[0], { name: 'Head', path: null, width: 40, height: 30, rev: 2, source: { x: 5, y: 7 } });
  assert.deepEqual(back.images[1], { name: 'Arm', path: null, width: 20, height: 50 });
});

test('undo finds the pixels of each image revision', () => {
  const images = new Images();
  const a = { width: 1, height: 1 };
  const b = { width: 2, height: 2 };
  images.insert('Head', a);
  assert.equal(images.nextRev('Head'), 1);
  images.insert('Head', b, 1);
  assert.equal(images.get('Head'), b);
  assert.equal(images.syncRevs([{ name: 'Head' }]), true);
  assert.equal(images.get('Head'), a);
  images.syncRevs([{ name: 'Head', rev: 1 }]);
  assert.equal(images.get('Head'), b);
});

/** World position of a region's image pixel (px, py), measured from the image's top-left. */
function pixelWorld(doc, slot, px, py) {
  const att = doc.slots[slot].attachments[0];
  const local = [(px / doc.images[slot].width - 0.5) * att.width, (0.5 - py / doc.images[slot].height) * att.height];
  return new Pose(doc).attachmentWorld(doc, slot, att).apply(local);
}

test('a region that grew keeps its old pixels where they were, even turned and scaled', () => {
  const doc = rig();
  const att = doc.slots[0].attachments[0];
  Object.assign(att.offset, { rotation: 30, scale_x: 2, scale_y: 0.5 });
  // The old pixel (12, 9) is the new pixel (12 + 6, 9 + 4): the layer grew 6 left and 4 up.
  const was = pixelWorld(doc, 0, 12, 9);
  refitAttachments(doc, 'Head', { width: 40, height: 30 }, 50, 40, -6, -4);
  doc.images[0].width = 50;
  doc.images[0].height = 40;
  const now = pixelWorld(doc, 0, 18, 13);
  assert.ok(Math.abs(was[0] - now[0]) < 1e-9 && Math.abs(was[1] - now[1]) < 1e-9, `${was} vs ${now}`);
});

test('a mesh keeps its vertices and gets UVs for the new image', () => {
  const doc = rig();
  doc.slots[1].attachments[0] = { name: 'Arm', type: 'mesh', image: 'Arm', color: [1, 1, 1, 1], uvs: [0, 0, 1, 0, 1, 1], triangles: [0, 1, 2], hull: 3, vertices: [0, 0, 20, 0, 20, -50], weights: null, width: 20, height: 50 };
  refitAttachments(doc, 'Arm', { width: 20, height: 50 }, 30, 50, -10, 0);
  const uvs = doc.slots[1].attachments[0].uvs;
  // Old pixel x 0 is new pixel x 10 of 30; old x 20 is new x 30.
  assert.deepEqual(uvs.map((v) => Math.round(v * 1e9) / 1e9), [1 / 3, 0, 1, 0, 1, 1].map((v) => Math.round(v * 1e9) / 1e9));
  assert.equal(doc.slots[1].attachments[0].width, 30);
});
