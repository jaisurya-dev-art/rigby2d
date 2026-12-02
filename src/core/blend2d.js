// SPDX-License-Identifier: MIT OR Apache-2.0
// 2D blend weights for state machines (docs/state-machines-format.md, "Blend weights"). Written
// so every runtime gets the same numbers: the triangulation is computed once, in a fixed order, with
// fixed tolerances, and ties (points on one circle, like the four directions of a square) are broken
// by point order.

const TAU = Math.PI * 2;

/**
 * Prepares a freeform blend over points `pts` ([x, y] each): the Delaunay triangles and the hull
 * edges. Triangles are the triples i < j < k (in that order) whose circumcircle holds no other point,
 * skipping those that would overlap one already taken. With no triangle (fewer than three points, or
 * all on one line), the edges join the points in order along their line.
 */
export function triangulate(pts) {
  const n = pts.length;
  let scale = 0;
  for (const [x, y] of pts) scale = Math.max(scale, Math.abs(x - pts[0][0]), Math.abs(y - pts[0][1]));
  const areaEps = 1e-12 * scale * scale;
  const circleEps = 1e-9 * scale ** 4;
  const triangles = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        const area = cross(pts[i], pts[j], pts[k]);
        if (!(Math.abs(area) > areaEps)) continue;
        let empty = true;
        for (let m = 0; m < n && empty; m++) {
          if (m === i || m === j || m === k) continue;
          if (inCircle(pts[i], pts[j], pts[k], pts[m]) * Math.sign(area) > circleEps) empty = false;
        }
        if (!empty) continue;
        const tri = [i, j, k];
        if (triangles.some((t) => overlaps(pts, t, tri, areaEps))) continue;
        triangles.push(tri);
      }
    }
  }
  const edges = [];
  if (triangles.length) {
    // Hull edges: those of exactly one triangle, in the order they are first met.
    const count = new Map();
    const order = [];
    for (const [a, b, c] of triangles) {
      for (const [p, q] of [
        [a, b],
        [b, c],
        [a, c],
      ]) {
        const key = p * n + q;
        if (!count.has(key)) order.push([p, q]);
        count.set(key, (count.get(key) ?? 0) + 1);
      }
    }
    for (const [p, q] of order) if (count.get(p * n + q) === 1) edges.push([p, q]);
  } else if (n >= 2) {
    // On one line: in order along it, from the first point towards the one farthest from it.
    let far = 0;
    let best = -1;
    for (let i = 1; i < n; i++) {
      const d = dist2(pts[0], pts[i]);
      if (d > best) {
        best = d;
        far = i;
      }
    }
    if (best > 0) {
      const dx = pts[far][0] - pts[0][0];
      const dy = pts[far][1] - pts[0][1];
      const along = pts.map((p, i) => [(p[0] - pts[0][0]) * dx + (p[1] - pts[0][1]) * dy, i]);
      along.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (let s = 0; s + 1 < along.length; s++) if (along[s + 1][0] > along[s][0]) edges.push([along[s][1], along[s + 1][1]]);
    }
  }
  return { triangles, edges };
}

/**
 * Freeform weights for input (x, y), written into `out`: barycentric in the first triangle that
 * holds it; outside, the nearest point on the hull (the first edge on a tie), linear along that edge.
 */
export function freeformWeights(pts, prep, x, y, out) {
  out.fill(0);
  if (!pts.length) return out;
  for (const [a, b, c] of prep.triangles) {
    const pa = pts[a];
    const pb = pts[b];
    const pc = pts[c];
    const d = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1]);
    const l1 = ((pb[1] - pc[1]) * (x - pc[0]) + (pc[0] - pb[0]) * (y - pc[1])) / d;
    const l2 = ((pc[1] - pa[1]) * (x - pc[0]) + (pa[0] - pc[0]) * (y - pc[1])) / d;
    const l3 = 1 - l1 - l2;
    if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) {
      const w1 = Math.max(0, l1);
      const w2 = Math.max(0, l2);
      const w3 = Math.max(0, l3);
      const s = w1 + w2 + w3;
      out[a] = w1 / s;
      out[b] = w2 / s;
      out[c] = w3 / s;
      return out;
    }
  }
  if (!prep.edges.length) {
    out[0] = 1;
    return out;
  }
  let best = Infinity;
  let pick = null;
  let at = 0;
  for (const e of prep.edges) {
    const pa = pts[e[0]];
    const pb = pts[e[1]];
    const dx = pb[0] - pa[0];
    const dy = pb[1] - pa[1];
    const len = dx * dx + dy * dy;
    let t = len > 0 ? ((x - pa[0]) * dx + (y - pa[1]) * dy) / len : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = pa[0] + dx * t - x;
    const ey = pa[1] + dy * t - y;
    const d = ex * ex + ey * ey;
    if (d < best) {
      best = d;
      pick = e;
      at = t;
    }
  }
  out[pick[0]] += 1 - at;
  out[pick[1]] += at;
  return out;
}

