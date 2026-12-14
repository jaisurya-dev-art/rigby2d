// SPDX-License-Identifier: MIT OR Apache-2.0
// Keeping names in step: state machines refer to animations, bones, slots, constraints and events
// by name (docs/state-machines-format.md), so a rename elsewhere must rename them here too. No
// imports, so every module that renames (constraintdata.js, the editor, the MCP server) can use it.

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Every layer of every machine stored with `sk`, skipping anything malformed. */
function* layers(sk) {
  const machines = sk.stateMachines?.machines;
  if (!Array.isArray(machines)) return;
  for (const m of machines) {
    if (!isObject(m) || !Array.isArray(m.layers)) continue;
    for (const l of m.layers) if (isObject(l)) yield l;
  }
}

/** Renames key `from` to `to` in a name → value map, keeping the order of keys. */
function renameKey(map, from, to) {
  if (!isObject(map) || !(from in map) || from === to) return;
  const entries = Object.entries(map).map(([k, v]) => [k === from ? to : k, v]);
  for (const k of Object.keys(map)) delete map[k];
  for (const [k, v] of entries) map[k] = v;
}

/**
 * Renames references in the state machines of `sk`: `kind` is 'animation', 'bone', 'slot',
 * 'constraint' or 'event'.
 */
export function renameMachineRefs(sk, kind, from, to) {
  if (from === to) return;
  for (const l of layers(sk)) {
    if (kind === 'bone' || kind === 'slot' || kind === 'constraint') {
      renameKey(l.mask?.[`${kind}s`], from, to);
      continue;
    }
    for (const s of Array.isArray(l.states) ? l.states : []) {
      if (!isObject(s)) continue;
      if (kind === 'animation') {
        if (s.animation === from) s.animation = to;
        for (const p of Array.isArray(s.points) ? s.points : []) if (isObject(p) && p.animation === from) p.animation = to;
      } else if (kind === 'event') renameEventActions(s.actions, from, to);
    }
    if (kind === 'event') for (const t of Array.isArray(l.transitions) ? l.transitions : []) if (isObject(t)) renameEventActions(t.actions, from, to);
  }
}

function renameEventActions(actions, from, to) {
  if (!Array.isArray(actions)) return;
  for (const a of actions) if (isObject(a) && a.type === 'event' && a.name === from) a.name = to;
}

/**
 * Renames every reference to animation `from`: slider constraints, audio tracks and state machines.
 * The animation itself is renamed by the caller.
 */
export function renameAnimationRefs(sk, from, to) {
  if (from === to) return;
  for (const c of sk.extra?.constraints ?? []) if (c?.data?.type === 'slider' && c.data.animation === from) c.data.animation = to;
  for (const track of sk.audio ?? []) if (track.animation === from) track.animation = to;
  renameMachineRefs(sk, 'animation', from, to);
}

/**
 * Renames animation `anim` of `sk` to `to`, with its references. While a name is typed letter by
 * letter it may pass through another animation's name: references are only moved when neither the
 * old nor the new name belongs to another animation, so they never jump to the wrong one.
 */
export function renameAnimation(sk, anim, to) {
  const from = anim.name;
  const clash = (n) => sk.animations.some((a) => a !== anim && a.name === n);
  if (!clash(from) && !clash(to)) renameAnimationRefs(sk, from, to);
  anim.name = to;
}

/** Whether another animation of `sk` than `anim` is called `name`. */
export function animationNameTaken(sk, name, anim = null) {
  return sk.animations.some((a) => a !== anim && a.name === name);
}

/**
 * Gives every animation of `sk` its own name: a later one sharing an earlier one's name gets a
 * number ("idle 2"). Exports key animations by name, so a shared name would lose one of them.
 * References keep the first. Returns [{ from, to }] for the animations renamed.
 */
export function uniqueAnimationNames(sk) {
  const used = new Set(sk.animations.map((a) => a.name));
  const seen = new Set();
  const renamed = [];
  for (const a of sk.animations) {
    if (seen.has(a.name)) {
      let k = 2;
      while (used.has(`${a.name} ${k}`)) k++;
      const to = `${a.name} ${k}`;
      renamed.push({ from: a.name, to });
      a.name = to;
      used.add(to);
    }
    seen.add(a.name);
  }
  return renamed;
}
