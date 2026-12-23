// SPDX-License-Identifier: MIT OR Apache-2.0
// State machine data: how it is stored and checked. The document keeps the `stateMachines`
// object exactly as read (so import and export are lossless, unknown keys included) and the
// editor edits it in place; `validateStateMachines` checks it against the skeleton, and
// statemachine.js compiles it for playback. Format: docs/state-machines-format.md.

import { listConstraints } from './constraintdata.js';

/** The newest state machine format version this runtime reads. */
export const MACHINE_VERSION = 1;

export const INPUT_TYPES = ['bool', 'number', 'trigger', 'enum', 'vector2'];
export const STATE_TYPES = ['animation', 'blend1d', 'blend2d', 'direct', 'empty'];
export const LAYER_MODES = ['override', 'additive'];
export const SYNC_MODES = ['normalized', 'markers', 'none'];
export const BLEND2D_MODES = ['freeform', 'directional'];
export const TRANSITION_MODES = ['crossfade', 'inertialize'];
export const DURATION_UNITS = ['seconds', 'normalized'];
export const INTERRUPT_SOURCES = ['none', 'source', 'target', 'sourceThenTarget', 'targetThenSource'];
export const CURVES = ['linear', 'smooth'];
export const NUMBER_OPS = ['==', '!=', '<', '<=', '>', '>='];
export const EQUALITY_OPS = ['==', '!='];
export const VECTOR_COMPONENTS = ['x', 'y', 'length'];
export const ACTION_TYPES = ['setInput', 'fire', 'event'];
/** State name reserved for transitions that leave from any state. */
export const ANY = 'any';

/** Magic bytes that start a Rigby extension block appended to a `.skel` file. */
export const BLOCK_MAGIC = [0x52, 0x47, 0x42, 0x59]; // "RGBY"
/** Extension block kinds. */
export const BLOCK_STATE_MACHINES = 1;

/** A deep copy of plain JSON data. */
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * The `stateMachines` value of a file as the document keeps it: a copy of the object, or null
 * when there is none. Anything that is not an object is dropped with a warning.
 */
export function readStateMachines(value, warnings = []) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) {
    warnings.push("'stateMachines' is not an object and was ignored");
    return null;
  }
  if (isNumber(value.version) && value.version > MACHINE_VERSION) {
    warnings.push(`state machines use format version ${value.version}, newer than this version of Rigby2D reads (${MACHINE_VERSION}); they are kept but not played`);
  }
  return clone(value);
}

/** An empty `stateMachines` object, for documents that get their first machine. */
export function emptyStateMachines() {
  return { version: MACHINE_VERSION, machines: [] };
}

/** True when `sm` holds at least one machine (or anything else worth writing back). */
export function hasStateMachines(sm) {
  return isObject(sm) && Object.keys(sm).some((k) => k !== 'version' && !(k === 'machines' && Array.isArray(sm.machines) && sm.machines.length === 0));
}

// ---- .skel extension blocks ----

function varintBytes(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}

/** Rigby extension blocks for a skeleton JSON object (empty when it has nothing to add). */
export function encodeBlocks(json) {
  if (!hasStateMachines(json.stateMachines)) return new Uint8Array(0);
  const payload = new TextEncoder().encode(JSON.stringify(json.stateMachines));
  return new Uint8Array([...BLOCK_MAGIC, BLOCK_STATE_MACHINES, ...varintBytes(payload.length), ...payload]);
}

/**
 * Reads the extension blocks in `bytes` from offset `p` to the end into the skeleton JSON object
 * `out`. Throws when the bytes are not blocks. Unknown block kinds are skipped.
 */
