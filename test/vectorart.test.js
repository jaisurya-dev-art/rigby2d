// SPDX-License-Identifier: MIT OR Apache-2.0
// Vector art kept in the editor: the source is saved in work files only, and drawn as sharp as needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { makeAttachment, makeSlot, Skeleton } from '../src/core/model.js';
import { transform } from '../src/core/math.js';
import { Images } from '../src/editor/images.js';
import { applyVectorPaint, strokeOutline, vectorOf } from '../src/editor/vectorgeometry.js';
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

test('vector editing follows the attachment image and ignores bitmap and mask slots', () => {
  const doc = new Skeleton();
  const att = makeAttachment('part', 'source', transform(), 100, 80);
  doc.slots.push(makeSlot('slot', 0, att));
  const img = { name: 'source', width: 100, height: 80 };
  doc.images.push(img);
  assert.equal(vectorOf(doc, 0, 'part'), null);
  img.vector = '<svg/>';
  assert.deepEqual(vectorOf(doc, 0, 'part'), { att, img });
  att.type = 'mesh';
  assert.equal(vectorOf(doc, 0, 'part').img, img);
  att.type = 'clipping';
  assert.equal(vectorOf(doc, 0, 'part'), null);
  assert.equal(vectorOf(doc, 0, null), null);
});

test('brush pressure changes the outline, zoom preserves its on-screen width', () => {
  const stroke = (p, zoom) => strokeOutline([[0, 0, p], [25 / zoom, 0, p], [50 / zoom, 0, p]], 12, zoom);
  const width = (outline) => {
    const ys = outline.map(([, y]) => y);
    return Math.max(...ys) - Math.min(...ys);
  };
  assert.ok(width(stroke(0.9, 1)) > width(stroke(0.1, 1)));
  assert.equal(width(stroke(0.5, 1)), 4 * width(stroke(0.5, 4)));
  const dot = strokeOutline([[4, 5, 0.5]], 10, 2);
  assert.ok(dot.length > 2 && dot.flat().every(Number.isFinite));
});

test('undoing a vector edit drops the preview and restores the corresponding pixels', () => {
  const images = new Images();
  const original = {}, edited = {}, preview = {};
  images.insert('arm', original);
  images.insert('arm', edited, images.nextRev('arm'));
  images.setDisplay('arm', preview);
  assert.equal(images.display('arm'), preview);
  assert.equal(images.get('arm'), edited);
  images.syncRevs([{ name: 'arm' }]);
  assert.equal(images.display('arm'), original);
  assert.equal(images.nextRev('arm'), 2);
  images.syncRevs([{ name: 'arm', rev: 1 }]);
  assert.equal(images.display('arm'), edited);
});

test('a vector fill edit preserves individual strokes, and a width edit preserves the paints', () => {
  const style = { fill: 'gold', fillOn: true, stroke: 'blue', strokeOn: true, strokeWidth: 4 };
  const gradient = { type: 'gradient' };
  const a = { fillColor: 'red', strokeColor: 'green', strokeWidth: 2 };
  const b = { fillColor: 'white', strokeColor: null, strokeWidth: 0 };
  for (const shape of [a, b]) applyVectorPaint(shape, style, { fill: 'gold', fillOn: true });
  assert.deepEqual(a, { fillColor: 'gold', strokeColor: 'green', strokeWidth: 2 });
  assert.deepEqual(b, { fillColor: 'gold', strokeColor: null, strokeWidth: 0 });
  b.fillColor = gradient;
  for (const shape of [a, b]) applyVectorPaint(shape, style, { strokeWidth: 4, strokeOn: true });
  assert.deepEqual(a, { fillColor: 'gold', strokeColor: 'green', strokeWidth: 4 });
  assert.equal(b.fillColor, gradient);
  assert.equal(b.strokeColor, 'blue');
  assert.equal(b.strokeWidth, 4);
});
