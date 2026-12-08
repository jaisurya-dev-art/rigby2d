// SPDX-License-Identifier: MIT OR Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonJson } from '../src/core/interop.js';
import { formatProblems, validateStateMachines } from '../src/core/machinedata.js';
import { StateMachine } from '../src/core/statemachine.js';
import { animationRoles, starterMachine } from '../src/editor/playstarter.js';

test('animation roles come from their names', () => {
  const r = animationRoles(['Hero_Idle', 'hero_walk_01', 'RUN', 'jumpStart', 'attack_01', 'attack_02', 'hit', 'die', 'victory']);
  assert.deepEqual(r, { idle: 'Hero_Idle', walk: 'hero_walk_01', run: 'RUN', jump: 'jumpStart', fall: null, attack: 'attack_01', hurt: 'hit', death: 'die' });
  assert.equal(animationRoles(['dance']).idle, null);
});

const rig = (animations, machine) =>
  readSkeletonJson(
    {
      skeleton: {},
      bones: [{ name: 'root' }],
      slots: [],
      animations: Object.fromEntries(animations.map((n) => [n, { bones: { root: { rotate: [{ time: 0, value: 0 }, { time: 0.5, value: 10 }] } } }])),
      stateMachines: machine ? { version: 1, machines: [machine] } : undefined,
    },
    'rig',
  ).skeleton;

test('a full starter machine is valid and plays', () => {
  const names = ['idle', 'walk', 'run', 'jump', 'fall', 'attack', 'hurt', 'death'];
  const m = starterMachine(names);
  assert.deepEqual(m.inputs.map((i) => i.name), ['move', 'run', 'jump', 'grounded', 'attack', 'hurt', 'dead']);
  const sk = rig(names, m);
  assert.deepEqual(formatProblems(validateStateMachines(sk.stateMachines, sk)), []);
  const sm = new StateMachine(sk, 'player');
  sm.update(0);
  assert.equal(sm.currentState(), 'idle');
  sm.set('move', [1, 0]);
  sm.update(0.2);
  sm.update(0.2);
  assert.equal(sm.currentState(), 'walk');
  sm.set('run', true);
  sm.update(0.2);
  sm.update(0.2);
  assert.equal(sm.currentState(), 'run');
  sm.fire('jump');
  sm.update(0.1);
  sm.update(0.1);
  assert.equal(sm.currentState(), 'jump');
  assert.equal(sm.get('grounded'), false);
  sm.set('dead', true);
  sm.update(0.2);
  sm.update(0.2);
  assert.equal(sm.currentState(), 'death');
  // Dead, a hurt does not interrupt.
  sm.fire('hurt');
  sm.update(0.2);
  assert.equal(sm.currentState(), 'death');
});

test('only what the rig has animations for', () => {
  const m = starterMachine(['stand', 'punch']);
  assert.deepEqual(m.inputs.map((i) => i.name), ['attack']);
  assert.deepEqual(m.layers[0].states.map((s) => [s.name, s.animation]), [['idle', 'stand'], ['attack', 'punch']]);
  const sk = rig(['stand', 'punch'], m);
  assert.deepEqual(formatProblems(validateStateMachines(sk.stateMachines, sk)), []);
  // No idle by name: the first animation that plays no other role.
  assert.equal(starterMachine(['walk', 'dance']).layers[0].states[0].animation, 'dance');
  assert.equal(starterMachine([]), null);
});

test('other animations play once on their own trigger', () => {
  const names = ['idle', 'wave', 'hello', 'happy face'];
  const m = starterMachine(names);
  assert.deepEqual(m.inputs.map((i) => [i.name, i.type]), [['wave', 'trigger'], ['hello', 'trigger'], ['happy_face', 'trigger']]);
  const sk = rig(names, m);
  assert.deepEqual(formatProblems(validateStateMachines(sk.stateMachines, sk)), []);
  const sm = new StateMachine(sk, 'player');
  sm.update(0);
  sm.fire('wave');
  sm.update(0.2);
  assert.equal(sm.currentState(), 'wave');
  sm.update(1);
  sm.update(0.5);
  assert.equal(sm.currentState(), 'idle');
});
