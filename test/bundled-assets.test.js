// SPDX-License-Identifier: MIT OR Apache-2.0
// What the build does to the files it ships: MediaPipe's usage metrics are taken out, and only the
// tested pose model is accepted (vite.config.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';

import { checkPoseModel, fetchPoseModel, withoutMetrics } from '../vite.config.js';

const bundle = fs.readFileSync(new URL('../node_modules/@mediapipe/tasks-vision/vision_bundle.mjs', import.meta.url), 'utf8');

test('the installed MediaPipe is shipped without its usage metrics', () => {
  const code = withoutMetrics(bundle);
  assert.ok(!code.includes('odml.pa.googleapis.com'));
  assert.match(code, /async send\((\w+),(\w+),(\w+)\)\{return \3\?\.\(0\);/);
});

test('a MediaPipe update that sends metrics another way stops the build', () => {
  assert.throws(() => withoutMetrics(bundle.replace('async send(', 'async post(')), /usage metrics/);
  assert.throws(() => withoutMetrics(bundle.replace('odml.pa.googleapis.com', 'example.com')), /usage metrics/);
});

test('a pose model other than the tested one is refused', () => {
  assert.throws(() => checkPoseModel(Buffer.from('another model')), /not the tested one/);
});

const cached = new URL('../node_modules/.cache/rigby-mocap/pose_landmarker_full.task', import.meta.url);

// The model is not in the repository: a build or the dev server puts it in the cache.
test('the pose model comes from the next source when one is down or holds another model', { skip: !fs.existsSync(cached) }, async () => {
  const model = fs.readFileSync(cached);
  const get = async (url) => (url === 'down' ? { ok: false, status: 503 } : { ok: true, arrayBuffer: async () => (url === 'good' ? model : Buffer.from('another model')) });
  assert.ok((await fetchPoseModel(['down', 'changed', 'good'], get)).equals(model));
  await assert.rejects(fetchPoseModel(['down', 'changed'], get), /down: The server answered 503[^]*changed: The pose model is not the tested one/);
});
