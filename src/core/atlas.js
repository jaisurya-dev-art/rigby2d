// SPDX-License-Identifier: MIT OR Apache-2.0
// Texture atlas text files (the widely used ".atlas" text format).
//
// A file is a list of pages separated by blank lines. Each page starts with its image file name,
// followed by "key: value" header lines, then regions: a name line followed by "key: value" lines.
// Both the current format (bounds/offsets) and the legacy one (xy/size/orig/offset) are read.
//
// Assumptions to verify against real exports: `bounds`/`size` hold the region's unrotated size,
// and a region with `rotate: 90` (or `true`) is stored in the page rotated 90° counter-clockwise.

/**
 * @typedef {{ name: string, index: number, x: number, y: number, width: number, height: number,
 *   rotate: number, offsetX: number, offsetY: number, originalWidth: number, originalHeight: number,
 *   split: number[]|null, pad: number[]|null, extra: Record<string, string> }} AtlasRegion
 * @typedef {{ name: string, width: number, height: number, format: string, filter: string[],
 *   repeat: string, pma: boolean, scale: number|null, regions: AtlasRegion[], extra: Record<string, string> }} AtlasPage
 */

const ints = (v) => v.split(',').map((s) => Number(s.trim()));

/** Parses atlas text. Returns { pages }. */
export function parseAtlas(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const pages = [];
  let page = null;
  let region = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      page = null;
      region = null;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 0) {
      if (!page) {
        page = { name: line, width: 0, height: 0, format: 'RGBA8888', filter: ['Nearest', 'Nearest'], repeat: 'none', pma: false, scale: null, regions: [], extra: {} };
        pages.push(page);
      } else {
        region = { name: line, index: -1, x: 0, y: 0, width: 0, height: 0, rotate: 0, offsetX: 0, offsetY: 0, originalWidth: -1, originalHeight: -1, split: null, pad: null, extra: {} };
        page.regions.push(region);
      }
      continue;
    }
    if (!page) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (region) readRegionField(region, key, value);
    else readPageField(page, key, value);
  }
  for (const p of pages) {
    for (const r of p.regions) {
      if (r.originalWidth < 0) r.originalWidth = r.width;
      if (r.originalHeight < 0) r.originalHeight = r.height;
    }
  }
  return { pages };
}

function readPageField(page, key, value) {
  switch (key) {
    case 'size':
      [page.width, page.height] = ints(value);
      break;
    case 'format':
      page.format = value;
      break;
    case 'filter':
      page.filter = value.split(',').map((s) => s.trim());
      break;
    case 'repeat':
      page.repeat = value;
      break;
    case 'pma':
      page.pma = value === 'true';
      break;
    case 'scale':
      page.scale = Number(value);
      break;
    default:
      page.extra[key] = value;
  }
}

function readRegionField(r, key, value) {
  switch (key) {
    case 'bounds':
      [r.x, r.y, r.width, r.height] = ints(value);
      break;
    case 'offsets':
      [r.offsetX, r.offsetY, r.originalWidth, r.originalHeight] = ints(value);
      break;
    case 'xy':
      [r.x, r.y] = ints(value);
      break;
    case 'size':
      [r.width, r.height] = ints(value);
      break;
    case 'orig':
      [r.originalWidth, r.originalHeight] = ints(value);
      break;
    case 'offset':
      [r.offsetX, r.offsetY] = ints(value);
      break;
    case 'rotate':
      r.rotate = value === 'true' ? 90 : value === 'false' ? 0 : Number(value) || 0;
      break;
    case 'index':
      r.index = Number(value);
      break;
    case 'split':
      r.split = ints(value);
      break;
    case 'pad':
      r.pad = ints(value);
      break;
    default:
      r.extra[key] = value;
  }
}

/**
 * Where a region's pixels are: `src` is the rectangle occupied in the page image (rotated
 * footprint) and `dst` where the unrotated packed image goes inside a canvas of the original
 * size (y down, whitespace restored).
 */
export function regionPlacement(r) {
  const swap = Math.abs(r.rotate % 180) === 90;
  return {
    src: { x: r.x, y: r.y, width: swap ? r.height : r.width, height: swap ? r.width : r.height },
    dst: { x: r.offsetX, y: r.originalHeight - r.height - r.offsetY, width: r.width, height: r.height },
    rotate: r.rotate,
    originalWidth: r.originalWidth,
    originalHeight: r.originalHeight,
  };
}

/** The page `filter` (min, mag) for a project texture filter ('linear' or 'nearest'). */
export function atlasFilter(textureFilter) {
  return textureFilter === 'nearest' ? ['Nearest', 'Nearest'] : ['Linear', 'Linear'];
}

