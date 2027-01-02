// SPDX-License-Identifier: MIT OR Apache-2.0
// Atlas pages for skeleton exports, from RGBA pixels with the project's packing options (see
// PACK_DEFAULTS in core/atlas.js): images scaled, trimmed and stored once, laid out by
// atlaslayout.js (rectangles or mesh outlines), then the pages finished: bleed, duplicate padding,
// premultiplied alpha, pixel format and debug outlines. No DOM, so the editor and the `rigby` CLI
// write the same atlas.

import { atlasFilter, readPackOptions, scaleSuffix, writeAtlas, writeLegacyAtlas } from '../core/atlas.js';
import { sequenceFrameName } from '../core/sequence.js';
import { layoutAtlas } from './atlaslayout.js';
import { encodeJpeg } from './jpeg.js';

// ---- mesh outlines ------------------------------------------------------------------------------

/** The convex hull of points [[x, y], ...] (monotone chain), counter-clockwise. */
export function convexHull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (const q of p.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * Images that only meshes draw, with the outline those meshes use: Map(image name -> convex hull in
 * image UVs, [[u, v], ...]). An image also drawn by a region attachment or a sequence is left out
 * (it needs its whole rectangle). Polygon packing packs these by their outline.
 */
export function imageHulls(doc) {
  const whole = new Set();
  const uvs = new Map();
  const visit = (slot, a) => {
    const type = a.type ?? 'region';
    if (type !== 'region' && type !== 'mesh' && type !== 'linkedmesh') return;
    if (a.sequence) {
      for (let i = 0; i < (a.sequence.count ?? 1); i++) whole.add(sequenceFrameName(a, i));
      return;
    }
    if (type === 'region') return whole.add(a.image);
    const source = type === 'mesh' ? a : doc.meshSource(slot, a);
    if (!source?.uvs?.length) return whole.add(a.image);
    const list = uvs.get(a.image) ?? [];
    for (let i = 0; i + 1 < source.uvs.length; i += 2) list.push([source.uvs[i], source.uvs[i + 1]]);
    uvs.set(a.image, list);
  };
  doc.slots.forEach((s, i) => s.attachments.forEach((a) => visit(i, a)));
  for (const skin of doc.skins) for (const e of skin.slots) e.attachments.forEach((a) => visit(e.slot, a));
  const out = new Map();
  for (const [name, list] of uvs) if (!whole.has(name) && list.length >= 3) out.set(name, convexHull(list));
  return out;
}

/**
 * The part of each image that meshes map onto: Map(image name -> [u0, v0, u1, v1] in image UVs).
 * Trimming keeps it, because a mesh reaching into a transparent border still needs that border.
 */
export function meshUvBounds(doc) {
  const out = new Map();
  const visit = (slot, a) => {
    if (a.sequence || (a.type !== 'mesh' && a.type !== 'linkedmesh')) return;
    const source = a.type === 'mesh' ? a : doc.meshSource(slot, a);
    if (!source?.uvs?.length) return;
    const b = out.get(a.image) ?? [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 1 < source.uvs.length; i += 2) {
      b[0] = Math.min(b[0], source.uvs[i]);
      b[1] = Math.min(b[1], source.uvs[i + 1]);
      b[2] = Math.max(b[2], source.uvs[i]);
      b[3] = Math.max(b[3], source.uvs[i + 1]);
    }
    out.set(a.image, b);
  };
  doc.slots.forEach((s, i) => s.attachments.forEach((a) => visit(i, a)));
  for (const skin of doc.skins) for (const e of skin.slots) e.attachments.forEach((a) => visit(e.slot, a));
  return out;
}

/** A convex polygon clipped to [0, w] x [0, h]. */
function clipToRect(poly, w, h) {
  let out = poly;
  const edges = [
    (p) => p[0] >= 0,
    (p) => p[0] <= w,
    (p) => p[1] >= 0,
    (p) => p[1] <= h,
  ];
  const cut = [
    (a, b) => (0 - a[0]) / (b[0] - a[0]),
    (a, b) => (w - a[0]) / (b[0] - a[0]),
    (a, b) => (0 - a[1]) / (b[1] - a[1]),
    (a, b) => (h - a[1]) / (b[1] - a[1]),
  ];
  for (let e = 0; e < 4 && out.length; e++) {
    const next = [];
    for (let k = 0; k < out.length; k++) {
      const a = out[k];
      const b = out[(k + 1) % out.length];
      const ina = edges[e](a);
      const inb = edges[e](b);
      if (ina) next.push(a);
      if (ina !== inb) {
        const t = cut[e](a, b);
        next.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }
    }
    out = next;
  }
  return out;
}

// ---- one image ----------------------------------------------------------------------------------

/**
 * Resizes RGBA pixels by `scale` (below 1): area averaging in premultiplied alpha (no dark edges),
 * bilinear, Catmull-Rom bicubic, Lanczos 3, or the nearest pixel (pixel art).
 * Returns straight-alpha { width, height, data }.
 */
function resize({ width, height, data }, scale, nearest, filter = 'smooth') {
  const w = Math.max(1, Math.round(width * scale));
  const hh = Math.max(1, Math.round(height * scale));
  if (nearest) {
    const out = new Uint8ClampedArray(w * hh * 4);
    for (let y = 0; y < hh; y++) {
      const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / hh));
      for (let x = 0; x < w; x++) {
        const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / w));
        out.set(data.subarray((sy * width + sx) * 4, (sy * width + sx) * 4 + 4), (y * w + x) * 4);
      }
    }
    return { width: w, height: hh, data: out };
  }
  const pre = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const a = data[i * 4 + 3] / 255;
    pre[i * 4] = data[i * 4] * a;
    pre[i * 4 + 1] = data[i * 4 + 1] * a;
    pre[i * 4 + 2] = data[i * 4 + 2] * a;
    pre[i * 4 + 3] = data[i * 4 + 3];
  }
  // Each output pixel covers [k * step, (k + 1) * step) of the input, fractions at the ends.
  const spans = (from, to) => {
    const step = from / to;
    return Array.from({ length: to }, (_, k) => {
      const s0 = k * step;
      const s1 = Math.min(from, (k + 1) * step);
      const taps = [];
      for (let s = Math.floor(s0); s < s1; s++) taps.push([s, (Math.min(s + 1, s1) - Math.max(s, s0)) / (s1 - s0)]);
      return taps;
    });
  };
  // Stretch the reconstruction kernel when reducing, and normalize cropped edge kernels.
  const kernelSpans = (from, to) => Array.from({ length: to }, (_, k) => {
    const step = from / to;
    const center = (k + 0.5) * step - 0.5;
    const radius = filter === 'bilinear' ? 1 : filter === 'bicubic' ? 2 : 3;
    const taps = [];
    for (let s = Math.max(0, Math.ceil(center - radius * step)); s <= Math.min(from - 1, Math.floor(center + radius * step)); s++) {
      const x = Math.abs((s - center) / step);
      let weight;
      if (filter === 'bilinear') weight = Math.max(0, 1 - x);
      else if (filter === 'bicubic') weight = x < 1 ? 1.5 * x ** 3 - 2.5 * x ** 2 + 1 : x < 2 ? -0.5 * x ** 3 + 2.5 * x ** 2 - 4 * x + 2 : 0;
      else {
        const t = Math.PI * x;
        weight = t === 0 ? 1 : 3 * Math.sin(t) * Math.sin(t / 3) / (t * t);
      }
      taps.push([s, weight]);
    }
    const total = taps.reduce((sum, tap) => sum + tap[1], 0);
    return taps.map(([s, weight]) => [s, weight / total]);
  });
  const xs = (filter === 'smooth' ? spans : kernelSpans)(width, w);
  const ys = (filter === 'smooth' ? spans : kernelSpans)(height, hh);
  const row = new Float32Array(w * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < w; x++) {
      for (const [sx, f] of xs[x]) for (let c = 0; c < 4; c++) row[(y * w + x) * 4 + c] += pre[(y * width + sx) * 4 + c] * f;
    }
  }
  const acc = new Float32Array(w * hh * 4);
  for (let y = 0; y < hh; y++) {
    for (const [sy, f] of ys[y]) for (let i = 0; i < w * 4; i++) acc[y * w * 4 + i] += row[sy * w * 4 + i] * f;
  }
  const out = new Uint8ClampedArray(w * hh * 4);
  for (let i = 0; i < w * hh; i++) {
    const rawAlpha = acc[i * 4 + 3];
    const a = filter !== 'smooth' ? Math.max(0, Math.min(255, rawAlpha)) : rawAlpha;
    const k = a > 0 ? 255 / a : 0;
    for (let c = 0; c < 3; c++) {
      const channel = acc[i * 4 + c];
      out[i * 4 + c] = Math.round((filter !== 'smooth' ? Math.max(0, Math.min(a, channel)) : channel) * k);
    }
    out[i * 4 + 3] = Math.round(a);
  }
  return { width: w, height: hh, data: out };
}

