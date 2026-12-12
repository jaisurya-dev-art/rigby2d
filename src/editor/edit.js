// SPDX-License-Identifier: MIT OR Apache-2.0
// Document edits shared by the viewport, inspector and hierarchy. In animate mode, bone
// changes are written as keyframes instead of changing the setup pose.

import { Animation, setKey } from '../core/animation.js';
import { EASE_IN_OUT, LINEAR, STEPPED, cloneCurve } from '../core/curve.js';
import { toAffine, transform } from '../core/math.js';
import { makeAttachment, makeBone, makeSlot, moveAttachment } from '../core/model.js';
import { keySlotTint } from '../core/keying.js';
import { renameBoneRefs, renameSlotRefs } from '../core/constraintdata.js';
import { Pose } from '../core/pose.js';
import { FPS, Mode, selBone, selSlot, snap } from './app.js';
import { CHANNEL_FIELDS, TRANSFORM_CHANNELS as CHANNELS } from './channels.js';
import { constraintsKeeping, keepPoseOffsets } from './constraintoffsets.js';
import { statusMessage, t } from './i18n.js';
import { addImage, dropUnusedImages, uniqueImageName as uniqueImageNameIn, usedImages } from './io.js';
import { renameOnionBone } from './onion.js';
import { copyPose, duplicateBranch, pastePose } from './rigops.js';
import { setBoneSetupOnly } from './setupmove.js';
import { clippedBy, newSlot, traceMask } from './slotops.js';
import { createGroup, deleteGroup, groupOf, groupSlots as groupSlotsOf, pruneGroups, uniqueGroupName } from './slotgroups.js';

/** Makes sure an animation exists and is selected, creating one if needed. Returns its index. */
export function ensureAnimation(app) {
  if (app.anim !== null && app.anim < app.doc.animations.length) return app.anim;
  if (!app.doc.animations.length) app.doc.animations.push(new Animation('animation', 1));
  app.anim = 0;
  app.changed();
  return 0;
}

const ratio = (v, setup) => (Math.abs(setup) < 1e-6 ? v : v / setup);

function growDuration(anim, time) {
  if (time > anim.duration) anim.duration = time;
}

const differs = (a, b, fields) => fields.some((f) => Math.abs((a[f] ?? 0) - (b[f] ?? 0)) > 1e-6);

/** The key value of `channel` for local transform `t` (relative to the bone's setup pose). */
function channelValue(channel, t, setup) {
  switch (channel) {
    case 'rotate':
      return t.rotation - setup.rotation;
    case 'translate':
      return [t.x - setup.x, t.y - setup.y];
    case 'scale':
      return [ratio(t.scale_x, setup.scale_x), ratio(t.scale_y, setup.scale_y)];
    default:
      return [t.shear_x - setup.shear_x, t.shear_y - setup.shear_y];
  }
}

/** The curve new transform keys start with (Preferences ▸ Editing). */
function newKeyCurve(app) {
  const pref = app.prefs?.get('editing.keyCurve');
  return pref === 'ease' ? EASE_IN_OUT : pref === 'stepped' ? STEPPED : LINEAR;
}

/** Writes keys for `channels` of `bone` at the current time from local transform `t`. */
function writeKeys(app, bone, t, channels) {
  const time = snap(app.time);
  const anim = app.doc.animations[ensureAnimation(app)];
  const tl = anim.boneTimelineMut(bone);
  const setup = app.doc.bones[bone].setup;
  const curve = newKeyCurve(app);
  for (const ch of channels) setKey(tl[ch], time, channelValue(ch, t, setup), cloneCurve(curve));
  growDuration(anim, time);
  const pending = app.pending.get(bone);
  if (pending) {
    for (const ch of channels) delete pending[ch];
    if (!Object.keys(pending).length) app.pending.delete(bone);
  }
}

/** Keys every transform channel of `bone` at the current time to local transform `t` (Animate mode). */
export function keyBoneTransform(app, bone, t) {
  writeKeys(app, bone, t, CHANNELS);
}

