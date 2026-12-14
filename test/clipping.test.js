// SPDX-License-Identifier: MIT OR Apache-2.0
// Clipping masks: normal and inverse (4.3), and their options in skeleton JSON, work files and .skel.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonBinary, writeSkeletonBinary } from '../src/core/binary.js';
import { Clipper } from '../src/core/clipping.js';
import { readSkeletonJson, writeSkeletonJson } from '../src/core/interop.js';
import { Skeleton } from '../src/core/model.js';

/** Total area of a clipped mesh, and its triangles as [[x, y, u, v] x 3]. */
function clipped(clipper, positions, uvs, triangles) {
  let area = 0;
  const tris = [];
  clipper.clip(positions, uvs, triangles, (p, uv, t) => {
    for (let k = 0; k < t.length; k += 3) {
      const v = [t[k], t[k + 1], t[k + 2]].map((i) => [p[2 * i], p[2 * i + 1], uv[2 * i], uv[2 * i + 1]]);
      area += Math.abs((v[1][0] - v[0][0]) * (v[2][1] - v[0][1]) - (v[2][0] - v[0][0]) * (v[1][1] - v[0][1])) / 2;
      tris.push(v);
    }
  });
  return { area, tris };
}

/** A pseudo-random generator, so failures repeat. */
function random(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}

/** A star-shaped polygon (concave when `dent`), counter-clockwise or not. */
function star(rand, cx, cy, n, dent) {
  const p = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    const r = 20 + rand() * 30 * (dent && i % 2 ? 0.3 : 1);
    p.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  return p;
}

test('an inverse mask keeps exactly what a normal mask cuts away', () => {
  const rand = random(7);
  for (let run = 0; run < 300; run++) {
    const mask = star(rand, rand() * 40, rand() * 40, 3 + Math.floor(rand() * 9), rand() < 0.5);
    if (rand() < 0.5) for (let i = 0; i < mask.length / 2; i += 1) [mask[2 * i], mask[mask.length - 2 - 2 * i]] = [mask[mask.length - 2 - 2 * i], mask[2 * i]];
    const positions = [rand() * 80 - 20, rand() * 80 - 20, rand() * 80 - 20, rand() * 80 - 20, rand() * 80 - 20, rand() * 80 - 20];
    const uvs = [0, 0, 1, 0, 0, 1];
    const whole = Math.abs((positions[2] - positions[0]) * (positions[5] - positions[1]) - (positions[4] - positions[0]) * (positions[3] - positions[1])) / 2;
    const inside = clipped(new Clipper(mask), positions, uvs, [0, 1, 2]).area;
    const outside = clipped(new Clipper(mask, true), positions, uvs, [0, 1, 2]).area;
    assert.ok(Math.abs(inside + outside - whole) <= 1e-6 * Math.max(1, whole), `run ${run}: ${inside} + ${outside} != ${whole}`);
  }
});

test('inverse clipping keeps UVs on the texture: every output vertex maps like the source triangle', () => {
  // Source triangle: u = x / 100, v = y / 100.
  const positions = [0, 0, 100, 0, 0, 100];
  const uvs = [0, 0, 1, 0, 0, 1];
  const { tris, area } = clipped(new Clipper([20, 20, 40, 20, 40, 40, 20, 40], true), positions, uvs, [0, 1, 2]);
  assert.ok(Math.abs(area - (5000 - 400)) < 1e-6, `area ${area}`);
  for (const tri of tris) for (const [x, y, u, v] of tri) {
    assert.ok(Math.abs(u - x / 100) < 1e-9 && Math.abs(v - y / 100) < 1e-9);
  }
});

test('a mask with no area hides everything, an inverse one nothing', () => {
  const positions = [0, 0, 10, 0, 0, 10];
  const uvs = [0, 0, 1, 0, 0, 1];
  assert.equal(clipped(new Clipper([0, 0, 1, 1]), positions, uvs, [0, 1, 2]).area, 0);
  assert.equal(clipped(new Clipper([0, 0, 1, 1], true), positions, uvs, [0, 1, 2]).area, 50);
  // A triangle fully inside an inverse mask disappears.
  assert.equal(clipped(new Clipper([-50, -50, 50, -50, 50, 50, -50, 50], true), positions, uvs, [0, 1, 2]).tris.length, 0);
});

/** A skeleton JSON (4.3) with an inverse, convex mask and a volume-preserving physics constraint. */
function rig() {
  return {
    skeleton: { spine: '4.3.0' },
    bones: [{ name: 'root' }, { name: 'tail', parent: 'root', length: 50 }],
    slots: [
      { name: 'mask', bone: 'root', attachment: 'mask' },
      { name: 'body', bone: 'root', attachment: 'body' },
    ],
    constraints: [{ type: 'physics', name: 'tail', bone: 'tail', rotate: 0.5, scaleX: 0.75, scaleY: 'volume' }],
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
        physics: { tail: { inertia: [{ value: 0.2 }, { time: 1, value: 0.6 }], gravity: [{ value: 5 }] } },
      },
    },
  };
}

test('inverse and convex masks and physics scaleY modes survive JSON, work files and .skel', () => {
  const read = readSkeletonJson(rig()).skeleton;
  const json = writeSkeletonJson(read, { version: '4.3' }).json;
  const clip = json.skins[0].attachments.mask.mask;
  assert.equal(clip.inverse, true);
  assert.equal(clip.convex, true);
  const physics = json.constraints.find((c) => c.name === 'tail');
  assert.equal(physics.scaleY, 'volume');
  assert.equal(physics.scaleX, 0.75);

  // Work file and undo snapshots.
  const again = Skeleton.fromObject(JSON.parse(JSON.stringify(read.toObject())));
  const json2 = writeSkeletonJson(again, { version: '4.3' }).json;
  assert.deepEqual(json2.skins[0].attachments.mask.mask, clip);

  // .skel: written, then read back the way Spine's own files are read.
  for (const mode of ['volume', 'uniform', undefined]) {
    const src = rig();
    if (mode) src.constraints[0].scaleY = mode;
    else delete src.constraints[0].scaleY;
    const bytes = writeSkeletonBinary(writeSkeletonJson(readSkeletonJson(src).skeleton, { version: '4.3', binary: true }).json);
    const back = readSkeletonBinary(bytes);
    const c = back.constraints.find((x) => x.name === 'tail');
    assert.equal(c.scaleY, mode, `scaleY ${mode}`);
    assert.equal(c.scaleX, 0.75);
    const m = back.skins[0].attachments.mask.mask;
    assert.equal(m.inverse, true);
    assert.equal(m.convex, true);
    assert.deepEqual(Object.keys(back.animations.wobble.physics.tail).sort(), ['gravity', 'inertia']);
    assert.ok(Math.abs(back.animations.wobble.physics.tail.inertia[1].value - 0.6) < 1e-6);
  }
});
