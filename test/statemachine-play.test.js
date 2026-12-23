// SPDX-License-Identifier: MIT OR Apache-2.0
// State machine playback (src/core/statemachine.js): inputs, triggers, state clocks, exit times,
// choosing transitions, interruption, actions, events and the order of callbacks. Every rule here
// is in docs/state-machines-format.md, and the other runtimes are tested against the same output.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSkeletonJson } from '../src/core/interop.js';
import { StateMachine, blend1dWeights, trackLength } from '../src/core/statemachine.js';
import { heroMachines, machineRigJson } from './fixtures/machine-rig.js';

/** A machine on the test rig: heroMachines() changed by `edit`, with a log of callbacks. */
function play(edit, name) {
  const sm = heroMachines();
  if (edit) edit(sm.machines[0]);
  const sk = readSkeletonJson({ ...machineRigJson(), stateMachines: sm }, 'rig').skeleton;
  const m = new StateMachine(sk, name);
  const log = [];
  m.addListener({
    stateEnter: (l, s) => log.push(`enter ${l}/${s}`),
    stateExit: (l, s) => log.push(`exit ${l}/${s}`),
    transitionStart: (l, a, b) => log.push(`start ${l} ${a}->${b}`),
    transitionEnd: (l, a, b) => log.push(`end ${l} ${a}->${b}`),
    event: (l, s, e) => log.push(`event ${l}/${s} ${e.name}${e.loop ? ` loop ${e.loop}` : ''}`),
  });
  const take = () => log.splice(0);
  return { m, sk, take };
}

/** Runs `n` updates of `dt` seconds. */
function run(m, n, dt = 0.1) {
  for (let i = 0; i < n; i++) m.update(dt);
}

const noEvents = (list) => list.filter((e) => !e.startsWith('event'));

test('the first update enters every layer at its entry, in layer order', () => {
  const { m, take } = play();
  assert.equal(m.currentState(0), 'locomotion');
  assert.deepEqual(take(), []);
  m.update(0.1);
  assert.deepEqual(take(), ['enter base/locomotion', 'enter aim/aiming']);
  assert.equal(m.currentState('aim'), 'aiming');
  assert.equal(m.currentState('nope'), null);
});

test('inputs: set, get, ranges and kinds', () => {
  const { m } = play();
  assert.equal(m.get('speed'), 0);
  assert.equal(m.set('speed', 3), true);
  assert.equal(m.get('speed'), 1);
  assert.equal(m.set('speed', -1), true);
  assert.equal(m.get('speed'), 0);
  assert.equal(m.set('speed', 'fast'), false);
  assert.equal(m.set('speed', NaN), false);
  assert.equal(m.get('grounded'), true);
  assert.equal(m.set('grounded', 0), false);
  assert.equal(m.set('grounded', false), true);
  assert.equal(m.get('grounded'), false);
  assert.equal(m.get('weapon'), 'sword');
  assert.equal(m.set('weapon', 'axe'), false);
  assert.equal(m.set('weapon', 'bow'), true);
  assert.equal(m.get('weapon'), 'bow');
  assert.deepEqual(m.get('move'), [0, 0]);
  assert.equal(m.set('move', [1, -2]), true);
  assert.deepEqual(m.get('move'), [1, -2]);
  assert.equal(m.set('move', [1]), false);
  assert.equal(m.set('nothing', 1), false);
  assert.equal(m.get('nothing'), undefined);
  assert.equal(m.fire('speed'), false);
  assert.equal(m.set('jump', true), true);
  assert.equal(m.get('jump'), true);
  m.reset();
  assert.deepEqual([m.get('speed'), m.get('grounded'), m.get('weapon'), m.get('jump')], [0, true, 'sword', false]);
});

test('a trigger lasts until the end of the next update', () => {
  const { m } = play((mm) => (mm.layers[0].transitions = []));
  m.update(0.1);
  m.fire('jump');
  assert.equal(m.get('jump'), true);
  m.update(0.1);
  assert.equal(m.get('jump'), false);
});

test('a trigger takes a transition; enter actions run', () => {
  const { m, take } = play();
  m.update(0.1);
  take();
  m.fire('jump');
  m.update(0.1);
  assert.deepEqual(take(), ['start base locomotion->jump', 'enter base/jump']);
  assert.equal(m.get('grounded'), false); // set by jump's enter action
  assert.equal(m.currentState(), 'jump');
  assert.deepEqual(m.transitionOf(), { from: 'locomotion', to: 'jump', progress: 0 });
});

test('a timed transition ends after its duration: end, then the source exits', () => {
  const { m, take } = play();
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  take();
  m.update(0.05);
  assert.equal(m.transitionOf().progress, 0.5);
  assert.deepEqual(noEvents(take()), []);
  m.update(0.05);
  assert.deepEqual(noEvents(take()), ['end base locomotion->jump', 'exit base/locomotion']);
  assert.equal(m.transitionOf(), null);
});