/**
 * Sets a bone's local transform. Setup mode changes the setup pose. Animate mode writes keys when
 * auto key is on; otherwise the change is kept as an unkeyed change until it is keyed.
 */
export function setBoneLocal(app, bone, t) {
  if (app.testPosing) {
    // Painting weights: the bone moves for a look only; the setup pose stays as it is.
    app.testPose.set(bone, { ...t });
  } else if (app.mode === Mode.Setup) {
    // "Bone only" (toolbar): the bone's children and images stay where they are drawn. The Pose tool
    // turns whole chains, so it always carries them along.
    if (app.boneOnly && app.tool !== 'pose') {
      setBoneSetupOnly(app.doc, bone, t, new Set(app.selectedBones()));
      app.onBoneOnlyMove?.(); // the toolbar's one-time tip
    } else app.doc.bones[bone].setup = t;
    // A bone driven by a transform constraint stays where it is moved: the move sets the offsets.
    const name = app.doc.bones[bone].name;
    for (const d of constraintsKeeping(app.doc, name)) keepPoseOffsets(app.doc, d, name);
  } else {
    const current = app.pose().local[bone];
    const changed = CHANNELS.filter((ch) => differs(t, current, CHANNEL_FIELDS[ch]));
    if (app.autoKey) {
      writeKeys(app, bone, t, changed);
    } else if (changed.length) {
      const pending = app.pending.get(bone) ?? {};
      for (const ch of changed) pending[ch] = Object.fromEntries(CHANNEL_FIELDS[ch].map((f) => [f, t[f]]));
      app.pending.set(bone, pending);
    }
  }
  app.changed({ pose: true });
}

/** Key button state of a bone channel: 'changed' (unkeyed change), 'keyed' (key at this frame) or 'none'. */
export function channelState(app, bone, channel) {
  if (app.pending.get(bone)?.[channel]) return 'changed';
  return isKeyed(app, bone, channel) ? 'keyed' : 'none';
}

/** Keys `channels` of `bones` with their current values. */
export function keyChannels(app, bones, channels) {
  if (app.mode !== Mode.Animate) {
    app.setStatus(statusMessage('Switch to Animate mode to set keys'));
    return;
  }
  if (!bones.length) {
    app.setStatus(statusMessage('Select bones to key'));
    return;
  }
  const pose = app.pose();
  for (const b of bones) writeKeys(app, b, pose.local[b], channels);
  app.setStatus(statusMessage('Keyed {channels} of {bones} at frame {frame}', { channels: channels.join(', '), bones: bones.length === 1 ? app.doc.bones[bones[0]].name : statusMessage('{count} bones', { count: bones.length }), frame: Math.round(snap(app.time) * FPS) }));
}

/** Keys every unkeyed change (K). */
export function keyChanged(app) {
  if (!app.pending.size) {
    app.setStatus(app.mode === Mode.Animate ? statusMessage('No unkeyed changes to key') : statusMessage('Switch to Animate mode to set keys'));
    return;
  }
  const pose = app.pose();
  let count = 0;
  for (const [bone, channels] of [...app.pending]) {
    const list = Object.keys(channels);
    writeKeys(app, bone, pose.local[bone], list);
    count += list.length;
  }
  app.setStatus(statusMessage('Keyed {count} changed propert(ies) at frame {frame}', { count, frame: Math.round(snap(app.time) * FPS) }));
}

/** Keys the property of the current tool for the selection (L). */
export function keyTool(app) {
  const channels = { rotate: ['rotate'], translate: ['translate'], scale: ['scale'], shear: ['shear'], pose: ['rotate', 'translate'] }[app.tool];
  if (!channels) {
    app.setStatus(statusMessage('The current tool has no keyable property'));
    return;
  }
  keyChannels(app, app.selectedBones(), channels);
}

/** Keys rotate, translate, scale and shear of the selection (Ctrl+L). */
export function keyTransforms(app) {
  keyChannels(app, app.selectedBones(), CHANNELS);
}

