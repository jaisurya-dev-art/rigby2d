// SPDX-License-Identifier: MIT OR Apache-2.0
// Mesh data edits that need no editor: turning a region into a mesh, the editable world-space form
// of a mesh and writing it back, binding to bones with automatic weights, and locked vertices.
// Shared by the editor's mesh tool and the MCP server (so it must stay importable under Node).

import { toAffine } from '../core/math.js';
import { autoWeights, barycentric, deformLayout, edgeRings, triangulateMesh, triangulateRings } from '../core/meshgeom.js';
import { Pose } from '../core/pose.js';

/** Every list holding attachments (default skin per slot, then named skins). */
function attachmentLists(doc) {
  const lists = doc.slots.map((s) => s.attachments);
  for (const skin of doc.skins) for (const e of skin.slots) lists.push(e.attachments);
  return lists;
}

export function replaceAttachment(doc, old, neu) {
  for (const list of attachmentLists(doc)) {
    const i = list.indexOf(old);
    if (i >= 0) list[i] = neu;
  }
}

const round = (v) => Math.round(v * 1e6) / 1e6;

/** The linear part of a world transform as a function of a vector, and its inverse. */
function linear(m) {
  const [ox, oy] = m.apply([0, 0]);
  const inv = m.inverse();
  const [ix, iy] = inv.apply([0, 0]);
  return {
    to: ([x, y]) => {
      const [px, py] = m.apply([x, y]);
      return [px - ox, py - oy];
    },
    from: ([x, y]) => {
      const [px, py] = inv.apply([x, y]);
      return [px - ix, py - iy];
    },
  };
}

/**
 * What one deform key does to each vertex, in setup-pose world space, for a mesh laid out as
 * `layout` ({ weights } or { bone }): a weighted vertex moves by the weighted sum of its offsets,
 * each turned by its own bone.
 */
function keyMoves(values, layout, frames) {
  const moves = [];
  let k = 0;
  if (layout.weights) {
    for (const vertex of layout.weights) {
      let x = 0;
      let y = 0;
      for (const w of vertex) {
        const [dx, dy] = frames(w.bone).to([values[k] ?? 0, values[k + 1] ?? 0]);
        x += dx * w.weight;
        y += dy * w.weight;
        k += 2;
      }
      moves.push([x, y]);
    }
  } else {
    const f = frames(layout.bone);
    for (let i = 0; i < layout.count; i++, k += 2) moves.push(f.to([values[k] ?? 0, values[k + 1] ?? 0]));
  }
  return moves;
}

/**
 * Rewrites the deform keys of `slot`'s attachment `name` from the old vertex layout `old` to the
 * mesh's new one (same vertices, different bones: weights edited, bound or unbound), so corrective
 * shapes survive a weight edit. A vertex that kept its bones keeps its offsets exactly; one that
 * gained or lost a bone gets offsets that move it just as far in the setup pose, each bone carrying
 * the same move in its own space. Returns how many timelines it rewrote.
 */
function remapDeformKeys(doc, slot, att, old, pose) {
  const neu = att.weights ? { weights: att.weights } : { bone: doc.slots[slot].bone, count: att.vertices.length / 2 };
  const cache = new Map();
  const frames = (bone) => {
    if (!cache.has(bone)) cache.set(bone, linear(pose.world[bone]));
    return cache.get(bone);
  };
  const same = (i) => old.weights && neu.weights && old.weights[i].length === neu.weights[i].length && old.weights[i].every((w, j) => w.bone === neu.weights[i][j].bone);
  const length = (layout) => (layout.weights ? layout.weights.reduce((n, v) => n + v.length * 2, 0) : layout.count * 2);
  const oldLength = length(old);
  // Where each vertex's offsets start in an old key.
  const starts = [];
  if (old.weights) old.weights.reduce((n, v) => (starts.push(n), n + v.length * 2), 0);
  let rewritten = 0;
  for (const anim of doc.animations) {
    for (const t of anim.deform) {
      if (t.slot !== slot || t.attachment !== att.name) continue;
      for (const key of t.keys) {
        const { offset = 0, vertices = [] } = key.value ?? {};
        const values = new Array(oldLength).fill(0);
        vertices.forEach((v, j) => {
          if (offset + j < oldLength) values[offset + j] = v;
        });
        const moves = keyMoves(values, old, frames);
        const out = [];
        if (neu.weights) {
          neu.weights.forEach((vertex, i) => {
            const start = starts[i] ?? 0;
            vertex.forEach((w, j) => {
              if (same(i)) out.push(values[start + 2 * j], values[start + 2 * j + 1]);
              else out.push(...frames(w.bone).from(moves[i]).map(round));
            });
          });
        } else {
          const f = frames(neu.bone);
          for (const m of moves) out.push(...f.from(m).map(round));
        }
        key.value = { offset: 0, vertices: out };
      }
      rewritten++;
    }
  }
  return rewritten;
}

