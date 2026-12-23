// SPDX-License-Identifier: MIT OR Apache-2.0
// Vertex welding: pairs of vertices on two different meshes that stay together. Both sides share the
// same bones, weights, place and corrective offsets, so they land on the same spot in every pose.
//
// Pairs live in `doc.welds` (work files only): { a, b }, each end { slot, attachment, skin, vertex }.
// The export holds ordinary weights and deform keys. Nothing hooks into the tools: `weldBase` records
// both sides, and `syncWelds`, called after any change, copies the side that changed to the other.

import { cloneCurve, bezierFor, curveEquals, LINEAR, STEPPED } from '../core/curve.js';
import { uvAt } from '../core/meshgeom.js';
import { sampleDeform } from '../core/pose.js';
import { meshState, writeMesh } from './meshdata.js';

const TIME = 5e-4;
/** Setup positions closer than this count as the same place. */
const TOUCH = 1e-6;

const clone = (x) => JSON.parse(JSON.stringify(x));

// ---- finding the ends ----------------------------------------------------------------------------

function listOf(doc, slot, skin) {
  if (skin === null) return doc.slots[slot]?.attachments ?? [];
  return doc.skins.find((s) => s.name === skin)?.slots.filter((e) => e.slot === slot).flatMap((e) => e.attachments) ?? [];
}

/** The skin holding an attachment object of `slot`: a name, or null for the default skin. */
export function skinHolding(doc, slot, att) {
  if (doc.slots[slot].attachments.includes(att)) return null;
  return doc.skins.find((s) => s.slots.some((e) => e.slot === slot && e.attachments.includes(att)))?.name ?? null;
}

/** { slot, att, skin } an end points at, or null. */
function resolve(doc, end) {
  const slot = doc.slotIndex(end.slot);
  if (slot === null || slot === undefined || slot < 0) return null;
  const skin = end.skin ?? null;
  const att = listOf(doc, slot, skin).find((x) => x.name === end.attachment);
  return att?.type === 'mesh' ? { slot, att, skin } : null;
}

const count = (att) => att.uvs.length / 2;
const valid = (side, vertex) => !!side?.att.weights && vertex >= 0 && vertex < side.att.weights.length;

/** Welds as groups, one per pair of meshes: { a, b, pairs: [[vertex on a, vertex on b], ...] }. */
function groups(doc) {
  const out = [];
  for (const w of doc.welds) {
    const a = resolve(doc, w.a);
    const b = resolve(doc, w.b);
    if (!valid(a, w.a.vertex) || !valid(b, w.b.vertex)) continue;
    const g = out.find((x) => (x.a.att === a.att && x.b.att === b.att) || (x.a.att === b.att && x.b.att === a.att));
    if (!g) out.push({ a, b, pairs: [[w.a.vertex, w.b.vertex]] });
    else g.pairs.push(g.a.att === a.att ? [w.a.vertex, w.b.vertex] : [w.b.vertex, w.a.vertex]);
  }
  return out;
}

/** The welds of a mesh: [{ index (in doc.welds), vertex, other: { slot, att, skin }, otherVertex }]. */
export function weldsOf(doc, slot, att) {
  const out = [];
  doc.welds.forEach((w, index) => {
    const a = resolve(doc, w.a);
    const b = resolve(doc, w.b);
    if (!a || !b) return;
    if (a.att === att && a.slot === slot) out.push({ index, vertex: w.a.vertex, other: b, otherVertex: w.b.vertex });
    else if (b.att === att && b.slot === slot) out.push({ index, vertex: w.b.vertex, other: a, otherVertex: w.a.vertex });
  });
  return out;
}

// ---- deform keys ---------------------------------------------------------------------------------

/** Where each vertex's offsets start in a deform key of a weighted mesh, and the total length. */
function layout(att) {
  const starts = [];
  let length = 0;
  for (const v of att.weights) {
    starts.push(length);
    length += v.length * 2;
  }
  return { starts, length };
}

const timelineOf = (anim, side) => anim.deform.find((d) => d.slot === side.slot && d.attachment === side.att.name && (d.skin ?? null) === side.skin);

