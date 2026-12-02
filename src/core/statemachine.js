// SPDX-License-Identifier: MIT OR Apache-2.0
// State machines: the reference runtime. `compileMachine` turns a machine as stored (names,
// defaults left out; see machinedata.js and docs/state-machines-format.md) into flat, index-based
// data, so playback never looks anything up by name. The Rust, C++, C# and Python runtimes compile
// the same way and must match this file frame by frame.

import { ease } from './curve.js';
import { ANY, MACHINE_VERSION, formatProblems, validateStateMachines } from './machinedata.js';

// Codes shared by every runtime (the ports use the same numbers).
export const INPUT = Object.freeze({ bool: 0, number: 1, trigger: 2, enum: 3, vector2: 4 });
export const STATE = Object.freeze({ animation: 0, blend1d: 1, blend2d: 2, direct: 3, empty: 4 });
export const SYNC = Object.freeze({ normalized: 0, markers: 1, none: 2 });
export const OP = Object.freeze({ '==': 0, '!=': 1, '<': 2, '<=': 3, '>': 4, '>=': 5 });
/** Condition kinds: what a condition reads. */
export const COND = Object.freeze({ bool: 0, trigger: 1, number: 2, enum: 3, x: 4, y: 5, length: 6 });
export const CURVE = Object.freeze({ linear: 0, smooth: 1, bezier: 2 });
export const INTERRUPT = Object.freeze({ none: 0, source: 1, target: 2, sourceThenTarget: 3, targetThenSource: 4 });
export const ACTION = Object.freeze({ setInput: 0, fire: 1, event: 2 });
/** `from` of a transition that leaves from any state, or from a group (then see `fromGroup`). */
export const FROM_ANY = -1;
export const FROM_GROUP = -2;

/** A machine that cannot be played; `problems` lists why ({ path, message }). */
export class MachineError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = 'MachineError';
    this.problems = problems;
  }
}

/** Names of the machines stored with skeleton `sk`. */
export function machineNames(sk) {
  const list = sk.stateMachines?.machines;
  return Array.isArray(list) ? list.map((m) => m?.name).filter((n) => typeof n === 'string') : [];
}

/**
 * Compiles the machine `name` of skeleton `sk` (the first one when `name` is omitted). Throws a
 * MachineError when there is none, when it is of a newer format, or when it is not valid.
 */
export function compileMachine(sk, name) {
  const sm = sk.stateMachines;
  if (!sm || !Array.isArray(sm.machines) || sm.machines.length === 0) throw new MachineError('the skeleton has no state machines');
  if (typeof sm.version === 'number' && sm.version > MACHINE_VERSION) {
    throw new MachineError(`the state machines use format version ${sm.version}; this runtime reads up to ${MACHINE_VERSION}`);
  }
  const problems = validateStateMachines(sm, sk);
  if (problems.length) throw new MachineError(`the state machines are not valid:\n${formatProblems(problems).join('\n')}`, problems);
  const m = name === undefined ? sm.machines[0] : sm.machines.find((x) => x.name === name);
  if (!m) throw new MachineError(`no state machine named '${name}'`);
  return compile(m, sk);
}

