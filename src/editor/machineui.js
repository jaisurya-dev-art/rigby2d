// SPDX-License-Identifier: MIT OR Apache-2.0
// The State machine panel (View ▸ Panels ▸ State machine): build a character's state machines
// (docs/state-machines-format.md) and try them. Laid out like the animator windows of game engines,
// kept in one panel so nothing is far from the graph:
//
//   toolbar:  machine, layers, status (problems drop down from it), add state, preview
//   left:     the Inputs (what the game sets; the live controls while previewing)
//   centre:   the graph of one layer (machinegraph.js) and, while previewing, the debugger bar
//             under it: transport, what each layer does, and the recorded session (machinehistory.js)
//   right:    the properties of what is selected (the layer when nothing is), resizable
//
// Edits go through machineedit.js and app.changed(), so they are undone like any other. The preview
// (machinepreview.js) runs the machine on the document; App.pose shows its pose while it runs. While
// it runs, the timeline under the graph (machinehistory.js) shows the recorded session: click it to
// look back at any moment, step it a frame at a time, and save the session to replay or test later.

import { ANY, formatProblems, validateStateMachines } from '../core/machinedata.js';
import { lintStateMachines } from '../core/machinelint.js';
import { BlendPad } from './blendpad.js';
import { pickButton } from './constraintui.js';
import { t, tn } from './i18n.js';
import {
  addGroup,
  addInput,
  addLayer,
  addMachine,
  addState,
  addMaskBones,
  addTransition,
  conditionFor,
  layoutStates,
  moveLayer,
  moveTransition,
  placeAny,
  placeState,
  removeGroup,
  removeInput,
  removeLayer,
  removeMachine,
  removeState,
  removeTransition,
  renameGroup,
  renameInput,
  renameLayer,
  renameMachine,
  renameState,
  setEntry,
  setGroup,
  setInputType,
  setMask,
  setMaskWeight,
  transitionsFrom,
  pickChance,
} from './machineedit.js';
import { MachineGraph, arrowText, typeLabel } from './machinegraph.js';
import { MachineHistory } from './machinehistory.js';
import { MachinePreview } from './machinepreview.js';
import { playControlsSection } from './playcontrolsui.js';
import * as platform from './platform.js';
import { button, checkbox, fieldRow, fields, hint, iconButton, section, toggleButton, uiIcon } from './ui.js';
import { dragValue, h, popupMenu, select, submenuItem, widgetState } from './widgets.js';
import { actionFor, comboOf, shortcutLabel } from './keymap.js';

/** The preview; App.pose shows its pose while it runs (main.js sets app.machinePreview to it). */
export const preview = new MachinePreview();

/** What the panel shows: machine (name), layer (index) and the selection in the graph. */
const ui = { machine: null, layer: 0, sel: null, input: null, inputsOpen: null, inspectorOpen: globalThis.localStorage?.getItem('rigby.machine.inspector') !== '0', hover: false, problemsOpen: false, logOpen: false, focusName: false };

/** The properties column's width (px), kept on this machine. */
const SIDE_KEY = 'rigby.machine.sideWidth';
const SIDE_DEFAULT = 300;
const SIDE_MIN = 240;
const SIDE_MAX = 560;

let root = null;
let graph = null;
let toolbarEl = null;
let sideEl = null;
/** The graph's box (canvas and what floats over it, like the rename field). */
let graphWrap = null;
/** The Inspector column around `sideEl` (its header and the splitter's width). */
let sideCol = null;
let splitEl = null;
/** The debugger bar under the graph (transport and live status) with the session timeline. */
let debugEl = null;
let debugBar = null;
/** The preview's event log, over the graph's top right corner. */
let logEl = null;
/** The problems, dropped down from the toolbar status. */
let problemsEl = null;
/** The Inputs column, left of the graph (what the game sets; live controls while previewing). */
let inputsEl = null;
/** How to start, over an empty graph. */
let graphHint = null;
/** The debugger's timeline under the graph (shown while previewing). */
let history = null;
let lastApp = null;
let lastEl = null;
/** The live parts of the side column, updated every frame while previewing (no rebuild). */
let live = null;
/** The 2D blend pad of the selected blend2d state, with its state and probe (kept across rebuilds). */
let pad = null;
const probes = new Map();

/** Each input type's icon. */
const INPUT_ICONS = { bool: 'toggle-left', number: 'hash', trigger: 'zap', enum: 'list', vector2: 'move' };
/** Below this panel width the Inputs column starts closed (the graph needs the room). */
const INPUTS_MIN_WIDTH = 900;

const INPUT_TYPES = [
  ['bool', tn('Bool')],
  ['number', tn('Number')],
  ['trigger', tn('Trigger')],
  ['enum', tn('Enum')],
  ['vector2', tn('Vector 2')],
];
const OPS = ['==', '!=', '<', '<=', '>', '>='];

/** Lint findings' texts (machinelint.js LINT_TEXT), to translate. */
const LINT_TEXT = {
  unreachable: tn("No transition reaches '{state}': only travel or setState can."),
  contradiction: tn("Transition {transition} can never fire: no value of '{input}' meets all its conditions."),
  shadowed: tn('Transition {transition} can never fire: transition {by} is checked first and holds whenever it does.'),
  overlap: tn('Transitions {first} and {second} can both hold ({when}), and transition {winner} wins because it is checked first.'),
  immediate: tn('Transition {transition} has no condition and no exit time, so it fires as soon as it can.'),
  outsideWindow: tn('Transition {transition} can never fire: its exit time is outside its window.'),
  loneWeight: tn('Transition {transition} has a weight, but no other transition from the same place has one, so there is nothing to pick from.'),
  noExit: tn("'{state}' plays once and then holds its last frame: no transition leaves it."),
  masked: tn("Layer '{layer}' is masked away everywhere, so it changes nothing."),
  silent: tn("Layer '{layer}' has weight 0 and no weight input, so it changes nothing."),
  unusedInput: tn("Input '{input}' is not used by any condition, blend, layer or action."),
};

/** Applies an edit to the document: the panel is rebuilt with the next frame. */
function edit(app, fn) {
  const r = fn();
  app.changed();
  return r;
}

/** Re-renders the panel now (selection changes, which are not document edits). */
function refresh() {
  if (lastApp && lastEl) render(lastApp, lastEl);
}

/**
 * Selects `sel` ({ kind: 'state' | 'transition' | 'group' | 'any' | 'input', name | index }) in the
 * graph or the inputs; null (or the layer) selects nothing, and the properties show the layer.
 */
function setSel(sel) {
  ui.sel = sel && sel.kind !== 'layer' ? sel : null;
}

/** Selects something and shows its properties. */
export function selectItem(sel) {
  setSel(sel);
  if (sel?.kind === 'input') ui.input = sel.name;
  refresh();
}

/** The machine and layer shown, fixing the panel's choice when they are gone. */
/** The machine chosen in the panel (a name), or null: what Play mode plays. */
export function selectedMachine() {
  return ui.machine;
}

function current(app) {
  const machines = app.doc.stateMachines?.machines;
  const list = Array.isArray(machines) ? machines.filter((m) => m && typeof m.name === 'string') : [];
  let m = list.find((x) => x.name === ui.machine) ?? list[0] ?? null;
  if (m?.name !== ui.machine) {
    ui.machine = m?.name ?? null;
    ui.layer = 0;
    setSel(null);
  }
  if (m && !Array.isArray(m.layers)) m = null;
  const layers = m?.layers ?? [];
  if (ui.layer >= layers.length) ui.layer = Math.max(0, layers.length - 1);
  const layer = layers[ui.layer] ?? null;
  return { list, m, layer };
}

/** The state, transition, group or input the selection names, or null. */
function selected(m, layer) {
  const s = ui.sel;
  if (!s || !layer) return null;
  if (s.kind === 'state') return layer.states?.find((x) => x.name === s.name) ?? null;
  if (s.kind === 'transition') return layer.transitions?.[s.index] ?? null;
  if (s.kind === 'group') return layer.groups?.find((g) => g.name === s.name) ?? null;
  if (s.kind === 'input') return m.inputs?.find((i) => i.name === s.name) ?? null;
  if (s.kind === 'any') return {};
  return null;
}

const animationOptions = (doc) => doc.animations.map((a) => [a.name, a.name]);
const inputsOf = (m, type) => (m.inputs ?? []).filter((i) => !type || i.type === type);

/** A name field over a state or group in the graph: Enter or a click away renames, Escape cancels. */
function renameOnGraph(app, m, layer, sel) {
  const box = graph.titleBox(sel.kind, sel.name);
  if (!box || !graphWrap) return;
  graphWrap.querySelector('.sm-rename')?.remove();
  const group = sel.kind === 'group';
  // The title itself becomes editable: same font, size and place; the graph stops drawing it.
  const height = Math.round(box.size * 1.5);
  const input = h('input', { type: 'text', class: `sm-rename${group ? ' sm-rename-group' : ''}`, value: sel.name, spellcheck: false, 'aria-label': t('Name') });
  Object.assign(input.style, {
    left: `${box.x}px`,
    top: `${box.y - height / 2}px`,
    width: `${box.w}px`,
    height: `${height}px`,
    font: box.font,
    textAlign: box.align,
  });
  graph.setEditing({ kind: sel.kind, name: sel.name });
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    input.remove();
    graph.setEditing(null);
    if (!keep || !v || v === sel.name) return refresh();
    const target = group ? layer.groups?.find((x) => x.name === sel.name) : layer.states?.find((x) => x.name === sel.name);
    if (!target) return refresh();
    if (edit(app, () => (group ? renameGroup(layer, target, v) : renameState(layer, target, v)))) setSel({ kind: sel.kind, name: target.name });
    else app.setStatus(t('“{name}” is already a state or group in this layer.', { name: v }));
    refresh();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  // Panning or zooming moves the title away from the field: the name is kept as typed.
  graph.canvas.addEventListener('wheel', () => input.blur(), { once: true, passive: true });
  graphWrap.append(input);
  input.focus();
  input.select();
}