export function decodeBlocks(bytes, p, out) {
  while (p < bytes.length) {
    if (p + 5 > bytes.length || BLOCK_MAGIC.some((b, i) => bytes[p + i] !== b)) {
      throw new Error(`unexpected data after the animations (${bytes.length - p} bytes)`);
    }
    const kind = bytes[p + 4];
    p += 5;
    let length = 0;
    let shift = 0;
    let b;
    do {
      if (p >= bytes.length) throw new Error('unexpected end of .skel data');
      b = bytes[p++];
      length |= (b & 0x7f) << shift;
      shift += 7;
    } while (b & 0x80 && shift < 35);
    length >>>= 0;
    if (p + length > bytes.length) throw new Error('unexpected end of .skel data');
    const payload = bytes.subarray(p, p + length);
    p += length;
    if (kind === BLOCK_STATE_MACHINES) {
      try {
        out.stateMachines = JSON.parse(new TextDecoder().decode(payload));
      } catch (e) {
        throw new Error(`invalid state machine block in .skel data: ${e.message}`);
      }
    }
  }
}

// ---- Validation ----

/**
 * Checks state machines against the skeleton `sk`. Returns a list of problems, each
 * { path, message }, where `path` names where it is (e.g. "hero › base › transition 3").
 * An empty list means every runtime can play it. Machines of a newer format are not checked.
 */
export function validateStateMachines(sm, sk) {
  const problems = [];
  if (sm === null || sm === undefined) return problems;
  const report = (path, message) => problems.push({ path: path.join(' › '), message });
  if (!isObject(sm)) {
    report(['stateMachines'], 'must be an object');
    return problems;
  }
  if (!Number.isInteger(sm.version) || sm.version < 1) report(['stateMachines'], "'version' must be a whole number from 1");
  else if (sm.version > MACHINE_VERSION) return problems;
  if (!Array.isArray(sm.machines)) {
    report(['stateMachines'], "'machines' must be a list");
    return problems;
  }
  const refs = {
    animations: new Set(sk.animations.map((a) => a.name)),
    bones: new Set(sk.bones.map((b) => b.name)),
    slots: new Set(sk.slots.map((s) => s.name)),
    constraints: new Set(listConstraints(sk).map((c) => c.name)),
    events: new Set(sk.events.map((e) => e.name)),
  };
  const machineNames = new Set();
  sm.machines.forEach((m, i) => {
    const path = [isObject(m) && typeof m.name === 'string' && m.name ? m.name : `machine ${i + 1}`];
    if (!isObject(m)) return report(path, 'must be an object');
    if (typeof m.name !== 'string' || !m.name) report(path, 'needs a name');
    else if (machineNames.has(m.name)) report(path, `another machine is also named '${m.name}'`);
    else machineNames.add(m.name);
    validateMachine(m, path, refs, report);
  });
  return problems;
}

/** One line per problem, for messages and logs. */
export function formatProblems(problems) {
  return problems.map((p) => `${p.path}: ${p.message}`);
}

function validateMachine(m, path, refs, report) {
  const inputs = new Map();
  const inputList = m.inputs ?? [];
  if (!Array.isArray(inputList)) report(path, "'inputs' must be a list");
  else {
    inputList.forEach((input, i) => {
      const p = [...path, isObject(input) && typeof input.name === 'string' && input.name ? `input '${input.name}'` : `input ${i + 1}`];
      if (!isObject(input)) return report(p, 'must be an object');
      if (typeof input.name !== 'string' || !input.name) return report(p, 'needs a name');
      if (inputs.has(input.name)) return report(p, 'another input has the same name');
      if (!INPUT_TYPES.includes(input.type)) return report(p, `'type' must be one of ${INPUT_TYPES.join(', ')}`);
      inputs.set(input.name, input);
      validateInput(input, p, report);
    });
  }
  const ctx = { inputs, refs, report };
  if (!Array.isArray(m.layers) || m.layers.length === 0) return report(path, 'needs at least one layer');
  const layerNames = new Set();
  m.layers.forEach((layer, i) => {
    const p = [...path, isObject(layer) && typeof layer.name === 'string' && layer.name ? layer.name : `layer ${i + 1}`];
    if (!isObject(layer)) return report(p, 'must be an object');
    if (typeof layer.name !== 'string' || !layer.name) report(p, 'needs a name');
    else if (layerNames.has(layer.name)) report(p, 'another layer has the same name');
    else layerNames.add(layer.name);
    validateLayer(layer, p, ctx);
  });
}

