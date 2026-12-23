// SPDX-License-Identifier: MIT OR Apache-2.0
// Golden data for state machines: plays a test rig's state machine with the JavaScript runtime
// (src/core/statemachine.js) through a scripted input timeline and records, per frame, the bone
// world matrices, drawables, draw order, the callbacks in order and each layer's state. The Rust,
// C++, C# and Python runtimes load the skeleton from the file (as JSON, and as .skel from the
// base64 copy, which carries the machine in its extension block), replay the script and compare.
//
// Usage: node machine.mjs [out.golden.json]
//
// Without an out file it writes machine.golden.json, combat.golden.json (input buffers and cancel
// windows) and random.golden.json (random and weighted transitions) next to this script.
//
// A session saved from the editor's state machine debugger (Preview > Save session) becomes a golden
// file too, so what someone tried in the editor is checked in every runtime:
//   node machine.mjs --session <skeleton.json> <session.json> [out.golden.json]
// The skeleton is exported skeleton JSON that holds the machine; the out file defaults to the
// session's name next to this script (the runtimes' golden tests read every *.golden.json here).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../../..');
const load = (p) => import(pathToFileURL(path.join(repo, p)).href);
const { readSkeletonJson, writeSkeletonJson } = await load('src/core/interop.js');
const { readSkeletonBinary, writeSkeletonBinary } = await load('src/core/binary.js');
const { Pose } = await load('src/core/pose.js');
const { StateMachine } = await load('src/core/statemachine.js');
const { machineRigJson } = await load('test/fixtures/machine-rig.js');

const args = process.argv.slice(2);
if (args[0] === '--session') {
  await fromSession(args[1], args[2], args[3]);
  process.exit(0);
}
const out = args[0] ?? path.join(here, 'machine.golden.json');

// ---- The rig: the shared test rig plus a mesh with deform keys and a keyed transform constraint ----

const json = machineRigJson();
json.bones.push({ name: 'tail', parent: 'hip', x: -10, length: 15, rotation: 200 });
json.slots.push({ name: 'cape', bone: 'spine', attachment: 'cape', color: 'ffffffff', dark: '000000' });
json.skins[0].attachments.cape = {
  cape: { type: 'mesh', uvs: [0, 0, 1, 0, 1, 1, 0, 1], triangles: [0, 1, 2, 2, 3, 0], vertices: [0, -5, 20, -5, 20, 5, 0, 5], hull: 4, width: 20, height: 10 },
};
json.transform = [{ name: 'follow', order: 2, bones: ['tail'], target: 'leg', mixRotate: 0.3, mixX: 0, mixY: 0, mixScaleX: 0, mixShearY: 0 }];
Object.assign(json.animations, {
  flap: {
    slots: { cape: { rgba2: [{ time: 0, light: 'ff8080ff', dark: '204060' }, { time: 1, light: '80ff80ff', dark: '000000' }] } },
    deform: { default: { cape: { cape: [{ time: 0 }, { time: 0.5, offset: 2, vertices: [4, 6, 3, -2] }, { time: 1 }] } } },
    transform: { follow: [{ time: 0, mixRotate: 0.3 }, { time: 1, mixRotate: 1 }] },
    bones: { tail: { rotate: [{ time: 0, value: 0 }, { time: 0.5, value: 170 }, { time: 1, value: -170 }] } },
  },
  wave: {
    bones: { arm: { rotate: [{ time: 0, value: 0 }, { time: 0.4, value: 60 }, { time: 0.8, value: 0 }] } },
    drawOrder: [{ time: 0.2, offsets: [{ slot: 'cape', offset: -2 }] }, { time: 0.6 }],
    events: [{ time: 0.4, name: 'footstep', int: 7, string: 'wave' }],
  },
  crouch: { bones: { hip: { translate: [{ time: 0, y: -12 }, { time: 1, y: -12 }] }, spine: { rotate: [{ time: 0, value: 25 }, { time: 1, value: 25 }] } } },
});

