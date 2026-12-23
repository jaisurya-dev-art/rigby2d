// SPDX-License-Identifier: MIT OR Apache-2.0
// State machine data: lossless storage in skeleton JSON, work files (snapshots) and .skel
// extension blocks, and validation against the skeleton.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonBinary, writeSkeletonBinary } from '../src/core/binary.js';
import { readSkeletonJson, writeSkeletonJson } from '../src/core/interop.js';
import { MACHINE_VERSION, decodeBlocks, encodeBlocks, formatProblems, hasStateMachines, validateStateMachines } from '../src/core/machinedata.js';
import { Skeleton } from '../src/core/model.js';
import { heroMachines, machineRigJson } from './fixtures/machine-rig.js';

const rig = (sm = heroMachines()) => readSkeletonJson({ ...machineRigJson(), ...(sm ? { stateMachines: sm } : {}) }, 'rig');
const problems = (sm, sk = rig(null).skeleton) => formatProblems(validateStateMachines(sm, sk));
/** heroMachines() with `edit` applied to its first machine. */
const edited = (edit) => {
  const sm = heroMachines();
  edit(sm.machines[0]);
  return sm;
};

test('state machines are kept by the JSON importer, separate from unknown keys', () => {
  const { skeleton, warnings } = rig();
  assert.deepEqual(skeleton.stateMachines, heroMachines());
  assert.equal(skeleton.extra.stateMachines, undefined);
  assert.deepEqual(warnings, []);
});

test('JSON export writes state machines back unchanged, unknown keys included', () => {
  const sm = heroMachines();
  sm.futureFlag = { a: 1 };
  sm.machines[0].editor = { zoom: 2 };
  sm.machines[0].layers[0].states[0].editor = { x: 10, y: -20 };
  sm.machines[0].layers[0].transitions[0].somethingNew = [1, 2];
  for (const version of ['3.8', '4.2', '4.3']) {
    const { json } = writeSkeletonJson(rig(sm).skeleton, { version });
    assert.deepEqual(json.stateMachines, sm, version);
  }
});

test('a skeleton without state machines exports without the key', () => {
  const { skeleton } = rig(null);
  assert.equal(skeleton.stateMachines, null);
  assert.equal('stateMachines' in writeSkeletonJson(skeleton, { version: '4.2' }).json, false);
  assert.equal('stateMachines' in skeleton.toObject(), false);
  // An emptied list is not written either.
  skeleton.stateMachines = { version: 1, machines: [] };
  assert.equal(hasStateMachines(skeleton.stateMachines), false);
  assert.equal('stateMachines' in skeleton.toObject(), false);
});

test('state machines survive the work file snapshot (undo, clone, save)', () => {
  const { skeleton } = rig();
  const again = Skeleton.fromObject(JSON.parse(skeleton.toSnapshot()));
  assert.deepEqual(again.stateMachines, heroMachines());
  assert.deepEqual(skeleton.clone().stateMachines, heroMachines());
  // Snapshots differ when a machine changes (dirty tracking and undo see it).
  const before = skeleton.toSnapshot();
  skeleton.stateMachines.machines[0].layers[0].transitions[0].duration = 0.3;
  assert.notEqual(skeleton.toSnapshot(), before);
});

test('a newer format version is kept with a warning', () => {
  const sm = { version: MACHINE_VERSION + 1, machines: [{ name: 'x', layers: 'whatever' }] };
  const { skeleton, warnings } = rig(sm);
  assert.deepEqual(skeleton.stateMachines, sm);
  assert.match(warnings.join('\n'), /newer/);
  assert.deepEqual(problems(sm), []);
  assert.deepEqual(writeSkeletonJson(skeleton, { version: '4.2' }).json.stateMachines, sm);
});

test('a stateMachines value that is not an object is dropped with a warning', () => {
  const { skeleton, warnings } = rig([1, 2]);
  assert.equal(skeleton.stateMachines, null);
  assert.match(warnings.join('\n'), /not an object/);
});

