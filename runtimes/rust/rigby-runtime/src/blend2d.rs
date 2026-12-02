// SPDX-License-Identifier: MIT OR Apache-2.0
//! 2D blend weights for state machines (docs/state-machines-format.md, "Blend weights"), a port of
//! `src/core/blend2d.js`: the triangulation is computed once, in a fixed order, with fixed
//! tolerances, and ties (points on one circle) are broken by point order.

use std::f64::consts::PI;

const TAU: f64 = PI * 2.0;

/// A freeform blend's triangles and hull edges (point indices).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Triangulation {
    pub triangles: Vec<[usize; 3]>,
    pub edges: Vec<[usize; 2]>,
}

/// Triangulates points `pts`: the triples i < j < k whose circumcircle holds no other point,
/// skipping those that overlap one already taken; hull edges are those of exactly one triangle.
/// Without a triangle, the edges join the points in order along their line.
pub fn triangulate(pts: &[[f64; 2]]) -> Triangulation {
    let n = pts.len();
    let mut out = Triangulation::default();
    if n == 0 {
        return out;
    }
    let mut scale: f64 = 0.0;
    for p in pts {
        scale = scale.max((p[0] - pts[0][0]).abs()).max((p[1] - pts[0][1]).abs());
    }
    let area_eps = 1e-12 * scale * scale;
    let circle_eps = 1e-9 * scale.powi(4);
    for i in 0..n {
        for j in i + 1..n {
            for k in j + 1..n {
                let area = cross(pts[i], pts[j], pts[k]);
                if !(area.abs() > area_eps) {
                    continue;
                }
                let sign = area.signum();
                let empty = (0..n).all(|m| m == i || m == j || m == k || !(in_circle(pts[i], pts[j], pts[k], pts[m]) * sign > circle_eps));
                if !empty {
                    continue;
                }
                let tri = [i, j, k];
                if out.triangles.iter().any(|t| overlaps(pts, t, &tri, area_eps)) {
                    continue;
                }
                out.triangles.push(tri);
            }
        }
    }
    if !out.triangles.is_empty() {
        let mut order: Vec<([usize; 2], usize)> = Vec::new();
        for &[a, b, c] in &out.triangles {
            for e in [[a, b], [b, c], [a, c]] {
                match order.iter_mut().find(|(x, _)| *x == e) {
                    Some(entry) => entry.1 += 1,
                    None => order.push((e, 1)),
                }
            }
        }
        out.edges = order.into_iter().filter(|(_, c)| *c == 1).map(|(e, _)| e).collect();
    } else if n >= 2 {
        let mut far = 0;
        let mut best = -1.0;
        for i in 1..n {
            let d = dist2(pts[0], pts[i]);
            if d > best {
                best = d;
                far = i;
            }
        }
        if best > 0.0 {
            let dx = pts[far][0] - pts[0][0];
            let dy = pts[far][1] - pts[0][1];
            let mut along: Vec<(f64, usize)> = pts.iter().enumerate().map(|(i, p)| ((p[0] - pts[0][0]) * dx + (p[1] - pts[0][1]) * dy, i)).collect();
            along.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal).then(a.1.cmp(&b.1)));
            for s in 0..along.len() - 1 {
                if along[s + 1].0 > along[s].0 {
                    out.edges.push([along[s].1, along[s + 1].1]);
                }
            }
        }
    }
    out
}

/// Freeform weights for input (x, y), written into `out`: barycentric in the first triangle that
/// holds it; outside, linear along the nearest hull edge (the first on a tie).
pub fn freeform_weights(pts: &[[f64; 2]], prep: &Triangulation, x: f64, y: f64, out: &mut [f64]) {
    out.fill(0.0);
    if pts.is_empty() {
        return;
    }
    for &[a, b, c] in &prep.triangles {
        let (pa, pb, pc) = (pts[a], pts[b], pts[c]);
        let d = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1]);
        let l1 = ((pb[1] - pc[1]) * (x - pc[0]) + (pc[0] - pb[0]) * (y - pc[1])) / d;
        let l2 = ((pc[1] - pa[1]) * (x - pc[0]) + (pa[0] - pc[0]) * (y - pc[1])) / d;
        let l3 = 1.0 - l1 - l2;
        if l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9 {
            let (w1, w2, w3) = (l1.max(0.0), l2.max(0.0), l3.max(0.0));
            let s = w1 + w2 + w3;
            out[a] = w1 / s;
            out[b] = w2 / s;
            out[c] = w3 / s;
            return;
        }
    }
    if prep.edges.is_empty() {
        out[0] = 1.0;
        return;
    }
    let mut best = f64::INFINITY;
    let mut pick = prep.edges[0];
    let mut at = 0.0;
    for e in &prep.edges {
        let (pa, pb) = (pts[e[0]], pts[e[1]]);
        let dx = pb[0] - pa[0];
        let dy = pb[1] - pa[1];
        let len = dx * dx + dy * dy;
        let mut t = if len > 0.0 { ((x - pa[0]) * dx + (y - pa[1]) * dy) / len } else { 0.0 };
        t = if t < 0.0 {
            0.0
        } else if t > 1.0 {
            1.0
        } else {
            t
        };
        let ex = pa[0] + dx * t - x;
        let ey = pa[1] + dy * t - y;
        let d = ex * ex + ey * ey;
        if d < best {
            best = d;
            pick = *e;
            at = t;
        }
    }
    out[pick[0]] += 1.0 - at;
    out[pick[1]] += at;
}

/// One direction of a directional blend.
#[derive(Clone, Debug, PartialEq)]
pub struct Direction {
    pub index: usize,
    pub angle: f64,
    pub radius: f64,
}

