// SPDX-License-Identifier: MIT OR Apache-2.0

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { parseAtlas } from '../src/core/atlas.js';
import { writeSkeletonBinary } from '../src/core/binary.js';
import { Skeleton, makeSlot } from '../src/core/model.js';
import { toWorkfile } from '../src/cli/project.js';
import { imageMeshTriangles, maskMeshImage } from '../src/editor/atlasmask.js';
import { unpackAtlas } from '../src/editor/defold.js';
import { unzip } from '../src/editor/zip.js';
import { decodePng, encodePng } from '../src/mcp/png.js';
import { projectImages } from '../src/mcp/tools.js';

const mesh = (name, image, uvs = [0, 0, 1, 0, 0, 1], triangles = [0, 1, 2]) => ({ name, image, type: 'mesh', uvs, triangles });
const rig = (...attachments) => {
  const doc = new Skeleton();
  doc.slots = [makeSlot('part', 0, null)];
  doc.slots[0].attachments = attachments;
  return doc;
};
const picture = (width, height) => ({ width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => [40, 80, 120, 200][i % 4]) });
const pixel = (rgba, width, x, y) => [...rgba.slice((y * width + x) * 4, (y * width + x + 1) * 4)];
const rectangle = (x0, y0, x1, y1) => [[x0, y0, x1, y0, x1, y1], [x0, y0, x1, y1, x0, y1]];

test('mesh mask follows triangle union, preserving holes and concavities rather than a hull', () => {
  const triangles = [...rectangle(0, 0, 1, 0.25), ...rectangle(0, 0.75, 1, 1), ...rectangle(0, 0.25, 0.25, 0.75), ...rectangle(0.75, 0.25, 1, 0.75)];
  const image = picture(8, 8);
  maskMeshImage(image.data, 8, 8, triangles);
  assert.deepEqual(pixel(image.data, 8, 3, 3), [0, 0, 0, 0], 'hole');
  assert.deepEqual(pixel(image.data, 8, 0, 3), [40, 80, 120, 200], 'left border');
  assert.deepEqual(pixel(image.data, 8, 7, 3), [40, 80, 120, 200], 'right border');
  const concave = picture(8, 8);
  maskMeshImage(concave.data, 8, 8, [...rectangle(0, 0, 0.25, 1), ...rectangle(0, 0.75, 1, 1)]);
  assert.deepEqual(pixel(concave.data, 8, 6, 2), [0, 0, 0, 0]);
  assert.deepEqual(pixel(concave.data, 8, 6, 7), [40, 80, 120, 200]);
});

test('both windings preserve partially covered edge texels and their original alpha', () => {
  const triangle = [0.01, 0.01, 0.99, 0.01, 0.01, 0.99];
  const a = picture(8, 8), b = picture(8, 8);
  maskMeshImage(a.data, 8, 8, [triangle]);
  maskMeshImage(b.data, 8, 8, [[...triangle.slice(4), ...triangle.slice(2, 4), ...triangle.slice(0, 2)]]);
  assert.deepEqual(a.data, b.data);
  assert.deepEqual(pixel(a.data, 8, 7, 0), [40, 80, 120, 200]);
  assert.deepEqual(pixel(a.data, 8, 7, 7), [0, 0, 0, 0]);
});

test('meshes sharing an image combine all skins and do not depend on weights or active skin', () => {
  const a = mesh('a', 'shared', [0, 0, 0.5, 0, 0, 0.5]);
  a.weights = [[{ bone: 0, x: 0, y: 0, weight: 1 }]];
  const doc = rig(a);
  doc.skins = [{ name: 'hidden', slots: [{ slot: 0, attachments: [mesh('b', 'shared', [0.5, 1, 1, 0.5, 1, 1])] }] }];
  const before = JSON.stringify(doc);
  const triangles = imageMeshTriangles(doc).get('shared');
  assert.equal(triangles.length, 2);
  const image = picture(8, 8);
  maskMeshImage(image.data, 8, 8, triangles);
  assert.equal(pixel(image.data, 8, 0, 0)[3], 200);
  assert.equal(pixel(image.data, 8, 7, 7)[3], 200);
  assert.equal(pixel(image.data, 8, 0, 7)[3], 0);
  assert.equal(JSON.stringify(doc), before, 'skeleton and geometry unchanged');
  doc.skin = 'hidden';
  assert.deepEqual(imageMeshTriangles(doc).get('shared'), triangles);
});

