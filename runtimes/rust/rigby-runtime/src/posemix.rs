// SPDX-License-Identifier: MIT OR Apache-2.0
//! Layer mixing for state machines, a port of `src/core/posemix.js` (docs/state-machines-format.md,
//! "Applying the pose"). A layer starts from the pose below it, B; each playing animation adds its
//! difference from B times its weight (R = B + Σ wᵢ·(Pᵢ − B)); discrete values come from the
//! heaviest contribution. `write` then moves the pose from B toward R by the layer weight and mask.

use crate::math::Transform;
use crate::model::{Inherit, NameId, SkeletonData};
use crate::pose::{ConstraintState, DeformMap, IkState, Pose};

/// The animatable part of a pose: what a layer reads and writes.
#[derive(Clone, Debug, Default)]
pub struct PoseFrame {
    pub local: Vec<Transform>,
    pub inherit: Vec<Inherit>,
    pub attachment: Vec<Option<NameId>>,
    pub color: Vec<[f64; 4]>,
    pub dark: Vec<Option<[f64; 3]>>,
    pub draw_order: Vec<usize>,
    pub sequence: Vec<i64>,
    pub deform: DeformMap,
    pub ik: Vec<IkState>,
    pub constraint_state: Vec<ConstraintState>,
}

impl PoseFrame {
    pub fn copy_pose(&mut self, src: &Pose) {
        copy_vec(&mut self.local, &src.local);
        copy_vec(&mut self.inherit, &src.inherit);
        copy_vec(&mut self.attachment, &src.attachment);
        copy_vec(&mut self.color, &src.color);
        copy_vec(&mut self.dark, &src.dark);
        copy_vec(&mut self.draw_order, &src.draw_order);
        copy_vec(&mut self.sequence, &src.sequence);
        copy_deform(&mut self.deform, &src.deform);
        copy_vec(&mut self.ik, &src.ik);
        self.constraint_state.clone_from(&src.constraint_state);
    }

    pub fn copy_frame(&mut self, src: &PoseFrame) {
        copy_vec(&mut self.local, &src.local);
        copy_vec(&mut self.inherit, &src.inherit);
        copy_vec(&mut self.attachment, &src.attachment);
        copy_vec(&mut self.color, &src.color);
        copy_vec(&mut self.dark, &src.dark);
        copy_vec(&mut self.draw_order, &src.draw_order);
        copy_vec(&mut self.sequence, &src.sequence);
        copy_deform(&mut self.deform, &src.deform);
        copy_vec(&mut self.ik, &src.ik);
        self.constraint_state.clone_from(&src.constraint_state);
    }

    /// Writes this frame into `pose`.
    pub fn restore(&self, pose: &mut Pose) {
        copy_vec(&mut pose.local, &self.local);
        copy_vec(&mut pose.inherit, &self.inherit);
        copy_vec(&mut pose.attachment, &self.attachment);
        copy_vec(&mut pose.color, &self.color);
        copy_vec(&mut pose.dark, &self.dark);
        copy_vec(&mut pose.draw_order, &self.draw_order);
        copy_vec(&mut pose.sequence, &self.sequence);
        copy_deform(&mut pose.deform, &self.deform);
        copy_vec(&mut pose.ik, &self.ik);
        pose.constraint_state.clone_from(&self.constraint_state);
    }
}

fn copy_vec<T: Clone>(dst: &mut Vec<T>, src: &[T]) {
    dst.clear();
    dst.extend_from_slice(src);
}

fn copy_deform(dst: &mut DeformMap, src: &DeformMap) {
    dst.retain(|k, _| src.contains_key(k));
    for (k, v) in src {
        match dst.get_mut(k) {
            Some(d) => copy_vec(d, v),
            None => {
                dst.insert(*k, v.clone());
            }
        }
    }
}

/// A layer's mask, compiled: weights by bone and slot, and by constraint name.
#[derive(Clone, Debug, Default)]
pub struct Mask {
    pub default: f64,
    pub bones: Vec<f64>,
    pub slots: Vec<f64>,
    pub constraints: Vec<(String, f64)>,
}

impl Mask {
    fn named(&self, name: &str) -> f64 {
        self.constraints.iter().find(|(n, _)| n == name).map(|(_, w)| *w).unwrap_or(self.default)
    }
}

