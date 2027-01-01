// SPDX-License-Identifier: MIT OR Apache-2.0
// Static artwork for the current evaluated pose. A single SVG resource per image is
// reused by every triangle of a deformed mesh. No editor overlays or runtime data.
import { isSlotHidden } from './visibility.js';
import { fitAffine } from '../core/meshgeom.js';

const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const num = (v) => +v.toFixed(7);
const point = ([x, y]) => num(x) + ',' + num(-y);
const outline = (points) => 'M' + points.map(point).join('L') + 'Z';

/** SVG's matrix from normalized texture coordinates to the posed, Y-down drawing. */
export function poseMatrix(uvs, positions) {
  const map = fitAffine(uvs, positions);
  const [x, y] = map([0, 0]);
  const [a, b] = map([1, 0]);
  const [c, d] = map([0, 1]);
  return [a - x, y - b, c - x, y - d, x, -y].map(num);
}

/** Whether the insides of two triangles overlap (sharing an edge or a corner does not count). */
function overlap(s, t) {
  for (const [a, b] of [[s, t], [t, s]]) {
    for (let i = 0; i < 3; i++) {
      const [p, q, r] = [a[i], a[(i + 1) % 3], a[(i + 2) % 3]];
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (length < 1e-9) return false;
      const side = (v) => ((q[0] - p[0]) * (v[1] - p[1]) - (q[1] - p[1]) * (v[0] - p[0])) / length;
      const inside = Math.sign(side(r));
      if (b.every((v) => side(v) * inside < 1e-4)) return false;
    }
  }
  return true;
}

/**
 * The layer of each triangle: 0, or one above every earlier triangle it covers, so the triangles
 * of a layer never overlap and a mesh folded over itself keeps its order.
 */
export function triangleLayers(triangles) {
  const bounds = triangles.map((t) => [0, 1].flatMap((k) => [Math.min(t[0][k], t[1][k], t[2][k]), Math.max(t[0][k], t[1][k], t[2][k])]));
  const layers = [];
  triangles.forEach((t, i) => {
    const [x0, x1, y0, y1] = bounds[i];
    let layer = 0;
    for (let j = 0; j < i; j++) {
      const b = bounds[j];
      if (layers[j] >= layer && b[0] < x1 && b[1] > x0 && b[2] < y1 && b[3] > y0 && overlap(t, triangles[j])) layer = layers[j] + 1;
    }
    layers.push(layer);
  });
  return layers;
}

function placed(q, id, defs) {
  const use = (matrix) => '<use xlink:href="#' + id + '" transform="matrix(' + matrix.join(' ') + ')"/>';
  const matrix = poseMatrix(q.uvs, q.positions);
  if (q.kind === 'region') return use(matrix);
  const [a, b, c, d, x, y] = matrix;
  const rigid = q.uvs.every(([u, v], i) => Math.hypot(a * u + c * v + x - q.positions[i][0], b * u + d * v + y + q.positions[i][1]) < 0.0001);
  const pieces = [];
  const shapes = [];
  const paths = [];
  for (let i = 0; i < q.triangles.length; i += 3) {
    const indices = q.triangles.slice(i, i + 3);
    const [p, r, s] = Array.from(indices, (j) => q.uvs[j]);
    if (Math.abs((r[0] - p[0]) * (s[1] - p[1]) - (r[1] - p[1]) * (s[0] - p[0])) < 1e-12) continue;
    const tri = Array.from(indices, (j) => q.positions[j]);
    const path = outline(tri);
    if (rigid) paths.push(path);
    else {
      const clip = 'tri' + q.slot + '_' + i;
      defs.push('<clipPath id="' + clip + '"><path d="' + path + '"/></clipPath>');
      pieces.push('<g clip-path="url(#' + clip + ')" style="mix-blend-mode:plus-lighter">' + use(poseMatrix([p, r, s], tri)) + '</g>');
      shapes.push(tri);
    }
  }
  if (!rigid) {
    // Two neighbours each cover part of the pixels along their edge. Drawn over each other those
    // parts leave a hairline; added up in a group of their own they are whole again.
    const layers = [];
    triangleLayers(shapes).forEach((layer, i) => (layers[layer] ??= []).push(pieces[i]));
    return layers.map((layer) => '<g style="isolation:isolate">' + layer.join('') + '</g>').join('');
  }
  const clip = 'mesh' + q.slot;
  defs.push('<clipPath id="' + clip + '"><path d="' + paths.join(' ') + '"/></clipPath>');
  return '<g clip-path="url(#' + clip + ')">' + use(matrix) + '</g>';
}

