// SPDX-License-Identifier: MIT OR Apache-2.0
// State machine lint (src/core/machinelint.js): what a valid machine does that is likely a mistake.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonJson } from '../src/core/interop.js';
import { formatProblems, validateStateMachines } from '../src/core/machinedata.js';
import { lintStateMachines, lintText } from '../src/core/machinelint.js';
import { heroMachines, machineRigJson } from './fixtures/machine-rig.js';

const doc = readSkeletonJson(machineRigJson(), 'rig').skeleton;

const INPUTS = [
  { name: 'speed', type: 'number', min: 0, max: 1 },
  { name: 'grounded', type: 'bool', default: true },
  { name: 'jump', type: 'trigger' },
  { name: 'weapon', type: 'enum', values: ['sword', 'bow'] },
  { name: 'move', type: 'vector2' },
];

/** Lints one machine with one layer (plus extra layers), checking it is valid first. */
function lint(layer, { inputs = INPUTS, layers = [] } = {}) {
  const sm = { version: 1, machines: [{ name: 'm', inputs, layers: [{ name: 'base', ...layer }, ...layers] }] };
  assert.deepEqual(formatProblems(validateStateMachines(sm, doc)), []);
  return lintStateMachines(sm, doc).filter((f) => f.code !== 'unusedInput');
}

const codes = (findings) => findings.map((f) => `${f.code} ${f.target.kind === 'transition' ? f.target.index + 1 : f.target.name}`);

const anim = (name, extra = {}) => ({ name, type: 'animation', animation: 'idle', ...extra });

test('the test rig and a clean machine have nothing to say', () => {
  const sk = readSkeletonJson({ ...machineRigJson(), stateMachines: heroMachines() }, 'rig').skeleton;
  assert.deepEqual(
    lintStateMachines(sk.stateMachines, sk).map((f) => f.code),
    ['unusedInput', 'unusedInput'],
  );
  assert.deepEqual(
    lint({
      entry: 'idle',
      states: [anim('idle'), anim('run')],
      transitions: [
        { from: 'idle', to: 'run', conditions: [{ input: 'speed', op: '>', value: 0.5 }] },
        { from: 'run', to: 'idle', conditions: [{ input: 'speed', op: '<=', value: 0.5 }] },
      ],
    }),
    [],
  );
});

test('contradictions: no input values make the conditions hold', () => {
  const f = lint({
    entry: 'a',
    states: [anim('a'), anim('b'), anim('c'), anim('d'), anim('e'), anim('f')],
    transitions: [
      { from: 'a', to: 'b', conditions: [{ input: 'speed', op: '>', value: 0.8 }, { input: 'speed', op: '<', value: 0.2 }] },
      { from: 'a', to: 'c', conditions: [{ input: 'grounded', value: true }, { input: 'grounded', value: false }] },
      { from: 'a', to: 'd', conditions: [{ input: 'weapon', op: '==', value: 'bow' }, { input: 'weapon', op: '!=', value: 'bow' }] },
      // Beyond the input's range (values are clamped to 0..1).
      { from: 'a', to: 'e', conditions: [{ input: 'speed', op: '>', value: 1 }] },
      { from: 'a', to: 'f', conditions: [{ input: 'move', component: 'length', op: '<', value: 0 }] },
      // Fine: exactly 1 is in range, and an excluded point inside a range leaves the rest.
      { from: 'a', to: 'b', conditions: [{ input: 'speed', op: '>=', value: 1 }] },
      { from: 'a', to: 'c', conditions: [{ input: 'speed', op: '!=', value: 0.5 }, { input: 'speed', op: '>', value: 0.4 }] },
    ],
  });
  const contra = f.filter((x) => x.code === 'contradiction');
  assert.deepEqual(codes(contra), ['contradiction 1', 'contradiction 2', 'contradiction 3', 'contradiction 4', 'contradiction 5']);
  assert.match(contra[1].message, /no value of 'grounded' meets all its conditions/);
  assert.match(contra[0].message, /^Transition 1 \(a → b\) can never fire: no value of 'speed'/);
  // d, e and f are only reached through those.
  assert.deepEqual(codes(f.filter((x) => x.code === 'unreachable')), ['unreachable d', 'unreachable e', 'unreachable f']);
});

