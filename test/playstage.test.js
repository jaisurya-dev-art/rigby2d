// SPDX-License-Identifier: MIT OR Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Dummy, FLINCH, autoDummyDistance, backgroundTiles, boxKind, dummySize, follow, hasHitbox, hitboxes, insidePolygon, noWayOut, parallaxTiles, polygonsOverlap, stageFor, stageImages } from '../src/editor/playstage.js';
import { readSkeletonJson } from '../src/core/interop.js';
import { Pose } from '../src/core/pose.js';

test('stage settings are cleaned over the defaults', () => {
  assert.deepEqual(stageFor(undefined), { ground: true, follow: true, hitboxes: true, dummy: true, dummyDistance: null, misses: true, backgrounds: [] });
  assert.equal(stageFor({ misses: false }).misses, false);
  assert.equal(stageFor({ misses: 1 }).misses, true);
  const s = stageFor({ ground: false, backgrounds: [{ image: 'play-stage/sky', parallax: 3 }, { image: '' }, null] });
  assert.equal(s.ground, false);
  assert.deepEqual(s.backgrounds, [{ image: 'play-stage/sky', parallax: 1, y: 0, scale: 1 }]);
  assert.deepEqual(stageImages({ backgrounds: [{ image: 'a' }, { image: 'b', scale: 0 }] }), ['a', 'b']);
});

test('parallax tiles cover the view', () => {
  const tiles = parallaxTiles(-250, 250, 0, 1, 200);
  assert.deepEqual(tiles, [-300, -100, 100]);
  // Each tile covers [x, x + width): together they reach both edges.
  assert.ok(tiles[0] <= -250 && tiles.at(-1) + 200 >= 250);
  assert.deepEqual(parallaxTiles(0, 10, 0, 1, 0), []);
});

test('a layer with less parallax is carried along by the camera', () => {
  // Parallax 0: the layer moves with the camera, so the same tile stays in the middle.
  const still = parallaxTiles(900, 1100, 1000, 0, 200);
  assert.ok(still.includes(900));
  // Parallax 1: fixed in the world.
  const world = parallaxTiles(900, 1100, 1000, 1, 200);
  assert.ok(world.includes(900));
  // Half: half way.
  const half = parallaxTiles(400, 600, 1000, 0.5, 200);
  assert.ok(half.includes(400));
});

test('the camera waits inside the dead zone and follows past it', () => {
  const view = { panX: 0, panY: 0, zoom: 1 };
  assert.deepEqual(follow(view, [50, 0], [1000, 600], 1 / 60), { panX: 0, panY: 0 });
  const far = follow(view, [400, 0], [1000, 600], 10);
  // Past the zone (150 px from the middle), it moves the rest of the way, here all of it.
  assert.ok(Math.abs(far.panX + 250) < 1e-6);
  const near = follow(view, [400, 0], [1000, 600], 1 / 60);
  assert.ok(near.panX < 0 && near.panX > -250);
});

test('bounding boxes are hitboxes or hurtboxes by name', () => {
  assert.equal(boxKind('sword', 'hitbox'), 'hit');
  assert.equal(boxKind('attack_box', 'box'), 'hit');
  assert.equal(boxKind('arm_r', 'weapon_r/hit'), 'hit');
  assert.equal(boxKind('body', 'body'), 'hurt');
  assert.equal(boxKind('hurt_head', 'hurtbox'), 'hurt');
  assert.equal(boxKind('white', 'whitebox'), 'hurt');
});

test('polygons overlap: crossing, inside, apart', () => {
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.ok(polygonsOverlap(square, [[5, 5], [15, 5], [15, 15], [5, 15]]));
  assert.ok(polygonsOverlap(square, [[2, 2], [4, 2], [4, 4]]));
  assert.ok(polygonsOverlap([[2, 2], [4, 2], [4, 4]], square));
  assert.ok(!polygonsOverlap(square, [[20, 0], [30, 0], [30, 10]]));
  // A concave L shape whose notch holds the other.
  const l = [[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10]];
  assert.ok(!polygonsOverlap(l, [[5, 5], [8, 5], [8, 8], [5, 8]]));
  assert.ok(insidePolygon([1, 5], l));
});

