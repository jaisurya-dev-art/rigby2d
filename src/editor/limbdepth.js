// SPDX-License-Identifier: MIT OR Apache-2.0
// Limb depth: an arm or a leg swings toward or away from the camera, from whatever pose it is in.
// One control per limb: its x swings the forearm or shin around the elbow or knee, its y swings the
// upper arm or thigh around the shoulder or hip. A swing shortens that bone's pictures along the bone
// (and widens its near end: perspective) and brings the next bone in to the shortened joint, which
// keeps its own direction and length: raise a thigh to the side, swing it at the camera, and the
// knee comes up in front of the hip with the shin hanging below it. Elbow and knee pieces and cuffs
// (a sleeve or trouser opening) keep their shape; a cuff opens up as the limb points at the camera.
// Copies of parts drawn above, shown or hidden, put the near part in front. Nothing is drawn for the
// artist: every picture is theirs.
//
// Everything is in each bone's own space (mesh keys, and translate keys in the parent's), so it
// holds in any pose and plays in every runtime: two animations sampled from fully away (time 0)
// through flat (0.5) to fully toward (1), each played by an additive slider constraint from the
// control's x or y. With `drag`, the forearm or shin follows a hand or foot handle instead: it aims
// at the handle (IK), and the closer the handle comes to the elbow or knee, the more the limb swings
// toward the camera, the hand or foot landing right on the handle (a reach bone squeezed by a
// compressing IK gives the slider how close it is). Draw order keys are not used (a slider's draw order would replace the
// animation's own); the copies and alpha keys do the layering instead. No DOM: tested under Node.

import { Animation, setKey } from '../core/animation.js';
import { STEPPED } from '../core/curve.js';
import { addConstraint, addIk, listConstraints, removeConstraint, uniqueConstraintName } from '../core/constraintdata.js';
import { invalidateConstraints } from '../core/constraints.js';
import { transform } from '../core/math.js';
import { makeBone, makeSlot, uniqueName } from '../core/model.js';
import { Pose } from '../core/pose.js';
import { branch, regionToGrid, replaceAttachment, shown } from './turn.js';

/** Keys of each depth animation, from fully away to fully toward (odd, so flat is one). */
export const LIMB_SAMPLES = 21;
/**
 * Defaults: the largest swing out of the picture (degrees), how much wider the near end gets
 * (perspective), how much the hand or foot grows toward the camera, how much darker the far side
 * gets (0 off), and the control's travel for a full swing.
 */
export const LIMB_DEFAULTS = { angle: 80, perspective: 0.3, endScale: 0.12, shade: 0, reach: 60 };
/** Past this share of a full swing, the lower limb is behind the upper one (or in front). */
const LAYER_SWITCH = 0.12;
/**
 * How much of the limb's foreshortening the hand or foot takes along the limb: drawn from the side it
 * would vanish, so it keeps some length and grows over the end of the sleeve, as animators draw it.
 */
const HAND_FORESHORTEN = 0.25;
/** Past this share of a full swing toward the camera, the limb is in front of the body. */
const FRONT_SWITCH = 0.3;
/**
 * Alpha keys on `keys` that switch from `from` to `to` at `at`, at once: a layer switch, as in
 * Moho. A fade would show two pictures that trade places both see-through, and near the flat pose
 * a short stretch of the slider is a long stretch of the drag.
 */
function switchKeys(keys, at, from, to) {
  if (!keys.length) setKey(keys, 0, from, STEPPED);
  setKey(keys, at, to, STEPPED);
}
/** Roles of a limb's parts: the upper and lower limb, the hand or foot, an elbow or knee piece and a cuff. */
export const ROLES = ['upper', 'lower', 'end', 'joint', 'cuff', 'wrist'];

const pictured = (att) => att && (att.type === 'region' || att.type === 'mesh');
const LEG = /thigh|leg|knee|shin|calf|foot|hip|ankle|toe/i;
const JOINT = /elbow|knee|joint/i;
const CUFF = /cuff|opening|hole|sleeve_?end|hem/i;
const WRIST = /wrist|ankle|exposed|inner_?(arm|leg|limb)|bare_?(arm|leg)/i;
/** Clothing, by name: a forearm or shin drawn as a sleeve or trouser leg shows its opening. */
const CLOTHING = /sleeve|cuff|trouser|pant|jean|legging|shorts|skirt|coat|jacket|shirt|hoodie|sweater|robe|dress|sock|glove|boot|cloth/i;
/** How dark the inside of a sleeve or trouser leg is (a share of its own colors). */
const INSIDE_DARK = 0.22;

/** The first child bone of `bone` (the one with the most below it when there are several), or -1. */
function mainChild(doc, bone) {
  let best = -1;
  let size = -1;
  doc.bones.forEach((b, i) => {
    if (b.parent !== bone) return;
    const n = branch(doc, i).size + (b.length > 0 ? 1 : 0);
    if (n > size) {
      best = i;
      size = n;
    }
  });
  return best;
}

/** The bone a weighted mesh leans on most, among `candidates` (bone indices), or among all. */
function heaviest(att, candidates = null) {
  const total = new Map();
  for (const v of att.weights ?? []) for (const w of v) if (!candidates || candidates.has(w.bone)) total.set(w.bone, (total.get(w.bone) ?? 0) + w.weight);
  let best = null;
  for (const [bone, sum] of total) if (best === null || sum > total.get(best)) best = bone;
  return best;
}

/** The limb of `bone` (by name), or null. Any of its three bones finds it. */
export function limbOf(doc, bone) {
  const name = doc.bones[bone]?.name;
  return doc.limbs.find((l) => l.upper === name || l.lower === name || l.end === name) ?? null;
}