/** A text field that commits on Enter or blur (renames: a name is not changed letter by letter). */
function nameField(value, onCommit, { placeholder } = {}) {
  const input = h('input', { type: 'text', value, placeholder, spellcheck: false });
  const commit = () => {
    if (input.value === value) return;
    if (onCommit(input.value) === false) input.value = value;
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') {
      input.value = value;
      input.blur();
    }
  });
  input.addEventListener('change', commit);
  return input;
}

/** A number field, empty when `value` is undefined (the key is left out). */
function optionalNumber(value, onChange, opts = {}) {
  return dragValue(value ?? opts.fallback ?? 0, onChange, { decimals: 3, speed: 0.01, ...opts });
}

// ---- Graph ----

function ensureRoot(app, el) {
  if (root && el.contains(root)) return;
  toolbarEl = h('div', { class: 'sm-toolbar' });
  const canvas = h('canvas', { class: 'sm-canvas', 'aria-label': t('State machine graph') });
  graphHint = h('div', { class: 'sm-graph-hint' });
  const wrap = h('div', { class: 'sm-graph' }, canvas, graphHint);
  graphWrap = wrap;
  logEl = h('div', { class: 'sm-log-pop scroll', hidden: true });
  wrap.append(logEl);
  sideEl = h('div', { class: 'sm-props scroll' });
  sideCol = h('div', { class: 'sm-side' }, h('div', { class: 'sm-col-head sm-side-head' }, h('span', { class: 'sm-col-title' }, t('Inspector'))), sideEl);
  sideCol.style.width = `${sideWidth()}px`;
  splitEl = splitter();
  inputsEl = h('div', { class: 'sm-inputs-col scroll' });
  history = new MachineHistory({ onSeek: (f) => seek(f) });
  debugBar = h('div', { class: 'sm-debug-bar' });
  debugEl = h('div', { class: 'sm-debug', hidden: true }, debugBar, history.el);
  problemsEl = h('div', { class: 'sm-problems-pop scroll', hidden: true });
  root = h(
    'div',
    { class: 'sm-root' },
    toolbarEl,
    h('div', { class: 'sm-body' }, inputsEl, h('div', { class: 'sm-main' }, wrap, debugEl), splitEl, sideCol),
    problemsEl,
  );
  el.replaceChildren(root);
  graph = new MachineGraph(canvas, graphHandlers(app));
  // The problems close on a click elsewhere or Escape, like a menu.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!ui.problemsOpen || problemsEl.contains(e.target) || e.target.closest?.('.sm-status')) return;
      ui.problemsOpen = false;
      problemsEl.hidden = true;
      toolbarEl.querySelector('.sm-status')?.classList.remove('active');
    },
    true,
  );
  // T and N show and hide the Inputs and the Inspector while the pointer is over the panel (as in Blender).
  root.addEventListener('pointerenter', () => (ui.hover = true));
  root.addEventListener('pointerleave', () => (ui.hover = false));
  if (!shortcutsInstalled) {
    shortcutsInstalled = true;
    window.addEventListener('keydown', onColumnKey, true);
  }
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ui.problemsOpen) {
      ui.problemsOpen = false;
      refresh();
    }
  });
}

let shortcutsInstalled = false;

/** Shows or hides the Inputs (left) or the Inspector (right). */
function toggleColumn(which) {
  if (which === 'inputs') ui.inputsOpen = !ui.inputsOpen;
  else {
    ui.inspectorOpen = !ui.inspectorOpen;
    globalThis.localStorage?.setItem('rigby.machine.inspector', ui.inspectorOpen ? '1' : '0');
  }
  refresh();
}

/** The panel's own shortcuts (keymap scope 'machine'), while the pointer is over it. */
function onColumnKey(e) {
  if (!ui.hover || !lastApp || !root?.isConnected || root.classList.contains('sm-none') || e.repeat) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
  const combo = comboOf(e);
  const action = combo ? actionFor(lastApp.keymap, combo, 'machine') : null;
  if (!action) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  toggleColumn(action === 'machine.inputs' ? 'inputs' : 'inspector');
}

function sideWidth() {
  const w = Number(globalThis.localStorage?.getItem(SIDE_KEY));
  return Number.isFinite(w) && w >= SIDE_MIN ? Math.min(SIDE_MAX, w) : SIDE_DEFAULT;
}

/** The handle between the graph and the properties: drag to resize, double-click to reset. */
function splitter() {
  const el = h('div', { class: 'sm-split', title: t('Drag to resize · double-click to reset') });
  const set = (w, keep) => {
    const width = Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, w)));
    sideCol.style.width = `${width}px`;
    if (keep) globalThis.localStorage?.setItem(SIDE_KEY, String(width));
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = sideCol.getBoundingClientRect().width;
    el.setPointerCapture(e.pointerId);
    el.classList.add('active');
    const move = (ev) => set(w0 - (ev.clientX - x0), false);
    const up = (ev) => {
      set(w0 - (ev.clientX - x0), true);
      el.classList.remove('active');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
  el.addEventListener('dblclick', () => set(SIDE_DEFAULT, true));
  return el;
}

function graphHandlers() {
  const ctx = () => {
    const app = lastApp;
    const { m, layer } = current(app);
    return { app, m, layer };
  };
  return {
    select: (sel) => selectItem(sel),
    move: (kind, name, x, y) => {
      const { app, layer } = ctx();
      if (!layer) return;
      // The first drag stores every state's place, so the others don't move with it.
      layoutStates(layer);
      if (kind === 'any') placeAny(layer, x, y);
      else {
        const s = layer.states.find((st) => st.name === name);
        if (s) placeState(s, x, y);
      }
      app.changed();
    },
    moved: () => {},
    connect: (from, to) => {
      const { app, layer } = ctx();
      if (!layer) return;
      const tr = edit(app, () => addTransition(layer, from, to));
      setSel({ kind: 'transition', index: layer.transitions.indexOf(tr) });
    },
    open: (sel, x, y, cx, cy) => {
      const { app, m, layer } = ctx();
      if (!layer) return;
      if (!sel) {
        addStateMenu(app, m, layer, cx, cy, x, y);
        return;
      }
      // While previewing, double-clicking a state goes there along the transitions.
      if (sel.kind === 'state' && preview.on && preview.machine === m.name) {
        preview.travel(layer.name, sel.name);
        return;
      }
      selectItem(sel);
      // States and groups are renamed right on the graph; the rest in the Inspector.
      if (sel.kind === 'state' || sel.kind === 'group') renameOnGraph(app, m, layer, sel);
      else {
        ui.focusName = true;
        refresh();
      }
    },
    menu: (sel, x, y, cx, cy) => {
      const { app, m, layer } = ctx();
      if (layer) contextMenu(app, m, layer, sel, x, y, cx, cy);
    },
    remove: (sel) => {
      const { app, m, layer } = ctx();
      if (layer) removeSelection(app, m, layer, sel);
    },
  };
}

/** The centre of the graph's view, in graph units (where new states go). */
function viewCentre() {
  const c = graph.canvas;
  return graph.toWorld(c.clientWidth / 2, c.clientHeight / 2);
}

function newState(app, layer, opts) {
  const s = edit(app, () => addState(layer, opts));
  setSel({ kind: 'state', name: s.name });
  return s;
}

/** The menu of states to add, at client (cx, cy); the state goes at graph point (x, y). */
function addStateItems(app, m, layer, x, y) {
  const anims = app.doc.animations;
  const number = inputsOf(m, 'number')[0]?.name ?? null;
  return [
    submenuItem(t('Animation'), () =>
      anims.length
        ? anims.map((a) => ({ label: a.name, action: () => newState(app, layer, { animation: a.name, x, y }) }))
        : [{ label: t('No animations yet'), disabled: true, action: () => {} }],
    ),
    { label: t('Blend 1D'), title: t('Blends animations by a number input, such as speed'), action: () => newState(app, layer, { type: 'blend1d', animation: anims[0]?.name ?? null, input: number, x, y }) },
    {
      label: t('Blend 2D'),
      title: t('Blends animations by a 2D input, such as a movement direction'),
      action: () => newState(app, layer, { type: 'blend2d', animation: anims[0]?.name ?? null, input: inputsOf(m, 'vector2')[0]?.name ?? null, x, y }),
    },
    { label: t('Direct blend'), title: t('Each animation weighted by its own number input'), action: () => newState(app, layer, { type: 'direct', x, y }) },
    { label: t('Empty'), title: t('Shows the layers below unchanged'), action: () => newState(app, layer, { type: 'empty', x, y }) },
  ];
}

function addStateMenu(app, m, layer, cx, cy, x, y) {
  popupMenu(cx, cy, addStateItems(app, m, layer, x, y));
}