function validateInput(input, p, report) {
  const d = input.default;
  if (input.buffer !== undefined && input.type !== 'trigger') report(p, "only a trigger has a 'buffer'");
  switch (input.type) {
    case 'bool':
      if (d !== undefined && typeof d !== 'boolean') report(p, "'default' must be true or false");
      break;
    case 'number':
      if (d !== undefined && !isNumber(d)) report(p, "'default' must be a number");
      if (input.min !== undefined && !isNumber(input.min)) report(p, "'min' must be a number");
      if (input.max !== undefined && !isNumber(input.max)) report(p, "'max' must be a number");
      if (isNumber(input.min) && isNumber(input.max) && input.min > input.max) report(p, "'min' is greater than 'max'");
      break;
    case 'trigger':
      if (d !== undefined) report(p, 'a trigger has no default');
      if (input.buffer !== undefined && !(isNumber(input.buffer) && input.buffer >= 0)) report(p, "'buffer' must be at least 0 (seconds)");
      break;
    case 'enum': {
      const v = input.values;
      if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== 'string' || !x)) report(p, "'values' must be a list of names");
      else if (new Set(v).size !== v.length) report(p, "'values' has the same name twice");
      else if (d !== undefined && !v.includes(d)) report(p, `'default' must be one of ${v.join(', ')}`);
      break;
    }
    case 'vector2':
      if (d !== undefined && !isVector(d)) report(p, "'default' must be [x, y]");
      break;
  }
}

const isVector = (v) => Array.isArray(v) && v.length === 2 && isNumber(v[0]) && isNumber(v[1]);

function checkInput(ctx, p, name, types, key = 'input') {
  if (typeof name !== 'string') {
    ctx.report(p, `'${key}' must name an input`);
    return null;
  }
  const input = ctx.inputs.get(name);
  if (!input) {
    ctx.report(p, `unknown input '${name}'`);
    return null;
  }
  if (types && !types.includes(input.type)) {
    ctx.report(p, `'${key}' must be a ${types.join(' or ')} input ('${name}' is ${input.type})`);
    return null;
  }
  return input;
}

function checkOneOf(ctx, p, obj, key, values) {
  if (obj[key] !== undefined && !values.includes(obj[key])) ctx.report(p, `'${key}' must be one of ${values.join(', ')}`);
}

function checkNumber(ctx, p, obj, key, { min = -Infinity, max = Infinity } = {}) {
  const v = obj[key];
  if (v === undefined) return;
  if (!isNumber(v)) ctx.report(p, `'${key}' must be a number`);
  else if (v < min || v > max) ctx.report(p, `'${key}' must be ${max === Infinity ? `at least ${min}` : `from ${min} to ${max}`}`);
}

function checkBool(ctx, p, obj, key) {
  if (obj[key] !== undefined && typeof obj[key] !== 'boolean') ctx.report(p, `'${key}' must be true or false`);
}

