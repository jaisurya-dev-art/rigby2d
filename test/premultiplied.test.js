// SPDX-License-Identifier: MIT OR Apache-2.0
// Telling premultiplied atlas pages from the pixels, for atlases in the older format (#51).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { looksPremultiplied } from '../src/editor/io.js';

/** An RGBA image of soft edge pixels: one colour at alphas 1 to 254, straight or premultiplied. */
function edge(rgb, premultiplied) {
  const out = new Uint8ClampedArray(254 * 4);
  for (let a = 1, i = 0; a < 255; a++, i += 4) {
    rgb.forEach((c, k) => (out[i + k] = premultiplied ? Math.round((c * a) / 255) : c));
    out[i + 3] = a;
  }
  return out;
}

test('premultiplied soft edges are recognised', () => {
  assert.equal(looksPremultiplied(edge([255, 200, 120], true)), true);
  assert.equal(looksPremultiplied(edge([40, 90, 230], true)), true);
});

test('straight-alpha soft edges are not', () => {
  assert.equal(looksPremultiplied(edge([255, 200, 120], false)), false);
  assert.equal(looksPremultiplied(edge([40, 90, 230], false)), false);
});

test('opaque or nearly opaque images give no verdict', () => {
  const opaque = new Uint8ClampedArray(400 * 4).fill(255);
  assert.equal(looksPremultiplied(opaque), false);
  // A few soft pixels are too few to tell.
  assert.equal(looksPremultiplied(edge([255, 255, 255], true).slice(0, 40 * 4)), false);
});