const machine = {
  name: 'hero',
  inputs: [
    { name: 'speed', type: 'number', default: 0, min: 0, max: 1 },
    { name: 'grounded', type: 'bool', default: true },
    { name: 'jump', type: 'trigger' },
    { name: 'aim', type: 'number', default: 0, min: 0, max: 1 },
    { name: 'weapon', type: 'enum', values: ['sword', 'bow'] },
    { name: 'move', type: 'vector2' },
    { name: 'crouch', type: 'bool' },
    { name: 'wave', type: 'trigger' },
    { name: 'flap', type: 'number', default: 0.5 },
  ],
  layers: [
    {
      name: 'base',
      entry: 'locomotion',
      groups: [{ name: 'low', entry: 'crouched' }],
      states: [
        { name: 'locomotion', type: 'blend1d', input: 'speed', points: [{ animation: 'idle', at: 0 }, { animation: 'walk', at: 0.5 }, { animation: 'run', at: 1 }] },
        { name: 'jump', type: 'animation', animation: 'jump', loop: false, actions: [{ on: 'enter', type: 'setInput', input: 'grounded', value: false }] },
        { name: 'fall', type: 'animation', animation: 'fall', actions: [{ on: 'exit', type: 'event', name: 'shout', string: 'landed' }] },
        {
          name: 'strafe',
          type: 'blend2d',
          input: 'move',
          sync: 'markers',
          points: [
            { animation: 'idle', at: [0, 0] },
            { animation: 'walk', at: [1, 0] },
            { animation: 'run', at: [0, 1] },
            { animation: 'fall', at: [-1, 0] },
            { animation: 'jump', at: [0, -1] },
          ],
        },
        {
          name: 'aimed',
          type: 'blend2d',
          input: 'move',
          mode: 'directional',
          sync: 'none',
          points: [
            { animation: 'idle', at: [0, 0] },
            { animation: 'walk', at: [1, 0] },
            { animation: 'run', at: [0, 2] },
            { animation: 'crouch', at: [-1, 0] },
          ],
        },
        { name: 'crouched', type: 'animation', animation: 'crouch', group: 'low', speed: 0.5 },
        { name: 'sneak', type: 'animation', animation: 'walk', group: 'low', speedInput: 'speed' },
      ],
      transitions: [
        { from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }], duration: 0.1, mode: 'inertialize' },
        { from: 'jump', to: 'fall', exitTime: 1, duration: 0.15, curve: 'smooth' },
        { from: 'fall', to: 'locomotion', conditions: [{ input: 'grounded' }], duration: 0.1, syncMarkers: true },
        { from: 'locomotion', to: 'strafe', conditions: [{ input: 'move', component: 'length', op: '>', value: 0.2 }], duration: 0.2, curve: [0.25, 0.1, 0.25, 1], interrupt: 'source' },
        { from: 'strafe', to: 'locomotion', conditions: [{ input: 'move', component: 'length', op: '<=', value: 0.2 }], duration: 0.2, syncMarkers: true },
        { from: 'strafe', to: 'aimed', conditions: [{ input: 'weapon', op: '==', value: 'bow' }], duration: 0.3, interrupt: 'targetThenSource', orderedInterruption: false },
        { from: 'aimed', to: 'strafe', conditions: [{ input: 'weapon', op: '!=', value: 'bow' }], duration: 0.1, actions: [{ type: 'event', name: 'shout' }, { type: 'fire', input: 'wave' }] },
        { from: 'aimed', to: 'fall', conditions: [{ input: 'move', component: 'y', op: '<', value: -0.5 }], duration: 0.1, mode: 'inertialize' },
        { from: 'any', to: 'low', conditions: [{ input: 'crouch' }, { input: 'speed', op: '<=', value: 0.1 }], duration: 0.1 },
        { from: 'low', to: 'locomotion', conditions: [{ input: 'crouch', value: false }], duration: 0.5, durationUnit: 'normalized' },
        { from: 'crouched', to: 'sneak', conditions: [{ input: 'speed', op: '>', value: 0.1 }], duration: 0.1 },
        { from: 'sneak', to: 'crouched', conditions: [{ input: 'speed', op: '<=', value: 0.1 }], duration: 0.1, offset: 0.25 },
      ],
    },
    {
      name: 'aim',
      weightInput: 'aim',
      mask: { default: 0, bones: { spine: 1, arm: 0.5 }, slots: { gun: 1 } },
      entry: 'aiming',
      states: [
        { name: 'aiming', type: 'animation', animation: 'aim' },
        { name: 'rest', type: 'empty' },
      ],
      transitions: [{ from: 'aiming', to: 'aiming', conditions: [{ input: 'move', component: 'x', op: '>', value: 0.7 }], duration: 0.05, interrupt: 'none' }],
    },
    {
      name: 'extras',
      mode: 'additive',
      weight: 0.8,
      entry: 'still',
      states: [
        { name: 'still', type: 'empty' },
        { name: 'waving', type: 'animation', animation: 'wave', loop: false, actions: [{ on: 'enter', type: 'setInput', input: 'flap', value: 1 }] },
        { name: 'flapping', type: 'direct', points: [{ animation: 'flap', input: 'flap' }, { animation: 'flash', input: 'aim' }] },
      ],
      transitions: [
        { from: 'still', to: 'waving', conditions: [{ input: 'wave' }], duration: 0 },
        { from: 'waving', to: 'flapping', exitTime: 1, duration: 0.2 },
        { from: 'flapping', to: 'waving', conditions: [{ input: 'wave' }], duration: 0.1, interrupt: 'source' },
      ],
    },
  ],
};
json.stateMachines = {
  version: 1,
  machines: [machine],
  markers: {
    walk: [{ time: 0.1, name: 'L' }, { time: 0.6, name: 'R' }],
    run: [{ time: 0.05, name: 'L' }, { time: 0.3, name: 'R' }],
    idle: [{ time: 0.5, name: 'R' }],
  },
};

