// SPDX-License-Identifier: MIT OR Apache-2.0
// Editing state machines (src/editor/machineedit.js) and keeping their references in step with
// renames elsewhere (src/core/machinerefs.js): every edit leaves a machine the runtime accepts.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renameBoneRefs, renameConstraint, renameSlotRefs } from '../src/core/constraintdata.js';
import { readSkeletonJson } from '../src/core/interop.js';
import { validateStateMachines, formatProblems } from '../src/core/machinedata.js';
import { renameAnimation, renameMachineRefs } from '../src/core/machinerefs.js';
import { Skeleton } from '../src/core/model.js';
import { StateMachine } from '../src/core/statemachine.js';
import {
  addInput,
  addMaskBones,
  addLayer,
  addMachine,
  addState,
  addTransition,
  anyPosition,
  conditionFor,
  conditionText,
  findMachine,
  layoutStates,
  machinesOf,
  moveLayer,
  moveTransition,
  removeInput,
  removeLayer,
  removeMachine,
  removeState,
  removeTransition,
  renameInput,
  renameLayer,
  renameMachine,
  renameState,
  setInputType,
  setMask,
  setMaskWeight,
  pickChance,
  transitionText,
  transitionsFrom,
  uniqueName,
  withChildren,
} from '../src/editor/machineedit.js';
import { heroMachines, machineRigJson } from './fixtures/machine-rig.js';

const rig = (sm = heroMachines()) => readSkeletonJson({ ...machineRigJson(), stateMachines: sm }, 'rig').skeleton;
const valid = (doc) => assert.deepEqual(formatProblems(validateStateMachines(doc.stateMachines, doc)), []);

test('uniqueName', () => {
  assert.equal(uniqueName(['a'], 'b'), 'b');
  assert.equal(uniqueName(['a', 'a 2'], 'a'), 'a 3');
});

test('a new machine plays at once', () => {
  const doc = rig(null);
  const m = addMachine(doc);
  assert.equal(m.name, 'machine');
  assert.equal(addMachine(doc).name, 'machine 2');
  assert.deepEqual(m.layers[0].states.map((s) => [s.name, s.type, s.animation]), [['idle', 'animation', 'idle']]);
  valid(doc);
  const sm = new StateMachine(doc, 'machine');
  sm.update(0.1);
  assert.equal(sm.currentState(), 'idle');
  // Without animations: an empty state.
  const bare = new Skeleton();
  assert.equal(addMachine(bare).layers[0].states[0].type, 'empty');
  valid(bare);
  assert.equal(renameMachine(doc, m, ' hero '), true);
  assert.equal(m.name, 'hero');
  assert.equal(renameMachine(doc, m, 'machine 2'), false);
  assert.equal(findMachine(doc, 'hero'), m);
  removeMachine(doc, m);
  assert.deepEqual(machinesOf(doc).map((x) => x.name), ['machine 2']);
});

test('inputs: add, rename everywhere, change type, remove with what uses them', () => {
  const doc = rig();
  const m = findMachine(doc, 'hero');
  const flag = addInput(m, 'bool');
  assert.deepEqual(flag, { name: 'flag', type: 'bool', default: false });
  assert.equal(addInput(m, 'enum').values.length, 2);
  assert.equal(renameInput(m, m.inputs[0], 'velocity'), true);
  assert.equal(m.layers[0].states[0].input, 'velocity');
  assert.equal(renameInput(m, m.inputs[0], 'jump'), false);
  renameInput(m, m.inputs[1], 'onGround');
  assert.deepEqual(m.layers[0].transitions[2].conditions, [{ input: 'onGround' }]);
  assert.equal(m.layers[0].states[1].actions[0].input, 'onGround');
  renameInput(m, m.inputs[3], 'aiming');
  assert.equal(m.layers[1].weightInput, 'aiming');
  valid(doc);

  // A trigger becomes a number: its conditions become valid number conditions.
  setInputType(m, m.inputs[2], 'trigger');
  setInputType(m, m.inputs[2], 'number');
  assert.equal(m.inputs[2].buffer, undefined);
  assert.deepEqual(m.layers[0].transitions[0].conditions, [{ input: 'jump', op: '>', value: 0 }]);
  valid(doc);

  removeInput(m, m.inputs.find((i) => i.name === 'aiming'));
  assert.equal(m.layers[1].weightInput, undefined);
  removeInput(m, m.inputs.find((i) => i.name === 'onGround'));
  assert.deepEqual(m.layers[0].transitions[2].conditions, []);
  assert.deepEqual(m.layers[0].states[1].actions, []);
  valid(doc);
});