/** All of a key's offsets, zeros included. */
function full(key, length) {
  const { offset = 0, vertices = [] } = key.value ?? {};
  const out = new Array(length).fill(0);
  vertices.forEach((v, j) => {
    if (offset + j < length) out[offset + j] = v;
  });
  return out;
}

/** The offsets of `vertices` (in order) at each key of a timeline: one flat array per key. */
function seam(side, tl, vertices) {
  const { starts, length } = layout(side.att);
  return tl.keys.map((key) => {
    const all = full(key, length);
    return vertices.flatMap((v) => all.slice(starts[v], starts[v] + side.att.weights[v].length * 2));
  });
}

const moves = (list) => list.some((offsets) => offsets.some((x) => x !== 0));

/** One side of a group as text; both sides of a weld in step give the same text. */
function signature(doc, side, vertices) {
  const keys = doc.animations.map((anim) => {
    const tl = timelineOf(anim, side);
    if (!tl) return null;
    const offsets = seam(side, tl, vertices);
    // A timeline that never moves the seam is free to have its own timing.
    return moves(offsets) ? tl.keys.map((k, i) => [k.time, cloneCurve(k.curve), offsets[i]]) : null;
  });
  return JSON.stringify([vertices.map((v) => side.att.weights[v]), keys]);
}

/** The two halves of a curve cut at `u` (0 to 1 of its time): together they ease like the whole. */
function splitCurve(curve, u) {
  if (curve === STEPPED) return [STEPPED, STEPPED];
  const b = bezierFor(curve);
  if (!b) return [LINEAR, LINEAR];
  const [x1, y1, x2, y2] = b;
  const cut = (p1, p2, s) => {
    const mix = (p, q) => p + (q - p) * s;
    const [ab, bc, cd] = [mix(0, p1), mix(p1, p2), mix(p2, 1)];
    const [abc, bcd] = [mix(ab, bc), mix(bc, cd)];
    return [ab, abc, mix(abc, bcd), bcd, cd];
  };
  let [lo, hi] = [0, 1];
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (cut(x1, x2, mid)[2] < u) lo = mid;
    else hi = mid;
  }
  const s = (lo + hi) / 2;
  const x = cut(x1, x2, s);
  const y = cut(y1, y2, s);
  const at = y[2];
  const left = Math.abs(at) < 1e-9 ? LINEAR : { bezier: [x[0] / u, y[0] / at, x[1] / u, y[1] / at] };
  const right = Math.abs(1 - at) < 1e-9 ? LINEAR : { bezier: [(x[3] - u) / (1 - u), (y[3] - at) / (1 - at), (x[4] - u) / (1 - u), (y[4] - at) / (1 - at)] };
  return [left, right];
}

/** Adds a key at `time` that changes nothing about how the timeline plays. */
function insertKey(keys, time, length) {
  if (keys.some((k) => Math.abs(k.time - time) < TIME)) return;
  const vertices = Array.from(sampleDeform(keys, time, length));
  const at = keys.findIndex((k) => k.time > time);
  let curve = LINEAR;
  if (at === 0) curve = STEPPED; // nothing moves before the first key
  else if (at > 0) {
    const [from, to] = [keys[at - 1], keys[at]];
    const [left, right] = splitCurve(from.curve ?? LINEAR, (time - from.time) / (to.time - from.time));
    from.curve = left;
    curve = right;
  }
  keys.splice(at < 0 ? keys.length : at, 0, { time, value: { offset: 0, vertices }, curve });
}

/** Two timelines have keys at the same times with the same easing. */
const inStep = (p, q) => p.keys.length === q.keys.length && p.keys.every((k, i) => Math.abs(k.time - q.keys[i].time) < TIME && curveEquals(cloneCurve(k.curve), cloneCurve(q.keys[i].curve)));

/**
 * Copies the seam's offsets from `src` to `dst` in every animation. Where the seam moves, both
 * timelines get the same key times and easing (a key eases all its vertices at once, so the seam can
 * only match when the timing does). `was` maps a source key to the key it was paired with before the
 * edit, so a retimed key takes its partner along; without it (a new weld) both keep all their keys.
 */