/// A directional blend: the origin point (the first at [0, 0]) and the others sorted by angle.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Directions {
    pub origin: Option<usize>,
    pub dirs: Vec<Direction>,
}

pub fn directions(pts: &[[f64; 2]]) -> Directions {
    let origin = pts.iter().position(|p| p[0] == 0.0 && p[1] == 0.0);
    let mut dirs: Vec<Direction> = pts
        .iter()
        .enumerate()
        .filter(|(i, _)| Some(*i) != origin)
        .map(|(i, p)| Direction { index: i, angle: angle_of(p[0], p[1]), radius: p[0].hypot(p[1]) })
        .collect();
    dirs.sort_by(|a, b| a.angle.partial_cmp(&b.angle).unwrap_or(std::cmp::Ordering::Equal).then(a.index.cmp(&b.index)));
    Directions { origin, dirs }
}

/// Directional weights for input (x, y), written into `out`.
pub fn directional_weights(prep: &Directions, x: f64, y: f64, out: &mut [f64]) {
    out.fill(0.0);
    let len = x.hypot(y);
    let dirs = &prep.dirs;
    if dirs.is_empty() || (len == 0.0 && prep.origin.is_some()) {
        match prep.origin {
            Some(o) => out[o] = 1.0,
            None => {
                if let Some(first) = out.first_mut() {
                    *first = 1.0;
                }
            }
        }
        return;
    }
    let a = angle_of(x, y);
    let m = dirs.len();
    let mut k = m - 1;
    for (i, d) in dirs.iter().enumerate() {
        if d.angle <= a {
            k = i;
        }
    }
    let p = &dirs[k];
    let q = &dirs[(k + 1) % m];
    let mut t = 0.0;
    if m > 1 {
        let mut span = q.angle - p.angle;
        if span <= 0.0 {
            span += TAU;
        }
        let mut d = a - p.angle;
        if d < 0.0 {
            d += TAU;
        }
        t = if span > 0.0 { (d / span).min(1.0) } else { 0.0 };
    }
    let r = (1.0 - t) * p.radius + t * q.radius;
    let reach = if prep.origin.is_some() {
        if r > 0.0 {
            (len / r).min(1.0)
        } else {
            1.0
        }
    } else {
        1.0
    };
    out[p.index] += reach * (1.0 - t);
    out[q.index] += reach * t;
    if let Some(o) = prep.origin {
        out[o] += 1.0 - reach;
    }
}

fn angle_of(x: f64, y: f64) -> f64 {
    let a = y.atan2(x);
    if a < 0.0 {
        a + TAU
    } else {
        a
    }
}

fn dist2(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)
}

fn cross(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn in_circle(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> f64 {
    let (ax, ay) = (a[0] - d[0], a[1] - d[1]);
    let (bx, by) = (b[0] - d[0], b[1] - d[1]);
    let (cx, cy) = (c[0] - d[0], c[1] - d[1]);
    (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay)
}

fn overlaps(pts: &[[f64; 2]], s: &[usize; 3], t: &[usize; 3], eps: f64) -> bool {
    let es = [[s[0], s[1]], [s[1], s[2]], [s[2], s[0]]];
    let et = [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
    for [a, b] in es {
        for [c, d] in et {
            let d1 = cross(pts[a], pts[b], pts[c]);
            let d2 = cross(pts[a], pts[b], pts[d]);
            let d3 = cross(pts[c], pts[d], pts[a]);
            let d4 = cross(pts[c], pts[d], pts[b]);
            if ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps)) {
                return true;
            }
        }
    }
    inside(pts, s, centre(pts, t), eps) || inside(pts, t, centre(pts, s), eps)
}

fn centre(pts: &[[f64; 2]], t: &[usize; 3]) -> [f64; 2] {
    [(pts[t[0]][0] + pts[t[1]][0] + pts[t[2]][0]) / 3.0, (pts[t[0]][1] + pts[t[1]][1] + pts[t[2]][1]) / 3.0]
}

fn inside(pts: &[[f64; 2]], t: &[usize; 3], p: [f64; 2], eps: f64) -> bool {
    let s = cross(pts[t[0]], pts[t[1]], pts[t[2]]).signum();
    cross(pts[t[0]], pts[t[1]], p) * s > eps && cross(pts[t[1]], pts[t[2]], p) * s > eps && cross(pts[t[2]], pts[t[0]], p) * s > eps
}

#[cfg(test)]
mod tests {
    use super::*;

    const CROSS: [[f64; 2]; 5] = [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0]];

    #[test]
    fn triangulates_like_the_javascript_runtime() {
        let t = triangulate(&CROSS);
        assert_eq!(t.triangles, vec![[0, 1, 2], [0, 1, 4], [0, 2, 3], [0, 3, 4]]);
        assert_eq!(t.edges, vec![[1, 2], [1, 4], [2, 3], [3, 4]]);
        let square = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
        assert_eq!(triangulate(&square).triangles, vec![[0, 1, 2], [0, 2, 3]]);
        assert_eq!(triangulate(&[[2.0, 2.0], [0.0, 0.0], [1.0, 1.0]]).edges, vec![[0, 2], [2, 1]]);
    }

    #[test]
    fn weights() {
        let prep = triangulate(&CROSS);
        let mut w = [0.0; 5];
        freeform_weights(&CROSS, &prep, 1.0, 1.0, &mut w);
        assert_eq!(w, [0.0, 0.5, 0.5, 0.0, 0.0]);
        let d = directions(&CROSS);
        directional_weights(&d, 1.0, -1.0, &mut w);
        assert!((w[1] - 0.5).abs() < 1e-12 && (w[4] - 0.5).abs() < 1e-12);
    }
}
