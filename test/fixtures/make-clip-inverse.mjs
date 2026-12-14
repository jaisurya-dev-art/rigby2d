// SPDX-License-Identifier: MIT OR Apache-2.0
// Writes clip-inverse.json and clip-inverse.skel: a small 4.3 rig with an inverse, convex clipping
// mask, a volume-preserving physics constraint and physics keys other than wind, for the runtimes'
// reader tests. Run: node test/fixtures/make-clip-inverse.mjs
import fs from 'node:fs';
import { writeSkeletonBinary } from '../../src/core/binary.js';
import { readSkeletonJson, writeSkeletonJson } from '../../src/core/interop.js';

const rig = {
  skeleton: { spine: '4.3.0' },
  bones: [
    { name: 'root' },
    { name: 'tail', parent: 'root', length: 50 },
    { name: 'tail2', parent: 'root', length: 40, rotation: 90 },
  ],
  slots: [
    { name: 'mask', bone: 'root', attachment: 'mask' },
    { name: 'body', bone: 'root', attachment: 'body' },
  ],
  constraints: [
    { type: 'physics', name: 'tail', bone: 'tail', rotate: 0.5, scaleX: 0.75, scaleY: 'volume' },
    { type: 'physics', name: 'tail2', bone: 'tail2', x: 0.3, scaleX: 1.5, scaleY: 'uniform' },
  ],
  skins: [
    {
      name: 'default',
      attachments: {
        mask: { mask: { type: 'clipping', end: 'body', inverse: true, convex: true, vertexCount: 4, vertices: [-10, -10, 10, -10, 10, 10, -10, 10] } },
        body: { body: { width: 40, height: 40 } },
      },
    },
  ],
  animations: {
    wobble: {
      bones: {
        root: {
          translate: [{ x: 0 }, { time: 0.3, x: 60, y: -20 }, { time: 0.6, x: -40, y: 30 }, { time: 1, x: 0 }],
          rotate: [{ value: 0 }, { time: 0.5, value: 25 }, { time: 1, value: 0 }],
        },
      },
      physics: { tail: { inertia: [{ value: 0.25 }, { time: 1, value: 0.75 }], gravity: [{ value: 5 }] } },
    },
  },
};
const here = new URL('.', import.meta.url);
const sk = readSkeletonJson(rig).skeleton;
fs.writeFileSync(new URL('clip-inverse.json', here), `${JSON.stringify(writeSkeletonJson(sk, { version: '4.3' }).json, null, 2)}\n`);
fs.writeFileSync(new URL('clip-inverse.skel', here), writeSkeletonBinary(writeSkeletonJson(sk, { version: '4.3', binary: true }).json));
