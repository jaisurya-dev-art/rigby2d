// SPDX-License-Identifier: MIT OR Apache-2.0
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { sideShaped } from '../src/editor/turn.js';
import { createServer } from '../src/mcp/protocol.js';
import { projectTools } from '../src/mcp/registry.js';
import { Workspace, loadProject } from '../src/mcp/tools.js';

async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigby-controls-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const file = path.join(tmp, 'actor.rigby');
  await fs.copyFile(new URL('../branding/rigbytron/rigbytron.rigby', import.meta.url), file);
  const server = createServer({ name: 'test', version: '1', tools: projectTools(await Workspace.open([tmp])) });
  await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  async function call(name, args = {}) {
    const reply = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: { path: file, ...args } } });
    if (reply.result.isError) throw new Error(reply.result.content[0].text);
    return reply.result.structuredContent;
  }
  return { call, file };
}

test('MCP turns survive saving, shaping, renaming and rebuilding with animation keys', async (t) => {
  const { call, file } = await fixture(t);
  const bone = 'head';
  await call('batch_edit', { operations: [
    { op: 'add_turn', bone, angle: 30, depths: { head: 6 } },
    { op: 'set_turn_key', bone, animation: 'hold', time: 1, turn: 1, tilt: -0.5, curve: 'easeIn' },
  ] });
  const [turn] = (await call('describe_rig')).turns;
  assert.equal(turn.angle, 30);
  assert.equal(turn.parts.find((p) => p.slot === bone).depth, 6);
  assert.equal((await call('inspect_project')).turns[0].control, turn.control);
  await assert.rejects(call('delete_animation', { animation: turn.animation }), /Managed/);
  await assert.rejects(call('delete_constraint', { constraint: turn.constraint }), /Managed/);
  await call('shape_turn_side', { bone, side: 'left', offsets: Array(50).fill(1) });
  await call('rename_bone', { bone, name: 'face' });
  await call('set_turn', { bone: 'face', rebuild: true, bulge: 0.7 });
  const { doc } = await loadProject(file);
  assert.ok(sideShaped(doc, doc.turns[0], 'left'));
  assert.equal(doc.turns[0].angle, 30);
  assert.equal(doc.turns[0].bulge, 0.7);
  const keys = doc.animations.find((a) => a.name === 'hold').boneTimelineMut(doc.boneIndex(turn.control)).translate;
  assert.deepEqual(keys.at(-1).value, [100, -50]);
  await call('delete_turn', { bone: 'face' });
  const rig = await call('describe_rig');
  assert.deepEqual(rig.turns, []);
  assert.ok(!rig.bones.some((b) => b.name === turn.control));
  assert.equal((await loadProject(file)).doc.warps.length, 0);
});

test('MCP rejects invalid turns and rolls failed batches back', async (t) => {
  const { call, file } = await fixture(t);
  const before = await fs.readFile(file);
  const bone = 'head';
  await assert.rejects(call('add_turn', { bone, angle: 86 }), /at most/);
  await assert.rejects(call('add_turn', { bone, depths: { missing: 1 } }), /missing/);
  await assert.rejects(call('batch_edit', { operations: [
    { op: 'add_turn', bone }, { op: 'shape_turn_side', bone, side: 'up', offsets: [1] },
  ] }), /Operation 2.*50 finite offsets/);
  assert.deepEqual(await fs.readFile(file), before);
});

test('MCP slot folders round-trip viewport settings and keep slots when dissolved', async (t) => {
  const { call } = await fixture(t);
  const slots = (await call('describe_rig')).slots.slice(0, 2).map((slot) => slot.name);
  await call('add_slot_group', { name: 'A', slots });
  await call('set_slot_group', { group: 'A', name: 'B', visible: false, locked: true });
  const rig = await call('describe_rig');
  assert.deepEqual(rig.slotGroups, [{ name: 'B', slots }]);
  for (const name of slots) assert.ok(rig.hidden.slots.includes(name) && rig.locked.slots.includes(name));
  await call('set_slot_group', { group: 'B', visible: true, locked: false });
  await call('delete_slot_group', { group: 'B' });
  const after = await call('describe_rig');
  assert.deepEqual(after.slotGroups, []);
  assert.deepEqual(after.slots, rig.slots);
  for (const name of slots) assert.ok(!after.hidden.slots.includes(name) && !after.locked.slots.includes(name));
});
