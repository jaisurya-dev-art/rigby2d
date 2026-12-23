// SPDX-License-Identifier: MIT OR Apache-2.0
// The state machine debugger (src/editor/machinepreview.js): recording a session, looking back at
// any update by replaying it, going on from an earlier moment, and saving / loading sessions.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonJson } from '../src/core/interop.js';
import { Pose } from '../src/core/pose.js';
import { StateMachine } from '../src/core/statemachine.js';
import { findMachine } from '../src/editor/machineedit.js';
import { MachinePreview, MAX_STEPS, runOp, SESSION_FORMAT } from '../src/editor/machinepreview.js';
import { heroMachines, machineRigJson } from './fixtures/machine-rig.js';

const rig = () => readSkeletonJson({ ...machineRigJson(), stateMachines: heroMachines() }, 'rig').skeleton;

/** Bone world matrices of a pose, rounded, to compare two moments. */
const bones = (pose) => pose.world.flatMap((w) => [w.a, w.b, w.c, w.d, w.tx, w.ty]).map((v) => Math.round(v * 1e9) / 1e9);

/** A session: walk, jump, land, with a paused trigger in between. */
function play(p, doc) {
  p.start(doc, 'hero', 1);
  for (let i = 0; i < 10; i++) p.step(doc, 1, 1 / 60);
  p.set('speed', 0.4);
  p.set('speed', 0.8); // the same update: kept once, with the last value
  for (let i = 0; i < 10; i++) p.step(doc, 1, 1 / 60);
  p.set('jump', true);
  for (let i = 0; i < 40; i++) p.step(doc, 1, 1 / 60);
  p.set('grounded', true);
  for (let i = 0; i < 20; i++) p.step(doc, 1, 1 / 60);
}

test('a preview records every update and operation in the golden script format', () => {
  const doc = rig();
  const p = new MachinePreview();
  play(p, doc);
  assert.equal(p.frames, 80);
  assert.equal(p.history.length, 80);
  assert.deepEqual(p.script, [
    [10, 'set', 'speed', 0.8],
    [20, 'fire', 'jump'],
    [60, 'set', 'grounded', true],
  ]);
  assert.ok(Math.abs(p.timeAt(80) - 80 / 60) < 1e-9);
  assert.equal(p.history[20].layers[0][0], 'jump');
  assert.equal(p.history[20].layers[0][1], 'locomotion'); // blending from locomotion
  assert.ok(p.events.some((e) => e.frame === 22 && e.text === 'jump › shout'));
  // Replayed on a fresh machine (as the runtimes' golden tests do), the session ends where the preview is.
  const sm = new StateMachine(doc, 'hero');
  const pose = new Pose(doc);
  let k = 0;
  for (let f = 0; f < p.frames; f++) {
    for (; k < p.script.length && p.script[k][0] === f; k++) assert.equal(runOp(sm, p.script[k]), true);
    sm.update(p.steps[f]);
    sm.apply(pose);
  }
  assert.deepEqual(bones(pose), bones(p.pose));
});

test('seeking shows any earlier update exactly, quietly, and paused', () => {
  const doc = rig();
  const live = new MachinePreview();
  play(live, doc);
  const ref = new MachinePreview();
  ref.start(doc, 'hero', 1);
  // The moment after update 25, recorded live.
  for (let i = 0; i < 10; i++) ref.step(doc, 1, 1 / 60);
  ref.set('speed', 0.8);
  for (let i = 0; i < 10; i++) ref.step(doc, 1, 1 / 60);
  ref.set('jump', true);
  for (let i = 0; i < 5; i++) ref.step(doc, 1, 1 / 60);
  const logged = live.logCount;
  assert.equal(live.seek(25), true);
  assert.equal(live.paused, true);
  assert.equal(live.cursor, 25);
  assert.deepEqual(bones(live.pose), bones(ref.pose));
  assert.equal(live.logCount, logged);
  assert.equal(live.get('speed'), 0.8);
  assert.equal(live.values.get('speed'), 0.8);
  // Forwards and back again.
  live.stepFrames(1);
  assert.equal(live.cursor, 26);
  live.seek(25);
  assert.deepEqual(bones(live.pose), bones(ref.pose));
  live.seek(0);
  assert.equal(live.layers()[0].state, 'locomotion');
  assert.equal(live.values.size, 0);
  // Paused while looking back, stepping does nothing; the recording is untouched.
  live.step(doc, 1, 1 / 60);
  assert.equal(live.frames, 80);
});

test('going on from an earlier moment drops what came after it', () => {
  const doc = rig();
  const p = new MachinePreview();
  play(p, doc);
  p.seek(15);
  p.set('speed', 0.2);
  assert.equal(p.cursor, null);
  assert.equal(p.frames, 15);
  assert.deepEqual(p.script, [
    [10, 'set', 'speed', 0.8],
    [15, 'set', 'speed', 0.2],
  ]);
  // Paused, the change still updates once (by 0 s), recorded.
  p.step(doc, 1, 1 / 60);
  assert.equal(p.frames, 16);
  assert.equal(p.steps[15], 0);
  p.step(doc, 1, 1 / 60);
  assert.equal(p.frames, 16);
  p.paused = false;
  p.step(doc, 1, 1 / 60);
  assert.equal(p.frames, 17);
  assert.ok(p.events.every((e) => e.frame <= 17));
});

