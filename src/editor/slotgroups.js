// SPDX-License-Identifier: MIT OR Apache-2.0
// Slot groups: folders in the Draw order list, like layer groups in Photoshop or Krita. A group is a
// name and its slots (by name), kept in the work file only: exports and runtimes never see them, so
// a rig plays the same with or without groups. Members sit together in the draw order. No DOM
// (tested under Node).

/** The group a slot (index) belongs to, or null. */
export function groupOf(doc, slot) {
  const name = doc.slots[slot]?.name;
  return name === undefined ? null : (doc.slotGroups.find((g) => g.slots.includes(name)) ?? null);
}

/** A group's slot indices, back to front. */
export function groupSlots(doc, group) {
  const names = new Set(group.slots);
  const included = new Set([group.name]);
  for (const parent of included) {
    for (const child of doc.slotGroups) {
      if (child.parent !== parent || included.has(child.name)) continue;
      included.add(child.name);
      for (const name of child.slots) names.add(name);
    }
  }
  const out = [];
  doc.slots.forEach((s, i) => names.has(s.name) && out.push(i));
  return out;
}

/** A group's color key: its own, or the nearest group around it that has one. Null for none. */
export function groupColor(doc, group) {
  for (let g = group, k = 0; g && k < 64; k++) {
    if (g.color) return g.color;
    g = g.parent ? doc.slotGroups.find((x) => x.name === g.parent) : null;
  }
  return null;
}

/** Drops slots that no longer exist, and groups left empty. */
export function pruneGroups(doc) {
  const names = new Set(doc.slots.map((s) => s.name));
  for (const g of doc.slotGroups) g.slots = g.slots.filter((n) => names.has(n));
  doc.slotGroups = doc.slotGroups.filter((g) => g.slots.length || groupSlots(doc, g).length);
}

/** A group name not used yet: `base`, `base 2`, `base 3`... */
export function uniqueGroupName(doc, base = 'Group') {
  const used = new Set(doc.slotGroups.map((g) => g.name));
  if (!used.has(base)) return base;
  for (let k = 2; ; k++) if (!used.has(`${base} ${k}`)) return `${base} ${k}`;
}

/**
 * Moves `moving` (slot indices) so they sit together, in their current order, just in front of
 * slot `below` (or at the very back when `below` is null). Uses moveSlot, so keys, skins and
 * clipping ends follow. Returns the new indices, back to front.
 */
export function placeSlots(doc, moving, below) {
  const objs = doc.slots;
  const set = new Set(moving);
  const block = objs.filter((_, i) => set.has(i));
  const rest = objs.filter((_, i) => !set.has(i));
  const at = below === null || below === undefined ? 0 : rest.indexOf(objs[below]) + 1;
  const order = [...rest.slice(0, at), ...block, ...rest.slice(at)];
  for (let k = 0; k < order.length; k++) {
    const cur = doc.slots.indexOf(order[k]);
    if (cur !== k) doc.moveSlot(cur, k);
  }
  return block.map((s) => doc.slots.indexOf(s));
}

/** Pulls a group's members together, behind its frontmost member. */
export function gatherGroup(doc, group) {
  const members = groupSlots(doc, group);
  if (members.length < 2) return members;
  const front = members[members.length - 1];
  const rest = doc.slots.filter((_, i) => i < front && !members.includes(i));
  // The block ends at the frontmost member: in front of the last non-member below it.
  const below = rest.length ? doc.slots.indexOf(rest[rest.length - 1]) : null;
  return placeSlots(doc, members, below);
}

/** Takes slots (indices) out of any group they are in. */
export function ungroupSlots(doc, slots) {
  const names = new Set(slots.map((i) => doc.slots[i]?.name));
  for (const g of doc.slotGroups) g.slots = g.slots.filter((n) => !names.has(n));
  pruneGroups(doc);
}

/**
 * Makes a group of `slots` (indices), taking them out of other groups, and gathers them together
 * in the draw order. Returns the group.
 */
export function createGroup(doc, slots, name = uniqueGroupName(doc)) {
  slots = [...new Set(slots)].filter((i) => doc.slots[i]);
  ungroupSlots(doc, slots);
  const group = { name, slots: slots.map((i) => doc.slots[i].name) };
  doc.slotGroups.push(group);
  gatherGroup(doc, group);
  return group;
}

/** Adds a slot (index) to a group, as its frontmost member. */
export function addToGroup(doc, slot, group) {
  const name = doc.slots[slot].name;
  if (group.slots.includes(name)) return;
  ungroupSlots(doc, [slot]);
  const members = groupSlots(doc, group);
  group.slots.push(name);
  if (members.length) placeSlots(doc, [slot], members[members.length - 1] === slot ? null : members[members.length - 1]);
  gatherGroup(doc, group);
}

/** Removes a group, leaving its slots where they are. */
export function deleteGroup(doc, group) {
  for (const child of doc.slotGroups) {
    if (child.parent !== group.name) continue;
    if (group.parent) child.parent = group.parent;
    else delete child.parent;
  }
  doc.slotGroups = doc.slotGroups.filter((g) => g !== group);
}

/** Renames a group; false when the name is empty or taken. */
export function renameGroup(doc, group, name) {
  name = name.trim();
  if (!name || doc.slotGroups.some((g) => g !== group && g.name === name)) return false;
  for (const child of doc.slotGroups) if (child.parent === group.name) child.parent = name;
  group.name = name;
  return true;
}

/**
 * Moves a whole group one step in the draw order: past the next slot, or the next whole group, in
 * front of it (`dir` 1) or behind it (-1).
 */
export function stepGroup(doc, group, dir) {
  const members = gatherGroup(doc, group);
  if (!members.length) return;
  const front = members[members.length - 1];
  const back = members[0];
  const span = (i) => {
    // Cross the adjacent sibling as a unit, without splitting its descendants.
    const seen = new Set();
    let g = groupOf(doc, i);
    while (g?.parent && g.parent !== group.parent && !seen.has(g)) {
      seen.add(g);
      g = doc.slotGroups.find((candidate) => candidate.name === g.parent);
    }
    return g && g !== group && g.name !== group.parent ? groupSlots(doc, g) : [i];
  };
  if (group.parent) {
    const parent = doc.slotGroups.find((g) => g.name === group.parent);
    const neighbor = dir > 0 ? front + 1 : back - 1;
    if (parent && !groupSlots(doc, parent).includes(neighbor)) return;
  }
  if (dir > 0) {
    if (front + 1 >= doc.slots.length) return;
    const next = span(front + 1);
    placeSlots(doc, members, next[next.length - 1]);
  } else {
    if (back === 0) return;
    const next = span(back - 1);
    placeSlots(doc, members, next[0] > 0 ? next[0] - 1 : null);
  }
}

