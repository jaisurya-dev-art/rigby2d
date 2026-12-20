// SPDX-License-Identifier: MIT OR Apache-2.0
// Weight tools for bound meshes (#55): normalize, prune, limit bones per vertex, smooth, set an exact
// weight and mirror. They work on the editable weights of meshdata.js (per vertex, a list of
// { bone, weight }) and change them in place; `only` limits a tool to some vertices (a Set of
// indices, or null for all). Every vertex keeps at least one bone and its weights add up to 1.

/** Drops near-zero weights and scales the rest to add up to 1 (the heaviest bone stays if none would). */
function tidy(list) {
  const kept = list.filter((w) => w.weight > 1e-6);
  const out = kept.length ? kept : [list.reduce((a, b) => (b.weight > a.weight ? b : a))];
  const sum = out.reduce((s, w) => s + w.weight, 0);
  return sum > 0 ? out.map((w) => ({ bone: w.bone, weight: w.weight / sum })) : out.map((w) => ({ bone: w.bone, weight: 1 / out.length }));
}

const each = (weights, only, fn) => {
  for (let i = 0; i < weights.length; i++) if (!only || only.has(i)) weights[i] = fn(weights[i], i);
};

/** Makes every vertex's weights add up to 1. */
export function normalizeWeights(weights, only = null) {
  each(weights, only, (list) => tidy(list));
}

/** Removes weights below `threshold` (0 to 1) and normalizes. A vertex keeps its heaviest bone. */
export function pruneWeights(weights, threshold, only = null) {
  each(weights, only, (list) => {
    const heaviest = list.reduce((a, b) => (b.weight > a.weight ? b : a));
    return tidy(list.filter((w) => w.weight >= threshold || w === heaviest));
  });
}

/** Keeps at most `max` bones per vertex (the heaviest), for engines with a limit, and normalizes. */
export function limitBones(weights, max, only = null) {
  each(weights, only, (list) => tidy([...list].sort((a, b) => b.weight - a.weight).slice(0, Math.max(1, max))));
}

/** Vertex neighbours from the mesh triangles: index -> Set of indices. */
export function neighbours(count, triangles) {
  const out = Array.from({ length: count }, () => new Set());
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const [a, b, c] = [triangles[t], triangles[t + 1], triangles[t + 2]];
    out[a].add(b).add(c);
    out[b].add(a).add(c);
    out[c].add(a).add(b);
  }
  return out;
}

/**
 * Blends each vertex's weights with its neighbours' average: `amount` 0 to 1 per pass, `passes`
 * times. Smoothing can give a vertex a bone its neighbours use.
 */
export function smoothWeights(weights, triangles, amount = 0.5, passes = 1, only = null) {
  const near = neighbours(weights.length, triangles);
  for (let p = 0; p < passes; p++) {
    const before = weights.map((list) => new Map(list.map((w) => [w.bone, w.weight])));
    each(weights, only, (list, i) => {
      if (!near[i].size) return list;
      const avg = new Map();
      for (const j of near[i]) for (const [bone, w] of before[j]) avg.set(bone, (avg.get(bone) ?? 0) + w / near[i].size);
      const bones = new Set([...before[i].keys(), ...avg.keys()]);
      return tidy([...bones].map((bone) => ({ bone, weight: (1 - amount) * (before[i].get(bone) ?? 0) + amount * (avg.get(bone) ?? 0) })));
    });
  }
}

/**
 * Sets `bone`'s weight to exactly `value` (0 to 1). The other bones share the rest in their current
 * proportions; with no other bone to take it, the weight stays at 1.
 */
export function setWeight(weights, bone, value, only = null) {
  const v = Math.min(1, Math.max(0, value));
  each(weights, only, (list) => {
    const others = list.filter((w) => w.bone !== bone);
    const rest = others.reduce((s, w) => s + w.weight, 0);
    if (!others.length) return [{ bone, weight: 1 }];
    // Deform offsets use influence order, so replace an existing value in place.
    const scaled = list.map((w) => {
      if (w.bone === bone) return { bone, weight: v };
      return { bone: w.bone, weight: rest > 0 ? (w.weight / rest) * (1 - v) : (1 - v) / others.length };
    });
    if (v > 0 && others.length === list.length) scaled.push({ bone, weight: v });
    return tidy(scaled);
  });
}

/** The mirrored name of a bone, or the name itself: left/right, L/R and l/r as words or affixes. */
export function mirrorName(name) {
  const swaps = [
    [/left/g, 'right', /right/g, 'left'],
    [/Left/g, 'Right', /Right/g, 'Left'],
    [/LEFT/g, 'RIGHT', /RIGHT/g, 'LEFT'],
  ];
  for (const [a, ra, b, rb] of swaps) {
    if (a.test(name)) return name.replace(a, ra);
    if (b.test(name)) return name.replace(b, rb);
  }
  // Single letters as a separate part: arm_l, arm.L, l_arm, L-arm, armL.
  const m = name.match(/^([lLrR])([_.\- ])(.+)$/) ?? null;
  if (m) return `${flip(m[1])}${m[2]}${m[3]}`;
  const e = name.match(/^(.+)([_.\- ])([lLrR])$/);
  if (e) return `${e[1]}${e[2]}${flip(e[3])}`;
  const c = name.match(/^(.*[a-z0-9])([LR])$/);
  if (c) return `${c[1]}${flip(c[2])}`;
  return name;
}

function flip(letter) {
  return { l: 'r', r: 'l', L: 'R', R: 'L' }[letter];
}

/**
 * Mirrors weights across the vertical line x = `axis` (world space): each vertex on the target side
 * takes the weights of the vertex nearest its mirror image, with bones swapped by name (`names`, bone
 * index -> name). `fromRight` copies the right side (x > axis) onto the left, otherwise the other way.
 * Returns the number of vertices changed.
 */
export function mirrorWeights(points, weights, names, axis, fromRight = true, only = null) {
  const index = new Map(names.map((n, i) => [n, i]));
  const mirrorBone = (b) => index.get(mirrorName(names[b])) ?? b;
  const source = [];
  for (let i = 0; i < points.length; i++) if (fromRight ? points[i][0] > axis : points[i][0] < axis) source.push(i);
  const copy = weights.map((list) => list.map((w) => ({ ...w })));
  let changed = 0;
  each(weights, only, (list, i) => {
    const [x, y] = points[i];
    if (fromRight ? x >= axis : x <= axis) return list;
    const mx = 2 * axis - x;
    let best = -1;
    let bestD = Infinity;
    for (const j of source) {
      const d = (points[j][0] - mx) ** 2 + (points[j][1] - y) ** 2;
      if (d < bestD) [best, bestD] = [j, d];
    }
    if (best < 0) return list;
    changed++;
    const merged = new Map();
    for (const w of copy[best]) {
      const b = mirrorBone(w.bone);
      merged.set(b, (merged.get(b) ?? 0) + w.weight);
    }
    return tidy([...merged].map(([bone, weight]) => ({ bone, weight })));
  });
  return changed;
}