function validateLayer(layer, path, ctx) {
  const { report } = ctx;
  checkOneOf(ctx, path, layer, 'mode', LAYER_MODES);
  checkNumber(ctx, path, layer, 'weight', { min: 0, max: 1 });
  if (layer.weightInput !== undefined) checkInput(ctx, path, layer.weightInput, ['number'], 'weightInput');
  if (layer.mask !== undefined && layer.mask !== null) validateMask(layer.mask, [...path, 'mask'], ctx);

  // Groups first, so states can name them.
  const groups = new Map();
  const groupList = layer.groups ?? [];
  if (!Array.isArray(groupList)) report(path, "'groups' must be a list");
  else {
    groupList.forEach((g, i) => {
      const p = [...path, isObject(g) && typeof g.name === 'string' && g.name ? `group '${g.name}'` : `group ${i + 1}`];
      if (!isObject(g)) return report(p, 'must be an object');
      if (typeof g.name !== 'string' || !g.name) return report(p, 'needs a name');
      if (g.name === ANY) return report(p, `'${ANY}' is reserved`);
      if (groups.has(g.name)) return report(p, 'another group has the same name');
      groups.set(g.name, g);
    });
  }
  const states = new Map();
  if (!Array.isArray(layer.states) || layer.states.length === 0) report(path, 'needs at least one state');
  else {
    layer.states.forEach((s, i) => {
      const p = [...path, isObject(s) && typeof s.name === 'string' && s.name ? `state '${s.name}'` : `state ${i + 1}`];
      if (!isObject(s)) return report(p, 'must be an object');
      if (typeof s.name !== 'string' || !s.name) return report(p, 'needs a name');
      if (s.name === ANY) return report(p, `'${ANY}' is reserved`);
      if (states.has(s.name)) return report(p, 'another state has the same name');
      if (groups.has(s.name)) return report(p, 'a group has the same name');
      states.set(s.name, s);
      validateState(s, p, groups, ctx);
    });
  }
  const exists = (name) => states.has(name) || groups.has(name);

  // Group parents, cycles and entries.
  for (const g of groups.values()) {
    const p = [...path, `group '${g.name}'`];
    if (g.parent !== undefined && g.parent !== null) {
      if (!groups.has(g.parent)) report(p, `unknown parent group '${g.parent}'`);
      else {
        const seen = new Set([g.name]);
        for (let q = groups.get(g.parent); q; q = q.parent ? groups.get(q.parent) : null) {
          if (seen.has(q.name)) {
            report(p, 'groups are nested inside each other in a loop');
            break;
          }
          seen.add(q.name);
        }
      }
    }
    if (typeof g.entry !== 'string' || !exists(g.entry)) report(p, `'entry' must name a state or group in this layer`);
    else if (!insideGroup(g.entry, g.name, states, groups)) report(p, `its entry '${g.entry}' is not inside the group`);
  }
  if (typeof layer.entry !== 'string' || !exists(layer.entry)) report(path, "'entry' must name a state or group in this layer");

  const transitions = layer.transitions ?? [];
  if (!Array.isArray(transitions)) return report(path, "'transitions' must be a list");
  transitions.forEach((t, i) => {
    const p = [...path, `transition ${i + 1}`];
    if (!isObject(t)) return report(p, 'must be an object');
    if (typeof t.from !== 'string' || (t.from !== ANY && !exists(t.from))) report(p, `'from' must name a state, a group or '${ANY}'`);
    if (typeof t.to !== 'string' || !exists(t.to)) report(p, "'to' must name a state or group");
    if (t.conditions !== undefined) {
      if (!Array.isArray(t.conditions)) report(p, "'conditions' must be a list");
      else t.conditions.forEach((c, j) => validateCondition(c, [...p, `condition ${j + 1}`], ctx));
    }
    checkNumber(ctx, p, t, 'exitTime', { min: 0 });
    if (t.window !== undefined && !(isVector(t.window) && t.window[0] >= 0 && t.window[0] < t.window[1] && t.window[1] <= 1)) {
      report(p, "'window' must be [start, end], from 0 to 1 with start before end");
    }
    if (t.weight !== undefined && !(isNumber(t.weight) && t.weight > 0)) report(p, "'weight' must be above 0");
    if (t.repeat !== undefined && typeof t.repeat !== 'boolean') report(p, "'repeat' must be true or false");
    checkNumber(ctx, p, t, 'duration', { min: 0 });
    checkOneOf(ctx, p, t, 'durationUnit', DURATION_UNITS);
    checkNumber(ctx, p, t, 'offset');
    if (t.curve !== undefined && !CURVES.includes(t.curve) && !(Array.isArray(t.curve) && t.curve.length === 4 && t.curve.every(isNumber))) {
      report(p, "'curve' must be 'linear', 'smooth' or [cx1, cy1, cx2, cy2]");
    }
    checkOneOf(ctx, p, t, 'mode', TRANSITION_MODES);
    checkBool(ctx, p, t, 'syncMarkers');
    checkOneOf(ctx, p, t, 'interrupt', INTERRUPT_SOURCES);
    checkBool(ctx, p, t, 'orderedInterruption');
    checkBool(ctx, p, t, 'self');
    validateActions(t.actions, p, ctx, false);
  });
}