/** Keys every bone timeline shown in the dopesheet, plus unkeyed changes (Ctrl+Shift+L). */
export function keyShown(app) {
  const anim = app.currentAnimation();
  if (app.mode !== Mode.Animate || !anim) {
    app.setStatus(statusMessage('Switch to Animate mode to set keys'));
    return;
  }
  const pose = app.pose();
  let count = 0;
  for (const tl of anim.bones) {
    const channels = CHANNELS.filter((ch) => tl[ch].length);
    writeKeys(app, tl.bone, pose.local[tl.bone], channels);
    count += channels.length;
  }
  if (app.pending.size) {
    for (const [bone, channels] of [...app.pending]) writeKeys(app, bone, pose.local[bone], Object.keys(channels));
  }
  app.setStatus(statusMessage('Keyed {count} timeline(s) at frame {frame}', { count, frame: Math.round(snap(app.time) * FPS) }));
}

/** Shows an attachment (or none) in a slot: setup value or a stepped key. */
export function setSlotAttachment(app, slot, name) {
  if (app.mode === Mode.Setup) {
    app.doc.slots[slot].attachment = name;
  } else {
    const time = snap(app.time);
    const anim = app.doc.animations[ensureAnimation(app)];
    setKey(anim.slotTimelineMut(slot).attachment, time, name, STEPPED);
    growDuration(anim, time);
  }
  app.changed();
}

/** Edits the setup tint or keys the edited part of the tint at the current frame. */
export function setSlotTint(app, slot, component, value) {
  const color = app.doc.slots[slot].color;
  if (app.mode === Mode.Setup) {
    if (component === 'rgb') color.splice(0, 3, ...value);
    else color[3] = value;
  } else {
    const time = snap(app.time);
    const anim = app.doc.animations[ensureAnimation(app)];
    keySlotTint(anim.slotTimelineMut(slot), color, time, component, value, cloneCurve(newKeyCurve(app)));
    growDuration(anim, time);
  }
  app.changed();
}

/** Keys everything about the selection: all transforms of selected bones, or a slot's attachment. */
export function keySelection(app) {
  if (app.mode !== Mode.Animate) {
    app.setStatus(statusMessage('Switch to Animate mode (Tab) to set keys'));
    return;
  }
  const s = selSlot(app.sel);
  if (s !== null) setSlotAttachment(app, s, app.pose().attachment[s]);
  else keyTransforms(app);
}

export function deleteSelection(app) {
  const bones = app.selectedBones();
  const s = selSlot(app.sel);
  // A deleted part's images go with it (when nothing else shows them), so importing the art again
  // gets the same names. Undo brings them back.
  const before = usedImages(app.doc);
  if (bones.length) {
    // Delete by name: removing a bone also removes its descendants and shifts indices.
    const names = bones.filter((b) => b !== 0).map((b) => app.doc.bones[b].name);
    for (const name of names) {
      const i = app.doc.boneIndex(name);
      if (i !== null) app.doc.removeBone(i);
    }
    app.pending.clear();
    if (bones.includes(0)) app.setStatus(statusMessage('The root bone cannot be deleted'));
  } else if (s !== null) {
    app.doc.removeSlot(s);
  }
  dropUnusedImages(app.doc, before);
  pruneGroups(app.doc);
  app.deselect();
}

/**
 * Adds a child bone under `parent` pointing along the parent's direction, as long as the parent
 * (so a chain made this way keeps its size instead of shrinking with every bone).
 */
export function addChildBone(app, parent) {
  const len = Math.max(app.doc.bones[parent].length, 40);
  const name = app.doc.uniqueBoneName('bone');
  const setup = transform(app.doc.bones[parent].length, 0, 0);
  const i = app.doc.addBone(makeBone(name, parent, setup, len));
  app.select({ bone: i });
  return i;
}

/**
 * Adds a point bone (length 0: a pivot or anchor) under `parent`, at the parent's tip or, with
 * `world`, at that point of the setup pose. Point bones transform, parent and weight like any bone.
 */