test('conditionFor gives a valid condition for every type', () => {
  const doc = rig();
  const m = findMachine(doc, 'hero');
  const t = m.layers[0].transitions[1];
  for (const input of m.inputs) (t.conditions ??= []).push(conditionFor(input));
  valid(doc);
  assert.deepEqual(t.conditions.map(conditionText), ['speed > 0', 'grounded', 'jump', 'aim > 0', 'weapon == sword', 'move.length > 0.5']);
  assert.equal(conditionText({ input: 'grounded', value: false }), '!grounded');
  assert.equal(transitionText({ conditions: [{ input: 'jump' }], exitTime: 1 }), 'jump & @1');
  assert.equal(transitionText({ conditions: [{ input: 'dash' }], window: [0.4, 0.7] }), 'dash & @0.4-0.7');
});

test('layers: add, rename, reorder, keep at least one', () => {
  const doc = rig();
  const m = findMachine(doc, 'hero');
  const l = addLayer(m);
  assert.equal(l.name, 'layer');
  valid(doc);
  assert.equal(renameLayer(m, l, 'base'), false);
  assert.equal(renameLayer(m, l, 'face'), true);
  assert.equal(moveLayer(m, l, -1), true);
  assert.deepEqual(m.layers.map((x) => x.name), ['base', 'face', 'aim']);
  assert.equal(moveLayer(m, m.layers[0], -1), false);
  removeLayer(m, l);
  removeLayer(m, m.layers[1]);
  assert.equal(removeLayer(m, m.layers[0]), false);
  assert.deepEqual(m.layers.map((x) => x.name), ['base']);
});

test('states: add, rename with transitions and entry, remove with transitions', () => {
  const doc = rig();
  const m = findMachine(doc, 'hero');
  const base = m.layers[0];
  const run = addState(base, { animation: 'run', x: 300, y: 40 });
  assert.deepEqual(run, { name: 'run', type: 'animation', animation: 'run', editor: { x: 300, y: 40 } });
  const blend = addState(base, { type: 'blend1d', animation: 'walk', input: 'speed' });
  assert.deepEqual(blend.points, [{ animation: 'walk', at: 0 }]);
  assert.equal(addState(base, { type: 'empty' }).name, 'empty');
  assert.equal(addState(base, { type: 'animation', animation: 'jump' }).name, 'jump 2');
  assert.equal(addState(base, { type: 'empty', base: 'any' }).name, 'any 2');
  valid(doc);

  assert.equal(renameState(base, base.states[0], 'move'), true);
  assert.equal(base.entry, 'move');
  assert.deepEqual(base.transitions.map((t) => [t.from, t.to]), [['move', 'jump'], ['jump', 'fall'], ['fall', 'move']]);
  assert.equal(renameState(base, base.states[0], 'fall'), false);
  assert.equal(renameState(base, base.states[0], 'any'), false);
  valid(doc);

  assert.equal(removeState(base, base.states[0]), true);
  assert.equal(base.entry, 'jump');
  assert.deepEqual(base.transitions.map((t) => [t.from, t.to]), [['jump', 'fall']]);
  valid(doc);
  const one = m.layers[1];
  assert.equal(removeState(one, one.states[0]), false);
});

test('transitions: add, order among the same source, remove', () => {
  const doc = rig();
  const base = findMachine(doc, 'hero').layers[0];
  const t = addTransition(base, 'jump', 'locomotion');
  assert.deepEqual(t, { from: 'jump', to: 'locomotion', duration: 0.15, exitTime: 1, conditions: [] });
  const u = addTransition(base, 'locomotion', 'fall');
  assert.equal(u.exitTime, undefined);
  valid(doc);
  assert.deepEqual(transitionsFrom(base, 'locomotion').map((x) => x.to), ['jump', 'fall']);
  assert.equal(moveTransition(base, u, -1), true);
  assert.deepEqual(transitionsFrom(base, 'locomotion').map((x) => x.to), ['fall', 'jump']);
  assert.equal(moveTransition(base, u, -1), false);
  removeTransition(base, u);
  assert.deepEqual(transitionsFrom(base, 'locomotion').map((x) => x.to), ['jump']);
});

