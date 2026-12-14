// SPDX-License-Identifier: MIT OR Apache-2.0
// Keeping the editor window on the screen (winfit.js).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fitRect } from '../src/editor/winfit.js';

const screen = { x: 0, y: 50, w: 2880, h: 1700 };

test('a window inside the work area stays as it is', () => {
  assert.equal(fitRect({ x: 0, y: 50, w: 2880, h: 1700 }, screen), null);
  assert.equal(fitRect({ x: 100, y: 200, w: 1400, h: 860 }, screen), null);
});

test('a window bigger than the work area is shrunk to it', () => {
  assert.deepEqual(fitRect({ x: 0, y: 0, w: 4000, h: 2400 }, screen), { x: 0, y: 50, w: 2880, h: 1700 });
});

test('a window running off an edge is moved back on, keeping its size when it fits', () => {
  assert.deepEqual(fitRect({ x: 2000, y: 50, w: 1400, h: 860 }, screen), { x: 1480, y: 50, w: 1400, h: 860 });
  assert.deepEqual(fitRect({ x: -300, y: 1200, w: 1400, h: 860 }, screen), { x: 0, y: 890, w: 1400, h: 860 });
});

test('a work area away from the origin (a second display, a Dock on the left) is respected', () => {
  const right = { x: 2880, y: 0, w: 1920, h: 1040 };
  assert.deepEqual(fitRect({ x: 2800, y: 0, w: 2000, h: 1100 }, right), { x: 2880, y: 0, w: 1920, h: 1040 });
});