/**
 * The bones of the limb that starts at `upper` (its main child is the lower limb, and that one's
 * main child the hand or foot), or null when `upper` has no child bone.
 */
export function limbBones(doc, upper) {
  const lower = mainChild(doc, upper);
  if (lower < 0) return null;
  const end = mainChild(doc, lower);
  return { upper, lower, end: end >= 0 ? end : null };
}

/** The role of the part in `slot` for a limb of `bones`, or null when it is not part of the limb. */
function roleOf(doc, slot, bones, belowEnd) {
  const att = shown(doc, slot);
  if (!pictured(att)) return null;
  const s = doc.slots[slot];
  const own = new Set([bones.upper, bones.lower, ...belowEnd]);
  let bone = s.bone;
  if (att.weights) {
    // A mesh bound to the limb is part of it when a limb bone moves it most (a body weighted a
    // little to the thighs or arms, so it bends with them, is not).
    if (!own.has(heaviest(att))) return null;
    bone = heaviest(att, own);
  }
  if (!own.has(bone)) return null;
  const name = `${s.name} ${att.name}`;
  if (CUFF.test(name)) return 'cuff';
  if (JOINT.test(name)) return 'joint';
  if (WRIST.test(name)) return 'wrist';
  if (belowEnd.has(bone)) return 'end';
  return bone === bones.upper ? 'upper' : 'lower';
}

/**
 * A new limb for the arm or leg starting at bone `upper`: { name, kind, upper, lower, end, parts:
 * [{ slot, attachment, role }], ...LIMB_DEFAULTS } (names, so it survives reordering). Parts are
 * found from the bones they are on, and named elbow / knee or cuff parts get those roles. Null when
 * the bone has no lower limb or no pictures.
 */
export function planLimb(doc, upper) {
  const bones = limbBones(doc, upper);
  if (!bones) return null;
  const belowEnd = bones.end !== null ? branch(doc, bones.end) : new Set();
  const parts = [];
  doc.slots.forEach((s, i) => {
    const role = roleOf(doc, i, bones, belowEnd);
    if (role) parts.push({ slot: s.name, attachment: s.attachment, role });
  });
  if (!parts.some((p) => p.role !== 'end')) return null;
  const names = [bones.upper, bones.lower, bones.end].filter((b) => b !== null).map((b) => doc.bones[b].name);
  // See into the sleeve or trouser leg: when it is one (a cuff or a wrist piece drawn under it, or
  // named so). A bare forearm or shin has no opening (the hand or foot closes it).
  const opening = parts.some((p) => p.role === 'cuff' || p.role === 'wrist' || (p.role === 'lower' && CLOTHING.test(`${p.slot} ${p.attachment}`)));
  return {
    name: `${doc.bones[upper].name}-depth`,
    kind: names.some((n) => LEG.test(n)) ? 'leg' : 'arm',
    upper: names[0],
    lower: names[1],
    end: names[2] ?? null,
    ...LIMB_DEFAULTS,
    opening,
    parts,
  };
}

/** The skin that holds `att` in `slot`: null for the slot's own (default) list, else the skin's name. */
function skinOf(doc, slot, att) {
  if (doc.slots[slot].attachments.includes(att)) return null;
  for (const skin of doc.skins) if (skin.slots.some((e) => e.slot === slot && e.attachments.includes(att))) return skin.name;
  return null;
}

/** A deep copy of an attachment (plain data). */
const copyOf = (att) => JSON.parse(JSON.stringify(att));
const round = (v) => Math.round(v * 1000) / 1000;

/**
 * Takes a limb's skeleton data out: its animations, sliders, copies and reach bone, and its control
 * and hand handle unless `keepControl` (a rebuild keeps them, with any keys animators gave them). The meshes stay, and so does
 * the draw order it set.
 */
export function clearLimb(doc, limb, keepControl = false) {
  for (const name of [limb.constraint, limb.upperConstraint, limb.aimIk, limb.reachIk, limb.endTurn]) if (name && listConstraints(doc).some((c) => c.name === name)) removeConstraint(doc, name);
  const reach = doc.bones.findIndex((b) => b.name === limb.reachBone);
  if (reach > 0) doc.removeBone(reach);
  const handle = doc.bones.findIndex((b) => b.name === limb.handle);
  if (handle > 0 && !keepControl) doc.removeBone(handle);
  for (const name of [limb.animation, limb.upperAnimation]) {
    const i = doc.animations.findIndex((a) => a.name === name);
    if (i >= 0) doc.animations.splice(i, 1);
  }
  for (const name of [...(limb.copies ?? [])].reverse()) {
    const i = doc.slots.findIndex((s) => s.name === name);
    if (i >= 0) doc.removeSlot(i);
  }
  const control = doc.bones.findIndex((b) => b.name === limb.control);
  if (control > 0 && !keepControl) doc.removeBone(control);
  invalidateConstraints(doc);
}

/**
 * How a swing of `t` (-1 fully away .. 1 fully toward) moves a point (u, v) in the swinging bone's
 * own space: along the bone it comes closer to the joint, across it it spreads at the near end
 * (perspective, over `span`). Points behind the joint stay.
 */
function swing(limb, span, t, radius = 0) {
  void radius;
  const phi = (t * limb.angle * Math.PI) / 180;
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  const far = 1 + limb.perspective * s;
  // Like a tube seen at an angle: the round end around the near joint (drawn behind it) keeps its
  // shape and outline, the tube from the joint on shortens by the cosine (its square end folds flat
  // into the far joint, where the opening shows), and what reaches past the far joint (a cuff, a
  // hand) comes along, a little bigger (perspective).
  const joint = span * c;
  return (u, v) => {
    if (u <= 0) return [u, v];
    if (u <= span) return [u * c, v * (1 + (far - 1) * (u / span))];
    return [joint + (u - span) * far, v * far];
  };
}