/** The smallest rectangle holding every pixel with alpha above `threshold`, or null. */
function opaqueBounds({ width, height, data }, threshold) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

function crop({ width, data }, r) {
  const out = new Uint8ClampedArray(r.width * r.height * 4);
  for (let y = 0; y < r.height; y++) out.set(data.subarray(((r.y + y) * width + r.x) * 4, ((r.y + y) * width + r.x + r.width) * 4), y * r.width * 4);
  return out;
}

/**
 * One image as it goes into the atlas: scaled, then trimmed (strip X / Y above the alpha
 * threshold), or with polygon packing and a mesh `hull` (image UVs) cut to the outline's box.
 * Returns { width, height, data, hull, offsetX, offsetY, originalWidth, originalHeight }, offsets as
 * the atlas format has them (from the left and from the bottom of the scaled image) and `hull` in
 * the cut image's pixels. A fully transparent image keeps one pixel.
 */
export function prepareImage(image, options, { hull = null, uvBox = null, nearest = false } = {}) {
  const o = readPackOptions(options);
  let img = { width: image.width, height: image.height, data: image.data };
  if (o.scale !== 1) img = resize(img, o.scale, o.resample === 'nearest' || (o.resample === 'auto' && nearest), o.resample === 'auto' ? 'smooth' : o.resample);
  const W = img.width;
  const H = img.height;
  let box = { x: 0, y: 0, width: W, height: H };
  let poly = null;
  if (hull && o.packing === 'polygons') {
    const pts = clipToRect(hull.map(([u, v]) => [u * W, v * H]), W, H);
    if (pts.length >= 3) {
      // The outline's box, a pixel wider for texture filtering.
      const x0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0]))) - 1);
      const y0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1]))) - 1);
      const x1 = Math.min(W, Math.ceil(Math.max(...pts.map((p) => p[0]))) + 1);
      const y1 = Math.min(H, Math.ceil(Math.max(...pts.map((p) => p[1]))) + 1);
      box = { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
      poly = pts.map(([x, y]) => [x - x0, y - y0]);
    }
  } else if (o.stripX || o.stripY) {
    let b = opaqueBounds(img, o.alphaThreshold) ?? { x: 0, y: 0, width: 1, height: 1 };
    if (uvBox) {
      // Never cut into what a mesh maps onto.
      const x0 = Math.max(0, Math.min(b.x, Math.floor(uvBox[0] * W)));
      const y0 = Math.max(0, Math.min(b.y, Math.floor(uvBox[1] * H)));
      const x1 = Math.min(W, Math.max(b.x + b.width, Math.ceil(uvBox[2] * W)));
      const y1 = Math.min(H, Math.max(b.y + b.height, Math.ceil(uvBox[3] * H)));
      b = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    }
    if (o.stripX) [box.x, box.width] = [b.x, b.width];
    if (o.stripY) [box.y, box.height] = [b.y, b.height];
  }
  if (box.width !== W || box.height !== H) img = { width: box.width, height: box.height, data: crop(img, box) };
  return { width: img.width, height: img.height, data: img.data, hull: poly, offsetX: box.x, offsetY: H - box.y - box.height, originalWidth: W, originalHeight: H };
}