/** Removes deform keys of an attachment (they no longer match its vertices). Returns how many. */
export function dropDeformKeys(doc, slot, name) {
  let removed = 0;
  for (const anim of doc.animations) {
    const before = anim.deform.length;
    anim.deform = anim.deform.filter((d) => !(d.slot === slot && d.attachment === name));
    removed += before - anim.deform.length;
  }
  return removed;
}

/** Replaces a region attachment with a 4-vertex mesh covering the same image. */
export function regionToMesh(doc, slot, att) {
  const m = toAffine(att.offset);
  const hw = att.width / 2;
  const hh = att.height / 2;
  const corners = [
    [-hw, hh],
    [hw, hh],
    [hw, -hh],
    [-hw, -hh],
  ].map((p) => m.apply(p));
  const mesh = {
    name: att.name,
    type: 'mesh',
    image: att.image,
    uvs: [0, 0, 1, 0, 1, 1, 0, 1],
    triangles: [0, 1, 2, 0, 2, 3],
    hull: 4,
    vertices: corners.flat(),
    width: att.width,
    height: att.height,
  };
  for (const key of ['color', 'sequence', 'sourceName', 'extra']) if (att[key] !== undefined) mesh[key] = att[key];
  replaceAttachment(doc, att, mesh);
  return mesh;
}

// ---- locked vertices and outline edges ---------------------------------------------------------

/** The key of a mesh in `doc.meshLocks`. */
export function lockKey(doc, slot, name) {
  return `${doc.slots[slot].name}/${name}`;
}

/** The locked vertex indices of a mesh (a new Set). */
export function meshLocks(doc, slot, name) {
  return new Set(doc.meshLocks[lockKey(doc, slot, name)] ?? []);
}

/** Stores the locked vertex indices of a mesh (an empty set removes the entry). */
export function setMeshLocks(doc, slot, name, locks) {
  const key = lockKey(doc, slot, name);
  const list = [...locks].filter((i) => Number.isInteger(i) && i >= 0).sort((a, b) => a - b);
  if (list.length) doc.meshLocks[key] = list;
  else delete doc.meshLocks[key];
}

/** Triangles for a mesh: its outlines from `edges` when it has holes or several shapes. */
export function triangulate(points, hull, edges) {
  const rings = edgeRings(edges, points.length);
  if (rings.length > 1) return triangulateRings(points, rings).triangles;
  return triangulateMesh(points, hull);
}

/** The mesh as editable world-space data: { points, uvs, weights (or null), hull, triangles, edges }. */
export function meshState(doc, slot, att) {
  const pose = new Pose(doc);
  const flat = pose.worldVertices(doc, slot, att);
  const points = [];
  for (let i = 0; i + 1 < flat.length; i += 2) points.push([flat[i], flat[i + 1]]);
  const uvs = [];
  for (let i = 0; i + 1 < att.uvs.length; i += 2) uvs.push([att.uvs[i], att.uvs[i + 1]]);
  const weights = att.weights ? att.weights.map((v) => v.map((w) => ({ bone: w.bone, weight: w.weight }))) : null;
  return { points, uvs, weights, hull: att.hull ?? points.length, triangles: att.triangles.slice(), edges: att.edges ? att.edges.slice() : null };
}

/** How far two setup positions may differ and still be the same place. */
const SAME = 1e-9;

/**
 * Where edited points belong in the bind of a mesh about to be written. What the editor shows can
 * include a corrective shape a slider constraint applies in the setup pose; that shape stays in its
 * deform keys and must not be written into the mesh as well. Returns a function: for vertex `i` of
 * `state`, { at (its world position without the corrective shape), move (how far the edit moved it),
 * from (its index in the old mesh, or -1 for a new vertex) }. Call it before changing the mesh.
 */
function bindPoints(doc, slot, att, state, pose) {
  const pairs = (flat) => Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]);
  const shown = pairs(pose.worldVertices(doc, slot, att));
  const bare = new Pose(doc);
  bare.deform.clear();
  const plain = pairs(bare.worldVertices(doc, slot, att));
  const uvs = att.uvs.slice();
  const triangles = att.triangles?.slice() ?? [];
  const near = (a, b) => Math.abs(a[0] - b[0]) < SAME && Math.abs(a[1] - b[1]) < SAME;
  const find = (i) => {
    if (shown.length === state.points.length) return i;
    const [u, v] = state.uvs[i];
    return shown.findIndex((q, k) => near(q, state.points[i]) && uvs[2 * k] === u && uvs[2 * k + 1] === v);
  };
  /** The corrective shape at a new point, blended from the old triangle it is in (or nearest to). */
  const shapeAt = (p) => {
    let best = null;
    for (let t = 0; t + 2 < triangles.length; t += 3) {
      const ids = triangles.slice(t, t + 3);
      const b = barycentric(p, ...ids.map((k) => shown[k]));
      if (!b) continue;
      const inside = Math.min(...b);
      if (!best || inside > best.inside) best = { inside, ids, b };
    }
    if (!best) return [0, 0];
    const part = best.b.map((x) => Math.max(0, x));
    const sum = part.reduce((n, x) => n + x, 0) || 1;
    return [0, 1].map((k) => best.ids.reduce((n, id, j) => n + ((shown[id][k] - plain[id][k]) * part[j]) / sum, 0));
  };
  return (i) => {
    const p = state.points[i];
    const from = find(i);
    if (from < 0) {
      const [x, y] = shapeAt(p);
      return { at: [p[0] - x, p[1] - y], move: [0, 0], from };
    }
    const move = near(p, shown[from]) ? [0, 0] : [p[0] - shown[from][0], p[1] - shown[from][1]];
    return { at: [plain[from][0] + move[0], plain[from][1] + move[1]], move, from };
  };
}