function contextMenu(app, m, layer, sel, x, y, cx, cy) {
  if (!sel) {
    popupMenu(cx, cy, [...addStateItems(app, m, layer, x, y), 'separator', { label: t('Frame all'), shortcut: 'F', action: () => graph.frame() }]);
    return;
  }
  if (sel.kind === 'transition') {
    const tr = layer.transitions[sel.index];
    popupMenu(cx, cy, [
      { label: t('Higher priority'), disabled: transitionsFrom(layer, tr.from)[0] === tr, action: () => edit(app, () => moveTransition(layer, tr, -1)) },
      { label: t('Lower priority'), disabled: transitionsFrom(layer, tr.from).at(-1) === tr, action: () => edit(app, () => moveTransition(layer, tr, 1)) },
      'separator',
      { label: t('Delete'), shortcut: 'Del', action: () => removeSelection(app, m, layer, sel) },
    ]);
    return;
  }
  const from = sel.kind === 'any' ? ANY : sel.name;
  const targets = [...layer.states.map((s) => s.name), ...(layer.groups ?? []).map((g) => g.name)];
  const connect = submenuItem(t('Transition to'), () =>
    targets.map((n) => ({
      label: n,
      action: () => {
        const tr = edit(app, () => addTransition(layer, from, n));
        setSel({ kind: 'transition', index: layer.transitions.indexOf(tr) });
      },
    })),
  );
  if (sel.kind === 'any') {
    popupMenu(cx, cy, [connect]);
    return;
  }
  if (sel.kind === 'group') {
    popupMenu(cx, cy, [connect, 'separator', { label: t('Ungroup'), action: () => removeSelection(app, m, layer, sel) }]);
    return;
  }
  const state = layer.states.find((s) => s.name === sel.name);
  popupMenu(cx, cy, [
    { label: t('Set as entry'), disabled: layer.entry === sel.name, action: () => edit(app, () => setEntry(layer, state)) },
    connect,
    { label: t('New group'), title: t('Put this state in a group of its own'), action: () => edit(app, () => addGroup(layer, state)) },
    preview.on ? { label: t('Go here (preview)'), action: () => preview.travel(layer.name, state.name) } : null,
    'separator',
    { label: t('Delete'), shortcut: 'Del', disabled: layer.states.length <= 1, action: () => removeSelection(app, m, layer, sel) },
  ]);
}

function removeSelection(app, m, layer, sel) {
  if (!sel) return;
  if (sel.kind === 'state') {
    const s = layer.states.find((x) => x.name === sel.name);
    if (!s) return;
    if (layer.states.length <= 1) {
      app.setStatus(t('A layer needs at least one state'));
      return;
    }
    edit(app, () => removeState(layer, s));
  } else if (sel.kind === 'transition') {
    const tr = layer.transitions?.[sel.index];
    if (tr) edit(app, () => removeTransition(layer, tr));
  } else if (sel.kind === 'group') {
    const g = layer.groups?.find((x) => x.name === sel.name);
    if (g) edit(app, () => removeGroup(layer, g));
  } else if (sel.kind === 'input') {
    const i = m.inputs?.find((x) => x.name === sel.name);
    if (i) edit(app, () => removeInput(m, i));
  } else return;
  setSel(null);
}

// ---- Toolbar ----

function toolbar(app, list, m, layer, report) {
  const items = [];
  if (list.length && m) {
    items.push(
      iconButton(ui.inputsOpen ? 'panel-left-close' : 'panel-left-open', {
        size: 'sm',
        active: ui.inputsOpen,
        title: ui.inputsOpen ? t('Hide the inputs') : t('Show the inputs ({count})', { count: (m.inputs ?? []).length }),
        shortcut: shortcutLabel(app.keymap, 'machine.inputs') || undefined,
        onclick: () => toggleColumn('inputs'),
      }),
    );
  }
  if (list.length) {
    items.push(
      select(
        list.map((x) => [x.name, x.name]),
        m?.name,
        (name) => {
          ui.machine = name;
          ui.layer = 0;
          setSel(null);
          if (preview.on) preview.start(app.doc, name, app.version);
          app.changed();
        },
      ),
    );
  }
  items.push(
    iconButton('plus', {
      size: 'sm',
      title: t('New state machine'),
      onclick: () => {
        const nm = edit(app, () => addMachine(app.doc));
        setSel(null);
        ui.machine = nm.name;
        ui.layer = 0;
      },
    }),
  );
  if (m) {
    items.push(h('span', { class: 'sm-sep' }));
    items.push(
      h(
        'div',
        { class: 'sm-layers', role: 'tablist' },
        (m.layers ?? []).map((l, i) =>
          h(
            'button',
            {
              type: 'button',
              class: `sm-layer${i === ui.layer ? ' active' : ''}`,
              role: 'tab',
              'aria-selected': String(i === ui.layer),
              title: t('Layer {name}', { name: l.name }),
              onclick: () => {
                ui.layer = i;
                selectItem({ kind: 'layer' });
              },
            },
            l.name,
          ),
        ),
        iconButton('plus', {
          size: 'sm',
          title: t('New layer'),
          onclick: () => {
            edit(app, () => addLayer(m));
            ui.layer = m.layers.length - 1;
            setSel({ kind: 'layer' });
          },
        }),
      ),
    );
    items.push(h('span', { class: 'sm-fill' }));
    if (report) {
      const n = report.list.length + report.warnings;
      items.push(
        h(
          'button',
          {
            type: 'button',
            class: `sm-status sm-status-${report.list.length ? 'error' : report.warnings ? 'warning' : report.notes ? 'info' : 'ok'}${ui.problemsOpen ? ' active' : ''}`,
            title: report.title,
            'aria-pressed': ui.problemsOpen ? 'true' : 'false',
            onclick: () => {
              ui.problemsOpen = !ui.problemsOpen;
              refresh();
            },
          },
          uiIcon(report.icon, 'sm'),
          h('span', null, n ? String(n) : report.notes ? String(report.notes) : t('Ready to export')),
        ),
      );
    }
    items.push(
      button(t('Add state'), {
        size: 'sm',
        kind: 'ghost',
        icon: 'plus',
        onclick: (e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const c = viewCentre();
          addStateMenu(app, m, layer, r.left, r.bottom + 2, c.x, c.y);
        },
      }),
      iconButton('scan', { size: 'sm', title: t('Frame all'), shortcut: 'F', onclick: () => graph.frame() }),
      toggleButton(t('Preview'), preview.on, (on) => (on ? startPreview(app, m) : stopPreview(app)), {
        icon: preview.on ? 'pause' : 'play',
        title: t('Run the state machine in the viewport and set its inputs here'),
      }),
      h('span', { class: 'sm-sep' }),
      iconButton(ui.inspectorOpen ? 'panel-right-close' : 'panel-right-open', {
        size: 'sm',
        active: ui.inspectorOpen,
        title: ui.inspectorOpen ? t('Hide the Inspector') : t('Show the Inspector'),
        shortcut: shortcutLabel(app.keymap, 'machine.inspector') || undefined,
        onclick: () => toggleColumn('inspector'),
      }),
    );
  }
  toolbarEl.replaceChildren(...items);
}

function startPreview(app, m) {
  // The inputs are the preview's controls.
  ui.inputsOpen = true;
  app.changed();
  preview.start(app.doc, m.name, app.version);
}

function stopPreview(app) {
  preview.stop();
  app.changed();
}

// ---- Side column ----

/** A value control for an input: its live value while previewing, else its default. */
function valueControl(app, m, input, { live: isLive }) {
  const set = (v) => {
    if (isLive) {
      preview.set(input.name, v);
      return;
    }
    edit(app, () => (input.default = v));
  };
  const value = isLive ? preview.get(input.name) : input.default;
  switch (input.type) {
    case 'bool':
      return checkbox('', !!value, (v) => set(v), { title: isLive ? t('Value') : t('Default') });
    case 'trigger':
      // Not previewing, the button stays (rows keep one height) but waits for the preview.
      return h('span', { title: isLive ? null : t('Fires in the preview') }, button(t('Fire'), { size: 'sm', icon: 'zap', disabled: !isLive, onclick: () => preview.set(input.name, true) }));
    case 'enum':
      return select(
        (input.values ?? []).map((v) => [v, v]),
        value ?? input.values?.[0],
        (v) => set(v),
      );
    case 'vector2': {
      const v = Array.isArray(value) ? value : [0, 0];
      return h(
        'span',
        { class: 'sm-pair' },
        dragValue(v[0], (x) => set([x, v[1]]), { decimals: 2, speed: 0.01 }),
        dragValue(v[1], (y) => set([v[0], y]), { decimals: 2, speed: 0.01 }),
      );
    }
    default:
      return dragValue(value ?? 0, (x) => set(x), { decimals: 2, speed: 0.01, min: input.min ?? -Infinity, max: input.max ?? Infinity });
  }
}

function inputsSection(app, m) {
  const isLive = preview.on && preview.machine === m.name && !!preview.sm;
  const rows = (m.inputs ?? []).map((input) =>
    h(
      'div',
      {
        class: `sm-input${ui.sel?.kind === 'input' && ui.sel.name === input.name ? ' selected' : ''}`,
        'data-input': input.name,
        onclick: (e) => {
          if (e.target.closest('input, select, button')) return;
          selectItem({ kind: 'input', name: input.name });
        },
      },
      h('span', { class: 'sm-input-type', title: t(INPUT_TYPES.find(([v]) => v === input.type)?.[1] ?? input.type) }, uiIcon(INPUT_ICONS[input.type] ?? 'circle', 'sm')),
      h('span', { class: 'sm-input-name', title: input.description ?? input.name }, input.name),
      h('span', { class: 'sm-input-value' }, valueControl(app, m, input, { live: isLive })),
    ),
  );
  const add = iconButton('plus', {
    size: 'sm',
    title: t('New input'),
    onclick: (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      popupMenu(
        r.left,
        r.bottom + 2,
        INPUT_TYPES.map(([type, label]) => ({
          label: t(label),
          action: () => {
            const i = edit(app, () => addInput(m, type));
            setSel({ kind: 'input', name: i.name });
          },
        })),
      );
    },
  });
  return [
    h('div', { class: 'sm-col-head' }, h('span', { class: 'sm-col-title' }, t('Inputs')), add),
    rows.length ? h('div', { class: 'sm-input-list' }, rows) : hint(t('Inputs are what the game sets: speed, grounded, jump…')),
    isLive ? hint(t('While previewing, these drive the machine.')) : null,
  ].filter(Boolean);
}