test('.skel files carry state machines in an appended block', () => {
  const sm = heroMachines();
  sm.machines[0].name = 'héros ✓'; // UTF-8
  const json = writeSkeletonJson(rig(sm).skeleton, { version: '4.3', binary: true }).json;
  const bytes = writeSkeletonBinary(json);
  const plain = writeSkeletonBinary({ ...json, stateMachines: undefined });
  // The skeleton data is unchanged; the block follows it.
  assert.deepEqual(bytes.subarray(0, plain.length), plain);
  assert.deepEqual([...bytes.subarray(plain.length, plain.length + 5)], [0x52, 0x47, 0x42, 0x59, 1]);
  const back = readSkeletonBinary(bytes);
  assert.deepEqual(back.stateMachines, sm);
  assert.deepEqual(readSkeletonJson(back, 'rig').skeleton.stateMachines, sm);
  assert.equal(readSkeletonBinary(plain).stateMachines, undefined);
});

test('.skel readers skip unknown blocks and still reject other trailing data', () => {
  const json = writeSkeletonJson(rig().skeleton, { version: '4.3', binary: true }).json;
  const bytes = writeSkeletonBinary(json);
  const unknown = [0x52, 0x47, 0x42, 0x59, 99, 3, 7, 8, 9];
  const withUnknown = new Uint8Array([...bytes, ...unknown]);
  assert.deepEqual(readSkeletonBinary(withUnknown).stateMachines, heroMachines());
  assert.throws(() => readSkeletonBinary(new Uint8Array([...bytes, 1, 2, 3])), /unexpected data after the animations/);
  assert.throws(() => readSkeletonBinary(new Uint8Array([...bytes, 0x52, 0x47, 0x42, 0x59, 1, 20, 1])), /unexpected end/);
  const bad = new Uint8Array([0x52, 0x47, 0x42, 0x59, 1, 2, 0x7b, 0x78]);
  assert.throws(() => decodeBlocks(bad, 0, {}), /invalid state machine block/);
});

test('encodeBlocks writes long payloads with a multi-byte length', () => {
  const sm = heroMachines();
  sm.machines[0].inputs[0].description = 'x'.repeat(300);
  const block = encodeBlocks({ stateMachines: sm });
  const out = {};
  decodeBlocks(block, 0, out);
  assert.deepEqual(out.stateMachines, sm);
  assert.equal(encodeBlocks({}).length, 0);
});

test('the example machine is valid', () => {
  assert.deepEqual(problems(heroMachines()), []);
  assert.deepEqual(problems(null), []);
});

test('validation finds structural problems', () => {
  assert.deepEqual(problems([]), ['stateMachines: must be an object']);
  assert.deepEqual(problems({ version: 1 }), ["stateMachines: 'machines' must be a list"]);
  assert.deepEqual(problems({ version: 0, machines: [] }), ["stateMachines: 'version' must be a whole number from 1"]);
  const two = heroMachines();
  two.machines.push(heroMachines().machines[0]);
  assert.deepEqual(problems(two), ["hero: another machine is also named 'hero'"]);
  assert.deepEqual(problems(edited((m) => (m.layers = []))), ['hero: needs at least one layer']);
});