test('an event key at the start of a state fires once, on its first update', () => {
  const { m, take } = play();
  m.update(0.1);
  m.fire('jump');
  m.update(0.1); // enters jump
  assert.deepEqual(take().filter((e) => e.startsWith('event')), []);
  m.update(0.1); // first advance: the key at 0 fires
  assert.deepEqual(take().filter((e) => e.startsWith('event')), ['event base/jump shout']);
  run(m, 3);
  assert.deepEqual(take().filter((e) => e.startsWith('event')), []);
});

test('exit time: a once state leaves when it reaches its end', () => {
  const { m, take } = play();
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  run(m, 5);
  assert.equal(m.currentState(), 'jump');
  take();
  m.update(0.1); // jump (0.6 s) reaches n = 1
  assert.deepEqual(take(), ['start base jump->fall', 'enter base/fall']);
  run(m, 2);
  assert.deepEqual(take(), ['end base jump->fall', 'exit base/jump']);
  run(m, 10);
  assert.equal(m.currentState(), 'fall'); // grounded is false
  m.set('grounded', true);
  m.update(0.1);
  assert.equal(m.currentState(), 'locomotion');
});

test('exit time below 1 on a looping state is met once per loop', () => {
  const { m, take } = play((mm) => {
    const l = mm.layers[0];
    l.entry = 'fall';
    l.transitions = [{ from: 'fall', to: 'jump', exitTime: 0.5, conditions: [{ input: 'speed', op: '>', value: 0.5 }] }];
  });
  m.update(0.1);
  run(m, 6); // n = 0.7: passed 0.5 while speed was 0
  m.set('speed', 1);
  run(m, 7); // n = 1.4
  assert.equal(m.currentState(), 'fall');
  take();
  m.update(0.1); // n = 1.5
  assert.deepEqual(noEvents(take()), ['start base fall->jump', 'enter base/jump', 'end base fall->jump', 'exit base/fall']);
});

test('an exit time equal to the entry offset is met on entry only', () => {
  const { m } = play((mm) => {
    mm.layers[0].transitions = [
      { from: 'locomotion', to: 'fall', conditions: [{ input: 'jump' }], offset: 0.5 },
      { from: 'fall', to: 'jump', exitTime: 0.5, conditions: [{ input: 'grounded', value: false }] },
    ];
  });
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  assert.equal(m.currentState(), 'fall');
  m.set('grounded', false);
  m.update(0.1); // n moved 0.5 → 0.6: 0.5 was not crossed
  assert.equal(m.currentState(), 'fall');
  run(m, 9); // n = 1.5
  assert.equal(m.currentState(), 'jump');
});

test('a cut reports start, enter, end and exit, each followed by its actions', () => {
  const { m, take } = play((mm) => {
    mm.layers[0].transitions = [{ from: 'locomotion', to: 'fall', conditions: [{ input: 'jump' }], actions: [{ type: 'event', name: 'shout', string: 'go' }] }];
    mm.layers[0].states[2].actions = [{ on: 'enter', type: 'event', name: 'shout' }];
    mm.layers[0].states[0].actions = [{ on: 'exit', type: 'event', name: 'footstep', int: 7 }];
  });
  m.update(0.1);
  take();
  m.fire('jump');
  m.update(0.1);
  assert.deepEqual(take(), [
    'start base locomotion->fall',
    'event base/locomotion shout',
    'enter base/fall',
    'event base/fall shout',
    'end base locomotion->fall',
    'exit base/locomotion',
    'event base/locomotion footstep',
  ]);
});

test('action events carry the skeleton event definition with overrides', () => {
  const { m } = play((mm) => {
    mm.layers[0].states[0].actions = [{ on: 'enter', type: 'event', name: 'footstep', float: 2.5 }];
  });
  const got = [];
  m.addListener({ event: (layer, state, e) => got.push({ layer, state, ...e }) });
  m.update(0.1);
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].layer, got[0].state, got[0].name, got[0].int, got[0].float], ['base', 'locomotion', 'footstep', 1, 2.5]);
});

test('any-state transitions come first and skip the current state unless self', () => {
  const { m, take } = play((mm) => {
    mm.layers[0].transitions = [
      { from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }] },
      { from: 'any', to: 'fall', conditions: [{ input: 'jump' }] },
    ];
  });
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  assert.equal(m.currentState(), 'fall');
  take();
  m.fire('jump');
  m.update(0.1);
  assert.deepEqual(take(), []);

  const self = play((mm) => (mm.layers[0].transitions = [{ from: 'any', to: 'locomotion', conditions: [{ input: 'jump' }], self: true }]));
  self.m.update(0.1);
  self.take();
  self.m.fire('jump');
  self.m.update(0.1);
  assert.deepEqual(self.take(), ['start base locomotion->locomotion', 'enter base/locomotion', 'end base locomotion->locomotion', 'exit base/locomotion']);
});

