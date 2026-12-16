// SPDX-License-Identifier: MIT OR Apache-2.0
// PSD import: blend modes mapped to slot blends, timeline frame sequences joined into parts, and
// clipped layers baked into the layers they clip to.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { writePsd } from 'ag-psd';

import { averageLuminance, bakeClipped, bakesExactly, clipBases, frameNumber, psdBlend, psdParts } from '../src/editor/psdparts.js';
import { importPsd } from '../src/mcp/rigging.js';

test('blend modes slots draw are kept exactly, the rest get the closest', () => {
  assert.deepEqual(psdBlend('multiply'), { blend: 'multiply', exact: true });
  assert.deepEqual(psdBlend('linear dodge'), { blend: 'additive', exact: true });
  assert.deepEqual(psdBlend('screen'), { blend: 'screen', exact: true });
  assert.deepEqual(psdBlend('darken'), { blend: 'multiply', exact: false });
  assert.deepEqual(psdBlend('color dodge'), { blend: 'screen', exact: false });
  assert.equal(psdBlend('overlay', 0.9).blend, 'screen');
  assert.equal(psdBlend('overlay', 0.1).blend, 'multiply');
  assert.deepEqual(psdBlend('difference'), { blend: 'normal', exact: false });
});

test('luminance is weighted by alpha', () => {
  assert.ok(Math.abs(averageLuminance(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 0])) - 1) < 1e-9);
  assert.equal(averageLuminance(new Uint8ClampedArray([0, 0, 0, 0])), 0.5);
});

test('frame numbers', () => {
  assert.deepEqual(frameNumber('Torso_00002'), { base: 'Torso', number: 2 });
  assert.deepEqual(frameNumber('Hair Side 3'), { base: 'Hair Side', number: 3 });
  assert.equal(frameNumber('Head'), null);
  assert.equal(frameNumber('007'), null);
});

const pic = (name) => ({ name, x: 0, y: 0, width: 1, height: 1 });
const layer = (name, group, clip, extra = {}) => ({ name, group, hidden: false, blend: 'normal', clip, picture: pic(name), ...extra });
const frame = (i) => ({ start: i / 30, end: (i + 1) / 30 });
const whole = { start: 0, end: 0.1 };

test('layers taking turns on the timeline become one part and an animation', () => {
  const layers = [
    layer('Hood_BG', null, whole),
    layer('Torso_00000', 'Torso', frame(0)),
    layer('Torso_00001', 'Torso', frame(1)),
    layer('Torso_00002', 'Torso', frame(2)),
    layer('Eyes_Shade', null, whole, { blend: 'multiply' }),
    layer('Combined_00000', 'Combined', frame(0), { hidden: true }),
    layer('Combined_00001', 'Combined', frame(1), { hidden: true }),
  ];
  const parts = psdParts(layers, { duration: 0.1, fps: 30 }, 'Hatshepsut');
  assert.deepEqual(parts.slots.map((s) => s.name), ['Hood_BG', 'Torso', 'Eyes_Shade', 'Combined']);
  assert.deepEqual(parts.frames, ['Torso', 'Combined']);
  const torso = parts.slots[1];
  assert.deepEqual(torso.pictures.map((p) => p.name), ['Torso_00000', 'Torso_00001', 'Torso_00002']);
  assert.deepEqual(torso.shown, [0, 1, 2]);
  assert.deepEqual(parts.slots[0].shown, [0, 0, 0]);
  assert.equal(parts.slots[2].blend, 'multiply');
  assert.equal(parts.slots[3].hidden, true);
  assert.deepEqual(parts.animations, [{ name: 'Hatshepsut', steps: [{ frame: 0, time: 0 }, { frame: 1, time: 1 / 30 }, { frame: 2, time: 2 / 30 }], duration: 0.1, variant: null }]);
});

test('each frame shows its own picture: keys sit exactly on frame times', () => {
  const layers = [layer('Arm_00000', null, frame(0)), layer('Arm_00001', null, frame(1)), layer('Arm_00002', null, frame(2))];
  const { animations } = psdParts(layers, { duration: 0.1, fps: 30 });
  for (const { frame: f, time } of animations[0].steps) assert.equal(time, f / 30);
});

test('numbered layers that show together stay separate parts', () => {
  const layers = [layer('Hair_Side1', null, whole), layer('Hair_Side2', null, whole), layer('Hair_Side3', null, null)];
  const parts = psdParts(layers, { duration: 0.1, fps: 30 });
  assert.deepEqual(parts.slots.map((s) => s.name), ['Hair_Side1', 'Hair_Side2', 'Hair_Side3']);
  assert.deepEqual(parts.animations, []);
});

test('without a timeline nothing is joined or animated', () => {
  const layers = [layer('Arm_1', null, null), layer('Arm_2', null, null)];
  const parts = psdParts(layers, null);
  assert.equal(parts.slots.length, 2);
  assert.deepEqual(parts.animations, []);
});

test('a layer that appears part way through is hidden before', () => {
  const layers = [layer('Spark', null, { start: 1 / 30, end: 0.1 }), layer('Body', null, whole)];
  const parts = psdParts(layers, { duration: 0.1, fps: 30 });
  assert.deepEqual(parts.slots[0].shown, [-1, 0, 0]);
});