// ---- The script: [frame, op, ...args]; ops run before that frame's update ----

const DT = 1 / 30;
const FRAMES = 200;
const script = [
  [5, 'set', 'speed', 0.3],
  [15, 'set', 'speed', 0.8],
  [25, 'fire', 'jump'],
  [27, 'set', 'speed', 0.2],
  [45, 'set', 'grounded', true],
  [55, 'set', 'move', [0.5, 0.3]],
  [62, 'set', 'move', [-0.4, 0.6]],
  [62, 'set', 'aim', 0.7],
  [70, 'set', 'weapon', 'bow'],
  [72, 'set', 'move', [0.9, 0.1]],
  [80, 'set', 'move', [0.3, -1.4]],
  [86, 'set', 'weapon', 'sword'],
  [90, 'set', 'move', [0.6, 0.6]],
  [96, 'set', 'weapon', 'bow'],
  [100, 'set', 'move', [0, 0]],
  [102, 'set', 'weapon', 'sword'],
  [108, 'set', 'speed', 0],
  [110, 'set', 'crouch', true],
  [115, 'set', 'speed', 0.5],
  [125, 'set', 'speed', 0],
  [130, 'set', 'crouch', false],
  [131, 'set', 'grounded', true],
  [140, 'travel', 'base', 'aimed'],
  [141, 'set', 'move', [0.2, 0.9]],
  [150, 'fire', 'wave'],
  [158, 'setState', 'base', 'fall', 0.2],
  [163, 'setState', 'aim', 'rest', 0],
  [166, 'fire', 'wave'],
  [175, 'travel', 'base', 'low'],
  [176, 'set', 'aim', 0],
  [185, 'setState', 'base', 'locomotion', 0],
  [190, 'set', 'speed', 1],
];
// Frames with another step, so velocities and clocks see uneven time.
const steps = { 30: 1 / 60, 31: 1 / 60, 64: 0.05, 120: 0.08, 170: 0 };

// ---- Play ----

/** Plays `script` on machine `name` of skeleton `sk` (`count` updates); returns the frames. */
function play(sk, { name, script, dt, steps, count, seed }) {
  const pose = new Pose(sk);
  const m = new StateMachine(sk, name, seed);
  const log = [];
  m.addListener({
    stateEnter: (l, s) => log.push(`enter ${l}/${s}`),
    stateExit: (l, s) => log.push(`exit ${l}/${s}`),
    transitionStart: (l, a, b) => log.push(`start ${l} ${a}>${b}`),
    transitionEnd: (l, a, b) => log.push(`end ${l} ${a}>${b}`),
    event: (l, s, e) => log.push(`event ${l}/${s} ${e.name} ${e.int} ${e.float} ${e.string ?? ''} ${e.loop}`),
  });
  const frames = [];
  for (let f = 0; f < count; f++) {
    for (const [at, op, ...args] of script) {
      if (at !== f) continue;
      const ok = op === 'set' ? m.set(args[0], args[1]) : op === 'fire' ? m.fire(args[0]) : op === 'travel' ? m.travel(args[0], args[1]) : m.setState(args[0], args[1], args[2]);
      if (!ok) throw new Error(`script op failed at frame ${f}: ${op} ${args.join(' ')}`);
    }
    m.update(steps[f] ?? dt);
    m.apply(pose);
    frames.push({
      world: pose.world.flatMap((w) => [w.a, w.b, w.c, w.d, w.tx, w.ty]),
      drawOrder: [...pose.drawOrder],
      quads: pose.quads(sk).map((q) => ({ slot: q.slot, image: q.image, positions: q.positions.flat(), color: q.color.slice(0, 4) })),
      log: log.splice(0),
      states: m.layers.map((l) => {
        const t = m.transitionOf(l.data.name);
        return t ? `${m.currentState(l.data.name)} ${t.from}>${t.to} ${t.progress}` : m.currentState(l.data.name);
      }),
      inputs: m.data.inputs.map((i) => m.get(i.name)),
    });
  }

  return frames;
}

