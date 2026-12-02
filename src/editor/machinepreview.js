// SPDX-License-Identifier: MIT OR Apache-2.0
// Previewing a state machine in the editor: the State machine panel's play button runs the machine
// on the document, and the viewport shows its pose (App.pose returns `pose` while it runs). The
// inputs are set from the panel; a log keeps what happened (states entered, transitions, events).
// Editing the machine while it runs rebuilds it, keeping the input values and the states the layers
// were in, so a change shows at once. No DOM: unit-tested in Node.

import { formatProblems, validateStateMachines } from '../core/machinedata.js';
import { Pose } from '../core/pose.js';
import { INPUT, StateMachine } from '../core/statemachine.js';

/** Entries kept in the log. */
const LOG_SIZE = 60;

export class MachinePreview {
  constructor() {
    /** The machine previewed (a name), or null when the preview is off. */
    this.machine = null;
    /** The running machine, or null (off, or it does not compile: see `error`). */
    this.sm = null;
    /** Why the machine does not run: a list of problems, or null. */
    this.error = null;
    /** The pose shown, or null. */
    this.pose = null;
    this.paused = false;
    this.speed = 1;
    /** Seconds run since the start. */
    this.time = 0;
    /** Input values set from the panel, by name (triggers are not kept). */
    this.values = new Map();
    /** What happened, newest last: { time, kind, text }. `logCount` counts every entry ever added. */
    this.log = [];
    this.logCount = 0;
    this.doc = null;
    this.version = -1;
  }

  get on() {
    return this.machine !== null;
  }

  /** Starts previewing machine `name` of `doc` (from its entry states, with default inputs). */
  start(doc, name, version = 0) {
    this.machine = name;
    this.values.clear();
    this.log = [];
    this.time = 0;
    this.paused = false;
    this.build(doc, version, false);
  }

  stop() {
    this.machine = null;
    this.sm = null;
    this.pose = null;
    this.error = null;
    this.doc = null;
  }

  /** Back to the entry states and the inputs' defaults. */
  restart() {
    if (!this.on) return;
    this.values.clear();
    this.time = 0;
    this.add('restart', '—');
    this.build(this.doc, this.version, false);
  }

  /**
   * (Re)builds the machine from the document. With `keep`, input values and each layer's state carry
   * over (by name) from the machine that ran.
   */
  build(doc, version, keep = true) {
    const old = keep ? this.sm : null;
    this.doc = doc;
    this.version = version;
    this.sm = null;
    this.error = null;
    if (!doc.stateMachines?.machines?.some((m) => m?.name === this.machine)) {
      this.error = [`no state machine named '${this.machine}'`];
      this.pose = null;
      return;
    }
    try {
      this.sm = new StateMachine(doc, this.machine);
    } catch (e) {
      // The validator's messages say what to fix; other errors (2D blends) say it themselves.
      const own = formatProblems(validateStateMachines(doc.stateMachines, doc)).filter((p) => p.startsWith(`${this.machine} `) || p.startsWith(`${this.machine} ›`));
      this.error = own.length ? own : [e.message];
      this.pose = null;
      return;
    }
    for (const [name, value] of this.values) if (!this.sm.set(name, value)) this.values.delete(name);
    if (old) {
      // Start the layers in the states they were in, so editing does not throw the preview back
      // (quietly: the log keeps what the user did, not the rebuilds).
      for (const l of old.layers) {
        const name = l.current?.state.name;
        if (!name || !this.sm.layerAt(l.data.name) || this.sm.currentState(l.data.name) === name) continue;
        try {
          this.sm.setState(l.data.name, name);
        } catch {
          // The state is gone: the layer stays at its entry.
        }
      }
      if (!this.sm.started) this.sm.update(0);
      // …and at the time they were at (events at the state's start are not fired again).
      for (const l of old.layers) {
        const now = this.sm.layerAt(l.data.name);
        if (!l.current || now?.current?.state.name !== l.current.state.name) continue;
        const a = l.current;
        const b = now.current;
        for (const key of ['time', 'lastTime', 'phase', 'lastPhase', 'n0', 'n1', 'fresh']) b[key] = a[key];
        if (a.pointTimes && b.pointTimes?.length === a.pointTimes.length) b.pointTimes = a.pointTimes.slice();
        if (a.lastPointTimes && b.lastPointTimes?.length === a.lastPointTimes.length) b.lastPointTimes = a.lastPointTimes.slice();
      }
    }
    this.sm.addListener({
      stateEnter: (l, s) => this.add('enter', `${l} › ${s}`),
      transitionStart: (l, from, to) => this.add('transition', `${l} › ${from} → ${to}`),
      event: (l, s, e) => this.add('event', `${s} › ${e.name}`),
    });
    this.pose = new Pose(doc);
    this.sm.apply(this.pose);
  }

  add(kind, text) {
    this.log.push({ time: this.time, kind, text });
    this.logCount++;
    if (this.log.length > LOG_SIZE) this.log.splice(0, this.log.length - LOG_SIZE);
  }

  /** Runs the machine for `dt` seconds (wall time; scaled by `speed`), rebuilding it after an edit. */
  step(doc, version, dt) {
    if (!this.on) return;
    if (doc !== this.doc || version !== this.version) this.build(doc, version);
    if (!this.sm) return;
    const step = this.paused ? 0 : Math.min(dt, 0.1) * this.speed;
    this.time += step;
    this.sm.update(step);
    this.sm.apply(this.pose);
  }

  /** Sets an input (as StateMachine.set takes it); a trigger fires. Returns false if refused. */
  set(name, value) {
    if (!this.sm) return false;
    const input = this.sm.input(name);
    if (!input) return false;
    if (input.type === INPUT.trigger) return this.sm.fire(name);
    if (!this.sm.set(name, value)) return false;
    this.values.set(name, value);
    return true;
  }

  /** An input's current value, or undefined. */
  get(name) {
    return this.sm?.get(name);
  }

  /** Goes to state `state` of layer `layer` along the transitions (StateMachine.travel). */
  travel(layer, state) {
    if (!this.sm) return false;
    try {
      return this.sm.travel(layer, state);
    } catch {
      return false;
    }
  }

  /** What each layer is doing: [{ name, state, transition: { from, to, progress } | null, time, weight }]. */
  layers() {
    if (!this.sm) return [];
    return this.sm.layers.map((l, i) => ({
      name: l.data.name,
      state: this.sm.currentState(i),
      transition: this.sm.transitionOf(i),
      time: l.current ? l.current.n1 : 0,
      weight: this.sm.layerWeight(l),
    }));
  }
}
