// SPDX-License-Identifier: MIT OR Apache-2.0
// The inspector's Vector panel, for a slot showing a vector image: start and finish editing it in
// the viewport, pick the tool (select, pen, brush, eraser), set fill and stroke, and run the shape
// operations (arrange, unite, subtract, intersect, exclude, simplify, smooth, flip, duplicate).

import { Mode } from './app.js';
import { colorButton } from './colorpicker.js';
import { t } from './i18n.js';
import { button, fieldRow, fields, hint, iconButton, section } from './ui.js';
import { dragValue, h, widgetState } from './widgets.js';
import { vectorOf } from './vectorgeometry.js';
import { vectorStyle } from './vectortool.js';

const TOOLS = [
  ['select', 'mouse-pointer-2', () => t('Select and edit points')],
  ['pen', 'pen-tool', () => t('Pen: click for corners, drag for curves')],
  ['brush', 'brush', () => t('Brush: freehand strokes, with pen pressure')],
  ['eraser', 'eraser', () => t('Eraser: cuts strokes out of shapes')],
];

/** The Vector panel for slot `s` (null when its visible attachment has no vector image). */
export function vectorUi(app, s) {
  const slot = app.doc.slots[s];
  const found = vectorOf(app.doc, s, slot?.attachment ?? null);
  if (!found) return null;
  const setup = app.mode === Mode.Setup;
  const editing = app.vectorEdit?.slot === s && setup;
  const send = (op, value) => {
    const command = { slot: s, op, value };
    if (app.sendVectorCommand) app.sendVectorCommand(command);
    else app.vectorTool?.command(command);
  };
  const docs = 'importing-art#drawing-and-editing-vectors';
  if (!editing) {
    return section(t('Vector'), [
      button(t('Edit vectors'), { icon: 'pen-tool', disabled: !setup, title: setup ? null : t('In Setup mode'), onclick: () => send('start') }),
    ]);
  }

  const { tool, selected } = app.vectorEdit;
  const style = app.vectorStyle ?? vectorStyle;
  const finish = button(t('Finish editing'), { kind: 'primary', size: 'sm', icon: 'check', onclick: () => send('finish') });
  const tools = h('div', { class: 'vector-tools', role: 'group', 'aria-label': t('Tools') },
    TOOLS.map(([id, icon, title]) => {
      const btn = iconButton(icon, { title: title(), active: tool === id, onclick: () => send('setTool', id) });
      btn.setAttribute('aria-pressed', String(tool === id));
      return btn;
    }),
  );

  // Preview the gesture on the canvas. Only closing the picker or releasing a drag
  // creates a new image revision, including when the inspector is detached.
  const change = (patch, preview = false) => send(preview ? 'previewStyle' : 'style', patch);
  const color = (key, label) => {
    const paint = (hex, preview) => {
      const patch = { [key]: hex };
      if (tool !== 'brush') patch[key + 'On'] = true;
      if (key === 'stroke' && !style.strokeWidth) patch.strokeWidth = 2;
      change(patch, preview);
    };
    return colorButton(style[key], {
      label,
      onInput: (hex) => paint(hex, true),
      onCommit: (hex) => paint(hex, false),
    });
  };
  const visibility = (key, title) => {
    const enabled = style[key + 'On'];
    const btn = iconButton(enabled ? 'eye' : 'eye-off', {
      title, size: 'sm',
      onclick: () => {
        const patch = { [key + 'On']: !enabled };
        if (key === 'stroke' && !enabled && !style.strokeWidth) patch.strokeWidth = 2;
        change(patch);
      },
    });
    btn.setAttribute('aria-pressed', String(enabled));
    return btn;
  };
  const size = (key, label) => {
    const width = key === 'strokeWidth';
    let pending = null;
    const input = dragValue(style[key], (value) => {
      const patch = { [key]: value };
      if (width) patch.strokeOn = value > 0;
      pending = widgetState.dragging ? patch : null;
      change(patch, !!pending);
    }, { min: width ? 0 : 1, max: width ? 200 : 400, speed: width ? 0.1 : 0.5, decimals: 1, suffix: width ? '' : ' px' });
    input.setAttribute('aria-label', label);
    input.addEventListener('lostpointercapture', () => {
      if (pending) change(pending);
      pending = null;
    });
    return input;
  };

  const rows = [];
  if (tool === 'eraser') {
    rows.push(fieldRow(t('Eraser size'), size('eraser', t('Eraser size'))));
  } else if (tool === 'brush') {
    rows.push(fieldRow(t('Fill'), color('fill', t('Fill'))));
    rows.push(fieldRow(t('Brush size'), size('brush', t('Brush size'))));
  } else {
    rows.push(fieldRow(t('Fill'), visibility('fill', t('Fill on or off')), color('fill', t('Fill'))));
    rows.push(fieldRow(t('Stroke'), visibility('stroke', t('Stroke on or off')), color('stroke', t('Stroke')), size('strokeWidth', t('Stroke width'))));
  }

  const op = (icon, title, action, value, min = 1) => iconButton(icon, {
    title, disabled: selected.length < min, onclick: () => send(action, value),
  });
  const shapes = tool === 'select' ? section(t('Shapes'), [
    h('div', { class: 'vector-ops' },
      op('bring-to-front', t('Bring the selected shapes to the front'), 'arrange', 1),
      op('send-to-back', t('Send the selected shapes to the back'), 'arrange', -1),
      op('copy', t('Duplicate'), 'duplicate'),
      op('arrow-left-right', t('Mirror the selected shapes left to right'), 'flip', 1),
      op('spline', t('Simplify'), 'simplify'),
      op('waves', t('Smooth'), 'smooth'),
    ),
    h('div', { class: 'vector-ops' },
      op('squares-unite', t('Unite'), 'combine', 'unite', 2),
      op('squares-subtract', t('Subtract'), 'combine', 'subtract', 2),
      op('squares-intersect', t('Intersect'), 'combine', 'intersect', 2),
      op('squares-exclude', t('Exclude'), 'combine', 'exclude', 2),
    ),
  ], { id: 'vector-shapes', actions: button(t('Select all'), { size: 'sm', icon: 'lasso-select', onclick: () => send('selectAll') }) }) : null;

  return section(t('Vector'), [
    h('div', { class: 'vector-controls' }, tools, fields(...rows)),
    shapes,
    hint(TOOLS.find(([id]) => id === tool)[2](), { docs }),
  ], { actions: finish });
}