test('a state may transition to itself explicitly', () => {
  const { m, take } = play((mm) => (mm.layers[0].transitions = [{ from: 'locomotion', to: 'locomotion', conditions: [{ input: 'jump' }] }]));
  m.update(0.1);
  take();
  m.fire('jump');
  m.update(0.1);
  assert.deepEqual(take(), ['start base locomotion->locomotion', 'enter base/locomotion', 'end base locomotion->locomotion', 'exit base/locomotion']);
});

test('group transitions apply anywhere inside the group, before the state own', () => {
  const { m } = play((mm) => {
    const l = mm.layers[0];
    l.groups = [{ name: 'air', entry: 'jump' }];
    l.states[1].group = 'air';
    l.states[2].group = 'air';
    l.transitions = [
      { from: 'locomotion', to: 'air', conditions: [{ input: 'jump' }] },
      { from: 'jump', to: 'fall', conditions: [{ input: 'speed', op: '>', value: 0.5 }] },
      { from: 'air', to: 'locomotion', conditions: [{ input: 'speed', op: '>', value: 0.5 }] },
    ];
  });
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  assert.equal(m.currentState(), 'jump');
  m.set('speed', 1);
  m.update(0.1);
  assert.equal(m.currentState(), 'locomotion');
});

test('at most one transition per layer per update', () => {
  const { m } = play((mm) => {
    mm.layers[0].transitions = [
      { from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }] },
      { from: 'jump', to: 'fall' },
    ];
  });
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  assert.equal(m.currentState(), 'jump');
  m.update(0.1);
  assert.equal(m.currentState(), 'fall');
});

test('interruption: none, target, and source (ordered or not)', () => {
  const machine = (interrupt, ordered) =>
    play((mm) => {
      mm.layers[0].transitions = [
        { from: 'locomotion', to: 'fall', conditions: [{ input: 'speed', op: '>', value: 0.9 }] },
        { from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }], duration: 1, interrupt, orderedInterruption: ordered },
        { from: 'locomotion', to: 'fall', conditions: [{ input: 'weapon', op: '==', value: 'bow' }] },
        { from: 'jump', to: 'fall', conditions: [{ input: 'grounded', value: true }] },
      ];
      mm.layers[0].states[1].actions = [];
    }).m;
  const start = (m) => {
    m.update(0.1);
    m.fire('jump');
    m.update(0.1);
    assert.equal(m.currentState(), 'jump');
  };
  let m = machine('none');
  start(m);
  m.update(0.1);
  assert.deepEqual([m.currentState(), m.transitionOf().from], ['jump', 'locomotion']);

  m = machine('target');
  start(m);
  m.update(0.1);
  assert.equal(m.currentState(), 'fall');

  m = machine('source', true);
  start(m);
  m.set('weapon', 'bow'); // after the active transition: not allowed
  m.update(0.1);
  assert.equal(m.currentState(), 'jump');
  m.set('speed', 1); // before it: allowed
  m.update(0.1);
  assert.equal(m.currentState(), 'fall');

  m = machine('source', false);
  start(m);
  m.set('weapon', 'bow');
  m.update(0.1);
  assert.equal(m.currentState(), 'fall');
});

test('an interrupted transition ends and its source exits first; the new one blends from a frozen pose', () => {
  const { m, take } = play((mm) => {
    mm.layers[0].transitions = [
      { from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }], duration: 1, interrupt: 'target' },
      { from: 'jump', to: 'fall', conditions: [{ input: 'speed', op: '>', value: 0.5 }], duration: 0.5 },
    ];
    mm.layers[0].states[1].actions = [];
  });
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  take();
  m.set('speed', 1);
  m.update(0.1);
  assert.deepEqual(noEvents(take()), ['end base locomotion->jump', 'exit base/locomotion', 'start base jump->fall', 'enter base/fall']);
  assert.deepEqual(m.transitionOf(), { from: 'jump', to: 'fall', progress: 0 });
  assert.equal(m.layers[0].transition.frozen, true);
  run(m, 5);
  assert.deepEqual(noEvents(take()), ['end base jump->fall', 'exit base/jump']);
});

test('any-state transitions may interrupt any blend', () => {
  const { m } = play((mm) => {
    mm.layers[0].transitions = [
      { from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }], duration: 1 },
      { from: 'any', to: 'fall', conditions: [{ input: 'speed', op: '>', value: 0.5 }] },
    ];
  });
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  m.set('speed', 1);
  m.update(0.1);
  assert.equal(m.currentState(), 'fall');
});

