// SPDX-License-Identifier: MIT OR Apache-2.0
// The Cocos Creator package: Cocos compiles array spreads as if they only ever held arrays, so the
// built runtime is compiled the same way here and must still load files and play state machines.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, parseAst } from 'vite';

import { spreadArrays, walk } from '../runtimes/cocos/spread.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Compiles `[a, ...b]` to `[].concat([a], b)`, as Cocos Creator does. */
function likeCocos(code) {
  const edits = [];
  walk(parseAst(code), (node) => {
    if (node.type !== 'ArrayExpression' || !node.elements.some((e) => e?.type === 'SpreadElement')) return;
    edits.push([node.start, 1, '[].concat(']);
    for (const e of node.elements) {
      if (e.type === 'SpreadElement') edits.push([e.start, 3, '']);
      else edits.push([e.start, 0, '['], [e.end, 0, ']']);
    }
    edits.push([node.end - 1, 1, ')']);
  });
  let out = '';
  let last = 0;
  for (const [at, length, text] of edits.sort((a, b) => a[0] - b[0])) {
    out += code.slice(last, at) + text;
    last = at + length;
  }
  return out + code.slice(last);
}

test('spreads become arrays first, nested ones too', () => {
  assert.equal(spreadArrays('f([...a, ...[...b]], ...c);'), 'f([...Array.from(a), ...[...Array.from(b)]], ...Array.from(c));');
  const value = (code) => new Function('s', 't', `return ${likeCocos(spreadArrays(`(${code})`))}`)(new Set([1, 2]), new Uint8Array([3, 4]));
  assert.deepEqual(value('[...s, 0, ...t]'), [1, 2, 0, 3, 4]);
});

test('the runtime compiled by Cocos loads .json and .skel and plays the golden state machines', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigby-cocos-'));
  try {
    const result = await build({ configFile: false, root: repo, logLevel: 'silent', build: { write: false, minify: true, lib: { entry: path.join(repo, 'src/core/index.js'), formats: ['es'], fileName: () => 'core.js' } } });
    const code = [result].flat()[0].output[0].code;
    const file = path.join(dir, 'core.mjs');
    fs.writeFileSync(file, likeCocos(spreadArrays(code)));
    const core = await import(pathToFileURL(file).href);
    for (const name of ['machine', 'combat', 'random']) {
      const golden = JSON.parse(fs.readFileSync(path.join(repo, `runtimes/rust/rigby-runtime/tests/golden/${name}.golden.json`), 'utf8'));
      const skel = core.readSkeletonBinary(new Uint8Array(Buffer.from(golden.skel, 'base64')));
      for (const [kind, json, frames] of [['json', golden.skeleton, golden.frames], ['skel', skel, golden.skelFrames]]) {
        const { skeleton } = core.readSkeletonJson(json, name);
        const pose = new core.Pose(skeleton);
        const machine = new core.StateMachine(skeleton, golden.machine, golden.seed);
        frames.forEach((want, f) => {
          for (const [at, op, ...args] of golden.script) if (at === f) machine[op](...args);
          machine.update(golden.steps[f] ?? golden.dt);
          machine.apply(pose);
          const world = pose.world.flatMap((m) => [m.a, m.b, m.c, m.d, m.tx, m.ty]);
          assert.ok(world.every((v, i) => Math.abs(v - want.world[i]) < 1e-6), `${name} ${kind} frame ${f}`);
        });
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