/** A key for identical prepared images (same size, offsets, outline and pixels). */
function aliasKey(it) {
  let h = 2166136261;
  for (let i = 0; i < it.data.length; i++) h = Math.imul(h ^ it.data[i], 16777619);
  return `${it.width}x${it.height}:${it.offsetX},${it.offsetY},${it.originalWidth},${it.originalHeight}:${h >>> 0}:${JSON.stringify(it.hull)}`;
}
const sameData = (a, b) => a.data.length === b.data.length && a.data.every((v, i) => v === b.data[i]);

// ---- pages --------------------------------------------------------------------------------------

/** Copies each region's pixels into the page (turned for rotated regions, outline-only for polygons). */
function compose(page, byName) {
  const { width: W, height: H } = page;
  const data = new Uint8ClampedArray(W * H * 4);
  for (const r of page.regions) {
    const img = byName.get(r.name);
    const w = img.width;
    for (let iy = 0; iy < img.height; iy++) {
      for (let ix = 0; ix < w; ix++) {
        const fx = r.rotate ? iy : ix;
        const fy = r.rotate ? w - 1 - ix : iy;
        if (r.spans) {
          const s = r.spans[fy];
          if (!s || fx < s[0] || fx >= s[1]) continue;
        }
        const px = r.x + fx;
        const py = r.y + fy;
        if (px < 0 || py < 0 || px >= W || py >= H) continue;
        const si = (iy * w + ix) * 4;
        data.set(img.data.subarray(si, si + 4), (py * W + px) * 4);
      }
    }
  }
  return data;
}

