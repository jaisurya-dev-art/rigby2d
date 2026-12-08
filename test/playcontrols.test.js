// SPDX-License-Identifier: MIT OR Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Skeleton } from '../src/core/model.js';
import { PlayControls, bindingKeys, bindingRows, bindingsFor, guessBindings, keyLabel, readBinding, withKey } from '../src/editor/playcontrols.js';

const hero = {
  name: 'hero',
  inputs: [
    { name: 'move', type: 'vector2' },
    { name: 'speed', type: 'number', min: 0, max: 2 },
    { name: 'jump', type: 'trigger' },
    { name: 'attack', type: 'trigger' },
    { name: 'crouch', type: 'bool' },
    { name: 'grounded', type: 'bool', default: true },
    { name: 'weapon', type: 'enum', values: ['sword', 'bow'] },
  ],
};

test('key names read the way the keyboard shows them', () => {
  assert.equal(keyLabel('KeyW'), 'W');
  assert.equal(keyLabel('Digit3'), '3');
  assert.equal(keyLabel('ArrowLeft'), 'Left');
  assert.equal(keyLabel('ShiftLeft'), 'Shift');
  assert.equal(keyLabel('Space'), 'Space');
  assert.equal(keyLabel('F2'), 'F2');
});

test('controls are guessed from the input names', () => {
  const b = guessBindings(hero);
  assert.deepEqual(b.move, { up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'], ramp: 0 });
  assert.deepEqual(b.speed.pos, ['ShiftLeft']);
  assert.deepEqual(b.jump.keys, ['Space']);
  assert.deepEqual(b.attack.keys, ['KeyJ']);
  // S already moves down, so crouch takes C.
  assert.deepEqual(b.crouch.keys, ['KeyC']);
  // Inputs with no guess get the number keys, in order.
  assert.deepEqual(b.grounded, { keys: ['Digit1'], mode: 'toggle' });
  assert.deepEqual(b.weapon.keys, { sword: ['Digit2'], bow: ['Digit3'] });
  // No key drives two inputs.
  const all = Object.values(b).flatMap(bindingKeys);
  assert.equal(new Set(all).size, all.length);
});

test('a speed with no direction input runs on A and D', () => {
  const b = guessBindings({ inputs: [{ name: 'speed', type: 'number', min: -1, max: 1 }, { name: 'crouch', type: 'bool' }] });
  assert.deepEqual(b.speed.pos, ['KeyD', 'ArrowRight']);
  assert.deepEqual(b.speed.neg, ['KeyA', 'ArrowLeft']);
  assert.deepEqual(b.crouch.keys, ['KeyS', 'KeyC']);
});

test('a second direction input gets I J K L', () => {
  const b = guessBindings({ inputs: [{ name: 'move', type: 'vector2' }, { name: 'aim', type: 'vector2' }] });
  assert.deepEqual(b.aim.up, ['KeyI']);
  assert.deepEqual(b.move.up, ['KeyW', 'ArrowUp']);
});

test('stored controls win over guesses and are cleaned', () => {
  const sk = new Skeleton();
  sk.playControls = { hero: { jump: { keys: ['KeyK', 'Escape', 7] }, crouch: { keys: ['KeyX'], mode: 'toggle' } } };
  // Kept through the work file (and so through undo).
  const back = Skeleton.fromObject({ ...JSON.parse(sk.toSnapshot()), playControls: { ...sk.playControls, bad: 3 } });
  const stored = back.playControls;
  assert.deepEqual(Object.keys(stored), ['hero']);
  assert.deepEqual(Skeleton.fromObject(JSON.parse(sk.toSnapshot())).playControls, sk.playControls);
  const b = bindingsFor(hero, stored);
  assert.deepEqual(b.jump.keys, ['KeyK']);
  assert.equal(b.crouch.mode, 'toggle');
  assert.deepEqual(b.attack.keys, ['KeyJ']);
  assert.equal(readBinding({ type: 'bool' }, { keys: ['KeyA'], mode: 'spin' }).mode, 'hold');
  assert.equal(readBinding({ type: 'number' }, 'x'), null);
});

test('rows list every key list and keys can be added and taken away', () => {
  const b = guessBindings(hero);
  const input = hero.inputs[6];
  const rows = bindingRows(input, b.weapon);
  assert.deepEqual(rows.map((r) => r.value), ['sword', 'bow']);
  const more = withKey(b.weapon, rows[1], 'KeyB');
  assert.deepEqual(more.keys.bow, ['Digit3', 'KeyB']);
  assert.deepEqual(b.weapon.keys.bow, ['Digit3']);
  assert.deepEqual(withKey(more, rows[1], 'Digit3', true).keys.bow, ['KeyB']);
  assert.deepEqual(withKey(b.jump, { part: 'keys' }, 'Escape').keys, ['Space']);
  assert.deepEqual(bindingRows(hero.inputs[0], b.move).map((r) => r.part), ['up', 'down', 'left', 'right']);
});

test('keys become input changes', () => {
  const c = new PlayControls(hero, bindingsFor(hero, {}));
  assert.deepEqual(c.update(1 / 60), []);
  c.keyDown('KeyD');
  c.keyDown('KeyW');
  c.keyDown('Space');
  const ops = c.update(1 / 60);
  assert.deepEqual(ops.find((o) => o[1] === 'jump'), ['fire', 'jump']);
  const move = ops.find((o) => o[1] === 'move');
  assert.ok(Math.abs(move[2][0] - Math.SQRT1_2) < 1e-12 && Math.abs(move[2][1] - Math.SQRT1_2) < 1e-12);
  // Held keys change nothing more, and a trigger fires once per press.
  assert.deepEqual(c.update(1 / 60), []);
  c.keyUp('KeyW');
  assert.deepEqual(c.update(1 / 60), [['set', 'move', [1, 0]]]);
  c.keyDown('KeyC');
  assert.deepEqual(c.update(1 / 60), [['set', 'crouch', true]]);
  c.keyUp('KeyC');
  assert.deepEqual(c.update(1 / 60), [['set', 'crouch', false]]);
  c.keyDown('Digit3');
  assert.deepEqual(c.update(1 / 60), [['set', 'weapon', 'bow']]);
  c.keyDown('Digit1');
  assert.deepEqual(c.update(1 / 60), [['set', 'grounded', false]]);
  c.releaseAll();
  assert.deepEqual(c.update(1 / 60), [['set', 'move', [0, 0]]]);
});

test('a press and release within one frame still fires', () => {
  const c = new PlayControls(hero, bindingsFor(hero, {}));
  c.keyDown('KeyJ');
  c.keyUp('KeyJ');
  assert.deepEqual(c.update(1 / 60), [['fire', 'attack']]);
});

test('numbers ramp to the top of their range and back', () => {
  const c = new PlayControls(hero, bindingsFor(hero, {}));
  c.keyDown('ShiftLeft');
  // Ramp 0.25 s over a range of 2: 0.8 per 0.1 s.
  assert.deepEqual(c.update(0.1), [['set', 'speed', 0.8]]);
  c.update(0.1);
  assert.deepEqual(c.update(0.1), [['set', 'speed', 2]]);
  assert.deepEqual(c.update(0.1), []);
  c.keyUp('ShiftLeft');
  const back = c.update(1);
  assert.deepEqual(back, [['set', 'speed', 0]]);
});

test('a toggle flips on each press', () => {
  const m = { inputs: [{ name: 'shield', type: 'bool' }] };
  const c = new PlayControls(m, bindingsFor(m, { undefined: {} }));
  const key = c.bindings.shield.keys[0];
  c.bindings.shield.mode = 'toggle';
  c.keyDown(key);
  assert.deepEqual(c.update(0.016), [['set', 'shield', true]]);
  c.keyUp(key);
  assert.deepEqual(c.update(0.016), []);
  c.keyDown(key);
  assert.deepEqual(c.update(0.016), [['set', 'shield', false]]);
});

test('an aim input takes WASD when nothing moves, and leftovers get number keys', () => {
  const b = guessBindings({
    inputs: [
      { name: 'speed', type: 'number', min: 0, max: 1 },
      { name: 'hit', type: 'trigger' },
      { name: 'aim', type: 'vector2' },
      { name: 'charge', type: 'number', min: 0, max: 1 },
    ],
  });
  assert.deepEqual(b.aim.up, ['KeyW', 'ArrowUp']);
  assert.deepEqual(b.speed.pos, ['ShiftLeft']);
  assert.deepEqual(b.hit.keys, ['KeyH']);
  assert.deepEqual(b.charge, { pos: ['Digit1'], neg: [], ramp: 0.25 });
});
