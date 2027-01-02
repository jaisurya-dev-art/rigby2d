// SPDX-License-Identifier: MIT OR Apache-2.0
// Mesh-only atlas images: keep the union of UV triangles across every attachment and skin.

import { sequenceFrameName } from '../core/sequence.js';
import { regionPlacement } from '../core/atlas.js';

/** Regions whose packed rectangle overlaps another on this page (edge contact is not overlap). */
export function overlappingAtlasRegions(page) {
  const rects = page.regions.map((region) => ({ region, ...regionPlacement(region).src })).sort((a, b) => a.x - b.x);
  const out = new Set();
  for (let i = 0; i < rects.length; i++) {
    const a = rects[i];
    for (let j = i + 1; j < rects.length && rects[j].x < a.x + a.width; j++) {
      const b = rects[j];
      if (a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.y < b.y + b.height && b.y < a.y + a.height) {
        out.add(a.region);
        out.add(b.region);
      }
    }
  }
  return out;
}

/** Valid, nondegenerate triangles as [u0, v0, u1, v1, u2, v2], or null for unsafe geometry. */
function trianglesOf(source) {
  const uv = source?.uvs;
  const indices = source?.triangles;
  if (!uv?.length || uv.length % 2 || !indices?.length || indices.length % 3) return null;
  const out = [];
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = [];
    for (let k = 0; k < 3; k++) {
      const index = indices[i + k];
      if (!Number.isInteger(index) || index < 0 || index * 2 + 1 >= uv.length) return null;
      const u = uv[index * 2], v = uv[index * 2 + 1];
      if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
      triangle.push(u, v);
    }
    const [a, b, c, d, e, f] = triangle;
    const area = (c - a) * (f - b) - (e - a) * (d - b);
    if (!Number.isFinite(area)) return null;
    if (area !== 0) out.push(triangle);
  }
  return out.length ? out : null;
}

/**
 * Map(image name -> UV triangles). Region users and unresolved meshes keep the full image.
 * Resolve linked parents in their declared/default skin, then the owning skin, independently
 * of the active skin. Sequence frames use the same geometry, at each frame's original size.
 */
export function imageMeshTriangles(doc) {
  const whole = new Set();
  const out = new Map();
  const visit = (slot, att, skin) => {
    const type = att.type ?? 'region';
    if (!['region', 'mesh', 'linkedmesh'].includes(type)) return;
    const names = att.sequence
      ? Array.from({ length: Math.max(1, att.sequence.count ?? 1) }, (_, i) => sequenceFrameName(att, i))
      : [att.image];
    const source = type === 'linkedmesh'
      ? doc.skinAttachments(slot, att.skin).find((a) => a.name === att.parent) ?? doc.attachment(slot, att.parent, skin)
      : att;
    const triangles = source?.type === 'mesh' ? trianglesOf(source) : null;
    for (const name of names) {
      if (type === 'region' || !triangles) whole.add(name);
      else {
        const list = out.get(name) ?? [];
        for (const triangle of triangles) list.push(triangle);
        out.set(name, list);
      }
    }
  };
  doc.slots.forEach((s, i) => s.attachments.forEach((a) => visit(i, a, null)));
  for (const skin of doc.skins) for (const s of skin.slots) for (const a of s.attachments) visit(s.slot, a, skin.name);
  for (const name of whole) out.delete(name);
  return out;
}

/**
 * Clear RGBA outside a triangle union in an upright, untrimmed image, in place.
 * Keep every texel touched by a triangle to avoid shaving off partially covered edge pixels.
 * Also keep one texel around that coverage, including corners, for linear texture filtering.
 * Rasterize horizontal strips, rather than testing every pixel against every triangle.
 */
export function maskMeshImage(rgba, width, height, triangles) {
  if (!triangles) return;
  const mask = new Uint8Array(width * height);
  for (const t of triangles) {
    const points = [[t[0] * width, t[1] * height], [t[2] * width, t[3] * height], [t[4] * width, t[5] * height]];
    const first = Math.max(0, Math.floor(Math.min(...points.map((p) => p[1]))));
    const end = Math.min(height, Math.ceil(Math.max(...points.map((p) => p[1]))));
    for (let y = first; y < end; y++) {
      let left = Infinity, right = -Infinity;
      const include = (x) => { left = Math.min(left, x); right = Math.max(right, x); };
      for (let i = 0; i < 3; i++) {
        const a = points[i], b = points[(i + 1) % 3];
        if (a[1] >= y && a[1] <= y + 1) include(a[0]);
        for (const edge of [y, y + 1]) {
          if ((a[1] < edge && b[1] > edge) || (a[1] > edge && b[1] < edge)) {
            include(a[0] + (b[0] - a[0]) * (edge - a[1]) / (b[1] - a[1]));
          }
        }
      }
      const x0 = Math.max(0, Math.floor(left));
      const x1 = Math.min(width, Math.ceil(right));
      if (x1 > x0) {
        const paddedLeft = Math.max(0, x0 - 1), paddedRight = Math.min(width, x1 + 1);
        for (let row = Math.max(0, y - 1); row < Math.min(height, y + 2); row++) {
          mask.fill(1, row * width + paddedLeft, row * width + paddedRight);
        }
      }
    }
  }
  for (let i = 0; i < mask.length; i++) if (!mask[i]) rgba.fill(0, i * 4, i * 4 + 4);
}
