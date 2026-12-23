// SPDX-License-Identifier: MIT OR Apache-2.0
// State machines: the reference runtime. `compileMachine` turns a machine as stored (names,
// defaults left out; see machinedata.js and docs/state-machines-format.md) into flat, index-based
// data, so playback never looks anything up by name. The Rust, C++, C# and Python runtimes compile
// the same way and must match this file frame by frame.

import { directionalWeights, directions, freeformWeights, triangulate } from './blend2d.js';
import { ease } from './curve.js';
import { ANY, MACHINE_VERSION, formatProblems, validateStateMachines } from './machinedata.js';
import { Inertia, PoseFrame, PoseMix } from './posemix.js';
import { eventData, remEuclid } from './state.js';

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
    const input = { name: def.name, type, slot: slots, min: -Infinity, max: Infinity, values: null, default: [0], buffer: def.buffer ?? 0 };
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
    const states = l.states.map((s, i) => compileState(s, i, { animationIndex, inputOf, groupIndex, actions }));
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

function compileState(s, index, { animationIndex, inputOf, groupIndex, actions }) {
  const type = STATE[s.type];
  const state = {
    name: s.name,
    index,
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
    // Triangles (freeform) or sorted directions, computed once (blend2d.js).
    state.at = state.points.map((p) => p.at);
    state.blend = state.directional ? directions(state.at) : triangulate(state.at);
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
    window: t.window ? t.window.slice() : null,
    weight: t.weight ?? 0,
    repeat: t.repeat ?? true,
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

// ---- Playback ----

/**
 * The clock of one playing state: where it is and how far it moved in the last update.
 * `time` is the state's own seconds (speed applied); `phase` the shared normalised time of a
 * synced blend state; `pointTimes` the seconds of each point of an unsynced one. `n0`/`n1` are the
 * normalised time before and after the last update (for exit times).
 */
class StateTrack {
  constructor(state) {
    this.state = state;
    this.time = 0;
    this.lastTime = 0;
    this.phase = 0;
    this.lastPhase = 0;
    this.pointTimes = null;
    this.lastPointTimes = null;
    this.weights = new Float64Array(state.points.length);
    this.n0 = 0;
    this.n1 = 0;
    /** True until the first advance: events exactly at the start time fire then. */
    this.fresh = true;
  }
}

/** The seed the next machine made without one gets. */
let nextSeed = 1;

/**
 * One character's state machine: input values and, per layer, the current state and transition.
 *
 *   const machine = new StateMachine(skeleton, 'hero');
 *   machine.set('speed', 0.7); machine.fire('jump');
 *   machine.update(dt); machine.apply(pose);
 *
 * Listeners (see `addListener`) hear state changes and event keys in the order the format
 * documents (docs/state-machines-format.md).
 */
export class StateMachine {
  /**
   * `machine` is a machine name (default: the first), or data from `compileMachine`. `seed` starts its
   * random picks (see `setSeed`): by default each machine made gets the next number, so a crowd of
   * the same character does not move alike.
   */
  constructor(sk, machine, seed = nextSeed++) {
    this.sk = sk;
    this.data = typeof machine === 'object' && machine !== null ? machine : compileMachine(sk, machine);
    this.listeners = [];
    this.values = new Float64Array(this.data.slots);
    /** Per input slot: the update a trigger was fired for (-1 = not set); it resets after that update. */
    this.triggerStamp = new Float64Array(this.data.slots);
    /** Per input slot: the seconds a fired trigger still waits for a transition (its buffer). */
    this.triggerLeft = new Float64Array(this.data.slots);
    /** Per input slot: 1 once a transition used the trigger (kept until it is fired again). */
    this.triggerUsed = new Uint8Array(this.data.slots);
    /** Updates done so far. */
    this.updates = 0;
    /** Seconds since the last `apply`, simulated by physics constraints then. */
    this.physicsDelta = 0;
    this.mix = new PoseMix();
    /** Whether a transition inertializes: then each layer keeps its last two results (for velocity). */
    this.inertial = this.data.layers.some((l) => l.transitions.some((t) => t.inertialize));
    /** Per animation: its markers sorted by time (equal times keep their order), for sync markers. */
    this.markers = sk.animations.map((a) => (a.markers ?? []).map((m, i) => ({ time: m.time, name: m.name, i })).sort((x, y) => x.time - y.time || x.i - y.i));
    this.setSeed(seed);
    this.reset();
  }

  /**
   * Starts the random picks from `seed` (a whole number, 0 to 2^32 - 1): the same seed, inputs and
   * updates give the same picks in every runtime. `reset` starts from it again.
   */
  setSeed(seed) {
    this.seed = seed >>> 0;
    /** The generator's state. */
    this.random = this.seed;
  }

  /** The next random number, 0 up to 1 (mulberry32: 32-bit integer steps, alike in every runtime). */
  nextRandom() {
    this.random = (this.random + 0x6d2b79f5) >>> 0;
    let x = this.random;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }

  /** Back to the start: default inputs, every layer at its entry (entered on the next update). */
  reset() {
    this.random = this.seed;
    /** Per layer and transition: 1 for the last one picked at random among those with its `from`. */
    this.picked = this.data.layers.map((l) => new Uint8Array(l.transitions.length));
    for (const input of this.data.inputs) {
      for (let k = 0; k < input.default.length; k++) this.values[input.slot + k] = input.default[k];
    }
    this.triggerStamp.fill(-1);
    this.triggerLeft.fill(0);
    this.triggerUsed.fill(0);
    // `result` is the layer's pose before its weight and mask, kept from the last `apply` (an
    // interrupted transition blends from it).
    // `travel` is the path of transition indices still to take (see `travel`).
    // `prevResult` is the one before it and `resultDt` the seconds between them (inertialization only).
    this.layers = this.data.layers.map((data) => ({ data, current: null, transition: null, result: null, prevResult: null, resultDt: 0, travel: null }));
    this.started = false;
  }

  /**
   * Listens for `stateEnter(layer, state)`, `stateExit(layer, state)`,
   * `transitionStart(layer, from, to)`, `transitionEnd(layer, from, to)` and
   * `event(layer, state, event)` (names; `event` shaped as AnimationState's). Returns a remover.
   */
  addListener(listener) {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  notify(kind, a, b, c) {
    for (const l of this.listeners) l[kind]?.(a, b, c);
  }

  /** Compiled data of an input, or null. */
  input(name) {
    const i = this.data.inputIndex.get(name);
    return i === undefined ? null : this.data.inputs[i];
  }

  /**
   * Sets an input: true/false, a number (clamped to its range), an enum value's name, [x, y], or
   * true for a trigger (same as `fire`). Returns false, changing nothing, for an unknown input or
   * a value of the wrong kind.
   */
  set(name, value) {
    const input = this.input(name);
    if (!input) return false;
    switch (input.type) {
      case INPUT.bool:
        if (typeof value !== 'boolean') return false;
        break;
      case INPUT.number:
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        break;
      case INPUT.trigger:
        return value === true ? this.fire(name) : false;
      case INPUT.enum:
        if (!input.values.includes(value)) return false;
        break;
      case INPUT.vector2:
        if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)) return false;
        break;
    }
    const v = inputValue(input, value);
    for (let k = 0; k < v.length; k++) this.values[input.slot + k] = v[k];
    return true;
  }

  /** An input's value as `set` takes it (a trigger: whether it is set); undefined if unknown. */
  get(name) {
    const input = this.input(name);
    if (!input) return undefined;
    const v = this.values[input.slot];
    switch (input.type) {
      case INPUT.bool:
      case INPUT.trigger:
        return v !== 0;
      case INPUT.enum:
        return input.values[v];
      case INPUT.vector2:
        return [v, this.values[input.slot + 1]];
      default:
        return v;
    }
  }

  /**
   * Fires a trigger: it stays set until the end of the next update or, with a buffer, until a
   * transition uses it or the buffer's seconds have passed. False if not a trigger.
   */
  fire(name) {
    const input = this.input(name);
    if (!input || input.type !== INPUT.trigger) return false;
    this.setTrigger(input, this.updates);
    return true;
  }

  /** Sets a trigger, for update `stamp` and as long after it as its buffer lasts. */
  setTrigger(input, stamp) {
    this.values[input.slot] = 1;
    this.triggerStamp[input.slot] = stamp;
    this.triggerLeft[input.slot] = input.buffer;
    this.triggerUsed[input.slot] = 0;
  }

  /** Name of a layer's current state (the target while a transition blends). */
  currentState(layer = 0) {
    const l = this.layerAt(layer);
    if (!l) return null;
    return l.current ? l.current.state.name : l.data.states[l.data.entry].name;
  }

  /** The transition blending on a layer, or null: { from, to, progress (0..1) }. */
  transitionOf(layer = 0) {
    const l = this.layerAt(layer);
    const t = l?.transition;
    if (!t) return null;
    return { from: t.sourceState.name, to: l.current.state.name, progress: Math.min(1, t.elapsed / t.duration) };
  }

  /** A layer by index or name. */
  layerAt(layer) {
    return typeof layer === 'number' ? this.layers[layer] : this.layers.find((l) => l.data.name === layer);
  }

  /** A layer's weight now: its weight times its weight input (clamped to 0..1). */
  layerWeight(l) {
    const d = l.data;
    if (d.weightInput < 0) return d.weight;
    const v = this.values[this.data.inputs[d.weightInput].slot];
    return d.weight * (v < 0 ? 0 : v > 1 ? 1 : v);
  }

  /** Advances by `dt` seconds: plays states, fires events and takes transitions. */
  update(dt) {
    this.physicsDelta += dt;
    if (!this.started) {
      this.started = true;
      for (const l of this.layers) this.enter(l, l.data.entry, 0);
    }
    for (const l of this.layers) {
      const name = l.data.name;
      const tr = l.transition;
      // 1. Advance.
      this.advance(l.current, dt);
      if (tr) {
        tr.elapsed += dt;
        if (!tr.frozen) this.advance(tr.source, dt);
      }
      // 2. Events: the source's, then the target's.
      if (this.layerWeight(l) > 0) {
        if (tr && !tr.frozen) this.fireEvents(name, tr.source);
        this.fireEvents(name, l.current);
      } else {
        if (tr) tr.source.fresh = false;
        l.current.fresh = false;
      }
      // 3. Finish.
      if (tr && tr.elapsed >= tr.duration) {
        l.transition = null;
        this.notify('transitionEnd', name, tr.sourceState.name, l.current.state.name);
        this.exit(l, tr.sourceState);
      }
      // 4. Choose (or take the next step of a travel).
      if (l.travel) {
        const step = l.data.transitions[l.travel[0]];
        if (!l.transition && exitTimeMet(step, l.current)) {
          l.travel.shift();
          if (l.travel.length === 0) l.travel = null;
          this.take(l, step);
        }
      } else {
        const next = this.choose(l);
        if (next) {
          // The triggers it waited for are spent (before its actions, which may fire them again).
          for (const c of next.conditions) if (c.kind === COND.trigger) this.triggerUsed[c.slot] = 1;
          this.take(l, next);
        }
      }
    }
    // Triggers set before this update reset now, unless their buffer keeps them waiting.
    for (const input of this.data.inputs) {
      if (input.type !== INPUT.trigger) continue;
      const stamp = this.triggerStamp[input.slot];
      if (stamp >= 0 && stamp <= this.updates) {
        const left = (this.triggerLeft[input.slot] -= dt);
        if (left > 0 && !this.triggerUsed[input.slot]) continue;
        this.values[input.slot] = 0;
        this.triggerStamp[input.slot] = -1;
      }
    }
    this.updates++;
  }

  /** Makes state `state` (index) current on layer `l`, at normalised time `offset`. */
  enter(l, state, offset) {
    const track = new StateTrack(l.data.states[state]);
    this.weigh(track);
    this.seek(track, offset);
    l.current = track;
    this.notify('stateEnter', l.data.name, track.state.name);
    this.runActions(track.state.enter, l.data.name, track.state.name);
    return track;
  }

  exit(l, state) {
    this.notify('stateExit', l.data.name, state.name);
    this.runActions(state.exit, l.data.name, state.name);
  }

  /** The first transition of layer `l` that may fire now, or null. */
  choose(l) {
    const d = l.data;
    const current = l.current;
    const active = l.transition;
    // While a picked transition blends, the others of its pick stay out.
    const able = (tr, track) => !(active && (tr === active.tr || (tr.weight > 0 && active.tr.weight > 0 && sameFrom(tr, active.tr)))) && this.canTake(tr, current.state, track);
    const check = (list, track, limit = list.length) => {
      for (let i = 0; i < limit; i++) {
        const tr = d.transitions[list[i]];
        if (!able(tr, track)) continue;
        // A weight: one of the weighted transitions that may fire now is picked at random.
        return tr.weight > 0 ? this.pick(l, tr, list.slice(i, limit).map((k) => d.transitions[k]).filter((t) => t.weight > 0 && able(t, track))) : tr;
      }
      return null;
    };
    let found = check(d.any, current);
    if (found) return found;
    if (!active) {
      for (const g of current.state.groups) if ((found = check(d.groups[g].transitions, current))) return found;
      return check(current.state.transitions, current);
    }
    // While blending, only what the transition's interruption source allows.
    const source = () => {
      if (active.frozen) return null;
      const list = active.sourceState.transitions;
      const at = list.indexOf(active.tr.index);
      return check(list, active.source, active.tr.ordered && at >= 0 ? at : list.length);
    };
    const target = () => check(current.state.transitions, current);
    switch (active.tr.interrupt) {
      case INTERRUPT.source:
        return source();
      case INTERRUPT.target:
        return target();
      case INTERRUPT.sourceThenTarget:
        return source() ?? target();
      case INTERRUPT.targetThenSource:
        return target() ?? source();
      default:
        return null;
    }
  }

  /** Picks one of `list` (transitions with a weight that may fire now, `first` among them) by weight. */
  pick(l, first, list) {
    const picked = this.picked[this.layers.indexOf(l)];
    // One that does not repeat sits out when it was the last one picked, if there is another.
    if (list.length > 1) list = list.filter((t) => t.repeat || !picked[t.index]);
    let chosen = list[list.length - 1];
    if (list.length > 1) {
      let total = 0;
      for (const t of list) total += t.weight;
      let r = this.nextRandom() * total;
      for (const t of list) {
        r -= t.weight;
        if (r < 0) {
          chosen = t;
          break;
        }
      }
    }
    for (const t of l.data.transitions) if (sameFrom(t, first)) picked[t.index] = t === chosen ? 1 : 0;
    return chosen;
  }

  /** Whether transition `tr` may fire: its conditions, exit time and window (measured on `track`) hold. */
  canTake(tr, currentState, track) {
    if (tr.from < 0 && !tr.self && tr.to === currentState.index) return false;
    for (const c of tr.conditions) if (!conditionHolds(c, this.values)) return false;
    return exitTimeMet(tr, track) && windowOpen(tr, track);
  }

  /**
   * Walks layer `layer` to `state` (a state or group name) along the fewest transitions, ignoring
   * their conditions and windows; each step waits for its exit time and for the step before to finish
   * blending. Other transitions are not checked meanwhile. Returns false, changing nothing, when
   * there is no path. `setState` or another `travel` cancels it.
   */
  travel(layer, state) {
    const l = this.layerAt(layer);
    if (!l) return false;
    const goal = this.resolve(l, state);
    if (goal < 0) return false;
    const d = l.data;
    const start = l.current ? l.current.state.index : d.entry;
    if (start === goal) {
      l.travel = null;
      return true;
    }
    // Breadth-first: the first path found is the shortest; ties go to the earlier transition.
    const came = new Map([[start, null]]);
    const queue = [start];
    while (queue.length) {
      const s = queue.shift();
      const st = d.states[s];
      const lists = [d.any, ...st.groups.map((g) => d.groups[g].transitions), st.transitions];
      for (const list of lists) {
        for (const i of list) {
          const tr = d.transitions[i];
          if (tr.from < 0 && !tr.self && tr.to === s) continue;
          if (came.has(tr.to)) continue;
          came.set(tr.to, [s, i]);
          if (tr.to === goal) {
            const path = [];
            for (let at = goal; came.get(at); at = came.get(at)[0]) path.unshift(came.get(at)[1]);
            l.travel = path;
            return true;
          }
          queue.push(tr.to);
        }
      }
    }
    return false;
  }

  /**
   * Switches layer `layer` to `state` (a state or group name) now, outside the graph: a cut, or a
   * crossfade over `duration` seconds. Callbacks are as for a transition. Cancels a travel.
   * Returns false for an unknown layer or state.
   */
  setState(layer, state, duration = 0) {
    const l = this.layerAt(layer);
    if (!l) return false;
    const to = this.resolve(l, state);
    if (to < 0) return false;
    l.travel = null;
    if (!this.started) {
      // Before the first update: start there instead of at the entry.
      this.started = true;
      for (const other of this.layers) this.enter(other, other === l ? to : other.data.entry, 0);
      return true;
    }
    this.take(l, { ...FORCED, to, duration: Math.max(0, duration) });
    return true;
  }

  /** Index of the state a state or group name means on layer `l`, or -1. */
  resolve(l, name) {
    const d = l.data;
    const s = d.states.findIndex((st) => st.name === name);
    if (s >= 0) return s;
    const g = d.groups.find((gr) => gr.name === name);
    return g ? g.entry : -1;
  }

  /** Starts transition `tr` on layer `l`. */
  take(l, tr) {
    const name = l.data.name;
    const from = l.current;
    const old = l.transition;
    if (old) {
      // Interrupted: the old transition ends now and its source stops.
      l.transition = null;
      this.notify('transitionEnd', name, old.sourceState.name, from.state.name);
      this.exit(l, old.sourceState);
    }
    const to = l.data.states[tr.to];
    this.notify('transitionStart', name, from.state.name, to.name);
    this.runActions(tr.actions, name, from.state.name);
    const duration = tr.normalizedDuration ? tr.duration * trackLength(this.sk, from) : tr.duration;
    const track = this.enter(l, tr.to, tr.offset);
    if (tr.syncMarkers) this.syncToMarkers(from, track);
    if (duration > 0 && tr.inertialize) {
      // Only the target plays; the offset from the last result is measured on the next apply.
      l.transition = { tr, source: from, sourceState: from.state, elapsed: 0, duration, frozen: true, frame: null, inertia: null };
    } else if (duration > 0) {
      // An interrupted transition's pose, as last applied, is the new source.
      const frame = old && l.result ? new PoseFrame().copy(l.result) : null;
      l.transition = { tr, source: from, sourceState: from.state, elapsed: 0, duration, frozen: old !== null, frame };
    } else {
      this.notify('transitionEnd', name, from.state.name, to.name);
      this.exit(l, from.state);
    }
  }

  runActions(actions, layer, state) {
    for (const a of actions) {
      if (a.type === ACTION.event) {
        const key = { name: a.name, time: 0, int: a.int, float: a.float, string: a.string };
        this.notify('event', layer, state, eventData(this.sk, key, 0));
        continue;
      }
      const input = this.data.inputs[a.input];
      // Fired during this update: set until the end of the next one (and its buffer starts then).
      if (a.type === ACTION.fire) this.setTrigger(input, this.updates + 1);
      else for (let k = 0; k < a.value.length; k++) this.values[input.slot + k] = a.value[k];
    }
  }

  /**
   * Resets `pose` to the setup pose, applies every layer in order and updates world transforms
   * (constraints and physics included). Call after `update`.
   */
  apply(pose) {
    const sk = this.sk;
    pose.reset(sk);
    const dt = this.physicsDelta;
    pose.physicsDelta = dt;
    this.physicsDelta = 0;
    const names = pose.constraintList.map((c) => c.name);
    const mix = this.mix;
    for (const l of this.layers) {
      if (!l.current) continue;
      const additive = l.data.additive;
      mix.begin(pose);
      const tr = l.transition;
      if (tr && tr.tr.inertialize) {
        this.contribute(pose, l.current, 1, additive);
        tr.inertia ??= new Inertia().begin(mix.result, l.result, l.prevResult, l.resultDt, tr.duration);
        tr.inertia.apply(mix.result, tr.elapsed);
      } else if (tr) {
        const w = transitionCurve(tr.tr, tr.elapsed / tr.duration);
        if (!tr.frozen) this.contribute(pose, tr.source, 1 - w, additive);
        else if (tr.frame) mix.add(tr.frame, 1 - w);
        this.contribute(pose, l.current, w, additive);
      } else {
        this.contribute(pose, l.current, 1, additive);
      }
      if (this.inertial) {
        const older = l.prevResult;
        l.prevResult = l.result;
        l.result = older;
        l.resultDt = dt;
      }
      (l.result ??= new PoseFrame()).copy(mix.result);
      mix.write(pose, sk, this.layerWeight(l), l.data.mask, names);
    }
    pose.updateWorld(sk);
  }

  /** Adds a playing state's animations to the layer mix, scaled by `a`. */
  contribute(pose, track, a, additive) {
    if (!(a > 0)) return;
    const st = track.state;
    const sk = this.sk;
    const mix = this.mix;
    if (st.type === STATE.animation) {
      const anim = sk.animations[st.animation];
      if (!anim) return;
      mix.base.restore(pose);
      pose.apply(sk, anim, sampleTime(anim, track.time, st.loop), 1, additive);
      mix.add(pose, a);
      return;
    }
    for (let i = 0; i < st.points.length; i++) {
      const w = track.weights[i];
      const anim = sk.animations[st.points[i].animation];
      if (!(w > 0) || !anim) continue;
      const time = st.sync === SYNC.normalized ? track.phase * anim.duration : track.pointTimes[i];
      mix.base.restore(pose);
      pose.apply(sk, anim, sampleTime(anim, time, st.loop), 1, additive);
      mix.add(pose, a * w);
    }
  }

  /** Blend weights of a track's points from the current input values. */
  weigh(track) {
    const st = track.state;
    const w = track.weights;
    if (st.type === STATE.blend1d) blend1dWeights(st.points, this.values[this.data.inputs[st.input].slot], w);
    else if (st.type === STATE.blend2d) {
      const slot = this.data.inputs[st.input].slot;
      const x = this.values[slot];
      const y = this.values[slot + 1];
      if (st.directional) directionalWeights(st.blend, x, y, w);
      else freeformWeights(st.at, st.blend, x, y, w);
    } else if (st.type === STATE.direct) {
      let sum = 0;
      for (let i = 0; i < w.length; i++) {
        const v = this.values[this.data.inputs[st.points[i].input].slot];
        sum += w[i] = v < 0 ? 0 : v > 1 ? 1 : v;
      }
      if (sum > 1) for (let i = 0; i < w.length; i++) w[i] /= sum;
    }
  }

  /** Puts a new track at normalised time `n`. */
  seek(track, n) {
    const st = track.state;
    const length = trackLength(this.sk, track);
    track.phase = track.lastPhase = n;
    track.time = track.lastTime = n * length;
    if (st.points.length && st.sync !== SYNC.normalized) {
      track.pointTimes = st.points.map((p) => n * this.duration(p.animation));
      if (st.sync === SYNC.markers) this.alignPoints(track);
      track.lastPointTimes = track.pointTimes.slice();
    }
    track.n0 = track.n1 = n;
  }

  duration(animation) {
    return this.sk.animations[animation]?.duration ?? 0;
  }

  /** A state's speed now: its speed times its speed input. */
  speedOf(st) {
    return st.speedInput < 0 ? st.speed : st.speed * this.values[this.data.inputs[st.speedInput].slot];
  }

  advance(track, dt) {
    const st = track.state;
    this.weigh(track);
    const step = dt * this.speedOf(st);
    track.n0 = track.n1;
    track.lastTime = track.time;
    track.lastPhase = track.phase;
    track.time += step;
    const length = trackLength(this.sk, track);
    if (st.points.length && st.sync === SYNC.normalized) {
      if (length > 0) track.phase += step / length;
      track.n1 = length > 0 ? track.phase : 1;
      return;
    }
    if (st.points.length) {
      for (let i = 0; i < track.pointTimes.length; i++) {
        track.lastPointTimes[i] = track.pointTimes[i];
        track.pointTimes[i] += step;
      }
      // Markers: the heaviest point plays on; the others take its marker phase.
      if (st.sync === SYNC.markers) this.alignPoints(track);
    }
    track.n1 = length > 0 ? track.time / length : 1;
  }

  /** The animation a track follows and its clock: its own, or its heaviest point's. Null for none. */
  leaderOf(track) {
    const st = track.state;
    if (st.type === STATE.animation) return st.animation >= 0 ? { animation: st.animation, time: track.time, point: -1 } : null;
    const i = heaviest(track.weights);
    if (i < 0) return null;
    const animation = st.points[i].animation;
    const time = st.sync === SYNC.normalized ? track.phase * this.duration(animation) : track.pointTimes[i];
    return { animation, time, point: i };
  }

  /**
   * Where animation `animation` is between its markers at `time`: the last marker passed (by name)
   * and how far it is towards the next (0..1). Null without markers, or before the first marker of a
   * once-playing animation.
   */
  markerPhase(animation, time, loop) {
    const list = this.markers[animation];
    if (!list?.length) return null;
    const d = this.duration(animation);
    const t = sampleTime(this.sk.animations[animation], time, loop);
    let k = -1;
    for (let i = 0; i < list.length; i++) if (list[i].time <= t) k = i;
    let from;
    let to;
    if (k < 0) {
      if (!loop) return null;
      k = list.length - 1;
      from = list[k].time - d;
      to = list[0].time;
    } else {
      from = list[k].time;
      to = k + 1 < list.length ? list[k + 1].time : loop ? list[0].time + d : d;
    }
    return { name: list[k].name, f: to > from ? (t - from) / (to - from) : 0 };
  }

  /** The time in `animation` at marker phase `phase` (its first marker of that name), or null. */
  markerTime(animation, phase, loop) {
    const list = this.markers[animation];
    const q = list ? list.findIndex((m) => m.name === phase.name) : -1;
    if (q < 0) return null;
    const d = this.duration(animation);
    const from = list[q].time;
    const to = q + 1 < list.length ? list[q + 1].time : loop ? list[0].time + d : d;
    return from + phase.f * (to - from);
  }

  /** Starts `track` at the marker phase `from` is at (a transition with syncMarkers). */
  syncToMarkers(from, track) {
    const src = this.leaderOf(from);
    const dst = this.leaderOf(track);
    if (!src || !dst) return;
    const phase = this.markerPhase(src.animation, src.time, from.state.loop);
    const time = phase && this.markerTime(dst.animation, phase, track.state.loop);
    const d = this.duration(dst.animation);
    if (time === null || time === undefined || !(d > 0)) return;
    this.seek(track, time / d);
  }

  /** A blend with sync "markers": every point takes the heaviest point's marker phase (else its normalised time). */
  alignPoints(track) {
    const lead = this.leaderOf(track);
    if (!lead) return;
    const st = track.state;
    const d = this.duration(lead.animation);
    const phase = this.markerPhase(lead.animation, lead.time, st.loop);
    for (let i = 0; i < st.points.length; i++) {
      if (i === lead.point) continue;
      const animation = st.points[i].animation;
      const time = phase && this.markerTime(animation, phase, st.loop);
      track.pointTimes[i] = time !== null && time !== undefined ? time : d > 0 ? (lead.time / d) * this.duration(animation) : 0;
    }
  }

  /** Fires a track's event keys passed in the last update. Blend states fire from their heaviest point. */
  fireEvents(layer, track) {
    const st = track.state;
    const fresh = track.fresh;
    track.fresh = false;
    let animation;
    let from;
    let to;
    if (st.type === STATE.animation) {
      animation = st.animation;
      from = track.lastTime;
      to = track.time;
    } else if (st.points.length) {
      const i = heaviest(track.weights);
      if (i < 0) return;
      animation = st.points[i].animation;
      if (st.sync !== SYNC.normalized) {
        from = track.lastPointTimes[i];
        to = track.pointTimes[i];
      } else {
        const d = this.duration(animation);
        from = track.lastPhase * d;
        to = track.phase * d;
      }
    } else return;
    const anim = this.sk.animations[animation];
    // Playing backwards fires nothing, as with AnimationState.
    if (!anim || anim.events.length === 0 || to < from) return;
    const d = anim.duration;
    const fire = (t0, t1, loop, inclusive) => {
      for (const e of anim.events) {
        if ((e.time > t0 || (inclusive && e.time === t0)) && e.time <= t1) this.notify('event', layer, st.name, eventData(this.sk, e, loop));
      }
    };
    if (!st.loop || d <= 0) {
      fire(from, Math.min(to, d), 0, fresh);
      return;
    }
    const startLoop = Math.floor(Math.max(from, 0) / d);
    const endLoop = Math.floor(to / d);
    for (let loop = startLoop; loop <= endLoop; loop++) {
      const t0 = loop === startLoop ? from - loop * d : 0;
      const t1 = loop === endLoop ? to - loop * d : d;
      fire(t0, t1, loop, loop === startLoop ? fresh : true);
    }
  }
}

/** A transition `setState` makes up: no conditions, a linear crossfade, no actions. */
const FORCED = Object.freeze({
  index: -1,
  from: FROM_ANY,
  fromGroup: -1,
  to: 0,
  conditions: [],
  exitTime: -1,
  window: null,
  weight: 0,
  repeat: true,
  duration: 0,
  normalizedDuration: false,
  offset: 0,
  curve: CURVE.linear,
  bezier: null,
  inertialize: false,
  syncMarkers: false,
  interrupt: INTERRUPT.none,
  ordered: true,
  self: true,
  actions: [],
});

/** Whether two transitions leave from the same place (a state, a group or any). */
export const sameFrom = (a, b) => a.from === b.from && a.fromGroup === b.fromGroup;

/** Whether a transition's exit time (if it has one) is met by `track` in the last update. */
export function exitTimeMet(tr, track) {
  if (tr.exitTime < 0) return true;
  const e = tr.exitTime;
  if (track.state.loop && e < 1) return Math.floor(track.n0 - e) < Math.floor(track.n1 - e);
  return track.n1 >= e;
}

/**
 * Whether a transition's window (if it has one) is open: some of what `track` played in the last
 * update is inside it, so a long frame cannot jump over a short window. In a looping state it opens
 * in every loop; a state that plays once holds its end, so a window up to 1 stays open there.
 */
export function windowOpen(tr, track) {
  if (!tr.window) return true;
  let lo = Math.min(track.n0, track.n1);
  let hi = Math.max(track.n0, track.n1);
  let end = tr.window[1];
  if (track.state.loop) {
    end += Math.floor(hi - tr.window[0]);
  } else {
    lo = clamp(lo, 0, 1);
    hi = clamp(hi, 0, 1);
    if (hi < tr.window[0]) return false;
  }
  return end > lo || end >= hi;
}

/** Where in `anim` a clock at `time` seconds is: wrapped when looping, else held at the ends. */
function sampleTime(anim, time, loop) {
  const d = anim.duration;
  if (loop && d > 0) return remEuclid(time, d);
  return time < 0 ? 0 : time > d ? d : time;
}

/** Index of the largest weight (the first on a tie), or -1 when every weight is 0. */
function heaviest(w) {
  let best = -1;
  for (let i = 0; i < w.length; i++) if (w[i] > 0 && (best < 0 || w[i] > w[best])) best = i;
  return best;
}

/** 1D blend weights for input `x` over points sorted by `at`, written into `out`. */
export function blend1dWeights(points, x, out) {
  out.fill(0);
  const n = points.length;
  if (x <= points[0].at) {
    out[0] = 1;
    return out;
  }
  if (x >= points[n - 1].at) {
    out[n - 1] = 1;
    return out;
  }
  for (let i = 0; i < n - 1; i++) {
    const a = points[i].at;
    const b = points[i + 1].at;
    if (x === a) {
      out[i] = 1;
      return out;
    }
    if (x < b) {
      const t = (x - a) / (b - a);
      out[i] = 1 - t;
      out[i + 1] = t;
      return out;
    }
  }
  out[n - 1] = 1;
  return out;
}

/** Length in seconds of a playing state: its animation's, or its points' weighted average. */
export function trackLength(sk, track) {
  const st = track.state;
  if (st.type === STATE.animation) return sk.animations[st.animation]?.duration ?? 0;
  let sum = 0;
  let wsum = 0;
  for (let i = 0; i < st.points.length; i++) {
    const w = track.weights[i];
    if (w > 0) {
      sum += w * (sk.animations[st.points[i].animation]?.duration ?? 0);
      wsum += w;
    }
  }
  return wsum > 0 ? sum / wsum : 0;
}