/**
 * The swing (-1 fully away .. 1 fully toward, a share of the angle) at slider time `time` (0 .. 1,
 * flat at 0.5), spaced so the far joint comes in evenly: the hand or foot moves as far for each step
 * of the control, and lands right on a dragged handle.
 */
function swingAt(limb, span, radius, time) {
  const u = time * 2 - 1;
  if (!u) return 0;
  const reach = (t) => swing(limb, span, t, radius)(span, 0)[0];
  const want = span - Math.abs(u) * (span - reach(1));
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (reach(mid) > want) lo = mid;
    else hi = mid;
  }
  return Math.sign(u) * (lo + hi) / 2;
}

/** Rings (shares of the radius, outer first) and points round each ring of a disc mesh. */
const DISC_RINGS = [1, 0.93, 0.86, 0.7, 0.45, 0.2];
const DISC_POINTS = 40;
/** How wide the opening is (a share of the limb's width): a little wider, to take in its corners. */
const RING = 1.1;
/** How big the wrist or ankle is inside the opening (a share of the opening). */
const WRIST_IN = 0.62;

/** Extent of a mesh's points along (u) and across (v) its bone. */
function extent(att) {
  const vs = att.vertices;
  const e = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity };
  for (let i = 0; i < vs.length; i += 2) {
    e.u0 = Math.min(e.u0, vs[i]);
    e.u1 = Math.max(e.u1, vs[i]);
    e.v0 = Math.min(e.v0, vs[i + 1]);
    e.v1 = Math.max(e.v1, vs[i + 1]);
  }
  e.vm = (e.v0 + e.v1) / 2;
  return e;
}

/** Texture coordinates at a point of an unweighted mesh (its picture is an affine map of it). */
function uvAt(att) {
  const vs = att.vertices;
  const uv = att.uvs;
  const n = vs.length / 2;
  const far = (from, score) => {
    let best = from;
    let most = -1;
    for (let k = 0; k < n; k++) if (score(k) > most) [best, most] = [k, score(k)];
    return best;
  };
  const a = 0;
  const b = far(a, (k) => (vs[2 * k] - vs[0]) ** 2 + (vs[2 * k + 1] - vs[1]) ** 2);
  const c = far(a, (k) => Math.abs((vs[2 * b] - vs[0]) * (vs[2 * k + 1] - vs[1]) - (vs[2 * b + 1] - vs[1]) * (vs[2 * k] - vs[0])));
  const [x1, y1, x2, y2] = [vs[2 * b] - vs[0], vs[2 * b + 1] - vs[1], vs[2 * c] - vs[0], vs[2 * c + 1] - vs[1]];
  const det = x1 * y2 - x2 * y1 || 1e-9;
  return (x, y) => {
    const dx = x - vs[0];
    const dy = y - vs[1];
    const p = (dx * y2 - x2 * dy) / det;
    const q = (x1 * dy - dx * y1) / det;
    return [0, 1].map((o) => uv[o] + p * (uv[2 * b + o] - uv[o]) + q * (uv[2 * c + o] - uv[o]));
  };
}

/**
 * A disc mesh made from a band of the picture `att`: from its middle out across it to `edge` (a
 * share of its half width), the same all the way round. From a sleeve, its outline becomes an even
 * rim round the disc and its fill the inside; from a wrist kept inside its outline, plain skin. Its
 * points lie on a circle of radius `radius` round (`cu`, `cv`), outer ring first.
 */
function discMesh(att, edge, cu, cv, radius) {
  const e = extent(att);
  const at = uvAt(att);
  const u = (e.u0 + e.u1) / 2;
  const half = (e.v1 - e.v0) / 2;
  const vertices = [];
  const uvs = [];
  for (const rho of DISC_RINGS) {
    const [tu, tv] = at(u, e.vm + rho * edge * half);
    for (let k = 0; k < DISC_POINTS; k++) {
      const a = (k / DISC_POINTS) * 2 * Math.PI;
      vertices.push(round(cu + Math.cos(a) * rho * radius), round(cv + Math.sin(a) * rho * radius));
      uvs.push(tu, tv);
    }
  }
  const [mu, mv] = at(u, e.vm);
  vertices.push(cu, cv);
  uvs.push(mu, mv);
  const triangles = [];
  const centre = DISC_RINGS.length * DISC_POINTS;
  for (let r = 0; r < DISC_RINGS.length; r++) {
    for (let k = 0; k < DISC_POINTS; k++) {
      const a = r * DISC_POINTS + k;
      const b = r * DISC_POINTS + ((k + 1) % DISC_POINTS);
      if (r === DISC_RINGS.length - 1) triangles.push(a, b, centre);
      else triangles.push(a, b, b + DISC_POINTS, a, b + DISC_POINTS, a + DISC_POINTS);
    }
  }
  const mesh = { ...att, uvs, triangles, hull: DISC_POINTS, vertices, edges: undefined };
  delete mesh.edges;
  return mesh;
}

/**
 * Deform deltas that put a disc mesh (see discMesh) on the end of the lower limb seen at a swing
 * of sine `s` toward the camera: centred on the end, `size` times as wide as the limb there and
 * `s` times as deep (a circle seen at an angle).
 */
function discDeltas(disc, ring, map, s, size) {
  const [eu, ev] = map(ring.u1, ring.vm);
  const r = ((map(ring.u1, ring.v1)[1] - map(ring.u1, ring.v0)[1]) / 2) * size;
  const out = [];
  const vs = disc.vertices;
  let n = 0;
  for (const rho of DISC_RINGS) {
    for (let k = 0; k < DISC_POINTS; k++, n += 2) {
      const a = (k / DISC_POINTS) * 2 * Math.PI;
      out.push(round(eu + Math.cos(a) * rho * r * s - vs[n]), round(ev + Math.sin(a) * rho * r - vs[n + 1]));
    }
  }
  out.push(round(eu - vs[n]), round(ev - vs[n + 1]));
  return out;
}

