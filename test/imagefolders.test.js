// SPDX-License-Identifier: MIT OR Apache-2.0
// Folders of the Images list: nested paths, empty folders, rename and move, remove and delete.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transform } from '../src/core/math.js';
import { Skeleton, makeAttachment, makeSlot } from '../src/core/model.js';
import {
  addFolder,
  childFolders,
  cleanFolder,
  deleteFolder,
  folderColor,
  imagesIn,
  listFolders,
  moveFolder,
  moveImages,
  naturalCompare,
  removeFolder,
  renameFolder,
  setFolderColor,
  uniqueFolder,
} from '../src/editor/imagefolders.js';
import { imagesInUse, slotsUsingImage } from '../src/editor/io.js';

function project() {
  const doc = new Skeleton();
  for (const name of ['head', 'arm', 'leg', 'spare 10', 'spare 2']) doc.images.push({ name, path: null, width: 8, height: 8 });
  for (const name of ['head', 'arm', 'leg']) doc.slots.push(makeSlot(name, 0, makeAttachment(name, name, transform(0, 0, 0), 8, 8)));
  return doc;
}
const folderOf = (doc, name) => doc.images.find((i) => i.name === name).folder ?? '';

test('folder paths are tidied and sorted the way people count', () => {
  assert.equal(cleanFolder('  Character / /Face '), 'Character/Face');
  assert.equal(cleanFolder('///'), '');
  assert.deepEqual(['Folder 10', 'folder 2', 'Folder 1'].sort(naturalCompare), ['Folder 1', 'folder 2', 'Folder 10']);
  const doc = project();
  assert.deepEqual(imagesIn(doc.images, '').map((i) => i.name), ['arm', 'head', 'leg', 'spare 2', 'spare 10']);
});

test('nested folders list their parents, and empty folders stay', () => {
  const doc = project();
  moveImages(doc, ['head'], 'Character/Face');
  addFolder(doc, 'Props');
  assert.deepEqual(listFolders(doc), ['Character', 'Character/Face', 'Props']);
  assert.deepEqual(childFolders(listFolders(doc), ''), ['Character', 'Props']);
  // Taking the image out keeps the folder: it was made (by the move), so it stays until removed.
  moveImages(doc, ['head'], '');
  assert.deepEqual(listFolders(doc), ['Character', 'Character/Face', 'Props']);
  const back = Skeleton.fromJson(doc.toJson());
  assert.deepEqual(listFolders(back), ['Character', 'Character/Face', 'Props']);
});

test('new folder names do not repeat', () => {
  const doc = project();
  assert.equal(uniqueFolder(doc, '', 'New folder'), 'New folder');
  addFolder(doc, 'New folder');
  assert.equal(uniqueFolder(doc, '', 'New folder'), 'New folder 2');
  assert.equal(uniqueFolder(doc, 'New folder', 'New folder'), 'New folder/New folder');
});

test('rename and move carry everything inside, and refuse taken names and loops', () => {
  const doc = project();
  moveImages(doc, ['head'], 'Body/Face');
  moveImages(doc, ['arm'], 'Body');
  addFolder(doc, 'Props');
  assert.equal(renameFolder(doc, 'Body', 'Props'), false);
  assert.equal(renameFolder(doc, 'Body', 'Body/Face/Inner'), false);
  assert.equal(renameFolder(doc, 'Body', 'Character'), true);
  assert.equal(folderOf(doc, 'head'), 'Character/Face');
  assert.equal(folderOf(doc, 'arm'), 'Character');
  assert.equal(moveFolder(doc, 'Character/Face', 'Props'), true);
  assert.equal(folderOf(doc, 'head'), 'Props/Face');
  assert.equal(moveFolder(doc, 'Props', 'Props/Face'), false);
  assert.deepEqual(listFolders(doc), ['Character', 'Props', 'Props/Face']);
});

test('remove folder keeps what is in it, one level up', () => {
  const doc = project();
  moveImages(doc, ['head'], 'Body/Face');
  moveImages(doc, ['arm'], 'Body');
  removeFolder(doc, 'Body');
  assert.equal(folderOf(doc, 'head'), 'Face');
  assert.equal(folderOf(doc, 'arm'), '');
  assert.deepEqual(listFolders(doc), ['Face']);
});

test('delete folder removes its unused images and keeps the ones parts use', () => {
  const doc = project();
  moveImages(doc, ['head', 'spare 2'], 'Body');
  moveImages(doc, ['spare 10'], 'Body/Old');
  const { removed, kept } = deleteFolder(doc, 'Body', imagesInUse(doc));
  assert.deepEqual(removed.sort(), ['spare 10', 'spare 2']);
  assert.deepEqual(kept, ['head']);
  // The folder holding a kept image stays; the emptied inner one goes.
  assert.deepEqual(listFolders(doc), ['Body']);
  assert.equal(doc.images.length, 3);
});

test('slots using an image, from the setup and from skins', () => {
  const doc = project();
  assert.deepEqual(slotsUsingImage(doc, 'arm'), [1]);
  assert.deepEqual(slotsUsingImage(doc, 'spare 2'), []);
  doc.skins.push({ name: 'alt', slots: [{ slot: 2, attachments: [makeAttachment('alt', 'spare 2', transform(0, 0, 0), 8, 8)] }] });
  assert.deepEqual(slotsUsingImage(doc, 'spare 2'), [2]);
});

test('folder colors follow renames and moves, and inner folders take the color around them', () => {
  const doc = new Skeleton();
  doc.images.push({ name: 'eye', path: null, width: 1, height: 1, folder: 'Head/Eyes' });
  setFolderColor(doc, 'Head', 'red');
  assert.equal(folderColor(doc, 'Head/Eyes'), 'red', 'from the folder around it');
  setFolderColor(doc, 'Head/Eyes', 'blue');
  assert.equal(folderColor(doc, 'Head/Eyes'), 'blue', 'its own wins');
  renameFolder(doc, 'Head', 'Face');
  assert.deepEqual(doc.imageFolderColors, { Face: 'red', 'Face/Eyes': 'blue' });
  removeFolder(doc, 'Face');
  assert.deepEqual(doc.imageFolderColors, { Eyes: 'blue' }, 'a removed folder takes its own color with it');
  const back = Skeleton.fromObject(JSON.parse(doc.toSnapshot()));
  assert.deepEqual(back.imageFolderColors, { Eyes: 'blue' }, 'saved in the work file');
  setFolderColor(doc, 'Eyes', null);
  assert.deepEqual(doc.imageFolderColors, {});
});