test('validation checks inputs', () => {
  const cases = [
    [{ name: 'speed', type: 'bool' }, "hero › input 'speed': another input has the same name"],
    [{ name: 'a', type: 'float' }, "hero › input 'a': 'type' must be one of bool, number, trigger, enum, vector2"],
    [{ name: 'a', type: 'number', min: 2, max: 1 }, "hero › input 'a': 'min' is greater than 'max'"],
    [{ name: 'a', type: 'bool', default: 1 }, "hero › input 'a': 'default' must be true or false"],
    [{ name: 'a', type: 'trigger', default: true }, "hero › input 'a': a trigger has no default"],
    [{ name: 'a', type: 'trigger', buffer: -1 }, "hero › input 'a': 'buffer' must be at least 0 (seconds)"],
    [{ name: 'a', type: 'bool', buffer: 0.1 }, "hero › input 'a': only a trigger has a 'buffer'"],
    [{ name: 'a', type: 'enum', values: [] }, "hero › input 'a': 'values' must be a list of names"],
    [{ name: 'a', type: 'enum', values: ['x', 'x'] }, "hero › input 'a': 'values' has the same name twice"],
    [{ name: 'a', type: 'enum', values: ['x'], default: 'y' }, "hero › input 'a': 'default' must be one of x"],
    [{ name: 'a', type: 'vector2', default: [1] }, "hero › input 'a': 'default' must be [x, y]"],
  ];
  for (const [input, message] of cases) assert.deepEqual(problems(edited((m) => m.inputs.push(input))), [message]);
});

test('validation checks layers, states and groups', () => {
  const base = (edit) => problems(edited((m) => edit(m.layers[0], m)));
  assert.deepEqual(base((l) => (l.entry = 'nope')), ["hero › base: 'entry' must name a state or group in this layer"]);
  assert.deepEqual(base((l) => (l.weight = 2)), ["hero › base: 'weight' must be from 0 to 1"]);
  assert.deepEqual(base((l) => (l.weightInput = 'grounded')), ["hero › base: 'weightInput' must be a number input ('grounded' is bool)"]);
  assert.deepEqual(base((l) => (l.mode = 'multiply')), ["hero › base: 'mode' must be one of override, additive"]);
  assert.deepEqual(base((l) => l.states.push({ name: 'any', type: 'empty' })), ["hero › base › state 'any': 'any' is reserved"]);
  assert.deepEqual(base((l) => l.states.push({ name: 'fall', type: 'empty' })), ["hero › base › state 'fall': another state has the same name"]);
  assert.deepEqual(base((l) => (l.states[1].animation = 'fly')), ["hero › base › state 'jump': unknown animation 'fly'"]);
  assert.deepEqual(base((l) => (l.states[0].input = 'move')), ["hero › base › state 'locomotion': 'input' must be a number input ('move' is vector2)"]);
  assert.deepEqual(base((l) => (l.states[0].points = [])), ["hero › base › state 'locomotion': 'points' must list at least one animation"]);
  assert.deepEqual(base((l) => (l.states[0].points[1].at = '0.5')), ["hero › base › state 'locomotion' › point 2: 'at' must be a number"]);
  assert.deepEqual(base((l) => (l.states[2].type = 'machine')), ["hero › base › state 'fall': 'type' must be one of animation, blend1d, blend2d, direct, empty"]);
  assert.deepEqual(base((l) => (l.states[2].group = 'air')), ["hero › base › state 'fall': unknown group 'air'"]);
  assert.deepEqual(
    base((l) => l.states.push({ name: 'strafe', type: 'blend2d', input: 'move', points: [{ animation: 'walk', at: [0, 1] }, { animation: 'run', at: [0, 1] }] })),
    ["hero › base › state 'strafe' › point 2: another point is at the same place"],
  );
  assert.deepEqual(base((l) => l.states.push({ name: 'mix', type: 'direct', points: [{ animation: 'walk', input: 'jump' }] })), [
    "hero › base › state 'mix' › point 1: 'input' must be a number input ('jump' is trigger)",
  ]);

  // Groups: entries inside, parents known, no loops, no name clashes.
  const grouped = (edit) =>
    base((l) => {
      l.groups = [{ name: 'air', entry: 'jump' }];
      l.states[1].group = 'air';
      l.states[2].group = 'air';
      edit(l);
    });
  assert.deepEqual(grouped(() => {}), []);
  assert.deepEqual(grouped((l) => (l.groups[0].entry = 'locomotion')), ["hero › base › group 'air': its entry 'locomotion' is not inside the group"]);
  assert.deepEqual(grouped((l) => (l.groups[0].parent = 'sky')), ["hero › base › group 'air': unknown parent group 'sky'"]);
  assert.deepEqual(grouped((l) => l.groups.push({ name: 'fall', entry: 'fall' })), [
    "hero › base › state 'fall': a group has the same name",
    "hero › base › group 'fall': its entry 'fall' is not inside the group",
  ]);
  assert.deepEqual(
    grouped((l) => {
      l.groups.push({ name: 'sky', entry: 'air', parent: 'air' });
      l.groups[0].parent = 'sky';
    }),
    [
      "hero › base › group 'air': groups are nested inside each other in a loop",
      "hero › base › group 'sky': groups are nested inside each other in a loop",
    ],
  );
  // A group may enter through a nested group.
  assert.deepEqual(
    grouped((l) => {
      l.groups.push({ name: 'sky', entry: 'air' });
      l.groups[0].parent = 'sky';
      l.transitions.push({ from: 'sky', to: 'locomotion', conditions: [{ input: 'grounded' }] });
    }),
    [],
  );
});

