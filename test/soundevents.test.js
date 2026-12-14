// SPDX-License-Identifier: MIT OR Apache-2.0
// Audio tracks exported as sound events (#55).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { readSkeletonBinary, writeSkeletonBinary } from '../src/core/binary.js';
import { readSkeletonJson, writeSkeletonJson } from '../src/core/interop.js';
import { SOUND_FOLDER, withSoundEvents } from '../src/editor/soundevents.js';

function rig(name = 'turn-rig.json') {
  return readSkeletonJson(JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))).skeleton;
}

test('audio tracks become sound events keyed where each sound starts', () => {
  const doc = rig();
  const anim = doc.animations[0];
  doc.audio = [
    { sound: 'step.wav', animation: anim.name, offset: 0.25, volume: 0.5 },
    { sound: 'step.wav', animation: anim.name, offset: 0, volume: 1 },
    { sound: 'missing.wav', animation: anim.name, offset: 0, volume: 1 },
  ];
  const before = JSON.stringify(doc.toObject());
  const { doc: out, sounds, warnings } = withSoundEvents(doc, new Map([['step.wav', new Uint8Array(4)]]));
  assert.equal(JSON.stringify(doc.toObject()), before, 'the project itself is not changed');
  assert.deepEqual(sounds, ['step.wav']);
  assert.deepEqual(warnings, []);
  const defs = out.events.filter((e) => e.audio === 'step.wav');
  assert.equal(defs.length, 1, 'one event per sound');
  assert.equal(defs[0].name, 'step');
  const keys = out.animations[0].events.filter((e) => e.name === 'step');
  assert.deepEqual(keys.map((k) => [k.time, k.volume]), [[0, undefined], [0.25, 0.5]]);
  assert.equal(out.header.audio, `./${SOUND_FOLDER}/`);
});

test('an existing event with the same name is left alone', () => {
  const doc = rig();
  doc.events.push({ name: 'step', int: 3, float: 0, string: null, audio: null, volume: 1, balance: 0 });
  doc.audio = [{ sound: 'step.wav', animation: doc.animations[0].name, offset: 0, volume: 1 }];
  const { doc: out } = withSoundEvents(doc, new Map([['step.wav', 1]]));
  assert.equal(out.events.find((e) => e.name === 'step').int, 3);
  assert.equal(out.events.find((e) => e.name === 'step sound').audio, 'step.wav');
});

test('sounds outside the animation are left out with a warning, and no tracks change nothing', () => {
  const doc = rig();
  const anim = doc.animations[0];
  doc.audio = [{ sound: 'late.wav', animation: anim.name, offset: anim.duration + 1, volume: 1 }];
  const r = withSoundEvents(doc, new Map([['late.wav', 1]]));
  assert.equal(r.sounds.length, 0);
  assert.equal(r.warnings.length, 1);
  doc.audio = [];
  assert.equal(withSoundEvents(doc, new Map()).doc, doc);
});

test('sound events survive JSON and .skel exports', () => {
  const doc = rig('clip-inverse.json');
  doc.audio = [{ sound: 'line1.ogg', animation: doc.animations[0].name, offset: 0.5, volume: 0.8 }];
  const { doc: out } = withSoundEvents(doc, new Map([['line1.ogg', 1]]));
  const json = writeSkeletonJson(out, { version: '4.2' }).json;
  assert.equal(json.events.line1.audio, 'line1.ogg');
  assert.equal(json.skeleton.audio, './audio/');
  const bin = readSkeletonBinary(writeSkeletonBinary(writeSkeletonJson(out, { version: '4.3', binary: true }).json));
  assert.equal(bin.events.line1.audio, 'line1.ogg');
  const key = bin.animations[doc.animations[0].name].events.find((e) => e.name === 'line1');
  assert.ok(Math.abs(key.time - 0.5) < 1e-6);
  assert.ok(Math.abs(key.volume - 0.8) < 1e-6);
});