/**
 * The project texture filter of an atlas: 'nearest' when every page samples Nearest, else 'linear'.
 * Pages are judged by their first (min) filter, as the runtimes do. A page without a filter line is
 * Nearest by the format's default.
 */
export function textureFilterOf(pages) {
  return pages.length && pages.every((p) => p.filter?.[0]?.startsWith('Nearest')) ? 'nearest' : 'linear';
}

/** Writes pages in the current atlas format. */
export function writeAtlas(pages) {
  const out = [];
  for (const p of pages) {
    if (out.length) out.push('');
    out.push(p.name, `size: ${p.width}, ${p.height}`);
    if (p.format && p.format !== 'RGBA8888') out.push(`format: ${p.format}`);
    out.push(`filter: ${(p.filter ?? ['Linear', 'Linear']).join(', ')}`);
    if (p.repeat && p.repeat !== 'none') out.push(`repeat: ${p.repeat}`);
    if (p.pma) out.push('pma: true');
    if (p.scale) out.push(`scale: ${p.scale}`);
    for (const [k, v] of Object.entries(p.extra ?? {})) out.push(`${k}: ${v}`);
    for (const r of p.regions) {
      out.push(r.name, `bounds: ${r.x}, ${r.y}, ${r.width}, ${r.height}`);
      const ow = r.originalWidth ?? r.width;
      const oh = r.originalHeight ?? r.height;
      if (r.offsetX || r.offsetY || ow !== r.width || oh !== r.height) out.push(`offsets: ${r.offsetX ?? 0}, ${r.offsetY ?? 0}, ${ow}, ${oh}`);
      if (r.rotate) out.push(`rotate: ${r.rotate}`);
      if (r.index !== undefined && r.index !== -1) out.push(`index: ${r.index}`);
      if (r.split) out.push(`split: ${r.split.join(', ')}`);
      if (r.pad) out.push(`pad: ${r.pad.join(', ')}`);
      for (const [k, v] of Object.entries(r.extra ?? {})) out.push(`${k}: ${v}`);
    }
  }
  return out.join('\n') + '\n';
}

/**
 * How a skeleton export packs its atlas (saved with the project as `atlasPacking`), matching what
 * texture packers offer. Pages: `maxWidth` / `maxHeight`, `minWidth` / `minHeight`, `pot` (power-of-two
 * sides), `multipleOf4`, `square`. Packing: `packing` ('rectangles', or 'polygons': images only drawn
 * by meshes are packed by their outline), `rotation` (images may be turned 90°), `effort` ('fast',
 * 'normal', 'best'). Regions: `stripX` / `stripY` (trim transparent columns / rows), `alphaThreshold`
 * (alpha at or below it counts as transparent for trimming), `alias` (identical images stored once).
 * Padding: `paddingX` / `paddingY` between images, `edgePadding` (also at the page edges),
 * `duplicatePadding` (edge pixels repeated into the padding), `bleed` (transparent pixels take
 * their neighbours' colour). Output: `scale` (1 = as drawn: attachments keep their size, only the
 * textures shrink), `extraScales` (more atlases at other scales, `name@0.5x.atlas`), `resample`
 * ('auto', 'smooth', 'nearest', 'bilinear', 'bicubic', 'lanczos3'), `autoScale` (shrink until everything fits one page), `pma`,
 * `outputFormat` ('png' / 'jpg'), `jpegQuality`, `pixelFormat`, `filterMin` / `filterMag` ('auto'
 * follows the project's texture filter), `repeat`, `atlasExtension` ('atlas' / 'atlas.txt'),
 * `legacy` ('auto': the old atlas format for JSON 3.8 exports, 'on', 'off'), `debug` (region
 * outlines drawn into the pages).
 */