test('validation checks masks', () => {
  const mask = (m) => problems(edited((mc) => (mc.layers[1].mask = m)));
  assert.deepEqual(mask({ bones: { tail: 1 } }), ["hero › aim › mask: unknown bone 'tail'"]);
  assert.deepEqual(mask({ slots: { gun: 1.5 } }), ["hero › aim › mask: the weight of slot 'gun' must be from 0 to 1"]);
  assert.deepEqual(mask({ constraints: { reach: 0.5 } }), []);
  assert.deepEqual(mask({ constraints: { grab: 1 } }), ["hero › aim › mask: unknown constraint 'grab'"]);
  assert.deepEqual(mask({ default: -1 }), ["hero › aim › mask: 'default' must be from 0 to 1"]);
});

test('validation checks transitions and conditions', () => {
  const tr = (t) => problems(edited((m) => m.layers[0].transitions.push({ from: 'any', to: 'jump', ...t })));
  assert.deepEqual(tr({}), []);
  assert.deepEqual(tr({ from: 'nowhere' }), ["hero › base › transition 4: 'from' must name a state, a group or 'any'"]);
  assert.deepEqual(tr({ to: 'any' }), ["hero › base › transition 4: 'to' must name a state or group"]);
  assert.deepEqual(tr({ exitTime: -1 }), ["hero › base › transition 4: 'exitTime' must be at least 0"]);
  const window = "hero › base › transition 4: 'window' must be [start, end], from 0 to 1 with start before end";
  assert.deepEqual(tr({ window: [0.4, 0.7] }), []);
  for (const w of [0.5, [0.5], [0.7, 0.4], [0.5, 0.5], [-0.1, 1], [0, 1.5]]) assert.deepEqual(tr({ window: w }), [window]);
  assert.deepEqual(tr({ weight: 0.5, repeat: false }), []);
  for (const weight of [0, -1, '1']) assert.deepEqual(tr({ weight }), ["hero › base › transition 4: 'weight' must be above 0"]);
  assert.deepEqual(tr({ weight: 1, repeat: 1 }), ["hero › base › transition 4: 'repeat' must be true or false"]);
  assert.deepEqual(tr({ duration: '1' }), ["hero › base › transition 4: 'duration' must be a number"]);
  assert.deepEqual(tr({ durationUnit: 'frames' }), ["hero › base › transition 4: 'durationUnit' must be one of seconds, normalized"]);
  assert.deepEqual(tr({ curve: [0, 0, 1] }), ["hero › base › transition 4: 'curve' must be 'linear', 'smooth' or [cx1, cy1, cx2, cy2]"]);
  assert.deepEqual(tr({ curve: [0.4, 0, 0.2, 1] }), []);
  assert.deepEqual(tr({ mode: 'snap' }), ["hero › base › transition 4: 'mode' must be one of crossfade, inertialize"]);
  assert.deepEqual(tr({ interrupt: 'any' }), ["hero › base › transition 4: 'interrupt' must be one of none, source, target, sourceThenTarget, targetThenSource"]);
  assert.deepEqual(tr({ self: 'yes' }), ["hero › base › transition 4: 'self' must be true or false"]);

  const cond = (c) => tr({ conditions: [c] });
  assert.deepEqual(cond({ input: 'grounded', value: false }), []);
  assert.deepEqual(cond({ input: 'grounded', op: '==' }), ["hero › base › transition 4 › condition 1: a bool condition has no 'op' (use 'value': true or false)"]);
  assert.deepEqual(cond({ input: 'jump', value: true }), ["hero › base › transition 4 › condition 1: a trigger condition has only 'input'"]);
  assert.deepEqual(cond({ input: 'speed', op: '=>', value: 1 }), ["hero › base › transition 4 › condition 1: 'op' must be one of == != < <= > >="]);
  assert.deepEqual(cond({ input: 'speed', op: '>=', value: 'fast' }), ["hero › base › transition 4 › condition 1: 'value' must be a number"]);
  assert.deepEqual(cond({ input: 'weapon', op: '==', value: 'bow' }), []);
  assert.deepEqual(cond({ input: 'weapon', op: '<', value: 'axe' }), [
    "hero › base › transition 4 › condition 1: 'op' must be == or !=",
    "hero › base › transition 4 › condition 1: 'value' must be one of the values of 'weapon'",
  ]);
  assert.deepEqual(cond({ input: 'move', component: 'length', op: '>', value: 0.5 }), []);
  assert.deepEqual(cond({ input: 'move', component: 'z', op: '>', value: 0.5 }), ["hero › base › transition 4 › condition 1: 'component' must be one of x, y, length"]);
  assert.deepEqual(cond({ input: 'missing' }), ["hero › base › transition 4 › condition 1: unknown input 'missing'"]);
});

