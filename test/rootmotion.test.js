// SPDX-License-Identifier: MIT OR Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonJson } from '../src/core/interop.js';
import { StateMachine } from '../src/core/statemachine.js';
import { boneOffset, guessRootBone, machineRootMotion, rootDelta } from '../src/core/rootmotion.js';

// A walk that steps 100 forward per second-long cycle, a run that steps 300 in half a second, and
// an idle that sways back and forth without going anywhere.
const json = (machines) => ({
  skeleton: { hash: 'root-motion', spine: '4.2.0' },
  bones: [{ name: 'root' }, { name: 'hip', parent: 'root', y: 50 }],
  slots: [],
  animations: {
    walk: { bones: { hip: { translate: [{ time: 0, x: 0 }, { time: 1, x: 100 }] } } },
    run: { bones: { hip: { translatex: [{ time: 0, value: 0 }, { time: 0.5, value: 300 }] } } },
    idle: { bones: { hip: { translate: [{ time: 0, x: 0 }, { time: 0.5, x: 10 }, { time: 1, x: 0 }] } } },
  },
  stateMachines: machines,
});
const machines = {
  version: 1,
  machines: [
    {
      name: 'm',
      inputs: [{ name: 'speed', type: 'number', min: 0, max: 1 }, { name: 'go', type: 'bool' }],
      layers: [
        {
          name: 'base',
          entry: 'loco',
          states: [
            { name: 'loco', type: 'blend1d', input: 'speed', points: [{ animation: 'idle', at: 0 }, { animation: 'walk', at: 1 }] },
            { name: 'run', type: 'animation', animation: 'run' },
          ],
          transitions: [{ from: 'loco', to: 'run', conditions: [{ input: 'go' }], duration: 0.5 }],
        },
      ],
    },
  ],
};
const rig = () => readSkeletonJson(json(machines), 'rig').skeleton;
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('a bone keyed offset at a time', () => {
  const sk = rig();
  const walk = sk.animations.find((a) => a.name === 'walk');
  assert.deepEqual(boneOffset(walk, 1, 0.25), [25, 0]);
  assert.deepEqual(boneOffset(walk, 0, 0.25), [0, 0]);
});

test('the delta between two times, wrapping loops', () => {
  const sk = rig();
  const walk = sk.animations.find((a) => a.name === 'walk');
  near(rootDelta(walk, 1, 0.2, 0.7)[0], 50);
  // Across the loop: 0.9 to 1.0 is 10, 0 to 0.1 another 10.
  near(rootDelta(walk, 1, 0.9, 1.1)[0], 20);
  // Three whole cycles.
  near(rootDelta(walk, 1, 0.5, 3.5)[0], 300);
  // Backwards.
  near(rootDelta(walk, 1, 1.1, 0.9)[0], -20);
  // Played once, the clock holds at the end.
  near(rootDelta(walk, 1, 0.9, 1.5, false)[0], 10);
  // An idle sway goes nowhere over a cycle.
  const idle = sk.animations.find((a) => a.name === 'idle');
  near(rootDelta(idle, 1, 0.25, 1.25)[0], 0);
  // A bone the animation does not move.
  assert.deepEqual(rootDelta(walk, 0, 0, 1), [0, 0]);
});

test('a state machine root motion follows its blend and transitions', () => {
  const sk = rig();
  const sm = new StateMachine(sk, 'm');
  sm.update(0);
  // Speed 1: all walk.
  sm.set('speed', 1);
  sm.update(0.25);
  near(machineRootMotion(sm, 1)[0], 25);
  // Half way: half the walk and half the idle sway.
  sm.set('speed', 0.5);
  sm.update(0.25);
  const idle = sk.animations.find((a) => a.name === 'idle');
  const sway = rootDelta(idle, 1, 0.25, 0.5)[0];
  near(machineRootMotion(sm, 1)[0], 0.5 * 25 + 0.5 * sway);
  // Into the run, a quarter of the way through the transition.
  sm.set('speed', 1);
  sm.set('go', true);
  sm.update(0);
  sm.update(0.125);
  const tr = sm.transitionOf(0);
  assert.ok(tr);
  const [mx] = machineRootMotion(sm, 1);
  // Between the walk's 12.5 and the run's 75.
  assert.ok(mx > 12.5 && mx < 75, `${mx}`);
});

test('the root motion bone is the one that travels', () => {
  assert.equal(guessRootBone(rig()), 1);
  const still = readSkeletonJson({ skeleton: {}, bones: [{ name: 'root' }], slots: [], animations: {} }, 'still').skeleton;
  assert.equal(guessRootBone(still), -1);
});