writeGolden(out, json, { name: 'hero', script, dt: DT, steps, count: FRAMES });
if (!args[0]) {
  writeGolden(path.join(here, 'combat.golden.json'), ...combat());
  writeGolden(path.join(here, 'random.golden.json'), ...random());
}

/**
 * Input buffers and cancel windows: presses that wait, run out or are used by one layer of two,
 * windows on states that loop, play once and play backwards, from any state and a group, crossed by
 * long frames, and a travel that ignores them.
 */
function combat() {
  const rig = machineRigJson();
  rig.animations.swing = { bones: { arm: { rotate: [{ time: 0, value: 0 }, { time: 0.3, value: 120 }, { time: 0.8, value: 0 }] } }, events: [{ time: 0.3, name: 'footstep' }] };
  const machine = {
    name: 'fighter',
    inputs: [
      { name: 'attack', type: 'trigger', buffer: 0.2 },
      { name: 'dash', type: 'trigger', buffer: 0.35 },
      { name: 'parry', type: 'trigger' },
      { name: 'echo', type: 'trigger', buffer: 0.1 },
      { name: 'stun', type: 'trigger', buffer: 0 },
      { name: 'pace', type: 'number', default: 1, min: -2, max: 2 },
    ],
    layers: [
      {
        name: 'body',
        entry: 'idle',
        groups: [{ name: 'moves', entry: 'swing' }],
        states: [
          { name: 'idle', type: 'animation', animation: 'idle', speedInput: 'pace' },
          { name: 'swing', type: 'animation', animation: 'swing', loop: false, group: 'moves' },
          { name: 'swing2', type: 'animation', animation: 'swing', loop: false, group: 'moves', speed: 1.5 },
          { name: 'dash', type: 'animation', animation: 'run', loop: false },
          { name: 'parry', type: 'animation', animation: 'aim' },
          { name: 'stunned', type: 'animation', animation: 'fall', loop: false },
        ],
        transitions: [
          { from: 'any', to: 'stunned', conditions: [{ input: 'stun' }], window: [0.1, 1], duration: 0.05 },
          { from: 'moves', to: 'dash', conditions: [{ input: 'dash' }], window: [0.4, 0.7], duration: 0.1 },
          { from: 'swing', to: 'swing2', conditions: [{ input: 'attack' }], window: [0.5, 1], duration: 0.05, actions: [{ type: 'fire', input: 'echo' }] },
          { from: 'swing', to: 'idle', exitTime: 1.2, duration: 0.15 },
          { from: 'swing2', to: 'idle', exitTime: 1, duration: 0.15, interrupt: 'target' },
          { from: 'idle', to: 'swing', conditions: [{ input: 'attack' }], duration: 0.05 },
          { from: 'idle', to: 'parry', conditions: [{ input: 'parry' }], window: [0.25, 0.3], duration: 0 },
          { from: 'idle', to: 'dash', conditions: [{ input: 'dash' }], window: [0.8, 1], duration: 0.05 },
          { from: 'parry', to: 'idle', exitTime: 0.5, window: [0.4, 0.6], duration: 0.1 },
          { from: 'dash', to: 'idle', exitTime: 1, duration: 0.1 },
          { from: 'stunned', to: 'idle', window: [0.2, 0.25], duration: 0.1 },
        ],
      },
      {
        name: 'arms',
        mode: 'additive',
        weight: 0.5,
        entry: 'rest',
        states: [
          { name: 'rest', type: 'empty' },
          { name: 'follow', type: 'animation', animation: 'swing', loop: false },
        ],
        transitions: [
          { from: 'rest', to: 'follow', conditions: [{ input: 'attack' }], duration: 0.1 },
          { from: 'rest', to: 'follow', conditions: [{ input: 'echo' }], duration: 0.1 },
          { from: 'follow', to: 'rest', exitTime: 0.5, duration: 0.1 },
        ],
      },
    ],
  };
  rig.stateMachines = { version: 1, machines: [machine] };
  const script = [
    [4, 'fire', 'attack'], // used at once, by both layers
    [9, 'fire', 'attack'], // runs out before the swing's window
    [14, 'fire', 'attack'], // waits for the window
    [18, 'fire', 'dash'], // waits for its window on the group
    [45, 'fire', 'parry'], // no buffer: misses the short window
    [47, 'fire', 'parry'], // a long frame crosses the whole window
    [60, 'fire', 'dash'], // waits for the loop's end
    [90, 'fire', 'stun'],
    [110, 'set', 'pace', -1],
    [112, 'fire', 'dash'],
    [130, 'set', 'pace', 2],
    [131, 'fire', 'attack'],
    [150, 'travel', 'body', 'swing2'],
    [152, 'fire', 'dash'], // fired again before it is used: the wait starts over
    [156, 'fire', 'dash'],
    [175, 'fire', 'parry'],
    [176, 'fire', 'parry'],
    [177, 'fire', 'parry'],
    [178, 'fire', 'parry'],
    [180, 'setState', 'body', 'idle', 0],
    [181, 'fire', 'attack'],
    [184, 'setState', 'body', 'swing', 0],
    [185, 'fire', 'attack'],
    [205, 'fire', 'parry'],
    [206, 'fire', 'attack'],
  ];
  // Long frames that jump over a whole window, and updates of no time.
  const steps = { 20: 0.01, 47: 0.6, 113: 0.5, 157: 0.25, 176: 0, 186: 0, 188: 0.5, 205: 0.9 };
  return [rig, { name: 'fighter', script, dt: DT, steps, count: 230 }];
}

