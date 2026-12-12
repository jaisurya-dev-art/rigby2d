// SPDX-License-Identifier: MIT OR Apache-2.0
// Empty slots and clipping masks added from the tree (no DOM: tested under Node).
import { toAffine } from '../core/math.js';
import { fitAffine } from '../core/meshgeom.js';
import { generateMesh } from '../core/meshgen.js';
import { makeSlot } from '../core/model.js';
import { Pose } from '../core/pose.js';

/**
 * The box around what a slot shows, in its bone's space: [minX, minY, maxX, maxY], or null when
 * that can't be told (nothing shown, or a weighted mesh).
 */
export function slotBounds(doc, slot) {
  const s = doc.slots[slot];
  const att = s.attachment ? doc.attachment(slot, s.attachment) : null;
  let pts = null;
  if (att?.type === 'region' && att.offset) {
    const m = toAffine(att.offset);
    const w = att.width / 2;
    const h = att.height / 2;
    pts = [m.apply([-w, -h]), m.apply([w, -h]), m.apply([w, h]), m.apply([-w, h])];
  } else if (att?.vertices && !att.weights && att.vertices.length >= 4) {
    pts = [];
    for (let i = 0; i + 1 < att.vertices.length; i += 2) pts.push([att.vertices[i], att.vertices[i + 1]]);
  }
  if (!pts) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * Adds an empty slot on `bone`, ready for a clipping mask, bounding box, point or path. With
 * `behind` (a slot index) it is drawn just behind that slot, where a mask that clips it belongs;
 * otherwise in front of everything. `mask`: give it a clipping attachment that clips only the
 * `behind` slot (or everything in front without one): a box around what that slot shows, so
 * nothing disappears until you reshape it, or a square of half-size `size` around the bone.
 * Returns the new slot's index.
 */
export function newSlot(doc, { bone = 0, behind = null, mask = false, size = 50 } = {}) {
  const base = mask && behind !== null ? `${doc.slots[behind].name}-mask` : `${doc.bones[bone].name}-slot`;
  const name = doc.uniqueSlotName(base);
  const box = mask && behind !== null && doc.slots[behind].bone === bone ? slotBounds(doc, behind) : null;
  const [x0, y0, x1, y1] = box ?? [-size, -size, size, size];
  const att = mask ? { name, type: 'clipping', image: name, vertexCount: 4, vertices: [x0, y1, x1, y1, x1, y0, x0, y0], weights: null, end: null } : null;
  doc.slots.push(makeSlot(name, bone, att));
  if (behind === null) return doc.slots.length - 1;
  doc.moveSlot(doc.slots.length - 1, behind);
  // The clipped slot is now one further: the mask ends with it, so it clips nothing else.
  if (att) att.end = behind + 1;
  return behind;
}

/**
 * The slots a clipping mask in `slot` clips (indices, back to front): from the one after it up to
 * its `end` (or the end of the draw order). Empty when the slot shows no clipping attachment.
 */
export function clippedBy(doc, slot) {
  const s = doc.slots[slot];
  const att = s?.attachment ? doc.attachment(slot, s.attachment) : null;
  if (att?.type !== 'clipping') return [];
  const end = att.end === null || att.end === undefined || att.end <= slot ? doc.slots.length - 1 : Math.min(att.end, doc.slots.length - 1);
  const out = [];
  for (let i = slot + 1; i <= end; i++) out.push(i);
  return out;
}

/**
 * Reshapes the clipping mask in `slot` to the outline of what slot `target` shows: the art's
 * transparency traced into a polygon of about `points` vertices (`alpha`: { width, height, data }
 * of the target's image, one byte per pixel), placed where the setup pose draws that art, in the
 * mask's bone space. Returns the vertex count, or 0 when it can't be traced (no image, nothing
 * solid, or an attachment without an image).
 */
export function traceMask(doc, slot, target, alpha, { points = 32, expand = 1 } = {}) {
  const mask = doc.attachment(slot, doc.slots[slot].attachment);
  const s = doc.slots[target];
  const art = s?.attachment ? doc.attachment(target, s.attachment) : null;
  if (mask?.type !== 'clipping' || !art || !alpha) return 0;
  const pose = new Pose(doc);
  // Texture coordinates and where the setup pose draws them, for the image-to-world map.
  let uvs;
  let world;
  if (art.type === 'region') {
    const m = pose.attachmentWorld(doc, target, art);
    const w = art.width / 2;
    const h = art.height / 2;
    uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
    world = [m.apply([-w, h]), m.apply([w, h]), m.apply([w, -h]), m.apply([-w, -h])];
  } else if (art.uvs?.length) {
    const v = pose.worldVertices(doc, target, art);
    uvs = [];
    world = [];
    for (let i = 0; i + 1 < art.uvs.length && i + 1 < v.length; i += 2) {
      uvs.push([art.uvs[i], art.uvs[i + 1]]);
      world.push([v[i], v[i + 1]]);
    }
    if (uvs.length < 3) return 0;
  } else return 0;
  const gen = generateMesh(alpha, { points, expand, interior: 'none', islands: 'largest', holes: false, smoothing: 1 });
  if (!gen) return 0;
  const toWorld = fitAffine(uvs, world);
  const toBone = pose.world[doc.slots[slot].bone].inverse();
  const vertices = [];
  for (const [x, y] of gen.points.slice(0, gen.hull)) vertices.push(...toBone.apply(toWorld([x / alpha.width, y / alpha.height])));
  mask.vertices = vertices;
  mask.vertexCount = vertices.length / 2;
  mask.weights = null;
  return mask.vertexCount;
}