test('a normalised duration is a fraction of the source length', () => {
  const { m } = play((mm) => {
    mm.layers[0].transitions = [{ from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }], duration: 0.5, durationUnit: 'normalized' }];
    mm.layers[0].states[0] = { name: 'locomotion', type: 'animation', animation: 'run' }; // 0.5 s
  });
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  assert.equal(m.layers[0].transition.duration, 0.25);
});

test('event keys fire per loop, from the heaviest blend point', () => {
  const { m, take } = play();
  m.set('speed', 0.5); // walk only
  m.update(0.1);
  take();
  run(m, 20); // walk is 1 s: keys at 0.25 and 0.75
  assert.deepEqual(take(), [
    'event base/locomotion footstep',
    'event base/locomotion footstep',
    'event base/locomotion footstep loop 1',
    'event base/locomotion footstep loop 1',
  ]);
  m.set('speed', 0.3); // 40% idle, 60% walk: walk's keys
  run(m, 10);
  assert.equal(take().length, 2);
  m.set('speed', 0.2); // 60% idle: idle has no keys
  run(m, 10);
  assert.deepEqual(take(), []);
});

test('a layer at weight 0 fires no event keys', () => {
  const { m, take } = play((mm) => (mm.layers[1].states[0].animation = 'walk'));
  m.update(0.1);
  take();
  run(m, 10);
  assert.deepEqual(take(), []);
  m.set('aim', 1);
  run(m, 10);
  assert.deepEqual(take(), ['event aim/aiming footstep loop 1', 'event aim/aiming footstep loop 1']);
});

test('a synced blend keeps one phase; its length is the weighted average', () => {
  const { m } = play();
  m.set('speed', 0.75); // walk and run half each: (1 + 0.5) / 2 s
  m.update(0.1);
  const track = m.layers[0].current;
  assert.deepEqual([...track.weights], [0, 0.5, 0.5]);
  assert.equal(trackLength(m.sk, track), 0.75);
  m.update(0.3);
  assert.ok(Math.abs(track.phase - 0.4 / 0.75) < 1e-12);
  assert.equal(track.n1, track.phase);
});

test('speed and speed inputs scale the clock', () => {
  const { m } = play((mm) => {
    mm.layers[0].states[2].speed = 2;
    mm.layers[0].states[2].speedInput = 'aim';
    mm.layers[0].entry = 'fall';
    mm.layers[0].transitions = [];
  });
  m.set('aim', 0.25);
  m.update(0.1);
  assert.ok(Math.abs(m.layers[0].current.time - 0.05) < 1e-12);
});

test('blend weights: 1D and direct', () => {
  const pts = [{ at: 0 }, { at: 0.5 }, { at: 1 }];
  const w = new Float64Array(3);
  assert.deepEqual([...blend1dWeights(pts, -1, w)], [1, 0, 0]);
  assert.deepEqual([...blend1dWeights(pts, 0.25, w)], [0.5, 0.5, 0]);
  assert.deepEqual([...blend1dWeights(pts, 0.5, w)], [0, 1, 0]);
  assert.deepEqual([...blend1dWeights(pts, 0.75, w)], [0, 0.5, 0.5]);
  assert.deepEqual([...blend1dWeights(pts, 9, w)], [0, 0, 1]);
  assert.deepEqual([...blend1dWeights([{ at: 2 }], 0, new Float64Array(1))], [1]);

  const { m } = play((mm) => {
    mm.layers[0].states.push({ name: 'mix', type: 'direct', points: [{ animation: 'walk', input: 'speed' }, { animation: 'aim', input: 'aim' }] });
    mm.layers[0].entry = 'mix';
  });
  m.set('speed', 0.5);
  m.set('aim', 0.25);
  m.update(0.1);
  assert.deepEqual([...m.layers[0].current.weights], [0.5, 0.25]);
  m.set('speed', 1);
  m.set('aim', 1);
  m.update(0.1);
  assert.deepEqual([...m.layers[0].current.weights], [0.5, 0.5]);
});

test('an action fires a trigger for the next update', () => {
  const { m } = play((mm) => {
    mm.inputs.push({ name: 'landed', type: 'trigger' });
    mm.layers[0].states[1].actions = [{ on: 'enter', type: 'fire', input: 'landed' }];
    mm.layers[0].transitions = [
      { from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }] },
      { from: 'jump', to: 'fall', conditions: [{ input: 'landed' }] },
    ];
  });
  m.update(0.1);
  m.fire('jump');
  m.update(0.1);
  assert.equal(m.get('landed'), true); // fired during this update: still set
  m.update(0.1);
  assert.equal(m.currentState(), 'fall');
  assert.equal(m.get('landed'), false);
});