function copyKeys(doc, src, dst, pairs, was) {
  const S = layout(src.att);
  const D = layout(dst.att);
  const vs = pairs.map((p) => p[0]);
  const put = (all, offsets) => {
    let k = 0;
    for (const [, v] of pairs) for (let j = 0; j < dst.att.weights[v].length * 2; j++) all[D.starts[v] + j] = offsets[k++];
    return { offset: 0, vertices: all };
  };
  for (const anim of doc.animations) {
    const s = timelineOf(anim, src);
    let d = timelineOf(anim, dst);
    if (!s || !moves(seam(src, s, vs))) {
      // The source doesn't move the seam here: neither does the other side. Its other shapes stay.
      if (d) for (const key of d.keys) if (moves([full(key, D.length)])) key.value = put(full(key, D.length), new Array(D.length).fill(0));
      continue;
    }
    if (!d) anim.deform.push((d = { slot: dst.slot, attachment: dst.att.name, skin: dst.skin, keys: [] }));
    const paired = was?.get(anim);
    if (!paired) for (const key of d.keys) insertKey(s.keys, key.time, S.length);
    const offsets = seam(src, s, vs);
    const before = d.keys.map((k) => ({ ...k }));
    const free = new Set(d.keys);
    const known = s.keys.map((key) => {
      const mate = paired?.get(key);
      return mate && free.delete(mate) ? mate : null;
    });
    if (!paired) for (const key of s.keys) insertKey(d.keys, key.time, D.length);
    if (!paired) d.keys.forEach((k) => free.add(k));
    const next = s.keys.map((key, i) => {
      let mate = known[i] ?? [...free].find((k) => Math.abs(k.time - key.time) < TIME) ?? null;
      if (mate) free.delete(mate);
      else mate = { time: key.time, value: { offset: 0, vertices: Array.from(sampleDeform(before, key.time, D.length)) }, curve: LINEAR };
      mate.value = put(full(mate, D.length), offsets[i]);
      mate.time = key.time;
      mate.curve = cloneCurve(key.curve);
      return mate;
    });
    d.keys.splice(0, d.keys.length, ...next);
  }
}

// ---- copying a side ------------------------------------------------------------------------------

/** Gives `dst`'s welded vertices the place, bones and weights of `src`'s. Their image follows them. */
function copyBinding(doc, src, dst, pairs) {
  if (pairs.every(([i, j]) => JSON.stringify(src.att.weights[i]) === JSON.stringify(dst.att.weights[j]))) return;
  const from = meshState(doc, src.slot, src.att);
  const state = meshState(doc, dst.slot, dst.att);
  const old = { points: state.points.slice(), uvs: state.uvs.slice() };
  let moved = false;
  for (const [i, j] of pairs) {
    const p = from.points[i];
    if (Math.hypot(p[0] - old.points[j][0], p[1] - old.points[j][1]) > TOUCH) {
      state.points[j] = p.slice();
      state.uvs[j] = uvAt(p, old.points, old.uvs, state.triangles);
      moved = true;
    }
    state.weights[j] = from.weights[i].map((w) => ({ ...w }));
  }
  writeMesh(doc, dst.slot, dst.att, state, { topology: moved });
  for (const [i, j] of pairs) dst.att.weights[j] = clone(src.att.weights[i]);
}

/** A mesh that follows only its slot's bone, written as weights: nothing moves. */
function ensureWeights(doc, { slot, att }) {
  if (att.weights) return;
  const bone = doc.slots[slot].bone;
  att.weights = Array.from({ length: att.vertices.length / 2 }, (_, i) => [{ bone, x: att.vertices[2 * i], y: att.vertices[2 * i + 1], weight: 1 }]);
  delete att.vertices;
}

// ---- welding -------------------------------------------------------------------------------------