function compile(m, sk) {
  const animationIndex = new Map(sk.animations.map((a, i) => [a.name, i]));
  const eventIndex = new Map(sk.events.map((e, i) => [e.name, i]));

  // Inputs: each owns one value slot, a vector2 two (x, then y).
  const inputs = [];
  const inputIndex = new Map();
  let slots = 0;
  for (const def of m.inputs ?? []) {
    const type = INPUT[def.type];
    const input = { name: def.name, type, slot: slots, min: -Infinity, max: Infinity, values: null, default: [0] };
    if (type === INPUT.number) {
      input.min = def.min ?? -Infinity;
      input.max = def.max ?? Infinity;
      input.default = [clamp(def.default ?? 0, input.min, input.max)];
    } else if (type === INPUT.bool) input.default = [def.default ? 1 : 0];
    else if (type === INPUT.enum) {
      input.values = def.values.slice();
      input.default = [def.default === undefined ? 0 : def.values.indexOf(def.default)];
    } else if (type === INPUT.vector2) input.default = def.default ? def.default.slice() : [0, 0];
    slots += type === INPUT.vector2 ? 2 : 1;
    inputIndex.set(def.name, inputs.length);
    inputs.push(input);
  }
  const inputOf = (n) => (n === undefined ? -1 : inputIndex.get(n));

  const actions = (list, on) =>
    (list ?? [])
      .filter((a) => on === undefined || a.on === on)
      .map((a) => {
        if (a.type === 'event') {
          return { type: ACTION.event, event: eventIndex.get(a.name), name: a.name, int: a.int, float: a.float, string: a.string };
        }
        const input = inputIndex.get(a.input);
        return { type: ACTION[a.type], input, value: a.type === 'fire' ? [1] : inputValue(inputs[input], a.value) };
      });

  const layers = m.layers.map((l) => {
    const groupIndex = new Map((l.groups ?? []).map((g, i) => [g.name, i]));
    const stateIndex = new Map(l.states.map((s, i) => [s.name, i]));
    // Resolves a state or group name to the state it means (a group means its entry).
    const leaf = (n) => {
      for (let guard = 0; guard <= groupIndex.size && !stateIndex.has(n); guard++) n = l.groups[groupIndex.get(n)].entry;
      return stateIndex.get(n);
    };
    const groups = (l.groups ?? []).map((g) => ({
      name: g.name,
      parent: g.parent === undefined || g.parent === null ? -1 : groupIndex.get(g.parent),
      entry: leaf(g.name),
      transitions: [],
    }));
    const states = l.states.map((s) => compileState(s, { animationIndex, inputOf, groupIndex, actions }));
    // The groups containing each state, outermost first.
    for (const s of states) {
      const chain = [];
      for (let g = s.group; g >= 0; g = groups[g].parent) chain.unshift(g);
      s.groups = chain;
    }
    const any = [];
    const transitions = (l.transitions ?? []).map((t, i) => {
      const ct = compileTransition(t, { inputs, inputIndex, leaf, actions });
      ct.index = i;
      if (t.from === ANY) {
        ct.from = FROM_ANY;
        any.push(i);
      } else if (groupIndex.has(t.from)) {
        ct.fromGroup = groupIndex.get(t.from);
        groups[ct.fromGroup].transitions.push(i);
      } else {
        ct.from = stateIndex.get(t.from);
        states[ct.from].transitions.push(i);
      }
      return ct;
    });
    let mask = null;
    if (l.mask) {
      const d = l.mask.default ?? 1;
      const bones = new Float64Array(sk.bones.length).fill(d);
      const slotsW = new Float64Array(sk.slots.length).fill(d);
      for (const [n, w] of Object.entries(l.mask.bones ?? {})) bones[sk.bones.findIndex((b) => b.name === n)] = w;
      for (const [n, w] of Object.entries(l.mask.slots ?? {})) slotsW[sk.slots.findIndex((s) => s.name === n)] = w;
      mask = { default: d, bones, slots: slotsW, constraints: new Map(Object.entries(l.mask.constraints ?? {})) };
    }
    return {
      name: l.name,
      additive: l.mode === 'additive',
      weight: l.weight ?? 1,
      weightInput: inputOf(l.weightInput),
      mask,
      entry: leaf(l.entry),
      states,
      groups,
      transitions,
      any,
    };
  });

  return { name: m.name, inputs, inputIndex, slots, layers };
}

