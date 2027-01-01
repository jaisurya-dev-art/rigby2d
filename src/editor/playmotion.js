// SPDX-License-Identifier: MIT OR Apache-2.0
// How the character moves in Play mode (playmode.js). No DOM: unit-tested in Node.
//
// - In place (the default): it animates where it stands.
// - Driven by input: a direction input moves it at `speed` units a second, a jump input launches it
//   at `jumpSpeed` while it stands on the ground, `gravity` pulls it back down, and it turns to face
//   the way it moves. A "grounded" bool input, when there is one, is set by Play mode itself.
// - Root motion: as driven by input, but what the animations move a bone (`bone`, guessed as the
//   one that travels) moves the character along the ground, and that bone stays in place in the
//   pose (src/core/rootmotion.js). No foot sliding: a walk goes as far as it steps.
//
// The settings are kept per machine in the work file (`doc.playMotion`), exports leave them out.
// The position is applied to the pose (rootOffset), so the stage, the camera and the
// hitboxes all see the character where it is.

import { Affine } from '../core/math.js';
import { guessRootBone, machineRootMotion } from '../core/rootmotion.js';

/** Movement modes. */
export const MOTION_MODES = ['inPlace', 'input', 'root'];

export const MOTION_DEFAULTS = Object.freeze({ mode: 'inPlace', speed: 300, jumpSpeed: 900, gravity: 2400, face: true, move: null, jump: null, grounded: null, bone: null });

const words = (name) =>
  String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const named = (name, ...options) => words(name).some((w) => options.some((o) => (o.endsWith('*') ? w.startsWith(o.slice(0, -1)) : w === o)));

/** Inputs that can move the character: vector2, number and bool. */
export const moveInputs = (m) => (m?.inputs ?? []).filter((i) => i && ['vector2', 'number', 'bool'].includes(i.type));
/** Inputs that can make it jump: trigger and bool. */
export const jumpInputs = (m) => (m?.inputs ?? []).filter((i) => i && ['trigger', 'bool'].includes(i.type));
/** Inputs Play mode can keep up to date with whether it stands on the ground: bool. */
export const groundedInputs = (m) => (m?.inputs ?? []).filter((i) => i && i.type === 'bool');

/** Which inputs move, jump and say "grounded", guessed from their names (null where none fits). */
export function guessMotionInputs(m) {
  const moves = moveInputs(m);
  const move =
    moves.find((i) => i.type === 'vector2' && named(i.name, 'move*', 'walk*', 'run*', 'dir*', 'direction', 'locomotion', 'input', 'stick', 'velocity')) ??
    moves.find((i) => i.type === 'vector2' && !named(i.name, 'aim*', 'look*', 'target', 'head')) ??
    moves.find((i) => i.type === 'number' && named(i.name, 'x', 'horizontal', 'dir*', 'direction', 'move*', 'velocity', 'speed', 'run*', 'walk*')) ??
    null;
  const jump = jumpInputs(m).find((i) => named(i.name, 'jump*', 'hop')) ?? null;
  const grounded = groundedInputs(m).find((i) => named(i.name, 'grounded', 'ground', 'on ground', 'landed', 'floor', 'standing') || /^(is)?on_?ground$/i.test(i.name)) ?? null;
  return { move: move?.name ?? null, jump: jump?.name ?? null, grounded: grounded?.name ?? null };
}

const num = (v, fallback, lo = 0, hi = 1e6) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/**
 * The motion settings of machine `m`: those stored in `stored` (doc.playMotion) over the defaults,
 * with the inputs guessed where none is set (an input that no longer exists counts as none).
 */
export function motionFor(m, stored) {
  const own = stored?.[m?.name];
  const o = own && typeof own === 'object' ? own : {};
  const names = new Set((m?.inputs ?? []).map((i) => i?.name));
  const guess = guessMotionInputs(m);
  const input = (key) => (typeof o[key] === 'string' && names.has(o[key]) ? o[key] : o[key] === '' ? null : guess[key]);
  return {
    mode: MOTION_MODES.includes(o.mode) ? o.mode : MOTION_DEFAULTS.mode,
    speed: num(o.speed, MOTION_DEFAULTS.speed),
    jumpSpeed: num(o.jumpSpeed, MOTION_DEFAULTS.jumpSpeed),
    gravity: num(o.gravity, MOTION_DEFAULTS.gravity),
    face: typeof o.face === 'boolean' ? o.face : MOTION_DEFAULTS.face,
    move: input('move'),
    jump: input('jump'),
    grounded: input('grounded'),
    /** The root motion bone's name, or null to guess it. */
    bone: typeof o.bone === 'string' && o.bone ? o.bone : null,
  };
}

/** How far input `input` (its data) at `value` pushes along x, from -1 to 1. */
export function pushOf(input, value) {
  if (!input) return 0;
  if (input.type === 'vector2') return Array.isArray(value) ? Math.max(-1, Math.min(1, value[0] || 0)) : 0;
  if (input.type === 'bool') return value ? 1 : 0;
  if (input.type === 'number' && typeof value === 'number') {
    const reach = Math.max(Math.abs(Number.isFinite(input.min) ? input.min : 0), Math.abs(Number.isFinite(input.max) ? input.max : 1)) || 1;
    return Math.max(-1, Math.min(1, value / reach));
  }
  return 0;
}

/**
 * The character's place in the world while playing. Call `update` once a frame with the input
 * values (name → value as `set` takes them) and the operations the controls ran this frame; it
 * returns the input changes it wants (['set', grounded input, value]).
 */