/**
 * Deform deltas for `att` (a mesh) when bone `bone` swings by `map`: its vertices in that bone's
 * space move; vertices (or weights) on other bones stay. A `rigid` part keeps its shape, moving with
 * its middle and growing by `grow`, and `open` scales it along the bone (a sleeve's opening, flat
 * when seen from the side). Null when nothing of it is on the bone.
 */
function swingDeltas(att, slotBone, bone, map, rigid, grow, open = 1) {
  const own = [];
  if (att.weights) for (const v of att.weights) for (const w of v) own.push(w.bone === bone ? [w.x, w.y] : null);
  else if (slotBone === bone) for (let i = 0; i < att.vertices.length; i += 2) own.push([att.vertices[i], att.vertices[i + 1]]);
  else return null;
  const on = own.filter(Boolean);
  if (!on.length) return null;
  let move = ([u, v]) => map(u, v);
  if (rigid) {
    const mu = on.reduce((n, p) => n + p[0], 0) / on.length;
    const mv = on.reduce((n, p) => n + p[1], 0) / on.length;
    const [cu, cv] = map(mu, mv);
    move = ([u, v]) => [cu + (u - mu) * grow * open, cv + (v - mv) * grow];
  }
  const out = [];
  for (const p of own) {
    if (!p) out.push(0, 0);
    else {
      const [u, v] = move(p);
      out.push(round(u - p[0]), round(v - p[1]));
    }
  }
  return out;
}

/**
 * Builds (or rebuilds) `limb` in `doc` and stores it in `doc.limbs`. Returns it. Regions become grid
 * meshes; the lower limb's parts are drawn above the upper limb's, with copies on top for the swings
 * that bring a part in front; then a control bone at the elbow or knee, and the two depth animations
 * with their sliders.
 */
