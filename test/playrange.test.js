// SPDX-License-Identifier: MIT OR Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { framesText, parseFrames, playBounds } from '../src/editor/playrange.js';
import { Skeleton } from '../src/core/model.js';
import { Animation } from '../src/core/animation.js';

test('lengths read as frames or seconds', () => {
  assert.equal(parseFrames('90', 30), 90);
  assert.equal(parseFrames('90f', 30), 90);
  assert.equal(parseFrames('3s', 30), 90);
  assert.equal(parseFrames(' 1.5 sec ', 24), 36);
  assert.ok(Number.isNaN(parseFrames('abc', 30)));
  assert.equal(framesText(27, 30), '27 f (0.90 s)');
});

test('the play range bounds playback and falls back to the whole animation', () => {
  assert.deepEqual(playBounds({ duration: 2 }), [0, 2]);
  assert.deepEqual(playBounds({ duration: 2, range: [0.5, 1] }), [0.5, 1]);
  assert.deepEqual(playBounds({ duration: 2, range: [1.5, 5] }), [1.5, 2]);
  assert.deepEqual(playBounds({ duration: 2, range: [1, 1] }), [0, 2]);
});

test('the play range is kept in the work file', () => {
  const doc = new Skeleton();
  const anim = new Animation('walk');
  anim.duration = 2;
  anim.range = [0.5, 1];
  doc.animations.push(anim);
  const back = Skeleton.fromObject(JSON.parse(doc.toSnapshot()));
  assert.deepEqual(back.animations[0].range, [0.5, 1]);
});

test('scrubbing past the ends wraps with Loop on and stops without', async () => {
  const { scrubTime } = await import('../src/editor/playrange.js');
  const anim = { duration: 1 };
  assert.equal(scrubTime(anim, 1.25, true, 20), 0.25);
  assert.equal(scrubTime(anim, -0.25, true, 20), 0.75);
  assert.equal(scrubTime(anim, 1.25, false, 20), 1);
  assert.equal(scrubTime({ duration: 2, range: [0.5, 1] }, 1.1, true, 20), 0.6);
});

test('keys between frames snap to the nearest frame', async () => {
  const { offFrameKeys, snapKeysToFrames } = await import('../src/editor/timeops.js');
  const anim = { duration: 1.01, bones: [{ bone: 0, rotate: [{ time: 0 }, { time: 0.1 }, { time: 0.43 }, { time: 0.45 }] }] };
  assert.equal(offFrameKeys(anim, 24), 3);
  const r = snapKeysToFrames(anim, 24);
  assert.deepEqual(r, { moved: 3, merged: 0 });
  assert.deepEqual(anim.bones[0].rotate.map((k) => Math.round(k.time * 24)), [0, 2, 10, 11]);
  assert.equal(offFrameKeys(anim, 24), 0);
  const close = { duration: 1, bones: [{ bone: 0, rotate: [{ time: 0.41 }, { time: 0.42, v: 'kept' }] }] };
  assert.deepEqual(snapKeysToFrames(close, 24), { moved: 2, merged: 1 });
  assert.equal(close.bones[0].rotate[0].v, 'kept');
});
