// SPDX-License-Identifier: MIT OR Apache-2.0
// Root motion: how far an animation's keys move a bone between two times, so a game can move the
// character by what the animation does (a walk cycle that steps forward) instead of a set speed,
// with no foot sliding. The bone is then held in place in the pose and the character moved instead.
//
//   const [dx, dy] = rootDelta(anim, bone, from, to, loop);
//   const [mx, my] = machineRootMotion(machine, bone); // after machine.update(dt)
//
// Distances are in the bone's parent space (skeleton space for a bone without a parent). Looping
// animations wrap: every loop passed adds the animation's whole travel, so a walk keeps going.
// No DOM and no dependencies beyond the model: the runtimes can port it as an optional helper.

import { sampleComponent } from './animation.js';
import { STATE, SYNC, transitionCurve } from './statemachine.js';

const has = (keys) => keys !== undefined && keys.length > 0;

/** The keyed offset of bone `bone` (an index) from its setup place in `anim` at `time`: [x, y]. */
export function boneOffset(anim, bone, time) {
  const t = anim?.boneTimeline(bone);
  if (!t) return [0, 0];
  let x = 0;
  let y = 0;
  if (has(t.translate)) {
    x = sampleComponent(t.translate, time, 0);
    y = sampleComponent(t.translate, time, 1);
  }
  if (has(t.translateX)) x = sampleComponent(t.translateX, time, 0);
  if (has(t.translateY)) y = sampleComponent(t.translateY, time, 0);
  return [x, y];
}

/** Whether `anim` keys the translation of bone `bone`. */
export function movesBone(anim, bone) {
  const t = anim?.boneTimeline(bone);
  return !!t && (has(t.translate) || has(t.translateX) || has(t.translateY));
}

/**
 * How far bone `bone` moves in `anim` while its clock runs from `from` to `to` seconds (either
 * way). Looping, the clock wraps and each wrap adds the travel from the start to the end; once,
 * the clock is held at the ends. Returns [dx, dy].
 */
export function rootDelta(anim, bone, from, to, loop = true) {
  if (!anim || !movesBone(anim, bone) || from === to) return [0, 0];
  const d = anim.duration;
  if (!(d > 0)) return [0, 0];
  if (!loop) {
    const a = boneOffset(anim, bone, Math.min(d, Math.max(0, from)));
    const b = boneOffset(anim, bone, Math.min(d, Math.max(0, to)));
    return [b[0] - a[0], b[1] - a[1]];
  }
  const start = boneOffset(anim, bone, 0);
  const end = boneOffset(anim, bone, d);
  const wraps = Math.floor(to / d) - Math.floor(from / d);
  const a = boneOffset(anim, bone, from - Math.floor(from / d) * d);
  const b = boneOffset(anim, bone, to - Math.floor(to / d) * d);
  return [b[0] - a[0] + wraps * (end[0] - start[0]), b[1] - a[1] + wraps * (end[1] - start[1])];
}

/** How far one playing state's clock moved bone `bone` in the machine's last update. */
function trackDelta(sm, track, bone) {
  const st = track.state;
  const sk = sm.sk;
  if (st.type === STATE.animation) return rootDelta(sk.animations[st.animation], bone, track.lastTime, track.time, st.loop);
  const out = [0, 0];
  for (let i = 0; i < st.points.length; i++) {
    const w = track.weights[i];
    const anim = sk.animations[st.points[i].animation];
    if (!(w > 0) || !anim) continue;
    let from;
    let to;
    if (st.sync === SYNC.normalized) {
      from = track.lastPhase * anim.duration;
      to = track.phase * anim.duration;
    } else {
      from = track.lastPointTimes?.[i] ?? 0;
      to = track.pointTimes?.[i] ?? 0;
    }
    const [dx, dy] = rootDelta(anim, bone, from, to, st.loop);
    out[0] += dx * w;
    out[1] += dy * w;
  }
  return out;
}

/**
 * How far the animations a state machine played in its last `update` moved bone `bone` (an
 * index): [dx, dy], blended the way `apply` blends the pose (transitions, blend states, layer
 * weights and masks). Additive layers are left out.
 */
export function machineRootMotion(sm, bone) {
  let x = 0;
  let y = 0;
  for (const l of sm.layers) {
    if (!l.current || l.data.additive) continue;
    const k = sm.layerWeight(l) * (l.data.mask ? (l.data.mask.bones[bone] ?? l.data.mask.default) : 1);
    if (!(k > 0)) continue;
    let lx = 0;
    let ly = 0;
    const add = (track, w) => {
      if (!(w > 0)) return;
      const [dx, dy] = trackDelta(sm, track, bone);
      lx += dx * w;
      ly += dy * w;
    };
    const tr = l.transition;
    if (tr && !tr.tr.inertialize) {
      const w = transitionCurve(tr.tr, tr.elapsed / tr.duration);
      if (!tr.frozen) add(tr.source, 1 - w);
      add(l.current, w);
    } else add(l.current, 1);
    x += k * (lx - x);
    y += k * (ly - y);
  }
  return [x, y];
}

/**
 * The bone that most likely carries root motion in `sk`: the one whose looping travel (start to
 * end) is the longest over all animations, or -1 when no animation moves a bone from start to end.
 */
export function guessRootBone(sk) {
  let best = -1;
  let most = 1e-6;
  for (let bone = 0; bone < sk.bones.length; bone++) {
    let travel = 0;
    for (const anim of sk.animations) {
      if (!movesBone(anim, bone) || !(anim.duration > 0)) continue;
      const a = boneOffset(anim, bone, 0);
      const b = boneOffset(anim, bone, anim.duration);
      travel += Math.abs(b[0] - a[0]);
    }
    if (travel > most) {
      most = travel;
      best = bone;
    }
  }
  return best;
}
