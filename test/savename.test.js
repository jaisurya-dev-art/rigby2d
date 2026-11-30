// SPDX-License-Identifier: MIT OR Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { freeVersion, nextVersion, saveAsName, splitPath } from '../src/editor/savename.js';

test('the number at the end of the name goes up, keeping its padding', () => {
  assert.equal(nextVersion('C:\\work\\walk_v005.rigby'), 'C:\\work\\walk_v006.rigby');
  assert.equal(nextVersion('/home/a/walk_v009.rigby'), '/home/a/walk_v010.rigby');
  assert.equal(nextVersion('walk_v099.rigby'), 'walk_v100.rigby');
  assert.equal(nextVersion('shot9.rigby'), 'shot10.rigby');
  assert.equal(nextVersion('hero-03.rigby'), 'hero-04.rigby');
});

test('a name without a number becomes its second version', () => {
  assert.equal(nextVersion('/p/walk.rigby'), '/p/walk_v002.rigby');
  assert.equal(nextVersion('C:\\v1.2\\walk.rigby'), 'C:\\v1.2\\walk_v002.rigby');
});

test('versions already on disk are skipped, never overwritten', async () => {
  const disk = new Set(['/p/walk_v006.rigby', '/p/walk_v007.rigby']);
  assert.equal(await freeVersion('/p/walk_v005.rigby', (p) => disk.has(p)), '/p/walk_v008.rigby');
  assert.equal(await freeVersion('/p/a1.rigby', () => true, 5), null);
});

test('Save as suggests the open work file, else the project name', () => {
  assert.equal(saveAsName('D:\\art\\walk_v005.rigby', 'walk', 'rigby'), 'D:\\art\\walk_v005.rigby');
  assert.equal(saveAsName('D:\\art\\walk.json', 'walk', 'rigby'), 'walk.rigby');
  assert.equal(saveAsName(null, '', 'rigby'), 'untitled.rigby');
  assert.deepEqual(splitPath('/a.b/c'), { dir: '/a.b/', stem: 'c', ext: '' });
});
