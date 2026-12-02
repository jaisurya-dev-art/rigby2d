// Atlas packing options for skeleton exports (editor/atlaspack.js, pack.js, core/atlas.js): scale,
// trim, premultiplied alpha, padding and page shapes, read back as the runtimes read them.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PACK_DEFAULTS, parseAtlas, readPackOptions, writeAtlas } from '../src/core/atlas.js';
import { Skeleton } from '../src/core/model.js';
import { atlasPage, estimateAtlas, packAtlas, prepareImage } from '../src/editor/atlaspack.js';
import { unpackAtlas } from '../src/editor/defold.js';
import { nextPowerOfTwo, pack, packPages } from '../src/editor/pack.js';

/** A `width` x `height` image filled by `px(x, y)` -> [r, g, b, a]. */
function image(name, width, height, px) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(px(x, y), (y * width + x) * 4);
  return { name, width, height, data };
}
const pixel = (img, x, y) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Writes `pages` as atlas text, parses it and unpacks every image as the runtimes place it. */
function roundTrip(pages, options) {
  const atlas = parseAtlas(writeAtlas(pages.map((p, i) => atlasPage(`p${i}.png`, p, ['Linear', 'Linear'], options))));
  const tex = new Map(pages.map((p, i) => [`p${i}.png`, p]));
  return { atlas, images: unpackAtlas(atlas, tex) };
}

// A dot of colour in a transparent frame, off center, and a solid block.
const dot = () => image('dot', 10, 8, (x, y) => (x >= 3 && x <= 5 && y >= 2 && y <= 4 ? [200, 40, 90, 255] : [0, 0, 0, 0]));
const block = () => image('block', 6, 5, (x, y) => [x * 40, y * 50, 120, 255]);

test('the default options pack as exports always have', () => {
  const pages = packAtlas([dot(), block()], PACK_DEFAULTS);
  assert.equal(pages.length, 1);
  const sizes = [{ name: 'dot', width: 10, height: 8 }, { name: 'block', width: 6, height: 5 }];
  const old = pack(sizes);
  assert.equal(pages[0].width, old.width);
  assert.equal(pages[0].height, old.height);
  assert.deepEqual(pages[0].regions.map(({ name, x, y, width, height }) => ({ name, x, y, width, height })), old.regions);
  // No offsets or pma line: the atlas text is what it was.
  const text = writeAtlas([atlasPage('p.png', pages[0], ['Linear', 'Linear'], PACK_DEFAULTS)]);
  assert.ok(!/offsets|pma|rotate/.test(text), text);
  const { images } = roundTrip(pages, PACK_DEFAULTS);
  assert.deepEqual([...images.get('dot').rgba], [...dot().data]);
  assert.deepEqual([...images.get('block').rgba], [...block().data]);
});

test('trimming packs the visible part and the runtimes put it back in place', () => {
  const t = prepareImage(dot(), { trim: true });
  assert.deepEqual([t.width, t.height, t.offsetX, t.offsetY, t.originalWidth, t.originalHeight], [3, 3, 3, 3, 10, 8]);
  const options = { ...PACK_DEFAULTS, trim: true };
  const pages = packAtlas([dot(), block()], options);
  const { atlas, images } = roundTrip(pages, options);
  const region = atlas.pages[0].regions.find((r) => r.name === 'dot');
  assert.deepEqual([region.width, region.height, region.offsetX, region.offsetY, region.originalWidth, region.originalHeight], [3, 3, 3, 3, 10, 8]);
  assert.deepEqual([...images.get('dot').rgba], [...dot().data]);
  assert.deepEqual([...images.get('block').rgba], [...block().data]);
  // An image with nothing visible keeps one pixel and its full size.
  const empty = prepareImage(image('e', 4, 4, () => [0, 0, 0, 0]), { trim: true });
  assert.deepEqual([empty.width, empty.height, empty.originalWidth, empty.originalHeight], [1, 1, 4, 4]);
});

