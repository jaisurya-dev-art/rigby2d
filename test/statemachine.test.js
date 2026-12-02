// SPDX-License-Identifier: MIT OR Apache-2.0
// State machine runtime (src/core/statemachine.js). Compiling: names to indices, defaults, group
// scopes and condition evaluation.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonJson } from '../src/core/interop.js';
import {
  COND,
  CURVE,
  FROM_ANY,
  FROM_GROUP,
  INPUT,
  INTERRUPT,
  MachineError,
  OP,
  STATE,
  SYNC,
  compileMachine,
  conditionHolds,
  machineNames,
  transitionCurve,
} from '../src/core/statemachine.js';
import { heroMachines, machineRigJson } from './fixtures/machine-rig.js';

const rig = (sm = heroMachines()) => readSkeletonJson({ ...machineRigJson(), stateMachines: sm }, 'rig').skeleton;
const withMachine = (edit) => {
  const sm = heroMachines();
  edit(sm.machines[0]);
  return rig(sm);
};

test('machineNames lists the stored machines', () => {
  assert.deepEqual(machineNames(rig()), ['hero']);
  assert.deepEqual(machineNames(rig(null)), []);
});

test('compileMachine refuses missing, newer or invalid machines', () => {
  assert.throws(() => compileMachine(rig(null)), (e) => e instanceof MachineError && /no state machines/.test(e.message));
  assert.throws(() => compileMachine(rig(), 'villain'), /no state machine named 'villain'/);
  assert.throws(() => compileMachine(rig({ version: 2, machines: [{}] })), /format version 2/);
  const bad = withMachine((m) => (m.layers[0].entry = 'nope'));
  assert.throws(
    () => compileMachine(bad),
    (e) => e instanceof MachineError && e.problems.length === 1 && /'entry' must name a state or group/.test(e.message),
  );
});

test('inputs get value slots, defaults and ranges', () => {
  const m = compileMachine(rig());
  assert.equal(m.name, 'hero');
  const byName = Object.fromEntries(m.inputs.map((i) => [i.name, i]));
  assert.deepEqual(
    m.inputs.map((i) => [i.name, i.type, i.slot]),
    [
      ['speed', INPUT.number, 0],
      ['grounded', INPUT.bool, 1],
      ['jump', INPUT.trigger, 2],
      ['aim', INPUT.number, 3],
      ['weapon', INPUT.enum, 4],
      ['move', INPUT.vector2, 5],
    ],
  );
  assert.equal(m.slots, 7);
  assert.deepEqual(byName.grounded.default, [1]);
  assert.deepEqual(byName.weapon.default, [0]);
  assert.deepEqual(byName.move.default, [0, 0]);
  assert.deepEqual([byName.speed.min, byName.speed.max], [0, 1]);
  assert.equal(m.inputIndex.get('aim'), 3);
  // A number default outside its range is clamped.
  const clamped = compileMachine(withMachine((mm) => (mm.inputs[0].default = 5)));
  assert.deepEqual(clamped.inputs[0].default, [1]);
  const named = compileMachine(withMachine((mm) => (mm.inputs[4].default = 'bow')));
  assert.deepEqual(named.inputs[4].default, [1]);
});

