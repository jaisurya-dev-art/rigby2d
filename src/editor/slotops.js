// SPDX-License-Identifier: MIT OR Apache-2.0
// Empty slots and clipping masks added from the tree (no DOM: tested under Node).
import { toAffine } from '../core/math.js';
import { makeSlot } from '../core/model.js';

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
