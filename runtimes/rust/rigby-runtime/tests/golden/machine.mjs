// SPDX-License-Identifier: MIT OR Apache-2.0
// Golden data for state machines: plays a test rig's state machine with the JavaScript runtime
// (src/core/statemachine.js) through a scripted input timeline and records, per frame, the bone
// world matrices, drawables, draw order, the callbacks in order and each layer's state. The Rust,
// C++, C# and Python runtimes load the skeleton from the file (as JSON, and as .skel from the
// base64 copy, which carries the machine in its extension block), replay the script and compare.
//
// Usage: node machine.mjs [out.golden.json]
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
function play(sk, { name, script, dt, steps, count }) {
  const pose = new Pose(sk);
  const m = new StateMachine(sk, name);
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

/** Records `run` on skeleton JSON `json` (and on its .skel copy) and writes the golden file `file`. */
function writeGolden(file, json, run) {
  const sk = readSkeletonJson(structuredClone(json), 'machine').skeleton;
  const frames = play(sk, run);
  // The same skeleton as .skel: the machine travels in its extension block.
  const bytes = writeSkeletonBinary(writeSkeletonJson(sk, { version: '4.3', binary: true }).json);
  const skel = Buffer.from(bytes).toString('base64');
  // Its numbers are 32-bit floats, so it gets its own frames.
  const skelFrames = play(readSkeletonJson(readSkeletonBinary(bytes), 'machine').skeleton, run);
  const { name, script, dt, steps } = run;
  fs.writeFileSync(file, `${JSON.stringify({ machine: name, skeleton: json, skel, dt, steps, script, frames, skelFrames })}\n`);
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
  writeGolden(file ?? path.join(here, `${base}.golden.json`), json, { name: session.machine, script: session.script, dt, steps, count: session.steps.length });
}