test('a part keeps its PSD group for the Draw order folders, unless it took the group name', () => {
  const layers = [layer('Arm_00000', 'Arm', frame(0)), layer('Arm_00001', 'Arm', frame(1)), layer('Eye', 'Face', null), layer('Mouth', 'Face', null)];
  const { slots } = psdParts(layers, { duration: 2 / 30, fps: 30 });
  assert.deepEqual(slots.map((s) => [s.name, s.group]), [['Arm', null], ['Eye', 'Face'], ['Mouth', 'Face']]);
});

/** A width x height picture filled with one RGBA colour, at (x, y). */
function fill(width, height, rgba, x = 0, y = 0) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(rgba, i * 4);
  return { data, width, height, x, y };
}
const px = (pic, x, y) => [...pic.slice((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];

test('clipped layers paint only inside the base, keeping its alpha', () => {
  // A 4x4 base: left half opaque red, right half transparent. The shade covers it all and more.
  const base = fill(4, 4, [200, 0, 0, 255], 10, 10);
  for (let y = 0; y < 4; y++) for (let x = 2; x < 4; x++) base.data.set([0, 0, 0, 0], (y * 4 + x) * 4);
  const shade = { ...fill(8, 8, [0, 0, 255, 255], 8, 8), mode: 'normal' };
  const out = bakeClipped(base, [shade]);
  assert.deepEqual(px(out, 0, 0), [0, 0, 255, 255]);
  assert.deepEqual(px(out, 3, 3), [0, 0, 0, 0]);
  assert.deepEqual(px(base.data, 0, 0), [200, 0, 0, 255], 'the base pixels are not changed');
});

test('clipped layers blend with their modes and opacity', () => {
  const base = fill(4, 4, [200, 100, 50, 128]);
  const half = (mode, rgba) => bakeClipped(base, [{ ...fill(4, 4, rgba), mode }]);
  assert.deepEqual(px(half('multiply', [128, 128, 128, 255]), 1, 1), [100, 50, 25, 128]);
  assert.deepEqual(px(half('screen', [255, 255, 255, 255]), 1, 1), [255, 255, 255, 128]);
  assert.deepEqual(px(half('normal', [0, 0, 0, 128]), 1, 1), [100, 50, 25, 128], 'half-transparent black over the colour');
  assert.deepEqual(px(half('luminosity', [255, 255, 255, 255]), 1, 1), [255, 255, 255, 128]);
  assert.equal(bakesExactly('soft light'), true);
  assert.equal(bakesExactly('dissolve'), false);
});

test('a clipped layer joins the nearest pixel layer below it in its group', () => {
  const e = (clipping, pixel = true) => ({ layer: { clipping }, pixel });
  assert.deepEqual(clipBases([e(false), e(true), e(true), e(false), e(true)]), [-1, 0, 0, -1, 3]);
  assert.deepEqual(clipBases([e(true), e(false, false), e(true)]), [-1, -1, -1], 'nothing below, or clipped to a group');
});

test('PSD import: images go into folders named after their nested groups', async () => {
  const layer = (name, left = 0, extra = {}) => ({ name, left, top: 0, imageData: fill(8, 8, [200, 100, 50, 255]), ...extra });
  const bytes = writePsd(
    {
      width: 40,
      height: 40,
      children: [
        layer('Body'),
        { name: 'Head', children: [layer('Face', 10), { name: ' Eyes ', children: [layer('Eye L', 20), layer('Eye R', 30)] }] },
      ],
    },
    { noBackground: true, generateThumbnail: false },
  );
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigby-psd-folders-'));
  const file = path.join(dir, 'folders.psd');
  await fs.writeFile(file, new Uint8Array(bytes));
  const { doc } = await importPsd(file);
  assert.deepEqual(Object.fromEntries(doc.images.map((i) => [i.name, i.folder ?? ''])), { Body: '', Face: 'Head', 'Eye L': 'Head/Eyes', 'Eye R': 'Head/Eyes' });
  await fs.rm(dir, { recursive: true, force: true });
});

test('PSD import: a clipped shading layer is baked into its base, not a part of its own', async () => {
  const layer = (name, rgba, left, top, w, h, extra = {}) => ({ name, left, top, imageData: fill(w, h, rgba), ...extra });
  const bytes = writePsd(
    {
      width: 40,
      height: 40,
      children: [
        layer('Body', [200, 150, 100, 255], 10, 10, 20, 20),
        layer('Shade', [128, 128, 128, 255], 0, 0, 40, 20, { clipping: true, blendMode: 'multiply' }),
        layer('Hat', [0, 0, 255, 255], 15, 0, 10, 10),
      ],
    },
    { noBackground: true, generateThumbnail: false },
  );
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigby-psd-clip-'));
  const file = path.join(dir, 'clip.psd');
  await fs.writeFile(file, new Uint8Array(bytes));
  const { doc, pixels } = await importPsd(file);
  assert.deepEqual(doc.slots.map((s) => s.name), ['Body', 'Hat']);
  const body = pixels.get('Body');
  const at = (x, y) => [...body.data.slice((y * body.width + x) * 4, (y * body.width + x) * 4 + 4)];
  assert.deepEqual(at(0, 0), [100, 75, 50, 255], 'shaded top half');
  assert.deepEqual(at(0, 15), [200, 150, 100, 255], 'unshaded bottom half');
  assert.equal(body.width, 20, 'the shade does not grow the part');
});