test('the dummy flinches once per touch', () => {
  const d = new Dummy(100, 200, 60);
  const sword = (x) => ({ slot: 3, kind: 'hit', points: [[x, 50], [x + 40, 50], [x + 40, 60], [x, 60]] });
  assert.equal(d.update(1 / 60, [sword(0)]), false);
  assert.equal(d.update(1 / 60, [sword(50)]), true);
  assert.equal(d.flinch, FLINCH);
  // Still touching: the same swing does not count again.
  assert.equal(d.update(1 / 60, [sword(55)]), false);
  assert.equal(d.update(1 / 60, [sword(0)]), false);
  assert.equal(d.update(1 / 60, [sword(50)]), true);
  assert.equal(d.hits, 2);
  // Hurtboxes do not hit.
  assert.equal(d.update(1 / 60, [{ ...sword(50), slot: 4, kind: 'hurt' }]), false);
});

test('the character bounding boxes in the world', () => {
  const sk = readSkeletonJson(
    {
      skeleton: {},
      bones: [{ name: 'root' }, { name: 'arm', parent: 'root', x: 100 }],
      slots: [{ name: 'body', bone: 'root', attachment: 'body' }, { name: 'sword', bone: 'arm', attachment: 'hitbox' }],
      skins: [{ name: 'default', attachments: { body: { body: { type: 'boundingbox', vertexCount: 4, vertices: [-10, 0, 10, 0, 10, 50, -10, 50] } }, sword: { hitbox: { type: 'boundingbox', vertexCount: 3, vertices: [0, 0, 30, 0, 30, 5] } } } }],
      animations: {},
    },
    'boxes',
  ).skeleton;
  const boxes = hitboxes(sk, new Pose(sk));
  assert.deepEqual(boxes.map((b) => [b.name, b.kind]), [['body', 'hurt'], ['hitbox', 'hit']]);
  assert.deepEqual(boxes[1].points[1], [130, 0]);
});

test('stage defaults for hitboxes and the dummy', () => {
  const s = stageFor({ dummy: false, dummyDistance: 'x' });
  assert.equal(s.hitboxes, true);
  assert.equal(s.dummy, false);
  assert.equal(s.dummyDistance, null);
  assert.equal(stageFor({ dummyDistance: 120 }).dummyDistance, 120);
});

test('the dummy is sized and placed from the character, and needs a hitbox', () => {
  const b = { x0: -50, x1: 60, y0: 0, y1: 400 };
  assert.deepEqual(dummySize(b), { width: 120, height: 340 });
  assert.equal(autoDummyDistance(b), 240);
  const rig = (name) =>
    readSkeletonJson(
      { skeleton: {}, bones: [{ name: 'root' }], slots: [{ name: 's', bone: 'root', attachment: name }], skins: [{ name: 'default', attachments: { s: { [name]: { type: 'boundingbox', vertexCount: 3, vertices: [0, 0, 10, 0, 10, 10] } } } }], animations: {} },
      'r',
    ).skeleton;
  assert.equal(hasHitbox(rig('hitbox')), true);
  assert.equal(hasHitbox(rig('body')), false);
});

test('a layer with no transition out of its state has no way out', () => {
  const layer = (state, data) => ({ current: { state }, transition: null, data: { transitions: [], any: [], groups: [], ...data } });
  const death = { index: 1, transitions: [], groups: [] };
  // Any State goes to death, and nothing else: stuck in death.
  assert.equal(noWayOut(layer(death, { transitions: [{ to: 1 }], any: [0] })), true);
  // Any State to another state, or able to restart it: a way out.
  assert.equal(noWayOut(layer(death, { transitions: [{ to: 0 }], any: [0] })), false);
  assert.equal(noWayOut(layer(death, { transitions: [{ to: 1, self: true }], any: [0] })), false);
  assert.equal(noWayOut(layer({ ...death, transitions: [3] })), false);
  assert.equal(noWayOut(layer({ ...death, groups: [0] }, { groups: [{ transitions: [2] }] })), false);
  assert.equal(noWayOut({ ...layer(death), transition: {} }), false);
});

test('background tiles: what both viewport renderers draw, back to front', () => {
  const images = new Map([['far', { width: 100, height: 50 }], ['near', { width: 200, height: 20 }]]);
  const stage = stageFor({ backgrounds: [{ image: 'far', scale: 2, y: -10 }, { image: 'missing' }, { image: 'near', y: 500 }, { image: 'near' }] });
  const tiles = backgroundTiles(stage, images, { x0: -90, x1: 90, y0: -100, y1: 100, cameraX: 0 });
  // One tile of each layer covers the view; a missing image and a layer out of view draw nothing.
  assert.deepEqual(
    tiles.map(({ image, x, y, w, h }) => ({ image, x, y, w, h })),
    [{ image: 'far', x: -100, y: -10, w: 200, h: 100 }, { image: 'near', x: -100, y: 0, w: 200, h: 20 }],
  );
  assert.equal(tiles[0].canvas, images.get('far'));
});