/**
 * Prepares a directional blend: the origin point (the first at [0, 0], or -1) and the other points
 * sorted by angle from the +x axis, counter-clockwise (ties by point order).
 */
export function directions(pts) {
  const origin = pts.findIndex((p) => p[0] === 0 && p[1] === 0);
  const dirs = [];
  pts.forEach((p, i) => {
    if (i !== origin) dirs.push({ index: i, angle: angleOf(p[0], p[1]), radius: Math.hypot(p[0], p[1]) });
  });
  dirs.sort((a, b) => a.angle - b.angle || a.index - b.index);
  return { origin, dirs };
}

/**
 * Directional weights for input (x, y), written into `out`: its angle blends the two neighbouring
 * directions (linear in angle) and its length blends from the origin point to them (linear up to
 * their radius). Without an origin point the length does not matter.
 */
export function directionalWeights(prep, x, y, out) {
  out.fill(0);
  const { origin, dirs } = prep;
  const len = Math.hypot(x, y);
  if (!dirs.length || (len === 0 && origin >= 0)) {
    if (origin >= 0) out[origin] = 1;
    else if (out.length) out[0] = 1;
    return out;
  }
  const a = angleOf(x, y);
  const m = dirs.length;
  let k = m - 1;
  for (let i = 0; i < m; i++) if (dirs[i].angle <= a) k = i;
  const p = dirs[k];
  const q = dirs[(k + 1) % m];
  let t = 0;
  if (m > 1) {
    let span = q.angle - p.angle;
    if (span <= 0) span += TAU;
    let d = a - p.angle;
    if (d < 0) d += TAU;
    t = span > 0 ? Math.min(1, d / span) : 0;
  }
  const r = (1 - t) * p.radius + t * q.radius;
  const reach = origin >= 0 ? (r > 0 ? Math.min(1, len / r) : 1) : 1;
  out[p.index] += reach * (1 - t);
  out[q.index] += reach * t;
  if (origin >= 0) out[origin] += 1 - reach;
  return out;
}

/** Angle of (x, y) in [0, 2π). */
function angleOf(x, y) {
  const a = Math.atan2(y, x);
  return a < 0 ? a + TAU : a;
}

const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

/** Twice the signed area of triangle abc (positive when counter-clockwise). */
function cross(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/** Positive when d is inside the circle through a, b, c (counter-clockwise). */
function inCircle(a, b, c, d) {
  const ax = a[0] - d[0];
  const ay = a[1] - d[1];
  const bx = b[0] - d[0];
  const by = b[1] - d[1];
  const cx = c[0] - d[0];
  const cy = c[1] - d[1];
  return (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay);
}

/** Whether triangles s and t (point indices) overlap: crossing edges, or one's centre inside the other. */
function overlaps(pts, s, t, eps) {
  const es = [
    [s[0], s[1]],
    [s[1], s[2]],
    [s[2], s[0]],
  ];
  const et = [
    [t[0], t[1]],
    [t[1], t[2]],
    [t[2], t[0]],
  ];
  for (const [a, b] of es) {
    for (const [c, d] of et) {
      const d1 = cross(pts[a], pts[b], pts[c]);
      const d2 = cross(pts[a], pts[b], pts[d]);
      const d3 = cross(pts[c], pts[d], pts[a]);
      const d4 = cross(pts[c], pts[d], pts[b]);
      if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) return true;
    }
  }
  return inside(pts, s, centre(pts, t), eps) || inside(pts, t, centre(pts, s), eps);
}

const centre = (pts, t) => [(pts[t[0]][0] + pts[t[1]][0] + pts[t[2]][0]) / 3, (pts[t[0]][1] + pts[t[1]][1] + pts[t[2]][1]) / 3];

function inside(pts, t, p, eps) {
  const s = Math.sign(cross(pts[t[0]], pts[t[1]], pts[t[2]]));
  return cross(pts[t[0]], pts[t[1]], p) * s > eps && cross(pts[t[1]], pts[t[2]], p) * s > eps && cross(pts[t[2]], pts[t[0]], p) * s > eps;
}