/**
 * Random and weighted transitions: picks from a state, a group and any state, that do not repeat,
 * behind an ordinary transition, with triggers and windows, during blends, on two layers that share
 * the generator, with a seed above 2^31.
 */
function random() {
  const rig = machineRigJson();
  const once = (name, animation, more) => ({ name, type: 'animation', animation, loop: false, ...more });
  const machine = {
    name: 'crowd',
    inputs: [
      { name: 'attack', type: 'trigger', buffer: 0.2 },
      { name: 'hit', type: 'trigger' },
      { name: 'calm', type: 'bool', default: false },
      { name: 'crouch', type: 'bool', default: false },
    ],
    layers: [
      {
        name: 'body',
        entry: 'idle',
        groups: [{ name: 'attacks', entry: 'slash' }],
        states: [
          { name: 'idle', type: 'animation', animation: 'idle', speed: 3 },
          once('look', 'aim', { speed: 4 }),
          once('stretch', 'run', { speed: 3 }),
          once('yawn', 'fall', { speed: 3 }),
          once('slash', 'run', { group: 'attacks', speed: 2 }),
          once('stab', 'aim', { group: 'attacks', speed: 2 }),
          once('hurt', 'fall', { speed: 3 }),
          once('stagger', 'aim', { speed: 3 }),
        ],
        transitions: [
          { from: 'any', to: 'hurt', conditions: [{ input: 'hit' }], weight: 2, duration: 0.2, self: true, interrupt: 'target' },
          { from: 'any', to: 'stagger', conditions: [{ input: 'hit' }], weight: 1, duration: 0.2, interrupt: 'target' },
          { from: 'attacks', to: 'look', conditions: [{ input: 'crouch', value: true }], weight: 0.5, duration: 0.05 },
          { from: 'attacks', to: 'yawn', conditions: [{ input: 'crouch', value: true }], weight: 0.25, window: [0.3, 1], duration: 0.05 },
          // Before the picks: an ordinary transition still goes first.
          { from: 'idle', to: 'stretch', conditions: [{ input: 'calm', value: true }], exitTime: 1, duration: 0.05 },
          { from: 'idle', to: 'look', exitTime: 1, weight: 3, repeat: false, duration: 0.05 },
          { from: 'idle', to: 'stretch', exitTime: 1, weight: 1.5, duration: 0.05, interrupt: 'source' },
          { from: 'idle', to: 'yawn', exitTime: 1, weight: 0.1, repeat: false, duration: 0.05 },
          { from: 'idle', to: 'slash', conditions: [{ input: 'attack' }], weight: 1, repeat: false, duration: 0.05 },
          { from: 'idle', to: 'stab', conditions: [{ input: 'attack' }], weight: 1, repeat: false, duration: 0.05 },
          ...['look', 'stretch', 'yawn', 'slash', 'stab', 'hurt', 'stagger'].map((from) => ({ from, to: 'idle', exitTime: 1, duration: 0.05 })),
        ],
      },
      {
        name: 'arms',
        mode: 'additive',
        weight: 0.5,
        entry: 'rest',
        states: [{ name: 'rest', type: 'animation', animation: 'idle', speed: 4 }, once('wave', 'aim', { speed: 4 }), once('shrug', 'run', { speed: 4 })],
        transitions: [
          { from: 'rest', to: 'wave', exitTime: 1, weight: 1, duration: 0 },
          { from: 'rest', to: 'shrug', exitTime: 1, weight: 1, duration: 0 },
          // Alone with a weight: it always fires, and draws no number.
          { from: 'wave', to: 'rest', exitTime: 1, weight: 5, repeat: false, duration: 0 },
          { from: 'shrug', to: 'rest', exitTime: 1, duration: 0 },
        ],
      },
    ],
  };
  rig.stateMachines = { version: 1, machines: [machine] };
  const script = [];
  for (let f = 23; f < 600; f += 23) script.push([f, 'fire', 'attack']);
  for (let f = 40; f < 600; f += 61) script.push([f, 'fire', 'hit'], [f + 2, 'fire', 'hit'], [f + 4, 'fire', 'hit']);
  script.push([200, 'set', 'crouch', true], [330, 'set', 'crouch', false], [340, 'set', 'calm', true], [400, 'set', 'calm', false], [450, 'travel', 'body', 'yawn']);
  script.sort((a, b) => a[0] - b[0]);
  return [rig, { name: 'crowd', script, seed: 3405691582, dt: DT, steps: { 77: 0.4, 78: 0 }, count: 600 }];
}

