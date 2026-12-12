// SPDX-License-Identifier: MIT OR Apache-2.0
// Work-file rig controls. Use the editor's builders so controls stay editable after a batch.
import { createGroup, deleteGroup, groupSlots, renameGroup } from '../editor/slotgroups.js';
import { SIDES, buildTurn, planTurn, removeTurn, shapeSide, turnOf } from '../editor/turn.js';
import { setViewState } from '../editor/visibility.js';
import { bakeWarps, keyWarp, pointsOf } from '../editor/warp.js';
import { CURVE, NAME, boneIndex, checkName, slotIndex } from './edits.js';
import { ToolError } from './protocol.js';

function configure(doc, bone, old, args) {
  const plan = !old || args.rebuild ? planTurn(doc, bone) : old;
  if (!plan) throw new ToolError('No turnable pictures on this bone or its descendants.');
  if (!old && (doc.turns.some((t) => t.name === plan.name) || doc.warps.some((w) => w.name === plan.name + '-shape'))) {
    throw new ToolError('The turn name or its shape lattice is already in use.');
  }
  const turn = { ...old, ...plan, name: old?.name ?? plan.name };
  for (const field of ['angle', 'tilt', 'bulge']) turn[field] = args[field] ?? old?.[field] ?? plan[field];
  for (const [slot, depth] of Object.entries(args.depths ?? {})) {
    const part = turn.parts.find((p) => p.slot === slot);
    if (!part || !Number.isFinite(depth)) throw new ToolError(`Expected a turn slot and finite depth for '${slot}'.`);
    part.depth = depth;
  }
  if (!turn.parts.length || turn.parts.some((part) => !Number.isFinite(part.depth))) throw new ToolError('Invalid turn parts. Try rebuild: true.');
  const built = buildTurn(doc, turn);
  if (built.parts.length !== turn.parts.length) throw new ToolError('Turn attachments changed. Try rebuild: true.');
  return { turn: built };
}

