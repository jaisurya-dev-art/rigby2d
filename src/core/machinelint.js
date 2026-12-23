// SPDX-License-Identifier: MIT OR Apache-2.0
// Lint for state machines: what a valid machine does that is most likely a mistake. The validator
// (machinedata.js) says what runtimes refuse; this says what they accept but nobody meant: states no
// transition reaches, transitions that can never fire (their conditions contradict each other, or an
// earlier transition always fires first), conditions that overlap so only their order decides, a
// state that plays once with no way out, and layers that change nothing. Used by the editor's State
// machine panel and the MCP server. No DOM.
//
// It reasons about conditions exactly (as the runtime compares them), about exit times only against
// the transition's own window, and about actions not at all, so it only says "never" when no input
// values could make it happen.

import { ANY, validateStateMachines } from './machinedata.js';

/**
 * Each finding's text, with {placeholders} filled from its `params`. The editor translates these
 * same strings.
 */
export const LINT_TEXT = {
  unreachable: "No transition reaches '{state}'; only travel or setState can.",
  contradiction: "Transition {transition} can never fire: no value of '{input}' meets all its conditions.",
  shadowed: 'Transition {transition} can never fire: transition {by} is checked first and holds whenever it does.',
  overlap: 'Transitions {first} and {second} can both hold ({when}); transition {winner} wins because it is checked first.',
  immediate: 'Transition {transition} has no condition and no exit time, so it fires as soon as it can.',
  outsideWindow: 'Transition {transition} can never fire: its exit time is outside its window.',
  loneWeight: 'Transition {transition} has a weight, but no other transition from the same place has one, so there is nothing to pick from.',
  noExit: "'{state}' plays once and then holds its last frame: no transition leaves it.",
  masked: "Layer '{layer}' is masked away everywhere, so it changes nothing.",
  silent: "Layer '{layer}' has weight 0 and no weight input, so it changes nothing.",
  unusedInput: "Input '{input}' is not used by any condition, blend, layer or action.",
};

/** How much a finding matters: `warning` is almost surely a mistake, `info` worth a look. */
const SEVERITY = {
  unreachable: 'warning',
  contradiction: 'warning',
  shadowed: 'warning',
  overlap: 'info',
  immediate: 'warning',
  outsideWindow: 'warning',
  loneWeight: 'info',
  noExit: 'warning',
  masked: 'warning',
  silent: 'warning',
  unusedInput: 'info',
};

/** `LINT_TEXT[code]` filled with `params`. */
export function lintText(code, params) {
  return LINT_TEXT[code].replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m));
}

/**
 * Lints the machines of `sm` against skeleton `sk`. Machines the validator refuses are skipped (fix
 * those first). Returns findings: { machine, layer (name or null), severity, code, params, message,
 * path, target }, where `target` is what to select: { kind: 'state' | 'transition' | 'input' |
 * 'layer', name | index }.
 */
export function lintStateMachines(sm, sk) {
  const out = [];
  if (!sm || !Array.isArray(sm.machines)) return out;
  const invalid = new Set(validateStateMachines(sm, sk).map((p) => p.path.split(' › ')[0]));
  for (const m of sm.machines) {
    if (!m || typeof m.name !== 'string' || invalid.has(m.name)) continue;
    lintMachine(m, out);
  }
  return out;
}

function lintMachine(m, out) {
  const inputs = new Map((m.inputs ?? []).map((i) => [i.name, i]));
  const add = (layer, code, params, target) => {
    const where = target?.kind === 'transition' ? `transition ${target.index + 1}` : target?.kind === 'state' ? `state '${target.name}'` : target?.kind === 'input' ? `input '${target.name}'` : null;
    out.push({
      machine: m.name,
      layer: layer?.name ?? null,
      severity: SEVERITY[code],
      code,
      params,
      message: lintText(code, params),
      path: [m.name, layer?.name, where].filter(Boolean).join(' › '),
      target,
    });
  };
  for (const layer of m.layers) lintLayer(m, layer, inputs, add);
  // Inputs nothing reads or writes.
  const used = usedInputs(m);
  for (const input of m.inputs ?? []) if (!used.has(input.name)) add(null, 'unusedInput', { input: input.name }, { kind: 'input', name: input.name });
}