test('after an edit, looking back replays the session with the edited machine', () => {
  const doc = rig();
  const p = new MachinePreview();
  play(p, doc);
  assert.equal(p.history[30].layers[0][0], 'jump');
  // A change elsewhere (a status line, a selection) bumps the version but is not an edit of the machine.
  p.step(doc, 5, 0);
  assert.equal(p.stale, false);
  assert.equal(p.version, 5);
  // The jump now needs a speed above 0.9: the recorded inputs no longer jump.
  findMachine(doc, 'hero').layers[0].transitions[0].conditions.push({ input: 'speed', op: '>', value: 0.9 });
  p.step(doc, 6, 1 / 60);
  assert.equal(p.stale, true);
  assert.deepEqual(p.edits, [81]);
  p.seek(40);
  assert.equal(p.stale, false);
  assert.equal(p.frames, 82);
  assert.ok(p.history.every((h) => h.layers[0][0] === 'locomotion'));
  assert.equal(p.layers()[0].state, 'locomotion');
});

test('sessions save and load, and refuse what they cannot read', () => {
  const doc = rig();
  const p = new MachinePreview();
  play(p, doc);
  const session = JSON.parse(JSON.stringify(p.session()));
  assert.equal(session.format, SESSION_FORMAT);
  assert.equal(session.machine, 'hero');
  const end = bones(p.pose);
  const q = new MachinePreview();
  q.start(doc, 'hero', 1);
  q.step(doc, 1, 1 / 60);
  q.add('enter', 'noise');
  assert.deepEqual(q.load(session), { ok: true, failed: 0, error: undefined });
  assert.equal(q.paused, true);
  assert.equal(q.frames, 80);
  assert.deepEqual(bones(q.pose), end);
  assert.deepEqual(q.history.map((h) => h.layers), p.history.map((h) => h.layers));
  // The log tells what the loaded session did.
  assert.ok(!q.log.some((e) => e.text === 'noise'));
  assert.ok(q.log.some((e) => e.kind === 'transition' && e.text === 'base › locomotion → jump'));
  q.seek(25);
  assert.equal(q.layers()[0].state, 'jump');
  // Inputs the machine no longer has are counted, not fatal.
  const odd = { ...session, script: [...session.script, [70, 'set', 'gone', 1]] };
  assert.equal(q.load(odd).failed, 1);
  assert.equal(q.load({ format: 'other' }).ok, false);
  assert.equal(q.load({ ...session, version: 99 }).ok, false);
  assert.equal(q.load({ ...session, steps: [-1] }).ok, false);
  assert.equal(q.load({ ...session, script: [['x', 'set']] }).ok, false);
});

test('a session stops recording at MAX_STEPS and the preview runs on', () => {
  const doc = rig();
  const p = new MachinePreview();
  p.start(doc, 'hero', 1);
  for (let i = 0; i < MAX_STEPS + 5; i++) p.step(doc, 1, 1 / 60);
  assert.equal(p.full, true);
  assert.equal(p.frames, MAX_STEPS);
  assert.ok(p.time > p.timeAt(MAX_STEPS));
  p.restart();
  assert.equal(p.frames, 0);
  assert.equal(p.full, false);
});

test('a session keeps its seed, so looking back and loading it pick the same transitions', () => {
  const doc = rig();
  doc.stateMachines = { version: 1, machines: [{ name: 'hero', inputs: [], layers: [{
    name: 'base',
    entry: 'idle',
    states: ['idle', 'a', 'b'].map((name) => ({ name, type: 'animation', animation: 'idle', loop: false })),
    transitions: [{ from: 'idle', to: 'a', weight: 1 }, { from: 'idle', to: 'b', weight: 1 }, { from: 'a', to: 'idle', exitTime: 0 }, { from: 'b', to: 'idle', exitTime: 0 }],
  }] }] };
  const p = new MachinePreview();
  p.start(doc, 'hero', 1);
  for (let i = 0; i < 120; i++) p.step(doc, 1, 1 / 60);
  const states = (x) => x.history.map((h) => h.layers[0][0]).join(' ');
  const played = states(p);
  assert.match(played, /a.*b|b.*a/);
  for (const f of [30, 31, 90]) {
    p.seek(f);
    assert.equal(p.sm.currentState(0), played.split(' ')[f - 1]);
  }
  const session = JSON.parse(JSON.stringify(p.session()));
  const q = new MachinePreview();
  q.start(doc, 'hero', 1);
  assert.equal(q.load(session).ok, true);
  assert.equal(states(q), played);
  assert.equal(q.load({ ...session, seed: -1 }).ok, false);
});