export function rigControls(base, edit, boneKey) {
  function tool(name, title, description, properties, required, apply) {
    return {
      name, title, description: description + ' Saves a .rigby work file.',
      inputSchema: { type: 'object', properties: { ...base, ...properties }, required: ['path', ...required], additionalProperties: false },
      annotations: edit,
      apply(doc, args, project) {
        if (project.format !== 'rigby') throw new ToolError('This edit requires a .rigby work file.');
        return apply(doc, args);
      },
    };
  }
  const bone = NAME('Turn source bone');
  const settings = {
    angle: { type: 'number', minimum: 5, maximum: 85, description: 'Horizontal angle in degrees (default 20).' },
    tilt: { type: 'number', minimum: 0, maximum: 60, description: 'Vertical angle in degrees (default 12).' },
    bulge: { type: 'number', minimum: 0, maximum: 1.5, description: 'Roundness (default 0.4).' },
    depths: { type: 'object', additionalProperties: { type: 'number' }, description: 'Slot name to depth in skeleton units. Higher is nearer.' },
  };
  function existing(doc, args) {
    const turn = turnOf(doc, boneIndex(doc, args.bone));
    if (!turn) throw new ToolError(`No 2.5D turn on '${args.bone}'. Use add_turn first.`);
    return turn;
  }
  const amount = { type: 'number', minimum: -1, maximum: 1 };
  const group = NAME('Slot group');
  function folder(doc, name) {
    const g = doc.slotGroups.find((g) => g.name === name);
    if (!g) throw new ToolError(`No slot group '${name}'.`);
    return g;
  }
  return [
    tool('add_turn', 'Add 2.5D turn', 'Make the pictures on a bone and its descendants turnable. Converts regions to meshes and adds a control bone, two animations and sliders.',
      { bone, ...settings }, ['bone'], (doc, args) => {
        const index = boneIndex(doc, args.bone);
        if (turnOf(doc, index)) throw new ToolError('Turn already exists. Use set_turn.');
        return configure(doc, index, null, args);
      }),
    tool('set_turn', 'Adjust 2.5D turn', 'Adjust a turn while keeping its control keys. See describe_rig for part names.',
      { bone, ...settings, rebuild: { type: 'boolean', description: 'Measure the pictures again and reset depths before applying overrides.' } },
      ['bone'], (doc, args) => configure(doc, boneIndex(doc, args.bone), existing(doc, args), args)),
    tool('set_turn_key', 'Key 2.5D turn', 'Key both axes on the control in an ordinary animation. Turn goes left to right, tilt down to up. Zero faces forward. Omitted axes default to zero.',
      { bone, animation: NAME('Destination animation'), time: { type: 'number', minimum: 0, description: 'Seconds.' }, turn: amount, tilt: amount, curve: CURVE },
      ['bone', 'animation', 'time'], (doc, args) => {
        const t = existing(doc, args);
        if (doc.turns.some((v) => [v.animation, v.tiltAnimation].includes(args.animation))) throw new ToolError('Choose an ordinary animation, not a generated turn animation.');
        const setup = doc.bones[boneIndex(doc, t.control)].setup;
        const [x, y] = t.rest ?? [0, 0];
        return boneKey(doc, { ...args, bone: t.control, channel: 'translate',
          x: x - setup.x + (args.turn ?? 0) * t.reach, y: y - setup.y + (args.tilt ?? 0) * t.reach });
      }),
    tool('shape_turn_side', 'Shape a 2.5D turn side', 'Replace one side with bone-local [dx, dy] pairs flattened row by row from bottom left (5 by 5 points by default). An empty array clears the side.',
      { bone, side: { type: 'string', enum: Object.keys(SIDES) }, offsets: { type: 'array', items: { type: 'number' } } },
      ['bone', 'side', 'offsets'], (doc, args) => {
        const shape = shapeSide(doc, existing(doc, args), args.side);
        if (!shape) throw new ToolError('No available meshes to shape.');
        const { warp, anim, time } = shape;
        const size = pointsOf(warp) * 2;
        const offsets = args.offsets.length ? args.offsets : Array(size).fill(0);
        if (offsets.length !== size || !offsets.every(Number.isFinite)) throw new ToolError(`Expected ${size} finite offsets.`);
        keyWarp(warp, anim, time, offsets);
        bakeWarps(doc);
        return { side: args.side, lattice: warp.name, offsets };
      }),
    tool('delete_turn', 'Remove 2.5D turn', 'Remove the turn control, its keys, generated animations, sliders and side lattice. Meshes stay.',
      { bone }, ['bone'], (doc, args) => {
        const { name } = existing(doc, args);
        removeTurn(doc, name);
        return { deleted: name };
      }),
    tool('add_slot_group', 'Group slots', 'Gather slots in draw order, moving them out of previous folders.',
      { name: group, slots: { type: 'array', items: { type: 'string' } } }, ['name', 'slots'], (doc, args) => {
        checkName(args.name, 'group');
        if (doc.slotGroups.some((g) => g.name === args.name)) throw new ToolError('Group already exists.');
        if (!args.slots.length || !args.slots.every((s) => typeof s === 'string')) throw new ToolError('Give at least one slot name.');
        return { group: createGroup(doc, args.slots.map((s) => slotIndex(doc, s)), args.name) };
      }),
    tool('set_slot_group', 'Change slot group', 'Rename a folder or set viewport visibility and picking locks for all member slots, including child folders. Skeleton exports keep their attachment keys.',
      { group, name: NAME('New group'), visible: { type: 'boolean' }, locked: { type: 'boolean' } }, ['group'], (doc, args) => {
        const g = folder(doc, args.group);
        if (args.name !== undefined && !renameGroup(doc, g, args.name)) throw new ToolError('Group name is empty or taken.');
        const slots = groupSlots(doc, g);
        if (args.visible !== undefined) setViewState(doc, 'hidden', { slots }, !args.visible);
        if (args.locked !== undefined) setViewState(doc, 'locked', { slots }, args.locked);
        return { group: g, slots: slots.map((i) => doc.slots[i].name) };
      }),
    tool('delete_slot_group', 'Ungroup slots', 'Remove a folder, keeping its slots and draw order.',
      { group }, ['group'], (doc, args) => {
        deleteGroup(doc, folder(doc, args.group));
        return { deleted: args.group };
      }),
  ];
}
