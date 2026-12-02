// SPDX-License-Identifier: MIT OR Apache-2.0
// State machine poses (StateMachine.apply and posemix.js): blends, crossfades, layer weights,
// masks, additive layers and interrupted transitions.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonJson } from '../src/core/interop.js';
import { Pose } from '../src/core/pose.js';
import { Inertia, PoseFrame, PoseMix } from '../src/core/posemix.js';
import { StateMachine } from '../src/core/statemachine.js';
import { heroMachines, machineRigJson } from './fixtures/machine-rig.js';

// Bones: root 0, hip 1, spine 2 (setup 90°), arm 3 (0°), leg 4 (-90°). Slots: body 0, gun 1.
const SPINE = 2;
const ARM = 3;
const LEG = 4;

function setup(edit) {
  const sm = heroMachines();
  if (edit) edit(sm.machines[0]);
  const sk = readSkeletonJson({ ...machineRigJson(), stateMachines: sm }, 'rig').skeleton;
  return { sk, m: new StateMachine(sk), pose: new Pose(sk) };
}

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} ${a} ≠ ${b}`);
const rot = (pose, bone) => pose.local[bone].rotation;

/** A base layer of single-animation states with the given transitions. */
function states(names, transitions, entry = names[0]) {
  return (mm) => {
    mm.layers[0].states = names.map((n) => ({ name: n, type: 'animation', animation: n }));
    mm.layers[0].entry = entry;
    mm.layers[0].transitions = transitions;
  };
}

test('before the first update the pose is the setup pose', () => {
  const { m, pose } = setup();
  m.apply(pose);
  assert.deepEqual([rot(pose, SPINE), rot(pose, ARM), rot(pose, LEG)], [90, 0, -90]);
});

test('a 1D blend mixes its points by weight', () => {
  const { m, pose } = setup();
  m.update(0);
  m.apply(pose);
  assert.deepEqual([rot(pose, SPINE), rot(pose, LEG)], [90, -90]); // idle
  m.set('speed', 0.25); // idle 0.5, walk 0.5 (walk: spine +10, leg -20 at 0)
  m.update(0);
  m.apply(pose);
  near(rot(pose, SPINE), 95);
  near(rot(pose, LEG), -100);
  m.set('speed', 0.75); // walk 0.5, run 0.5 (run: spine +20)
  m.update(0);
  m.apply(pose);
  near(rot(pose, SPINE), 105);
});

test('a direct blend under full weight keeps the rest of the pose below', () => {
  const { m, pose } = setup((mm) => {
    mm.layers[0].states = [{ name: 'mix', type: 'direct', points: [{ animation: 'walk', input: 'speed' }] }];
    mm.layers[0].entry = 'mix';
    mm.layers[0].transitions = [];
  });
  m.set('speed', 0.5);
  m.update(0);
  m.apply(pose);
  near(rot(pose, SPINE), 95);
});

test('a crossfade fades keys only the source has back to the pose below, without a jump at the end', () => {
  const { m, pose } = setup(states(['aim', 'fall'], [{ from: 'aim', to: 'fall', conditions: [{ input: 'jump' }], duration: 1 }]));
  m.update(0.1);
  m.apply(pose);
  near(rot(pose, ARM), 45);
  assert.equal(pose.attachment[1], 'gun2');
  m.fire('jump');
  m.update(0.1);
  m.update(0.25); // progress 0.25
  m.apply(pose);
  near(rot(pose, ARM), 0.75 * 45);
  near(rot(pose, SPINE), 90 - 0.25 * 5);
  assert.equal(pose.attachment[1], 'gun2'); // the source still weighs more
  m.update(0.5); // progress 0.75
  m.apply(pose);
  near(rot(pose, ARM), 0.25 * 45);
  near(rot(pose, SPINE), 90 - 0.75 * 5);
  assert.equal(pose.attachment[1], 'gun');
  m.update(0.25); // ends
  m.apply(pose);
  assert.equal(m.transitionOf(), null);
  near(rot(pose, ARM), 0);
  near(rot(pose, SPINE), 85);
});

test('transition curves shape the crossfade', () => {
  const { m, pose } = setup(states(['aim', 'fall'], [{ from: 'aim', to: 'fall', conditions: [{ input: 'jump' }], duration: 1, curve: 'smooth' }]));
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  m.update(0.25);
  m.apply(pose);
  near(rot(pose, ARM), (1 - 0.15625) * 45);
});

test('layer weight and mask scale the layer; discrete values switch at 0.5', () => {
  const { m, pose } = setup();
  m.update(0);
  m.apply(pose);
  near(rot(pose, ARM), 0); // aim at 0
  m.set('aim', 0.5);
  m.update(0);
  m.apply(pose);
  near(rot(pose, ARM), 22.5);
  assert.equal(pose.attachment[1], 'gun2');
  m.set('aim', 0.4);
  m.update(0);
  m.apply(pose);
  near(rot(pose, ARM), 18);
  assert.equal(pose.attachment[1], 'gun');
});

test('a mask keeps unmasked bones at the pose below', () => {
  const { m, pose } = setup((mm) => {
    mm.layers[1].states[0].animation = 'run'; // keys spine and leg
    mm.layers[1].mask = { default: 0, bones: { spine: 1 } };
  });
  m.set('aim', 1);
  m.update(0);
  m.apply(pose);
  near(rot(pose, SPINE), 110); // run's spine
  near(rot(pose, LEG), -90); // idle's leg, run's masked away
  m.set('aim', 0.5);
  m.update(0);
  m.apply(pose);
  near(rot(pose, SPINE), 100);
});

test('an additive layer adds its change from the setup pose', () => {
  const { m, pose } = setup((mm) => {
    mm.layers[0].states = [{ name: 'fall', type: 'animation', animation: 'fall' }];
    mm.layers[0].entry = 'fall';
    mm.layers[0].transitions = [];
    mm.layers[1] = { name: 'lean', mode: 'additive', weightInput: 'aim', entry: 'walk', states: [{ name: 'walk', type: 'animation', animation: 'walk' }] };
  });
  m.set('aim', 1);
  m.update(0);
  m.apply(pose);
  near(rot(pose, SPINE), 95); // 85 + 10
  m.set('aim', 0.5);
  m.update(0);
  m.apply(pose);
  near(rot(pose, SPINE), 90);
});

test('colors and IK mixes blend', () => {
  const { m, pose } = setup((mm) => {
    mm.layers[1].states[0].animation = 'flash';
    mm.layers[1].mask = null;
  });
  m.set('aim', 0.5);
  m.update(0);
  m.apply(pose);
  const [r, g, b, a] = pose.color[0];
  near(r, 1);
  near(g, 0.5);
  near(b, 0.5);
  near(a, 1 - 0.5 * (1 - 128 / 255));
  near(pose.ik[0].mix, 0.5);
});

test('an interrupted transition blends on from the pose it had reached', () => {
  const { m, pose } = setup(
    states(
      ['aim', 'fall', 'jump'],
      [
        { from: 'aim', to: 'fall', conditions: [{ input: 'jump' }], duration: 1, interrupt: 'target' },
        { from: 'fall', to: 'jump', conditions: [{ input: 'speed', op: '>', value: 0.5 }], duration: 1 },
      ],
    ),
  );
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  m.update(0.5);
  m.apply(pose);
  const before = new PoseFrame().copy(pose);
  m.set('speed', 1);
  m.update(0.01); // interrupts: fall → jump starts from the frozen pose
  assert.equal(m.layers[0].transition.frozen, true);
  m.apply(pose);
  // Progress 0: exactly the pose it had reached, so nothing jumps.
  near(rot(pose, ARM), before.local[ARM].rotation);
  near(rot(pose, SPINE), before.local[SPINE].rotation);
  m.update(0.5); // halfway from the frozen pose to jump (spine 80, arm 0)
  m.apply(pose);
  near(rot(pose, ARM), before.local[ARM].rotation / 2);
  near(rot(pose, SPINE), (before.local[SPINE].rotation + 80) / 2);
  m.update(1);
  m.apply(pose);
  near(rot(pose, ARM), 0);
  near(rot(pose, SPINE), 80);
});

test('the physics time since the last apply goes to the pose', () => {
  const { m, pose } = setup();
  m.update(0.1);
  m.update(0.05);
  assert.ok(Math.abs(m.physicsDelta - 0.15) < 1e-12);
  m.apply(pose);
  assert.equal(m.physicsDelta, 0);
});

test('PoseMix: deform entries missing on one side count as zeros; constraint values blend', () => {
  const frame = (deform, state) => {
    const f = new PoseFrame();
    Object.assign(f, {
      local: [{ x: 0, y: 0, rotation: 0, scale_x: 1, scale_y: 1, shear_x: 0, shear_y: 0 }],
      inherit: ['normal'],
      attachment: ['a'],
      color: [[1, 1, 1, 1]],
      dark: [null],
      drawOrder: [0],
      sequence: [-1],
      deform: new Map(Object.entries(deform)),
      ik: [],
      constraintState: [state],
    });
    return f;
  };
  const below = frame({ '0/a': [2, 2] }, { mix: { rotate: 1 }, time: 0, mode: 'x' });
  const p = frame({ '0/b': [4, 4] }, { mix: { rotate: 0 }, time: 1, mode: 'y' });
  const mix = new PoseMix();
  mix.begin(below);
  mix.add(p, 0.5);
  assert.deepEqual(mix.result.deform.get('0/a'), [1, 1]);
  assert.deepEqual(mix.result.deform.get('0/b'), [2, 2]);
  assert.deepEqual(mix.result.constraintState[0], { mix: { rotate: 0.5 }, time: 0.5, mode: 'y' });
  const out = frame({}, { mix: { rotate: 9 }, time: 9, mode: 'z' });
  mix.write(out, { ik: [] }, 0.5, null, ['c']);
  assert.deepEqual(out.deform.get('0/a'), [1.5, 1.5]);
  assert.deepEqual(out.deform.get('0/b'), [1, 1]);
  assert.deepEqual(out.constraintState[0], { mix: { rotate: 0.75 }, time: 0.25, mode: 'y' });
  const masked = frame({}, { mix: { rotate: 9 }, time: 9, mode: 'z' });
  mix.write(masked, { ik: [] }, 1, { bones: [1], slots: [0], constraints: new Map([['c', 0]]), default: 1 }, ['c']);
  assert.deepEqual(masked.deform.get('0/a'), [2, 2]);
  assert.deepEqual(masked.constraintState[0], { mix: { rotate: 1 }, time: 0, mode: 'x' });
});

/** x(t) from docs/state-machines-format.md, "Blending a transition". */
function inertiaOffset(x0, v0, t1, t) {
  let sign = 1;
  if (x0 < 0) {
    x0 = -x0;
    v0 = -v0;
    sign = -1;
  }
  if (v0 > 0) v0 = 0;
  if (v0 < 0) t1 = Math.min(t1, (-5 * x0) / v0);
  if (t >= t1) return 0;
  const a0 = (-8 * v0 * t1 - 20 * x0) / t1 ** 2;
  const A = -(a0 * t1 ** 2 + 6 * v0 * t1 + 12 * x0) / (2 * t1 ** 5);
  const B = (3 * a0 * t1 ** 2 + 16 * v0 * t1 + 30 * x0) / (2 * t1 ** 4);
  const C = -(3 * a0 * t1 ** 2 + 12 * v0 * t1 + 20 * x0) / (2 * t1 ** 3);
  return sign * (A * t ** 5 + B * t ** 4 + C * t ** 3 + (a0 / 2) * t ** 2 + v0 * t + x0);
}

test('inertialize: only the target plays; the gap from the last pose fades out over the duration', () => {
  const { m, pose } = setup(); // locomotion → jump inertializes over 0.1 s
  m.update(0.1);
  m.apply(pose);
  m.update(0.1);
  m.apply(pose);
  near(rot(pose, SPINE), 90); // idle
  m.fire('jump');
  m.update(0.05);
  assert.equal(m.currentState(0), 'jump');
  m.apply(pose);
  near(rot(pose, SPINE), 90, 'no jump at the start');
  m.update(0.05); // halfway, at rest before: x₀ = 10, v₀ = 0
  m.apply(pose);
  near(rot(pose, SPINE), 80 + inertiaOffset(10, 0, 0.1, 0.05));
  assert.ok(rot(pose, SPINE) > 80 && rot(pose, SPINE) < 90);
  m.update(0.05);
  m.apply(pose);
  near(rot(pose, SPINE), 80);
  assert.equal(m.layers[0].transition, null);
});

test('inertialize: the motion before carries on (velocity from the last two poses)', () => {
  const { m, pose } = setup(states(['walk', 'fall'], [{ from: 'walk', to: 'fall', conditions: [{ input: 'jump' }], duration: 0.2, mode: 'inertialize' }]));
  const legs = [];
  for (let i = 0; i < 3; i++) {
    m.update(0.05);
    m.apply(pose);
    legs.push(rot(pose, LEG));
  }
  // Walk: the leg turns at 80°/s.
  near(legs[2] - legs[1], 4);
  m.fire('jump');
  m.update(0.05);
  m.apply(pose);
  near(rot(pose, LEG), legs[2], 'no jump at the start');
  // Fall has no leg key: the target is the setup -90.
  const x0 = legs[2] + 90;
  const v0 = (legs[2] - legs[1]) / 0.05;
  for (const t of [0.05, 0.1, 0.15]) {
    m.update(0.05);
    m.apply(pose);
    near(rot(pose, LEG), -90 + inertiaOffset(x0, v0, 0.2, t), `at ${t}`);
  }
  // Then the target alone.
  m.update(0.05);
  m.apply(pose);
  near(rot(pose, LEG), -90);
});

test('inertialize: an interrupting transition blends on from the pose reached', () => {
  const { m, pose } = setup();
  m.update(0.1);
  m.apply(pose);
  m.fire('jump');
  m.update(0.01);
  m.apply(pose);
  m.update(0.04);
  m.apply(pose);
  const before = rot(pose, SPINE);
  assert.ok(before > 80 && before < 90);
  m.setState(0, 'fall', 0.1);
  m.apply(pose);
  near(rot(pose, SPINE), before);
  m.update(0.1);
  m.apply(pose);
  near(rot(pose, SPINE), 85);
});

test('Inertia: rotations take the short way round; missing values are left alone', () => {
  const frame = (rotation, deform) => ({ local: [{ x: 0, y: 0, rotation, scale_x: 1, scale_y: 1, shear_x: 0, shear_y: 0 }], color: [], dark: [], deform: new Map(deform ?? []), ik: [], constraintState: [] });
  const target = frame(-170);
  const inertia = new Inertia().begin(target, frame(170, [['a', [2, 4]]]), null, 0, 1);
  const now = frame(-170);
  inertia.apply(now, 0);
  near(now.local[0].rotation, -190); // 170 is −190, 20° away, not 340°
  assert.deepEqual(now.deform.get('a'), [2, 4]); // a deform only before: from zeros
  const later = frame(-170);
  inertia.apply(later, 1);
  near(later.local[0].rotation, -170);
});