test('shadowed: an earlier transition always fires first', () => {
  const f = lint({
    entry: 'idle',
    states: [anim('idle'), anim('walk'), anim('run'), anim('jump')],
    transitions: [
      { from: 'any', to: 'jump', conditions: [{ input: 'jump' }] },
      { from: 'idle', to: 'walk', conditions: [{ input: 'speed', op: '>', value: 0.1 }] },
      // Runs whenever speed > 0.6, but speed > 0.1 is checked first: the classic threshold order bug.
      { from: 'idle', to: 'run', conditions: [{ input: 'speed', op: '>', value: 0.6 }] },
      // Jump from idle is already taken by the any-state transition.
      { from: 'idle', to: 'jump', conditions: [{ input: 'jump' }, { input: 'grounded' }] },
      { from: 'walk', to: 'idle', conditions: [{ input: 'speed', op: '<=', value: 0.1 }] },
      { from: 'jump', to: 'idle', exitTime: 1 },
    ],
  });
  assert.deepEqual(codes(f.filter((x) => x.code === 'shadowed')), ['shadowed 3', 'shadowed 4']);
  assert.match(f.find((x) => x.code === 'shadowed').message, /transition 2 \(idle → walk\) is checked first/);
  // Run is only reached through the shadowed transition.
  assert.deepEqual(codes(f.filter((x) => x.code === 'unreachable')), ['unreachable run']);
  // From jump, the any-state transition to jump is skipped (no self), so it does not shadow.
  assert.ok(!f.some((x) => x.code === 'noExit'));
});

test('an exit time or a narrower condition first is not shadowing; overlaps are noted', () => {
  const f = lint({
    entry: 'idle',
    states: [anim('idle'), anim('walk'), anim('run'), anim('turn')],
    transitions: [
      // Narrower first: fine, this is how priorities are meant to be used.
      { from: 'idle', to: 'run', conditions: [{ input: 'speed', op: '>', value: 0.6 }] },
      { from: 'idle', to: 'walk', conditions: [{ input: 'speed', op: '>', value: 0.1 }] },
      // Waits for an exit time, so it does not always fire first.
      { from: 'walk', to: 'idle', exitTime: 1 },
      { from: 'walk', to: 'run', conditions: [{ input: 'speed', op: '>', value: 0.6 }] },
      // Partly overlapping ranges to different states: the order decides between 0.3 and 0.7.
      { from: 'run', to: 'idle', conditions: [{ input: 'speed', op: '<', value: 0.7 }] },
      { from: 'run', to: 'turn', conditions: [{ input: 'speed', op: '>', value: 0.3 }, { input: 'grounded' }] },
      { from: 'turn', to: 'idle', exitTime: 1 },
    ],
  });
  assert.deepEqual(codes(f), ['overlap 6']);
  assert.equal(f[0].severity, 'info');
  assert.match(f[0].message, /Transitions 5 \(run → idle\) and 6 \(run → turn\) can both hold \(speed > 0.3 and < 0.7, grounded true\); transition 5 wins/);
});

test('immediate transitions, once states with no exit, and layers that change nothing', () => {
  const f = lint(
    {
      entry: 'a',
      states: [anim('a'), anim('b', { loop: false }), anim('c', { loop: false }), { name: 'rest', type: 'empty', loop: false }],
      transitions: [
        { from: 'a', to: 'b' },
        { from: 'a', to: 'c', conditions: [{ input: 'jump' }] },
        { from: 'c', to: 'rest', exitTime: 1 },
      ],
    },
    {
      layers: [
        { name: 'masked', mask: { default: 0, bones: { spine: 0 } }, entry: 'x', states: [anim('x')] },
        { name: 'off', weight: 0, entry: 'x', states: [anim('x')] },
        { name: 'driven', weight: 0, weightInput: 'speed', entry: 'x', states: [anim('x')] },
      ],
    },
  );
  // The immediate transition always fires first, so the jump to c never can, and c and rest are
  // never reached.
  assert.deepEqual(codes(f), ['immediate 1', 'shadowed 2', 'noExit b', 'unreachable c', 'unreachable rest', 'masked masked', 'silent off']);
});

