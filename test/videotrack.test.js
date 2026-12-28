// SPDX-License-Identifier: MIT OR Apache-2.0
// Motion from video, the frames between tracked pictures (src/editor/videotrack.js). The tracking
// itself needs a browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resample } from '../src/editor/videotrack.js';

const frame = (x) => ({ image: [[x, 10, 0.5, 1]], world: [[x / 100, 0, 0]] });
const xs = (frames) => frames.map((f) => f && f.image[0][0]);

test('frames between two tracked pictures are mixed from both', () => {
  const out = resample([{ time: 1, frame: frame(0) }, { time: 1.1, frame: frame(10) }, { time: 1.2, frame: frame(30) }], { fps: 20, start: 1, n: 5 });
  assert.deepEqual(xs(out), [0, 5, 10, 20, 30]);
  assert.deepEqual(out[1].world[0], [0.05, 0, 0]);
  assert.equal(out[1].image[0][3], 1);
});

test('pictures at the frame times are used as they are', () => {
  const samples = [0, 1, 2, 3].map((i) => ({ time: i / 30, frame: frame(i * 7) }));
  const out = resample(samples, { fps: 30, start: 0, n: 4 });
  out.forEach((f, i) => assert.equal(f, samples[i].frame));
});

test('nothing is made up where the actor was lost or the gap is long', () => {
  const lost = resample([{ time: 0, frame: frame(0) }, { time: 0.1, frame: null }, { time: 0.2, frame: frame(20) }], { fps: 30, start: 0, n: 7 });
  assert.deepEqual(xs(lost), [0, 0, null, null, null, 20, 20]);
  const gap = resample([{ time: 0, frame: frame(0) }, { time: 1, frame: frame(100) }], { fps: 5, start: 0, n: 6 });
  assert.deepEqual(xs(gap), [0, 0, 0, 100, 100, 100]);
});

test('frames past the last picture hold it, and no pictures give no frames', () => {
  assert.deepEqual(xs(resample([{ time: 0, frame: frame(4) }], { fps: 10, start: 0, n: 3 })), [4, 4, 4]);
  assert.deepEqual(resample([], { fps: 10, start: 0, n: 2 }), [null, null]);
});
