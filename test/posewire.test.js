// SPDX-License-Identifier: MIT OR Apache-2.0
// Poses sent between windows (posewire.js): the popped-out State machine panel sends its preview's
// pose to the editor window, whose viewport must show exactly the same pose.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonJson } from '../src/core/interop.js';
import { Pose } from '../src/core/pose.js';
import { StateMachine } from '../src/core/statemachine.js';
import { poseFromWire, poseToWire } from '../src/editor/posewire.js';
import { heroMachines, machineRigJson } from './fixtures/machine-rig.js';

const load = () => readSkeletonJson({ ...machineRigJson(), stateMachines: heroMachines() }, 'rig').skeleton;

test('a state machine pose survives the trip through JSON', () => {
  const sk = load();
  const m = new StateMachine(sk);
  const pose = new Pose(sk);
  m.set('speed', 0.25);
  m.update(0.3);
  m.apply(pose);
  const wire = JSON.parse(JSON.stringify(poseToWire(pose)));
  // The editor window has its own copy of the document.
  const other = load();
  const back = poseFromWire(other, wire);
  assert.ok(back);
  for (let i = 0; i < sk.bones.length; i++) {
    for (const f of ['x', 'y', 'rotation', 'scale_x', 'scale_y', 'shear_x', 'shear_y']) assert.equal(back.local[i][f], pose.local[i][f], `bone ${i} ${f}`);
    for (const f of ['a', 'b', 'c', 'd', 'tx', 'ty']) assert.ok(Math.abs(back.world[i][f] - pose.world[i][f]) < 1e-9, `world ${i} ${f}`);
  }
  assert.deepEqual(back.attachment, pose.attachment);
  assert.deepEqual(back.drawOrder, pose.drawOrder);
  assert.deepEqual(back.color, pose.color);
});

test('a pose that does not fit the document is refused', () => {
  const sk = load();
  const wire = poseToWire(new Pose(sk));
  wire.local.pop();
  assert.equal(poseFromWire(load(), wire), null);
  assert.equal(poseFromWire(load(), null), null);
});