export function addPointBone(app, parent, world = null) {
  const name = app.doc.uniqueBoneName('point');
  let setup;
  if (world) {
    const p = new Pose(app.doc).world[parent].inverse().apply(world);
    setup = transform(p[0], p[1], 0);
  } else {
    setup = transform(app.doc.bones[parent].length, 0, 0);
  }
  const i = app.doc.addBone(makeBone(name, parent, setup, 0));
  app.select({ bone: i });
  return i;
}

/**
 * Adds an empty slot (Setup mode): see slotops.js newSlot. By default on the selected slot's bone,
 * just behind it, or else on the selected bone, in front. Selects it and returns its index.
 */
export function addSlot(app, { bone = null, behind = selSlot(app.sel), mask = false } = {}) {
  bone ??= behind !== null ? app.doc.slots[behind].bone : (selBone(app.sel) ?? 0);
  const i = newSlot(app.doc, { bone, behind, mask, size: 50 / Math.max(0.05, app.view?.zoom ?? 1) });
  app.select({ slot: i });
  app.changed();
  return i;
}

/**
 * Redraws a bone in the setup pose from world point `start` to `end` (the Create tool with Alt):
 * it gets a new origin, direction and length, and its children and images stay where they are.
 */
export function redrawBone(app, bone, start, end) {
  const b = app.doc.bones[bone];
  if (b.parent === null) return;
  const inv = new Pose(app.doc).world[b.parent].inverse();
  const p = inv.apply(start);
  const d = inv.applyVector([end[0] - start[0], end[1] - start[1]]);
  setBoneSetupOnly(app.doc, bone, { ...b.setup, x: p[0], y: p[1], rotation: (Math.atan2(d[1], d[0]) * 180) / Math.PI });
  b.length = Math.hypot(d[0], d[1]) / (Math.abs(b.setup.scale_x) || 1);
  app.setStatus(statusMessage('Redrew {name}', { name: b.name }));
  app.changed();
}

/** Reparents a bone while keeping it where it is in the world (setup pose). */
export function reparentBoneKeepWorld(app, bone, newParent) {
  if (bone === 0 || app.doc.isDescendant(newParent, bone)) {
    app.setStatus(statusMessage('A bone cannot be parented to itself or its children'));
    return;
  }
  const setup = new Pose(app.doc);
  app.doc.bones[bone].setup = setup.world[newParent].inverse().mul(setup.world[bone]).decompose();
  const name = app.doc.bones[bone].name;
  app.doc.reparentBone(bone, newParent);
  const i = app.doc.boneIndex(name);
  if (i !== null) app.select({ bone: i });
  app.changed();
}

/** Moves a slot to another bone while keeping its attachments in place (setup pose), the ones
 *  other skins define for it included. */
export function setSlotBoneKeepWorld(app, slot, newBone) {
  const setup = new Pose(app.doc);
  const old = setup.world[app.doc.slots[slot].bone];
  const toNew = setup.world[newBone].inverse().mul(old);
  for (const att of app.doc.slots[slot].attachments) moveAttachment(att, toNew);
  for (const skin of app.doc.skins) for (const e of skin.slots) if (e.slot === slot) for (const att of e.attachments) moveAttachment(att, toNew);
  app.doc.slots[slot].bone = newBone;
  app.changed();
}

/** Renames a bone, and every constraint and onion-skin setting that names it. False when the name
 *  is empty or taken. */
export function renameBone(app, bone, name) {
  name = name.trim();
  const b = app.doc.bones[bone];
  if (!b || !name || name === b.name || app.doc.boneIndex(name) !== null) return false;
  renameBoneRefs(app.doc, b.name, name);
  renameOnionBone(app.onion, b.name, name); // per-bone onion settings are keyed by name
  b.name = name;
  app.changed();
  return true;
}

/** Renames a slot, and every constraint that names it. False when the name is empty or taken. */
export function renameSlot(app, slot, name) {
  name = name.trim();
  const s = app.doc.slots[slot];
  if (!s || !name || name === s.name || app.doc.slotIndex(name) !== null) return false;
  renameSlotRefs(app.doc, s.name, name);
  s.name = name;
  app.changed();
  return true;
}

