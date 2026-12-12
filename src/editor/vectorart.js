// SPDX-License-Identifier: MIT OR Apache-2.0
// Vector art in the editor. An image can keep the SVG it was drawn from (doc.images[].vector, work
// files only): the editor draws it again from that source as sharp as the viewport or a render needs,
// and edits change the source. Exports and runtimes only ever see the pixels, so a rig plays the same
// everywhere and the file format is unchanged.

/** The largest side a vector image is drawn at for the screen (texture limits and memory). */
export const VECTOR_MAX_SIDE = 4096;

/** Draws SVG text into a new canvas of `width`×`height` pixels. */
export async function rasterizeSvg(text, width, height) {
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** SVG text with its root's viewBox and pixel size set (the drawing stretched to fill it). */
export function svgWithView(text, viewBox, width, height) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  svg.setAttribute('viewBox', viewBox.map((v) => +v.toFixed(4)).join(' '));
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('preserveAspectRatio', 'none');
  return new XMLSerializer().serializeToString(svg);
}

/**
 * The resolution (a power of two, 1 to 16) to draw a vector image at so it stays sharp on screen:
 * screen pixels per image pixel (`density`), rounded up, without passing VECTOR_MAX_SIDE.
 */
export function vectorScale(density, width, height) {
  let k = 1;
  while (k < 16 && k < density - 1e-6) k *= 2;
  while (k > 1 && Math.max(width, height) * k > VECTOR_MAX_SIDE) k /= 2;
  return k;
}

/** Largest posed edge per source pixel. A mesh may stretch differently in each triangle. */
export function vectorDensities(doc, pose, zoom) {
  const sizes = new Map(doc.images.filter((i) => i.vector).map((i) => [i.name, i]));
  const densities = new Map();
  if (!sizes.size) return densities;
  for (const q of pose.quads(doc)) {
    const img = sizes.get(q.image);
    if (!img) continue;
    const indices = q.triangles ?? [0, 1, 2, 0, 2, 3];
    let density = densities.get(q.image) ?? 0;
    for (let i = 0; i < indices.length; i++) {
      const a = indices[i], b = indices[i % 3 === 2 ? i - 2 : i + 1];
      const len = Math.hypot((q.uvs[a][0] - q.uvs[b][0]) * img.width, (q.uvs[a][1] - q.uvs[b][1]) * img.height);
      if (len > 1e-6) density = Math.max(density, zoom * Math.hypot(q.positions[a][0] - q.positions[b][0], q.positions[a][1] - q.positions[b][1]) / len);
    }
    densities.set(q.image, density);
  }
  return densities;
}

/**
 * Keeps vector images sharp in the viewport: after the zoom settles, draws every image that has a
 * vector source again at the resolution the zoom needs (images.display() then gives that copy, which
 * the viewport uses; get() keeps the image's own size for exports, meshes and picking).
 */
export class VectorResolution {
  constructor(app) {
    this.app = app;
    this.timer = null;
    this.drawn = new Map(); // image name -> "scale|source" last drawn
    this.busy = false;
  }

  /** Call on every frame; it waits for the view to settle before drawing anything. */
  update() {
    const app = this.app;
    const zoom = (app.view?.zoom ?? 1) * (globalThis.devicePixelRatio || 1);
    const key = `${zoom.toFixed(3)}|${app.version}`;
    if (key === this.key) return;
    this.key = key;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(zoom), 180);
  }

  async refresh(density) {
    if (this.busy) {
      this.again = density;
      return;
    }
    this.busy = true;
    try {
      const { doc, images } = this.app;
      // Reuse the displayed pose. Evaluating a fresh one here could advance physics.
      const view = this.app.viewport;
      const sizes = view?.lastPoseDoc === doc && view.lastPose ? vectorDensities(doc, view.lastPose, density) : new Map();
      let drew = false;
      for (const img of doc.images) {
        if (!img.vector) {
          if (images.hires.has(img.name)) {
            images.setDisplay(img.name, null);
            drew = true;
          }
          continue;
        }
        const k = vectorScale(sizes.get(img.name) ?? density, img.width, img.height);
        const want = `${k}|${img.vector.length}|${hash(img.vector)}`;
        if (this.drawn.get(img.name) === want && images.hires.has(img.name)) continue;
        const previous = images.display(img.name);
        // While the picker or a drawing gesture is active, the preview is newer than the SVG.
        if (this.app.vectorTool?.buffers.includes(previous)) continue;
        const source = img.vector;
        const canvas = await rasterizeSvg(source, img.width * k, img.height * k).catch(() => null);
        // A gesture or undo can supersede this async decode.
        if (!canvas || doc !== this.app.doc || img.vector !== source || images.display(img.name) !== previous) continue;
        images.setDisplay(img.name, canvas);
        this.drawn.set(img.name, want);
        drew = true;
      }
      if (drew) this.app.changed({ pose: true });
    } finally {
      this.busy = false;
      if (this.again !== undefined) {
        const d = this.again;
        this.again = undefined;
        this.refresh(d);
      }
    }
  }
}

/** A short string hash (FNV-1a), to tell edited sources apart. */
export function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
