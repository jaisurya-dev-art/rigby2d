// SPDX-License-Identifier: MIT OR Apache-2.0
// Previewing a state machine in the editor: the State machine panel's play button runs the machine
// on the document, and the viewport shows its pose (App.pose returns `pose` while it runs). The
// inputs are set from the panel; a log keeps what happened (states entered, transitions, events,
// and triggers that ran out unused, with the reason: machinewhy.js).
// Editing the machine while it runs rebuilds it, keeping the input values and the states the layers
// were in, so a change shows at once. No DOM: unit-tested in Node.
//
// The debugger: from Start (or Restart) the preview records a session, every update's seconds and
// every input set, trigger fired and travel, at the update it came before, and the seed of its random
// picks. A machine is deterministic, so replaying the session from the start reproduces any moment exactly: `seek`
// shows the pose and states at an earlier update, and the history (what each layer did per update)
// draws the timeline. After an edit the history is replayed with the edited machine when you next
// seek, so it shows what this machine does with the same inputs. Going on from an earlier moment
// (resuming, or setting an input) drops what came after it. Sessions save as files (`session`,
// `load`) in the golden tests' script format, so a session recorded here can become a runtime test.

import { formatProblems, validateStateMachines } from '../core/machinedata.js';
import { Pose } from '../core/pose.js';
import { t } from './i18n.js';
import { INPUT, StateMachine } from '../core/statemachine.js';
import { DropWatch, whyText } from './machinewhy.js';

/** Entries kept in the log. */
const LOG_SIZE = 60;
/** Updates recorded at most (two minutes at 60 frames a second); the preview runs on after that. */
export const MAX_STEPS = 7200;
/** `format` of a session file. */
export const SESSION_FORMAT = 'rigby2d-machine-session';
export const SESSION_VERSION = 1;

const isSeed = (n) => Number.isInteger(n) && n >= 0 && n < 2 ** 32;
const newSeed = () => Math.floor(Math.random() * 2 ** 32);

/** Runs one script operation ([frame, op, ...args]) on `sm`. Returns whether it was accepted. */
export function runOp(sm, op) {
  try {
    switch (op[1]) {
      case 'set':
        return sm.set(op[2], op[3]);
      case 'fire':
        return sm.fire(op[2]);
      case 'travel':
        return sm.travel(op[2], op[3]);
      case 'setState':
        return sm.setState(op[2], op[3], op[4] ?? 0);
      default:
        return false;
    }
  } catch {
    return false;
  }
}

/** What each layer of `sm` is in, as recorded per update: [state, from, to, progress] (no transition: from = null). */
function snapshot(sm) {
  return sm.layers.map((l, i) => {
    const tr = sm.transitionOf(i);
    return tr ? [tr.to, tr.from, tr.to, tr.progress] : [sm.currentState(i), null, null, 0];
  });
}