function lintLayer(m, layer, inputs, add) {
  const states = layer.states;
  const stateNames = new Set(states.map((s) => s.name));
  const groups = new Map((layer.groups ?? []).map((g) => [g.name, g]));
  const transitions = layer.transitions ?? [];
  const label = (i) => {
    const t = transitions[i];
    return `${i + 1} (${t.from} → ${t.to})`;
  };

  // Layers that change nothing.
  const mask = layer.mask;
  if (mask && (mask.default ?? 1) === 0 && ['bones', 'slots', 'constraints'].every((k) => Object.values(mask[k] ?? {}).every((w) => w === 0))) {
    add(layer, 'masked', { layer: layer.name }, { kind: 'layer', name: layer.name });
  } else if ((layer.weight ?? 1) === 0 && layer.weightInput === undefined) {
    add(layer, 'silent', { layer: layer.name }, { kind: 'layer', name: layer.name });
  }

  /** The state a state or group name leads to (a group goes to its entry). */
  const leaf = (name) => {
    const seen = new Set();
    while (groups.has(name) && !seen.has(name)) {
      seen.add(name);
      name = groups.get(name).entry;
    }
    return stateNames.has(name) ? name : null;
  };
  /** The groups containing state `s`, outermost first (the order the runtime checks them in). */
  const groupsOf = (s) => {
    const list = [];
    const seen = new Set();
    for (let g = s.group; g && groups.has(g) && !seen.has(g); g = groups.get(g).parent) {
      seen.add(g);
      list.unshift(g);
    }
    return list;
  };

  // Conditions as domains, and whether each transition can hold at all.
  const domains = transitions.map((t) => conditionDomains(t.conditions ?? [], inputs));
  const possible = domains.map((d) => d.ok);
  const byName = new Map(states.map((s) => [s.name, s]));
  transitions.forEach((t, i) => {
    if (possible[i] && missesWindow(t, byName.get(t.from))) {
      possible[i] = false;
      add(layer, 'outsideWindow', { transition: label(i) }, { kind: 'transition', index: i });
    } else if (!possible[i]) add(layer, 'contradiction', { transition: label(i), input: domains[i].input }, { kind: 'transition', index: i });
    else if (!(t.conditions?.length) && t.exitTime === undefined && !(t.window?.[0] > 0) && t.from !== ANY && !groups.has(t.from)) {
      add(layer, 'immediate', { transition: label(i) }, { kind: 'transition', index: i });
    }
  });

  transitions.forEach((t, i) => {
    if (t.weight > 0 && !transitions.some((o, k) => k !== i && o.weight > 0 && o.from === t.from)) add(layer, 'loneWeight', { transition: label(i) }, { kind: 'transition', index: i });
  });

  // Per state: the transitions the runtime checks there, in its order; which can fire (not
  // contradictory, not shadowed by an earlier one that always holds when it does).
  const leafOf = transitions.map((t) => leaf(t.to));
  const firing = new Map(); // state name → indices of transitions that can fire there
  const shadowedIn = transitions.map(() => ({ by: null, candidate: 0, everywhere: true }));
  const overlaps = new Map();
  for (const s of states) {
    const list = [];
    for (let i = 0; i < transitions.length; i++) if (transitions[i].from === ANY) list.push(i);
    for (const g of groupsOf(s)) for (let i = 0; i < transitions.length; i++) if (transitions[i].from === g) list.push(i);
    for (let i = 0; i < transitions.length; i++) if (transitions[i].from === s.name) list.push(i);
    const can = [];
    const before = [];
    for (const i of list) {
      const t = transitions[i];
      // From any or a group, a transition does not fire to the state already current (without self).
      if (t.from !== s.name && !t.self && leafOf[i] === s.name) continue;
      if (!possible[i]) continue;
      const sh = shadowedIn[i];
      sh.candidate++;
      // Transitions with weights from the same place are picked at random: none goes first.
      const picked = (e) => t.weight > 0 && transitions[e].weight > 0 && transitions[e].from === t.from;
      const by = before.find((e) => !picked(e) && transitions[e].exitTime === undefined && windowCovers(transitions[e], t) && implies(domains[e], domains[i]));
      if (by !== undefined) {
        if (sh.by === null) sh.by = by;
      } else {
        sh.everywhere = false;
        can.push(i);
        // Overlap with an earlier candidate on a shared input, where neither contains the other.
        for (const e of before) {
          const key = `${e}|${i}`;
          if (overlaps.has(key) || leafOf[e] === leafOf[i] || picked(e) || windowsApart(transitions[e], t)) continue;
          const both = intersect(domains[e], domains[i]);
          if (both && !implies(domains[i], domains[e])) overlaps.set(key, both);
        }
      }
      before.push(i);
    }
    firing.set(s.name, can);
  }
  transitions.forEach((t, i) => {
    const sh = shadowedIn[i];
    if (possible[i] && sh.candidate > 0 && sh.everywhere && sh.by !== null) add(layer, 'shadowed', { transition: label(i), by: label(sh.by) }, { kind: 'transition', index: i });
  });
  for (const [key, when] of overlaps) {
    const [e, i] = key.split('|').map(Number);
    add(layer, 'overlap', { first: label(e), second: label(i), when, winner: e + 1 }, { kind: 'transition', index: i });
  }

  // Reachability along the transitions that can fire.
  const entry = leaf(layer.entry);
  const reached = new Set(entry ? [entry] : []);
  const queue = entry ? [entry] : [];
  while (queue.length) {
    const s = queue.shift();
    for (const i of firing.get(s) ?? []) {
      const to = leafOf[i];
      if (to && !reached.has(to)) {
        reached.add(to);
        queue.push(to);
      }
    }
  }
  for (const s of states) {
    if (!reached.has(s.name)) add(layer, 'unreachable', { state: s.name }, { kind: 'state', name: s.name });
    else if (s.loop === false && s.type !== 'empty' && !(firing.get(s.name) ?? []).length) add(layer, 'noExit', { state: s.name }, { kind: 'state', name: s.name });
  }
}