test('2D blend states weigh their points from a vector2 input, freeform or directional', () => {
  const strafe = (mode) => (mm) => {
    const points = [
      { animation: 'idle', at: [0, 0] },
      { animation: 'walk', at: [1, 0] },
      { animation: 'run', at: [0, 1] },
      { animation: 'aim', at: [-1, 0] },
    ];
    mm.layers[0].states.push({ name: 'strafe', type: 'blend2d', input: 'move', points, ...(mode ? { mode } : {}) });
    mm.layers[0].entry = 'strafe';
    mm.layers[0].transitions = [];
  };
  const { m } = play(strafe());
  m.set('move', [0.5, 0.25]);
  m.update(0.1);
  const w = [...m.layers[0].current.weights];
  assert.deepEqual(w.map((v) => Math.round(v * 1e9) / 1e9), [0.25, 0.5, 0.25, 0]);
  m.set('move', [0, -3]); // below the hull: clamped onto the edge from left to right
  m.update(0.1);
  assert.deepEqual([...m.layers[0].current.weights], [1, 0, 0, 0]);

  const d = play(strafe('directional')).m;
  d.set('move', [0, 0.5]); // straight up, half way out
  d.update(0.1);
  assert.deepEqual([...d.layers[0].current.weights], [0.5, 0, 0.5, 0]);
  d.set('move', [-2, 0]);
  d.update(0.1);
  assert.deepEqual([...d.layers[0].current.weights], [0, 0, 0, 1]);
});

test('travel walks the shortest path, ignoring conditions and waiting for exit times and blends', () => {
  const { m, take } = play((mm) => (mm.layers[0].states[1].actions = []));
  m.update(0.1);
  take();
  assert.equal(m.travel('base', 'fall'), true);
  assert.deepEqual(m.layers[0].travel, [0, 1]);
  m.update(0.1); // locomotion → jump (its trigger condition is ignored)
  assert.deepEqual(noEvents(take()), ['start base locomotion->jump', 'enter base/jump']);
  run(m, 5); // the blend (0.1 s) is done; jump (0.6 s) is at n = 5/6
  assert.equal(m.currentState(), 'jump');
  m.update(0.1); // jump reaches its exit time
  assert.equal(m.currentState(), 'fall');
  assert.equal(m.layers[0].travel, null);
  // Travel is over: normal transitions run again (grounded is true: fall → locomotion).
  run(m, 3);
  assert.equal(m.currentState(), 'locomotion');
});

test('normal transitions wait while travelling', () => {
  const { m } = play((mm) => (mm.layers[0].states[1].actions = []));
  m.update(0.1);
  m.travel('base', 'fall');
  m.update(0.1); // to jump
  m.fire('jump');
  m.set('speed', 1);
  run(m, 3);
  assert.equal(m.currentState(), 'jump');
});

test('travel: the first of equally short paths, groups, unreachable and current states', () => {
  const { m } = play((mm) => {
    const l = mm.layers[0];
    l.states.push({ name: 'island', type: 'empty' });
    l.groups = [{ name: 'air', entry: 'fall' }];
    l.states[2].group = 'air';
    l.transitions = [
      { from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }] },
      { from: 'locomotion', to: 'fall', conditions: [{ input: 'speed', op: '>', value: 2 }] },
      { from: 'jump', to: 'fall' },
      { from: 'any', to: 'fall', conditions: [{ input: 'grounded', value: false }] },
    ];
  });
  // Before the first update the layer is at its entry.
  assert.equal(m.travel('base', 'air'), true); // the group means its entry, 'fall'
  assert.deepEqual(m.layers[0].travel, [3]); // the any-state transition is checked first
  assert.equal(m.travel('base', 'island'), false);
  assert.deepEqual(m.layers[0].travel, [3]); // unchanged
  assert.equal(m.travel('base', 'locomotion'), true);
  assert.equal(m.layers[0].travel, null);
  assert.equal(m.travel('nope', 'fall'), false);
  assert.equal(m.travel('base', 'nope'), false);
});

test('setState switches at once, or blends, and cancels a travel', () => {
  const { m, take } = play((mm) => (mm.layers[0].states[1].actions = []));
  m.update(0.1);
  take();
  m.travel('base', 'fall');
  assert.equal(m.setState('base', 'jump'), true);
  assert.deepEqual(take(), ['start base locomotion->jump', 'enter base/jump', 'end base locomotion->jump', 'exit base/locomotion']);
  assert.equal(m.layers[0].travel, null);
  assert.equal(m.setState('base', 'locomotion', 0.5), true);
  assert.deepEqual(take(), ['start base jump->locomotion', 'enter base/locomotion']);
  assert.deepEqual(m.transitionOf(), { from: 'jump', to: 'locomotion', progress: 0 });
  assert.equal(m.setState('base', 'nope'), false);
  assert.equal(m.setState('nope', 'jump'), false);
});