function inputProps(app, m, input) {
  const rows = [
    fieldRow(t('Name'), nameField(input.name, (v) => edit(app, () => renameInput(m, input, v)) && void (setSel({ kind: 'input', name: v.trim() })))),
    fieldRow(
      t('Type'),
      select(
        INPUT_TYPES.map(([v, l]) => [v, t(l)]),
        input.type,
        (type) => edit(app, () => setInputType(m, input, type)),
      ),
    ),
  ];
  if (input.type !== 'trigger') rows.push(fieldRow(t('Default'), valueControl(app, m, input, { live: false })));
  if (input.type === 'trigger') {
    rows.push(
      fieldRow(
        t('Buffer'),
        Object.assign(dragValue(input.buffer ?? 0, (v) => edit(app, () => (v > 0 ? (input.buffer = v) : delete input.buffer)), { speed: 0.01, decimals: 2, min: 0, suffix: ' s' }), {
          title: t('How long a press waits for a transition that can use it, in every runtime. 0: it counts for one update only.'),
        }),
      ),
    );
  }
  if (input.type === 'number') {
    rows.push(
      fieldRow(
        t('Range'),
        h(
          'span',
          { class: 'sm-pair' },
          checkbox('', input.min !== undefined, (on) => edit(app, () => (on ? ((input.min = 0), (input.max = 1)) : (delete input.min, delete input.max)))),
          input.min !== undefined ? optionalNumber(input.min, (v) => edit(app, () => (input.min = v))) : null,
          input.max !== undefined ? optionalNumber(input.max, (v) => edit(app, () => (input.max = v))) : null,
        ),
      ),
    );
  }
  if (input.type === 'enum') {
    rows.push(
      fieldRow(
        t('Values'),
        nameField((input.values ?? []).join(', '), (v) => {
          const values = [...new Set(v.split(',').map((s) => s.trim()).filter(Boolean))];
          if (!values.length) return false;
          edit(app, () => {
            input.values = values;
            if (!values.includes(input.default)) delete input.default;
          });
        }),
      ),
    );
  }
  rows.push(fieldRow(t('Description'), nameField(input.description ?? '', (v) => edit(app, () => (v.trim() ? (input.description = v.trim()) : delete input.description)), { placeholder: t('What the game uses it for') })));
  return section(
    t('Input'),
    fields(...rows),
    { actions: iconButton('trash-2', { size: 'sm', title: t('Delete input'), onclick: () => removeSelection(app, m, null, { kind: 'input', name: input.name }) }) },
  );
}

/** Speed, loop and the state's own fields by type. */
function stateProps(app, m, layer, state) {
  const anims = animationOptions(app.doc);
  const numbers = inputsOf(m, 'number').map((i) => [i.name, i.name]);
  const none = ['', t('None')];
  const rows = [
    fieldRow(
      t('Name'),
      nameField(state.name, (v) => {
        if (!edit(app, () => renameState(layer, state, v))) return false;
        setSel({ kind: 'state', name: state.name });
      }),
    ),
    fieldRow(
      t('Type'),
      select(
        ['animation', 'blend1d', 'blend2d', 'direct', 'empty'].map((v) => [v, typeLabel(v)]),
        state.type,
        (type) => edit(app, () => setStateType(app, m, state, type)),
      ),
    ),
  ];
  if (state.type === 'animation') {
    rows.push(fieldRow(t('Animation'), select(anims, state.animation, (a) => edit(app, () => (state.animation = a)), { placeholder: t('Pick an animation') })));
  }
  if (state.type === 'blend1d') {
    rows.push(fieldRow(t('Input'), select(numbers, state.input, (v) => edit(app, () => (state.input = v)), { placeholder: t('A number input') })));
  }
  if (state.type === 'blend2d') {
    const vectors = inputsOf(m, 'vector2').map((i) => [i.name, i.name]);
    rows.push(
      fieldRow(t('Input'), select(vectors, state.input, (v) => edit(app, () => (state.input = v)), { placeholder: t('A 2D input') })),
      fieldRow(
        t('Mode'),
        select(
          [
            ['freeform', t('Freeform')],
            ['directional', t('Directional')],
          ],
          state.mode ?? 'freeform',
          (v) => edit(app, () => (v === 'freeform' ? delete state.mode : (state.mode = v))),
        ),
      ),
      fieldRow('', hint(state.mode === 'directional' ? t('By angle: a point at 0, 0 is standing still.') : t('Blends the nearest points.'))),
    );
  }
  if (BLENDS.includes(state.type)) {
    const fallback = state.type === 'direct' ? 'none' : 'normalized';
    rows.push(
      fieldRow(
        t('Sync'),
        select(
          [
            ['normalized', t('Same phase')],
            ['markers', t('By markers')],
            ['none', t('Own times')],
          ],
          state.sync ?? fallback,
          (v) => edit(app, () => (v === fallback ? delete state.sync : (state.sync = v))),
        ),
      ),
    );
  }
  if (state.type !== 'empty') {
    rows.push(
      fieldRow(t('Speed'), optionalNumber(state.speed ?? 1, (v) => edit(app, () => (v === 1 ? delete state.speed : (state.speed = v))), { fallback: 1 })),
      fieldRow(t('Speed input'), select([none, ...numbers], state.speedInput ?? '', (v) => edit(app, () => (v ? (state.speedInput = v) : delete state.speedInput)))),
      fieldRow('', checkbox(t('Loop'), state.loop !== false, (on) => edit(app, () => (on ? delete state.loop : (state.loop = false))))),
    );
  }
  if (layer.groups?.length) {
    rows.push(
      fieldRow(
        t('Group'),
        select([none, ...layer.groups.map((g) => [g.name, g.name])], state.group ?? '', (v) => edit(app, () => setGroup(layer, state, v || null))),
      ),
    );
  }
  rows.push(
    fieldRow(
      '',
      layer.entry === state.name
        ? h('span', { class: 'sm-dim' }, t('The layer starts here'))
        : button(t('Set as entry'), { size: 'sm', onclick: () => edit(app, () => setEntry(layer, state)) }),
    ),
  );
  const out = [
    section(t('State'), [fields(...rows), state.type === 'blend2d' ? blendPad(app, m, state) : null, BLENDS.includes(state.type) ? pointsList(app, m, state) : null], {
      actions: iconButton('trash-2', { size: 'sm', title: t('Delete state'), disabled: layer.states.length <= 1, onclick: () => removeSelection(app, m, layer, ui.sel) }),
    }),
    transitionsOut(app, layer, state.name),
    actionsSection(app, m, state, true),
  ];
  return out;
}

/** Changes a state's type, keeping what still applies. */
function setStateType(app, m, state, type) {
  if (state.type === type) return;
  const first = state.animation ?? state.points?.[0]?.animation ?? app.doc.animations[0]?.name;
  for (const key of ['animation', 'input', 'points', 'sync', 'mode']) delete state[key];
  state.type = type;
  if (type === 'animation') state.animation = first;
  if (type === 'blend1d') {
    const n = inputsOf(m, 'number')[0];
    if (n) state.input = n.name;
    state.points = first ? [{ animation: first, at: 0 }] : [];
  }
  if (type === 'blend2d') {
    const v = inputsOf(m, 'vector2')[0];
    if (v) state.input = v.name;
    state.points = first ? [{ animation: first, at: [0, 0] }] : [];
  }
  if (type === 'direct') state.points = [];
}

const BLENDS = ['blend1d', 'blend2d', 'direct'];

function pointsList(app, m, state) {
  const anims = animationOptions(app.doc);
  const numbers = inputsOf(m, 'number').map((i) => [i.name, i.name]);
  const rows = (state.points ?? []).map((p, i) =>
    h(
      'div',
      { class: 'sm-point' },
      select(anims, p.animation, (a) => edit(app, () => (p.animation = a)), { placeholder: t('Animation') }),
      state.type === 'blend1d'
        ? dragValue(p.at ?? 0, (v) => edit(app, () => (p.at = v)), { decimals: 2, speed: 0.01 })
        : state.type === 'blend2d'
          ? h(
              'span',
              { class: 'sm-pair' },
              dragValue(p.at?.[0] ?? 0, (v) => edit(app, () => (p.at = [v, p.at?.[1] ?? 0])), { decimals: 2, speed: 0.01 }),
              dragValue(p.at?.[1] ?? 0, (v) => edit(app, () => (p.at = [p.at?.[0] ?? 0, v])), { decimals: 2, speed: 0.01 }),
            )
          : select(numbers, p.input, (v) => edit(app, () => (p.input = v)), { placeholder: t('Input') }),
      iconButton('x', { size: 'sm', title: t('Remove'), onclick: () => edit(app, () => state.points.splice(i, 1)) }),
    ),
  );
  const add = button(t('Add animation'), {
    size: 'sm',
    kind: 'ghost',
    icon: 'plus',
    onclick: () =>
      edit(app, () => {
        const last = state.points.at(-1);
        const animation = app.doc.animations[0]?.name;
        if (state.type === 'blend1d') state.points.push({ animation, at: last ? (last.at ?? 0) + 1 : 0 });
        else if (state.type === 'blend2d') state.points.push({ animation, at: nextPoint(state.points) });
        else state.points.push({ animation, input: inputsOf(m, 'number')[0]?.name });
      }),
  });
  const head = state.type === 'direct' ? t('Animations, by input') : state.type === 'blend2d' ? t('Animations, by position (x, y)') : t('Animations, by input value');
  return h('div', { class: 'sm-points' }, h('div', { class: 'sm-subhead' }, head), rows, add);
}