/**
 * Groups slots (indices) into a new folder in the Draw order list, gathered together in the draw
 * order (`slots` defaults to the selected slot). Returns the group, or null with no slot.
 */
export function groupSlots(app, slots = [selSlot(app.sel)].filter((i) => i !== null)) {
  if (!slots.length) {
    app.setStatus(statusMessage('Select a slot to group (Ctrl+click adds more in the Draw order list)'));
    return null;
  }
  const keep = app.doc.slots[selSlot(app.sel) ?? slots[0]];
  const group = createGroup(app.doc, slots, uniqueGroupName(app.doc, t('Group')));
  if (keep) app.select({ slot: app.doc.slots.indexOf(keep) });
  app.setStatus(statusMessage('Grouped {count} slot(s) as {name}', { count: slots.length, name: group.name }));
  app.changed();
  return group;
}

/** Removes the selected slot's group (its slots stay where they are). */
export function ungroupSelection(app) {
  const slot = selSlot(app.sel);
  const group = slot === null ? null : groupOf(app.doc, slot);
  if (!group) {
    app.setStatus(statusMessage('The selected slot is in no group'));
    return;
  }
  deleteGroup(app.doc, group);
  app.setStatus(statusMessage('Ungrouped {name}', { name: group.name }));
  app.changed();
}

/**
 * Reshapes the clipping mask in `slot` to the outline of the art it clips (the first slot it clips),
 * traced from that image's transparency. Setup mode.
 */
export function traceClipMask(app, slot) {
  const doc = app.doc;
  const target = clippedBy(doc, slot)[0];
  const s = target === undefined ? null : doc.slots[target];
  const art = s?.attachment ? doc.attachment(target, s.attachment) : null;
  const image = art?.image ?? art?.name;
  if (!art || app.images.alphaAt(image, 0, 0) === null) {
    app.setStatus(statusMessage('The slot this mask clips shows no image to trace'));
    return 0;
  }
  const canvas = app.images.get(image);
  const n = traceMask(doc, slot, target, { width: canvas.width, height: canvas.height, data: app.images.map.get(image).alpha });
  app.setStatus(n ? statusMessage('Mask traced from {name}: {count} points', { name: s.name, count: n }) : statusMessage('Nothing solid to trace in {name}', { name: s.name }));
  app.changed();
  return n;
}

/**
 * Adds a clipping mask for a whole slot group: a slot drawn just behind the group's backmost slot,
 * on its bone, clipping every slot of the group (and only those).
 */
export function addGroupMask(app, group) {
  const doc = app.doc;
  const members = groupSlotsOf(doc, group);
  if (!members.length) return null;
  const back = members[0];
  const front = members[members.length - 1];
  const name = doc.slots[front].name;
  const i = newSlot(doc, { bone: doc.slots[back].bone, behind: back, mask: true, size: 50 / Math.max(0.05, app.view?.zoom ?? 1) });
  const mask = doc.attachment(i, doc.slots[i].attachment);
  mask.end = doc.slotIndex(name);
  app.select({ slot: i });
  app.changed();
  return i;
}

/**
 * Adds an empty vector drawing: a transparent image with a vector source, in a new slot on the
 * selected bone (the root without one), centred in the view, and starts drawing in it with the
 * brush. Its size follows the zoom, so it fills about half the view. Setup mode.
 */