test('layers, states and transitions are resolved to indices', () => {
  const m = compileMachine(rig());
  const [base, aim] = m.layers;
  assert.equal(base.entry, 0);
  assert.equal(base.additive, false);
  assert.equal(base.weightInput, -1);
  assert.equal(aim.weightInput, 3);
  const [loco, jump, fall] = base.states;
  assert.equal(loco.type, STATE.blend1d);
  assert.equal(loco.input, 0);
  assert.equal(loco.sync, SYNC.normalized);
  assert.deepEqual(loco.points.map((p) => p.at), [0, 0.5, 1]);
  assert.deepEqual(loco.points.map((p) => p.animation), [0, 1, 2]);
  assert.equal(jump.type, STATE.animation);
  assert.equal(jump.animation, 3);
  assert.equal(jump.loop, false);
  assert.equal(fall.loop, true);
  assert.equal(jump.speed, 1);
  assert.equal(jump.speedInput, -1);
  assert.deepEqual(jump.enter, [{ type: 0, input: 1, value: [0] }]);
  assert.deepEqual(jump.exit, []);

  const [t0, t1, t2] = base.transitions;
  assert.deepEqual([t0.from, t0.to, t0.inertialize, t0.duration, t0.exitTime], [0, 1, true, 0.1, -1]);
  assert.deepEqual(t0.conditions, [{ kind: COND.trigger, slot: 2, op: OP['=='], value: 1 }]);
  assert.deepEqual([t1.from, t1.to, t1.exitTime, t1.inertialize], [1, 2, 1, false]);
  assert.deepEqual([t2.from, t2.to, t2.syncMarkers], [2, 0, true]);
  assert.deepEqual(t2.conditions, [{ kind: COND.bool, slot: 1, op: OP['=='], value: 1 }]);
  assert.deepEqual([t2.curve, t2.interrupt, t2.ordered, t2.self, t2.normalizedDuration], [CURVE.linear, INTERRUPT.none, true, false, false]);
  // Each state lists the transitions that leave it, in file order.
  assert.deepEqual(base.states.map((s) => s.transitions), [[0], [1], [2]]);
  assert.deepEqual(base.any, []);
});

test('blend points are sorted by position, keeping file order on ties', () => {
  const m = compileMachine(
    withMachine((mm) => {
      mm.layers[0].states[0].points = [
        { animation: 'run', at: 1 },
        { animation: 'walk', at: 0.5 },
        { animation: 'fall', at: 0.5 },
        { animation: 'idle', at: 0 },
      ];
    }),
  );
  assert.deepEqual(m.layers[0].states[0].points.map((p) => p.animation), [0, 1, 4, 2]);
});

test('groups resolve to their entries and scope transitions', () => {
  const sk = withMachine((mm) => {
    const l = mm.layers[0];
    l.groups = [
      { name: 'air', entry: 'inner', parent: 'all' },
      { name: 'all', entry: 'air' },
      { name: 'inner', entry: 'jump', parent: 'air' },
    ];
    l.states[0].group = 'all';
    l.states[1].group = 'inner';
    l.states[2].group = 'air';
    l.entry = 'all';
    l.transitions.push({ from: 'air', to: 'locomotion', conditions: [{ input: 'grounded' }] });
    l.transitions.push({ from: 'any', to: 'air', conditions: [{ input: 'speed', op: '<', value: 0 }], self: true });
  });
  const base = compileMachine(sk).layers[0];
  // 'all' → 'air' → 'inner' → 'jump'.
  assert.equal(base.entry, 1);
  assert.deepEqual(base.groups.map((g) => [g.name, g.parent, g.entry]), [
    ['air', 1, 1],
    ['all', -1, 1],
    ['inner', 0, 1],
  ]);
  // Outermost group first.
  assert.deepEqual(base.states.map((s) => s.groups), [[1], [1, 0, 2], [1, 0]]);
  const fromGroup = base.transitions[3];
  assert.deepEqual([fromGroup.from, fromGroup.fromGroup, fromGroup.to], [FROM_GROUP, 0, 0]);
  assert.deepEqual(base.groups[0].transitions, [3]);
  const fromAny = base.transitions[4];
  assert.deepEqual([fromAny.from, fromAny.to, fromAny.self], [FROM_ANY, 1, true]);
  assert.deepEqual(base.any, [4]);
});

