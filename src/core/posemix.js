// SPDX-License-Identifier: MIT OR Apache-2.0
// Mixing whole poses, for state machine layers (docs/state-machines-format.md, "Applying the
// pose"). A PoseFrame is a copy of every value an animation can change in a Pose. A layer starts
// from the pose below it (B), adds each playing animation's change from B scaled by its weight
// (R = B + Σ wᵢ·(Pᵢ − B)), then moves the pose from B toward R by the layer weight and mask.
//
// Continuous values (transforms, colors, deform, constraint mixes) blend as plain numbers.
// Discrete ones (attachments, sequence frames, draw order, inherit, IK flags, any non-number
// constraint value) come from the heaviest contribution, and a layer replaces them where its
// weight × mask is at least 0.5.

const BONE_FIELDS = ['x', 'y', 'rotation', 'scale_x', 'scale_y', 'shear_x', 'shear_y'];

/** A copy of the animatable values of a Pose. It has the same field names, so either can be read. */
export class PoseFrame {
  constructor() {
    this.local = [];
    this.inherit = [];
    this.attachment = [];
    this.color = [];
    this.dark = [];
    this.drawOrder = [];
    this.sequence = [];
    this.deform = new Map();
    this.ik = [];
    this.constraintState = [];
  }

  /** Copies `src` (a Pose or PoseFrame) into this frame, reusing storage. */
  copy(src) {
    const nb = src.local.length;
    this.local.length = nb;
    for (let i = 0; i < nb; i++) {
      const s = src.local[i];
      const d = (this.local[i] ??= {});
      for (const f of BONE_FIELDS) d[f] = s[f] ?? 0;
    }
    copyList(src.inherit, this.inherit);
    copyList(src.attachment, this.attachment);
    copyList(src.sequence, this.sequence);
    copyList(src.drawOrder, this.drawOrder);
    const ns = src.color.length;
    this.color.length = ns;
    this.dark.length = ns;
    for (let i = 0; i < ns; i++) {
      this.color[i] = copyList(src.color[i], this.color[i] ?? []);
      this.dark[i] = src.dark[i] ? copyList(src.dark[i], this.dark[i] ?? []) : null;
    }
    this.deform.clear();
    for (const [k, v] of src.deform) this.deform.set(k, v.slice());
    this.ik.length = src.ik.length;
    for (let i = 0; i < src.ik.length; i++) this.ik[i] = { ...src.ik[i] };
    this.constraintState.length = src.constraintState.length;
    for (let i = 0; i < src.constraintState.length; i++) this.constraintState[i] = cloneState(src.constraintState[i]);
    return this;
  }

  /** Writes this frame into `pose`. */
  restore(pose) {
    for (let i = 0; i < this.local.length; i++) {
      const s = this.local[i];
      const d = pose.local[i];
      for (const f of BONE_FIELDS) d[f] = s[f];
    }
    copyList(this.inherit, pose.inherit);
    copyList(this.attachment, pose.attachment);
    copyList(this.sequence, pose.sequence);
    pose.drawOrder = this.drawOrder.slice();
    for (let i = 0; i < this.color.length; i++) {
      copyList(this.color[i], pose.color[i]);
      pose.dark[i] = this.dark[i] ? this.dark[i].slice() : null;
    }
    pose.deform.clear();
    for (const [k, v] of this.deform) pose.deform.set(k, v.slice());
    for (let i = 0; i < this.ik.length; i++) Object.assign(pose.ik[i], this.ik[i]);
    for (let i = 0; i < this.constraintState.length; i++) assignState(pose.constraintState[i], this.constraintState[i]);
  }
}

/** Accumulates a layer's result R = B + Σ wᵢ·(Pᵢ − B), discrete values from the heaviest Pᵢ. */
export class PoseMix {
  constructor() {
    this.base = new PoseFrame();
    this.result = new PoseFrame();
    this.best = 0;
  }

  /** Starts from the pose below the layer. */
  begin(pose) {
    this.base.copy(pose);
    this.result.copy(this.base);
    this.best = 0;
  }

  /** Adds `w × (src − B)`; `src` is a Pose (after applying an animation to B) or a PoseFrame. */
  add(src, w) {
    if (!(w > 0)) return;
    const B = this.base;
    const R = this.result;
    for (let i = 0; i < R.local.length; i++) {
      const r = R.local[i];
      const s = src.local[i];
      const b = B.local[i];
      for (const f of BONE_FIELDS) r[f] += w * ((s[f] ?? 0) - b[f]);
    }
    for (let i = 0; i < R.color.length; i++) {
      const r = R.color[i];
      const s = src.color[i];
      const b = B.color[i];
      for (let k = 0; k < 4; k++) r[k] += w * (s[k] - b[k]);
      const rd = R.dark[i];
      const sd = src.dark[i];
      const bd = B.dark[i];
      if (rd && sd && bd) for (let k = 0; k < 3; k++) rd[k] += w * (sd[k] - bd[k]);
    }
    // Deform: a missing entry is no deformation (zeros).
    for (const [key, s] of src.deform) {
      const b = B.deform.get(key);
      let r = R.deform.get(key);
      if (!r) R.deform.set(key, (r = b ? b.slice() : new Array(s.length).fill(0)));
      for (let j = 0; j < s.length; j++) r[j] += w * (s[j] - (b ? b[j] : 0));
    }
    for (const [key, b] of B.deform) {
      if (src.deform.has(key)) continue;
      const r = R.deform.get(key);
      for (let j = 0; j < b.length; j++) r[j] -= w * b[j];
    }
    for (let i = 0; i < R.ik.length; i++) {
      R.ik[i].mix += w * (src.ik[i].mix - B.ik[i].mix);
      R.ik[i].softness += w * (src.ik[i].softness - B.ik[i].softness);
    }
    for (let i = 0; i < R.constraintState.length; i++) addState(R.constraintState[i], src.constraintState[i], B.constraintState[i], w);
    // Discrete values: from the heaviest contribution (the first on a tie).
    if (w > this.best) {
      this.best = w;
      copyList(src.inherit, R.inherit);
      copyList(src.attachment, R.attachment);
      copyList(src.sequence, R.sequence);
      copyList(src.drawOrder, R.drawOrder);
      for (let i = 0; i < R.ik.length; i++) {
        R.ik[i].bendPositive = src.ik[i].bendPositive;
        R.ik[i].compress = src.ik[i].compress;
        R.ik[i].stretch = src.ik[i].stretch;
      }
      for (let i = 0; i < R.constraintState.length; i++) takeDiscrete(R.constraintState[i], src.constraintState[i]);
    }
  }

