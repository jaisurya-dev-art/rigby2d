// SPDX-License-Identifier: MIT OR Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editMenu } from '../src/editor/editmenu.js';
import { menuCommands } from '../src/editor/commandmatch.js';
import { setLanguage } from '../src/editor/i18n.js';

setLanguage('en');

function fixture() {
  const calls = [];
  const app = {
    history: { undo: [], redo: [], undoLabels: [], redoLabels: [] },
    doc: { bones: [{ parent: null }, { parent: 0 }], slots: [{ bone: 1 }] },
    keymap: 'reference', pending: new Map(), selectedKeys: new Set(), tool: 'rotate',
    selectedBones: () => app.sel?.bone == null ? [] : [app.sel.bone],
    currentAnimation: () => app.anim,
  };
  const options = {
    setup: true, clipboard: false, run: (id) => calls.push(id),
    submenu: (label, items) => ({ label, items }),
  };
  const menu = () => editMenu(app, options).filter((x) => x !== 'separator');
  const find = (...path) => path.reduce((list, label) => (list.items ?? list).find((it) => it.label === label), menu());
  return { app, options, menu, find, calls };
}

test('Edit groups keyframes, poses and selection while keeping common actions one click away', () => {
  const { menu, find, app, calls } = fixture();
  assert.deepEqual(menu().map((x) => x.label), ['Undo', 'Redo', 'Undo history', 'Keyframes', 'Pose', 'New vector drawing',
    'Duplicate bone', 'Mirror to the other side', 'Delete selection', 'Select', 'Preferences…']);
  assert.equal(find('Delete selection').disabled, true);
  app.sel = { bone: 0 };
  assert.equal(find('Duplicate bone').disabled, true);
  assert.equal(find('Select', 'Parent').disabled, true);
  assert.equal(find('Select', 'Children').disabled, false);
  app.sel = { slot: 0 };
  assert.equal(find('Select', 'Parent').disabled, false);
  assert.equal(find('Select', 'Children').disabled, true);
  find('Delete selection').action();
  assert.deepEqual(calls, ['edit.delete']);
});

test('key and pose clipboard states stay independent across modes', () => {
  const { app, options, find, calls } = fixture();
  app.sel = { bone: 1 };
  assert.equal(find('Duplicate bone').disabled, false);
  assert.ok(find('Keyframes').items.every((it) => it === 'separator' || it.disabled));
  assert.equal(find('Pose', 'Paste flipped').disabled, true);
  app.poseClipboard = { arm: {} };
  assert.equal(find('Pose', 'Paste flipped').disabled, false);
  options.setup = false;
  assert.equal(find('New vector drawing').disabled, true);
  assert.equal(find('Duplicate bone').disabled, true);
  assert.equal(find('Keyframes', 'Key current tool').disabled, false);
  assert.equal(find('Keyframes', 'Key changed properties').disabled, true);
  app.pending.set(1, {});
  assert.equal(find('Keyframes', 'Key changed properties').disabled, false);
  app.anim = { bones: [] };
  app.selectedKeys.add({});
  assert.equal(find('Delete selection').disabled, false);
  assert.equal(find('Keyframes', 'Copy keys').disabled, false);
  assert.equal(find('Keyframes', 'Paste reversed').disabled, true);
  options.clipboard = true;
  const reverse = find('Keyframes', 'Paste reversed');
  assert.equal(reverse.disabled, false);
  assert.equal(reverse.shortcut, 'Ctrl+Shift+V');
  reverse.action();
  assert.deepEqual(calls, ['edit.pasteKeysReversed']);
});

test('history describes the next undo and redo without duplicating search commands', () => {
  const { app, menu } = fixture();
  const full = 'Moved the left hand and all of its fingers';
  app.history = { undo: [1, 2], undoLabels: ['Edit', full], redo: [3, 4], redoLabels: ['Edit', 'Rotate'] };
  const [undo, redo] = menu();
  assert.ok(undo.label.endsWith('…'));
  assert.equal(undo.title, full);
  assert.equal(redo.label, 'Redo · Rotate');
  assert.deepEqual(menuCommands([undo, redo]).map((c) => c.label), ['Undo', 'Redo']);
});