/**
 * Whether a transition from state `source` waits for an exit time its window never holds. A state
 * that loops meets an exit time of 1 or more for good, so any window opens after it.
 */
function missesWindow(t, source) {
  if (!t.window || t.exitTime === undefined || !source) return false;
  const [start, end] = t.window;
  if (source.loop === false) return end < 1 && t.exitTime > end;
  return t.exitTime < 1 && (t.exitTime < start || t.exitTime > end);
}

/** Whether transition `a` may fire at every moment `b` may, by their windows. */
function windowCovers(a, b) {
  if (!a.window) return true;
  const w = b.window ?? [0, 1];
  return a.window[0] <= w[0] && a.window[1] >= w[1];
}

/** Whether the windows of `a` and `b` have no moment in common. */
function windowsApart(a, b) {
  return !!a.window && !!b.window && (a.window[1] < b.window[0] || b.window[1] < a.window[0]);
}

/** Every input a machine reads or sets. */
function usedInputs(m) {
  const used = new Set();
  const actions = (list) => {
    for (const a of list ?? []) if (a?.input) used.add(a.input);
  };
  for (const layer of m.layers) {
    if (layer.weightInput) used.add(layer.weightInput);
    for (const s of layer.states) {
      if (s.input) used.add(s.input);
      if (s.speedInput) used.add(s.speedInput);
      for (const p of s.points ?? []) if (p?.input) used.add(p.input);
      actions(s.actions);
    }
    for (const t of layer.transitions ?? []) {
      for (const c of t.conditions ?? []) used.add(c.input);
      actions(t.actions);
    }
  }
  return used;
}

// ---- Condition domains ------------------------------------------------------------------------
//
// A transition's conditions, per value they test (an input, or a component of a vector2 input),
// as the set of values for which they all hold: an interval with excluded points for numbers, a set
// for bools and enums. Triggers just need to be set.

function interval(lo = -Infinity, hi = Infinity) {
  return { kind: 'range', lo, loOpen: false, hi, hiOpen: false, not: [] };
}

function conditionDomains(conditions, inputs) {
  const d = new Map();
  // Each domain keeps `base`, what the value can be with no condition (an input's own range).
  const get = (key, make) => {
    if (!d.has(key)) d.set(key, { ...make(), base: make() });
    return d.get(key);
  };
  for (const c of conditions) {
    const input = inputs.get(c.input);
    if (!input) continue;
    switch (input.type) {
      case 'trigger':
        get(c.input, () => ({ kind: 'set', values: new Set([true, false]), all: [true, false], name: c.input, trigger: true })).values.delete(false);
        break;
      case 'bool': {
        const dom = get(c.input, () => ({ kind: 'set', values: new Set([true, false]), all: [true, false], name: c.input }));
        const want = c.value !== false;
        for (const v of [...dom.values]) if (v !== want) dom.values.delete(v);
        break;
      }
      case 'enum': {
        const dom = get(c.input, () => ({ kind: 'set', values: new Set(input.values), all: input.values, name: c.input }));
        for (const v of [...dom.values]) if ((c.op === '!=') === (v === c.value)) dom.values.delete(v);
        break;
      }
      case 'number':
        narrow(get(c.input, () => ({ ...interval(input.min ?? -Infinity, input.max ?? Infinity), name: c.input })), c.op, c.value);
        break;
      default: {
        const key = `${c.input}.${c.component}`;
        narrow(get(key, () => ({ ...interval(c.component === 'length' ? 0 : -Infinity), name: key })), c.op, c.value);
      }
    }
  }
  for (const [, dom] of d) {
    if (empty(dom)) return { ok: false, input: dom.name, map: d };
  }
  return { ok: true, map: d };
}