/** Repeats each rectangle region's edge pixels into half the padding around it. */
function duplicatePadding(page, data, o) {
  const { width: W, height: H } = page;
  const ex = Math.floor(o.paddingX / 2);
  const ey = Math.floor(o.paddingY / 2);
  const copy = (from, to) => data.copyWithin(to * 4, from * 4, from * 4 + 4);
  for (const r of page.regions) {
    if (r.spans) continue;
    const fw = r.rotate ? r.height : r.width;
    const fh = r.rotate ? r.width : r.height;
    for (let y = r.y; y < r.y + fh; y++) {
      for (let k = 1; k <= ex; k++) {
        if (r.x - k >= 0) copy(y * W + r.x, y * W + r.x - k);
        if (r.x + fw - 1 + k < W) copy(y * W + r.x + fw - 1, y * W + r.x + fw - 1 + k);
      }
    }
    const x0 = Math.max(0, r.x - ex);
    const x1 = Math.min(W, r.x + fw + ex);
    for (let k = 1; k <= ey; k++) {
      if (r.y - k >= 0) data.copyWithin(((r.y - k) * W + x0) * 4, (r.y * W + x0) * 4, (r.y * W + x1) * 4);
      if (r.y + fh - 1 + k < H) data.copyWithin(((r.y + fh - 1 + k) * W + x0) * 4, ((r.y + fh - 1) * W + x0) * 4, ((r.y + fh - 1) * W + x1) * 4);
    }
  }
}

/** Gives fully transparent pixels the colour of their visible neighbours (alpha stays 0). */
function bleed(page, data, passes) {
  const { width: W, height: H } = page;
  let known = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) known[i] = data[i * 4 + 3] > 0 ? 1 : 0;
  for (let pass = 0; pass < passes; pass++) {
    const next = known.slice();
    let changed = false;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (known[i]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H || !known[ny * W + nx]) continue;
            const j = (ny * W + nx) * 4;
            r += data[j];
            g += data[j + 1];
            b += data[j + 2];
            n++;
          }
        }
        if (!n) continue;
        data[i * 4] = r / n;
        data[i * 4 + 1] = g / n;
        data[i * 4 + 2] = b / n;
        next[i] = 1;
        changed = true;
      }
    }
    known = next;
    if (!changed) break;
  }
}

/** Rounds the pixels to `format`, as an engine would store them. */
function quantize(data, format) {
  const q = (v, bits) => Math.round((Math.round((v * ((1 << bits) - 1)) / 255) * 255) / ((1 << bits) - 1));
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    const l = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    let out;
    if (format === 'RGBA4444') out = [q(r, 4), q(g, 4), q(b, 4), q(a, 4)];
    else if (format === 'RGB888') out = [r, g, b, 255];
    else if (format === 'RGB565') out = [q(r, 5), q(g, 6), q(b, 5), 255];
    else if (format === 'LuminanceAlpha') out = [l, l, l, a];
    else if (format === 'Alpha') out = [255, 255, 255, a];
    else if (format === 'Intensity') out = [l, l, l, l];
    else return;
    data.set(out, i);
  }
}