// Keep imported SVG documents isolated. Their ids, styles and gradients are local
// to the image, and embedded scripts cannot become part of the outer document.
function resource(img, canvas, id) {
  if (!img?.vector && !canvas) throw new Error('Missing image: ' + (img?.name ?? id));
  const uri = img?.vector ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(img.vector) : canvas.toDataURL('image/png');
  return '<image id="' + id + '" width="1" height="1" preserveAspectRatio="none" xlink:href="' + uri + '"/>';
}

export function poseSvg(doc, pose, images) {
  const defs = [];
  const body = [];
  const sources = new Map(doc.images.map((img) => [img.name, img]));
  const ids = new Map();
  const quads = new Map(pose.quads(doc).map((q) => [q.slot, q]));
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  let mask = null;
  for (const i of pose.drawOrder) {
    const att = pose.slotAttachment(doc, i);
    if (att?.type === 'clipping') {
      const flat = pose.worldVertices(doc, i, att);
      const points = [];
      for (let j = 0; j < flat.length; j += 2) points.push([flat[j], flat[j + 1]]);
      mask = { id: 'mask' + i, end: att.end === i ? null : att.end };
      defs.push('<clipPath id="' + mask.id + '"><path d="' + outline(points) + '"/></clipPath>');
    }
    const q = quads.get(i);
    if (q && q.color[3] > 0 && !isSlotHidden(doc, i) && q.positions.length) {
      if (!ids.has(q.image)) {
        const id = 'art' + ids.size;
        ids.set(q.image, id);
        defs.push(resource(sources.get(q.image), images.get(q.image), id));
      }
      for (const [x, y] of q.positions) {
        left = Math.min(left, x);
        top = Math.min(top, -y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, -y);
      }
      let attrs = ' id="slot' + i + '" data-slot="' + escape(doc.slots[i].name) + '" opacity="' + num(q.color[3]) + '"';
      if (mask) attrs += ' clip-path="url(#' + mask.id + ')"';
      const blend = { multiply: 'multiply', screen: 'screen', additive: 'plus-lighter', add: 'plus-lighter' }[q.blend];
      if (blend) attrs += ' style="mix-blend-mode:' + blend + '"';
      if (q.color.slice(0, 3).some((v) => v !== 1)) {
        const channels = ['R', 'G', 'B'].map((ch, j) => '<feFunc' + ch + ' type="linear" slope="' + num(q.color[j]) + '"/>');
        defs.push('<filter id="tint' + i + '" color-interpolation-filters="sRGB"><feComponentTransfer>' + channels.join('') + '</feComponentTransfer></filter>');
        attrs += ' filter="url(#tint' + i + ')"';
      }
      body.push('<g' + attrs + '><title>' + escape(doc.slots[i].name) + '</title>' + placed(q, ids.get(q.image), defs) + '</g>');
    }
    if (mask?.end === i) mask = null;
  }
  if (!body.length) return null;
  const w = Math.max(1, Math.ceil(right - left));
  const h = Math.max(1, Math.ceil(bottom - top));
  return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + w + '" height="' + h +
    '" viewBox="' + [num(left), num(top), w, h].join(' ') + '"><defs>' + defs.join('') + '</defs>' + body.join('') + '</svg>';
}
