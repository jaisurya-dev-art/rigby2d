// SPDX-License-Identifier: MIT OR Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Skeleton } from '../src/core/model.js';
import { PAD, PlayControls, RESERVED_KEYS, bindingKeys, bindingRows, bindingsFor, guessBindings, guessPad, keyLabel, padLabel, readBinding, stickValue, withKey, InputBuffer } from '../src/editor/playcontrols.js';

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

test('gamepad bindings are guessed from names', () => {
  const m = {
    inputs: [
      { name: 'aim', type: 'vector2' },
      { name: 'move', type: 'vector2' },
      { name: 'speed', type: 'number', min: 0, max: 1 },
      { name: 'jump', type: 'trigger' },
      { name: 'attack', type: 'trigger' },
      { name: 'crouch', type: 'bool' },
      { name: 'grounded', type: 'bool', default: true },
    ],
  };
  const pad = guessPad(m);
  assert.deepEqual(pad.move, { buttons: [PAD.up, PAD.down, PAD.left, PAD.right], stick: 'left', axis: null });
  assert.equal(pad.aim.stick, 'right');
  assert.deepEqual(pad.speed, { buttons: [], stick: 'left', axis: 'push' });
  assert.deepEqual(pad.jump.buttons, [PAD.a]);
  assert.deepEqual(pad.attack.buttons, [PAD.x]);
  assert.deepEqual(pad.crouch.buttons, [PAD.lt]);
  assert.equal(pad.grounded, undefined);
  assert.equal(padLabel(PAD.rb), 'RB');
});

test('a stick has a dead zone and is rescaled, y up', () => {
  assert.deepEqual(stickValue([0.1, 0.1, 0, 0], 'left'), [0, 0]);
  const [x, y] = stickValue([0, -1, 0, 0], 'left');
  assert.equal(x, 0);
  assert.equal(y, 1);
  const [rx, ry] = stickValue([0, 0, 0.6, 0], 'right');
  assert.ok(Math.abs(rx - 0.5) < 1e-9);
  assert.equal(ry, 0);
});

test('the gamepad drives inputs alongside the keys', () => {
  const m = {
    inputs: [
      { name: 'move', type: 'vector2' },
      { name: 'speed', type: 'number', min: 0, max: 2 },
      { name: 'jump', type: 'trigger' },
      { name: 'crouch', type: 'bool' },
    ],
  };
  const c = new PlayControls(m, bindingsFor(m, {}));
  const buttons = (...on) => Array.from({ length: 17 }, (_, i) => on.includes(i));
  // The stick pushed all the way right: move and the speed from how far it is pushed.
  c.setPad({ buttons: buttons(), axes: [1, 0, 0, 0] });
  let ops = c.update(1 / 60);
  assert.deepEqual(ops.find((o) => o[1] === 'move'), ['set', 'move', [1, 0]]);
  assert.deepEqual(ops.find((o) => o[1] === 'speed'), ['set', 'speed', 2]);
  // A tap of A fires the jump once; LT holds the crouch.
  c.setPad({ buttons: buttons(PAD.a, PAD.lt), axes: [0, 0, 0, 0] });
  ops = c.update(1 / 60);
  assert.ok(ops.some((o) => o[0] === 'fire' && o[1] === 'jump'));
  assert.ok(ops.some((o) => o[1] === 'crouch' && o[2] === true));
  assert.deepEqual(ops.find((o) => o[1] === 'move'), ['set', 'move', [0, 0]]);
  c.setPad({ buttons: buttons(PAD.a, PAD.lt), axes: [0, 0, 0, 0] });
  assert.ok(!c.update(1 / 60).some((o) => o[0] === 'fire'));
  // The D-pad moves like the keys.
  c.setPad({ buttons: buttons(PAD.left), axes: [0, 0, 0, 0] });
  assert.deepEqual(c.update(1 / 60).find((o) => o[1] === 'move'), ['set', 'move', [-1, 0]]);
  // The keys still work with the stick at rest.
  c.setPad({ buttons: buttons(), axes: [0, 0, 0, 0] });
  c.keyDown('KeyD');
  assert.deepEqual(c.update(1 / 60).find((o) => o[1] === 'move'), ['set', 'move', [1, 0]]);
});

test('Play mode keeps F6 to F8 for itself', () => {
  assert.ok(['F6', 'F7', 'F8'].every((k) => RESERVED_KEYS.has(k)));
});

test('the input buffer keeps a press until it is used or its time is up', () => {
  const b = new InputBuffer(0.15);
  b.press('attack');
  assert.deepEqual(b.update(0.05), ['attack']);
  assert.deepEqual(b.update(0.05), ['attack']);
  assert.deepEqual(b.update(0.06), []);
  b.press('attack');
  b.consume('attack');
  assert.deepEqual(b.update(0.01), []);
  // 0 turns it off.
  const off = new InputBuffer(0);
  off.press('attack');
  assert.deepEqual(off.update(0.01), []);
});
