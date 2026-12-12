// SPDX-License-Identifier: MIT OR Apache-2.0
// Vector image lookup and brush geometry, independent of the viewport and the DOM.
import { getStroke } from 'perfect-freehand';

/** The vector image a slot attachment shows: { att, img } when its image has a vector source. */
export function vectorOf(doc, slot, name) {
  const att = name ? doc.attachment(slot, name) : null;
  const image = att && ['region', 'mesh'].includes(att.type) ? (att.image ?? att.name) : null;
  const img = image ? doc.images.find((i) => i.name === image) : null;
  return img?.vector ? { att, img } : null;
}

/**
 * The outline of a freehand stroke (perfect-freehand), in user units: `size` is the brush width in
 * screen pixels, so a brush feels the same at any zoom.
 */
export function strokeOutline(points, size, unitPx) {
  const scale = Math.max(1e-6, unitPx);
  const pts = points.map(([x, y, p]) => [x * scale, y * scale, p]);
  const simulate = !points.some((p) => p[2] !== 0.5);
  return getStroke(pts, { size, thinning: 0.55, smoothing: 0.5, streamline: 0.4, simulatePressure: simulate, last: true }).map(([x, y]) => [x / scale, y / scale]);
}

/** Change just the property being edited, preserving other paints on a mixed selection. */
export function applyVectorPaint(item, style, patch) {
  if ('fill' in patch || 'fillOn' in patch) item.fillColor = style.fillOn ? style.fill : null;
  if ('stroke' in patch || 'strokeOn' in patch) {
    if (!style.strokeOn) item.strokeColor = null;
    else if (!item.strokeColor || 'stroke' in patch) item.strokeColor = style.stroke;
    if (style.strokeOn && !item.strokeWidth) item.strokeWidth = style.strokeWidth;
  }
  if ('strokeWidth' in patch) item.strokeWidth = style.strokeWidth;
}