function compileState(s, { animationIndex, inputOf, groupIndex, actions }) {
  const type = STATE[s.type];
  const state = {
    name: s.name,
    type,
    group: s.group === undefined || s.group === null ? -1 : groupIndex.get(s.group),
    groups: null,
    speed: s.speed ?? 1,
    speedInput: inputOf(s.speedInput),
    loop: s.loop ?? true,
    animation: -1,
    input: -1,
    points: [],
    sync: SYNC[s.sync ?? (type === STATE.direct ? 'none' : 'normalized')],
    directional: s.mode === 'directional',
    enter: actions(s.actions, 'enter'),
    exit: actions(s.actions, 'exit'),
    transitions: [],
  };
  if (type === STATE.animation) state.animation = animationIndex.get(s.animation);
  else if (type === STATE.blend1d) {
    state.input = inputOf(s.input);
    // Sorted by position; equal positions keep file order (the sort is stable).
    state.points = s.points.map((p) => ({ animation: animationIndex.get(p.animation), at: p.at })).sort((a, b) => a.at - b.at);
  } else if (type === STATE.blend2d) {
    state.input = inputOf(s.input);
    state.points = s.points.map((p) => ({ animation: animationIndex.get(p.animation), at: p.at.slice() }));
  } else if (type === STATE.direct) {
    state.points = s.points.map((p) => ({ animation: animationIndex.get(p.animation), input: inputOf(p.input) }));
  }
  return state;
}

function compileTransition(t, { inputs, inputIndex, leaf, actions }) {
  let curve = CURVE.linear;
  let bezier = null;
  if (t.curve === 'smooth') curve = CURVE.smooth;
  else if (Array.isArray(t.curve)) {
    curve = CURVE.bezier;
    bezier = { bezier: t.curve.slice() };
  }
  return {
    index: 0,
    from: FROM_GROUP,
    fromGroup: -1,
    to: leaf(t.to),
    conditions: (t.conditions ?? []).map((c) => compileCondition(c, inputs[inputIndex.get(c.input)])),
    exitTime: t.exitTime ?? -1,
    duration: t.duration ?? 0,
    normalizedDuration: t.durationUnit === 'normalized',
    offset: t.offset ?? 0,
    curve,
    bezier,
    inertialize: t.mode === 'inertialize',
    syncMarkers: t.syncMarkers ?? false,
    interrupt: INTERRUPT[t.interrupt ?? 'none'],
    ordered: t.orderedInterruption ?? true,
    self: t.self ?? false,
    actions: actions(t.actions),
  };
}

function compileCondition(c, input) {
  switch (input.type) {
    case INPUT.bool:
      return { kind: COND.bool, slot: input.slot, op: OP['=='], value: c.value === false ? 0 : 1 };
    case INPUT.trigger:
      return { kind: COND.trigger, slot: input.slot, op: OP['=='], value: 1 };
    case INPUT.number:
      return { kind: COND.number, slot: input.slot, op: OP[c.op], value: c.value };
    case INPUT.enum:
      return { kind: COND.enum, slot: input.slot, op: OP[c.op], value: input.values.indexOf(c.value) };
    default:
      return { kind: COND[c.component], slot: input.slot, op: OP[c.op], value: c.value };
  }
}

/** An input's value as slot numbers (bool 0/1, enum index, vector2 [x, y]); numbers are clamped. */
export function inputValue(input, value) {
  switch (input.type) {
    case INPUT.bool:
      return [value ? 1 : 0];
    case INPUT.number:
      return [clamp(value, input.min, input.max)];
    case INPUT.enum:
      return [input.values.indexOf(value)];
    case INPUT.vector2:
      return [value[0], value[1]];
    default:
      return [1];
  }
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Whether condition `c` holds for the input values `v` (a Float64Array of slots). */
export function conditionHolds(c, v) {
  let x;
  switch (c.kind) {
    case COND.length:
      x = Math.hypot(v[c.slot], v[c.slot + 1]);
      break;
    case COND.y:
      x = v[c.slot + 1];
      break;
    default:
      x = v[c.slot];
  }
  switch (c.op) {
    case 0:
      return x === c.value;
    case 1:
      return x !== c.value;
    case 2:
      return x < c.value;
    case 3:
      return x <= c.value;
    case 4:
      return x > c.value;
    default:
      return x >= c.value;
  }
}

/** The blend factor of a transition at progress `t` (0..1). */
export function transitionCurve(tr, t) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  if (tr.curve === CURVE.smooth) return t * t * (3 - 2 * t);
  if (tr.curve === CURVE.bezier) return ease(tr.bezier, t);
  return t;
}