export function buildLimb(doc, limb) {
  const existing = doc.limbs.findIndex((x) => x.name === limb.name);
  let kept = null;
  let keptHandle = null;
  if (existing >= 0) {
    kept = doc.limbs[existing].control;
    keptHandle = limb.drag ? doc.limbs[existing].handle : null;
    const old = doc.limbs[existing];
    clearLimb(doc, old, true);
    // Drag turned off: its handle goes too.
    const handle = limb.drag ? -1 : doc.bones.findIndex((x) => x.name === old.handle);
    if (handle > 0) doc.removeBone(handle);
    doc.limbs.splice(existing, 1);
  }
  const upper = doc.boneIndex(limb.upper);
  const lower = doc.boneIndex(limb.lower);
  if (upper === null || upper < 0) throw new Error(`no bone '${limb.upper}'`);
  if (lower === null || lower < 0) throw new Error(`no bone '${limb.lower}'`);
  const endIndex = limb.end ? doc.boneIndex(limb.end) : null;
  const end = endIndex !== null && endIndex >= 0 ? endIndex : null;

  // The parts still there, regions made into grid meshes so they can bend (not the hand or foot:
  // its bone moves and scales instead).
  const slotOf = (name) => doc.slots.findIndex((s) => s.name === name);
  const parts = [];
  for (const part of limb.parts) {
    const slot = slotOf(part.slot);
    if (slot < 0) continue;
    let att = doc.attachment(slot, part.attachment);
    if (!pictured(att)) continue;
    if (att.type === 'region' && part.role !== 'end') {
      const mesh = regionToGrid(att, Math.min(10, Math.max(3, Math.round(Math.max(att.width, att.height) / 20))));
      replaceAttachment(doc, att, mesh);
      att = mesh;
    }
    parts.push({ ...part });
  }
  const top = (list) => Math.max(-1, ...list.map((p) => slotOf(p.slot)));
  const byOrder = (list) => [...list].sort((a, b) => slotOf(a.slot) - slotOf(b.slot));
  const upperParts = parts.filter((p) => p.role === 'upper');
  const lowerParts = parts.filter((p) => p.role !== 'upper');
  const ownLower = parts.filter((p) => p.role === 'lower');
  const endParts = parts.filter((p) => p.role === 'end');

  // Layering. Was the upper limb drawn over the lower one (only the lower limb itself counts: a hand,
  // a cuff or an elbow piece is often drawn on top whichever way the limb is drawn)? Then the lower
  // limb's parts go right above the upper limb's, so copies of the upper parts can sit above both.
  // (A rebuild keeps what the first build found: it has already moved the parts.)
  const upperOnTop = limb.upperOnTop ?? (upperParts.length > 0 && top(upperParts) > top(ownLower.length ? ownLower : lowerParts));
  const lowerOnTop = limb.lowerOnTop ?? (ownLower.length > 0 && endParts.length > 0 && top(ownLower) > top(endParts));
  if (upperParts.length && lowerParts.length) {
    // Each goes right above the upper limb, the topmost first, so they keep their own order (a
    // shoe stays over the shin it covers).
    const moving = lowerParts.map((p) => slotOf(p.slot)).filter((i) => i < top(upperParts)).sort((a, b) => b - a);
    for (const i of moving.map((k) => doc.slots[k].name)) doc.moveSlot(slotOf(i), top(upperParts));
  }
  // Copies, so parts change places without draw order keys: a copy drawn above shows while its part
  // should be in front. Same bone, same pictures (in every skin). `by` is the swing that shows it,
  // `toward` whether it shows swinging toward the camera (else away), `rest` whether it shows at rest.
  const copies = [];
  const copySlot = (part, by, toward, rest) => {
    const from = slotOf(part.slot);
    const at = Math.max(top(parts), ...copies.map((c) => slotOf(c.name)));
    const original = doc.slots[from];
    const name = doc.uniqueSlotName(`${original.name}-over`);
    const copy = makeSlot(name, original.bone, null);
    copy.attachments = original.attachments.map(copyOf);
    copy.attachment = original.attachment;
    copy.color = [...original.color.slice(0, 3), rest ? original.color[3] : 0];
    copy.dark = original.dark ? [...original.dark] : null;
    copy.blend = original.blend;
    doc.slots.push(copy);
    const index = doc.slots.length - 1;
    for (const skin of doc.skins) {
      const entry = skin.slots.find((e) => e.slot === from);
      if (entry) skin.slots.push({ ...entry, slot: index, attachments: entry.attachments.map(copyOf) });
    }
    doc.moveSlot(index, at + 1);
    copies.push({ name, of: part.slot, role: part.role, alpha: part.alpha ?? original.color[3], by, toward, rest });
  };
  // The hand or foot goes behind the end of the lower limb when the lower limb swings away.
  if (endParts.length && ownLower.length) for (const part of byOrder(ownLower)) copySlot(part, 'lower', false, lowerOnTop);
  if (upperParts.length && lowerParts.length) {
    // The lower limb goes behind the upper one when it swings away...
    for (const part of byOrder(upperParts)) copySlot(part, 'lower', false, upperOnTop);
    // ...and comes behind it when the upper limb swings toward the camera (a knee raised at the
    // camera covers the top of the shin).
    if (!upperOnTop) for (const part of byOrder(upperParts)) copySlot(part, 'upper', true, false);
  }
  // An elbow or knee piece drawn over the limb stays over it, covering the seam, above the copies
  // that change places at rest.
  const restTop = Math.max(-1, ...copies.map((c) => slotOf(c.name)));
  for (const part of byOrder(parts.filter((p) => p.role === 'joint' && slotOf(p.slot) > top(upperParts) && slotOf(p.slot) < restTop))) {
    doc.moveSlot(slotOf(part.slot), Math.max(-1, ...copies.map((c) => slotOf(c.name))));
  }
  // Pointing at the camera you see into the sleeve or trouser leg: a darkened copy of the lower limb,
  // made into the opening at its end (see discMesh). Then the wrist or ankle (an arm or leg
  // piece drawn under the sleeve) comes out of it, then the hand or foot in front of all that.
  const insides = [];
  for (const part of limb.opening === false ? [] : byOrder(ownLower)) {
    const slot = doc.slots[slotOf(part.slot)];
    const att = doc.attachment(slotOf(part.slot), part.attachment);
    if (slot.bone !== lower || att?.type !== 'mesh' || att.weights) continue;
    copySlot(part, 'lower', true, false);
    const c = copies[copies.length - 1];
    // Behind the sleeve: the sleeve's end covers the far half of the opening.
    doc.moveSlot(slotOf(c.name), slotOf(part.slot));
    c.role = 'inside';
    c.out = true;
    const made = doc.slots[slotOf(c.name)];
    made.color = [...made.color.slice(0, 3).map((v) => Math.round(v * INSIDE_DARK * 1e4) / 1e4), 0];
    insides.push({ slot: c.name, attachment: part.attachment, role: 'inside', alpha: c.alpha, of: part.slot });
  }
  const wristParts = parts.filter((p) => p.role === 'wrist');
  for (const part of byOrder(wristParts)) {
    copySlot(part, 'lower', true, false);
    copies[copies.length - 1].out = 'late';
  }
  // Pointing at the camera, the hand or foot comes out in front of the end of the sleeve (its cuff
  // and opening included) instead of tucking into it.
  for (const part of byOrder(endParts)) {
    copySlot(part, 'lower', true, false);
    copies[copies.length - 1].out = true;
  }
  // In front of the body: pointing at the camera, the limb comes in front of everything else but
  // the part it hangs from. Copies high in the draw order, the whole limb's for the upper swing,
  // then the lower limb's and the hand or foot's for the lower one. (A cuff only in the set of the
  // swing that shows it.)
  if (limb.front !== false) {
    const onTop = (part, by) => {
      const before = copies.length;
      copySlot(part, by, true, false);
      const c = copies[before];
      c.front = true;
      // Right under the body part the limb hangs from (the hips for a leg, when drawn over it), so
      // the joint's own end stays tucked under it; else on top of everything.
      const anchor = doc.slots.findIndex((x, i) => i > top(parts) && x.bone === doc.bones[upper].parent && !copies.some((k) => k.name === x.name));
      doc.moveSlot(slotOf(c.name), anchor >= 0 ? anchor : doc.slots.length - 1);
    };
    const cuffSwing = (p) => (doc.slots[slotOf(p.slot)].bone === upper ? 'upper' : 'lower');
    // The upper limb over the lower one, and an elbow or knee piece over both (as at rest: it covers
    // the end of the upper limb, which comes at the camera).
    const order = (list) => [...byOrder(list.filter((p) => p.role !== 'upper' && p.role !== 'joint')), ...byOrder(list.filter((p) => p.role === 'upper')), ...byOrder(list.filter((p) => p.role === 'joint'))];
    for (const part of order(parts)) if (part.role !== 'cuff' || cuffSwing(part) === 'upper') onTop(part, 'upper');
    // Then the inside of the sleeve, the wrist and the hand or foot last, in front of its sleeve.
    const lowerSet = byOrder(parts.filter((p) => p.role !== 'upper' && p.role !== 'end' && p.role !== 'wrist'));
    for (const part of [...insides, ...lowerSet, ...byOrder(wristParts), ...byOrder(endParts)]) if (part.role !== 'cuff' || cuffSwing(part) === 'lower') onTop(part, 'lower');
  }

  const pose = new Pose(doc);
  const lowerBone = doc.bones[lower];
  const upperBone = doc.bones[upper];
  // How far along each swinging bone its pictures reach, for the perspective.
  const lowerSpan = Math.max(1, end !== null ? Math.hypot(doc.bones[end].setup.x, doc.bones[end].setup.y) : lowerBone.length);
  const upperSpan = Math.max(1, Math.hypot(lowerBone.setup.x, lowerBone.setup.y) || upperBone.length);

  // The control: a point bone on the upper limb, beside the elbow or knee. Its x swings the lower
  // limb, its y the upper limb.
  let control = kept && doc.bones.some((b) => b.name === kept) ? kept : null;
  if (!control) {
    control = uniqueName(`${limb.name}-control`, (n) => doc.bones.some((b) => b.name === n));
    const elbow = [pose.world[lower].tx, pose.world[lower].ty];
    const m = pose.world[upper];
    const ny = Math.hypot(m.c, m.d) || 1;
    const beside = [elbow[0] + (m.c / ny) * limb.reach * 0.6, elbow[1] + (m.d / ny) * limb.reach * 0.6];
    const at = m.inverse().apply(beside);
    doc.addBone(makeBone(control, upper, transform(at[0], at[1], 0), 0));
  }
  // Drag: a handle where the hand or foot is, on the upper limb so it comes along with it, and a
  // reach bone from the elbow or knee to the hand or foot. The lower limb aims at the handle, and the
  // reach bone, squeezed by a compressing IK, says how close it has come (its x scale).
  let handle = null;
  let reachBone = null;
  if (limb.drag) {
    const m = pose.world[upper];
    handle = keptHandle && doc.bones.some((b) => b.name === keptHandle) ? keptHandle : null;
    if (!handle) {
      handle = uniqueName(`${limb.name}-handle`, (n) => doc.bones.some((b) => b.name === n));
      const tip = end !== null ? [pose.world[end].tx, pose.world[end].ty] : pose.world[lower].apply([lowerBone.length, 0]);
      const at = m.inverse().apply(tip);
      doc.addBone(makeBone(handle, upper, transform(at[0], at[1], 0), 0));
    }
    reachBone = uniqueName(`${limb.name}-reach`, (n) => doc.bones.some((b) => b.name === n));
    const toward = end !== null ? (Math.atan2(doc.bones[end].setup.y, doc.bones[end].setup.x) * 180) / Math.PI : 0;
    doc.addBone(makeBone(reachBone, upper, transform(lowerBone.setup.x, lowerBone.setup.y, lowerBone.setup.rotation + toward), lowerSpan));
  }
  const controlIndex = doc.boneIndex(control);
  const handleIndex = handle ? doc.boneIndex(handle) : -1;
  let aimIk = null;
  let reachIk = null;
  if (limb.drag) {
    aimIk = uniqueConstraintName(doc, `${limb.name}-aim`);
    addIk(doc, { name: aimIk, bones: [lower], target: handleIndex });
    reachIk = uniqueConstraintName(doc, `${limb.name}-reach`);
    addIk(doc, { name: reachIk, bones: [doc.boneIndex(reachBone)], target: handleIndex, compress: true });
  }
  // The hand or foot is what you drag: it keeps the handle's direction (turn the handle to turn it)
  // instead of turning with the lower limb, so a forearm swung to the side keeps its hand hanging.
  let endTurn = null;
  if (limb.drag && end !== null) {
    const angle = (m) => {
      const [x0, y0] = m.apply([0, 0]);
      const [x1, y1] = m.apply([1, 0]);
      return (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
    };
    const handleTurn = doc.bones[handleIndex].setup.rotation;
    let rotation = angle(pose.world[end]) - angle(pose.world[upper]) - handleTurn;
    rotation = ((((rotation + 180) % 360) + 360) % 360) - 180;
    endTurn = uniqueConstraintName(doc, `${limb.name}-hand`);
    addConstraint(doc, {
      type: 'transform',
      name: endTurn,
      bones: [doc.bones[end].name],
      source: handle,
      rotation: Math.round(rotation * 1000) / 1000,
      mixRotate: 1,
      mixX: 0,
      mixY: 0,
      mixScaleX: 0,
      mixScaleY: 0,
      mixShearY: 0,
      properties: { rotate: { to: { rotate: {} } } },
    });
  }

  const boneOfSlot = (slot) => {
    const att = doc.attachment(slot, doc.slots[slot].attachment);
    return att?.weights ? (heaviest(att, new Set([upper, lower, ...(end !== null ? [end] : [])])) ?? doc.slots[slot].bone) : doc.slots[slot].bone;
  };
  const made = {};
  // The inside of the sleeve becomes a round opening, and the wrist or ankle seen in it a disc of
  // skin inside that (see discMesh), on every copy that shows them.
  const ring = insides.length ? extent(doc.attachment(slotOf(insides[0].of), insides[0].attachment)) : null;
  const discs = new Map();
  for (const c of copies) {
    const role = c.role === 'wrist' && ring ? 'wristin' : c.role;
    if (role !== 'inside' && role !== 'wristin') continue;
    c.role = role;
    const slot = slotOf(c.name);
    // From the drawn picture itself (a copy of a copy may already be a disc).
    let of = c.of;
    for (let k = copies.find((x) => x.name === of); k; k = copies.find((x) => x.name === of)) of = k.of;
    const source = doc.attachment(slotOf(of), doc.slots[slotOf(of)].attachment);
    if (source?.type !== 'mesh' || source.weights) continue;
    const size = role === 'inside' ? RING : WRIST_IN * RING;
    const radius = ((ring.v1 - ring.v0) / 2) * size;
    const disc = discMesh(source, role === 'inside' ? 1 : 0.6, ring.u1, ring.vm, radius);
    const lists = [doc.slots[slot].attachments, ...doc.skins.flatMap((k) => k.slots.filter((x) => x.slot === slot).map((x) => x.attachments))];
    for (const list of lists) {
      const k = list.findIndex((x) => x.name === source.name);
      if (k >= 0) list[k] = { ...disc };
    }
    discs.set(c.name, { size });
  }
  for (const which of ['lower', 'upper']) {
    const axis = which === 'lower' ? 'x' : 'y';
    const bone = which === 'lower' ? lower : upper;
    const span = which === 'lower' ? lowerSpan : upperSpan;
    const base = which === 'lower' ? limb.name : `${limb.name}-upper`;
    // How thick the limb is on this bone (half its width), from its own pictures.
    let radius = 0;
    for (const p of parts.filter((q) => q.role === which)) {
      const slot = slotOf(p.slot);
      const att = doc.attachment(slot, doc.slots[slot].attachment);
      if (att?.type === 'mesh' && !att.weights && doc.slots[slot].bone === bone) for (let i = 1; i < att.vertices.length; i += 2) radius = Math.max(radius, Math.abs(att.vertices[i]));
    }
    const name = uniqueName(base, (n) => doc.animations.some((a) => a.name === n));
    const anim = new Animation(name, 1);
    const times = Array.from({ length: LIMB_SAMPLES }, (_, k) => k / (LIMB_SAMPLES - 1));
    const fracAt = (time) => swingAt(limb, span, radius, time);
    const sinAt = (time) => Math.sin((fracAt(time) * limb.angle * Math.PI) / 180);
    // The pictures on the swinging bone (and their copies).
    const roleOfSlot = new Map([...parts.map((p) => [p.slot, p.role]), ...copies.map((c) => [c.name, c.role])]);
    for (const [slotName, role] of roleOfSlot) {
      const slot = slotOf(slotName);
      const att = doc.attachment(slot, doc.slots[slot].attachment);
      if (!att || att.type !== 'mesh') continue;
      // The hand or foot rides its own bone. Bound partly to the forearm or shin too (a wrist that
      // bends smoothly), those weights swing with the forearm or shin, so the hand stays on it.
      if (role === 'end' && !att.weights) continue;
      const rigid = role === 'joint' || role === 'cuff';
      const keys = [];
      if (which === 'upper' && role === 'joint') {
        // The elbow or knee rides the lower limb, but it joins this one's far end to it: it grows
        // with that end as it comes at the camera (perspective), so it still covers the end of the
        // tube. Going away it keeps its size, as wide as the lower limb it still joins.
        if (att.weights || doc.slots[slot].bone !== lower) continue;
        for (const time of times) {
          const grow = limb.perspective * Math.max(0, sinAt(time));
          setKey(keys, time, { offset: 0, vertices: att.vertices.map((v) => round(v * grow)) });
        }
        if (keys.some((k) => k.value.vertices.some((d) => d !== 0))) anim.deform.push({ slot, attachment: att.name, skin: skinOf(doc, slot, att), keys });
        continue;
      }
      if (discs.has(slotName)) {
        if (which !== 'lower' || doc.slots[slot].bone !== bone) continue;
        const { size } = discs.get(slotName);
        for (const time of times) setKey(keys, time, { offset: 0, vertices: discDeltas(att, ring, swing(limb, span, fracAt(time), radius), Math.max(0, sinAt(time)), size) });
        if (keys.length === LIMB_SAMPLES) anim.deform.push({ slot, attachment: att.name, skin: skinOf(doc, slot, att), keys });
        continue;
      }
      for (const time of times) {
        const grow = role === 'cuff' ? 1 + limb.endScale * sinAt(time) : 1;
        // A cuff is drawn as seen pointing at the camera: seen at an angle it is only as deep as the
        // sine, a flat line from the side, so it opens up instead of fading in.
        const open = role === 'cuff' ? Math.min(1, Math.max(0, sinAt(time) / Math.sin((limb.angle * Math.PI) / 180))) : 1;
        const vertices = swingDeltas(att, doc.slots[slot].bone, bone, swing(limb, span, fracAt(time), radius), rigid, grow, open);
        if (!vertices) break;
        setKey(keys, time, { offset: 0, vertices });
      }
      if (keys.length === LIMB_SAMPLES && keys.some((k) => k.value.vertices.some((d) => d !== 0))) anim.deform.push({ slot, attachment: att.name, skin: skinOf(doc, slot, att), keys });
    }
    // The bones on it come in to the shortened joint, keeping their own direction and length (not
    // the control, which drives this).
    // A hand or foot handle moves just as the elbow or knee does, so the lower limb keeps its own depth.
    doc.bones.forEach((b, i) => {
      if (b.parent !== bone || i === controlIndex) return;
      const tl = anim.boneTimelineMut(i);
      const from = i === handleIndex ? lowerBone.setup : b.setup;
      for (const time of times) {
        const [u, v] = swing(limb, span, fracAt(time), radius)(from.x, from.y);
        setKey(tl.translate, time, [round(u - from.x), round(v - from.y)]);
      }
    });
    // The hand or foot grows toward the camera and foreshortens along the forearm or shin (taken along
    // its own axes, from how it lies on the lower limb).
    if (which === 'lower' && end !== null) {
      const tl = anim.boneTimelineMut(end);
      const along = Math.abs(Math.cos((doc.bones[end].setup.rotation * Math.PI) / 180));
      for (const time of times) {
        const s = sinAt(time);
        const grow = 1 + limb.endScale * s;
        const shorten = HAND_FORESHORTEN * (1 - Math.sqrt(1 - s * s));
        const r = (v) => Math.round(v * 1e4) / 1e4;
        setKey(tl.scale, time, [r(grow * (1 - shorten * along * along)), r(grow * (1 - shorten * (1 - along * along)))]);
      }
    }
    // Layering: copies shown by this swing, switched just past flat.
    const flatTime = (sign) => 0.5 + (sign * LAYER_SWITCH) / 2;
    for (const c of copies.filter((x) => x.by === which)) {
      const tl = anim.slotTimelineMut(slotOf(c.name));
      const shown = (on) => (on ? c.alpha : 0);
      if (c.front) {
        // Shows past FRONT_SWITCH.
        switchKeys(tl.alpha, 0.5 + FRONT_SWITCH / 2, 0, c.alpha);
        continue;
      }
      if (c.out) {
        // Out of its sleeve as the sleeve's opening shows.
        // The wrist or ankle waits until the opening is deep enough to hold it, and then shows at
        // once (a see-through wrist over the sleeve would look wrong).
        if (c.out === 'late') switchKeys(tl.alpha, 0.5 + FRONT_SWITCH / 2, 0, c.alpha);
        else switchKeys(tl.alpha, flatTime(1), 0, c.alpha);
        continue;
      }
      switchKeys(tl.alpha, flatTime(-1), shown(!c.toward), shown(c.rest));
      switchKeys(tl.alpha, flatTime(1), shown(c.rest), shown(c.toward));
    }
    // A cuff on this bone shows once it points at the camera (it opens up from a flat line).
    for (const p of parts.filter((q) => q.role === 'cuff' && boneOfSlot(slotOf(q.slot)) === bone)) {
      const slot = slotOf(p.slot);
      const a = doc.slots[slot].color[3];
      switchKeys(anim.slotTimelineMut(slot).alpha, 0.5 + 1 / (LIMB_SAMPLES - 1) / 2, 0, a);
    }
    // Optional shading: the side swinging away gets darker. Each part is shaded by one swing only (a
    // slider's colors replace, they don't add): the upper limb's by the upper swing, the rest by the
    // lower one.
    if (limb.shade > 0) {
      const mine = [...parts.map((p) => [p.slot, p.role]), ...copies.map((c) => [c.name, c.role])].filter(([, role]) => (role === 'upper') === (which === 'upper'));
      for (const [slotName] of mine) {
        const slot = slotOf(slotName);
        const rgb = doc.slots[slot].color.slice(0, 3);
        const tl = anim.slotTimelineMut(slot);
        for (const time of times) {
          const away = Math.max(0, -sinAt(time));
          setKey(tl.rgb, time, rgb.map((v) => Math.round(v * (1 - limb.shade * away) * 1e4) / 1e4));
        }
      }
    }
    doc.animations.push(anim);
    const constraint = uniqueConstraintName(doc, base);
    // Flat is where the control rests (its setup position), not 0.
    const scale = 1 / (2 * limb.reach);
    const rest = doc.bones[controlIndex].setup[axis];
    if (which === 'lower' && reachBone) {
      // From the reach bone's squeeze: 1 is flat, as short as a full swing makes it is fully toward.
      const least = swing(limb, span, 1, radius)(span, 0)[0] / span;
      const k = Math.round((-0.5 / Math.max(1e-6, 1 - least)) * 1e9) / 1e9;
      addConstraint(doc, { type: 'slider', name: constraint, animation: name, bone: reachBone, property: 'scaleX', local: true, additive: true, scale: k, offset: 0.5 - k });
    } else addConstraint(doc, { type: 'slider', name: constraint, animation: name, bone: control, property: axis, local: true, additive: true, scale, offset: Math.round((0.5 - rest * scale) * 1e9) / 1e9 });
    made[which] = { name, constraint, rest };
  }
  invalidateConstraints(doc);
  const stored = {
    ...LIMB_DEFAULTS,
    ...limb,
    parts: parts.map(({ slot, attachment, role }) => ({ slot, attachment, role })),
    copies: copies.map((c) => c.name),
    control,
    animation: made.lower.name,
    constraint: made.lower.constraint,
    upperAnimation: made.upper.name,
    upperConstraint: made.upper.constraint,
    rest: [made.lower.rest, made.upper.rest],
    upperOnTop,
    lowerOnTop,
    drag: !!limb.drag,
    handle,
    reachBone,
    aimIk,
    reachIk,
    endTurn,
  };
  delete stored.wholeAnimation;
  delete stored.wholeConstraint;
  doc.limbs.push(stored);
  return stored;
}

/** Removes a limb's depth: its control, animations, sliders and copies (the meshes stay). */
export function removeLimb(doc, name) {
  const i = doc.limbs.findIndex((x) => x.name === name);
  if (i < 0) return false;
  clearLimb(doc, doc.limbs[i]);
  doc.limbs.splice(i, 1);
  return true;
}

/** Every limb the skeleton seems to have: arms and legs by their bone names, for "Add depth to all". */
export function findLimbs(doc) {
  const out = [];
  const taken = new Set(doc.limbs.flatMap((l) => [l.upper, l.lower]));
  doc.bones.forEach((b, i) => {
    if (taken.has(b.name) || !/upper_?arm|arm_?upper|^arm|shoulder|thigh|upper_?leg|leg_?upper/i.test(b.name)) return;
    const plan = planLimb(doc, i);
    if (plan && !taken.has(plan.lower)) {
      out.push(plan);
      taken.add(plan.upper).add(plan.lower);
    }
  });
  return out;
}