/** Meshes other than `att` that its vertices can be welded to: [{ slot, att, skin }]. */
export function weldTargets(doc, slot, att) {
  const out = [];
  doc.slots.forEach((s, i) => {
    const other = s.attachment ? doc.attachment(i, s.attachment) : null;
    if (other?.type === 'mesh' && other !== att) out.push({ slot: i, att: other, skin: skinHolding(doc, i, other) });
  });
  return out;
}

/**
 * The vertices of `target` nearest to `vertices` of a mesh in the setup pose, closest first and each
 * used once: [{ vertex, other, distance }]. Vertices that are welded already are left out.
 */
export function nearestPairs(doc, slot, att, target, vertices) {
  const from = meshState(doc, slot, att).points;
  const to = meshState(doc, target.slot, target.att).points;
  const taken = new Set(weldsOf(doc, slot, att).map((w) => w.vertex));
  const used = new Set(weldsOf(doc, target.slot, target.att).map((w) => w.vertex));
  const all = [];
  for (const vertex of vertices) {
    if (taken.has(vertex) || !from[vertex]) continue;
    to.forEach((p, other) => {
      if (!used.has(other)) all.push({ vertex, other, distance: Math.hypot(p[0] - from[vertex][0], p[1] - from[vertex][1]) });
    });
  }
  all.sort((x, y) => x.distance - y.distance);
  const out = [];
  for (const p of all) {
    if (taken.has(p.vertex) || used.has(p.other)) continue;
    taken.add(p.vertex);
    used.add(p.other);
    out.push(p);
  }
  return out.sort((x, y) => x.vertex - y.vertex);
}

/**
 * What welding would change on the other side: { moved, weights (pairs whose bones or weights
 * differ), shapes (pairs whose corrective offsets differ), timing (animations whose key times or
 * easing differ) }.
 */
export function weldPreview(doc, from, to, pairs) {
  const P = meshState(doc, from.slot, from.att).points;
  const Q = meshState(doc, to.slot, to.att).points;
  const share = (side, v) => JSON.stringify((side.att.weights?.[v] ?? [{ bone: doc.slots[side.slot].bone, weight: 1 }]).map((w) => [w.bone, Math.round(w.weight * 1e6)]).sort((x, y) => x[0] - y[0]));
  const out = { moved: 0, weights: 0, shapes: 0, timing: 0 };
  for (const [i, j] of pairs) {
    if (Math.hypot(P[i][0] - Q[j][0], P[i][1] - Q[j][1]) > 1e-3) out.moved++;
    if (share(from, i) !== share(to, j)) out.weights++;
  }
  const weighted = ({ slot, att }) => ({ slot, skin: skinHolding(doc, slot, att), att: att.weights ? att : { ...att, weights: Array.from({ length: count(att) }, () => [{}]) } });
  const [f, t] = [weighted(from), weighted(to)];
  const differ = new Set();
  for (const anim of doc.animations) {
    const s = timelineOf(anim, f);
    const d = timelineOf(anim, t);
    let active = false;
    for (const [i, j] of pairs) {
      const x = s ? seam(f, s, [i]) : [];
      const y = d ? seam(t, d, [j]) : [];
      if (!moves(x) && !moves(y)) continue;
      active = true;
      if (JSON.stringify(x) !== JSON.stringify(y)) differ.add(j);
    }
    if (active && s && d && !inStep(s, d)) out.timing++;
  }
  out.shapes = differ.size;
  return out;
}

/**
 * Welds vertex pairs [[vertex on `from`, vertex on `to`], ...] of two meshes ({ slot, att }). `from`
 * supplies the place, bones, weights and corrective offsets. Returns an error message, or null.
 */
