// SPDX-License-Identifier: MIT OR Apache-2.0
// Atlas pages for skeleton exports, from RGBA pixels with the project's packing options (see
// PACK_DEFAULTS in core/atlas.js): scaled, trimmed and premultiplied images packed into pages.
// No DOM, so the editor and the `rigby` CLI write the same atlas.

import { readPackOptions } from '../core/atlas.js';
import { packPages } from './pack.js';

/**
 * Resizes RGBA pixels by `scale` (below 1) with area averaging in premultiplied alpha, so
 * transparent pixels don't darken the edges. Returns { width, height, data } premultiplied, as
 * floats 0..255.
 */
function resample({ width, height, data }, scale) {
  const w = Math.max(1, Math.round(width * scale));
  const hh = Math.max(1, Math.round(height * scale));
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
  const xs = spans(width, w);
  const ys = spans(height, hh);
  const row = new Float32Array(w * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < w; x++) {
      for (const [sx, f] of xs[x]) {
        for (let c = 0; c < 4; c++) row[(y * w + x) * 4 + c] += pre[(y * width + sx) * 4 + c] * f;
      }
    }
  }
  const out = new Float32Array(w * hh * 4);
  for (let y = 0; y < hh; y++) {
    for (const [sy, f] of ys[y]) {
      for (let i = 0; i < w * 4; i++) out[y * w * 4 + i] += row[sy * w * 4 + i] * f;
    }
  }
  return { width: w, height: hh, data: out };
}

/** Premultiplied float pixels as 8-bit RGBA: kept premultiplied (`pma`) or back to straight alpha. */
function toBytes({ width, height, data }, pma) {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const a = data[i * 4 + 3];
    const k = pma ? 1 : a > 0 ? 255 / a : 0;
    out[i * 4] = Math.round(data[i * 4] * k);
    out[i * 4 + 1] = Math.round(data[i * 4 + 1] * k);
    out[i * 4 + 2] = Math.round(data[i * 4 + 2] * k);
    out[i * 4 + 3] = Math.round(a);
  }
  return out;
}

/** 8-bit straight alpha to premultiplied, rounding as the runtimes' loaders do. */
function premultiply(data) {
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    out[i] = Math.round((data[i] * a) / 255);
    out[i + 1] = Math.round((data[i + 1] * a) / 255);
    out[i + 2] = Math.round((data[i + 2] * a) / 255);
    out[i + 3] = a;
  }
  return out;
}

/** The smallest rectangle holding every visible pixel, or null when there is none. */
function opaqueBounds({ width, height, data }) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue;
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
 * One image as it goes into the atlas: scaled, then trimmed. Returns { width, height, data,
 * offsetX, offsetY, originalWidth, originalHeight } (offsets as the atlas format has them: from the
 * left and from the bottom of the scaled image). A fully transparent image keeps one pixel.
 */
export function prepareImage(image, options) {
  const o = readPackOptions(options);
  let img = { width: image.width, height: image.height, data: image.data };
  if (o.scale !== 1) {
    const r = resample(img, o.scale);
    img = { width: r.width, height: r.height, data: toBytes(r, o.pma) };
  } else if (o.pma) img = { ...img, data: premultiply(img.data) };
  const full = { width: img.width, height: img.height };
  let box = { x: 0, y: 0, width: img.width, height: img.height };
  if (o.trim) {
    box = opaqueBounds(img) ?? { x: 0, y: 0, width: 1, height: 1 };
    if (box.width !== img.width || box.height !== img.height) img = { width: box.width, height: box.height, data: crop(img, box) };
  }
  return { width: img.width, height: img.height, data: img.data, offsetX: box.x, offsetY: full.height - box.y - box.height, originalWidth: full.width, originalHeight: full.height };
}

/**
 * Packs `images` ([{ name, width, height, data (RGBA) }]) into atlas pages with the packing
 * `options`. Returns [{ width, height, data (RGBA), regions }], regions ready for writeAtlas
 * (bounds, offsets, rotate 0, index -1).
 */
export function packAtlas(images, options) {
  const o = readPackOptions(options);
  // Any page size from code (the saved options offer only PACK_SIZES).
  const max = Number.isInteger(options?.maxSize) && options.maxSize > 0 ? options.maxSize : o.maxSize;
  const items = images.map((img) => ({ name: img.name, ...prepareImage(img, o) }));
  const byName = new Map(items.map((i) => [i.name, i]));
  return packPages(items, { max, padding: o.padding, pot: o.pot, square: o.square }).map(({ width, height, regions }) => {
    const data = new Uint8ClampedArray(width * height * 4);
    const out = regions.map((r) => {
      const img = byName.get(r.name);
      for (let y = 0; y < img.height; y++) data.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), ((r.y + y) * width + r.x) * 4);
      return { ...r, offsetX: img.offsetX, offsetY: img.offsetY, originalWidth: img.originalWidth, originalHeight: img.originalHeight, rotate: 0, index: -1 };
    });
    return { width, height, data, regions: out };
  });
}

/** The page entry writeAtlas takes for packed page `page` saved as `name`. */
export function atlasPage(name, page, filter, options) {
  return { name, width: page.width, height: page.height, filter, pma: readPackOptions(options).pma, regions: page.regions };
}

/**
 * The atlas pages the options would make, from the images' sizes (before trimming, which only
 * makes pages smaller): { pages, width, height } of the first page, or { error }.
 */
export function estimateAtlas(sizes, options) {
  const o = readPackOptions(options);
  const items = sizes.map(({ name, width, height }) => ({ name, width: Math.max(1, Math.round(width * o.scale)), height: Math.max(1, Math.round(height * o.scale)) }));
  if (!items.length) return { pages: 0, width: 0, height: 0 };
  try {
    const pages = packPages(items, { max: o.maxSize, padding: o.padding, pot: o.pot, square: o.square });
    return { pages: pages.length, width: pages[0].width, height: pages[0].height };
  } catch (e) {
    return { error: e.message };
  }
}