/** Records `run` on skeleton JSON `json` (and on its .skel copy) and writes the golden file `file`. */
function writeGolden(file, json, run) {
  const sk = readSkeletonJson(structuredClone(json), 'machine').skeleton;
  const frames = play(sk, run);
  // The same skeleton as .skel: the machine travels in its extension block.
  const bytes = writeSkeletonBinary(writeSkeletonJson(sk, { version: '4.3', binary: true }).json);
  const skel = Buffer.from(bytes).toString('base64');
  // Its numbers are 32-bit floats, so it gets its own frames.
  const skelFrames = play(readSkeletonJson(readSkeletonBinary(bytes), 'machine').skeleton, run);
  const { name, script, dt, steps, seed } = run;
  fs.writeFileSync(file, `${JSON.stringify({ machine: name, seed, skeleton: json, skel, dt, steps, script, frames, skelFrames })}\n`);
  console.log(`${file}: ${frames.length} frames, ${frames.reduce((n, f) => n + f.log.length, 0)} callbacks, ${fs.statSync(file).size} bytes`);
}

/** Turns a debugger session (docs/state-machines-format.md, "Debugger sessions") into a golden file. */
async function fromSession(skeletonPath, sessionPath, file) {
  if (!skeletonPath || !sessionPath) throw new Error('usage: node machine.mjs --session <skeleton.json> <session.json> [out.golden.json]');
  const json = JSON.parse(fs.readFileSync(skeletonPath, 'utf8'));
  const session = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
  if (session.format !== 'rigby2d-machine-session') throw new Error(`${sessionPath}: not a state machine session`);
  if (!json.stateMachines?.machines?.some((m) => m.name === session.machine)) throw new Error(`${skeletonPath}: no state machine named '${session.machine}'`);
  // The golden format has one step (the most common) and the updates that differ from it.
  const counts = new Map();
  for (const s of session.steps) counts.set(s, (counts.get(s) ?? 0) + 1);
  const dt = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 1 / 60;
  const steps = {};
  session.steps.forEach((s, f) => {
    if (s !== dt) steps[f] = s;
  });
  const base = path.basename(sessionPath).replace(/(\.session)?\.json$/i, '');
  writeGolden(file ?? path.join(here, `${base}.golden.json`), json, { name: session.machine, script: session.script, seed: session.seed, dt, steps, count: session.steps.length });
}