/**
 * The pad of a blend2d state: points to drag, and a probe that shows the weights (the preview's input
 * while it runs this machine, so dragging it steers the character).
 */
function blendPad(app, m, state) {
  const key = `${m.name}\u0000${state.name}`;
  const running = () => preview.on && preview.machine === m.name && state.input;
  const view = new BlendPad({
    onMove: (i, at) => edit(app, () => (state.points[i].at = at)),
    onProbe: (at) => {
      probes.set(key, at);
      if (running()) preview.set(state.input, at);
    },
  });
  view.set(state.points ?? [], state.mode);
  view.probe = (running() && preview.get(state.input)) || probes.get(key) || [0, 0];
  pad = { view, state, running };
  requestAnimationFrame(() => view.draw());
  return h('div', { class: 'sm-pad-wrap', title: t('Drag a point to move it. Drag anywhere else to see the weights there. While previewing, this sets the input.') }, view.el);
}

/** Where a new 2D point goes: the first free spot of 0, 0 and the four directions around it. */
function nextPoint(points) {
  const spots = [
    [0, 0],
    [0, 1],
    [1, 0],
    [0, -1],
    [-1, 0],
  ];
  const taken = (p) => points.some((q) => q.at?.[0] === p[0] && q.at?.[1] === p[1]);
  return (spots.find((p) => !taken(p)) ?? [points.length, 0]).slice();
}

function transitionsOut(app, layer, from) {
  const list = transitionsFrom(layer, from);
  if (!list.length) return null;
  return section(
    t('Transitions out'),
    list.map((tr, k) =>
      h(
        'div',
        { class: 'sm-trow', onclick: () => selectItem({ kind: 'transition', index: layer.transitions.indexOf(tr) }) },
        h('span', { class: 'sm-trow-prio' }, String(k + 1)),
        h('span', { class: 'sm-trow-to' }, '→ ', tr.to),
        h('span', { class: 'sm-dim sm-trow-cond' }, arrowText(tr, layer) || t('always')),
      ),
    ),
    { id: 'sm-out' },
  );
}

function conditionRow(app, m, tr, c, i) {
  const input = m.inputs?.find((x) => x.name === c.input);
  const parts = [
    select(
      (m.inputs ?? []).map((x) => [x.name, x.name]),
      c.input,
      (name) => edit(app, () => (tr.conditions[i] = conditionFor(m.inputs.find((x) => x.name === name)))),
      { placeholder: t('Input') },
    ),
  ];
  if (input?.type === 'bool') {
    parts.push(select([[true, t('is true')], [false, t('is false')]], c.value !== false, (v) => edit(app, () => (v ? delete c.value : (c.value = false)))));
  } else if (input?.type === 'number' || input?.type === 'vector2') {
    if (input.type === 'vector2') parts.push(select([['x', 'x'], ['y', 'y'], ['length', t('length')]], c.component ?? 'length', (v) => edit(app, () => (c.component = v))));
    parts.push(
      select(OPS.map((o) => [o, o]), c.op ?? '>', (v) => edit(app, () => (c.op = v))),
      dragValue(c.value ?? 0, (v) => edit(app, () => (c.value = v)), { decimals: 2, speed: 0.01 }),
    );
  } else if (input?.type === 'enum') {
    parts.push(
      select([['==', '=='], ['!=', '!=']], c.op ?? '==', (v) => edit(app, () => (c.op = v))),
      select((input.values ?? []).map((v) => [v, v]), c.value, (v) => edit(app, () => (c.value = v))),
    );
  } else if (input?.type === 'trigger') {
    parts.push(h('span', { class: 'sm-dim' }, t('is fired')));
  }
  parts.push(iconButton('x', { size: 'sm', title: t('Remove'), onclick: () => edit(app, () => tr.conditions.splice(i, 1)) }));
  return h('div', { class: 'sm-cond' }, parts);
}

function transitionProps(app, m, layer, tr) {
  const names = [...layer.states.map((s) => s.name), ...(layer.groups ?? []).map((g) => g.name)];
  const fromOptions = [[ANY, t('Any state')], ...names.map((n) => [n, n])];
  const siblings = transitionsFrom(layer, tr.from);
  const conds = (tr.conditions ?? []).map((c, i) => conditionRow(app, m, tr, c, i));
  const addCond = button(t('Add condition'), {
    size: 'sm',
    kind: 'ghost',
    icon: 'plus',
    disabled: !m.inputs?.length,
    title: m.inputs?.length ? undefined : t('Add an input first'),
    onclick: (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      popupMenu(
        r.left,
        r.bottom + 2,
        m.inputs.map((input) => ({ label: input.name, action: () => edit(app, () => (tr.conditions ??= []).push(conditionFor(input))) })),
      );
    },
  });
  const hasExit = tr.exitTime !== undefined;
  const rows = [
    fieldRow(t('From'), select(fromOptions, tr.from, (v) => edit(app, () => (tr.from = v)))),
    fieldRow(t('To'), select(names.map((n) => [n, n]), tr.to, (v) => edit(app, () => (tr.to = v)))),
    fieldRow(
      t('Exit time'),
      h(
        'span',
        { class: 'sm-pair' },
        checkbox('', hasExit, (on) => edit(app, () => (on ? (tr.exitTime = 1) : delete tr.exitTime)), { title: t('Wait until the state has played this far (1 = its end)') }),
        hasExit ? optionalNumber(tr.exitTime, (v) => edit(app, () => (tr.exitTime = Math.max(0, v))), { min: 0 }) : null,
      ),
    ),
    fieldRow(
      t('Time window'),
      h(
        'span',
        { class: 'sm-pair' },
        checkbox('', !!tr.window, (on) => edit(app, () => (on ? (tr.window = [0.4, 0.7]) : delete tr.window)), {
          title: t('Only while the state is between these points (0 = its start, 1 = its end), such as an attack that can be cancelled into a dash'),
        }),
        tr.window ? optionalNumber(tr.window[0], (v) => edit(app, () => (tr.window = [Math.min(Math.max(0, v), tr.window[1] - 0.01), tr.window[1]])), { min: 0, max: 1 }) : null,
        tr.window ? optionalNumber(tr.window[1], (v) => edit(app, () => (tr.window = [tr.window[0], Math.max(Math.min(1, v), tr.window[0] + 0.01)])), { min: 0, max: 1 }) : null,
      ),
    ),
    fieldRow(
      t('Random'),
      h(
        'span',
        { class: 'sm-pair' },
        checkbox('', tr.weight > 0, (on) => edit(app, () => (on ? (tr.weight = 1) : (delete tr.weight, delete tr.repeat))), {
          title: t('Pick at random among the transitions from the same place that have this on and can fire. A higher weight is picked more often'),
        }),
        tr.weight > 0 ? optionalNumber(tr.weight, (v) => edit(app, () => (tr.weight = Math.max(0.01, v))), { min: 0.01 }) : null,
        tr.weight > 0 ? h('span', { class: 'sm-dim', title: t('How often it is picked when every transition with the same conditions can fire') }, t('{percent}% chance', { percent: Math.round(pickChance(layer, tr) * 100) })) : null,
      ),
    ),
    tr.weight > 0 ? fieldRow('', checkbox(t('Can be picked twice in a row'), tr.repeat !== false, (on) => edit(app, () => (on ? delete tr.repeat : (tr.repeat = false))))) : null,
    fieldRow(
      t('Duration'),
      h(
        'span',
        { class: 'sm-pair' },
        optionalNumber(tr.duration ?? 0, (v) => edit(app, () => (tr.duration = Math.max(0, v))), { min: 0 }),
        select([['seconds', t('seconds')], ['normalized', t('of the state')]], tr.durationUnit ?? 'seconds', (v) => edit(app, () => (v === 'seconds' ? delete tr.durationUnit : (tr.durationUnit = v)))),
      ),
    ),
    fieldRow(t('Start at'), optionalNumber(tr.offset ?? 0, (v) => edit(app, () => (v ? (tr.offset = v) : delete tr.offset)))),
    fieldRow(
      '',
      checkbox(t('Match markers'), !!tr.syncMarkers, (on) => edit(app, () => (on ? (tr.syncMarkers = true) : delete tr.syncMarkers)), {
        title: t('Start the target at the same point between timeline markers as the source, so footfalls line up'),
      }),
    ),
    fieldRow(
      t('Curve'),
      select([['linear', t('Linear')], ['smooth', t('Smooth')]], typeof tr.curve === 'string' ? tr.curve : 'linear', (v) => edit(app, () => (v === 'linear' ? delete tr.curve : (tr.curve = v)))),
    ),
    fieldRow(
      t('Blend'),
      select([['crossfade', t('Crossfade')], ['inertialize', t('Inertialize')]], tr.mode ?? 'crossfade', (v) => edit(app, () => (v === 'crossfade' ? delete tr.mode : (tr.mode = v)))),
    ),
    fieldRow(
      t('Interrupted by'),
      select(
        [
          ['none', t('Nothing')],
          ['source', t('Transitions of the source')],
          ['target', t('Transitions of the target')],
          ['sourceThenTarget', t('Source, then target')],
          ['targetThenSource', t('Target, then source')],
        ],
        tr.interrupt ?? 'none',
        (v) => edit(app, () => (v === 'none' ? delete tr.interrupt : (tr.interrupt = v))),
      ),
    ),
  ];
  if (tr.interrupt && tr.interrupt !== 'none' && tr.interrupt !== 'target') {
    rows.push(fieldRow('', checkbox(t('Only earlier transitions interrupt'), tr.orderedInterruption !== false, (on) => edit(app, () => (on ? delete tr.orderedInterruption : (tr.orderedInterruption = false))))));
  }
  if (tr.from === ANY || layer.groups?.some((g) => g.name === tr.from)) {
    rows.push(fieldRow('', checkbox(t('Can restart the state it goes to'), !!tr.self, (on) => edit(app, () => (on ? (tr.self = true) : delete tr.self)))));
  }
  const k = siblings.indexOf(tr);
  rows.push(
    fieldRow(
      t('Priority'),
      h(
        'span',
        { class: 'sm-pair' },
        h('span', { class: 'sm-dim' }, t('{n} of {count}', { n: k + 1, count: siblings.length })),
        iconButton('chevron-up', { size: 'sm', title: t('Higher priority'), disabled: k <= 0, onclick: () => edit(app, () => moveTransition(layer, tr, -1)) && void (setSel({ kind: 'transition', index: layer.transitions.indexOf(tr) })) }),
        iconButton('chevron-down', { size: 'sm', title: t('Lower priority'), disabled: k >= siblings.length - 1, onclick: () => edit(app, () => moveTransition(layer, tr, 1)) && void (setSel({ kind: 'transition', index: layer.transitions.indexOf(tr) })) }),
      ),
    ),
  );
  const warn = !tr.conditions?.length && tr.exitTime === undefined && !(tr.window?.[0] > 0) ? hint(t('No condition and no exit time: it fires at once.'), { tone: 'warning' }) : null;
  return [
    // Which transition, and its delete; the conditions come first (what is edited most).
    h(
      'div',
      { class: 'sm-props-title' },
      uiIcon('arrow-right', 'sm'),
      h('span', null, `${tr.from === ANY ? t('Any state') : tr.from} → ${tr.to}`),
      iconButton('trash-2', { size: 'sm', title: t('Delete transition'), onclick: () => removeSelection(app, m, layer, ui.sel) }),
    ),
    section(t('Conditions'), [conds.length ? conds : hint(t('All must hold. Several transitions between the same states act as “or”.')), addCond, warn]),
    section(t('Transition'), fields(...rows)),
    actionsSection(app, m, tr, false),
  ];
}