test('graph positions: the any-state node and placing loose states', () => {
  const doc = rig();
  const base = findMachine(doc, 'hero').layers[0];
  assert.equal(layoutStates(base), 3);
  // Around an ellipse, so no line runs through another state.
  assert.deepEqual(base.states.map((s) => [s.editor.x, s.editor.y]), [[0, 90], [315, 12], [315, 168]]);
  assert.deepEqual(anyPosition(base), { x: -220, y: -78 });
  addState(base, { type: 'empty' }).editor = undefined;
  assert.equal(layoutStates(base), 1);
  assert.deepEqual(base.states[3].editor, { x: 0, y: 278 });
});

test('renames elsewhere follow into state machines', () => {
  const doc = rig();
  const m = findMachine(doc, 'hero');
  renameBoneRefs(doc, 'spine', 'chest');
  assert.deepEqual(Object.keys(m.layers[1].mask.bones), ['chest', 'arm']);
  renameSlotRefs(doc, 'gun', 'rifle');
  assert.deepEqual(m.layers[1].mask.slots, { rifle: 1 });
  m.layers[1].mask.constraints = { reach: 1 };
  renameConstraint(doc, 'reach', 'grab');
  assert.deepEqual(m.layers[1].mask.constraints, { grab: 1 });
  m.layers[0].states[2].actions = [{ on: 'enter', type: 'event', name: 'shout' }];
  renameMachineRefs(doc, 'event', 'shout', 'yell');
  assert.equal(m.layers[0].states[2].actions[0].name, 'yell');

  const walk = doc.animations.find((a) => a.name === 'walk');
  renameAnimation(doc, walk, 'stroll');
  assert.equal(walk.name, 'stroll');
  assert.equal(m.layers[0].states[0].points[1].animation, 'stroll');
  // Typing through another animation's name leaves references alone while the names clash.
  renameAnimation(doc, walk, 'run');
  assert.equal(m.layers[0].states[0].points[1].animation, 'stroll');
  renameAnimation(doc, walk, 'run2');
  assert.equal(m.layers[0].states[0].points[2].animation, 'run');
});

test('renaming an animation also renames slider constraints and audio tracks that use it', () => {
  const doc = rig(null);
  doc.extra.constraints = [{ index: 1, data: { type: 'slider', name: 'turn', animation: 'walk', bones: [] } }];
  doc.audio = [{ sound: 'step.wav', animation: 'walk', offset: 0, volume: 1 }];
  renameAnimation(doc, doc.animations.find((a) => a.name === 'walk'), 'stroll');
  assert.equal(doc.extra.constraints[0].data.animation, 'stroll');
  assert.equal(doc.audio[0].animation, 'stroll');
});

test('the preview runs the machine, keeps inputs and states across edits, and logs', async () => {
  const { MachinePreview } = await import('../src/editor/machinepreview.js');
  const doc = rig();
  const p = new MachinePreview();
  p.start(doc, 'hero', 1);
  assert.ok(p.sm && p.pose && !p.error);
  p.step(doc, 1, 0.05);
  assert.deepEqual(p.layers().map((l) => [l.name, l.state]), [['base', 'locomotion'], ['aim', 'aiming']]);
  assert.equal(p.set('speed', 0.8), true);
  assert.equal(p.set('jump', true), true);
  p.step(doc, 1, 0.05);
  assert.equal(p.layers()[0].state, 'jump');
  assert.ok(p.log.some((e) => e.kind === 'transition' && e.text === 'base › locomotion → jump'));
  p.step(doc, 1, 0.01);
  assert.ok(p.log.some((e) => e.kind === 'event' && e.text === 'jump › shout'));
  // An edit rebuilds it: the input value and the state carry over, quietly.
  const before = p.logCount;
  findMachine(doc, 'hero').layers[0].transitions[0].duration = 0.3;
  p.step(doc, 2, 0.01);
  assert.equal(p.get('speed'), 0.8);
  assert.equal(p.layers()[0].state, 'jump');
  assert.equal(p.logCount, before);
  // A broken machine says why, and runs again once fixed.
  findMachine(doc, 'hero').layers[0].entry = 'nowhere';
  p.step(doc, 3, 0.01);
  assert.equal(p.sm, null);
  assert.match(p.error.join('\n'), /'entry' must name a state/);
  findMachine(doc, 'hero').layers[0].entry = 'locomotion';
  p.step(doc, 4, 0.01);
  assert.ok(p.sm);
  p.restart();
  assert.equal(p.get('speed'), 0);
  p.stop();
  assert.equal(p.on, false);
});

