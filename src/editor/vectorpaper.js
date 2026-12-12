// SPDX-License-Identifier: MIT OR Apache-2.0
// The vector model behind vector images, on Paper.js (MIT, paperjs.org): an image's SVG source is
// read into a Paper.js project, edited there (points, curves, fills, strokes, boolean operations),
// and written back as SVG. Editor only: exports use the image's pixels.

import paper from 'paper/dist/paper-core.js';

export { paper };

/**
 * A Paper.js scope holding one vector image's drawing, in the SVG's own user units: { scope, layer
 * (the shapes), viewBox, width, height (the image's pixel size) }.
 */
export function openVector(svgText) {
  const scope = new paper.PaperScope();
  const canvas = document.createElement('canvas');
  canvas.setAttribute('hidpi', 'off');
  canvas.width = 1;
  canvas.height = 1;
  scope.setup(canvas);
  const dom = new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement;
  const viewBox = (dom.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const width = Number.parseFloat(dom.getAttribute('width')) || viewBox[2] || 100;
  const height = Number.parseFloat(dom.getAttribute('height')) || viewBox[3] || 100;
  const box = viewBox.length === 4 && viewBox.every(Number.isFinite) ? viewBox : [0, 0, width, height];
  // Read in one go (gradients and other defs resolve), without the root's size and viewBox, so
  // Paper.js adds no scaling or clipping of its own: the shapes stay in the SVG's user units.
  const bare = dom.cloneNode(true);
  // User-space percentage gradients resolve against the original drawing, not
  // Paper's 1×1 scratch view or the cropped texture.
  bare.removeAttribute('viewBox');
  bare.removeAttribute('preserveAspectRatio');
  bare.setAttribute('width', String(box[2]));
  bare.setAttribute('height', String(box[3]));
  for (const node of bare.querySelectorAll('[gradientUnits="userSpaceOnUse"]')) {
    for (const key of ['cx', 'cy', 'fx', 'fy', 'r', 'x1', 'x2', 'y1', 'y2']) {
      const value = node.getAttribute(key);
      if (!value?.endsWith('%')) continue;
      const span = key === 'r' ? Math.hypot(box[2], box[3]) / Math.SQRT2 : key.includes('x') ? box[2] : box[3];
      node.setAttribute(key, String(parseFloat(value) * span / 100));
    }
  }
  // The editor exports its own layer as a wrapper. Flatten only that wrapper on reopen
  // so repeated saves don't accumulate nested groups.
  const wrapper = bare.children.length === 1 && bare.firstElementChild.hasAttribute('data-paper-layer');
  const layer = scope.project.activeLayer;
  const top = scope.project.importSVG(bare, { expandShapes: true, insert: false });
  const root = wrapper && top?.firstChild?.children ? top.firstChild : top;
  for (const item of root ? [...root.children] : []) {
    if (item.className === 'Shape' && !item.visible) continue;
    layer.addChild(item);
  }
  return { scope, layer, viewBox: box, width, height };
}

/** Only use a contour when it represents the whole visible fill. Other artwork uses alpha tracing. */
export function vectorOutline(text, width, height, threshold = 32) {
  if (/<(?:style|mask|filter|clipPath)\b|clip-path\s*[:=]/i.test(text)) return null;
  let v;
  try {
    v = openVector(text);
    const paths = [];
    function visit(item, opacity) {
      if (!item.visible || !item.opacity) return;
      opacity *= item.opacity;
      if (item.className === 'Group' || item.className === 'Layer') {
        for (const child of item.children) visit(child, opacity);
      } else paths.push({ item, opacity });
    }
    visit(v.layer, 1);
    if (paths.length !== 1) return null;
    const { item, opacity } = paths[0];
    if (!item.closed || item.className !== 'Path' || item.hasStroke() || !item.hasFill() ||
        item.fillColor.gradient || opacity * item.fillColor.alpha * 255 < threshold || item.getCrossings().length) return null;
    const [x, y, w, h] = v.viewBox;
    const path = item.clone({ insert: false });
    path.flatten(0.25 * Math.min(w / width, h / height));
    const ring = path.segments.map(({ point }) => {
      const p = item.localToGlobal(point);
      return [(p.x - x) * width / w, (p.y - y) * height / h];
    });
    return ring.every(([a, b]) => a >= -0.5 && b >= -0.5 && a <= width + 0.5 && b <= height + 0.5) ? ring : null;
  } catch {
    return null;
  } finally {
    v?.scope.project.remove();
  }
}

/** The drawing as SVG text again, with the same viewBox and pixel size. */
export function saveVector(v) {
  const [x, y, w, h] = v.viewBox;
  const text = v.scope.project.exportSVG({ asString: true, precision: 3, bounds: new paper.Rectangle(x, y, w, h) });
  const dom = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  dom.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
  dom.setAttribute('width', String(v.width));
  dom.setAttribute('height', String(v.height));
  dom.setAttribute('preserveAspectRatio', 'none');
  return new XMLSerializer().serializeToString(dom);
}

/**
 * Draws the drawing at `scale` pixels per image pixel into `target` (a canvas, resized to fit), or
 * into a new canvas. Returns the canvas.
 */
export function drawVector(v, scale = 1, target = document.createElement('canvas')) {
  const W = Math.max(1, Math.round(v.width * scale));
  const H = Math.max(1, Math.round(v.height * scale));
  const view = v.scope.view;
  view.viewSize = new paper.Size(W, H);
  const [x, y, w, h] = v.viewBox;
  view.matrix = new paper.Matrix(W / w, 0, 0, H / h, -x * (W / w), -y * (H / h));
  view.update();
  if (target.width !== W) target.width = W;
  if (target.height !== H) target.height = H;
  const ctx = target.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(view.element, 0, 0);
  return target;
}