test('every finding has a message, a path and something to select', () => {
  const sm = {
    version: 1,
    machines: [{ name: 'm', inputs: [{ name: 'unused', type: 'bool' }], layers: [{ name: 'base', entry: 'a', states: [anim('a'), anim('b')] }] }],
  };
  const f = lintStateMachines(sm, doc);
  assert.deepEqual(
    f.map((x) => [x.code, x.path, x.target]),
    [
      ['unreachable', "m › base › state 'b'", { kind: 'state', name: 'b' }],
      ['unusedInput', "m › input 'unused'", { kind: 'input', name: 'unused' }],
    ],
  );
  assert.equal(lintText('noExit', { state: 'x' }), "'x' plays once and then holds its last frame: no transition leaves it.");
  // A machine the validator refuses is not linted.
  sm.machines[0].layers[0].entry = 'nowhere';
  assert.deepEqual(lintStateMachines(sm, doc), []);
});

test('windows: an exit time outside one, and transitions that share no moment', () => {
  const states = [anim('a', { loop: false }), anim('b'), anim('c')];
  const go = (from, to, extra) => ({ from, to, conditions: [{ input: 'jump' }], ...extra });
  const back = [go('b', 'a'), go('c', 'a')];
  const list = (...transitions) => codes(lint({ entry: 'a', states, transitions: [...transitions, ...back] })).filter((c) => !c.startsWith('unreachable'));
  // Played once, the state is past the window by then; a loop comes round to it.
  assert.deepEqual(list(go('a', 'b', { exitTime: 0.8, window: [0.2, 0.5] }), go('a', 'c')), ['outsideWindow 1']);
  assert.deepEqual(list(go('a', 'b', { exitTime: 0.2, window: [0.4, 0.5] }), go('a', 'c')), []);
  assert.deepEqual(list(go('a', 'b'), go('b', 'c', { exitTime: 0.8, window: [0.2, 0.5] })).slice(0, 1), ['outsideWindow 2']);
  assert.deepEqual(list(go('a', 'b'), go('b', 'c', { exitTime: 1, window: [0.2, 0.5] })).filter((c) => c.startsWith('outside')), []);
  // An earlier transition hides a later one only where its window covers the later one's.
  assert.deepEqual(list(go('a', 'b', { window: [0, 0.4] }), go('a', 'c', { window: [0.5, 1] })), []);
  assert.deepEqual(list(go('a', 'b', { window: [0.2, 0.9] }), go('a', 'c', { window: [0.5, 0.8] })), ['shadowed 2']);
  // A window is a reason to wait, so no condition is needed.
  assert.deepEqual(list({ from: 'a', to: 'b', window: [0.5, 1] }, go('a', 'c', { window: [0, 0.4] })), []);
});

test('random picks: weighted transitions do not hide each other, and a lone weight is pointed out', () => {
  const states = [anim('a'), anim('b'), anim('c')];
  const go = (from, to, extra) => ({ from, to, conditions: [{ input: 'jump' }], ...extra });
  const back = [go('b', 'a'), go('c', 'a')];
  const list = (...transitions) => codes(lint({ entry: 'a', states, transitions: [...transitions, ...back] }));
  assert.deepEqual(list(go('a', 'b', { weight: 1 }), go('a', 'c', { weight: 2 })), []);
  assert.ok(list(go('a', 'b'), go('a', 'c', { weight: 2 })).includes('shadowed 2'));
  assert.deepEqual(list(go('a', 'b', { weight: 1, exitTime: 1 }), go('a', 'c')).filter((c) => c.startsWith('lone')), ['loneWeight 1']);
});
