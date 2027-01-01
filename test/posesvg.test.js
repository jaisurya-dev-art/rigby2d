// SPDX-License-Identifier: MIT OR Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transform } from '../src/core/math.js';
import { generateOutlineMesh } from '../src/core/meshgen.js';
import { Skeleton, makeAttachment, makeSlot } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { updateSvgParts } from '../src/editor/io.js';
import { poseSvg, triangleLayers } from '../src/editor/posesvg.js';
import { groupSlots, renameGroup } from '../src/editor/slotgroups.js';
import { vectorDensities } from '../src/editor/vectorart.js';
import { setViewState } from '../src/editor/visibility.js';

function drawing() {
  const doc = new Skeleton();
  const svgSource = { file: 'hand.svg', key: 'id:palm', scale: 1, x: 0, y: 0 };
  doc.images.push({ name: 'palm', path: 'palm.png', width: 20, height: 10, vector: '<svg/>', svgSource });
  doc.slots.push(makeSlot('a&b', 0, makeAttachment('hand', 'palm', transform(30, 20), 20, 10)));
  return doc;
}

test('a folder eye, lock or disclosure click is never captured by the drag handle', async (t) => {
  const saved = globalThis.window;
  globalThis.window = { addEventListener() {} };
  t.after(() => { globalThis.window = saved; });
  const { dragOrderRow } = await import('../src/editor/draworderdnd.js');
  const events = {};
  const handle = { addEventListener: (k, fn) => events[k] = fn, setPointerCapture: () => assert.fail('captured') };
  dragOrderRow({ doc: drawing(), ensureImage() {} }, handle, 0, 3, 'arm');
  for (const selector of ['button', '.twisty']) {
    events.pointerdown({ button: 0, target: { closest: (s) => s.includes(selector) } });
  }
});

test('nested group visibility and renaming survive a work file round trip', () => {
  const doc = drawing();
  doc.slotGroups = [{ name: 'arm', slots: [] }, { name: 'hand', slots: ['a&b'], parent: 'arm' }];
  renameGroup(doc, doc.slotGroups[0], 'left');
  const back = Skeleton.fromObject(JSON.parse(doc.toSnapshot()));
  const slots = groupSlots(back, back.slotGroups[0]);
  assert.deepEqual(slots, [0]);
  assert.equal(back.images[0].svgSource.key, 'id:palm');
  setViewState(back, 'hidden', { slots }, true);
  assert.equal(poseSvg(back, new Pose(back), new Map()), null);
});

test('export uses the current bone transform and escapes names and artwork', () => {
  const doc = drawing();
  const pose = new Pose(doc);
  pose.local[0].x = 5;
  pose.updateWorld(doc);
  const svg = poseSvg(doc, pose, new Map());
  assert.match(svg, /viewBox="25 -25 20 10"/);
  assert.match(svg, /matrix\(20 0 0 10 25 -25\)/);
  assert.match(svg, /a&amp;b/);
  assert.match(svg, /data:image\/svg\+xml;charset=utf-8,%3Csvg%2F%3E/);
  assert.equal(vectorDensities(doc, pose, 4).get('palm'), 4);
});

test('a clipping attachment ends on its designated slot and bitmap resources are shared', () => {
  const doc = drawing();
  delete doc.images[0].vector;
  doc.slots.unshift(makeSlot('mask', 0, { type: 'clipping', name: 'clip', vertices: [0, 0, 40, 0, 40, 40], vertexCount: 3, end: 1 }));
  doc.slots.push(makeSlot('front', 0, makeAttachment('more', 'palm', transform(), 20, 10)));
  const pose = new Pose(doc);
  pose.updateWorld(doc);
  const svg = poseSvg(doc, pose, new Map([['palm', { toDataURL: () => 'data:image/png;base64,AA==' }]]));
  assert.equal(svg.match(/url\(#mask0\)/g).length, 1);
  assert.equal(svg.match(/data:image\/png/g).length, 1);
  assert.equal(svg.match(/<use /g).length, 2);
});

test('a deformed mesh maps each triangle independently', () => {
  const doc = drawing();
  const pose = new Pose(doc);
  pose.quads = () => [{ kind: 'mesh', slot: 0, image: 'palm', color: [1, 1, 1, 1], uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
    positions: [[0, 0], [20, 0], [20, -10], [-5, -10]], triangles: [0, 1, 2, 0, 2, 3] }];
  const svg = poseSvg(doc, pose, new Map());
  assert.match(svg, /matrix\(20 0 0 10 0 0\)/);
  assert.match(svg, /matrix\(25 0 -5 10 0 0\)/);
  assert.equal(svg.match(/<clipPath /g).length, 2);
  // The two halves add up along the edge they share, in one group.
  assert.equal(svg.match(/mix-blend-mode:plus-lighter/g).length, 2);
  assert.equal(svg.match(/isolation:isolate/g).length, 1);
});

test('triangles that overlap are drawn on layers of their own, in order', () => {
  const a = [[0, 0], [10, 0], [0, 10]];
  const neighbour = [[10, 0], [10, 10], [0, 10]];
  const folded = [[10, 0], [2, 2], [0, 10]];
  assert.deepEqual(triangleLayers([a, neighbour]), [0, 0]);
  // Sharing only a corner, or nothing at all.
  assert.deepEqual(triangleLayers([a, [[10, 0], [20, 0], [20, -9]], [[50, 50], [60, 50], [50, 60]]]), [0, 0, 0]);
  assert.deepEqual(triangleLayers([a, folded, neighbour]), [0, 1, 0]);
  assert.deepEqual(triangleLayers([a, a, a]), [0, 1, 2]);
});

test('SVG replacement refits the UVs without disturbing mesh weights or animation', () => {
  const doc = drawing();
  const mesh = { type: 'mesh', image: 'palm', name: 'mesh', uvs: [0, 0, 1, 1], vertices: [1, 0, 0, 0, 1] };
  doc.slots[0].attachments.push(mesh);
  doc.animations.push({ name: 'wave' });
  const incoming = drawing();
  Object.assign(incoming.images[0], { width: 40, vector: '<svg>new</svg>' });
  const old = mesh.uvs;
  const update = () => updateSvgParts(doc, { nextRev: () => 7, insert() {} }, incoming, new Map([['palm', {}]]), 'hand.svg');
  assert.deepEqual(update(), { updated: 1, skipped: 0 });
  assert.equal(doc.images[0].rev, 7);
  assert.notEqual(mesh.uvs, old);
  assert.deepEqual(mesh.uvs, [0, 0, 0.5, 1]);
  assert.deepEqual(mesh.vertices, [1, 0, 0, 0, 1]);
  assert.equal(doc.animations[0].name, 'wave');
  doc.images[0].svgSource.edited = true;
  assert.equal(update().skipped, 1);
  doc.images[0].svgSource.edited = false;
  incoming.images.push(incoming.images[0]);
  assert.equal(update().skipped, 1);
});

test('vector mesh generation keeps fractional corners and supports a margin', () => {
  const ring = [[0.25, 0.25], [9.75, 0.25], [9.75, 9.75], [0.25, 9.75]];
  const mesh = (expand) => generateOutlineMesh(ring, 10, 10, { smoothing: 0, expand, points: 4, interior: 'none' });
  assert.deepEqual(mesh(0).points, ring);
  assert.deepEqual(mesh(2).points[0], [-1.75, -1.75]);
  assert.equal(mesh(0).triangles.length, 6);
});