/** Actions of a state (on enter / exit) or a transition (when it starts). */
function actionsSection(app, m, owner, isState) {
  const actions = owner.actions ?? [];
  const settable = inputsOf(m).filter((i) => i.type !== 'trigger');
  const triggers = inputsOf(m, 'trigger');
  const events = app.doc.events ?? [];
  const rows = actions.map((a, i) => {
    const parts = [];
    if (isState) parts.push(select([['enter', t('On enter')], ['exit', t('On exit')]], a.on ?? 'enter', (v) => edit(app, () => (a.on = v))));
    parts.push(
      select(
        [['setInput', t('Set')], ['fire', t('Fire')], ['event', t('Event')]],
        a.type,
        (type) =>
          edit(app, () => {
            for (const key of ['input', 'value', 'name', 'int', 'float', 'string']) delete a[key];
            a.type = type;
            if (type === 'setInput' && settable[0]) Object.assign(a, { input: settable[0].name, value: settable[0].default ?? defaultFor(settable[0]) });
            if (type === 'fire' && triggers[0]) a.input = triggers[0].name;
            if (type === 'event' && events[0]) a.name = events[0].name;
          }),
      ),
    );
    if (a.type === 'event') parts.push(select(events.map((e) => [e.name, e.name]), a.name, (v) => edit(app, () => (a.name = v)), { placeholder: t('Event') }));
    else if (a.type === 'fire') parts.push(select(triggers.map((x) => [x.name, x.name]), a.input, (v) => edit(app, () => (a.input = v)), { placeholder: t('Trigger') }));
    else {
      parts.push(
        select(settable.map((x) => [x.name, x.name]), a.input, (v) => edit(app, () => Object.assign(a, { input: v, value: defaultFor(settable.find((x) => x.name === v)) })), { placeholder: t('Input') }),
      );
      const input = settable.find((x) => x.name === a.input);
      if (input) parts.push(actionValue(app, input, a));
    }
    parts.push(iconButton('x', { size: 'sm', title: t('Remove'), onclick: () => edit(app, () => owner.actions.splice(i, 1)) }));
    return h('div', { class: 'sm-cond' }, parts);
  });
  const add = button(t('Add action'), {
    size: 'sm',
    kind: 'ghost',
    icon: 'plus',
    onclick: () =>
      edit(app, () => {
        const a = isState ? { on: 'enter' } : {};
        if (settable[0]) Object.assign(a, { type: 'setInput', input: settable[0].name, value: settable[0].default ?? defaultFor(settable[0]) });
        else if (triggers[0]) Object.assign(a, { type: 'fire', input: triggers[0].name });
        else Object.assign(a, { type: 'event', name: events[0]?.name ?? '' });
        (owner.actions ??= []).push(a);
      }),
  });
  return section(t('Actions'), [rows.length ? rows : null, add], { id: 'sm-actions', open: actions.length > 0 });
}

const defaultFor = (input) => (input?.type === 'bool' ? true : input?.type === 'enum' ? input.values?.[0] : input?.type === 'vector2' ? [0, 0] : 0);

function actionValue(app, input, a) {
  if (input.type === 'bool') return select([[true, t('true')], [false, t('false')]], a.value === true, (v) => edit(app, () => (a.value = v)));
  if (input.type === 'enum') return select((input.values ?? []).map((v) => [v, v]), a.value, (v) => edit(app, () => (a.value = v)));
  if (input.type === 'vector2') {
    const v = Array.isArray(a.value) ? a.value : [0, 0];
    return h('span', { class: 'sm-pair' }, dragValue(v[0], (x) => edit(app, () => (a.value = [x, v[1]]))), dragValue(v[1], (y) => edit(app, () => (a.value = [v[0], y]))));
  }
  return dragValue(typeof a.value === 'number' ? a.value : 0, (v) => edit(app, () => (a.value = v)), { decimals: 2, speed: 0.01 });
}

function groupProps(app, m, layer, group) {
  const names = layer.states.filter((s) => s.group === group.name).map((s) => s.name);
  const nested = (layer.groups ?? []).filter((g) => g.parent === group.name).map((g) => g.name);
  return [
    section(
      t('Group'),
      fields(
        fieldRow(
          t('Name'),
          nameField(group.name, (v) => {
            if (!edit(app, () => renameGroup(layer, group, v))) return false;
            setSel({ kind: 'group', name: group.name });
          }),
        ),
        fieldRow(t('Entry'), select([...names, ...nested].map((n) => [n, n]), group.entry, (v) => edit(app, () => (group.entry = v)))),
      ),
      { actions: iconButton('trash-2', { size: 'sm', title: t('Ungroup'), onclick: () => removeSelection(app, m, layer, ui.sel) }) },
    ),
    hint(t('A transition to the group goes to its entry. A transition from it can fire from any state inside it.')),
    transitionsOut(app, layer, group.name),
  ];
}

/** Moves a layer earlier (-1) or later (1), keeping it selected. */
function moveLayerBy(app, m, layer, by) {
  edit(app, () => moveLayer(m, layer, by));
  ui.layer = m.layers.indexOf(layer);
  setSel({ kind: 'layer' });
}

function layerProps(app, m, layer) {
  const numbers = inputsOf(m, 'number').map((i) => [i.name, i.name]);
  return [
    section(
      t('Layer'),
      fields(
        fieldRow(t('Name'), nameField(layer.name, (v) => edit(app, () => renameLayer(m, layer, v)))),
        fieldRow(
          t('Mode'),
          select([['override', t('Override')], ['additive', t('Additive')]], layer.mode ?? 'override', (v) => edit(app, () => (v === 'override' ? delete layer.mode : (layer.mode = v)))),
        ),
        fieldRow(t('Weight'), dragValue(layer.weight ?? 1, (v) => edit(app, () => (v === 1 ? delete layer.weight : (layer.weight = v))), { decimals: 2, speed: 0.01, min: 0, max: 1 })),
        fieldRow(t('Weight input'), select([['', t('None')], ...numbers], layer.weightInput ?? '', (v) => edit(app, () => (v ? (layer.weightInput = v) : delete layer.weightInput)))),
        fieldRow(
          t('Order'),
          h(
            'span',
            { class: 'sm-pair' },
            iconButton('chevron-up', { size: 'sm', title: t('Apply earlier'), disabled: m.layers.indexOf(layer) === 0, onclick: () => moveLayerBy(app, m, layer, -1) }),
            iconButton('chevron-down', { size: 'sm', title: t('Apply later'), disabled: m.layers.indexOf(layer) >= m.layers.length - 1, onclick: () => moveLayerBy(app, m, layer, 1) }),
          ),
        ),
      ),
      {
        actions: iconButton('trash-2', {
          size: 'sm',
          title: t('Delete layer'),
          disabled: m.layers.length <= 1,
          onclick: () => {
            const i = m.layers.indexOf(layer);
            edit(app, () => removeLayer(m, layer));
            ui.layer = Math.max(0, i - 1);
            setSel({ kind: 'layer' });
          },
        }),
      },
    ),
    maskSection(app, layer),
    section(
      t('State machine'),
      fields(
        fieldRow(
          t('Name'),
          nameField(m.name, (v) => {
            if (!edit(app, () => renameMachine(app.doc, m, v))) return false;
            ui.machine = m.name;
            setSel({ kind: 'layer' });
            if (preview.on) preview.machine = m.name;
          }),
        ),
      ),
      {
        actions: iconButton('trash-2', {
          size: 'sm',
          title: t('Delete state machine'),
          onclick: () => {
            if (!window.confirm(t('Delete the state machine “{name}”?', { name: m.name }))) return;
            if (preview.machine === m.name) preview.stop();
            setSel(null);
            edit(app, () => removeMachine(app.doc, m));
            ui.machine = null;
          },
        }),
      },
    ),
    hint(t('Select a state or a transition to edit it. Drag from the dot on a state’s right edge to another state to connect them.')),
  ];
}