export function weldVertices(doc, from, to, pairs) {
  if (from.att === to.att) return 'Choose two different meshes to weld';
  if (from.att.type !== 'mesh' || to.att.type !== 'mesh') return 'Only meshes can be welded';
  if (!pairs.length) return 'Select the vertices to weld first';
  const src = { slot: from.slot, att: from.att, skin: skinHolding(doc, from.slot, from.att) };
  const dst = { slot: to.slot, att: to.att, skin: skinHolding(doc, to.slot, to.att) };
  for (const [side, k] of [[src, 0], [dst, 1]]) {
    const vertices = pairs.map((p) => p[k]);
    if (vertices.some((v) => !Number.isInteger(v) || v < 0 || v >= count(side.att))) return 'That vertex does not exist';
    const taken = new Set(weldsOf(doc, side.slot, side.att).map((w) => w.vertex));
    if (new Set(vertices).size !== vertices.length || vertices.some((v) => taken.has(v))) return 'A vertex can be in one weld only';
  }
  ensureWeights(doc, src);
  ensureWeights(doc, dst);
  copyBinding(doc, src, dst, pairs);
  const end = (side, vertex) => ({ slot: doc.slots[side.slot].name, attachment: side.att.name, skin: side.skin, vertex });
  for (const [i, j] of pairs) doc.welds.push({ a: end(src, i), b: end(dst, j) });
  // Every pair between the two meshes shares the timing, those welded earlier too.
  const all = weldsOf(doc, src.slot, src.att).filter((w) => w.other.att === dst.att).map((w) => [w.vertex, w.otherVertex]);
  copyKeys(doc, src, dst, all, null);
  settle(doc, new Set([src.att, dst.att]));
  return null;
}

/** Removes welds by their index in `doc.welds`. Both meshes keep what they have. */
export function unweld(doc, indices) {
  const drop = new Set(indices);
  doc.welds = doc.welds.filter((_, i) => !drop.has(i));
}

// ---- keeping them together -----------------------------------------------------------------------

/** What `syncWelds` needs to tell which side of a weld an edit changed. Take it before the edit. */
export function weldBase(doc) {
  const refs = doc.welds.map((w) =>
    [w.a, w.b].map((end) => {
      const side = resolve(doc, end);
      return side && { slot: doc.slots[side.slot], att: side.att, skin: doc.skins.find((s) => s.name === side.skin) ?? null, count: count(side.att), uv: side.att.uvs.slice(2 * end.vertex, 2 * end.vertex + 2) };
    }),
  );
  const sides = new Map();
  for (const g of doc.welds.length ? groups(doc) : []) {
    const pairs = new Map();
    for (const anim of doc.animations) {
      const p = timelineOf(anim, g.a);
      const q = timelineOf(anim, g.b);
      if (p && q && inStep(p, q)) pairs.set(anim, p.keys.map((k, i) => [k, q.keys[i]]));
    }
    sides.set(g.a.att, (sides.get(g.a.att) ?? new Map()).set(g.b.att, { a: signature(doc, g.a, g.pairs.map((x) => x[0])), b: signature(doc, g.b, g.pairs.map((x) => x[1])), pairs }));
  }
  return { doc, welds: doc.welds.slice(), refs, sides };
}

/** Follows renamed slots, meshes and skins and shifted vertices, and drops welds whose vertex is gone. */
function follow(doc, base) {
  let lost = 0;
  doc.welds = doc.welds.filter((w) => {
    const ref = base.refs[base.welds.indexOf(w)];
    const ok = [w.a, w.b].every((end, k) => {
      const r = ref?.[k];
      if (r && doc.slots.includes(r.slot)) {
        end.slot = r.slot.name;
        if (r.skin && doc.skins.includes(r.skin)) end.skin = r.skin.name;
        if (listOf(doc, doc.slots.indexOf(r.slot), end.skin ?? null).includes(r.att)) end.attachment = r.att.name;
      }
      const side = resolve(doc, end);
      if (!side?.att.weights) return false;
      const { uvs } = side.att;
      const same = (v) => uvs[2 * v] === r?.uv[0] && uvs[2 * v + 1] === r?.uv[1];
      if (r && !same(end.vertex)) {
        // Vertices added, removed or made again: find ours by its place on the image.
        let at = -1;
        for (let v = 0; v < count(side.att) && at < 0; v++) if (same(v)) at = v;
        if (at >= 0) end.vertex = at;
        else if (r.count !== count(side.att)) return false;
      }
      return valid(side, end.vertex);
    });
    if (!ok) lost++;
    return ok;
  });
  return lost;
}