export function addVectorDrawing(app) {
  if (app.mode !== Mode.Setup) return null;
  if (app.sendVectorCommand) return app.sendVectorCommand({ op: 'new', bone: selBone(app.sel) });
  app.vectorTool?.finishPen();
  const doc = app.doc;
  const zoom = Math.max(0.05, app.view?.zoom ?? 1);
  const size = Math.min(2048, Math.max(64, Math.round(400 / zoom)));
  const name = uniqueImageNameIn(doc, 'drawing');
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  addImage(doc, app.images, name, canvas, null);
  doc.images.find((i) => i.name === name).vector = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" preserveAspectRatio="none"></svg>`;
  const bone = selBone(app.sel) ?? (selSlot(app.sel) !== null ? doc.slots[selSlot(app.sel)].bone : 0);
  const center = [-(app.view?.panX ?? 0) / zoom, (app.view?.panY ?? 0) / zoom];
  const local = new Pose(doc).world[bone].inverse().apply(center);
  const slot = makeSlot(doc.uniqueSlotName(name), bone, makeAttachment(name, name, transform(local[0], local[1], 0), size, size));
  doc.slots.push(slot);
  const i = doc.slots.length - 1;
  app.select({ slot: i });
  app.meshEdit = null;
  app.shapeEdit = null;
  app.warpEdit = null;
  app.vectorEdit = { slot: i, tool: 'brush', selected: [], point: null };
  app.setStatus(statusMessage('New vector drawing: draw with the brush or the pen. Finish in the inspector'));
  app.changed();
  return i;
}

export { selectRelated } from './selection.js';

/**
 * Duplicates the selected bone with its branch and slots (Setup mode); `mirror` makes the other
 * side's copy. Selects the copy.
 */
export function duplicateSelection(app, { mirror = false } = {}) {
  const bone = selBone(app.sel) ?? (selSlot(app.sel) !== null ? app.doc.slots[selSlot(app.sel)].bone : null);
  if (app.mode !== Mode.Setup) return app.setStatus(statusMessage('Duplicate in Setup mode (Tab)'));
  if (bone === null || bone === 0) return app.setStatus(statusMessage('Select a bone to duplicate (not the root)'));
  const name = app.doc.bones[bone].name;
  const copy = duplicateBranch(app.doc, bone, { mirror });
  app.select({ bone: copy });
  app.setStatus(mirror ? statusMessage('Mirrored {name} to {copy}', { name, copy: app.doc.bones[copy].name }) : statusMessage('Duplicated {name} as {copy}', { name, copy: app.doc.bones[copy].name }));
  app.changed();
  return copy;
}

/** Copies the pose of the selected bones (every bone when none is selected) at the current frame. */
export function copyPoseOfSelection(app) {
  app.poseClipboard = copyPose(app.doc, app.pose(), app.selectedBones());
  const n = Object.keys(app.poseClipboard).length;
  app.setStatus(statusMessage('Copied the pose of {count} bone(s)', { count: n }));
}

/** Pastes the copied pose at the current frame (keys in Animate mode, the setup pose in Setup mode). */
export function pastePoseHere(app, { flipped = false } = {}) {
  if (!app.poseClipboard) return app.setStatus(statusMessage('Copy a pose first'));
  const targets = pastePose(app.doc, app.poseClipboard, { flipped });
  if (app.mode === Mode.Animate) ensureAnimation(app);
  for (const [bone, t] of targets) {
    const full = { ...app.pose().local[bone], ...t };
    if (app.mode === Mode.Animate) keyBoneTransform(app, bone, full);
    else app.doc.bones[bone].setup = { ...app.doc.bones[bone].setup, ...t };
  }
  app.setStatus(flipped ? statusMessage('Pasted the pose flipped on {count} bone(s)', { count: targets.length }) : statusMessage('Pasted the pose on {count} bone(s)', { count: targets.length }));
  app.changed();
}

/** Selects every key of a bone's (or a slot's) tracks in the current animation; returns how many. */
export function selectKeysOf(app, { bone = null, slot = null }) {
  const anim = app.currentAnimation();
  const tl = !anim ? null : bone !== null ? anim.boneTimeline(bone) : anim.slotTimeline(slot);
  const keys = tl ? Object.entries(tl).filter(([k, v]) => k !== 'bone' && k !== 'slot' && Array.isArray(v)).flatMap(([, v]) => v) : [];
  app.selectedKeys = new Set(keys);
  app.changed();
  return keys.length;
}

/** Returns whether `channel` of `bone` has a key at the current frame. */
export function isKeyed(app, bone, channel) {
  const tl = app.currentAnimation()?.boneTimeline(bone);
  if (!tl) return false;
  const t = snap(app.time);
  return tl[channel].some((k) => Math.abs(k.time - t) < 5e-4);
}
