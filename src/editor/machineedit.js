// SPDX-License-Identifier: MIT OR Apache-2.0
// Editing state machines in the document (doc.stateMachines, as stored: see
// docs/state-machines-format.md). No DOM: the State Machine panel (machineui.js) calls these, and
// they are unit-tested in Node. Every edit keeps names unique and references in step (renaming a
// state renames the transitions that use it, and so on). The caller calls app.changed() after.

import { ANY, emptyStateMachines } from '../core/machinedata.js';

/** A name not in `taken`: `base`, else `base 2`, `base 3`, … */
export function uniqueName(taken, base) {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) if (!set.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** The machines of `doc`, creating the `stateMachines` object when it has none. */
export function machinesOf(doc) {
  if (!doc.stateMachines || !Array.isArray(doc.stateMachines.machines)) doc.stateMachines = emptyStateMachines();
  return doc.stateMachines.machines;
}

/** A machine by name, or null. */
export function findMachine(doc, name) {
  const list = doc.stateMachines?.machines;
  return Array.isArray(list) ? (list.find((m) => m?.name === name) ?? null) : null;
}

/**
 * Adds a machine with one layer and one state (the first animation, or an empty state when there
 * are none). Returns it.
 */
export function addMachine(doc, base = 'machine') {
  const list = machinesOf(doc);
  const name = uniqueName(list.map((m) => m.name), base);
  const anim = doc.animations[0]?.name;
  const state = anim ? { name: anim, type: 'animation', animation: anim, editor: { x: 0, y: 0 } } : { name: 'empty', type: 'empty', editor: { x: 0, y: 0 } };
  const machine = { name, inputs: [], layers: [{ name: 'base', entry: state.name, states: [state], transitions: [] }] };
  list.push(machine);
  return machine;
}

export function renameMachine(doc, machine, name) {
  name = name.trim();
  if (!name || machinesOf(doc).some((m) => m !== machine && m.name === name)) return false;
  machine.name = name;
  return true;
}

export function removeMachine(doc, machine) {
  const list = machinesOf(doc);
  const i = list.indexOf(machine);
  if (i >= 0) list.splice(i, 1);
}

// ---- Inputs ----

const INPUT_BASE = { bool: 'flag', number: 'value', trigger: 'trigger', enum: 'choice', vector2: 'direction' };

/** A fresh input definition of `type` (named by the caller). */
/** Seconds a new trigger waits for a transition (its buffer), as games usually buffer input. */
export const TRIGGER_BUFFER = 0.15;

function inputOfType(name, type) {
  const input = { name, type };
  if (type === 'bool') input.default = false;
  else if (type === 'number') input.default = 0;
  else if (type === 'enum') input.values = ['a', 'b'];
  else if (type === 'vector2') input.default = [0, 0];
  else if (type === 'trigger') input.buffer = TRIGGER_BUFFER;
  return input;
}

/** Adds an input of `type`. Returns it. */
export function addInput(machine, type = 'number', base = INPUT_BASE[type]) {
  const inputs = (machine.inputs ??= []);
  const input = inputOfType(uniqueName(inputs.map((i) => i.name), base), type);
  inputs.push(input);
  return input;
}

/** Every place in a machine that names an input: [object, key] pairs. */
function inputRefs(machine) {
  const out = [];
  for (const l of machine.layers ?? []) {
    out.push([l, 'weightInput']);
    for (const s of l.states ?? []) {
      out.push([s, 'speedInput'], [s, 'input']);
      for (const p of s.points ?? []) out.push([p, 'input']);
      for (const a of s.actions ?? []) out.push([a, 'input']);
    }
    for (const t of l.transitions ?? []) {
      for (const c of t.conditions ?? []) out.push([c, 'input']);
      for (const a of t.actions ?? []) out.push([a, 'input']);
    }
  }
  return out;
}

export function renameInput(machine, input, name) {
  name = name.trim();
  if (!name || machine.inputs.some((i) => i !== input && i.name === name)) return false;
  for (const [obj, key] of inputRefs(machine)) if (obj[key] === input.name) obj[key] = name;
  input.name = name;
  return true;
}

/** A condition on `input` that is valid for its type (the editor's starting point). */
export function conditionFor(input) {
  switch (input.type) {
    case 'bool':
      return { input: input.name, value: true };
    case 'trigger':
      return { input: input.name };
    case 'enum':
      return { input: input.name, op: '==', value: input.values?.[0] ?? '' };
    case 'vector2':
      return { input: input.name, component: 'length', op: '>', value: 0.5 };
    default:
      return { input: input.name, op: '>', value: 0 };
  }
}

/** Changes an input's type: its default resets, and conditions on it become valid ones for the new type. */
export function setInputType(machine, input, type) {
  if (input.type === type) return;
  const fresh = inputOfType(input.name, type);
  for (const key of ['default', 'values', 'min', 'max', 'buffer']) delete input[key];
  Object.assign(input, fresh);
  for (const l of machine.layers ?? []) {
    for (const t of l.transitions ?? []) {
      t.conditions = (t.conditions ?? []).map((c) => (c.input === input.name ? conditionFor(input) : c));
    }
  }
}

/**
 * Removes an input with the conditions and actions that use it, and clears the weight and speed
 * inputs that named it. Blend states that read it keep the name (shown as a problem to fix).
 */
export function removeInput(machine, input) {
  machine.inputs.splice(machine.inputs.indexOf(input), 1);
  const name = input.name;
  for (const l of machine.layers ?? []) {
    if (l.weightInput === name) delete l.weightInput;
    for (const s of l.states ?? []) {
      if (s.speedInput === name) delete s.speedInput;
      if (s.actions) s.actions = s.actions.filter((a) => a.input !== name);
    }
    for (const t of l.transitions ?? []) {
      if (t.conditions) t.conditions = t.conditions.filter((c) => c.input !== name);
      if (t.actions) t.actions = t.actions.filter((a) => a.input !== name);
    }
  }
}

// ---- Layers ----

/** Adds a layer with one empty state, so it passes the pose below through until it is set up. */
export function addLayer(machine, base = 'layer') {
  const name = uniqueName(machine.layers.map((l) => l.name), base);
  const layer = { name, entry: 'empty', states: [{ name: 'empty', type: 'empty', editor: { x: 0, y: 0 } }], transitions: [] };
  machine.layers.push(layer);
  return layer;
}

export function renameLayer(machine, layer, name) {
  name = name.trim();
  if (!name || machine.layers.some((l) => l !== layer && l.name === name)) return false;
  layer.name = name;
  return true;
}

/** Removes a layer; a machine keeps at least one. Returns false when it is the last. */
export function removeLayer(machine, layer) {
  if (machine.layers.length <= 1) return false;
  machine.layers.splice(machine.layers.indexOf(layer), 1);
  return true;
}

/** Moves a layer one place up (dir -1, applied earlier) or down (dir 1). */
export function moveLayer(machine, layer, dir) {
  const i = machine.layers.indexOf(layer);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= machine.layers.length) return false;
  [machine.layers[i], machine.layers[j]] = [machine.layers[j], machine.layers[i]];
  return true;
}