function narrow(r, op, v) {
  switch (op) {
    case '==':
      raiseLo(r, v, false);
      lowerHi(r, v, false);
      break;
    case '!=':
      r.not.push(v);
      break;
    case '<':
      lowerHi(r, v, true);
      break;
    case '<=':
      lowerHi(r, v, false);
      break;
    case '>':
      raiseLo(r, v, true);
      break;
    default:
      raiseLo(r, v, false);
  }
}

function raiseLo(r, v, open) {
  if (v > r.lo || (v === r.lo && open)) {
    r.lo = v;
    r.loOpen = open;
  }
}

function lowerHi(r, v, open) {
  if (v < r.hi || (v === r.hi && open)) {
    r.hi = v;
    r.hiOpen = open;
  }
}

/** Whether a domain holds no value. */
function empty(dom) {
  if (dom.kind === 'set') return dom.values.size === 0;
  return dom.lo > dom.hi || (dom.lo === dom.hi && (dom.loOpen || dom.hiOpen || dom.not.includes(dom.lo)));
}

/** Whether `b` ⊆ `a` for one value: whenever `b` holds, `a` does. */
function within(a, b) {
  if (a.kind === 'set') return [...b.values].every((v) => a.values.has(v));
  const loOk = b.lo > a.lo || (b.lo === a.lo && (b.loOpen || !a.loOpen));
  const hiOk = b.hi < a.hi || (b.hi === a.hi && (b.hiOpen || !a.hiOpen));
  if (!loOk || !hiOk) return false;
  // Each point `a` excludes must be outside `b` or excluded by it too.
  return a.not.every((x) => b.not.includes(x) || x < b.lo || x > b.hi || (x === b.lo && b.loOpen) || (x === b.hi && b.hiOpen));
}

/** Whether every input values meeting `b`'s conditions also meet `a`'s. */
function implies(a, b) {
  // Where `b` says nothing about a value, it can be anything that value can be.
  for (const [key, dom] of a.map) if (!within(dom, b.map.get(key) ?? dom.base)) return false;
  return true;
}

/**
 * Where `a` and `b` both hold, described on every value either tests (leaving out what is just the
 * value's own range), or null when they test nothing in common or never hold together.
 */
function intersect(a, b) {
  if (![...a.map.keys()].some((k) => b.map.has(k))) return null;
  const parts = [];
  for (const key of new Set([...a.map.keys(), ...b.map.keys()])) {
    const x = a.map.get(key) ?? b.map.get(key).base;
    const y = b.map.get(key) ?? x.base;
    if (x.kind === 'set') {
      const both = [...x.values].filter((v) => y.values.has(v));
      if (!both.length) return null;
      if (both.length < x.all.length) parts.push(x.trigger ? `${key} fired` : both.length === 1 ? `${key} ${JSON.stringify(both[0])}` : `${key} in ${both.map((v) => JSON.stringify(v)).join(', ')}`);
      continue;
    }
    const r = { ...interval(), lo: x.lo, loOpen: x.loOpen, hi: x.hi, hiOpen: x.hiOpen, not: [...x.not, ...y.not], name: key };
    raiseLo(r, y.lo, y.loOpen);
    lowerHi(r, y.hi, y.hiOpen);
    if (empty(r)) return null;
    const text = rangeText(key, r, x.base);
    if (text) parts.push(text);
  }
  return parts.join(', ') || 'always';
}

/** A range as text, leaving out the ends it shares with `base` (the value's own range). */
function rangeText(key, r, base) {
  const fmt = (v) => String(+v.toFixed(6));
  if (r.lo === r.hi) return `${key} = ${fmt(r.lo)}`;
  const lo = r.lo === -Infinity || (r.lo === base.lo && r.loOpen === base.loOpen) ? null : `${key} ${r.loOpen ? '>' : '≥'} ${fmt(r.lo)}`;
  const hi = r.hi === Infinity || (r.hi === base.hi && r.hiOpen === base.hiOpen) ? null : `${r.hiOpen ? '<' : '≤'} ${fmt(r.hi)}`;
  if (!lo && !hi) return null;
  if (lo && hi) return `${lo} and ${hi}`;
  return lo ?? `${key} ${hi}`;
}
