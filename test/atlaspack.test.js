// Atlas packing for skeleton exports (editor/atlaspack.js, atlaslayout.js, jpeg.js, core/atlas.js):
// every texture packer option, read back as the runtimes read atlases, and a render of a real rig
// from its exported atlas compared with a render from its own images.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PACK_DEFAULTS, parseAtlas, readPackOptions, regionPlacement, writeAtlas } from '../src/core/atlas.js';
import { atlasLookup, imageLookup, drawSkeletonGeometry } from '../src/core/draw.js';
import { makeAttachment, Skeleton, makeSlot } from '../src/core/model.js';
import { Pose } from '../src/core/pose.js';
import { exportWithAtlas } from '../src/cli/project.js';
import { fitPage, layoutAtlas } from '../src/editor/atlaslayout.js';
import { atlasFiles, atlasPage, atlasSets, atlasText, encodePage, estimateAtlas, imageHulls, meshUvBounds, packAtlas, prepareImage } from '../src/editor/atlaspack.js';
import { unpackAtlas } from '../src/editor/defold.js';
import { encodeJpeg } from '../src/editor/jpeg.js';
import { SoftRenderer } from '../src/editor/raster.js';
import { decodePng, encodePng } from '../src/mcp/png.js';
import { loadProject } from '../src/mcp/tools.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const opts = (o = {}) => readPackOptions({ ...o });

/** A `width` x `height` image filled by `px(x, y)` -> [r, g, b, a]. */
function image(name, width, height, px) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(px(x, y), (y * width + x) * 4);
  return { name, width, height, data };
}
const pixel = (img, x, y) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
const footprint = (r) => regionPlacement(r).src;
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const gradient = (name, w, h) => image(name, w, h, (x, y) => [(x * 37) % 256, (y * 53) % 256, (x * y) % 256, 255]);

/** Writes `pages` as atlas text, parses it and unpacks every image as the runtimes place it. */
function roundTrip(pages, options) {
  const atlas = parseAtlas(atlasText(pages.map((p, i) => atlasPage(`p${i}.png`, p, options)), options));
  const tex = new Map(pages.map((p, i) => [`p${i}.png`, p]));
  return { atlas, images: unpackAtlas(atlas, tex) };
}
const sameImage = (got, want) => assert.deepEqual([...got.rgba], [...want.data], `${want.name} differs`);

function checkLayout(pages, o) {
  for (const p of pages) {
    const rects = p.regions.map((r) => ({ name: r.name, ...footprint(r) }));
    rects.forEach((a, i) => {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= p.width && a.y + a.height <= p.height, `${a.name} leaves the page`);
      for (const b of rects.slice(i + 1)) if (a.x !== b.x || a.y !== b.y) assert.ok(!overlaps(a, b), `${a.name} overlaps ${b.name}`);
    });
    assert.ok(p.width <= o.maxWidth && p.height <= o.maxHeight);
  }
}

// A dot of colour in a transparent frame, off center, and some solid images.
const dot = () => image('dot', 10, 8, (x, y) => (x >= 3 && x <= 5 && y >= 2 && y <= 4 ? [200, 40, 90, 255] : [0, 0, 0, 0]));
const set = () => [dot(), gradient('block', 6, 5), gradient('tall', 7, 30), gradient('wide', 40, 9), gradient('sq', 16, 16)];

test('the default options pack power-of-two pages that read back pixel for pixel', () => {
  const o = opts();
  const pages = packAtlas(set(), o);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].width, 64);
  assert.equal(pages[0].height, 64);
  checkLayout(pages, o);
  const text = writeAtlas([atlasPage('p.png', pages[0], o)]);
  assert.ok(!/offsets|pma|rotate/.test(text), text);
  const { images } = roundTrip(pages, o);
  for (const img of set()) sameImage(images.get(img.name), img);
});

test('rotation turns images to fit and the runtimes turn them back', () => {
  const o = opts({ rotation: true, maxWidth: 64, maxHeight: 256 });
  const long = gradient('long', 200, 20);
  assert.throws(() => packAtlas([long], opts({ maxWidth: 64, maxHeight: 256 })), /bigger than an atlas page/);
  const pages = packAtlas([long, ...set()], o);
  const r = pages[0].regions.find((x) => x.name === 'long');
  assert.equal(r.rotate, 90);
  checkLayout(pages, o);
  const { atlas, images } = roundTrip(pages, o);
  assert.equal(atlas.pages[0].regions.find((x) => x.name === 'long').rotate, 90);
  for (const img of [long, ...set()]) sameImage(images.get(img.name), img);
});