test('setState before the first update starts the layer there', () => {
  const { m, take } = play();
  m.setState('base', 'fall');
  assert.deepEqual(take(), ['enter base/fall', 'enter aim/aiming']);
  assert.equal(m.currentState(), 'fall');
  m.update(0.1);
  assert.deepEqual(noEvents(take()), ['start base fall->locomotion', 'enter base/locomotion']);
});

/** Markers on walk (1 s) and run (0.5 s): left and right steps. */
function markRig(sk) {
  sk.animations.find((a) => a.name === 'walk').markers = [
    { time: 0.6, name: 'R' },
    { time: 0.1, name: 'L' },
  ];
  sk.animations.find((a) => a.name === 'run').markers = [
    { time: 0.05, name: 'L' },
    { time: 0.3, name: 'R' },
  ];
}

test('a transition with syncMarkers starts the target at the source marker phase', () => {
  const machines = heroMachines();
  machines.machines[0].layers[0] = {
    name: 'base',
    entry: 'walking',
    states: [
      { name: 'walking', type: 'animation', animation: 'walk' },
      { name: 'running', type: 'animation', animation: 'run' },
      { name: 'idling', type: 'animation', animation: 'idle', editor: { x: 0, y: 0 } },
    ],
    transitions: [
      { from: 'walking', to: 'running', conditions: [{ input: 'jump' }], syncMarkers: true },
      { from: 'running', to: 'idling', conditions: [{ input: 'jump' }], syncMarkers: true, offset: 0.25 },
    ],
  };
  machines.machines[0].layers.length = 1;
  const sk = readSkeletonJson({ ...machineRigJson(), stateMachines: machines }, 'rig').skeleton;
  markRig(sk);
  const m = new StateMachine(sk);
  m.update(0.35); // walk at 0.35: half way from L (0.1) to R (0.6)
  m.fire('jump');
  m.update(0);
  assert.equal(m.currentState(), 'running');
  assert.ok(Math.abs(m.layers[0].current.time - 0.175) < 1e-12); // half way from L (0.05) to R (0.3)
  // No markers on idle: the transition's offset is used.
  m.fire('jump');
  m.update(0);
  assert.equal(m.currentState(), 'idling');
  assert.equal(m.layers[0].current.time, 0.25);
});

test('a blend with sync "markers" keeps every point at the heaviest point marker phase', () => {
  const { m, sk } = play((mm) => {
    Object.assign(mm.layers[0].states[0], { sync: 'markers' });
    mm.layers[0].transitions = [];
  });
  markRig(sk);
  const machine = new StateMachine(sk);
  machine.set('speed', 0.6); // walk 0.8, run 0.2: walk leads
  machine.update(0.35);
  const track = machine.layers[0].current;
  assert.deepEqual([...track.weights].map((w) => Math.round(w * 1e9) / 1e9), [0, 0.8, 0.2]);
  assert.ok(Math.abs(track.pointTimes[1] - 0.35) < 1e-12);
  assert.ok(Math.abs(track.pointTimes[2] - 0.175) < 1e-12); // half way from L to R, as walk
  assert.ok(Math.abs(track.pointTimes[0] - 0.35) < 1e-12); // idle has no markers: normalised
  // Before walk's first marker (looping): from the last marker of the loop before.
  machine.reset();
  machine.set('speed', 0.6);
  machine.update(0.05);
  // walk at 0.05: from R (0.6 − 1) to L (0.1), f = 0.45 / 0.5 = 0.9; run: R (0.3) to L (0.55)
  assert.ok(Math.abs(machine.layers[0].current.pointTimes[2] - (0.3 + 0.9 * 0.25)) < 1e-12);
  void m;
});

test('timeline markers travel in the state machine block of exported skeleton JSON', async () => {
  const { writeSkeletonJson } = await import('../src/core/interop.js');
  const { sk } = play();
  markRig(sk);
  const { json } = writeSkeletonJson(sk, { version: '4.2' });
  assert.deepEqual(json.stateMachines.markers.run, [
    { time: 0.05, name: 'L' },
    { time: 0.3, name: 'R' },
  ]);
  const back = readSkeletonJson(json, 'rig').skeleton;
  assert.deepEqual(back.animations.find((a) => a.name === 'walk').markers, sk.animations.find((a) => a.name === 'walk').markers);
  assert.equal(back.stateMachines.markers, undefined);
  assert.deepEqual(writeSkeletonJson(back, { version: '4.2' }).json.stateMachines, json.stateMachines);
});

