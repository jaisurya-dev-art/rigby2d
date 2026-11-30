// SPDX-License-Identifier: MIT OR Apache-2.0
// Before a timeline's first key the setup pose shows (as in Spine), and a missing alpha value is 0.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Pose } from '../src/core/pose.js';
import { readSkeletonJson, writeSkeletonJson } from '../src/core/interop.js';

const json = () => ({
  skeleton: { spine: '4.2.40' },
  bones: [{ name: 'root' }, { name: 'arm', parent: 'root', rotation: 10, length: 50 }],
  slots: [
    { name: 'hand', bone: 'arm', attachment: 'hand', color: 'ffffff80' },
    { name: 'cape', bone: 'arm' },
  ],
  skins: [{ name: 'default', attachments: { hand: { hand: { width: 10, height: 10 } }, cape: { cape: { width: 10, height: 10 } } } }],
  animations: {
    late: {
      bones: { arm: { rotate: [{ time: 1, value: 30 }], scale: [{ time: 1, x: 2, y: 3 }] } },
      slots: {
        hand: { attachment: [{ time: 1.11, name: null }], alpha: [{ time: 1 }] },
        cape: { attachment: [{ time: 1, name: 'cape' }] },
      },
      drawOrder: [{ time: 1, offsets: [{ slot: 'hand', offset: 1 }] }],
    },
  },
});

const at = (sk, time) => {
  const pose = new Pose(sk);
  pose.reset(sk);
  pose.apply(sk, sk.animations[0], time, 1);
  return pose;
};

test('before the first key, every timeline shows the setup pose', () => {
  const { skeleton: sk } = readSkeletonJson(json());
  const early = at(sk, 0.5);
  assert.equal(early.local[1].rotation, 10);
  assert.equal(early.local[1].scale_x, 1);
  assert.equal(early.local[1].scale_y, 1);
  assert.equal(early.attachment[0], 'hand'); // stays visible until its key at 1.11 s hides it
  assert.equal(early.attachment[1], null);
  assert.ok(Math.abs(early.color[0][3] - 0x80 / 255) < 1e-9); // the setup alpha
  assert.deepEqual([...early.drawOrder], [0, 1]);

  const late = at(sk, 1.2);
  assert.equal(late.local[1].rotation, 40);
  assert.equal(late.local[1].scale_x, 2);
  assert.equal(late.attachment[0], null);
  assert.equal(late.attachment[1], 'cape');
  assert.deepEqual([...late.drawOrder], [1, 0]);
});

test('an alpha key without a value is 0, and is written back the same way', () => {
  const { skeleton: sk } = readSkeletonJson(json());
  assert.equal(at(sk, 1.5).color[0][3], 0);
  const out = writeSkeletonJson(sk, { version: '4.2' }).json;
  assert.equal(out.animations.late.slots.hand.alpha[0].value, undefined);
  const back = readSkeletonJson(JSON.parse(JSON.stringify(out))).skeleton;
  assert.equal(at(back, 1.5).color[0][3], 0);
});