export const PACK_DEFAULTS = Object.freeze({
  maxWidth: 8192,
  maxHeight: 8192,
  minWidth: 16,
  minHeight: 16,
  pot: true,
  multipleOf4: false,
  square: false,
  packing: 'rectangles',
  rotation: false,
  effort: 'normal',
  stripX: false,
  stripY: false,
  alphaThreshold: 0,
  alias: true,
  paddingX: 2,
  paddingY: 2,
  edgePadding: true,
  duplicatePadding: false,
  bleed: false,
  scale: 1,
  extraScales: Object.freeze([]),
  resample: 'auto',
  autoScale: false,
  pma: false,
  outputFormat: 'png',
  jpegQuality: 90,
  pixelFormat: 'RGBA8888',
  filterMin: 'auto',
  filterMag: 'auto',
  repeat: 'none',
  atlasExtension: 'atlas',
  legacy: 'auto',
  debug: false,
});
export const PACK_SIZES = Object.freeze([16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384]);
export const PACK_CHOICES = Object.freeze({
  packing: ['rectangles', 'polygons'],
  effort: ['fast', 'normal', 'best'],
  resample: ['auto', 'smooth', 'nearest', 'bilinear', 'bicubic', 'lanczos3'],
  outputFormat: ['png', 'jpg'],
  pixelFormat: ['RGBA8888', 'RGBA4444', 'RGB888', 'RGB565', 'LuminanceAlpha', 'Alpha', 'Intensity'],
  filterMin: ['auto', 'Nearest', 'Linear', 'MipMap', 'MipMapNearestNearest', 'MipMapLinearNearest', 'MipMapNearestLinear', 'MipMapLinearLinear'],
  filterMag: ['auto', 'Nearest', 'Linear'],
  repeat: ['none', 'x', 'y', 'xy'],
  atlasExtension: ['atlas', 'atlas.txt'],
  legacy: ['auto', 'on', 'off'],
});

/** Packing options from saved data: anything missing or out of range falls back to the default. */
export function readPackOptions(o) {
  const d = PACK_DEFAULTS;
  const out = { ...d, extraScales: [] };
  if (!o || typeof o !== 'object') return out;
  // Names from the first version of the options.
  const src = { ...o };
  if (src.maxSize !== undefined) src.maxWidth = src.maxHeight = src.maxSize;
  if (src.padding !== undefined) src.paddingX = src.paddingY = src.padding;
  if (src.trim !== undefined) src.stripX = src.stripY = src.trim;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  for (const k of ['maxWidth', 'maxHeight', 'minWidth', 'minHeight']) if (PACK_SIZES.includes(src[k])) out[k] = src[k];
  out.minWidth = Math.min(out.minWidth, out.maxWidth);
  out.minHeight = Math.min(out.minHeight, out.maxHeight);
  for (const k of ['pot', 'multipleOf4', 'square', 'rotation', 'stripX', 'stripY', 'alias', 'edgePadding', 'duplicatePadding', 'bleed', 'autoScale', 'pma', 'debug']) if (typeof src[k] === 'boolean') out[k] = src[k];
  for (const [k, list] of Object.entries(PACK_CHOICES)) if (list.includes(src[k])) out[k] = src[k];
  if (int(src.alphaThreshold, 0, 254)) out.alphaThreshold = src.alphaThreshold;
  if (int(src.paddingX, 0, 32)) out.paddingX = src.paddingX;
  if (int(src.paddingY, 0, 32)) out.paddingY = src.paddingY;
  if (int(src.jpegQuality, 1, 100)) out.jpegQuality = src.jpegQuality;
  const scaleOk = (v) => Number.isFinite(v) && v >= 0.05 && v <= 1;
  if (scaleOk(src.scale)) out.scale = src.scale;
  if (Array.isArray(src.extraScales)) out.extraScales = [...new Set(src.extraScales.filter(scaleOk))].filter((v) => v !== out.scale).slice(0, 4);
  return out;
}

/** Whether `o` are the default packing options. */
export const isDefaultPacking = (o) => JSON.stringify(readPackOptions(o)) === JSON.stringify(readPackOptions(null));

/** The suffix of an extra scale's files: `@0.5x`. */
export const scaleSuffix = (scale) => `@${Number(scale.toFixed(3))}x`;

/**
 * Writes pages in the old atlas format (xy / size / orig / offset), which runtimes for skeleton
 * JSON 3.8 read. Region `size` is the unrotated packed size, as in the current format.
 */
export function writeLegacyAtlas(pages) {
  const out = [];
  for (const p of pages) {
    out.push('', p.name, `size: ${p.width},${p.height}`, `format: ${p.format ?? 'RGBA8888'}`, `filter: ${(p.filter ?? ['Linear', 'Linear']).join(',')}`, `repeat: ${p.repeat ?? 'none'}`);
    if (p.pma) out.push('pma: true');
    for (const r of p.regions) {
      out.push(
        r.name,
        `  rotate: ${r.rotate ? (r.rotate === 90 ? 'true' : r.rotate) : 'false'}`,
        `  xy: ${r.x}, ${r.y}`,
        `  size: ${r.width}, ${r.height}`,
        `  orig: ${r.originalWidth ?? r.width}, ${r.originalHeight ?? r.height}`,
        `  offset: ${r.offsetX ?? 0}, ${r.offsetY ?? 0}`,
        `  index: ${r.index ?? -1}`,
      );
    }
  }
  return out.join('\n') + '\n';
}