/** What a machine's behaviour depends on beyond animation keys (read live): its data and the rig's shape. */
function machineKey(doc) {
  return `${doc.bones.length}|${doc.slots.length}|${doc.animations.map((a) => a.name).join('\u0000')}|${JSON.stringify(doc.stateMachines ?? null)}`;
}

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
    /** Seconds run since the start (up to the moment shown). */
    this.time = 0;
    /** Input values set from the panel, by name (triggers are not kept). */
    this.values = new Map();
    /** What happened, newest last: { time, kind, text }. `logCount` counts every entry ever added. */
    this.log = [];
    this.logCount = 0;
    this.doc = null;
    this.version = -1;
    /** machineKey of the document the machine was built from. */
    this.key = '';
    /** Called with (pose, seconds) after each update's pose, or null (Play mode sets it). */
    this.adjust = null;
    /** The seed of the machine's random picks: a new one per session, kept to replay it. */
    this.seed = 1;
    /** Seconds of one update to run while paused (a frame step), or 0. */
    this.stepOnce = 0;
    /** Follows fired triggers, to log the ones no transition used. */
    this.drops = new DropWatch();
    this.clearSession();
  }

  get on() {
    return this.machine !== null;
  }

  /** Forgets the recorded session. */
  clearSession() {
    /** Seconds of each recorded update. */
    this.steps = [];
    /** Operations, [frame, op, ...args], each run before update `frame` (the golden script format). */
    this.script = [];
    /** Per recorded update: { time (after it), layers: [[state, from, to, progress]] }. */
    this.history = [];
    /** Event keys fired, for the timeline: { frame, text }. */
    this.events = [];
    /** Updates at which the machine was edited while the history was recorded. */
    this.edits = [];
    /** The update shown when looking back (0 = the start), or null when live. */
    this.cursor = null;
    /** Whether the history was recorded with a machine that has been edited since. */
    this.stale = false;
    /** Whether the session reached MAX_STEPS (the preview runs on without recording). */
    this.full = false;
    /** Something changed (an input, a travel) since the last update: a paused preview updates once. */
    this.pending = false;
    /** Whether the session is being replayed (the log stays quiet). */
    this.replaying = false;
    /** Changes counted, so the panel knows when to redraw the timeline. */
    this.revision = 0;
    this.drops.clear();
  }

  /** Starts previewing machine `name` of `doc` (from its entry states, with default inputs). */
  start(doc, name, version = 0) {
    this.machine = name;
    this.values.clear();
    this.log = [];
    this.time = 0;
    this.paused = false;
    this.seed = newSeed();
    this.clearSession();
    this.build(doc, version, false);
  }

  stop() {
    this.machine = null;
    this.sm = null;
    this.pose = null;
    this.error = null;
    this.doc = null;
    this.clearSession();
  }

  /** Back to the entry states and the inputs' defaults, recording a new session. */
  restart() {
    if (!this.on) return;
    this.values.clear();
    this.time = 0;
    this.clearSession();
    this.log = [];
    this.add('restart', t('Restarted'));
    this.seed = newSeed();
    this.build(this.doc, this.version, false);
  }

  /**
   * (Re)builds the machine from the document. With `keep`, input values and each layer's state carry
   * over (by name) from the machine that ran.
   */
  build(doc, version, keep = true) {
    const old = keep ? this.sm : null;
    const key = machineKey(doc);
    if (keep && this.steps.length && key !== this.key) {
      this.stale = true;
      this.edits.push(this.cursor ?? this.steps.length);
      this.revision++;
    }
    this.key = key;
    this.doc = doc;
    this.version = version;
    this.sm = this.create(doc);
    this.drops.clear();
    if (!this.sm) return;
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
      this.sm.random = old.random;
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
    this.listen(this.sm);
    this.pose = new Pose(doc);
    this.sm.apply(this.pose);
  }

  /** A new machine for `doc`, or null with `error` set. */
  create(doc) {
    this.error = null;
    if (!doc.stateMachines?.machines?.some((m) => m?.name === this.machine)) {
      this.error = [`no state machine named '${this.machine}'`];
      this.pose = null;
      return null;
    }
    try {
      return new StateMachine(doc, this.machine, this.seed);
    } catch (e) {
      // The validator's messages say what to fix; other errors say it themselves.
      const own = formatProblems(validateStateMachines(doc.stateMachines, doc)).filter((p) => p.startsWith(`${this.machine} `) || p.startsWith(`${this.machine} ›`));
      this.error = own.length ? own : [e.message];
      this.pose = null;
      return null;
    }
  }

  /** Logs what `sm` does, and records its event keys for the timeline (not while replaying). */
  listen(sm) {
    sm.addListener({
      stateEnter: (l, s) => this.replaying || this.add('enter', `${l} › ${s}`),
      transitionStart: (l, from, to) => this.replaying || this.add('transition', `${l} › ${from} → ${to}`),
      event: (l, s, e) => {
        if (this.replaying) return;
        this.add('event', `${s} › ${e.name}`);
        if (!this.full) this.events.push({ frame: this.steps.length + 1, text: `${s} › ${e.name}` });
      },
    });
  }

  add(kind, text) {
    this.log.push({ time: this.time, kind, text });
    this.logCount++;
    if (this.log.length > LOG_SIZE) this.log.splice(0, this.log.length - LOG_SIZE);
  }

  /** Runs the machine for `dt` seconds (wall time; scaled by `speed`), rebuilding it after an edit. */
  step(doc, version, dt) {
    if (!this.on) return;
    if (doc !== this.doc || version !== this.version) {
      // Only an edit that can change what the machine does rebuilds it (a rebuild keeps the states,
      // not a transition halfway through).
      if (doc !== this.doc || !this.sm || machineKey(doc) !== this.key) this.build(doc, version);
      else this.version = version;
    }
    if (!this.sm) return;
    // Paused, the machine only updates (by 0 s) when something was changed, so a trigger or a
    // travel still shows; looking back, it waits.
    const once = this.paused && this.stepOnce > 0 && this.cursor === null;
    if (this.paused && !once && (!this.pending || this.cursor !== null)) return;
    this.pending = false;
    const step = once ? this.stepOnce : this.paused ? 0 : Math.min(dt, 0.1) * this.speed;
    this.stepOnce = 0;
    this.time += step;
    this.drops.before(this.sm, this.data());
    this.sm.update(step);
    for (const [name, reason] of this.drops.after(this.sm)) this.add('dropped', whyText(name, reason));
    this.sm.apply(this.pose);
    // Play mode moves the character in the world after the machine posed it (playmode.js).
    this.adjust?.(this.pose, step);
    this.record(step);
  }

  /** The previewed machine's data in the document. */
  data() {
    return this.doc?.stateMachines?.machines?.find((m) => m?.name === this.machine) ?? null;
  }

  /** Adds an update of `dt` seconds to the session. */
  record(dt) {
    if (this.full) return;
    this.steps.push(dt);
    this.history.push({ time: this.time, layers: snapshot(this.sm) });
    if (this.steps.length >= MAX_STEPS) this.full = true;
    this.revision++;
  }

  /** Adds an operation run now to the session (going on from the moment shown, when looking back). */
  op(...args) {
    this.goLive();
    this.pending = true;
    if (this.full) return;
    const frame = this.steps.length;
    const last = this.script.at(-1);
    // Dragging a slider sets an input many times between two updates: keep the last value.
    if (args[0] === 'set' && last && last[0] === frame && last[1] === 'set' && last[2] === args[1]) last[3] = args[2];
    else this.script.push([frame, ...args]);
    this.revision++;
  }

  /** Sets an input (as StateMachine.set takes it); a trigger fires. Returns false if refused. */
  set(name, value) {
    if (!this.sm) return false;
    const input = this.sm.input(name);
    if (!input) return false;
    if (input.type === INPUT.trigger) return this.fire(name);
    this.goLive();
    if (!this.sm.set(name, value)) return false;
    this.values.set(name, value);
    this.op('set', name, Array.isArray(value) ? value.slice() : value);
    return true;
  }

  /** Fires a trigger. */
  fire(name) {
    if (!this.sm) return false;
    this.goLive();
    if (!this.sm.fire(name)) return false;
    this.drops.fire(name);
    this.op('fire', name);
    return true;
  }

  /** An input's current value, or undefined. */
  get(name) {
    return this.sm?.get(name);
  }

  /** Goes to state `state` of layer `layer` along the transitions (StateMachine.travel). */
  travel(layer, state) {
    if (!this.sm) return false;
    this.goLive();
    let ok = false;
    try {
      ok = this.sm.travel(layer, state);
    } catch {
      ok = false;
    }
    if (ok) this.op('travel', layer, state);
    return ok;
  }

  // ---- looking back ------------------------------------------------------------------------------

  /** Updates recorded. */
  get frames() {
    return this.steps.length;
  }

  /** Seconds at update `n` (after it; 0 at the start). */
  timeAt(n) {
    return n <= 0 ? 0 : (this.history[Math.min(n, this.history.length) - 1]?.time ?? 0);
  }

  /** The first update at or after `seconds`. */
  frameAt(seconds) {
    if (seconds <= 0) return 0;
    let lo = 0;
    let hi = this.history.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.history[mid].time < seconds) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(lo + 1, this.history.length);
  }

  /**
   * Shows the moment after update `n` (0: the start) by replaying the session from the start, and
   * pauses. With a stale history (the machine was edited) the whole session replays first, so the
   * timeline shows what the machine does now.
   */
  seek(n) {
    if (!this.on || !this.doc) return false;
    n = Math.max(0, Math.min(Math.round(n), this.steps.length));
    if (this.stale) this.resimulate();
    if (!this.sm) return false;
    this.paused = true;
    this.drops.clear();
    // Forwards from the moment shown, the machine just runs on.
    if (this.cursor !== null && n >= this.cursor && this.sm) {
      this.replay(this.sm, this.pose, this.cursor, n);
    } else {
      const sm = this.create(this.doc);
      if (!sm) return false;
      this.sm = sm;
      this.pose = new Pose(this.doc);
      sm.apply(this.pose);
      this.replay(sm, this.pose, 0, n);
      this.listen(sm);
    }
    this.cursor = n;
    this.time = this.timeAt(n);
    this.syncValues(n);
    this.revision++;
    return true;
  }

  /** Steps the moment shown by `delta` updates (pausing at the live end). */
  stepFrames(delta) {
    const from = this.cursor ?? this.steps.length;
    return this.seek(from + delta);
  }

  /** Back to live: drops what was recorded after the moment shown, and runs on from there. */
  goLive() {
    if (this.cursor === null) return;
    const n = this.cursor;
    this.cursor = null;
    if (n < this.steps.length) {
      this.steps.length = n;
      this.history.length = n;
      this.script = this.script.filter((op) => op[0] < n);
      this.events = this.events.filter((e) => e.frame <= n);
      this.edits = this.edits.filter((f) => f <= n);
      this.full = false;
    }
    this.revision++;
  }

  /**
   * Runs updates `from` to `to` (excluding `to`) of the session on `sm`, posing `pose` after each.
   * With `record`, rebuilds the history, and logs triggers that ran out (watched by `record`).
   */
  replay(sm, pose, from, to, record = null) {
    const script = this.script;
    let k = 0;
    while (k < script.length && script[k][0] < from) k++;
    let time = this.timeAt(from);
    let failed = 0;
    this.replaying = true;
    for (let f = from; f < to; f++) {
      for (; k < script.length && script[k][0] === f; k++) {
        if (!runOp(sm, script[k])) failed++;
        else if (script[k][1] === 'fire') record?.drops.fire(script[k][2]);
      }
      record?.drops.before(sm, this.data());
      sm.update(this.steps[f]);
      for (const [name, reason] of record?.drops.after(sm) ?? []) record.log('dropped', whyText(name, reason));
      sm.apply(pose);
      time += this.steps[f];
      if (record) this.history[f] = { time, layers: snapshot(sm) };
    }
    this.replaying = false;
    return failed;
  }

  /** Replays the whole session with the current machine, rebuilding the history and event marks. */
  resimulate() {
    const sm = this.create(this.doc);
    this.stale = false;
    this.edits = [];
    if (!sm) {
      this.sm = null;
      return 0;
    }
    this.events = [];
    // The log and the event marks are rebuilt from the replay: they tell what this machine did.
    this.log = [];
    let frame = 0;
    let time = 0;
    const log = (kind, text) => {
      this.log.push({ time, kind, text });
      this.logCount++;
    };
    sm.addListener({
      stateEnter: (l, s) => log('enter', `${l} › ${s}`),
      transitionStart: (l, from, to) => log('transition', `${l} › ${from} → ${to}`),
      event: (l, s, e) => {
        log('event', `${s} › ${e.name}`);
        this.events.push({ frame: frame + 1, text: `${s} › ${e.name}` });
      },
    });
    const drops = new DropWatch();
    const pose = new Pose(this.doc);
    sm.apply(pose);
    // Frame by frame, so event keys are marked at their update.
    let failed = 0;
    for (frame = 0; frame < this.steps.length; frame++) {
      time += this.steps[frame];
      failed += this.replay(sm, pose, frame, frame + 1, { drops, log });
    }
    if (this.log.length > LOG_SIZE) this.log.splice(0, this.log.length - LOG_SIZE);
    this.history.length = this.steps.length;
    sm.listeners.length = 0;
    this.listen(sm);
    this.sm = sm;
    this.pose = pose;
    this.cursor = null;
    this.time = this.timeAt(this.steps.length);
    this.syncValues(this.steps.length);
    this.revision++;
    return failed;
  }

  /** The panel's input values as the session set them before update `n`. */
  syncValues(n) {
    this.values.clear();
    for (const op of this.script) {
      if (op[0] >= n) break;
      if (op[1] === 'set' && this.sm?.input(op[2])?.type !== INPUT.trigger) this.values.set(op[2], op[3]);
    }
  }

  // ---- session files -----------------------------------------------------------------------------

  /** The recorded session, to save: { format, version, machine, seed, steps, script }. */
  session() {
    return { format: SESSION_FORMAT, version: SESSION_VERSION, machine: this.machine, seed: this.seed, steps: this.steps.slice(), script: this.script.map((op) => op.slice()) };
  }

  /**
   * Plays a saved session from the start, pausing at its end (seek to look through it). Returns
   * { ok, failed } (`failed`: operations the machine refused, such as inputs it no longer has), or
   * { ok: false, error }.
   */
  load(session) {
    if (!this.on || !this.doc) return { ok: false, error: 'the preview is not running' };
    if (!session || session.format !== SESSION_FORMAT) return { ok: false, error: 'not a state machine session' };
    if (session.version > SESSION_VERSION) return { ok: false, error: `session format version ${session.version} is newer than this editor reads` };
    const steps = session.steps;
    const script = session.script;
    if (!Array.isArray(steps) || !steps.every((s) => typeof s === 'number' && s >= 0 && Number.isFinite(s))) return { ok: false, error: "'steps' must be a list of seconds" };
    if (!Array.isArray(script) || !script.every((op) => Array.isArray(op) && Number.isInteger(op[0]) && op[0] >= 0 && typeof op[1] === 'string')) {
      return { ok: false, error: "'script' must be a list of [frame, operation, ...]" };
    }
    if (session.seed !== undefined && !isSeed(session.seed)) return { ok: false, error: "'seed' must be a whole number from 0 to 4294967295" };
    this.clearSession();
    this.seed = session.seed ?? 1;
    this.steps = steps.slice(0, MAX_STEPS);
    this.full = steps.length >= MAX_STEPS;
    this.script = script.filter((op) => op[0] <= this.steps.length).map((op) => op.slice()).sort((a, b) => a[0] - b[0]);
    const failed = this.resimulate();
    this.paused = true;
    return { ok: !!this.sm, failed, error: this.sm ? undefined : this.error?.[0] };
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