/** Outlines every region's rectangle in magenta, just outside it where there is room. */
function debugOutlines(page, data) {
  const { width: W, height: H } = page;
  const dot = (x, y) => x >= 0 && y >= 0 && x < W && y < H && data.set([255, 0, 255, 255], (y * W + x) * 4);
  for (const r of page.regions) {
    const fw = r.rotate ? r.height : r.width;
    const fh = r.rotate ? r.width : r.height;
    const x0 = r.x > 0 ? r.x - 1 : r.x;
    const y0 = r.y > 0 ? r.y - 1 : r.y;
    const x1 = r.x + fw < W ? r.x + fw : r.x + fw - 1;
    const y1 = r.y + fh < H ? r.y + fh : r.y + fh - 1;
    for (let x = x0; x <= x1; x++) dot(x, y0), dot(x, y1);
    for (let y = y0; y <= y1; y++) dot(x0, y), dot(x1, y);
  }
}

/**
 * Packs `images` ([{ name, width, height, data (RGBA), hull?, uvBox? (image UVs, see imageHulls and
 * meshUvBounds) }]) into atlas pages with
 * the packing `options`, at `options.scale`. `ctx`: { nearest (the project is pixel art), max ({
 * width, height } page limit, for tests) }. Returns [{ width, height, data (RGBA), regions }], regions
 * ready for writeAtlas (bounds, offsets, rotate, index -1), sorted by name.
 */
export function packAtlas(images, options, ctx = {}) {
  const o = readPackOptions(options);
  // Any page size from code (the saved options offer only PACK_SIZES).
  const max = ctx.max ?? (Number.isInteger(options?.maxSize) && options.maxSize > 0 ? { width: options.maxSize, height: options.maxSize } : null);
  const run = (scale) => {
    const opts = { ...o, scale };
    const items = images.map((img) => ({ name: img.name, ...prepareImage(img, opts, { hull: img.hull, uvBox: img.uvBox, nearest: ctx.nearest }) }));
    // Identical images are stored once; the others point at the same pixels.
    const first = new Map();
    const alias = new Map();
    if (o.alias) {
      for (const it of items) {
        const key = aliasKey(it);
        const same = (first.get(key) ?? []).find((f) => sameData(f, it));
        if (same) alias.set(it.name, same.name);
        else first.set(key, [...(first.get(key) ?? []), it]);
      }
    }
    const unique = items.filter((it) => !alias.has(it.name));
    const pages = layoutAtlas(unique, o, max);
    return { items, alias, pages };
  };
  let packed = run(o.scale);
  if (o.autoScale && packed.pages.length > 1) {
    // The largest scale (to 1%) that fits one page.
    let lo = 0.05;
    let hi = o.scale;
    let fit = null;
    for (let k = 0; k < 8 && hi - lo > 0.01; k++) {
      const mid = (lo + hi) / 2;
      const r = run(mid);
      if (r.pages.length === 1) [lo, fit] = [mid, r];
      else hi = mid;
    }
    if (!fit && run(0.05).pages.length === 1) fit = run(0.05);
    if (fit) packed = fit;
  }
  const byName = new Map(packed.items.map((it) => [it.name, it]));
  return packed.pages.map((page) => {
    const data = compose(page, byName);
    if (o.bleed && !o.pma) bleed(page, data, Math.max(2, o.paddingX, o.paddingY));
    if (o.duplicatePadding) duplicatePadding(page, data, o);
    if (o.pma) {
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        data[i] = Math.round((data[i] * a) / 255);
        data[i + 1] = Math.round((data[i + 1] * a) / 255);
        data[i + 2] = Math.round((data[i + 2] * a) / 255);
      }
    }
    quantize(data, o.outputFormat === 'jpg' ? 'RGB888' : o.pixelFormat);
    if (o.debug) debugOutlines(page, data);
    const region = (r, name) => {
      const it = byName.get(r.name);
      return { name, x: r.x, y: r.y, width: it.width, height: it.height, rotate: r.rotate, offsetX: it.offsetX, offsetY: it.offsetY, originalWidth: it.originalWidth, originalHeight: it.originalHeight, index: -1 };
    };
    const regions = page.regions.flatMap((r) => [region(r, r.name), ...[...packed.alias].filter(([, to]) => to === r.name).map(([from]) => region(r, from))]);
    regions.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { width: page.width, height: page.height, data, regions };
  });
}