/**
 * The layer's mask: off (the whole skeleton), or a default weight plus bones and slots with their
 * own. Bones are added from the viewport selection or a list, optionally with their children.
 */
function maskSection(app, layer) {
  const mask = layer.mask;
  const toggle = checkbox(t('Only some bones'), !!mask, (on) => edit(app, () => setMask(layer, on)), { title: t('A mask limits the layer to the bones and slots listed') });
  if (!mask) return section(t('Mask'), [fields(fieldRow('', toggle)), hint(t('The layer affects the whole skeleton.'))]);
  const doc = app.doc;
  const entries = (kind) =>
    Object.entries(mask[kind] ?? {}).map(([name, w]) =>
      h(
        'div',
        { class: 'sm-point' },
        h('span', { class: 'sm-mask-name' }, uiIcon(kind === 'bones' ? 'bone' : 'layers', 12), name),
        dragValue(w, (v) => edit(app, () => setMaskWeight(layer, kind, name, v)), { decimals: 2, speed: 0.01, min: 0, max: 1 }),
        iconButton('x', { size: 'sm', title: t('Remove'), onclick: () => edit(app, () => setMaskWeight(layer, kind, name, null)) }),
      ),
    );
  const pick = (kind, names) => (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const free = names.filter((n) => !(n in (mask[kind] ?? {})));
    const items = free.length ? free.map((name) => ({ label: name, action: () => edit(app, () => setMaskWeight(layer, kind, name, 1)) })) : [{ label: t('All added'), disabled: true, action: () => {} }];
    if (kind === 'bones' && free.length) {
      items.unshift(
        submenuItem(t('With children'), () => free.map((name) => ({ label: name, action: () => edit(app, () => addMaskBones(layer, doc, [name], { children: true })) }))),
      );
    }
    popupMenu(r.left, r.bottom + 2, items);
  };
  const children = !!ui.maskChildren;
  return section(t('Mask'), [
    fields(
      fieldRow('', toggle),
      fieldRow(t('Others'), dragValue(mask.default ?? 1, (v) => edit(app, () => (mask.default = Math.min(1, Math.max(0, v)))), { decimals: 2, speed: 0.01, min: 0, max: 1 })),
    ),
    h('div', { class: 'sm-subhead' }, t('Bones')),
    entries('bones'),
    h(
      'div',
      { class: 'sm-pair' },
      button(t('Add bone'), { size: 'sm', kind: 'ghost', icon: 'plus', onclick: pick('bones', doc.bones.map((b) => b.name)) }),
      pickButton(app, tn('Click a bone to add it to the mask'), (bone) => edit(app, () => addMaskBones(layer, doc, [doc.bones[bone].name], { children }))),
      checkbox(t('With children'), children, (on) => {
        ui.maskChildren = on;
        refresh();
      }),
    ),
    h('div', { class: 'sm-subhead' }, t('Slots')),
    entries('slots'),
    button(t('Add slot'), { size: 'sm', kind: 'ghost', icon: 'plus', onclick: pick('slots', doc.slots.map((sl) => sl.name)) }),
  ]);
}

/**
 * Problems the runtimes refuse (they block export), then lint: what they accept but is likely a
 * mistake. A lint finding selects what it is about.
 */
function problemReport(app, m) {
  const all = formatProblems(validateStateMachines(app.doc.stateMachines, app.doc));
  const mine = all.filter((p) => p.startsWith(`${m.name} ›`) || p.startsWith(`${m.name}:`));
  const other = all.filter((p) => !mine.includes(p) && !app.doc.stateMachines.machines.some((x) => x !== m && (p.startsWith(`${x.name} ›`) || p.startsWith(`${x.name}:`))));
  const list = [...mine, ...other];
  const findings = lintStateMachines(app.doc.stateMachines, app.doc).filter((f) => f.machine === m.name);
  const warnings = findings.filter((f) => f.severity === 'warning').length;
  const notes = findings.length - warnings;
  const title = list.length
    ? t('Problems ({count})', { count: list.length + warnings })
    : warnings
      ? t('Warnings ({count})', { count: warnings })
      : notes
        ? t('Notes ({count})', { count: notes })
        : t('Ready to export');
  return { list, findings, warnings, notes, title, icon: list.length ? 'octagon-x' : warnings ? 'triangle-alert' : notes ? 'info' : 'check' };
}

function problemsSection(app, m, report) {
  const { list, findings } = report;
  const lintRow = (f) =>
    h(
      'button',
      {
        type: 'button',
        class: `sm-problem sm-lint sm-lint-${f.severity}`,
        title: f.path,
        onclick: () => {
          const li = m.layers.findIndex((l) => l.name === f.layer);
          if (li >= 0) ui.layer = li;
          const tg = f.target;
          ui.problemsOpen = false;
          selectItem(tg.kind === 'layer' ? null : tg.kind === 'transition' ? { kind: 'transition', index: tg.index } : { kind: tg.kind, name: tg.name });
          if (tg.kind === 'state' || tg.kind === 'transition') graph.reveal?.(ui.sel);
        },
      },
      uiIcon(f.severity === 'info' ? 'info' : 'triangle-alert', 'sm'),
      h('span', null, f.layer && m.layers.length > 1 ? `${f.layer}: ` : '', t(LINT_TEXT[f.code], f.params)),
    );
  const body = [];
  if (list.length) body.push(...list.map((p) => h('div', { class: 'sm-problem sm-error' }, uiIcon('octagon-x', 'sm'), h('span', null, p))));
  else body.push(h('div', { class: 'sm-dim sm-ok' }, uiIcon('check', 'sm'), findings.length ? t('Ready to export. Worth a look:') : t('Ready to export')));
  body.push(...findings.filter((f) => f.severity === 'warning').map(lintRow), ...findings.filter((f) => f.severity === 'info').map(lintRow));
  return [h('div', { class: 'sm-pop-title' }, report.title), ...body];
}

/** What the graph marks for lint findings on `layer`. */
function graphLint(findings, layer) {
  const states = new Map();
  const dead = new Set();
  for (const f of findings) {
    if (f.layer !== layer.name) continue;
    if (f.target.kind === 'state') states.set(f.target.name, f.code === 'unreachable' ? 'unreachable' : f.severity);
    if (f.code === 'contradiction' || f.code === 'shadowed') dead.add(f.target.index);
  }
  return { states, dead };
}

/** Shows the moment after update `frame` of the recorded session (the preview pauses there). */
function seek(frame) {
  if (!preview.on) return;
  preview.seek(frame);
  // The panel shows the inputs as they were then, and the buttons for looking back.
  refresh();
}

function inputValues(m) {
  return (m?.inputs ?? []).map((i) => JSON.stringify(preview.get(i.name))).join('|');
}

async function saveSession(app) {
  const name = `${preview.machine}.session.json`;
  const target = await app.guard(() => platform.pickSaveTarget(name, t('State machine session'), 'json', { single: true }));
  if (!target) return;
  try {
    await target.fs.writeText(target.path, `${JSON.stringify(preview.session())}\n`);
    await target.fs.finish();
    app.setStatus(t('Session saved: {count} updates', { count: preview.frames }));
  } catch (e) {
    app.setStatus(t('Saving the session failed: {error}', { error: e?.message ?? String(e) }));
  }
}

async function loadSession(app) {
  const [file] = (await app.guard(() => platform.pickImportFiles(t('State machine session'), ['json'], false))) ?? [];
  if (!file || !preview.on) return;
  let session;
  try {
    session = JSON.parse(new TextDecoder().decode(file.bytes));
  } catch {
    session = null;
  }
  if (session?.machine && session.machine !== preview.machine) {
    app.setStatus(t("This session is for state machine '{name}'", { name: session.machine }));
    return;
  }
  const r = preview.load(session);
  if (!r.ok) app.setStatus(t('Not a session this editor can read: {error}', { error: r.error }));
  else if (r.failed) app.setStatus(t('Session loaded, but {count} of its inputs or states are no longer in the machine', { count: r.failed }));
  else app.setStatus(t('Session loaded: {count} updates', { count: preview.frames }));
  refresh();
}