/// Mutable access to the numbers of a constraint's state, in a fixed order.
pub(crate) fn state_values(s: &ConstraintState) -> Vec<f64> {
    match s {
        ConstraintState::Transform(v) => v.to_vec(),
        ConstraintState::Path(p) => vec![p.position, p.spacing, p.mix_rotate, p.mix_x, p.mix_y],
        ConstraintState::Physics(v) => v.to_vec(),
        ConstraintState::Slider(v) => v.to_vec(),
    }
}

fn state_apply(s: &mut ConstraintState, mut f: impl FnMut(usize, f64) -> f64) {
    match s {
        ConstraintState::Transform(v) => v.iter_mut().enumerate().for_each(|(i, x)| *x = f(i, *x)),
        ConstraintState::Path(p) => {
            p.position = f(0, p.position);
            p.spacing = f(1, p.spacing);
            p.mix_rotate = f(2, p.mix_rotate);
            p.mix_x = f(3, p.mix_x);
            p.mix_y = f(4, p.mix_y);
        }
        ConstraintState::Physics(v) => v.iter_mut().enumerate().for_each(|(i, x)| *x = f(i, *x)),
        ConstraintState::Slider(v) => v.iter_mut().enumerate().for_each(|(i, x)| *x = f(i, *x)),
    }
}

fn fields(t: &Transform) -> [f64; 7] {
    [t.x, t.y, t.rotation, t.scale_x, t.scale_y, t.shear_x, t.shear_y]
}

fn set_fields(t: &mut Transform, v: [f64; 7]) {
    t.x = v[0];
    t.y = v[1];
    t.rotation = v[2];
    t.scale_x = v[3];
    t.scale_y = v[4];
    t.shear_x = v[5];
    t.shear_y = v[6];
}

/// Accumulates a layer's result R = B + Σ wᵢ·(Pᵢ − B), discrete values from the heaviest Pᵢ.
#[derive(Clone, Debug, Default)]
pub struct PoseMix {
    pub base: PoseFrame,
    pub result: PoseFrame,
    best: f64,
}