export class PlayMotion {
  /** `m` is the machine's data, `settings` from motionFor. */
  constructor(m, settings) {
    this.settings = settings;
    this.inputs = new Map((m?.inputs ?? []).filter((i) => i && typeof i.name === 'string').map((i) => [i.name, i]));
    this.x = 0;
    this.y = 0;
    this.vx = 0;
    this.vy = 0;
    /** 1 facing right (as set up), -1 facing left. */
    this.facing = 1;
    this.grounded = true;
    /** In place, how high the jump would be: `y` stays 0. */
    this.hidden = 0;
    /** The jump input's value last frame (a bool jumps when it turns on). */
    this.jumpWas = false;
  }

  get moving() {
    return this.settings.mode === 'input' || this.settings.mode === 'root';
  }

  /** Whether the animations move the character (root motion), not the speed setting. */
  get rooted() {
    return this.settings.mode === 'root';
  }

  /**
   * `root` is how far the root motion bone moved along x in this update (root motion mode), as the
   * character faces right.
   */
  update(dt, values, ops = [], root = 0) {
    const s = this.settings;
    const out = [];
    if (!this.moving) return this.stay(dt, values, ops);
    // Along the ground.
    const move = this.inputs.get(s.move);
    let push = pushOf(move, values.get(s.move));
    // A speed with no direction (0 to 2, say) moves the way the character faces.
    if (move?.type === 'number' && !(move.min < 0)) push *= this.facing;
    // Turned first, so a root motion step goes the new way.
    if (s.face && Math.abs(push) > 1e-6 && !(move?.type === 'number' && !(move.min < 0))) this.facing = push < 0 ? -1 : 1;
    if (this.rooted) {
      this.vx = dt > 0 ? (root * this.facing) / dt : 0;
      this.x += root * this.facing;
    } else {
      this.vx = push * s.speed;
      this.x += this.vx * dt;
    }
    this.fly(dt, values, ops);
    this.tellGrounded(values, out);
    return out;
  }

  /**
   * In place, the character is not moved, but a jump still takes its time and lands: a machine that
   * waits for the grounded input would never leave its jump. Without a jump the input is left alone,
   * so it can be tried by hand.
   */
  stay(dt, values, ops) {
    const out = [];
    const before = this.grounded;
    this.y = this.hidden;
    this.fly(dt, values, ops);
    this.hidden = this.y;
    this.y = 0;
    if (!before || !this.grounded) this.tellGrounded(values, out);
    return out;
  }

  /** Jumping and falling. */
  fly(dt, values, ops) {
    const s = this.settings;
    const jump = this.inputs.get(s.jump);
    let jumped = false;
    if (jump?.type === 'trigger') jumped = ops.some((o) => o[0] === 'fire' && o[1] === s.jump);
    else if (jump?.type === 'bool') {
      const now = !!values.get(s.jump);
      jumped = now && !this.jumpWas;
      this.jumpWas = now;
    }
    if (jumped && this.grounded && s.gravity > 0) {
      this.vy = s.jumpSpeed;
      this.grounded = false;
    }
    if (!this.grounded) {
      this.vy -= s.gravity * dt;
      this.y += this.vy * dt;
      if (this.y <= 0) {
        this.y = 0;
        this.vy = 0;
        this.grounded = true;
      }
    }
  }

  /** Adds the change that brings the grounded input in step with the character. */
  tellGrounded(values, out) {
    const { grounded } = this.settings;
    if (this.inputs.get(grounded)?.type === 'bool' && !!values.get(grounded) !== this.grounded) out.push(['set', grounded, this.grounded]);
  }
}

/**
 * Places the posed character at (x, y), facing right (1) or mirrored (-1), then updates the pose.
 * Call it right after the machine applied its pose. The place is the pose's placement, so physics
 * feels the character move (hair swings as it runs). Mirroring is done on every bone's world
 * transform, so it works whatever the bones inherit (some rigs' bones ignore a parent's reflection).
 */
export function rootOffset(sk, pose, x, y, facing) {
  pose.placement = x || y ? new Affine(1, 0, 0, 1, x, y) : null;
  pose.updateWorld(sk);
  if (facing < 0) {
    // Mirrored about the vertical line through the character's place.
    const mirror = new Affine(-1, 0, 0, 1, 2 * x, 0);
    for (const w of pose.world) if (w) Affine.multiply(mirror, w, w);
  }
}

/** The index of the root motion bone of `sk` for `settings` (its `bone`, else a guess), or -1. */
export function rootBoneOf(sk, settings) {
  const named = settings?.bone ? sk.bones.findIndex((b) => b.name === settings.bone) : -1;
  return named >= 0 ? named : guessRootBone(sk);
}

/**
 * Root motion for one update: how far the machine's animations moved bone `bone` along x (in
 * skeleton space, as set up), after which the bone is held at its setup x in `pose` so the
 * character, not the bone, moves. Call it after the machine applied its pose, before rootOffset.
 */
export function takeRootMotion(sk, sm, pose, bone) {
  if (bone < 0 || !sm || !pose.local[bone]) return 0;
  const [dx, dy] = machineRootMotion(sm, bone);
  // The delta is in the bone's parent space: turned into skeleton space by the parent's transform.
  const parent = sk.bones[bone].parent;
  const p = parent !== null && parent !== undefined && parent >= 0 ? pose.world[parent] : null;
  pose.local[bone].x = sk.bones[bone].setup.x;
  return p ? p.a * dx + p.c * dy : dx;
}
