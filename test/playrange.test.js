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
