// SPDX-License-Identifier: MIT OR Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { follow, parallaxTiles, stageFor, stageImages } from '../src/editor/playstage.js';

test('stage settings are cleaned over the defaults', () => {
  assert.deepEqual(stageFor(undefined), { ground: true, follow: true, backgrounds: [] });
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
