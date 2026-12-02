// SPDX-License-Identifier: MIT OR Apache-2.0
// A small rig for state machine tests: a body with a spine and an arm, animations with clear,
// different values per bone (so blends are easy to check), markers and events.

export function machineRigJson() {
  const rot = (bone, keys) => ({ [bone]: { rotate: keys.map(([time, value]) => ({ time, value })) } });
  return {
    skeleton: { hash: 'machine-rig', spine: '4.2.0', x: 0, y: 0, width: 100, height: 100 },
    bones: [
      { name: 'root' },
      { name: 'hip', parent: 'root', y: 50 },
      { name: 'spine', parent: 'hip', length: 30, rotation: 90 },
      { name: 'arm', parent: 'spine', x: 30, length: 20 },
      { name: 'leg', parent: 'hip', length: 40, rotation: -90 },
    ],
    slots: [
      { name: 'body', bone: 'spine', attachment: 'body' },
      { name: 'gun', bone: 'arm', attachment: 'gun' },
    ],
    ik: [{ name: 'reach', bones: ['arm'], target: 'leg', mix: 0 }],
    skins: [
      {
        name: 'default',
        attachments: {
          body: { body: { width: 20, height: 30 } },
          gun: { gun: { width: 10, height: 4 }, gun2: { width: 12, height: 4 } },
        },
      },
    ],
    events: { footstep: { int: 1 }, shout: { string: 'hey' } },
    animations: {
      idle: { bones: { ...rot('spine', [[0, 0], [1, 0]]), ...rot('leg', [[0, 0], [1, 0]]) } },
      walk: {
        bones: { ...rot('spine', [[0, 10], [1, 10]]), ...rot('leg', [[0, -20], [0.5, 20], [1, -20]]) },
        events: [{ time: 0.25, name: 'footstep' }, { time: 0.75, name: 'footstep' }],
      },
      run: { bones: { ...rot('spine', [[0, 20], [0.5, 20]]), ...rot('leg', [[0, -40], [0.25, 40], [0.5, -40]]) } },
      jump: { bones: { ...rot('spine', [[0, -10], [0.6, -10]]) }, events: [{ time: 0, name: 'shout' }] },
      fall: { bones: { ...rot('spine', [[0, -5], [1, -5]]) } },
      aim: { bones: { ...rot('arm', [[0, 45], [1, 45]]) }, slots: { gun: { attachment: [{ time: 0, name: 'gun2' }] } } },
      flash: {
        slots: { body: { rgba: [{ time: 0, color: 'ff000080' }, { time: 1, color: 'ff000080' }] } },
        ik: { reach: [{ time: 0, mix: 1 }] },
      },
    },
  };
}

/** The example machine from docs/state-machines-format.md, adapted to this rig. */
export function heroMachines() {
  return {
    version: 1,
    machines: [
      {
        name: 'hero',
        inputs: [
          { name: 'speed', type: 'number', default: 0, min: 0, max: 1 },
          { name: 'grounded', type: 'bool', default: true },
          { name: 'jump', type: 'trigger' },
          { name: 'aim', type: 'number', default: 0, min: 0, max: 1 },
          { name: 'weapon', type: 'enum', values: ['sword', 'bow'] },
          { name: 'move', type: 'vector2' },
        ],
        layers: [
          {
            name: 'base',
            entry: 'locomotion',
            states: [
              { name: 'locomotion', type: 'blend1d', input: 'speed', points: [{ animation: 'idle', at: 0 }, { animation: 'walk', at: 0.5 }, { animation: 'run', at: 1 }] },
              { name: 'jump', type: 'animation', animation: 'jump', loop: false, actions: [{ on: 'enter', type: 'setInput', input: 'grounded', value: false }] },
              { name: 'fall', type: 'animation', animation: 'fall' },
            ],
            transitions: [
              { from: 'locomotion', to: 'jump', conditions: [{ input: 'jump' }], duration: 0.1, mode: 'inertialize' },
              { from: 'jump', to: 'fall', exitTime: 1, duration: 0.15 },
              { from: 'fall', to: 'locomotion', conditions: [{ input: 'grounded' }], duration: 0.1, syncMarkers: true },
            ],
          },
          {
            name: 'aim',
            weightInput: 'aim',
            mask: { default: 0, bones: { spine: 1, arm: 1 }, slots: { gun: 1 } },
            entry: 'aiming',
            states: [{ name: 'aiming', type: 'animation', animation: 'aim' }],
          },
        ],
      },
    ],
  };
}
