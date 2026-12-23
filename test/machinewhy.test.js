// SPDX-License-Identifier: MIT OR Apache-2.0
// Why a press did nothing (src/editor/machinewhy.js), and how the preview logs it.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonJson } from '../src/core/interop.js';
import { StateMachine } from '../src/core/statemachine.js';
import { MachinePreview } from '../src/editor/machinepreview.js';
import { whyNot, whyText } from '../src/editor/machinewhy.js';
import { machineRigJson } from './fixtures/machine-rig.js';

const anim = (name, animation, extra = {}) => ({ name, type: 'animation', animation, ...extra });

const machine = {
  name: 'm',
  inputs: [
    { name: 'attack', type: 'trigger' },
    { name: 'dash', type: 'trigger' },
    { name: 'late', type: 'trigger', buffer: 0.1 },
    { name: 'hurt', type: 'trigger' },
    { name: 'spare', type: 'trigger' },
    { name: 'stamina', type: 'number', default: 0 },
  ],
  layers: [
    {
      name: 'base',
      entry: 'idle',
      states: [anim('idle', 'idle'), anim('attack', 'jump', { loop: false }), anim('dash', 'run'), anim('hurt', 'fall', { loop: false })],
      transitions: [
        { from: 'idle', to: 'attack', conditions: [{ input: 'attack' }], duration: 0.2 },
        { from: 'attack', to: 'dash', conditions: [{ input: 'dash' }], window: [0.4, 0.7] },
        { from: 'attack', to: 'idle', conditions: [{ input: 'late' }], exitTime: 1 },
        { from: 'idle', to: 'dash', conditions: [{ input: 'dash' }, { input: 'stamina', op: '>', value: 1 }] },
        { from: 'any', to: 'hurt', conditions: [{ input: 'hurt' }] },
      ],
    },
  ],
};

const rig = () => readSkeletonJson({ ...machineRigJson(), stateMachines: { version: 1, machines: [structuredClone(machine)] } }, 'rig').skeleton;

test('whyNot names what stands in the way', () => {
  const sm = new StateMachine(rig(), 'm');
  const why = (name) => whyText(name, whyNot(sm, machine, name));
  sm.update(0);
  assert.equal(why('dash'), 'dash: needs stamina > 1');
  assert.equal(why('spare'), 'spare: no transition uses it');
  assert.equal(why('late'), 'late: nothing from idle uses it');
  assert.equal(whyNot(sm, machine, 'stamina'), null);
  sm.fire('attack');
  sm.update(0);
  assert.equal(why('dash'), 'dash: still blending into attack');
  sm.setState('base', 'attack');
  sm.update(0.1);
  assert.equal(why('dash'), 'dash: only from 40% to 70% of attack');
  assert.equal(why('late'), 'late: waits for 100% of attack');
  assert.equal(why('attack'), 'attack: nothing from attack uses it');
  sm.setState('base', 'hurt');
  sm.update(0);
  assert.equal(why('hurt'), 'hurt: already in hurt');
});

/** What the preview logged about dropped presses. */
const dropped = (p) => p.log.filter((e) => e.kind === 'dropped').map((e) => e.text);

test('the preview logs a press that ran out unused, once, and not one that was used', () => {
  const doc = rig();
  const p = new MachinePreview();
  p.start(doc, 'm', 1);
  p.step(doc, 1, 0.01);
  p.fire('spare');
  p.step(doc, 1, 0.01);
  p.step(doc, 1, 0.01);
  assert.deepEqual(dropped(p), ['spare: no transition uses it']);
  p.fire('attack');
  p.step(doc, 1, 0.01);
  assert.equal(dropped(p).length, 1);
  // A buffered press is told when its time is up, not before.
  for (let i = 0; i < 25; i++) p.step(doc, 1, 0.01);
  p.fire('late');
  for (let i = 0; i < 5; i++) p.step(doc, 1, 0.01);
  assert.equal(dropped(p).length, 1);
  for (let i = 0; i < 8; i++) p.step(doc, 1, 0.01);
  assert.deepEqual(dropped(p).slice(1), ['late: waits for 100% of attack']);
  // Two triggers in one update: the first transition wins, the other press says so.
  p.set('stamina', 2);
  p.restart();
  p.step(doc, 1, 0.01);
  p.set('stamina', 2);
  p.fire('attack');
  p.fire('dash');
  p.step(doc, 1, 0.01);
  assert.deepEqual(dropped(p), ['dash: another transition went first']);
});

test('a replayed session logs the same dropped presses', () => {
  const doc = rig();
  const p = new MachinePreview();
  p.start(doc, 'm', 1);
  for (let i = 0; i < 40; i++) {
    if (i === 3) p.fire('dash');
    if (i === 5) p.fire('attack');
    if (i === 9) p.fire('late');
    p.step(doc, 1, 0.02);
  }
  const live = p.log.filter((e) => e.kind === 'dropped').map((e) => [e.time.toFixed(4), e.text]);
  assert.equal(live.length, 2);
  const q = new MachinePreview();
  q.start(doc, 'm', 1);
  assert.equal(q.load(p.session()).ok, true);
  assert.deepEqual(q.log.filter((e) => e.kind === 'dropped').map((e) => [e.time.toFixed(4), e.text]), live);
});
