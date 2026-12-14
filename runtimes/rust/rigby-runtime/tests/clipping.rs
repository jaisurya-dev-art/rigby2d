// SPDX-License-Identifier: MIT OR Apache-2.0
//! Clipping masks: inverse masks keep exactly what normal ones cut away, and the 4.3 options
//! (inverse masks, physics scaleY modes, physics keys) are read from test/fixtures/clip-inverse.*.

use rigby_runtime::clipping::Clipper;
use rigby_runtime::model::{AttachmentKind, ConstraintKind, ScaleYMode};
use rigby_runtime::load_skeleton;
use std::path::PathBuf;

fn fixture(name: &str) -> Vec<u8> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures").join(name);
    std::fs::read(&root).unwrap_or_else(|_| panic!("missing {}", root.display()))
}

/// Total area of a clipped triangle, and its output vertices (x, y, u, v).
fn clipped(c: &Clipper, positions: &[f64], uvs: &[f64]) -> (f64, Vec<[f64; 4]>) {
    let (mut p, mut uv, mut t) = (Vec::new(), Vec::new(), Vec::new());
    c.clip(positions, uvs, &[0, 1, 2], &mut p, &mut uv, &mut t);
    let mut area = 0.0;
    for k in t.chunks(3) {
        let v = |i: u32| (p[2 * i as usize], p[2 * i as usize + 1]);
        let (a, b, d) = (v(k[0]), v(k[1]), v(k[2]));
        area += ((b.0 - a.0) * (d.1 - a.1) - (d.0 - a.0) * (b.1 - a.1)).abs() / 2.0;
    }
    let verts = (0..p.len() / 2).map(|i| [p[2 * i], p[2 * i + 1], uv[2 * i], uv[2 * i + 1]]).collect();
    (area, verts)
}

#[test]
fn inverse_masks_keep_exactly_what_normal_masks_cut_away() {
    let mut seed: u64 = 7;
    let mut rand = move || {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        seed as f64 / 2147483648.0
    };
    for run in 0..300 {
        let (cx, cy) = (rand() * 40.0, rand() * 40.0);
        let n = 3 + (rand() * 9.0) as usize;
        let dent = rand() < 0.5;
        let mut mask = Vec::new();
        for i in 0..n {
            let a = i as f64 / n as f64 * std::f64::consts::TAU;
            let r = 20.0 + rand() * 30.0 * if dent && i % 2 == 1 { 0.3 } else { 1.0 };
            mask.extend_from_slice(&[cx + a.cos() * r, cy + a.sin() * r]);
        }
        let p: Vec<f64> = (0..6).map(|_| rand() * 80.0 - 20.0).collect();
        let whole = ((p[2] - p[0]) * (p[5] - p[1]) - (p[4] - p[0]) * (p[3] - p[1])).abs() / 2.0;
        let uvs = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
        let inside = clipped(&Clipper::new(&mask, false), &p, &uvs).0;
        let outside = clipped(&Clipper::new(&mask, true), &p, &uvs).0;
        assert!((inside + outside - whole).abs() <= 1e-6 * whole.max(1.0), "run {run}: {inside} + {outside} != {whole}");
    }
}

#[test]
fn inverse_clipping_keeps_uvs_and_handles_empty_masks() {
    let (area, verts) = clipped(&Clipper::new(&[20.0, 20.0, 40.0, 20.0, 40.0, 40.0, 20.0, 40.0], true), &[0.0, 0.0, 100.0, 0.0, 0.0, 100.0], &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0]);
    assert!((area - 4600.0).abs() < 1e-6);
    for [x, y, u, v] in verts {
        assert!((u - x / 100.0).abs() < 1e-9 && (v - y / 100.0).abs() < 1e-9);
    }
    let tri = [0.0, 0.0, 10.0, 0.0, 0.0, 10.0];
    let uvs = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    assert_eq!(clipped(&Clipper::new(&[0.0, 0.0, 1.0, 1.0], false), &tri, &uvs).0, 0.0);
    assert_eq!(clipped(&Clipper::new(&[0.0, 0.0, 1.0, 1.0], true), &tri, &uvs).0, 50.0);
}

#[test]
fn reads_inverse_masks_scale_y_modes_and_physics_keys() {
    for file in ["clip-inverse.json", "clip-inverse.skel"] {
        let sk = load_skeleton(&fixture(file)).unwrap_or_else(|e| panic!("{file}: {e:?}"));
        // The default skin's attachments live on the slots.
        let mask = sk.slots.iter().flat_map(|slot| slot.attachments.iter()).find_map(|a| match &a.kind {
            AttachmentKind::Clipping { inverse, .. } => Some(*inverse),
            _ => None,
        });
        assert_eq!(mask, Some(true), "{file}: inverse mask");
        let physics = sk.constraints.iter().find_map(|c| match &c.kind {
            ConstraintKind::Physics(p) => Some(p.clone()),
            _ => None,
        });
        let physics = physics.expect("physics constraint");
        assert_eq!(physics.scale_y, ScaleYMode::Volume, "{file}");
        assert!((physics.scale_x - 0.75).abs() < 1e-6, "{file}");
        let anim = sk.animations.iter().find(|a| a.name == "wobble").expect("wobble");
        let keys = &anim.constraints[0].physics;
        // inertia is index 0, gravity index 5.
        assert_eq!(keys[0].len(), 2, "{file}: inertia keys");
        assert_eq!(keys[5].len(), 1, "{file}: gravity keys");
    }
}
