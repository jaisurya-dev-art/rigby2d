// SPDX-License-Identifier: MIT OR Apache-2.0
// A starter state machine for Play mode, made from the animations' names, for a rig that has none:
// idle, walk and run on a `move` direction (and a `run` bool), a jump with a `grounded` input that
// Play mode keeps up to date, an attack, a hurt and a death. Only what the rig has animations for
// is made. Other animations (a wave, an emote) each get a trigger that plays them once, back to
// idle after, up to EXTRAS of them. The result is ordinary machine data, editable in the State machine panel. No DOM:
// unit-tested in Node.

import { TRIGGER_BUFFER } from './machineedit.js';

const words = (name) =>
  String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** Roles an animation can play, in the order they are looked for, with the words that name them. */
const ROLES = [
  ['idle', ['idle', 'stand', 'standing', 'breath', 'breathe', 'rest', 'wait']],
  ['walk', ['walk', 'walking', 'move', 'moving', 'locomotion']],
  ['run', ['run', 'running', 'sprint', 'jog']],
  ['jump', ['jump', 'jumping', 'hop', 'leap']],
  ['fall', ['fall', 'falling', 'air', 'airborne']],
  ['attack', ['attack', 'attack1', 'attack01', 'slash', 'punch', 'shoot', 'strike', 'hit1']],
  ['hurt', ['hurt', 'hit', 'damage', 'damaged', 'flinch', 'pain']],
  ['death', ['death', 'die', 'dead', 'dying', 'ko']],
];

/**
 * Which animation plays each role: { idle, walk, run, jump, fall, attack, hurt, death } (names,
 * or null). A name matches by its words ("Hero_Walk_01" is a walk); the shortest name wins a tie.
 */
export function animationRoles(names) {
  const list = [...names].filter((n) => typeof n === 'string').sort((a, b) => a.length - b.length || a.localeCompare(b));
  const used = new Set();
  const out = {};
  for (const [role, options] of ROLES) {
    const found = list.find((n) => {
      if (used.has(n)) return false;
      const w = words(n);
      // "attack_01", "attack2": a word that starts with the option and goes on in digits.
      return w.some((x) => options.some((o) => x === o || (x.startsWith(o) && /^\d+$/.test(x.slice(o.length)))));
    });
    out[role] = found ?? null;
    if (found) used.add(found);
  }
  return out;
}

/** Other animations made into states at most (the number keys play them). */
export const EXTRAS = 10;

/** Animations that play no role (not the idle either), in their order: they become extra states. */
export function extraAnimations(names) {
  const all = [...names].filter((n) => typeof n === 'string');
  const r = animationRoles(all);
  const idle = r.idle ?? all.find((n) => !Object.values(r).includes(n)) ?? all[0];
  const used = new Set([...Object.values(r), idle]);
  return all.filter((n) => !used.has(n)).slice(0, EXTRAS);
}

const moving = (op, value = 0.1) => ({ input: 'move', component: 'length', op, value });

/**
 * A starter machine named `name` for animations `names`, or null when there is nothing to make one
 * from (no animations). An idle (or the first animation) is the entry state.
 */
export function starterMachine(names, name = 'player') {
  const all = [...names].filter((n) => typeof n === 'string');
  if (!all.length) return null;
  const r = animationRoles(all);
  const idle = r.idle ?? all.find((n) => !Object.values(r).includes(n)) ?? all[0];
  const inputs = [];
  const states = [];
  const transitions = [];
  const state = (stateName, animation, extra = {}) => states.push({ name: stateName, type: 'animation', animation, ...extra });
  const go = (from, to, conditions = [], extra = {}) => transitions.push({ from, to, conditions, duration: 0.15, ...extra });
  state('idle', idle);
  const ground = ['idle'];
  if (r.walk || r.run) {
    inputs.push({ name: 'move', type: 'vector2' });
    const walk = r.walk ?? r.run;
    state('walk', walk);
    ground.push('walk');
    go('idle', 'walk', [moving('>')]);
    go('walk', 'idle', [moving('<=')]);
    if (r.walk && r.run) {
      inputs.push({ name: 'run', type: 'bool', default: false });
      state('run', r.run);
      ground.push('run');
      go('walk', 'run', [{ input: 'run', value: true }]);
      go('run', 'walk', [{ input: 'run', value: false }]);
      go('run', 'idle', [moving('<=')]);
    }
  }
  if (r.jump) {
    inputs.push({ name: 'jump', type: 'trigger', buffer: TRIGGER_BUFFER }, { name: 'grounded', type: 'bool', default: true });
    state('jump', r.jump, { loop: false, actions: [{ on: 'enter', type: 'setInput', input: 'grounded', value: false }] });
    for (const from of ground) go(from, 'jump', [{ input: 'jump' }], { duration: 0.08 });
    if (r.fall) {
      state('fall', r.fall);
      go('jump', 'fall', [], { exitTime: 1 });
      go('fall', 'idle', [{ input: 'grounded', value: true }], { duration: 0.1, interrupt: 'target' });
    }
    go('jump', 'idle', [{ input: 'grounded', value: true }], { duration: 0.1, interrupt: 'target' });
  }
  if (r.attack) {
    inputs.push({ name: 'attack', type: 'trigger', buffer: TRIGGER_BUFFER });
    state('attack', r.attack, { loop: false });
    for (const from of ground) go(from, 'attack', [{ input: 'attack' }], { duration: 0.05 });
    go('attack', 'idle', [], { exitTime: 1, interrupt: 'target' });
  }
  if (r.hurt) {
    inputs.push({ name: 'hurt', type: 'trigger' });
    state('hurt', r.hurt, { loop: false });
    go('any', 'hurt', [{ input: 'hurt' }], { duration: 0.05 });
    go('hurt', 'idle', [], { exitTime: 1 });
  }
  if (r.death) {
    inputs.push({ name: 'dead', type: 'bool', default: false });
    state('death', r.death, { loop: false });
    go('any', 'death', [{ input: 'dead', value: true }], { duration: 0.1 });
    go('death', 'idle', [{ input: 'dead', value: false }], { duration: 0.2 });
  }
  // The rest, each on its own trigger, from standing.
  const taken = new Set([...inputs.map((i) => i.name), ...states.map((x) => x.name)]);
  const free = (base) => {
    const clean = String(base).replace(/\s+/g, '_') || 'play';
    let n = clean;
    for (let k = 2; taken.has(n); k++) n = `${clean}_${k}`;
    taken.add(n);
    return n;
  };
  for (const anim of extraAnimations(all)) {
    const stateName = free(anim);
    // The trigger shares the state's name (inputs and states are named apart).
    const trigger = inputs.some((i) => i.name === stateName) ? free(`play_${stateName}`) : stateName;
    inputs.push({ name: trigger, type: 'trigger' });
    state(stateName, anim, { loop: false });
    go('idle', stateName, [{ input: trigger }], { duration: 0.1 });
    go(stateName, 'idle', [], { exitTime: 1, duration: 0.2 });
  }
  // The death holds while dead: the hurt must not interrupt it.
  if (r.hurt && r.death) transitions.find((t) => t.from === 'any' && t.to === 'hurt').conditions.push({ input: 'dead', value: false });
  return { name, inputs, layers: [{ name: 'base', entry: 'idle', states, transitions }] };
}
