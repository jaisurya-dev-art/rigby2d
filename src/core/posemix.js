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

/**
 * Inertialization (docs/state-machines-format.md, "Blending a transition"): only the target plays,
 * and the gap to the pose the layer had shown fades out over the transition. `begin` records, for each
 * continuous value, the offset x₀ = previous result − target and its velocity v₀ (from the two
 * results before), and the quintic that takes it to rest; `apply` adds that offset at time t.
 */
export class Inertia {
  /**
   * `target`: the layer's result from the target alone, at the start. `prev`, `prev2`: the layer's
   * last two results (null when there are none), `dt` the seconds between them, `t1` the duration.
   */
  begin(target, prev, prev2, dt, t1) {
    this.layout = layoutOf(target, prev);
    const n = this.layout.count;
    const T = flatten(target, this.layout);
    const P = prev ? flatten(prev, this.layout) : null;
    const Q = prev2 && dt > 0 ? flatten(prev2, this.layout) : null;
    // Per value: x₀, v₀, a₀, A, B, C, t₁ and the sign, packed.
    const c = (this.coef = new Float64Array(n * 8));
    for (let i = 0; i < n; i++) {
      const angle = this.layout.angles.has(i);
      let x0 = P ? gap(P[i] - T[i], angle) : 0;
      let v0 = Q ? gap(P[i] - Q[i], angle) / dt : 0;
      if (!Number.isFinite(x0)) x0 = 0;
      if (!Number.isFinite(v0)) v0 = 0;
      let sign = 1;
      if (x0 < 0) {
        x0 = -x0;
        v0 = -v0;
        sign = -1;
      }
      if (v0 > 0) v0 = 0;
      let t = t1;
      if (v0 < 0) t = Math.min(t, (-5 * x0) / v0);
      const o = i * 8;
      if (!(t > 0) || (x0 === 0 && v0 === 0)) {
        c[o + 6] = 0;
        continue;
      }
      const a0 = (-8 * v0 * t - 20 * x0) / (t * t);
      c[o] = x0;
      c[o + 1] = v0;
      c[o + 2] = a0;
      c[o + 3] = -(a0 * t * t + 6 * v0 * t + 12 * x0) / (2 * t ** 5);
      c[o + 4] = (3 * a0 * t * t + 16 * v0 * t + 30 * x0) / (2 * t ** 4);
      c[o + 5] = -(3 * a0 * t * t + 12 * v0 * t + 20 * x0) / (2 * t ** 3);
      c[o + 6] = t;
      c[o + 7] = sign;
    }
    return this;
  }

  /** The offset of value `i` at time `t`. */
  offset(i, t) {
    const c = this.coef;
    const o = i * 8;
    const t1 = c[o + 6];
    if (!(t < t1)) return 0;
    const x = c[o + 3] * t ** 5 + c[o + 4] * t ** 4 + c[o + 5] * t ** 3 + (c[o + 2] / 2) * t * t + c[o + 1] * t + c[o];
    return c[o + 7] * x;
  }

  /** Adds the offsets at time `t` to `frame` (the target's result now). */
  apply(frame, t) {
    walk(frame, this.layout, (i, v) => (Number.isNaN(v) ? undefined : v + this.offset(i, t)), true);
  }
}

/** A difference; for an angle, the shortest way round (−180..180). */
function gap(d, angle) {
  return angle ? d - 360 * Math.round(d / 360) : d;
}

/** The values of a frame that inertialize, in a fixed order: what `target` and `prev` both have. */
function layoutOf(target, prev) {
  const layout = { bones: target.local.length, slots: target.color.length, dark: [], deform: [], ik: target.ik.length, constraints: target.constraintState.length, count: 0 };
  for (let i = 0; i < layout.slots; i++) layout.dark.push(!!target.dark[i] && (!prev || !!prev.dark[i]));
  for (const [key, v] of target.deform) layout.deform.push([key, v.length]);
  if (prev) for (const [key, v] of prev.deform) if (!target.deform.has(key)) layout.deform.push([key, v.length]);
  // Bone rotations differ the shortest way round.
  layout.angles = new Set();
  for (let b = 0; b < layout.bones; b++) layout.angles.add(b * BONE_FIELDS.length + 2);
  let count = 0;
  walk(target, layout, () => {
    count++;
  });
  layout.count = count;
  return layout;
}

function flatten(frame, layout) {
  const out = new Float64Array(layout.count);
  walk(frame, layout, (i, v) => {
    out[i] = v;
  });
  return out;
}

/**
 * Visits each value of `layout` in `frame`: fn(index, value) may return a new value. A value the
 * frame lacks is visited as NaN (and not written), so indices always line up. A missing deform entry
 * is zeros; with `create` it is added to the frame so it can be written.
 */
function walk(frame, layout, fn, create = false) {
  let i = 0;
  const visit = (obj, key) => {
    const has = obj && typeof obj[key] === 'number';
    const r = fn(i++, has ? obj[key] : NaN);
    if (has && r !== undefined) obj[key] = r;
  };
  for (let b = 0; b < layout.bones; b++) for (const f of BONE_FIELDS) visit(frame.local[b], f);
  for (let s = 0; s < layout.slots; s++) {
    for (let k = 0; k < 4; k++) visit(frame.color[s], k);
    if (layout.dark[s]) for (let k = 0; k < 3; k++) visit(frame.dark[s], k);
  }
  for (const [key, length] of layout.deform) {
    let v = frame.deform.get(key);
    // A missing entry is no deformation: zeros.
    if (!v && create) frame.deform.set(key, (v = new Array(length).fill(0)));
    for (let k = 0; k < length; k++) {
      if (v && v.length === length) visit(v, k);
      else fn(i++, v ? NaN : 0);
    }
  }
  for (let k = 0; k < layout.ik; k++) {
    visit(frame.ik[k], 'mix');
    visit(frame.ik[k], 'softness');
  }
  const numbers = (obj) => {
    for (const key in obj) {
      if (isObj(obj[key])) numbers(obj[key]);
      else if (typeof obj[key] === 'number') visit(obj, key);
    }
  };
  for (let k = 0; k < layout.constraints; k++) numbers(frame.constraintState[k]);
}