test('groups: add, nest, rename with references, remove', async () => {
  const { addGroup, groupMembers, removeGroup, renameGroup, setGroup } = await import('../src/editor/machineedit.js');
  const doc = rig();
  const base = findMachine(doc, 'hero').layers[0];
  const [loco, jump, fall] = base.states;
  const air = addGroup(base, jump, 'air');
  setGroup(base, fall, 'air');
  assert.deepEqual(air, { name: 'air', entry: 'jump' });
  const inner = addGroup(base, fall, 'falling');
  assert.equal(inner.parent, 'air');
  assert.deepEqual(groupMembers(base, 'air').map((s) => s.name), ['jump', 'fall']);
  addTransition(base, 'air', 'locomotion');
  addTransition(base, 'locomotion', 'falling');
  valid(doc);
  assert.equal(renameGroup(base, air, 'locomotion'), false);
  assert.equal(renameGroup(base, air, 'airborne'), true);
  assert.equal(inner.parent, 'airborne');
  assert.equal(base.transitions.at(-2).from, 'airborne');
  valid(doc);
  removeGroup(base, base.groups[0]);
  assert.equal(fall.group, 'falling');
  assert.equal(inner.parent, undefined);
  assert.equal(jump.group, undefined);
  assert.equal(loco.group, undefined);
  assert.ok(!base.transitions.some((t) => t.from === 'airborne'));
  valid(doc);
  removeGroup(base, inner);
  assert.equal(base.groups, undefined);
  assert.ok(!base.transitions.some((t) => t.to === 'falling'));
  valid(doc);
});

test('masks: add bones with their children, set and clear weights', () => {
  const doc = rig();
  const layer = findMachine(doc, 'hero').layers[0];
  assert.deepEqual(withChildren(doc, ['spine'], false), ['spine']);
  assert.deepEqual(withChildren(doc, ['spine'], true), ['spine', 'arm']);
  assert.deepEqual(withChildren(doc, ['hip'], true), ['hip', 'spine', 'arm', 'leg']);
  addMaskBones(layer, doc, ['spine'], { children: true });
  assert.deepEqual(layer.mask, { default: 0, bones: { spine: 1, arm: 1 }, slots: {} });
  setMaskWeight(layer, 'bones', 'arm', 2);
  setMaskWeight(layer, 'slots', 'gun', 0.5);
  assert.deepEqual(layer.mask, { default: 0, bones: { spine: 1, arm: 1 }, slots: { gun: 0.5 } });
  setMaskWeight(layer, 'bones', 'spine', null);
  assert.deepEqual(layer.mask.bones, { arm: 1 });
  assert.equal(validateStateMachines(doc.stateMachines, doc).length, 0);
  // The runtime reads it: unlisted bones get the default.
  const m = new StateMachine(doc, 'hero');
  assert.equal(m.data.layers[0].mask.bones[doc.bones.findIndex((b) => b.name === 'arm')], 1);
  assert.equal(m.data.layers[0].mask.bones[doc.bones.findIndex((b) => b.name === 'leg')], 0);
  setMask(layer, false);
  assert.equal(layer.mask, undefined);
});

test('the chance of a random pick is its share among the same conditions', () => {
  const tr = (from, weight, input) => ({ from, to: 'x', weight, conditions: input ? [{ input }] : [] });
  const transitions = [tr('idle', 3), tr('idle', 1), tr('idle', 1, 'attack'), tr('run', 5), tr('idle')];
  assert.deepEqual(transitions.slice(0, 4).map((x) => pickChance({ transitions }, x)), [0.75, 0.25, 1, 1]);
  assert.equal(pickChance({}, tr('idle', 1)), 0);
});