/** The hero with a buffer on its jump, and an attack (0.6 s) that can be cancelled into a dash. */
const fighter = (window, extra = {}) => (mm) => {
  mm.inputs.push({ name: 'attack', type: 'trigger' }, { name: 'dash', type: 'trigger', buffer: 0.25, ...extra });
  mm.layers[0] = {
    name: 'base',
    entry: 'attack',
    states: [
      { name: 'attack', type: 'animation', animation: 'jump', loop: false },
      { name: 'loop', type: 'animation', animation: 'idle' },
      { name: 'dash', type: 'animation', animation: 'run' },
    ],
    transitions: [
      { from: 'attack', to: 'dash', conditions: [{ input: 'dash' }], ...(window ? { window } : { exitTime: 1 }) },
      { from: 'loop', to: 'dash', conditions: [{ input: 'dash' }], window: window ?? [0, 1] },
    ],
  };
};

test('a buffered trigger waits for a transition, and is spent by it', () => {
  const { m } = play(fighter(null));
  run(m, 5); // 0.4 s into the 0.6 s attack once entered (the first update enters it and plays 0.1)
  m.fire('dash');
  m.update(0.05);
  assert.deepEqual([m.currentState(), m.get('dash')], ['attack', true]);
  m.update(0.1); // the end
  assert.deepEqual([m.currentState(), m.get('dash')], ['dash', false]);
});

test('a buffered trigger runs out after its seconds, and firing again starts the wait over', () => {
  const { m } = play(fighter(null));
  m.update(0.01);
  m.fire('dash');
  run(m, 2);
  assert.equal(m.get('dash'), true);
  m.update(0.1);
  assert.equal(m.get('dash'), false);
  m.fire('dash');
  run(m, 2, 0.01);
  m.fire('dash');
  m.update(0.24);
  assert.equal(m.get('dash'), true);
  m.reset();
  assert.equal(m.get('dash'), false);
});

test('a buffer of 0 is no buffer; an update of no time does not use up a buffer', () => {
  const none = play(fighter(null, { buffer: 0 })).m;
  none.update(0.1);
  none.fire('dash');
  none.update(0);
  assert.equal(none.get('dash'), false);
  const { m } = play(fighter(null));
  m.update(0.1);
  m.fire('dash');
  run(m, 5, 0);
  assert.equal(m.get('dash'), true);
});

test('every layer sees a buffered trigger in the update that uses it, and none after', () => {
  const { m } = play((mm) => {
    fighter(null)(mm);
    mm.layers[1] = {
      name: 'arms',
      entry: 'rest',
      states: [{ name: 'rest', type: 'empty' }, { name: 'aim', type: 'animation', animation: 'aim' }],
      transitions: [{ from: 'rest', to: 'aim', conditions: [{ input: 'dash' }] }],
    };
    mm.layers[0].transitions[0].exitTime = 0.5;
  });
  run(m, 4);
  m.fire('dash');
  m.update(0.01);
  assert.deepEqual([m.currentState(0), m.currentState(1), m.get('dash')], ['dash', 'aim', false]);
});

test('an action that fires a buffered trigger starts its wait on the next update', () => {
  const { m } = play((mm) => {
    fighter(null)(mm);
    mm.layers[0].states[0].actions = [{ on: 'enter', type: 'fire', input: 'dash' }];
  });
  m.update(0.2); // fired while entering
  assert.equal(m.get('dash'), true);
  m.update(0.2);
  assert.equal(m.get('dash'), true);
  m.update(0.1);
  assert.equal(m.get('dash'), false);
});

test('a window lets a transition fire only in that part of a state that plays once', () => {
  const { m } = play(fighter([0.4, 0.7], { buffer: 0 }));
  const at = (time, dt = 0.001) => {
    m.setState('base', 'attack');
    m.update(time - dt);
    m.fire('dash');
    m.update(dt);
    return m.currentState();
  };
  // Of 0.6 s: open from 0.24 to 0.42.
  assert.equal(at(0.2), 'attack');
  assert.equal(at(0.25), 'dash');
  assert.equal(at(0.41), 'dash');
  assert.equal(at(0.43), 'attack');
  assert.equal(at(5), 'attack');
  // A long frame over the whole window still opens it.
  assert.equal(at(0.5, 0.4), 'dash');
});

test('a window up to 1 stays open while a once state holds its end', () => {
  const { m } = play(fighter([0.8, 1]));
  run(m, 20);
  m.fire('dash');
  m.update(0.1);
  assert.equal(m.currentState(), 'dash');
});

test('a window opens in every loop, whichever way the state plays', () => {
  for (const speed of [1, -1]) {
    const { m } = play((mm) => {
      fighter([0.4, 0.5], { buffer: 0 })(mm);
      mm.layers[0].entry = 'loop';
      mm.layers[0].states[1].speed = speed;
      mm.layers[0].transitions[1].conditions = [{ input: 'dash' }];
    });
    const open = [];
    for (let i = 0; i < 30; i++) {
      m.setState('base', 'loop');
      m.reset();
      m.update(0.05 + i * 0.1);
      m.fire('dash');
      m.update(0.001);
      if (m.currentState() === 'dash') open.push(i);
    }
    assert.deepEqual(open, speed > 0 ? [4, 14, 24] : [5, 15, 25]);
  }
});

