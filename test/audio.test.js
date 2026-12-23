// SPDX-License-Identifier: MIT OR Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { sounds, startAudio } from '../src/editor/audio.js';

test('a device that does not start is reported once, and playback without tracks never touches it', async () => {
  let made = 0;
  let works = false;
  let started = 0;
  globalThis.AudioContext = class {
    constructor() {
      made++;
      this.state = 'suspended';
      this.currentTime = 0;
    }
    resume() {
      return works ? Promise.resolve() : Promise.reject(new Error('Failed to start the audio device'));
    }
    createBufferSource() {
      return { connect: (n) => n, start: () => started++, stop() {} };
    }
    createGain() {
      return { gain: {}, connect() {} };
    }
  };
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  const settle = () => new Promise((r) => setTimeout(r, 5));
  let reports = 0;
  const report = () => reports++;
  try {
    startAudio({}, 'walk', 0, [], report);
    assert.equal(made, 0);

    sounds.set('step', { buffer: { duration: 1 } });
    const doc = { audio: [{ sound: 'step', animation: 'walk', offset: 0, volume: 1 }] };
    startAudio(doc, 'walk', 0, [], report);
    await settle();
    startAudio(doc, 'walk', 0, [], report);
    await settle();
    assert.equal(reports, 1);
    assert.deepEqual(unhandled, []);

    // The device works again, then fails: that is news.
    works = true;
    startAudio(doc, 'walk', 0, [], report);
    await settle();
    works = false;
    startAudio(doc, 'walk', 0, [], report);
    await settle();
    assert.equal(reports, 2);
    assert.equal(started, 4);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    sounds.clear();
    delete globalThis.AudioContext;
  }
});