test('linked meshes resolve default, explicit and owning skins, including inactive skins', () => {
  const parent = mesh('parent', 'base');
  const other = mesh('parent', 'other', [1, 0, 1, 1, 0, 1]);
  const own = mesh('local', 'own', [0, 0, 0.5, 0, 0, 0.5]);
  const linked = (name, image, parent, skin = null) => ({ name, image, parent, skin, type: 'linkedmesh' });
  const doc = rig(parent, linked('default-link', 'default-image', 'parent'), linked('explicit-link', 'explicit-image', 'parent', 'other'));
  doc.skins = [
    { name: 'other', slots: [{ slot: 0, attachments: [other] }] },
    { name: 'inactive', slots: [{ slot: 0, attachments: [own, linked('local-link', 'local-image', 'local')] }] },
  ];
  doc.skin = 'other';
  const masks = imageMeshTriangles(doc);
  assert.deepEqual(masks.get('default-image'), [parent.uvs]);
  assert.deepEqual(masks.get('explicit-image'), [other.uvs]);
  assert.deepEqual(masks.get('local-image'), [own.uvs]);
});

test('region users in any skin preserve the whole shared image and all sequence frames', () => {
  const doc = rig(mesh('mesh', 'shared'), { ...mesh('frames', 'frame'), sequence: { count: 2, start: 1, digits: 2 } });
  assert.ok(imageMeshTriangles(doc).has('frame01'));
  assert.ok(imageMeshTriangles(doc).has('frame02'));
  doc.skins = [{ name: 'region-skin', slots: [{ slot: 0, attachments: [
    { name: 'region', image: 'shared', type: 'region' },
    { name: 'sequence', image: 'frame', sequence: { count: 2, start: 1, digits: 2 } },
  ] }] }];
  assert.equal(imageMeshTriangles(doc).size, 0);
});

test('invalid or unresolved geometry never discards pixels from a shared image', () => {
  const invalid = [
    mesh('empty', 'image', [], []), mesh('bad-index', 'image', undefined, [0, 1, 9]),
    mesh('fraction', 'image', undefined, [0, 1, 1.5]), mesh('negative', 'image', undefined, [-1, 1, 2]),
    mesh('nan', 'image', [0, 0, NaN, 0, 0, 1]), mesh('infinity', 'image', [0, 0, 1, 0, 0, Infinity]),
    mesh('odd-uv', 'image', [0, 0, 1]), mesh('short', 'image', undefined, [0, 1]),
    mesh('degenerate', 'image', [0, 0, 0.5, 0.5, 1, 1]),
    { name: 'missing', image: 'image', type: 'linkedmesh', parent: 'absent' },
  ];
  for (const bad of invalid) {
    assert.equal(imageMeshTriangles(rig(mesh('valid', 'image'), bad)).has('image'), false, bad.name);
  }
  const a = picture(4, 4), before = a.data.slice();
  maskMeshImage(a.data, 4, 4, undefined);
  assert.deepEqual(a.data, before);
});

test('UVs outside the image are clipped and degenerate triangles beside valid ones are ignored', () => {
  const source = mesh('m', 'image', [-1, -1, 2, -1, -1, 2, 0, 0], [0, 1, 2, 3, 3, 3]);
  const triangles = imageMeshTriangles(rig(source)).get('image');
  assert.equal(triangles.length, 1);
  const a = picture(8, 8);
  maskMeshImage(a.data, 8, 8, triangles);
  assert.equal(pixel(a.data, 8, 0, 0)[3], 200);
  assert.equal(pixel(a.data, 8, 7, 7)[3], 0);
});

