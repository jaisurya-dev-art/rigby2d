// SPDX-License-Identifier: MIT OR Apache-2.0
// Animation names stay unique: a rename can't take another animation's name, and a file that
// already has two with one name gets them apart on open.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Animation } from '../src/core/animation.js';
import { Skeleton } from '../src/core/model.js';
import { animationNameTaken, uniqueAnimationNames } from '../src/core/machinerefs.js';

function doc(...names) {
  const sk = new Skeleton();
  for (const n of names) sk.animations.push(new Animation(n, 1));
  return sk;
}

test('a name is taken when another animation has it', () => {
  const sk = doc('idle', 'walk');
  assert.equal(animationNameTaken(sk, 'walk', sk.animations[0]), true);
  assert.equal(animationNameTaken(sk, 'idle', sk.animations[0]), false);
  assert.equal(animationNameTaken(sk, 'run', sk.animations[0]), false);
});

test('animations sharing a name are numbered, the first keeps it', () => {
  const sk = doc('idle', 'idle', 'walk', 'idle', 'idle 2');
  assert.deepEqual(uniqueAnimationNames(sk), [{ from: 'idle', to: 'idle 3' }, { from: 'idle', to: 'idle 4' }]);
  assert.deepEqual(sk.animations.map((a) => a.name), ['idle', 'idle 3', 'walk', 'idle 4', 'idle 2']);
  assert.deepEqual(uniqueAnimationNames(sk), []);
});