/**
 * Every atlas an export writes: the main one, then one per extra scale. Returns [{ suffix, scale,
 * pages }] (suffix '' for the main atlas, `@0.5x` for the others).
 */
export function atlasSets(images, options, ctx = {}) {
  const o = readPackOptions(options);
  const opts = { ...o, ...(options?.maxSize ? { maxSize: options.maxSize } : {}) };
  return [
    { suffix: '', scale: o.scale, pages: packAtlas(images, opts, ctx) },
    ...o.extraScales.map((scale) => ({ suffix: scaleSuffix(scale), scale, pages: packAtlas(images, { ...opts, scale, autoScale: false }, ctx) })),
  ];
}

/** The page entry writeAtlas takes for packed page `page` saved as `name`. */
export function atlasPage(name, page, options, projectFilter = 'linear') {
  const o = readPackOptions(options);
  const [min, mag] = atlasFilter(projectFilter);
  return {
    name,
    width: page.width,
    height: page.height,
    format: o.outputFormat === 'jpg' ? 'RGB888' : o.pixelFormat,
    filter: [o.filterMin === 'auto' ? min : o.filterMin, o.filterMag === 'auto' ? mag : o.filterMag],
    repeat: o.repeat,
    pma: o.pma,
    regions: page.regions,
  };
}

/** The atlas text for `pages`: the old format for JSON 3.8 exports (legacy 'auto') or when asked. */
export function atlasText(pages, options, version = '4.3') {
  const o = readPackOptions(options);
  const legacy = o.legacy === 'on' || (o.legacy === 'auto' && version === '3.8');
  return legacy ? writeLegacyAtlas(pages) : writeAtlas(pages);
}

/** The extension of the page images: 'png' or 'jpg'. */
export const pageExtension = (options) => (readPackOptions(options).outputFormat === 'jpg' ? 'jpg' : 'png');

/** A page's image file bytes: JPEG here, PNG through `encodePng` (the caller's encoder). */
export function encodePage(page, options, encodePng) {
  const o = readPackOptions(options);
  return o.outputFormat === 'jpg' ? encodeJpeg(page, o.jpegQuality) : encodePng(page);
}

/**
 * The atlas pages the options would make, from the images' sizes and outlines (before trimming and
 * storing identical images once, which only make pages smaller): { pages, width, height } of the
 * first page, or { error }. `items`: [{ name, width, height, hull? (image UVs) }].
 */
export function estimateAtlas(items, options) {
  const o = readPackOptions(options);
  if (!items.length) return { pages: 0, width: 0, height: 0 };
  const sized = items.map(({ name, width, height, hull }) => {
    const w = Math.max(1, Math.round(width * o.scale));
    const h = Math.max(1, Math.round(height * o.scale));
    if (!hull || o.packing !== 'polygons') return { name, width: w, height: h };
    const pts = clipToRect(hull.map(([u, v]) => [u * w, v * h]), w, h);
    if (pts.length < 3) return { name, width: w, height: h };
    const x0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0]))) - 1);
    const y0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1]))) - 1);
    const x1 = Math.min(w, Math.ceil(Math.max(...pts.map((p) => p[0]))) + 1);
    const y1 = Math.min(h, Math.ceil(Math.max(...pts.map((p) => p[1]))) + 1);
    return { name, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0), hull: pts.map(([x, y]) => [x - x0, y - y0]) };
  });
  try {
    const pages = layoutAtlas(sized, o);
    return { pages: pages.length, width: pages[0].width, height: pages[0].height };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * The files of one atlas set for an export whose path without extension is `base`: { atlas,
 * pages } (`hero.atlas`, `hero.png`, `hero_2.png`, ..., or `hero@0.5x.atlas`, `hero@0.5x.png`, ...).
 */
export function atlasFiles(base, suffix, pageCount, options) {
  const o = readPackOptions(options);
  const ext = pageExtension(o);
  return {
    atlas: `${base}${suffix}.${o.atlasExtension}`,
    pages: Array.from({ length: pageCount }, (_, i) => `${base}${suffix}${i ? `_${i + 1}` : ''}.${ext}`),
  };
}