const atlasText = (rotate = 0) => `sheet.png\nsize: 8, 8\nfilter: Nearest, Nearest\npart\nbounds: 1, 1, 4, 4\noffsets: 2, 2, 8, 8\nrotate: ${rotate}\nneighbor\nbounds: 3, 3, 2, 2\n`;

test('unpacking masks restored coordinates after rotation and trim, without changing the atlas', () => {
  const doc = rig(mesh('m', 'part', [0.25, 0.25, 0.75, 0.25, 0.25, 0.75]));
  for (const rotate of [0, 90, 180, 270]) {
    const atlas = parseAtlas(atlasText(rotate));
    const tex = picture(8, 8), before = tex.data.slice();
    const pages = new Map([['sheet.png', tex]]);
    const raw = unpackAtlas(atlas, pages).get('part');
    const masked = unpackAtlas(atlas, pages, doc).get('part');
    assert.equal(masked.width, 8);
    assert.equal(masked.height, 8);
    assert.deepEqual(pixel(masked.rgba, 8, 2, 2), [40, 80, 120, 200]);
    assert.deepEqual(pixel(masked.rgba, 8, 5, 5), [0, 0, 0, 0], `neighbor removed, rotate ${rotate}`);
    assert.equal(pixel(raw.rgba, 8, 5, 5)[3], 200, 'without a skeleton the region stays intact');
    assert.equal(pixel(masked.rgba, 8, 0, 0)[3], 0, 'original transparent trim border');
    assert.deepEqual(tex.data, before);
  }
});

test('MCP and CLI atlas image loading applies mesh masks but loose images retain original bytes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigby-mesh-mask-'));
  try {
    const tex = picture(8, 8);
    const bytes = encodePng(tex);
    await fs.writeFile(path.join(dir, 'sheet.png'), bytes);
    await fs.writeFile(path.join(dir, 'hero.atlas'), atlasText(90));
    const doc = rig(mesh('m', 'part', [0.25, 0.25, 0.75, 0.25, 0.25, 0.75]));
    const p = { file: path.join(dir, 'hero.json'), doc, format: 'json', imageSource: 'atlas hero.atlas' };
    const images = await projectImages(p, new Set(['part']));
    assert.equal(pixel(images.get('part').rgba, 8, 5, 5)[3], 0);
    await fs.writeFile(path.join(dir, 'part.png'), bytes);
    p.imageSource = 'folder .';
    const loose = await projectImages(p, new Set(['part']));
    assert.deepEqual([...loose.get('part').bytes], [...bytes]);
    const json = {
      skeleton: { spine: '4.3.00' }, bones: [{ name: 'root' }],
      slots: [{ name: 'part', bone: 'root', attachment: 'm' }],
      skins: [{ name: 'default', attachments: { part: { m: {
        type: 'mesh', path: 'part', uvs: [0.25, 0.25, 0.75, 0.25, 0.25, 0.75],
        triangles: [0, 1, 2], vertices: [-2, 2, 2, 2, -2, -2], hull: 3, width: 8, height: 8,
      } } } }],
    };
    for (const ext of ['json', 'skel']) {
      const input = path.join(dir, `hero.${ext}`), output = path.join(dir, `from-${ext}.rigby`);
      await fs.writeFile(input, ext === 'json' ? JSON.stringify(json) : writeSkeletonBinary(json));
      const result = await toWorkfile(input, output);
      assert.equal(result.images, 1);
      assert.deepEqual(result.missingImages, []);
      const entries = unzip(await fs.readFile(output));
      const image = decodePng(entries.get('images/part.png'));
      assert.equal(image.width, 8);
      assert.equal(image.height, 8);
      assert.equal(pixel(image.data, 8, 5, 5)[3], 0, `${ext} work file stores masked pixels`);
      assert.equal(pixel(image.data, 8, 2, 2)[3], 200);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
