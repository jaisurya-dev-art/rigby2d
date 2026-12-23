// SPDX-License-Identifier: MIT OR Apache-2.0
// Why a press did nothing: when a trigger runs out before any transition used it, this says what
// stood in the way ("nothing from hurt uses it", "waits for 100% of attack"). MachinePreview feeds a
// DropWatch the triggers it fires, and logs what the watch reports; Play mode shows it as a pop-up.
// No DOM: unit-tested in Node.

import { COND, FROM_ANY, FROM_GROUP, INPUT, INTERRUPT, conditionHolds, exitTimeMet, sameFrom, windowOpen } from '../core/statemachine.js';
import { conditionText } from './machineedit.js';
import { t } from './i18n.js';

/** Reasons, nearest to working first: over several transitions and layers, the nearest one is told. */
const NEARNESS = ['beaten', 'exitTime', 'window', 'blending', 'condition', 'already', 'state', 'unused'];

/**
 * What keeps trigger `name` from being used by the running machine `sm` now, as { code, params }, or
 * null when `name` is not a trigger. `machine` is the machine's data (for its conditions' texts).
 * `beaten` means nothing does: a transition checked earlier went first.
 */
export function whyNot(sm, machine, name) {
  const input = sm.input(name);
  if (input?.type !== INPUT.trigger) return null;
  let best = null;
  const consider = (code, params = {}) => {
    if (!best || NEARNESS.indexOf(code) < NEARNESS.indexOf(best.code)) best = { code, params };
  };
  for (const l of sm.layers) {
    if (!l.current) continue;
    const from = l.current.state.name;
    const raw = machine?.layers?.find((x) => x?.name === l.data.name);
    for (const tr of l.data.transitions) {
      if (!tr.conditions.some((c) => c.kind === COND.trigger && c.slot === input.slot)) continue;
      const place = placeOf(l, tr);
      if (place === 'elsewhere') consider('state', { state: from });
      else if (place === 'blending') consider('blending', { state: from });
      else if (tr.from < 0 && !tr.self && tr.to === l.current.state.index) consider('already', { state: from });
      else {
        const track = place === 'source' ? l.transition.source : l.current;
        const failing = tr.conditions.findIndex((c) => !(c.kind === COND.trigger && c.slot === input.slot) && !conditionHolds(c, sm.values));
        const condition = raw?.transitions?.[tr.index]?.conditions?.[failing];
        if (failing >= 0) consider('condition', { condition: condition ? conditionText(condition) : '' });
        else if (!exitTimeMet(tr, track)) consider('exitTime', { state: track.state.name, percent: percent(tr.exitTime) });
        else if (!windowOpen(tr, track)) consider('window', { state: track.state.name, start: percent(tr.window[0]), end: percent(tr.window[1]) });
        else consider('beaten', { state: from });
      }
    }
  }
  return best ?? { code: 'unused', params: {} };
}

const percent = (n) => Math.round(n * 100);

/**
 * Where layer `l` checks transition `tr` now, as StateMachine.choose does: on its 'current' state, on
 * the 'source' of a blend, not until the blend is over ('blending'), or not from here ('elsewhere').
 */
function placeOf(l, tr) {
  const { current, transition: active } = l;
  // The others of a random pick wait until the picked one has blended.
  if (active && tr.weight > 0 && active.tr.weight > 0 && sameFrom(tr, active.tr)) return 'blending';
  if (tr.from === FROM_ANY) return active && tr === active.tr ? 'blending' : 'current';
  const here = tr.from === FROM_GROUP ? current.state.groups.includes(tr.fromGroup) : tr.from === current.state.index;
  if (!active) return here ? 'current' : 'elsewhere';
  const mode = active.tr.interrupt;
  if (here && tr.from !== FROM_GROUP && tr !== active.tr && mode !== INTERRUPT.none && mode !== INTERRUPT.source) return 'current';
  if (!active.frozen && tr.from === active.sourceState.index && tr !== active.tr && mode !== INTERRUPT.none && mode !== INTERRUPT.target) {
    const list = active.sourceState.transitions;
    const at = list.indexOf(active.tr.index);
    if (!active.tr.ordered || at < 0 || list.indexOf(tr.index) < at) return 'source';
  }
  return here ? 'blending' : 'elsewhere';
}

/** The text of a reason from whyNot, after the trigger's name. */
export function whyText(name, { code, params }) {
  const p = { ...params, trigger: name };
  switch (code) {
    case 'beaten':
      return t('{trigger}: another transition went first', p);
    case 'exitTime':
      return t('{trigger}: waits for {percent}% of {state}', p);
    case 'window':
      return t('{trigger}: only from {start}% to {end}% of {state}', p);
    case 'blending':
      return t('{trigger}: still blending into {state}', p);
    case 'condition':
      return t('{trigger}: needs {condition}', p);
    case 'already':
      return t('{trigger}: already in {state}', p);
    case 'state':
      return t('{trigger}: nothing from {state} uses it', p);
    default:
      return t('{trigger}: no transition uses it', p);
  }
}

/** Follows fired triggers over the updates, and reports the ones that ran out unused. */
export class DropWatch {
  constructor() {
    /** Trigger name to what last stood in its way. */
    this.waiting = new Map();
  }

  /** Trigger `name` was fired. */
  fire(name) {
    if (!this.waiting.has(name)) this.waiting.set(name, null);
  }

  /** Before an update of `sm` (`machine`: its data): what each waiting trigger meets. */
  before(sm, machine) {
    for (const name of this.waiting.keys()) this.waiting.set(name, whyNot(sm, machine, name));
  }

  /** After it: the triggers that ran out unused, as [name, reason]. */
  after(sm) {
    const out = [];
    for (const [name, reason] of this.waiting) {
      const slot = sm.input(name)?.slot;
      if (slot === undefined || sm.triggerUsed[slot]) this.waiting.delete(name);
      else if (!sm.values[slot]) {
        this.waiting.delete(name);
        if (reason) out.push([name, reason]);
      }
    }
    return out;
  }

  clear() {
    this.waiting.clear();
  }
}
