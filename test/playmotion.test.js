// SPDX-License-Identifier: MIT OR Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Skeleton } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { PlayMotion, guessMotionInputs, motionFor, pushOf, rootBoneOf, rootOffset, takeRootMotion } from '../src/editor/playmotion.js';
import { readSkeletonJson } from '../src/core/interop.js';
import { StateMachine } from '../src/core/statemachine.js';

const hero = {
  name: 'hero',
  inputs: [
    { name: 'aim', type: 'vector2' },
    { name: 'move', type: 'vector2' },
    { name: 'jump', type: 'trigger' },
    { name: 'isGrounded', type: 'bool', default: true },
  ],
};

test('motion inputs are guessed from their names', () => {
  assert.deepEqual(guessMotionInputs(hero), { move: 'move', jump: 'jump', grounded: 'isGrounded' });
  assert.deepEqual(guessMotionInputs({ inputs: [{ name: 'speed', type: 'number', min: 0, max: 2 }, { name: 'aim', type: 'vector2' }] }), { move: 'speed', jump: null, grounded: null });
  assert.deepEqual(guessMotionInputs({ inputs: [] }), { move: null, jump: null, grounded: null });
});

test('stored settings win, cleaned, and a missing input falls back to the guess', () => {
  const s = motionFor(hero, { hero: { mode: 'input', speed: -5, gravity: 'x', move: 'gone', jump: '' } });
  assert.equal(s.mode, 'input');
  assert.equal(s.speed, 0);
  assert.equal(s.gravity, 2400);
  assert.equal(s.move, 'move');
  // An empty name turns the jump off.
  assert.equal(s.jump, null);
  assert.equal(motionFor(hero, {}).mode, 'inPlace');
});

test('how far an input pushes', () => {
  assert.equal(pushOf({ type: 'vector2' }, [-0.5, 1]), -0.5);
  assert.equal(pushOf({ type: 'number', min: -2, max: 2 }, 1), 0.5);
  assert.equal(pushOf({ type: 'number' }, 3), 1);
  assert.equal(pushOf({ type: 'bool' }, true), 1);
  assert.equal(pushOf(undefined, 1), 0);
});

test('in place, nothing moves', () => {
  const m = new PlayMotion(hero, motionFor(hero, {}));
  assert.deepEqual(m.update(1, new Map([['move', [1, 0]]])), []);
  assert.equal(m.x, 0);
});

test('in place, a jump still lands', () => {
  const m = new PlayMotion(hero, motionFor(hero, {}));
  const values = new Map([['isGrounded', true]]);
  const seen = [];
  const run = (frames, ops = []) => {
    for (let i = 0; i < frames; i++) {
      for (const [, name, value] of m.update(1 / 60, values, i ? [] : ops)) {
        values.set(name, value);
        seen.push(value);
      }
      assert.equal(m.y, 0);
    }
  };
  // Turned off by hand, with no jump: left alone.
  values.set('isGrounded', false);
  run(120);
  assert.deepEqual(seen, []);
  values.set('isGrounded', true);
  run(30, [['fire', 'jump']]);
  assert.deepEqual(seen, [false]);
  run(30);
  assert.deepEqual(seen, [false, true]);
});

test('the direction moves and turns the character', () => {
  const m = new PlayMotion(hero, motionFor(hero, { hero: { mode: 'input', speed: 100 } }));
  m.update(0.5, new Map([['move', [1, 0]]]));
  assert.equal(m.x, 50);
  assert.equal(m.facing, 1);
  m.update(1, new Map([['move', [-1, 0]]]));
  assert.equal(m.x, -50);
  assert.equal(m.facing, -1);
  // Standing still keeps the way it faces.
  m.update(1, new Map([['move', [0, 0]]]));
  assert.equal(m.facing, -1);
});

test('a speed with no direction moves the way it faces', () => {
  const mecha = { name: 'mecha', inputs: [{ name: 'speed', type: 'number', min: 0, max: 2 }] };
  const m = new PlayMotion(mecha, motionFor(mecha, { mecha: { mode: 'input', speed: 100 } }));
  m.update(1, new Map([['speed', 2]]));
  assert.equal(m.x, 100);
  m.facing = -1;
  m.update(1, new Map([['speed', 1]]));
  assert.equal(m.x, 50);
  assert.equal(m.facing, -1);
});

test('jumping leaves the ground, gravity brings it back, and grounded follows', () => {
  const m = new PlayMotion(hero, motionFor(hero, { hero: { mode: 'input', jumpSpeed: 100, gravity: 100 } }));
  const values = new Map([['isGrounded', true]]);
  assert.deepEqual(m.update(0.1, values, [['fire', 'jump']]), [['set', 'isGrounded', false]]);
  values.set('isGrounded', false);
  assert.ok(m.y > 0 && !m.grounded);
  // Up for a second, down for a second.
  let landed = null;
  for (let i = 0; i < 30 && !landed; i++) landed = m.update(0.1, values).find((o) => o[1] === 'isGrounded');
  assert.deepEqual(landed, ['set', 'isGrounded', true]);
  assert.equal(m.y, 0);
  assert.ok(m.grounded);
  // No jumping in the air.
  m.grounded = false;
  m.y = 10;
  m.vy = 0;
  m.update(0.01, values, [['fire', 'jump']]);
  assert.ok(m.vy < 0);
});