/** Copies from side to side until every weld is in step. `changed`: meshes whose version wins. */
function settle(doc, changed, base = null, prefer = null) {
  const written = new Set();
  for (let pass = 0; pass < 8; pass++) {
    let done = true;
    for (const g of groups(doc)) {
      const flip = g.pairs.map(([i, j]) => [j, i]);
      const A = signature(doc, g.a, g.pairs.map((p) => p[0]));
      const B = signature(doc, g.b, flip.map((p) => p[0]));
      if (A === B) continue;
      done = false;
      const forward = base?.sides.get(g.a.att)?.get(g.b.att);
      const backward = base?.sides.get(g.b.att)?.get(g.a.att);
      const was = forward ? { a: forward.a, b: forward.b } : backward ? { a: backward.b, b: backward.a } : { a: A, b: B };
      const [editedA, editedB] = [changed.has(g.a.att) || was.a !== A, changed.has(g.b.att) || was.b !== B];
      const fromB = editedA !== editedB ? editedB : prefer === g.b.att;
      const [src, dst, pairs] = fromB ? [g.b, g.a, flip] : [g.a, g.b, g.pairs];
      const known = forward ?? backward;
      const swap = (forward ? g.b.att : g.a.att) === src.att;
      const mates = known && new Map([...known.pairs].map(([anim, list]) => [anim, new Map(list.map(([k, q]) => (swap ? [q, k] : [k, q])))]));
      copyBinding(doc, src, dst, pairs);
      copyKeys(doc, src, dst, pairs, mates);
      changed.add(dst.att);
      written.add(dst.att);
    }
    if (done) break;
  }
  return written;
}

/**
 * Brings every weld back in step after an edit. `base` is a `weldBase` taken before it; `prefer` is
 * the mesh being edited, which wins if both sides changed. Returns { written (meshes updated to
 * match), lost (welds dropped because their vertex, mesh or weights are gone) }.
 */
export function syncWelds(doc, base, prefer = null) {
  if (!doc.welds.length || base?.doc !== doc) return { written: new Set(), lost: 0 };
  const lost = follow(doc, base);
  return { written: settle(doc, new Set(), base, prefer), lost };
}

// ---- the pairs being set up ----------------------------------------------------------------------

/** Vertices of the edited mesh the welding form handles at once. */
const MOST = 200;

/**
 * The pairs the mesh panel is about to weld for `edit` (app.meshEdit: `selection`, `weldTo` the chosen
 * mesh, `weldPartner` a counterpart picked by hand): { target, targets, pairs }. Without a chosen mesh
 * it takes the one whose vertices are nearest.
 */
export function weldPlan(doc, edit, att) {
  const targets = weldTargets(doc, edit.slot, att);
  const welded = new Set(weldsOf(doc, edit.slot, att).map((w) => w.vertex));
  const vertices = [...(edit.selection ?? [])].filter((v) => !welded.has(v)).slice(0, MOST);
  const named = (x) => x.slot === edit.weldTo?.slot && x.att.name === edit.weldTo?.name;
  let target = targets.find(named) ?? null;
  if (!target && vertices.length) {
    const reach = (x) => {
      const pairs = nearestPairs(doc, edit.slot, att, x, vertices.slice(0, 20));
      return pairs.length ? pairs.reduce((s, p) => s + p.distance, 0) / pairs.length : Infinity;
    };
    target = targets.map((x) => [reach(x), x]).sort((x, y) => x[0] - y[0])[0]?.[1] ?? null;
  }
  let pairs = target ? nearestPairs(doc, edit.slot, att, target, vertices) : [];
  const picked = edit.weldPartner;
  if (target && picked && named(target) && vertices.length === 1 && vertices[0] === picked.vertex && !weldsOf(doc, target.slot, target.att).some((w) => w.vertex === picked.other)) {
    const [p, q] = [meshState(doc, edit.slot, att).points[picked.vertex], meshState(doc, target.slot, target.att).points[picked.other]];
    if (p && q) pairs = [{ ...picked, distance: Math.hypot(p[0] - q[0], p[1] - q[1]) }];
  }
  return { target, targets, pairs };
}