/**
 * Writes edited world-space data back into the mesh (re-triangulated). A vertex that wasn't moved
 * keeps its exact place on every bone it already had. Returns the number of
 * deform keys removed: only when the deform layout changed (see deformLayout), as when vertices
 * are added or removed or a vertex gains or loses a bone.
 */
export function writeMesh(doc, slot, att, state, { topology = true, painted = null } = {}) {
  const before = deformLayout(att);
  const old = att.weights
    ? { weights: att.weights.map((v) => v.map((w) => ({ bone: w.bone, weight: w.weight }))) }
    : { bone: doc.slots[slot].bone, count: (att.vertices?.length ?? 0) / 2 };
  const pose = new Pose(doc);
  const bound = bindPoints(doc, slot, att, state, pose);
  const binds = state.points.map((_, i) => bound(i));
  const oldWeights = att.weights;
  att.uvs = state.uvs.flat();
  att.hull = state.hull;
  if (topology) {
    // Meshes with holes or several shapes keep their outlines as edges; others drop edges, as
    // before (they described the old triangles).
    const keep = edgeRings(state.edges, state.points.length).length > 1;
    att.triangles = triangulate(state.points, state.hull, keep ? state.edges : null);
    if (keep) att.edges = state.edges.slice();
    else delete att.edges;
  }
  if (state.weights) {
    att.weights = binds.map(({ at, move, from }, i) => {
      if (painted && !painted.has(i)) return oldWeights[i]; // outside the brush: untouched
      return state.weights[i].map(({ bone, weight }) => {
        const had = from < 0 ? null : oldWeights?.[from]?.find((w) => w.bone === bone);
        if (had) {
          const [dx, dy] = move[0] || move[1] ? linear(pose.world[bone]).from(move) : [0, 0];
          return { bone, x: had.x + dx, y: had.y + dy, weight };
        }
        const [x, y] = pose.world[bone].inverse().apply(at);
        return { bone, x, y, weight };
      });
    });
    delete att.vertices;
  } else {
    const inv = pose.world[doc.slots[slot].bone].inverse();
    att.vertices = binds.flatMap(({ at }) => inv.apply(at));
    delete att.weights;
  }
  if (deformLayout(att) === before) return 0;
  // Same vertices, other bones: the keys are rewritten for the new bones. Vertices added or
  // removed: they can no longer be matched, so they go.
  const count = old.weights ? old.weights.length : old.count;
  if (count === state.points.length) {
    remapDeformKeys(doc, slot, att, old, pose);
    return 0;
  }
  return dropDeformKeys(doc, slot, att.name);
}

/** Binds the mesh to bones with automatic weights. */
export function bindMesh(doc, slot, att, bones) {
  const pose = new Pose(doc);
  const state = meshState(doc, slot, att);
  const segments = bones.map((bone) => ({
    bone,
    from: pose.world[bone].apply([0, 0]),
    to: pose.world[bone].apply([doc.bones[bone].length, 0]),
  }));
  state.weights = autoWeights(state.points, segments);
  return writeMesh(doc, slot, att, state, { topology: false });
}

/**
 * Runs a weight tool (weightops.js) on a bound mesh: `fn(state)` changes `state.weights` (and may
 * read `state.points` and `state.triangles`). Returns { removed (deform timelines dropped because a
 * vertex gained or lost a bone), result (what `fn` returned) }.
 */
export function editWeights(doc, slot, att, fn) {
  const state = meshState(doc, slot, att);
  if (!state.weights) return { removed: 0, result: null };
  const result = fn(state);
  const removed = writeMesh(doc, slot, att, state, { topology: false });
  return { removed, result };
}

/** Removes the weights: vertices follow the slot's bone again. */
export function unbindMesh(doc, slot, att) {
  const state = meshState(doc, slot, att);
  state.weights = null;
  return writeMesh(doc, slot, att, state, { topology: false });
}