// ---- States ----

/** Names taken in a layer: states, groups and the reserved 'any'. */
const layerNames = (layer) => [ANY, ...(layer.states ?? []).map((s) => s.name), ...(layer.groups ?? []).map((g) => g.name)];

/**
 * Adds a state at (x, y) in the graph. `type`: 'animation' (of `animation`), 'blend1d', 'direct' or
 * 'empty'. Blend states start with `animation` as their one point and read `input` (a number input
 * name) when given. Returns the state.
 */
export function addState(layer, { type = 'animation', animation = null, input = null, x = 0, y = 0, base = null } = {}) {
  const name = uniqueName(layerNames(layer), base ?? (type === 'animation' && animation ? animation : TYPE_BASE[type]));
  const state = { name, type };
  if (type === 'animation') state.animation = animation;
  else if (type === 'blend1d') {
    if (input) state.input = input;
    state.points = animation ? [{ animation, at: 0 }] : [];
  } else if (type === 'blend2d') {
    if (input) state.input = input;
    state.points = animation ? [{ animation, at: [0, 0] }] : [];
  } else if (type === 'direct') state.points = animation && input ? [{ animation, input }] : [];
  state.editor = { x, y };
  layer.states.push(state);
  if (!layer.entry) layer.entry = name;
  return state;
}

const TYPE_BASE = { animation: 'state', blend1d: 'blend', blend2d: 'blend 2D', direct: 'direct', empty: 'empty' };

export function renameState(layer, state, name) {
  name = name.trim();
  if (!name || layerNames(layer).some((n) => n === name && n !== state.name)) return false;
  const from = state.name;
  if (from === name) return true;
  if (layer.entry === from) layer.entry = name;
  for (const g of layer.groups ?? []) if (g.entry === from) g.entry = name;
  for (const t of layer.transitions ?? []) {
    if (t.from === from) t.from = name;
    if (t.to === from) t.to = name;
  }
  state.name = name;
  return true;
}

/**
 * Removes a state and the transitions to and from it. The entry moves to the first state left.
 * A layer keeps at least one state: returns false for the last.
 */