test('transition options compile to codes', () => {
  const m = compileMachine(
    withMachine((mm) =>
      mm.layers[0].transitions.push({
        from: 'fall',
        to: 'jump',
        duration: 0.5,
        durationUnit: 'normalized',
        offset: 0.25,
        curve: [0.42, 0, 0.58, 1],
        interrupt: 'targetThenSource',
        orderedInterruption: false,
        actions: [{ type: 'fire', input: 'jump' }, { type: 'event', name: 'shout', string: 'hi' }],
      }),
    ),
  );
  const t = m.layers[0].transitions[3];
  assert.deepEqual([t.normalizedDuration, t.offset, t.curve, t.interrupt, t.ordered], [true, 0.25, CURVE.bezier, INTERRUPT.targetThenSource, false]);
  assert.deepEqual(t.actions, [
    { type: 1, input: 2, value: [1] },
    { type: 2, event: 1, name: 'shout', int: undefined, float: undefined, string: 'hi' },
  ]);
  assert.deepEqual(m.layers[0].states[2].transitions, [2, 3]);
});

test('masks become per-bone and per-slot weights', () => {
  const m = compileMachine(rig());
  const { mask } = m.layers[1];
  // Bones: root, hip, spine, arm, leg. Slots: body, gun.
  assert.deepEqual([...mask.bones], [0, 0, 1, 1, 0]);
  assert.deepEqual([...mask.slots], [0, 1]);
  assert.equal(mask.default, 0);
  assert.equal(m.layers[0].mask, null);
});

test('conditions compare input slots', () => {
  const sk = withMachine((mm) =>
    mm.layers[0].transitions.push({
      from: 'any',
      to: 'fall',
      conditions: [
        { input: 'speed', op: '>=', value: 0.5 },
        { input: 'grounded', value: false },
        { input: 'weapon', op: '!=', value: 'sword' },
        { input: 'move', component: 'x', op: '<', value: 0 },
        { input: 'move', component: 'y', op: '==', value: 2 },
        { input: 'move', component: 'length', op: '>', value: 2.2 },
      ],
    }),
  );
  const [speed, grounded, weapon, mx, my, len] = compileMachine(sk).layers[0].transitions[3].conditions;
  const v = new Float64Array([0.5, 0, 0, 0, 1, -1, 2]);
  assert.equal(conditionHolds(speed, v), true);
  assert.equal(conditionHolds(grounded, v), true);
  assert.equal(conditionHolds(weapon, v), true);
  assert.equal(conditionHolds(mx, v), true);
  assert.equal(conditionHolds(my, v), true);
  assert.equal(conditionHolds(len, v), true); // hypot(-1, 2) ≈ 2.236
  v[0] = 0.49;
  v[1] = 1;
  v[4] = 0;
  v[6] = 1;
  assert.deepEqual([speed, grounded, weapon, len].map((c) => conditionHolds(c, v)), [false, false, false, false]);
  for (const [op, expect] of [['==', [false, true, false]], ['!=', [true, false, true]], ['<', [true, false, false]], ['<=', [true, true, false]], ['>', [false, false, true]], ['>=', [false, true, true]]]) {
    const c = { kind: COND.number, slot: 0, op: OP[op], value: 1 };
    assert.deepEqual([0, 1, 2].map((x) => conditionHolds(c, new Float64Array([x]))), expect, op);
  }
});

test('transition curves', () => {
  const lin = { curve: CURVE.linear };
  const smooth = { curve: CURVE.smooth };
  const bez = { curve: CURVE.bezier, bezier: { bezier: [0.42, 0, 0.58, 1] } };
  assert.deepEqual([-1, 0, 0.25, 1, 2].map((t) => transitionCurve(lin, t)), [0, 0, 0.25, 1, 1]);
  assert.equal(transitionCurve(smooth, 0.5), 0.5);
  assert.equal(transitionCurve(smooth, 0.25), 0.15625);
  assert.equal(transitionCurve(bez, 0), 0);
  assert.equal(transitionCurve(bez, 1), 1);
  assert.ok(Math.abs(transitionCurve(bez, 0.5) - 0.5) < 1e-6);
  assert.ok(transitionCurve(bez, 0.2) < 0.2);
});