/** Whether `name` (a state or group) lies inside group `group`. */
function insideGroup(name, group, states, groups) {
  if (name === group) return false;
  let g = states.has(name) ? states.get(name).group : groups.get(name)?.parent;
  const seen = new Set();
  while (g && !seen.has(g)) {
    if (g === group) return true;
    seen.add(g);
    g = groups.get(g)?.parent;
  }
  return false;
}

function validateMask(mask, p, ctx) {
  if (!isObject(mask)) return ctx.report(p, 'must be an object');
  checkNumber(ctx, p, mask, 'default', { min: 0, max: 1 });
  for (const [key, known, what] of [
    ['bones', ctx.refs.bones, 'bone'],
    ['slots', ctx.refs.slots, 'slot'],
    ['constraints', ctx.refs.constraints, 'constraint'],
  ]) {
    const map = mask[key];
    if (map === undefined) continue;
    if (!isObject(map)) {
      ctx.report(p, `'${key}' must map names to weights`);
      continue;
    }
    for (const [name, w] of Object.entries(map)) {
      if (!known.has(name)) ctx.report(p, `unknown ${what} '${name}'`);
      else if (!isNumber(w) || w < 0 || w > 1) ctx.report(p, `the weight of ${what} '${name}' must be from 0 to 1`);
    }
  }
}

function checkAnimation(ctx, p, name) {
  if (typeof name !== 'string') ctx.report(p, "'animation' must name an animation");
  else if (!ctx.refs.animations.has(name)) ctx.report(p, `unknown animation '${name}'`);
}

function validateState(s, p, groups, ctx) {
  const { report } = ctx;
  if (!STATE_TYPES.includes(s.type)) return report(p, `'type' must be one of ${STATE_TYPES.join(', ')}`);
  if (s.group !== undefined && s.group !== null && !groups.has(s.group)) report(p, `unknown group '${s.group}'`);
  checkNumber(ctx, p, s, 'speed');
  if (s.speedInput !== undefined) checkInput(ctx, p, s.speedInput, ['number'], 'speedInput');
  checkBool(ctx, p, s, 'loop');
  validateActions(s.actions, p, ctx, true);
  const points = () => {
    if (!Array.isArray(s.points) || s.points.length === 0) {
      report(p, "'points' must list at least one animation");
      return [];
    }
    return s.points.map((pt, i) => [pt, [...p, `point ${i + 1}`]]).filter(([pt, pp]) => (isObject(pt) ? true : (report(pp, 'must be an object'), false)));
  };
  switch (s.type) {
    case 'animation':
      checkAnimation(ctx, p, s.animation);
      break;
    case 'blend1d':
      checkInput(ctx, p, s.input, ['number']);
      checkOneOf(ctx, p, s, 'sync', SYNC_MODES);
      for (const [pt, pp] of points()) {
        checkAnimation(ctx, pp, pt.animation);
        if (!isNumber(pt.at)) report(pp, "'at' must be a number");
      }
      break;
    case 'blend2d': {
      checkInput(ctx, p, s.input, ['vector2']);
      checkOneOf(ctx, p, s, 'mode', BLEND2D_MODES);
      checkOneOf(ctx, p, s, 'sync', SYNC_MODES);
      const seen = new Set();
      for (const [pt, pp] of points()) {
        checkAnimation(ctx, pp, pt.animation);
        if (!isVector(pt.at)) report(pp, "'at' must be [x, y]");
        else if (seen.has(`${pt.at[0]},${pt.at[1]}`)) report(pp, 'another point is at the same place');
        else seen.add(`${pt.at[0]},${pt.at[1]}`);
      }
      break;
    }
    case 'direct':
      checkOneOf(ctx, p, s, 'sync', SYNC_MODES);
      for (const [pt, pp] of points()) {
        checkAnimation(ctx, pp, pt.animation);
        checkInput(ctx, pp, pt.input, ['number']);
      }
      break;
  }
}

