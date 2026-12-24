// SPDX-License-Identifier: MIT OR Apache-2.0
// The Inspector's Find box (src/editor/inspectorfind.js), on a few plain objects in place of the DOM.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { filterFields, nameOf } from '../src/editor/inspectorfind.js';

/** An element with what the filter reads: `spec` is 'div.grid', children are elements or texts. */
function el(spec, ...children) {
  let attributes = {};
  if (children[0]?.attr) attributes = children.shift().attr;
  const [tagName, ...classes] = spec.split('.');
  const set = new Set(classes);
  const childNodes = children.map((c) => (typeof c === 'string' ? { nodeType: 3, textContent: c } : c));
  return {
    nodeType: 1,
    tagName,
    childNodes,
    children: childNodes.filter((c) => c.nodeType === 1),
    getAttribute: (k) => attributes[k] ?? null,
    classList: { contains: (c) => set.has(c), add: (c) => set.add(c), toggle: (c, on) => (on ? set.add(c) : set.delete(c)) },
  };
}

const row = (label, ...cell) => [el('label', label), el('div.cell', ...cell)];
const section = (title, ...body) => el('section.ui-section.folded', el('div.ui-section-head', el('button', el('span', title))), el('div.ui-section-body', ...body));

function panel() {
  return el(
    'div',
    el('h2', 'Bone'),
    el('div.grid', ...row('Name', el('input')), ...row('Color', el('button', { attr: { 'aria-label': 'Bone color' } }))),
    el('hr'),
    el('strong', 'Setup pose'),
    el('div.grid.three', ...row('Rotation'), el('span'), ...row('Posición'), el('span')),
    el('div.buttons', el('button', 'Child bone')),
    section('Warp', el('p', 'Bend an image'), el('div.ui-fields', ...row('Columns'), ...row('Rows'))),
    el('h2', 'Project'),
    el('div.grid', ...row('Name'), ...row('Pixel grid', el('select', el('option', 'Off')))),
    el('h2'),
    section('Poses', el('button', 'Save pose')),
  );
}

/** The names of the visible leaves. */
function visible(root) {
  const out = [];
  const walk = (e) => {
    if (e.classList.contains('find-hidden')) return;
    if (['label', 'h2', 'strong', 'p', 'button'].includes(e.tagName) && nameOf(e)) out.push(nameOf(e));
    else e.children.forEach(walk);
  };
  walk(root);
  return out;
}
const find = (query) => {
  const root = panel();
  const found = filterFields(root, query);
  return { root, found, names: visible(root) };
};

test('an empty search hides nothing', () => {
  assert.equal(find('  ').found, true);
  assert.deepEqual(find('').names, visible(panel()));
});

test('a field is found by its name, under its headings', () => {
  assert.deepEqual(find('rotat').names, ['Bone', 'Setup pose', 'Rotation']);
  assert.deepEqual(find('PIXEL').names, ['Project', 'Pixel grid']);
  assert.deepEqual(find('name').names, ['Bone', 'Name', 'Project', 'Name']);
  // Accents do not matter.
  assert.deepEqual(find('posicion').names, ['Bone', 'Setup pose', 'Posición']);
});

test('words may be in the heading and the field; a heading alone keeps all under it', () => {
  assert.deepEqual(find('project name').names, ['Project', 'Name']);
  assert.deepEqual(find('setup pose').names, ['Bone', 'Setup pose', 'Rotation', 'Posición', 'Child bone']);
  assert.deepEqual(find('project').names, ['Project', 'Name', 'Pixel grid']);
});

test('an empty title ends the part before it', () => {
  assert.deepEqual(find('save').names, ['Poses', 'Save pose']);
});

test('a match in a folded section opens it', () => {
  const { root, names } = find('rows');
  assert.deepEqual(names, ['Bone', 'Warp', 'Rows']);
  assert.ok(root.children[6].classList.contains('find-open'));
  assert.deepEqual(find('warp').names.slice(-4), ['Warp', 'Bend an image', 'Columns', 'Rows']);
});

test('nothing found; the options of a menu are not names', () => {
  assert.equal(find('zebra').found, false);
  assert.deepEqual(find('zebra').names, []);
  assert.equal(find('off').found, false);
});