export function removeState(layer, state) {
  if (layer.states.length <= 1) return false;
  layer.states.splice(layer.states.indexOf(state), 1);
  layer.transitions = (layer.transitions ?? []).filter((t) => t.from !== state.name && t.to !== state.name);
  if (layer.entry === state.name) layer.entry = layer.states[0].name;
  for (const g of layer.groups ?? []) if (g.entry === state.name) g.entry = layer.states.find((s) => s.group === g.name)?.name ?? layer.states[0].name;
  return true;
}

/** Moves a state in the graph (editor-only position). */
export function placeState(state, x, y) {
  state.editor = { ...(state.editor ?? {}), x: Math.round(x), y: Math.round(y) };
}

/** Where the 'Any state' node sits in a layer's graph (editor-only). */
export function anyPosition(layer) {
  const p = layer.editor?.any;
  if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
  const at = [...statePositions(layer).values()];
  const xs = at.map((p) => p.x);
  const ys = at.map((p) => p.y);
  return { x: (xs.length ? Math.min(...xs) : 0) - 220, y: (ys.length ? Math.min(...ys) : 0) - 90 };
}

export function placeAny(layer, x, y) {
  layer.editor = { ...(layer.editor ?? {}), any: { x: Math.round(x), y: Math.round(y) } };
}

const isPlaced = (s) => Number.isFinite(s?.editor?.x) && Number.isFinite(s?.editor?.y);

/**
 * Where each state of a layer sits in the graph: its own position, or for states without one (as
 * in files written by other tools), a place on a grid below the placed ones. Map state → { x, y }.
 */
export function statePositions(layer) {
  const states = Array.isArray(layer.states) ? layer.states : [];
  const placed = states.filter(isPlaced);
  const top = placed.length ? Math.max(...placed.map((s) => s.editor.y)) + 110 : 0;
  const out = new Map();
  const loose = states.filter((s) => !isPlaced(s));
  // Around an ellipse (in file order, the first on the left), so that no transition line runs
  // through another state; one or two side by side.
  const n = loose.length;
  const rx = Math.max(210, n * 52);
  const ry = Math.max(90, rx * 0.42);
  loose.forEach((s, i) => {
    if (n <= 2) out.set(s, { x: i * 260, y: top });
    else {
      const a = Math.PI + (i / n) * Math.PI * 2;
      out.set(s, { x: Math.round(rx + Math.cos(a) * rx), y: Math.round(top + ry + Math.sin(a) * ry) });
    }
  });
  for (const s of states) if (isPlaced(s)) out.set(s, { x: s.editor.x, y: s.editor.y });
  return new Map(states.map((s) => [s, out.get(s)]));
}

/** Stores those positions for states without one. Returns how many it placed. */
export function layoutStates(layer) {
  const at = statePositions(layer);
  let n = 0;
  for (const s of layer.states) {
    if (isPlaced(s)) continue;
    placeState(s, at.get(s).x, at.get(s).y);
    n++;
  }
  return n;
}

/** Makes `state` the layer's entry. */
export function setEntry(layer, state) {
  layer.entry = state.name;
}

// ---- Transitions ----

/**
 * Adds a transition from `from` (a state name or 'any') to `to`. A once-playing animation state
 * leaves when it ends (exit time 1); others start with no condition, which the panel asks the user
 * to give. Returns it.
 */
export function addTransition(layer, from, to) {
  const source = layer.states.find((s) => s.name === from);
  const t = { from, to, duration: 0.15 };
  if (source && source.loop === false) t.exitTime = 1;
  t.conditions = [];
  (layer.transitions ??= []).push(t);
  return t;
}

export function removeTransition(layer, t) {
  const i = layer.transitions.indexOf(t);
  if (i >= 0) layer.transitions.splice(i, 1);
}

/**
 * Raises (dir -1) or lowers (dir 1) a transition's priority among those leaving the same state:
 * it swaps places with the previous or next one of them.
 */
export function moveTransition(layer, t, dir) {
  const list = layer.transitions;
  const same = list.map((x, i) => [x, i]).filter(([x]) => x.from === t.from);
  const k = same.findIndex(([x]) => x === t);
  const other = same[k + dir];
  if (!other) return false;
  const i = same[k][1];
  [list[i], list[other[1]]] = [list[other[1]], list[i]];
  return true;
}

/** Transitions leaving `from`, in priority order. */
export function transitionsFrom(layer, from) {
  return (layer.transitions ?? []).filter((t) => t.from === from);
}

/** A short text for a condition: "jump", "!grounded", "speed > 0.1", "move.length > 0.5". */
export function conditionText(c) {
  if (c.op === undefined && c.component === undefined) return c.value === false ? `!${c.input}` : String(c.input);
  const subject = c.component ? `${c.input}.${c.component}` : c.input;
  return `${subject} ${c.op} ${c.value}`;
}