test('scaling shrinks the images without dark edges, and the atlas keeps the scaled size', () => {
  // Left half opaque red, right half transparent black: averaging must not darken the red.
  const half = image('half', 4, 2, (x) => (x < 2 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
  const s = prepareImage(half, { scale: 0.5 });
  assert.deepEqual([s.width, s.height, s.originalWidth, s.originalHeight], [2, 1, 2, 1]);
  assert.deepEqual(pixel(s, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(pixel(s, 1, 0), [0, 0, 0, 0]);
  const edge = prepareImage(image('edge', 2, 1, (x) => (x ? [0, 0, 0, 0] : [255, 0, 0, 255])), { scale: 0.5 });
  assert.deepEqual(pixel(edge, 0, 0), [255, 0, 0, 128]);
  // A region of a 50% atlas is half size: runtimes draw attachments at their size from it.
  const options = { ...PACK_DEFAULTS, scale: 0.5 };
  const { atlas } = roundTrip(packAtlas([block()], options), options);
  const r = atlas.pages[0].regions[0];
  assert.deepEqual([r.width, r.height, r.originalWidth, r.originalHeight], [3, 3, 3, 3]);
  // Scale and trim together: offsets are in scaled pixels.
  const both = prepareImage(dot(), { scale: 0.5, trim: true });
  assert.equal(both.originalWidth, 5);
  assert.equal(both.originalHeight, 4);
  assert.ok(both.width <= 3 && both.offsetX >= 1);
});

test('premultiplied alpha pages are marked and hold premultiplied colour', () => {
  const soft = image('soft', 2, 1, () => [200, 100, 50, 128]);
  const options = { ...PACK_DEFAULTS, pma: true };
  const pages = packAtlas([soft], options);
  const r = pages[0].regions[0];
  const at = (r.y * pages[0].width + r.x) * 4;
  assert.deepEqual([...pages[0].data.subarray(at, at + 4)], [100, 50, 25, 128]);
  const text = writeAtlas([atlasPage('p.png', pages[0], ['Linear', 'Linear'], options)]);
  assert.equal(parseAtlas(text).pages[0].pma, true);
  // Scaled and premultiplied.
  assert.deepEqual(pixel(prepareImage(image('s', 2, 2, () => [200, 100, 50, 128]), { scale: 0.5, pma: true }), 0, 0), [100, 50, 25, 128]);
});

test('padding, power-of-two and square pages', () => {
  const items = Array.from({ length: 9 }, (_, k) => ({ name: `i${k}`, width: 30 + k * 7, height: 20 + k * 5 }));
  const check = (page, pad) => {
    page.regions.forEach((a, i) => {
      assert.ok(a.x >= pad && a.y >= pad && a.x + a.width + pad <= page.width && a.y + a.height + pad <= page.height, a.name);
      for (const b of page.regions.slice(i + 1)) assert.ok(!overlaps(a, b), `${a.name} overlaps ${b.name}`);
    });
  };
  const tight = pack(items, { padding: 0, pot: false });
  check(tight, 0);
  assert.ok(tight.width < nextPowerOfTwo(tight.width) || tight.height < nextPowerOfTwo(tight.height), 'cut to its content');
  assert.ok(tight.regions.some((r) => r.x === 0) && tight.regions.some((r) => r.y === 0));
  const padded = pack(items, { padding: 8, pot: false });
  check(padded, 8);
  const square = pack(items, { square: true });
  assert.equal(square.width, square.height);
  assert.equal(square.width, nextPowerOfTwo(square.width));
  const squareFree = pack(items, { square: true, pot: false });
  assert.equal(squareFree.width, squareFree.height);
  // The page size is still a limit; more pages when needed.
  const big = Array.from({ length: 6 }, (_, k) => ({ name: `b${k}`, width: 300, height: 300 }));
  const pages = packPages(big, { max: 512, pot: false });
  assert.ok(pages.length > 1);
  for (const p of pages) assert.ok(p.width <= 512 && p.height <= 512);
});

test('packing options are saved with the project only when changed', () => {
  const sk = new Skeleton();
  assert.deepEqual(sk.atlasPacking, PACK_DEFAULTS);
  assert.equal(sk.toObject().atlasPacking, undefined);
  sk.atlasPacking = { ...PACK_DEFAULTS, scale: 0.5, trim: true, maxSize: 2048 };
  const back = Skeleton.fromObject(JSON.parse(JSON.stringify(sk.toObject())));
  assert.deepEqual(back.atlasPacking, sk.atlasPacking);
  // Bad values fall back to the defaults.
  assert.deepEqual(readPackOptions({ scale: 3, padding: -1, maxSize: 1000, trim: 'yes' }), PACK_DEFAULTS);
});

test('the dialog estimate follows the options', () => {
  const sizes = Array.from({ length: 8 }, (_, k) => ({ name: `i${k}`, width: 900, height: 900 }));
  assert.equal(estimateAtlas(sizes, PACK_DEFAULTS).pages, 1);
  assert.ok(estimateAtlas(sizes, { maxSize: 1024 }).pages > 1);
  assert.equal(estimateAtlas(sizes, { maxSize: 2048, scale: 0.5 }).pages, 1);
  assert.ok(estimateAtlas([{ name: 'huge', width: 3000, height: 100 }], { maxSize: 2048 }).error);
  assert.equal(estimateAtlas([], PACK_DEFAULTS).pages, 0);
});
