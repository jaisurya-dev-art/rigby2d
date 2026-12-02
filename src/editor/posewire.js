// SPDX-License-Identifier: MIT OR Apache-2.0
// A pose as plain data, to send between windows: the State machine panel popped out into its own
// window runs the preview there, and the editor's viewport shows the pose it sends (App.pose).
import { Pose } from '../core/pose.js';
import { PoseFrame } from '../core/posemix.js';

/** The animatable values of `pose` as JSON-safe data. */
export function poseToWire(pose) {
  const f = new PoseFrame().copy(pose);
  return {
    local: f.local,
    inherit: f.inherit,
    attachment: f.attachment,
    color: f.color,
    dark: f.dark,
    drawOrder: f.drawOrder,
    sequence: f.sequence,
    deform: [...f.deform].map(([k, v]) => [k, Array.from(v)]),
    ik: f.ik,
    constraintState: f.constraintState,
  };
}

/** A Pose of `doc` with the values of `wire` (world transforms computed), or null when it does not fit `doc`. */
export function poseFromWire(doc, wire) {
  if (!wire || wire.local?.length !== doc.bones.length || wire.attachment?.length !== doc.slots.length) return null;
  const pose = new Pose(doc);
  if (wire.ik?.length !== pose.ik.length || wire.constraintState?.length !== pose.constraintState.length) return null;
  const f = Object.assign(new PoseFrame(), wire, { deform: new Map(wire.deform ?? []) });
  f.restore(pose);
  pose.updateWorld(doc);
  return pose;
}
