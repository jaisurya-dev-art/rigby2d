// SPDX-License-Identifier: MIT OR Apache-2.0
// Editing animations that slider constraints play, such as the corrective shape of a bent elbow. At
// runtime the slider applies its animation at a time read from a bone. While that animation itself is
// being edited the playhead gives the time, so the slider steps aside and its bone is shown where it
// would play this frame: the elbow bends as you scrub. No DOM: tested in test/corrective.test.js.

import { compileConstraints, constraintActive, sliderTime } from '../core/constraints.js';
import { setKey } from '../core/animation.js';
import { deformLength, sampleDeform } from '../core/pose.js';

/** The transform field and the bone timelines behind a slider's local property. */
const PROPERTIES = {
  rotate: ['rotation', ['rotate']],
  x: ['x', ['translate', 'translateX']],
  y: ['y', ['translate', 'translateY']],
  scaleX: ['scale_x', ['scale', 'scaleX']],
  scaleY: ['scale_y', ['scale', 'scaleY']],
  shearY: ['shear_y', ['shear', 'shearY']],
};

/**
 * Applies `anim` at `time` to `pose` for editing and updates its world transforms. `between` runs after
 * the keys are applied (unkeyed changes go there). Returns nothing; pose.local keeps the animation's own
 * values, so nothing shown only as a preview can be keyed by accident.
 */
export function applyForEditing(doc, pose, anim, time, between = () => {}) {
  // A new pose has run the sliders once already: additive ones would add their shape twice.
  pose.deform.clear();
  pose.apply(doc, anim, time, 1);
  const shown = [];
  const list = compileConstraints(doc);
  list.forEach((c, i) => {
    if (c.type !== 'slider' || doc.animations[c.animation] !== anim) return;
    pose.constraintState[i].mix = 0;
    const [field, channels] = PROPERTIES[c.property] ?? PROPERTIES.rotate;
    if (c.bone === null || !c.local || !c.scale || !pose.local[c.bone]) return;
    const keyed = anim.bones.find((t) => t.bone === c.bone);
    if (keyed && channels.some((k) => keyed[k]?.length)) return;
    shown.push([pose.local[c.bone], field, (time - c.offset) / c.scale]);
  });
  between();
  // Unkeyed changes (a bone being posed right now) win over the preview.
  const before = shown.map(([local, field]) => local[field]);
  const setup = shown.map(([local, field]) => doc.bones[pose.local.indexOf(local)].setup[field] ?? 0);
  shown.forEach(([local, field, value], i) => {
    if (Math.abs(before[i] - setup[i]) < 1e-9) local[field] = value;
  });
  pose.updateWorld(doc);
  shown.forEach(([local, field], i) => (local[field] = before[i]));
}

/**
 * The slider that sets the shape of a mesh in `pose` whatever `anim` keys, or null: { name, animation
 * (its index), time (where it plays now) }. Additive and partly mixed sliders leave room for keys.
 */
export function shapingSlider(doc, pose, anim, slot, name) {
  let found = null;
  compileConstraints(doc).forEach((c, i) => {
    const state = pose.constraintState[i];
    const other = doc.animations[c.animation];
    if (c.type !== 'slider' || !other || other === anim || c.additive || !(state?.mix >= 1) || !constraintActive(doc, c)) return;
    if (!other.deform.some((d) => d.slot === slot && d.attachment === name && d.keys.length)) return;
    found = { name: c.name, animation: c.animation, time: sliderTime(pose, c, state, other.duration) };
  });
  return found;
}

/**
 * Keys a mesh's shape in `anim` with some vertices moved: `moves` is [[index, [dx, dy]]] in world units
 * of `pose`. The key starts from what the animation itself holds at `time`, never from what sliders add
 * on top. A key within half a frame is changed in place (corrective keys often sit between frames).
 */
export function keyShape(doc, pose, anim, slot, att, moves, time, fps) {
  const n = deformLength(att);
  const skin = doc.slots[slot].attachments.includes(att) ? null : doc.skin;
  let timeline = anim.deform.find((d) => d.slot === slot && d.attachment === att.name && (d.skin ?? null) === skin);
  if (!timeline) anim.deform.push((timeline = { slot, attachment: att.name, skin, keys: [] }));
  const near = timeline.keys.reduce((best, k) => (Math.abs(k.time - time) < Math.abs((best?.time ?? Infinity) - time) ? k : best), null);
  const at = near && Math.abs(near.time - time) <= 0.5 / fps ? near.time : Math.round(time * fps) / fps;
  const deltas = timeline.keys.length ? Array.from(sampleDeform(timeline.keys, at, n)) : new Array(n).fill(0);
  const starts = [];
  if (att.weights) att.weights.reduce((k, v) => (starts.push(k), k + v.length * 2), 0);
  for (const [index, move] of moves) {
    const bones = att.weights ? att.weights[index].map((w) => w.bone) : [doc.slots[slot].bone];
    bones.forEach((bone, i) => {
      const [dx, dy] = pose.world[bone].inverse().applyVector(move);
      const k = (att.weights ? starts[index] : 2 * index) + 2 * i;
      deltas[k] += dx;
      deltas[k + 1] += dy;
    });
  }
  setKey(timeline.keys, at, { offset: 0, vertices: deltas });
}