/// What `PoseMix::add` reads: a pose after applying an animation to B, or a kept frame.
pub enum Source<'a> {
    Pose(&'a Pose),
    Frame(&'a PoseFrame),
}

macro_rules! src_field {
    ($src:expr, $f:ident) => {
        match $src {
            Source::Pose(p) => &p.$f,
            Source::Frame(p) => &p.$f,
        }
    };
}

impl PoseMix {
    /// Starts from the pose below the layer.
    pub fn begin(&mut self, pose: &Pose) {
        self.base.copy_pose(pose);
        self.result.copy_frame(&self.base);
        self.best = 0.0;
    }

    /// Adds `w × (src − B)`.
    pub fn add(&mut self, src: Source, w: f64) {
        if !(w > 0.0) {
            return;
        }
        let b = &self.base;
        let r = &mut self.result;
        let local = src_field!(src, local);
        for i in 0..r.local.len() {
            let (rv, sv, bv) = (fields(&r.local[i]), fields(&local[i]), fields(&b.local[i]));
            let mut out = rv;
            for f in 0..7 {
                out[f] = rv[f] + w * (sv[f] - bv[f]);
            }
            set_fields(&mut r.local[i], out);
        }
        let color = src_field!(src, color);
        let dark = src_field!(src, dark);
        for i in 0..r.color.len() {
            for k in 0..4 {
                r.color[i][k] += w * (color[i][k] - b.color[i][k]);
            }
            if let (Some(rd), Some(sd), Some(bd)) = (r.dark[i].as_mut(), dark[i], b.dark[i]) {
                for k in 0..3 {
                    rd[k] += w * (sd[k] - bd[k]);
                }
            }
        }
        // Deform: a missing entry is no deformation (zeros).
        let deform = src_field!(src, deform);
        for (key, s) in deform {
            let bv = b.deform.get(key);
            let rv = r.deform.entry(*key).or_insert_with(|| match bv {
                Some(bv) => bv.clone(),
                None => vec![0.0; s.len()],
            });
            for j in 0..s.len() {
                rv[j] += w * (s[j] - bv.map_or(0.0, |bv| bv[j]));
            }
        }
        for (key, bv) in &b.deform {
            if deform.contains_key(key) {
                continue;
            }
            if let Some(rv) = r.deform.get_mut(key) {
                for j in 0..bv.len() {
                    rv[j] -= w * bv[j];
                }
            }
        }
        let ik = src_field!(src, ik);
        for i in 0..r.ik.len() {
            r.ik[i].mix += w * (ik[i].mix - b.ik[i].mix);
            r.ik[i].softness += w * (ik[i].softness - b.ik[i].softness);
        }
        let states = src_field!(src, constraint_state);
        for i in 0..r.constraint_state.len() {
            let (sv, bv) = (state_values(&states[i]), state_values(&b.constraint_state[i]));
            state_apply(&mut r.constraint_state[i], |k, x| x + w * (sv[k] - bv[k]));
        }
        // Discrete values: from the heaviest contribution (the first on a tie).
        if w > self.best {
            self.best = w;
            copy_vec(&mut r.inherit, src_field!(src, inherit));
            copy_vec(&mut r.attachment, src_field!(src, attachment));
            copy_vec(&mut r.sequence, src_field!(src, sequence));
            copy_vec(&mut r.draw_order, src_field!(src, draw_order));
            for i in 0..r.ik.len() {
                r.ik[i].bend_positive = ik[i].bend_positive;
                r.ik[i].compress = ik[i].compress;
                r.ik[i].stretch = ik[i].stretch;
            }
        }
    }

    /// Writes the layer into `pose`: each value moves from B toward R by `weight` times its mask
    /// weight.
    pub fn write(&self, pose: &mut Pose, sk: &SkeletonData, weight: f64, mask: Option<&Mask>) {
        let b = &self.base;
        let r = &self.result;
        let bone_w = |i: usize| weight * mask.map_or(1.0, |m| m.bones[i]);
        let slot_w = |i: usize| weight * mask.map_or(1.0, |m| m.slots[i]);
        let named_w = |name: &str| weight * mask.map_or(1.0, |m| m.named(name));
        for i in 0..r.local.len() {
            let k = bone_w(i);
            let (rv, bv) = (fields(&r.local[i]), fields(&b.local[i]));
            let mut out = [0.0; 7];
            for f in 0..7 {
                out[f] = bv[f] + k * (rv[f] - bv[f]);
            }
            set_fields(&mut pose.local[i], out);
            pose.inherit[i] = if k >= 0.5 { r.inherit[i] } else { b.inherit[i] };
        }
        for i in 0..r.color.len() {
            let k = slot_w(i);
            let take = k >= 0.5;
            for j in 0..4 {
                pose.color[i][j] = b.color[i][j] + k * (r.color[i][j] - b.color[i][j]);
            }
            pose.dark[i] = match (r.dark[i], b.dark[i]) {
                (Some(rd), Some(bd)) => Some([bd[0] + k * (rd[0] - bd[0]), bd[1] + k * (rd[1] - bd[1]), bd[2] + k * (rd[2] - bd[2])]),
                (rd, bd) => {
                    if take {
                        rd
                    } else {
                        bd
                    }
                }
            };
            pose.attachment[i] = if take { r.attachment[i] } else { b.attachment[i] };
            pose.sequence[i] = if take { r.sequence[i] } else { b.sequence[i] };
        }
        copy_vec(&mut pose.draw_order, if weight >= 0.5 { &r.draw_order } else { &b.draw_order });
        pose.deform.clear();
        for key in b.deform.keys().chain(r.deform.keys()) {
            if pose.deform.contains_key(key) {
                continue;
            }
            let k = slot_w(key.0);
            let (rv, bv) = (r.deform.get(key), b.deform.get(key));
            let n = rv.or(bv).map_or(0, |v| v.len());
            let out: Vec<f64> = (0..n)
                .map(|j| {
                    let x = bv.map_or(0.0, |v| v[j]);
                    x + k * (rv.map_or(0.0, |v| v[j]) - x)
                })
                .collect();
            pose.deform.insert(*key, out);
        }
        for i in 0..r.ik.len() {
            let k = named_w(sk.ik.get(i).map_or("", |c| c.name.as_str()));
            let (rv, bv) = (r.ik[i], b.ik[i]);
            let d = &mut pose.ik[i];
            d.mix = bv.mix + k * (rv.mix - bv.mix);
            d.softness = bv.softness + k * (rv.softness - bv.softness);
            let src = if k >= 0.5 { rv } else { bv };
            d.bend_positive = src.bend_positive;
            d.compress = src.compress;
            d.stretch = src.stretch;
        }
        for i in 0..r.constraint_state.len() {
            let k = named_w(sk.constraints.get(i).map_or("", |c| c.name.as_str()));
            let (rv, bv) = (state_values(&r.constraint_state[i]), state_values(&b.constraint_state[i]));
            state_apply(&mut pose.constraint_state[i], |j, _| bv[j] + k * (rv[j] - bv[j]));
        }
    }
}

/// Inertialization (docs/state-machines-format.md, "Blending a transition"): the gap between the
/// pose the layer had shown and the target fades out along a quintic.
#[derive(Clone, Debug, Default)]
pub struct Inertia {
    layout: Layout,
    coef: Vec<[f64; 8]>,
}

#[derive(Clone, Debug, Default)]
struct Layout {
    bones: usize,
    slots: usize,
    dark: Vec<bool>,
    deform: Vec<((usize, NameId), usize)>,
    ik: usize,
    constraints: usize,
    count: usize,
}

impl Inertia {
    /// `target`: the layer's result from the target alone, at the start. `prev`, `prev2`: the
    /// layer's last two results, `dt` the seconds between them, `t1` the duration.
    pub fn begin(target: &PoseFrame, prev: Option<&PoseFrame>, prev2: Option<&PoseFrame>, dt: f64, t1: f64) -> Inertia {
        let layout = layout_of(target, prev);
        let t = flatten(target, &layout);
        let p = prev.map(|p| flatten(p, &layout));
        let q = if dt > 0.0 { prev2.map(|q| flatten(q, &layout)) } else { None };
        let mut coef = vec![[0.0; 8]; layout.count];
        for i in 0..layout.count {
            let angle = i < layout.bones * 7 && i % 7 == 2;
            let mut x0 = p.as_ref().map_or(0.0, |p| gap(p[i] - t[i], angle));
            let mut v0 = match (&p, &q) {
                (Some(p), Some(q)) => gap(p[i] - q[i], angle) / dt,
                _ => 0.0,
            };
            if !x0.is_finite() {
                x0 = 0.0;
            }
            if !v0.is_finite() {
                v0 = 0.0;
            }
            let mut sign = 1.0;
            if x0 < 0.0 {
                x0 = -x0;
                v0 = -v0;
                sign = -1.0;
            }
            if v0 > 0.0 {
                v0 = 0.0;
            }
            let mut tt = t1;
            if v0 < 0.0 {
                tt = tt.min(-5.0 * x0 / v0);
            }
            let c = &mut coef[i];
            if !(tt > 0.0) || (x0 == 0.0 && v0 == 0.0) {
                c[6] = 0.0;
                continue;
            }
            let a0 = (-8.0 * v0 * tt - 20.0 * x0) / (tt * tt);
            c[0] = x0;
            c[1] = v0;
            c[2] = a0;
            c[3] = -(a0 * tt * tt + 6.0 * v0 * tt + 12.0 * x0) / (2.0 * tt.powi(5));
            c[4] = (3.0 * a0 * tt * tt + 16.0 * v0 * tt + 30.0 * x0) / (2.0 * tt.powi(4));
            c[5] = -(3.0 * a0 * tt * tt + 12.0 * v0 * tt + 20.0 * x0) / (2.0 * tt.powi(3));
            c[6] = tt;
            c[7] = sign;
        }
        Inertia { layout, coef }
    }

    fn offset(&self, i: usize, t: f64) -> f64 {
        let c = &self.coef[i];
        if !(t < c[6]) {
            return 0.0;
        }
        let x = c[3] * t.powi(5) + c[4] * t.powi(4) + c[5] * t.powi(3) + (c[2] / 2.0) * t * t + c[1] * t + c[0];
        c[7] * x
    }

    /// Adds the offsets at time `t` to `frame` (the target's result now).
    pub fn apply(&self, frame: &mut PoseFrame, t: f64) {
        walk(frame, &self.layout, true, |i, v| v.map(|v| v + self.offset(i, t)));
    }
}

fn gap(d: f64, angle: bool) -> f64 {
    if angle {
        d - 360.0 * js_round(d / 360.0)
    } else {
        d
    }
}

/// `Math.round`: halves go up.
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

fn layout_of(target: &PoseFrame, prev: Option<&PoseFrame>) -> Layout {
    let mut layout = Layout { bones: target.local.len(), slots: target.color.len(), ik: target.ik.len(), constraints: target.constraint_state.len(), ..Default::default() };
    for i in 0..layout.slots {
        layout.dark.push(target.dark[i].is_some() && prev.map_or(true, |p| p.dark.get(i).is_some_and(|d| d.is_some())));
    }
    let mut keys: Vec<((usize, NameId), usize)> = target.deform.iter().map(|(k, v)| (*k, v.len())).collect();
    keys.sort_by_key(|(k, _)| *k);
    layout.deform = keys;
    if let Some(p) = prev {
        let mut more: Vec<((usize, NameId), usize)> = p.deform.iter().filter(|(k, _)| !target.deform.contains_key(k)).map(|(k, v)| (*k, v.len())).collect();
        more.sort_by_key(|(k, _)| *k);
        layout.deform.extend(more);
    }
    let mut count = 0;
    let mut probe = target.clone();
    walk(&mut probe, &layout, false, |_, _| {
        count += 1;
        None
    });
    layout.count = count;
    layout
}

fn flatten(frame: &PoseFrame, layout: &Layout) -> Vec<f64> {
    let mut out = vec![0.0; layout.count];
    let mut copy = frame.clone();
    walk(&mut copy, layout, false, |i, v| {
        out[i] = v.unwrap_or(f64::NAN);
        None
    });
    out
}

/// Visits each value of `layout` in `frame`: fn(index, value) may return a new value. A value the
/// frame lacks is visited as None. A missing deform entry is zeros; with `create` it is added.
fn walk(frame: &mut PoseFrame, layout: &Layout, create: bool, mut f: impl FnMut(usize, Option<f64>) -> Option<f64>) {
    let mut i = 0;
    for b in 0..layout.bones {
        match frame.local.get_mut(b) {
            Some(t) => {
                let mut v = fields(t);
                for x in v.iter_mut() {
                    if let Some(n) = f(i, Some(*x)) {
                        *x = n;
                    }
                    i += 1;
                }
                set_fields(t, v);
            }
            None => {
                for _ in 0..7 {
                    f(i, None);
                    i += 1;
                }
            }
        }
    }
    for s in 0..layout.slots {
        match frame.color.get_mut(s) {
            Some(c) => {
                for x in c.iter_mut() {
                    if let Some(n) = f(i, Some(*x)) {
                        *x = n;
                    }
                    i += 1;
                }
            }
            None => {
                for _ in 0..4 {
                    f(i, None);
                    i += 1;
                }
            }
        }
        if layout.dark[s] {
            match frame.dark.get_mut(s).and_then(|d| d.as_mut()) {
                Some(d) => {
                    for x in d.iter_mut() {
                        if let Some(n) = f(i, Some(*x)) {
                            *x = n;
                        }
                        i += 1;
                    }
                }
                None => {
                    for _ in 0..3 {
                        f(i, None);
                        i += 1;
                    }
                }
            }
        }
    }
    for (key, length) in &layout.deform {
        if create && !frame.deform.contains_key(key) {
            frame.deform.insert(*key, vec![0.0; *length]);
        }
        match frame.deform.get_mut(key) {
            Some(v) if v.len() == *length => {
                for x in v.iter_mut() {
                    if let Some(n) = f(i, Some(*x)) {
                        *x = n;
                    }
                    i += 1;
                }
            }
            Some(_) => {
                for _ in 0..*length {
                    f(i, None);
                    i += 1;
                }
            }
            None => {
                for _ in 0..*length {
                    f(i, Some(0.0));
                    i += 1;
                }
            }
        }
    }
    for k in 0..layout.ik {
        match frame.ik.get_mut(k) {
            Some(s) => {
                if let Some(n) = f(i, Some(s.mix)) {
                    s.mix = n;
                }
                if let Some(n) = f(i + 1, Some(s.softness)) {
                    s.softness = n;
                }
            }
            None => {
                f(i, None);
                f(i + 1, None);
            }
        }
        i += 2;
    }
    for k in 0..layout.constraints {
        match frame.constraint_state.get_mut(k) {
            Some(s) => {
                let start = i;
                let mut n = 0;
                state_apply(s, |j, x| {
                    n = n.max(j + 1);
                    f(start + j, Some(x)).unwrap_or(x)
                });
                i += n;
            }
            None => {}
        }
    }
}