test('travel ignores windows, as it does conditions', () => {
  const { m } = play(fighter([0.4, 0.7]));
  run(m, 20);
  assert.equal(m.travel('base', 'dash'), true);
  m.update(0.1);
  assert.equal(m.currentState(), 'dash');
});

/** A machine whose idle leaves by `transitions` at once and comes straight back; `picks(n)` lists where it went. */
function picker(transitions, seed = 7) {
  const sk = readSkeletonJson({ ...machineRigJson(), stateMachines: { version: 1, machines: [{
    name: 'm',
    inputs: [{ name: 'go', type: 'trigger' }, { name: 'hit', type: 'trigger' }],
    layers: [{
      name: 'base',
      entry: 'idle',
      states: ['idle', 'a', 'b', 'c'].map((name) => ({ name, type: 'animation', animation: 'idle', loop: false })),
      transitions: [...transitions, ...['a', 'b', 'c'].map((from) => ({ from, to: 'idle', exitTime: 0 }))],
    }],
  }] } }, 'rig').skeleton;
  const m = new StateMachine(sk, 'm', seed);
  const seen = [];
  m.addListener({ stateEnter: (l, s) => s !== 'idle' && seen.push(s) });
  const picks = (n) => {
    seen.length = 0;
    for (let i = 0; seen.length < n && i < n * 5; i++) m.update(0.01);
    return seen.join('');
  };
  return { m, sk, picks };
}

test('random picks follow their weights, and the same seed gives the same picks', () => {
  const list = [{ from: 'idle', to: 'a', weight: 3 }, { from: 'idle', to: 'b', weight: 1 }];
  const one = picker(list);
  const first = one.picks(2000);
  const share = first.replaceAll('b', '').length / first.length;
  assert.ok(Math.abs(share - 0.75) < 0.03, `a: ${share}`);
  assert.equal(picker(list).picks(2000), first);
  assert.notEqual(picker(list, 8).picks(2000), first);
  // A reset starts over; a new seed starts from there.
  one.m.reset();
  assert.equal(one.picks(50), first.slice(0, 50));
  one.m.setSeed(8);
  one.m.reset();
  assert.equal(one.picks(50), picker(list, 8).picks(50));
  // Without a seed, two characters differ.
  const [x, y] = [new StateMachine(one.sk, 'm'), new StateMachine(one.sk, 'm')];
  assert.notEqual(x.nextRandom(), y.nextRandom());
});

test('the random numbers are the ones the format documents', () => {
  const { m } = picker([], 1);
  assert.deepEqual([m.nextRandom(), m.nextRandom(), m.nextRandom()], [0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
});

test('repeat: false never picks the same one twice running, unless it is alone', () => {
  const to = (name, more) => ({ from: 'idle', to: name, weight: 1, repeat: false, ...more });
  assert.doesNotMatch(picker([to('a'), to('b'), to('c')]).picks(300), /(.)\1/);
  assert.match(picker([to('a'), to('b')]).picks(6), /^((ab){3}|(ba){3})$/);
  assert.equal(picker([to('a')]).picks(4), 'aaaa');
  // The others may still come twice.
  assert.match(picker([to('a'), to('b', { repeat: true, weight: 5 })]).picks(100), /bb/);
});

test('a transition without a weight keeps its place before or after a pick', () => {
  const w = (to) => ({ from: 'idle', to, weight: 1 });
  assert.equal(picker([{ from: 'idle', to: 'c' }, w('a'), w('b')]).picks(5), 'ccccc');
  assert.doesNotMatch(picker([w('a'), { from: 'idle', to: 'c' }, w('b')]).picks(100), /c/);
  // Only what can fire takes part, and drawing nothing leaves the generator alone.
  const p = picker([w('a'), { ...w('b'), conditions: [{ input: 'go' }] }]);
  const before = p.m.random;
  assert.equal(p.picks(5), 'aaaaa');
  assert.equal(p.m.random, before);
});

test('while a picked transition blends, the others of its pick stay out', () => {
  const hit = (to, more) => ({ from: 'any', to, conditions: [{ input: 'hit' }], duration: 0.5, ...more });
  const start = (more) => {
    const { m } = picker([hit('a', more), hit('b', more)]);
    m.update(0.01);
    m.fire('hit');
    m.update(0.01);
    const went = m.currentState(0);
    m.fire('hit');
    m.update(0.01);
    return [went, m.currentState(0)];
  };
  const [went, then] = start({ weight: 1 });
  assert.equal(then, went);
  // Without weights the other one cuts in.
  assert.deepEqual(start(), ['a', 'b']);
});