/**
 * How often a random pick takes transition `tr` of `layer` (0..1): its share of the weights of the
 * transitions from the same place with the same conditions.
 */
export function pickChance(layer, tr) {
  const key = (x) => JSON.stringify([x.from, (x.conditions ?? []).map((c) => JSON.stringify(c)).sort()]);
  const total = (layer.transitions ?? []).reduce((sum, x) => sum + (x.weight > 0 && key(x) === key(tr) ? x.weight : 0), 0);
  return total > 0 ? tr.weight / total : 0;
}

/** A short text for a transition's conditions, exit time and window, for its label in the graph. */
export function transitionText(t) {
  const parts = (t.conditions ?? []).map(conditionText);
  if (t.exitTime !== undefined) parts.push(`@${t.exitTime}`);
  if (t.window) parts.push(`@${t.window[0]}-${t.window[1]}`);
  return parts.join(' & ');
}

// ---- Groups ----

/** Puts `state` in a new group (inside the group it was in) and makes it the group's entry. Returns the group. */
export function addGroup(layer, state, base = 'group') {
  const group = { name: uniqueName(layerNames(layer), base), entry: state.name };
  if (state.group) group.parent = state.group;
  (layer.groups ??= []).push(group);
  state.group = group.name;
  return group;
}

/** Moves `state` into group `name`, or out of every group with null. */
export function setGroup(layer, state, name) {
  if (name) state.group = name;
  else delete state.group;
}

/** The states inside group `name`, directly or through groups inside it. */
export function groupMembers(layer, name) {
  const groups = new Map((layer.groups ?? []).map((g) => [g.name, g]));
  const inside = (g) => {
    for (let n = g, depth = 0; n && depth < 64; n = groups.get(n)?.parent, depth++) if (n === name) return true;
    return false;
  };
  return (layer.states ?? []).filter((s) => s.group && inside(s.group));
}

export function renameGroup(layer, group, name) {
  name = name.trim();
  if (!name || layerNames(layer).some((n) => n === name && n !== group.name)) return false;
  const from = group.name;
  if (from === name) return true;
  for (const s of layer.states ?? []) if (s.group === from) s.group = name;
  for (const g of layer.groups ?? []) {
    if (g.parent === from) g.parent = name;
    if (g.entry === from) g.entry = name;
  }
  if (layer.entry === from) layer.entry = name;
  for (const t of layer.transitions ?? []) {
    if (t.from === from) t.from = name;
    if (t.to === from) t.to = name;
  }
  group.name = name;
  return true;
}

/**
 * Removes a group: its states and groups move to its parent, and transitions to and from it go
 * (an entry that named it moves to the group's own entry).
 */
export function removeGroup(layer, group) {
  const name = group.name;
  layer.groups.splice(layer.groups.indexOf(group), 1);
  for (const s of layer.states ?? []) if (s.group === name) setGroup(layer, s, group.parent ?? null);
  for (const g of layer.groups) {
    if (g.parent === name) {
      if (group.parent) g.parent = group.parent;
      else delete g.parent;
    }
    if (g.entry === name) g.entry = group.entry;
  }
  if (layer.entry === name) layer.entry = group.entry;
  layer.transitions = (layer.transitions ?? []).filter((t) => t.from !== name && t.to !== name);
  if (!layer.groups.length) delete layer.groups;
}

/** Gives a layer a mask (nothing listed, default 0: the layer touches nothing yet), or removes it. */
export function setMask(layer, on) {
  if (on) layer.mask ??= { default: 0, bones: {}, slots: {} };
  else delete layer.mask;
}

/**
 * Sets the mask weight of bone or slot `name` (`kind` "bones" or "slots"); null removes it, so the
 * mask default applies.
 */
export function setMaskWeight(layer, kind, name, weight) {
  if (!layer.mask) return;
  const list = (layer.mask[kind] ??= {});
  if (weight === null) delete list[name];
  else list[name] = Math.min(1, Math.max(0, weight));
}

/** Bone `names` with, when `children` is set, every bone below them (in skeleton order). */
export function withChildren(doc, names, children) {
  const want = new Set(names);
  if (!children) return doc.bones.filter((b) => want.has(b.name)).map((b) => b.name);
  const inside = new Set();
  doc.bones.forEach((b, i) => {
    if (want.has(b.name) || (b.parent !== null && b.parent !== undefined && inside.has(b.parent))) inside.add(i);
  });
  return [...inside].map((i) => doc.bones[i].name);
}

/** Adds bones to a layer's mask at `weight` (and their children with `children`). */
export function addMaskBones(layer, doc, names, { weight = 1, children = false } = {}) {
  setMask(layer, true);
  for (const name of withChildren(doc, names, children)) setMaskWeight(layer, 'bones', name, weight);
}