test('stripping trims columns and rows separately, above the alpha threshold', () => {
  const faint = image('faint', 12, 10, (x, y) => (x === 0 ? [9, 9, 9, 2] : x >= 4 && x <= 6 && y >= 3 && y <= 5 ? [10, 200, 30, 255] : [0, 0, 0, 0]));
  const both = prepareImage(faint, { stripX: true, stripY: true, alphaThreshold: 3 });
  assert.deepEqual([both.width, both.height, both.offsetX, both.offsetY, both.originalWidth, both.originalHeight], [3, 3, 4, 4, 12, 10]);
  const xOnly = prepareImage(faint, { stripX: true });
  assert.deepEqual([xOnly.width, xOnly.height, xOnly.offsetX], [7, 10, 0]); // the faint column counts at threshold 0
  const yOnly = prepareImage(faint, { stripY: true, alphaThreshold: 3 });
  assert.deepEqual([yOnly.width, yOnly.height, yOnly.offsetY], [12, 3, 4]);
  const o = opts({ stripX: true, stripY: true });
  const { images } = roundTrip(packAtlas([dot(), gradient('block', 6, 5)], o), o);
  sameImage(images.get('dot'), dot());
  // Trimming never cuts into what a mesh maps onto.
  const kept = prepareImage(dot(), { stripX: true, stripY: true }, { uvBox: [0.1, 0, 0.9, 0.5] });
  assert.deepEqual([kept.offsetX, kept.width], [1, 8]);
  assert.equal(kept.height, 5); // rows 0..4: the UVs reach the top, the dot reaches row 4
});

for (const filter of ['bilinear', 'bicubic', 'lanczos3']) test(`${filter} preserves constant colors, alpha and atlas round trips`, () => {
  const o = opts({ scale: 0.75, resample: filter, pot: false });
  assert.equal(o.resample, filter);
  const solid = image('solid', 13, 9, () => [70, 120, 200, 180]);
  const scaled = prepareImage(solid, o);
  assert.deepEqual([scaled.width, scaled.height], [10, 7]);
  for (let y = 0; y < scaled.height; y++) for (let x = 0; x < scaled.width; x++)
    assert.deepEqual(pixel(scaled, x, y), [70, 120, 200, 180]);
  const edge = image('edge', 17, 7, (x) => x < 8 ? [255, 40, 0, 255] : [0, 0, 255, 0]);
  const filtered = prepareImage(edge, o);
  for (let y = 0; y < filtered.height; y++) for (let x = 0; x < filtered.width; x++) {
    const [r, g, b, a] = pixel(filtered, x, y);
    if (a > 0) { assert.ok(r >= 254 && g >= 39 && g <= 41); assert.equal(b, 0); }
    else assert.deepEqual([r, g, b], [0, 0, 0]);
  }
  const checker = image('checker', 31, 17, (x, y) => (x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255]);
  assert.notDeepEqual([...prepareImage(checker, o).data], [...prepareImage(checker, { ...o, resample: 'smooth' }).data]);
  const { images } = roundTrip(packAtlas([solid, edge], o), o);
  sameImage(images.get('solid'), scaled);
  sameImage(images.get('edge'), filtered);
});