  /**
   * Writes the layer into `pose`: each value moves from B toward R by `weight` times its mask
   * weight (`mask` from compileMachine, or null). `constraintNames[i]` names pose constraint i.
   */
  write(pose, sk, weight, mask, constraintNames) {
    const B = this.base;
    const R = this.result;
    const boneW = (i) => weight * (mask ? mask.bones[i] : 1);
    const slotW = (i) => weight * (mask ? mask.slots[i] : 1);
    const namedW = (name) => weight * (mask ? (mask.constraints.get(name) ?? mask.default) : 1);
    for (let i = 0; i < R.local.length; i++) {
      const k = boneW(i);
      const r = R.local[i];
      const b = B.local[i];
      const d = pose.local[i];
      for (const f of BONE_FIELDS) d[f] = b[f] + k * (r[f] - b[f]);
      pose.inherit[i] = k >= 0.5 ? R.inherit[i] : B.inherit[i];
    }
    for (let i = 0; i < R.color.length; i++) {
      const k = slotW(i);
      const take = k >= 0.5;
      const c = pose.color[i];
      for (let j = 0; j < 4; j++) c[j] = B.color[i][j] + k * (R.color[i][j] - B.color[i][j]);
      const rd = R.dark[i];
      const bd = B.dark[i];
      if (rd && bd) pose.dark[i] = bd.map((v, j) => v + k * (rd[j] - v));
      else pose.dark[i] = take ? (rd ? rd.slice() : null) : bd ? bd.slice() : null;
      pose.attachment[i] = take ? R.attachment[i] : B.attachment[i];
      pose.sequence[i] = take ? R.sequence[i] : B.sequence[i];
    }
    pose.drawOrder = (weight >= 0.5 ? R.drawOrder : B.drawOrder).slice();
    pose.deform.clear();
    const keys = new Set([...B.deform.keys(), ...R.deform.keys()]);
    for (const key of keys) {
      const k = slotW(Number(key.slice(0, key.indexOf('/'))));
      const r = R.deform.get(key);
      const b = B.deform.get(key);
      const n = (r ?? b).length;
      const out = new Array(n);
      for (let j = 0; j < n; j++) {
        const bv = b ? b[j] : 0;
        out[j] = bv + k * ((r ? r[j] : 0) - bv);
      }
      pose.deform.set(key, out);
    }
    for (let i = 0; i < R.ik.length; i++) {
      const k = namedW(sk.ik[i]?.name);
      const r = R.ik[i];
      const b = B.ik[i];
      const d = pose.ik[i];
      d.mix = b.mix + k * (r.mix - b.mix);
      d.softness = b.softness + k * (r.softness - b.softness);
      const src = k >= 0.5 ? r : b;
      d.bendPositive = src.bendPositive;
      d.compress = src.compress;
      d.stretch = src.stretch;
    }
    for (let i = 0; i < R.constraintState.length; i++) {
      mixState(pose.constraintState[i], B.constraintState[i], R.constraintState[i], namedW(constraintNames[i]));
    }
  }
}

function copyList(src, dst) {
  dst.length = src.length;
  for (let i = 0; i < src.length; i++) dst[i] = src[i];
  return dst;
}

const isObj = (v) => v !== null && typeof v === 'object';

function cloneState(s) {
  const out = {};
  for (const k in s) out[k] = isObj(s[k]) ? cloneState(s[k]) : s[k];
  return out;
}

function assignState(dst, src) {
  for (const k in src) {
    if (isObj(src[k])) assignState(dst[k], src[k]);
    else dst[k] = src[k];
  }
}

function addState(r, s, b, w) {
  for (const k in r) {
    if (isObj(r[k])) addState(r[k], s[k], b[k], w);
    else if (typeof r[k] === 'number') r[k] += w * (s[k] - b[k]);
  }
}

function takeDiscrete(r, s) {
  for (const k in r) {
    if (isObj(r[k])) takeDiscrete(r[k], s[k]);
    else if (typeof r[k] !== 'number') r[k] = s[k];
  }
}

function mixState(d, b, r, k) {
  for (const key in r) {
    if (isObj(r[key])) mixState(d[key], b[key], r[key], k);
    else if (typeof r[key] === 'number') d[key] = b[key] + k * (r[key] - b[key]);
    else d[key] = k >= 0.5 ? r[key] : b[key];
  }
}