test('validation checks actions', () => {
  const stateActions = (a) => problems(edited((m) => (m.layers[0].states[2].actions = [a])));
  assert.deepEqual(stateActions({ on: 'enter', type: 'fire', input: 'jump' }), []);
  assert.deepEqual(stateActions({ on: 'exit', type: 'event', name: 'footstep', int: 2 }), []);
  assert.deepEqual(stateActions({ type: 'fire', input: 'jump' }), ["hero › base › state 'fall' › action 1: 'on' must be enter or exit"]);
  assert.deepEqual(stateActions({ on: 'enter', type: 'event', name: 'boom' }), ["hero › base › state 'fall' › action 1: 'name' must name an event of the skeleton"]);
  assert.deepEqual(stateActions({ on: 'enter', type: 'fire', input: 'grounded' }), ["hero › base › state 'fall' › action 1: 'input' must be a trigger input ('grounded' is bool)"]);
  assert.deepEqual(stateActions({ on: 'enter', type: 'setInput', input: 'jump', value: true }), [
    "hero › base › state 'fall' › action 1: 'input' must be a bool or number or enum or vector2 input ('jump' is trigger)",
  ]);
  assert.deepEqual(stateActions({ on: 'enter', type: 'setInput', input: 'weapon', value: 'axe' }), ["hero › base › state 'fall' › action 1: 'value' does not fit the enum input 'weapon'"]);
  assert.deepEqual(stateActions({ on: 'enter', type: 'setInput', input: 'move', value: [1, 0] }), []);
  assert.deepEqual(stateActions({ on: 'enter', type: 'wave' }), ["hero › base › state 'fall' › action 1: 'type' must be one of setInput, fire, event"]);
  const transitionActions = (a) => problems(edited((m) => (m.layers[0].transitions[0].actions = [a])));
  assert.deepEqual(transitionActions({ type: 'fire', input: 'jump' }), []);
  assert.deepEqual(transitionActions({ on: 'enter', type: 'fire', input: 'jump' }), ["hero › base › transition 1 › action 1: a transition's actions run when it starts and have no 'on'"]);
});