test('scaling: smooth without dark edges, nearest for pixel art, offsets in scaled pixels', () => {
  const half = image('half', 4, 2, (x) => (x < 2 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
  const s = prepareImage(half, { scale: 0.5 });
  assert.deepEqual([s.width, s.height], [2, 1]);
  assert.deepEqual(pixel(s, 0, 0), [255, 0, 0, 255]);
  const edge = prepareImage(image('edge', 2, 1, (x) => (x ? [0, 0, 0, 0] : [255, 0, 0, 255])), { scale: 0.5 });
  assert.deepEqual(pixel(edge, 0, 0), [255, 0, 0, 128]);
  const checker = image('c', 4, 4, (x, y) => ((x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  assert.deepEqual(pixel(prepareImage(checker, { scale: 0.5 }), 0, 0), [128, 128, 128, 255]);
  const sharp = pixel(prepareImage(checker, { scale: 0.5, resample: 'nearest' }), 0, 0);
  assert.ok(sharp[0] === 0 || sharp[0] === 255);
  assert.deepEqual(pixel(prepareImage(checker, { scale: 0.5 }, { nearest: true }), 0, 0), sharp); // auto follows the project
  const both = prepareImage(dot(), { scale: 0.5, stripX: true, stripY: true });
  assert.deepEqual([both.originalWidth, both.originalHeight], [5, 4]);
});

test('identical images are stored once and share their pixels', () => {
  const o = opts();
  const pages = packAtlas([gradient('a', 20, 20), gradient('b', 20, 20), gradient('c', 21, 20)], o);
  const [a, b, c] = ['a', 'b', 'c'].map((n) => pages[0].regions.find((r) => r.name === n));
  assert.deepEqual([a.x, a.y], [b.x, b.y]);
  assert.notDeepEqual([a.x, a.y], [c.x, c.y]);
  const apart = packAtlas([gradient('a', 20, 20), gradient('b', 20, 20)], opts({ alias: false }))[0].regions;
  assert.notDeepEqual([apart[0].x, apart[0].y], [apart[1].x, apart[1].y]);
});

test('page shapes: power of two, multiple of 4, square, minimum and maximum sizes', () => {
  assert.deepEqual(fitPage(100, 30, opts()), { width: 128, height: 32 });
  assert.deepEqual(fitPage(100, 30, opts({ pot: false, multipleOf4: true })), { width: 100, height: 32 });
  assert.deepEqual(fitPage(101, 30, opts({ pot: false, multipleOf4: true, square: true })), { width: 104, height: 104 });
  assert.deepEqual(fitPage(10, 10, opts({ minWidth: 256, minHeight: 64 })), { width: 256, height: 64 });
  assert.equal(fitPage(600, 10, opts({ maxWidth: 512 })), null);
  // Rounding up stops at the limit when the content fits it.
  assert.deepEqual(fitPage(550, 10, opts(), 600, 600), { width: 600, height: 16 });
  const items = Array.from({ length: 30 }, (_, k) => ({ name: `i${k}`, width: 20 + ((k * 37) % 90), height: 15 + ((k * 53) % 70) }));
  for (const o of [opts({ pot: false }), opts({ square: true }), opts({ pot: false, multipleOf4: true }), opts({ rotation: true, effort: 'best' }), opts({ effort: 'fast' })]) {
    const pages = layoutAtlas(items, o);
    checkLayout(pages, o);
    for (const p of pages) {
      if (o.pot) assert.equal(p.width & (p.width - 1), 0);
      if (o.multipleOf4) assert.equal(p.width % 4, 0);
      if (o.square) assert.equal(p.width, p.height);
    }
  }
  // More pages when one is not enough, each within the limits.
  const big = Array.from({ length: 10 }, (_, k) => ({ name: `b${k}`, width: 300, height: 300 }));
  const pages = layoutAtlas(big, opts({ maxWidth: 1024, maxHeight: 1024 }));
  assert.equal(pages.length, 2);
  checkLayout(pages, opts({ maxWidth: 1024, maxHeight: 1024 }));
});

test('padding X and Y, edge padding, duplicate padding and bleed', () => {
  const items = [{ name: 'a', width: 10, height: 10 }, { name: 'b', width: 10, height: 10 }];
  const gap = (o) => {
    const [r1, r2] = layoutAtlas(items, o)[0].regions;
    return { dx: Math.abs(r1.x - r2.x) - 10, dy: Math.abs(r1.y - r2.y) - 10, edge: Math.min(r1.x, r1.y, r2.x, r2.y) };
  };
  const wide = gap(opts({ pot: false, paddingX: 6, paddingY: 1 }));
  assert.ok(wide.dx === 6 || wide.dy === 1, JSON.stringify(wide));
  assert.ok(wide.edge >= 1);
  assert.equal(gap(opts({ pot: false, edgePadding: false })).edge, 0);

  const o = opts({ paddingX: 4, paddingY: 4, duplicatePadding: true });
  const page = packAtlas([gradient('g', 6, 6)], o)[0];
  const r = page.regions[0];
  const at = (x, y) => [...page.data.subarray((y * page.width + x) * 4, (y * page.width + x) * 4 + 4)];
  assert.deepEqual(at(r.x - 1, r.y + 2), at(r.x, r.y + 2));
  assert.deepEqual(at(r.x - 2, r.y - 2), at(r.x, r.y));
  assert.deepEqual(at(r.x - 3, r.y + 2), [0, 0, 0, 0]); // half the padding each

  const bled = packAtlas([image('red', 4, 4, () => [255, 0, 0, 255])], opts({ bleed: true }))[0];
  const br = bled.regions[0];
  const px = (y, x) => [...bled.data.subarray((y * bled.width + x) * 4, (y * bled.width + x) * 4 + 4)];
  assert.deepEqual(px(br.y, br.x + 4), [255, 0, 0, 0]);
  assert.deepEqual(px(br.y, br.x + 5), [255, 0, 0, 0]);
});

test('premultiplied alpha, pixel formats, JPG pages and debug outlines', () => {
  const soft = image('soft', 2, 1, () => [200, 100, 50, 128]);
  const pma = opts({ pma: true });
  const page = packAtlas([soft], pma)[0];
  const r = page.regions[0];
  const at = (p, x, y) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];
  assert.deepEqual(at(page, r.x, r.y), [100, 50, 25, 128]);
  assert.equal(parseAtlas(writeAtlas([atlasPage('p.png', page, pma)])).pages[0].pma, true);

  const q = packAtlas([soft], opts({ pixelFormat: 'RGBA4444' }))[0];
  assert.deepEqual(at(q, r.x, r.y), [204, 102, 51, 136]);
  assert.match(writeAtlas([atlasPage('p.png', q, opts({ pixelFormat: 'RGBA4444' }))]), /format: RGBA4444/);
  assert.deepEqual(at(packAtlas([soft], opts({ pixelFormat: 'RGB565' }))[0], r.x, r.y).slice(3), [255]);

  const jpg = opts({ outputFormat: 'jpg', jpegQuality: 80 });
  const files = atlasFiles('out/hero', '', 2, jpg);
  assert.deepEqual(files, { atlas: 'out/hero.atlas', pages: ['out/hero.jpg', 'out/hero_2.jpg'] });
  const bytes = encodePage(packAtlas([gradient('g', 20, 20)], jpg)[0], jpg, encodePng);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.deepEqual([...bytes.subarray(-2)], [0xff, 0xd9]);
  assert.match(writeAtlas([atlasPage('p.jpg', q, jpg)]), /format: RGB888/);
  assert.ok(encodeJpeg(gradient('g', 64, 64), 30).length < encodeJpeg(gradient('g', 64, 64), 95).length);

  const dbg = packAtlas([gradient('g', 6, 6)], opts({ debug: true }))[0];
  const dr = dbg.regions[0];
  assert.deepEqual(at(dbg, dr.x - 1, dr.y - 1), [255, 0, 255, 255]);
});

test('runtime settings, atlas extension and the old atlas format for JSON 3.8', () => {
  const o = opts({ filterMin: 'MipMapLinearLinear', filterMag: 'Linear', repeat: 'xy', atlasExtension: 'atlas.txt' });
  const page = packAtlas([gradient('g', 8, 8)], o)[0];
  const parsed = parseAtlas(atlasText([atlasPage('p.png', page, o)], o)).pages[0];
  assert.deepEqual(parsed.filter, ['MipMapLinearLinear', 'Linear']);
  assert.equal(parsed.repeat, 'xy');
  assert.equal(atlasFiles('hero', '', 1, o).atlas, 'hero.atlas.txt');
  assert.deepEqual(atlasPage('p.png', page, opts(), 'nearest').filter, ['Nearest', 'Nearest']);

  const rot = opts({ rotation: true, maxWidth: 64, maxHeight: 256, stripX: true, stripY: true });
  const pages = packAtlas([gradient('long', 200, 20), dot()], rot);
  const legacy = atlasText(pages.map((p, i) => atlasPage(`p${i}.png`, p, rot)), rot, '3.8');
  assert.match(legacy, /^\np0\.png\nsize: \d+,\d+\nformat: RGBA8888/);
  assert.match(legacy, /long\n {2}rotate: true\n {2}xy: /);
  assert.match(legacy, /orig: 10, 8\n {2}offset: 3, 3/);
  assert.doesNotMatch(legacy, /bounds:/);
  assert.match(atlasText(pages.map((p, i) => atlasPage(`p${i}.png`, p, rot)), rot, '4.2'), /bounds:/);
  assert.doesNotMatch(atlasText(pages.map((p, i) => atlasPage(`p${i}.png`, p, rot)), { ...rot, legacy: 'off' }, '3.8'), /xy:/);
  // Read back, the old format places every image the same.
  const atlas = parseAtlas(legacy);
  const images = unpackAtlas(atlas, new Map(pages.map((p, i) => [`p${i}.png`, p])));
  sameImage(images.get('long'), gradient('long', 200, 20));
  sameImage(images.get('dot'), dot());
});

test('extra scales and auto scale', () => {
  const imgs = [gradient('a', 40, 40), gradient('b', 30, 50)];
  const sets = atlasSets(imgs, { extraScales: [0.5] });
  assert.deepEqual(sets.map((s) => s.suffix), ['', '@0.5x']);
  assert.equal(sets[1].pages[0].regions.find((r) => r.name === 'a').width, 20);
  assert.deepEqual(atlasFiles('hero', sets[1].suffix, 1, opts()).pages, ['hero@0.5x.png']);
  const many = Array.from({ length: 8 }, (_, k) => gradient(`m${k}`, 100 + k, 100));
  assert.ok(packAtlas(many, opts({ maxWidth: 256, maxHeight: 256 })).length > 1);
  const fit = packAtlas(many, opts({ maxWidth: 256, maxHeight: 256, autoScale: true }));
  assert.equal(fit.length, 1);
  assert.ok(fit[0].regions[0].originalWidth < 100);
});

test('polygon packing: outlines may share boxes but never pixels', () => {
  // Diagonal bands: side by side they interlock, so their boxes overlap.
  const inBand = (x, y) => Math.abs(x - y) <= 14;
  const band = (name, k) => ({
    name,
    width: 60,
    height: 60,
    data: image(name, 60, 60, (x, y) => (inBand(x, y) ? [x * 4, y * 4, k * 20, 255] : [0, 0, 0, 0])).data,
    hull: [[0, 0], [15, 0], [60, 45], [60, 60], [45, 60], [0, 15]].map(([x, y]) => [x / 60, y / 60]),
  });
  const items = Array.from({ length: 12 }, (_, k) => band(`t${k}`, k));
  const poly = opts({ packing: 'polygons', pot: false, rotation: true });
  const rect = opts({ pot: false, rotation: true });
  const pp = packAtlas(items, poly);
  const pr = packAtlas(items, rect);
  const area = (pages) => pages.reduce((n, p) => n + p.width * p.height, 0);
  assert.ok(area(pp) < area(pr) * 0.85, `${area(pp)} vs ${area(pr)}`);
  // Every image's visible pixels read back exactly, wherever the boxes overlap.
  const { images } = roundTrip(pp, poly);
  for (const it of items) {
    const got = images.get(it.name).rgba;
    for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) {
      if (!inBand(x, y)) continue;
      const i = (y * 60 + x) * 4;
      assert.deepEqual([...got.subarray(i, i + 4)], [...it.data.subarray(i, i + 4)], `${it.name} at ${x},${y}`);
    }
  }
  // Images without an outline are plain rectangles; never worse than rectangle packing.
  const plain = set();
  assert.ok(area(packAtlas(plain, opts({ packing: 'polygons', pot: false }))) <= area(packAtlas(plain, opts({ pot: false }))));
  assert.equal(estimateAtlas(items, poly).pages, 1);
});

test('mesh outlines: only images that meshes alone draw, from every mesh using them', () => {
  const sk = new Skeleton();
  const slot = makeSlot('s', 0);
  const mesh = (name, image, uvs) => ({ name, type: 'mesh', image, uvs, triangles: [0, 1, 2], vertices: uvs.map((v) => v * 10), hull: uvs.length / 2, color: [1, 1, 1, 1] });
  slot.attachments.push(mesh('m1', 'leaf', [0.1, 0.1, 0.9, 0.2, 0.5, 0.9]), mesh('m2', 'leaf', [0.0, 0.5, 0.2, 0.6, 0.3, 0.7]), mesh('m3', 'both', [0, 0, 1, 0, 1, 1]));
  slot.attachments.push(makeAttachment('r', 'both', { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0 }, 10, 10));
  slot.attachments.push({ name: 'l', type: 'linkedmesh', image: 'skin', parent: 'm1', color: [1, 1, 1, 1] });
  sk.slots.push(slot);
  const hulls = imageHulls(sk);
  assert.deepEqual([...hulls.keys()].sort(), ['leaf', 'skin']);
  assert.equal(hulls.get('leaf').length, 4); // (0.0,0.5) joins the first triangle's hull
  assert.deepEqual(meshUvBounds(sk).get('both'), [0, 0, 1, 1]);
  assert.deepEqual(meshUvBounds(sk).get('leaf'), [0, 0.1, 0.9, 0.9]);
});

test('packing options: saved only when changed, old names read, bad values ignored', () => {
  const sk = new Skeleton();
  assert.deepEqual(sk.atlasPacking, readPackOptions(null));
  assert.equal(sk.toObject().atlasPacking, undefined);
  sk.atlasPacking = opts({ scale: 0.5, rotation: true, packing: 'polygons', extraScales: [0.25], outputFormat: 'jpg' });
  const back = Skeleton.fromObject(JSON.parse(JSON.stringify(sk.toObject())));
  assert.deepEqual(back.atlasPacking, sk.atlasPacking);
  const old = readPackOptions({ maxSize: 2048, padding: 4, trim: true });
  assert.deepEqual([old.maxWidth, old.maxHeight, old.paddingX, old.paddingY, old.stripX, old.stripY], [2048, 2048, 4, 4, true, true]);
  assert.deepEqual(readPackOptions({ scale: 3, paddingX: -1, maxWidth: 1000, rotation: 'yes', packing: 'circles', extraScales: [2, 'x'] }), readPackOptions(null));
  assert.deepEqual(Object.keys(readPackOptions(null)), Object.keys(PACK_DEFAULTS));
});

test('a real rig renders the same from its packed atlas as from its own images', async () => {
  const input = path.join(REPO, 'branding/rigbytron/rigbytron.rigby');
  const p = await loadProject(input);
  const tex = new Map(p.images.map((n) => [n, { ...decodePng(p.entries.get(`images/${n}.png`)), pma: false }]));
  const pose = new Pose(p.doc);
  pose.setToSetup(p.doc);
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  drawSkeletonGeometry(p.doc, pose, imageLookup(tex), (e, bl, pos) => {
    for (let i = 0; i < pos.length; i += 2) [b[0], b[1], b[2], b[3]] = [Math.min(b[0], pos[i]), Math.min(b[1], pos[i + 1]), Math.max(b[2], pos[i]), Math.max(b[3], pos[i + 1])];
  });
  const scale = Math.max(b[2] - b[0], b[3] - b[1]) / 300;
  const W = Math.ceil((b[2] - b[0]) / scale) + 2;
  const H = Math.ceil((b[3] - b[1]) / scale) + 2;
  const render = (lookup) => {
    const r = new SoftRenderer(W, H, { x0: b[0] - scale, y1: b[3] + scale, scale });
    r.drawSkeleton(p.doc, pose, lookup);
    return r.resolve();
  };
  const want = render(imageLookup(tex));
  for (const packing of [{ rotation: true, pot: false, stripX: true, stripY: true }, { packing: 'polygons', rotation: true, duplicatePadding: true, pma: true }]) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigby-atlas-'));
    await exportWithAtlas(input, path.join(dir, 'rt.json'), { packing });
    const atlas = parseAtlas(await fs.readFile(path.join(dir, 'rt.atlas'), 'utf8'));
    const pages = new Map();
    for (const pg of atlas.pages) pages.set(pg.name, { ...decodePng(await fs.readFile(path.join(dir, pg.name))), pma: pg.pma });
    const got = render(atlasLookup(atlas, (pg) => pages.get(pg.name)));
    let off = 0;
    let sum = 0;
    for (let i = 0; i < want.length; i += 4) {
      let d = 0;
      for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(want[i + k] - got[i + k]));
      if (d > 24) off++;
      sum += d;
    }
    assert.ok(off / (W * H) < 0.001, `${JSON.stringify(packing)}: ${off} pixels off`);
    assert.ok(sum / (W * H) < 0.5, `${JSON.stringify(packing)}: mean ${sum / (W * H)}`);
  }
});