test('a bool jump jumps when it turns on', () => {
  const rig = { name: 'r', inputs: [{ name: 'jumping', type: 'bool' }] };
  const m = new PlayMotion(rig, motionFor(rig, { r: { mode: 'input' } }));
  m.update(0.01, new Map([['jumping', true]]));
  assert.ok(!m.grounded);
});

test('the root offset moves and mirrors the whole character', () => {
  const sk = Skeleton.fromObject({
    bones: [
      { name: 'root', x: 5, y: 0, rotation: 10 },
      { name: 'arm', parent: 0, x: 10, y: 5, rotation: 30, length: 20 },
    ],
    slots: [],
    animations: [],
  });
  const before = new Pose(sk);
  const tip = before.world[1].apply([20, 0]);
  const moved = new Pose(sk);
  rootOffset(sk, moved, 100, 7, 1);
  const p = moved.world[1].apply([20, 0]);
  assert.ok(Math.abs(p[0] - tip[0] - 100) < 1e-9 && Math.abs(p[1] - tip[1] - 7) < 1e-9);
  const mirrored = new Pose(sk);
  rootOffset(sk, mirrored, 100, 0, -1);
  const q = mirrored.world[1].apply([20, 0]);
  assert.ok(Math.abs(q[0] - (100 - tip[0])) < 1e-9, `${q[0]} vs ${100 - tip[0]}`);
  assert.ok(Math.abs(q[1] - tip[1]) < 1e-9);
});

test('mirroring reaches bones that ignore their parent\'s reflection', () => {
  const sk = Skeleton.fromObject({
    bones: [
      { name: 'root' },
      { name: 'arm', parent: 0, x: 10, y: 5, rotation: 30, length: 20, inherit: 'noRotationOrReflection' },
    ],
    slots: [],
    animations: [],
  });
  const tip = new Pose(sk).world[1].apply([20, 0]);
  const pose = new Pose(sk);
  rootOffset(sk, pose, 50, 0, -1);
  const q = pose.world[1].apply([20, 0]);
  assert.ok(Math.abs(q[0] - (50 - tip[0])) < 1e-9 && Math.abs(q[1] - tip[1]) < 1e-9);
  // Placed, not moved in its own space: the next update keeps the place.
  assert.equal(pose.placement.tx, 50);
});

test('root motion moves the character by what the animation stepped, the way it faces', () => {
  const m = new PlayMotion(hero, motionFor(hero, { hero: { mode: 'root' } }));
  assert.ok(m.moving && m.rooted);
  m.update(0.1, new Map([['move', [1, 0]]]), [], 12);
  assert.equal(m.x, 12);
  // Turned left, the same step goes left.
  m.update(0.1, new Map([['move', [-1, 0]]]), [], 12);
  assert.equal(m.facing, -1);
  assert.equal(m.x, 0);
});

test('root motion takes the bone movement and holds the bone', () => {
  const sk = readSkeletonJson(
    {
      skeleton: {},
      bones: [{ name: 'root' }, { name: 'hip', parent: 'root', x: 5, y: 50 }],
      slots: [],
      animations: { walk: { bones: { hip: { translate: [{ time: 0, x: 0 }, { time: 1, x: 100 }] } } } },
      stateMachines: { version: 1, machines: [{ name: 'm', inputs: [], layers: [{ name: 'base', entry: 'walk', states: [{ name: 'walk', type: 'animation', animation: 'walk' }] }] }] },
    },
    'walker',
  ).skeleton;
  assert.equal(rootBoneOf(sk, motionFor({}, {})), 1);
  assert.equal(rootBoneOf(sk, { bone: 'root' }), 0);
  const sm = new StateMachine(sk, 'm');
  const pose = new Pose(sk);
  sm.update(0);
  sm.update(0.5);
  sm.apply(pose);
  assert.equal(pose.local[1].x, 55);
  const dx = takeRootMotion(sk, sm, pose, 1);
  assert.ok(Math.abs(dx - 50) < 1e-9);
  // The bone is back at its setup x: the character moves instead.
  assert.equal(pose.local[1].x, 5);
});

test('movement settings survive saving, reopening and undo, and malformed ones are dropped', () => {
  const sk = new Skeleton();
  const settings = { mode: 'input', speed: 500, jumpSpeed: 1450, gravity: 5300, face: false, move: 'move', jump: '', grounded: 'isGrounded', bone: 'hip' };
  sk.playMotion = { hero: settings, pet: { mode: 'root' } };
  const back = Skeleton.fromObject(JSON.parse(sk.toSnapshot()));
  assert.deepEqual(back.playMotion, sk.playMotion);
  assert.equal(back.toSnapshot(), sk.toSnapshot());
  const s = motionFor(hero, back.playMotion);
  assert.deepEqual([s.mode, s.speed, s.jumpSpeed, s.gravity, s.face, s.move, s.jump, s.bone], ['input', 500, 1450, 5300, false, 'move', null, 'hip']);
  const read = (playMotion) => Skeleton.fromObject({ ...JSON.parse(sk.toSnapshot()), playMotion }).playMotion;
  assert.deepEqual(read({ hero: { mode: 'input', speed: null, gravity: [1], face: {} }, bad: 3, empty: {}, list: ['input'] }), { hero: { mode: 'input' } });
  for (const bad of [null, 3, 'x', ['input']]) assert.deepEqual(read(bad), {});
});
