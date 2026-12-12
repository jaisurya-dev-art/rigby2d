// SPDX-License-Identifier: MIT OR Apache-2.0
// PSD import: blend modes mapped to slot blends, and timeline frame sequences joined into parts.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { averageLuminance, frameNumber, psdBlend, psdParts } from '../src/editor/psdparts.js';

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