function validateCondition(c, p, ctx) {
  const { report } = ctx;
  if (!isObject(c)) return report(p, 'must be an object');
  const input = checkInput(ctx, p, c.input);
  if (!input) return;
  switch (input.type) {
    case 'bool':
      if (c.value !== undefined && typeof c.value !== 'boolean') report(p, "'value' must be true or false");
      if (c.op !== undefined) report(p, "a bool condition has no 'op' (use 'value': true or false)");
      break;
    case 'trigger':
      if (c.op !== undefined || c.value !== undefined) report(p, "a trigger condition has only 'input'");
      break;
    case 'number':
      if (!NUMBER_OPS.includes(c.op)) report(p, `'op' must be one of ${NUMBER_OPS.join(' ')}`);
      if (!isNumber(c.value)) report(p, "'value' must be a number");
      break;
    case 'enum':
      if (!EQUALITY_OPS.includes(c.op)) report(p, "'op' must be == or !=");
      if (!Array.isArray(input.values) || !input.values.includes(c.value)) report(p, `'value' must be one of the values of '${input.name}'`);
      break;
    case 'vector2':
      if (!VECTOR_COMPONENTS.includes(c.component)) report(p, `'component' must be one of ${VECTOR_COMPONENTS.join(', ')}`);
      if (!NUMBER_OPS.includes(c.op)) report(p, `'op' must be one of ${NUMBER_OPS.join(' ')}`);
      if (!isNumber(c.value)) report(p, "'value' must be a number");
      break;
  }
}

function validateActions(actions, path, ctx, onState) {
  if (actions === undefined) return;
  const { report } = ctx;
  if (!Array.isArray(actions)) return report(path, "'actions' must be a list");
  actions.forEach((a, i) => {
    const p = [...path, `action ${i + 1}`];
    if (!isObject(a)) return report(p, 'must be an object');
    if (onState) {
      if (!['enter', 'exit'].includes(a.on)) report(p, "'on' must be enter or exit");
    } else if (a.on !== undefined) report(p, "a transition's actions run when it starts and have no 'on'");
    if (!ACTION_TYPES.includes(a.type)) return report(p, `'type' must be one of ${ACTION_TYPES.join(', ')}`);
    if (a.type === 'event') {
      if (typeof a.name !== 'string' || !ctx.refs.events.has(a.name)) report(p, `'name' must name an event of the skeleton`);
      checkNumber(ctx, p, a, 'int');
      checkNumber(ctx, p, a, 'float');
      if (a.string !== undefined && a.string !== null && typeof a.string !== 'string') report(p, "'string' must be text");
      return;
    }
    if (a.type === 'fire') return void checkInput(ctx, p, a.input, ['trigger']);
    const input = checkInput(ctx, p, a.input, ['bool', 'number', 'enum', 'vector2']);
    if (!input) return;
    const v = a.value;
    const ok =
      input.type === 'bool' ? typeof v === 'boolean' : input.type === 'number' ? isNumber(v) : input.type === 'enum' ? Array.isArray(input.values) && input.values.includes(v) : isVector(v);
    if (!ok) report(p, `'value' does not fit the ${input.type} input '${input.name}'`);
  });
}