/** The debugger bar: transport, where the session is, what each layer does, and the log. */
function previewBar(app, m) {
  const on = preview.on && preview.machine === m.name;
  if (!on) {
    live = null;
    return [];
  }
  const status = h('span', { class: 'sm-live' });
  const log = h('div', { class: 'sm-log' });
  live = { status, log, logCount: -1, values: '', cursor: h('span', { class: 'sm-dim sm-cursor' }) };
  logEl.replaceChildren(h('div', { class: 'sm-pop-title' }, t('Log')), log);
  updateLive();
  const back = preview.cursor !== null;
  const items = [
    iconButton(preview.paused ? 'play' : 'pause', {
      size: 'sm',
      title: preview.paused ? (back ? t('Resume from here (drops what came after)') : t('Resume')) : t('Pause'),
      onclick: () => {
        if (preview.paused) preview.goLive();
        preview.paused = !preview.paused;
        refresh();
      },
    }),
    iconButton('step-back', { size: 'sm', title: t('Previous update'), disabled: !preview.frames || preview.cursor === 0, onclick: () => seek((preview.cursor ?? preview.frames) - 1) }),
    iconButton('step-forward', { size: 'sm', title: t('Next update'), disabled: !back || preview.cursor >= preview.frames, onclick: () => seek(preview.cursor + 1) }),
    iconButton('skip-forward', { size: 'sm', title: t('Go to the end'), disabled: !back, onclick: () => seek(preview.frames) }),
    iconButton('rotate-ccw', {
      size: 'sm',
      title: t('Restart (a new session)'),
      onclick: () => {
        preview.restart();
        refresh();
      },
    }),
    select(
      [[0.25, '¼×'], [0.5, '½×'], [1, '1×'], [2, '2×']],
      preview.speed,
      (v) => {
        preview.speed = v;
      },
    ),
    h('span', { class: 'sm-sep' }),
    live.cursor,
    preview.error
      ? h('span', { class: 'sm-problem sm-error sm-bar-text' }, uiIcon('triangle-alert', 'sm'), h('span', null, t('Not running: {problem}', { problem: preview.error[0] })))
      : back
        ? h('span', { class: 'sm-bar-text sm-dim' }, t('Looking back: set an input or resume to go on from here.'))
        : status,
    h('span', { class: 'sm-grow' }),
    iconButton('scroll-text', {
      size: 'sm',
      title: t('Log'),
      active: ui.logOpen,
      onclick: () => {
        ui.logOpen = !ui.logOpen;
        refresh();
      },
    }),
    iconButton('save', { size: 'sm', title: t('Save session…'), disabled: !preview.frames, onclick: () => saveSession(app) }),
    iconButton('folder-open', { size: 'sm', title: t('Load session…'), onclick: () => loadSession(app) }),
  ];
  return items;
}

/** Updates the preview's status and log in place (every frame while it runs). */
function updateLive() {
  if (!live) return;
  const layers = preview.layers();
  const text = layers
    .map((l) => {
      const tr = l.transition;
      const what = tr ? `${tr.from} → ${tr.to} ${Math.round(tr.progress * 100)}%` : l.state;
      return `${l.name}: ${what}${l.weight < 1 ? ` (${Math.round(l.weight * 100)}%)` : ''}`;
    })
    .join('  ·  ');
  if (live.status.textContent !== text) live.status.textContent = text;
  const at = preview.cursor ?? preview.frames;
  live.cursor.title = preview.frames ? t('update {n} of {count}', { n: at, count: preview.frames }) : '';
  const cursor = preview.frames
    ? `${preview.timeAt(at).toFixed(2)} s${preview.full ? ` · ${t('recording full')}` : ''}`
    : '';
  if (live.cursor.textContent !== cursor) live.cursor.textContent = cursor;
  // Looking back, the log ends at the moment shown.
  const logKey = `${preview.logCount}|${preview.cursor}`;
  if (live.logCount !== logKey) {
    live.logCount = logKey;
    live.log.replaceChildren(
      ...preview.log
        .filter((e) => preview.cursor === null || e.time <= preview.time + 1e-9)
        .slice(-14)
        .reverse()
        .map((e) => h('div', { class: `sm-log-${e.kind}` }, h('span', { class: 'sm-dim' }, e.time.toFixed(2)), ' ', e.text)),
    );
  }
}

/** Builds the State machine panel into `el` (rebuilt on every change; the graph canvas is kept). */
export function render(app, el) {
  lastApp = app;
  lastEl = el;
  ensureRoot(app, el);
  const { list, m, layer } = current(app);
  if (preview.on && !list.some((x) => x.name === preview.machine)) preview.stop();
  const report = m && layer ? problemReport(app, m) : null;
  toolbar(app, list, m, layer, report);
  showHistory(m);
  live = null;
  const scrolled = sideEl.scrollTop;
  const inputsScrolled = inputsEl.scrollTop;
  root.classList.toggle('sm-none', !m || !layer);
  if (ui.inputsOpen === null && root.clientWidth) ui.inputsOpen = root.clientWidth >= INPUTS_MIN_WIDTH;
  inputsEl.hidden = !m || !layer || !ui.inputsOpen;
  const inspector = !m || !layer || ui.inspectorOpen;
  sideCol.hidden = !inspector;
  splitEl.hidden = !inspector;
  if (!m || !layer) {
    graph.show(null, '', null);
    problemsEl.hidden = true;
    logEl.hidden = true;
    sideEl.replaceChildren(
      h(
        'div',
        { class: 'sm-empty' },
        uiIcon('workflow', 28),
        h('p', null, t('A state machine decides which animation plays from what the game tells it: speed, grounded, jump.')),
        button(t('New state machine'), {
          kind: 'primary',
          icon: 'plus',
          onclick: () => {
            const nm = edit(app, () => addMachine(app.doc));
            ui.machine = nm.name;
          },
        }),
      ),
    );
    return;
  }
  const sel = selected(m, layer);
  if (ui.sel && !sel) setSel(null);
  graph.lint = graphLint(report.findings, layer);
  // Until the layer has a transition, the graph says how to build one.
  const start = !(layer.transitions?.length)
    ? (layer.states?.length ?? 0) < 2
      ? t('Double-click or right-click the graph to add a state.')
      : t('Drag from the dot on a state’s right edge to another state to connect them.')
    : '';
  graphHint.textContent = start;
  graphHint.hidden = !start;
  graph.show(layer, `${m.name}\u0000${layer.name}`, ui.sel);
  if (ui.inputsOpen) {
    inputsEl.replaceChildren(...inputsSection(app, m));
    inputsEl.scrollTop = inputsScrolled;
  }
  debugBar.replaceChildren(...previewBar(app, m));
  logEl.hidden = !live || !ui.logOpen;
  problemsEl.hidden = !ui.problemsOpen;
  if (ui.problemsOpen) problemsEl.replaceChildren(...problemsSection(app, m, report));
  const props = propsColumn(app, m, layer);
  sideEl.replaceChildren(...props.flat(Infinity).filter(Boolean));
  sideEl.scrollTop = scrolled;
  // A double-click in the graph starts renaming.
  if (ui.focusName) {
    ui.focusName = false;
    sideEl.querySelector('input[type=text]')?.select();
  }
}

/** The properties column: what is selected, or the layer (and its machine) when nothing is. */
function propsColumn(app, m, layer) {
  pad = null;
  const kind = ui.sel?.kind;
  const item = selected(m, layer);
  if (kind === 'state' && item) return stateProps(app, m, layer, item);
  if (kind === 'transition' && item) return transitionProps(app, m, layer, item);
  if (kind === 'group' && item) return groupProps(app, m, layer, item);
  if (kind === 'input' && item) return [inputProps(app, m, item), playControlsSection(app, m, item, refresh)].filter(Boolean);
  if (kind === 'any') return [section(t('Any state'), hint(t('Transitions from Any state can fire whatever state the layer is in.'))), transitionsOut(app, layer, ANY)];
  return layerProps(app, m, layer);
}

/** Shows the timeline under the graph while machine `m` is previewed, and redraws it when it changed. */
function showHistory(m) {
  if (!history) return;
  const on = preview.on && !!m && preview.machine === m.name;
  if (debugEl.hidden === on) debugEl.hidden = !on;
  if (on) history.update(preview, (m.layers ?? []).map((l) => l.name));
}

/**
 * Every frame (main.js): runs the preview and redraws the graph. `visible` is whether the panel is
 * on screen; the preview stops when the panel is closed, unless Play mode (`playing`) runs it.
 */
export function tick(app, dt, visible, playing = false) {
  if (preview.on) {
    if (!visible && !playing) {
      preview.stop();
      app.changed();
      return;
    }
    preview.step(app.doc, app.version, dt);
  }
  if (!visible || !graph) return;
  const { m, layer } = current(app);
  if (preview.on && preview.sm && m?.name === preview.machine && layer) {
    const info = preview.layers().find((l) => l.name === layer.name);
    graph.live = info ? { state: info.state, transition: info.transition, time: info.time } : null;
    updateLive();
    // Input values changed by the machine's own actions (and triggers resetting) show at once.
    const values = inputValues(m);
    if (live && values !== live.values) {
      if (live.values && !widgetState.dragging && !pad?.view.drag && !root.contains(document.activeElement)) refresh();
      else live.values = values;
    }
  } else if (graph.live) {
    graph.live = null;
    graph.dirty = true;
  }
  showHistory(m);
  // The pad follows the input while previewing (actions and the game may change it too).
  if (pad && pad.view.el.isConnected && pad.running() && !pad.view.drag) {
    const v = preview.get(pad.state.input);
    if (Array.isArray(v) && (v[0] !== pad.view.probe[0] || v[1] !== pad.view.probe[1])) {
      pad.view.probe = v.slice();
      pad.view.draw();
    }
  }
  graph.draw();
}
