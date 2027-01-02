// SPDX-License-Identifier: MIT OR Apache-2.0

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAtlas } from '../src/core/atlas.js';
import { Skeleton, makeSlot } from '../src/core/model.js';
import { maskMeshImage } from '../src/editor/atlasmask.js';
import { unpackAtlas } from '../src/editor/defold.js';

const texture = (width = 32, height = 32) => ({ width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => [40, 80, 120, 255][i % 4]) });
const region = (name, x, y, w = 16, h = 16, rotate = 0) => `${name}\nbounds: ${x}, ${y}, ${w}, ${h}\nrotate: ${rotate}\n`;
const atlasOf = (regions, rest = '') => parseAtlas(`sheet.png\nsize: 32, 32\nfilter: Linear, Linear\n${regions}${rest}`);
const pages = () => new Map([['sheet.png', texture()], ['second.png', texture()]]);
const rig = (...names) => {
  const doc = new Skeleton();
  doc.slots = [makeSlot('part', 0, null)];
  doc.slots[0].attachments = names.map((name) => ({ name, image: name, type: 'mesh', uvs: [0, 0, 0.25, 0, 0, 0.25], triangles: [0, 1, 2] }));
  return doc;
};
const alpha = (image, x, y) => image.rgba[(y * image.width + x) * 4 + 3];

test('ordinary rectangle atlases retain artwork beyond the current mesh for later editing', () => {
  const atlas = atlasOf(region('part', 0, 0) + region('touching', 16, 0));
  const raw = unpackAtlas(atlas, pages()).get('part');
  const got = unpackAtlas(atlas, pages(), rig('part')).get('part');
  assert.equal(alpha(got, 15, 15), 255, 'unused artwork is retained');
  assert.deepEqual(got.rgba, raw.rgba, 'edge-touching rectangles do not trigger masking');
});

test('only overlapping regions on the same page are masked, not every region on that page', () => {
  const atlas = atlasOf(region('part', 0, 0) + region('neighbor', 8, 0) + region('isolated', 24, 0, 8, 16), `\nsecond.png\nsize: 32, 32\nfilter: Linear, Linear\n${region('other-page', 0, 0)}`);
  const got = unpackAtlas(atlas, pages(), rig('part', 'isolated', 'other-page'));
  assert.equal(alpha(got.get('part'), 15, 15), 0, 'overlapping rectangle is cleaned');
  assert.equal(alpha(got.get('isolated'), 7, 15), 255, 'nonoverlapping image on a polygon page stays intact');
  assert.equal(alpha(got.get('other-page'), 15, 15), 255, 'same coordinates on another page do not overlap');
});

test('overlap uses rotated packed footprints rather than upright region dimensions', () => {
  const atlas = atlasOf(region('part', 0, 0, 2, 8, 90) + region('neighbor', 6, 0, 2, 2));
  const got = unpackAtlas(atlas, pages(), rig('part')).get('part');
  assert.equal(alpha(got, 1, 7), 0, 'the 8 by 2 rotated footprint overlaps its neighbor');
  const touching = atlasOf(region('part', 0, 0, 2, 8, 90) + region('neighbor', 0, 2, 2, 2));
  const raw = unpackAtlas(touching, pages()).get('part');
  assert.deepEqual(unpackAtlas(touching, pages(), rig('part')).get('part').rgba, raw.rgba, 'rotated footprints touching at an edge stay intact');
});

test('a one-texel gutter keeps pixel-aligned mesh edges opaque under bilinear filtering', () => {
  const triangles = [[0.25, 0.25, 0.75, 0.25, 0.75, 0.75], [0.25, 0.25, 0.75, 0.75, 0.25, 0.75]];
  const image = texture(16, 16);
  const before = image.data.slice();
  maskMeshImage(image.data, 16, 16, triangles);
  // At a texel boundary, linear sampling averages the two neighboring texel centers.
  const bilinearAlpha = (x, y) => {
    const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5);
    const fx = x - 0.5 - x0, fy = y - 0.5 - y0;
    const a = (dx, dy) => image.data[((y0 + dy) * 16 + x0 + dx) * 4 + 3];
    return (a(0, 0) * (1 - fx) + a(1, 0) * fx) * (1 - fy) + (a(0, 1) * (1 - fx) + a(1, 1) * fx) * fy;
  };
  for (const [x, y] of [[4, 8], [12, 8], [8, 4], [8, 12], [4, 4], [12, 12]]) assert.equal(bilinearAlpha(x, y), 255, `edge ${x},${y}`);
  for (const [x, y] of [[3, 8], [12, 8], [8, 3], [8, 12], [3, 3], [12, 12]]) {
    const i = (y * 16 + x) * 4;
    assert.deepEqual(image.data.slice(i, i + 4), before.slice(i, i + 4), 'gutter retains the original color and alpha');
  }
  assert.equal(image.data[(8 * 16 + 2) * 4 + 3], 0, 'two texels outside are cleared');
  assert.equal(image.data[(8 * 16 + 13) * 4 + 3], 0, 'padding stays exactly one texel');
});

test('the one-texel gutter clips safely at image borders', () => {
  const image = texture(4, 4);
  maskMeshImage(image.data, 4, 4, [[0, 0, 0.5, 0, 0, 0.5]]);
  assert.equal(image.data[3], 255);
  assert.equal(image.data[(3 * 4 + 3) * 4 + 3], 0);
  assert.equal(image.data.length, 64);
});
