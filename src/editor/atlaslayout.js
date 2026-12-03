// SPDX-License-Identifier: MIT OR Apache-2.0
// Where atlas images go: page sizes and positions for the packing options (core/atlas.js
// PACK_DEFAULTS). Two packers:
// - rectangles: MaxRects (free-rectangle bin packing) with several placement rules, optional 90°
//   rotation, and a search for the smallest page that holds everything;
// - polygons: images drawn only by meshes are packed by their outline (the mesh's convex hull), on
//   an occupancy grid, so their boxes may overlap while their pixels never do.
// Works on sizes only (no pixels), so the options dialog can estimate the result.
//
// Items: { name, width, height, hull? } where `hull` is a convex polygon [[x, y], ...] in the item's
// pixels (unrotated). Returns pages [{ width, height, regions: [{ name, x, y, width, height, rotate,
// spans? }] }]: x, y the region's top-left in the page, width / height its unrotated size, rotate 0
// or 90 (stored turned, as regionPlacement in core/atlas.js reads it), `spans` (polygon items) the
// pixels to copy per footprint row as [x0, x1) or null.

const npot = (n) => {
  let p = 1;
  while (p < n) p *= 2;
  return p;
};

/** The page size for content reaching `w` x `h`, or null when it is bigger than `maxW` x `maxH`. */
export function fitPage(w, h, o, maxW = o.maxWidth, maxH = o.maxHeight) {
  let width = Math.max(1, w, o.minWidth ?? 1);
  let height = Math.max(1, h, o.minHeight ?? 1);
  if (o.pot) {
    width = npot(width);
    height = npot(height);
  }
  if (o.multipleOf4) {
    width = Math.ceil(width / 4) * 4;
    height = Math.ceil(height / 4) * 4;
  }
  if (o.square) width = height = Math.max(width, height);
  // Rounding up (power of two, multiple of 4, square) never goes past the limit the content fits in.
  if (w > maxW || h > maxH) return null;
  return { width: Math.min(width, maxW), height: Math.min(height, maxH) };
}

/**
 * Where image pixel coordinates land in the region's footprint (its rectangle in the page) for
 * `rotate`: a region turned 90° holds the image so that pixel (x, y) is at (y, w - x), which is
 * how the runtimes' regionEntry reads it back.
 */
export const toFootprint = (x, y, w, rotate) => (rotate ? [y, w - x] : [x, y]);

/** How good a page is: not much longer than wide first (GPUs and previews like them), then small. */
const pageKey = (p) => [Math.max(p.width, p.height) > 2 * Math.min(p.width, p.height) ? 1 : 0, p.width * p.height, Math.max(p.width, p.height)];
const better = (a, b) => (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) < 0;

// ---- rectangles ---------------------------------------------------------------------------------

const RULES = ['shortSide', 'longSide', 'area', 'bottomLeft', 'contact'];
const ORDERS = {
  area: (a, b) => b.w * b.h - a.w * a.h,
  maxSide: (a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h,
  height: (a, b) => b.h - a.h || b.w - a.w,
  width: (a, b) => b.w - a.w || b.h - a.h,
  perimeter: (a, b) => b.w + b.h - (a.w + a.h),
};
const EFFORT = {
  fast: { rules: ['shortSide'], orders: ['area'], step: 1.3 },
  normal: { rules: ['shortSide', 'bottomLeft', 'area'], orders: ['area', 'maxSide'], step: 1.1 },
  best: { rules: RULES, orders: Object.keys(ORDERS), step: 1.06, global: false },
};

/** A MaxRects bin of `w` x `h`. */
class Bin {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.free = [{ x: 0, y: 0, w, h }];
    this.used = [];
  }

  contact(x, y, w, h) {
    let score = 0;
    if (x === 0 || x + w === this.w) score += h;
    if (y === 0 || y + h === this.h) score += w;
    const overlap = (a0, a1, b0, b1) => (a1 < b0 || b1 < a0 ? 0 : Math.min(a1, b1) - Math.max(a0, b0));
    for (const u of this.used) {
      if (u.x === x + w || u.x + u.w === x) score += overlap(u.y, u.y + u.h, y, y + h);
      if (u.y === y + h || u.y + u.h === y) score += overlap(u.x, u.x + u.w, x, x + w);
    }
    return score;
  }

  /** The best spot for a `w` x `h` rectangle by `rule` ({ x, y, w, h, rotated, s1, s2 }), or null. */
  find(w, h, rule, rotation) {
    let best = null;
    const consider = (fr, rw, rh, rotated) => {
      if (rw > fr.w || rh > fr.h) return;
      const dx = fr.w - rw;
      const dy = fr.h - rh;
      let s1;
      let s2;
      if (rule === 'shortSide') [s1, s2] = [Math.min(dx, dy), Math.max(dx, dy)];
      else if (rule === 'longSide') [s1, s2] = [Math.max(dx, dy), Math.min(dx, dy)];
      else if (rule === 'area') [s1, s2] = [fr.w * fr.h - rw * rh, Math.min(dx, dy)];
      else if (rule === 'bottomLeft') [s1, s2] = [fr.y + rh, fr.x];
      else [s1, s2] = [-this.contact(fr.x, fr.y, rw, rh), fr.y];
      if (!best || s1 < best.s1 || (s1 === best.s1 && s2 < best.s2)) best = { x: fr.x, y: fr.y, w: rw, h: rh, rotated, s1, s2 };
    };
    for (const fr of this.free) {
      consider(fr, w, h, false);
      if (rotation && w !== h) consider(fr, h, w, true);
    }
    return best;
  }

  place(r) {
    const next = [];
    for (const f of this.free) {
      if (r.x >= f.x + f.w || r.x + r.w <= f.x || r.y >= f.y + f.h || r.y + r.h <= f.y) {
        next.push(f);
        continue;
      }
      if (r.x > f.x) next.push({ x: f.x, y: f.y, w: r.x - f.x, h: f.h });
      if (r.x + r.w < f.x + f.w) next.push({ x: r.x + r.w, y: f.y, w: f.x + f.w - r.x - r.w, h: f.h });
      if (r.y > f.y) next.push({ x: f.x, y: f.y, w: f.w, h: r.y - f.y });
      if (r.y + r.h < f.y + f.h) next.push({ x: f.x, y: r.y + r.h, w: f.w, h: f.y + f.h - r.y - r.h });
    }
    // Drop free rectangles inside others.
    this.free = next.filter((a, i) => !next.some((b, j) => j !== i && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h && (j < i || a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h)));
    this.used.push(r);
  }
}

/**
 * Packs `boxes` ({ i, w, h }, padding included) into a bin, in order or (`global`) always the box
 * that fits best next. Returns { placed: [{ i, x, y, w, h, rotated }], area } with the boxes that
 * fit; `all` stops at the first that doesn't.
 */
function fill(boxes, binW, binH, rule, rotation, { global = false, all = true } = {}) {
  const bin = new Bin(binW, binH);
  const placed = [];
  let area = 0;
  const left = [...boxes];
  while (left.length) {
    let pick = 0;
    let spot = null;
    if (global) {
      left.forEach((b, k) => {
        const s = bin.find(b.w, b.h, rule, rotation);
        if (s && (!spot || s.s1 < spot.s1 || (s.s1 === spot.s1 && s.s2 < spot.s2))) [pick, spot] = [k, s];
      });
    } else spot = bin.find(left[0].w, left[0].h, rule, rotation);
    const [b] = left.splice(pick, 1);
    if (!spot) {
      if (all || global) return all ? null : { placed, area };
      continue;
    }
    bin.place(spot);
    placed.push({ i: b.i, x: spot.x, y: spot.y, w: spot.w, h: spot.h, rotated: spot.rotated });
    area += b.w * b.h;
  }
  return { placed, area };
}

/** Candidate page sides from `lo` to `hi`. */
function sides(lo, hi, o, step) {
  const out = [];
  if (o.pot) {
    for (let s = npot(Math.max(1, lo)); s <= hi; s *= 2) out.push(s);
  } else {
    for (let s = Math.max(1, lo); s < hi; s = Math.ceil(s * step)) out.push(s);
    out.push(hi);
  }
  return [...new Set(out)].filter((s) => s >= lo && s <= hi);
}

function packRectangles(items, o, maxW, maxH) {
  const px = o.paddingX;
  const py = o.paddingY;
  const ex = o.edgePadding ? px : 0;
  const ey = o.edgePadding ? py : 0;
  const effort = EFFORT[o.effort] ?? EFFORT.normal;
  const boxes = items.map((it, i) => ({ i, w: it.width + px, h: it.height + py }));
  const bin = (W, H) => [W - 2 * ex + px, H - 2 * ey + py];
  for (const it of items) {
    const fits = (w, h) => w + 2 * ex <= maxW && h + 2 * ey <= maxH;
    if (!fits(it.width, it.height) && !(o.rotation && fits(it.height, it.width))) {
      throw new Error(`image '${it.name}' (${it.width}x${it.height}) is bigger than an atlas page (${maxW}x${maxH} at most)`);
    }
  }
  /** Each ordering of `subset` with each placement rule. */
  const combosOf = (subset) => effort.orders.flatMap((order) => {
    const sorted = [...subset].sort(ORDERS[order]);
    return effort.rules.map((rule) => ({ sorted, rule }));
  });
  /** The first packing of everything in a `W` x `H` page, or null. */
  const tryAll = (combos, W, H) => {
    const [bw, bh] = bin(W, H);
    if (bw <= 0 || bh <= 0) return null;
    for (const { sorted, rule } of combos) {
      const r = fill(sorted, bw, bh, rule, o.rotation, { global: effort.global && sorted.length <= 400 });
      if (r) return r.placed;
    }
    return null;
  };
  const toPage = (placed) => {
    let right = 0;
    let bottom = 0;
    for (const p of placed) {
      right = Math.max(right, p.x + p.w - px);
      bottom = Math.max(bottom, p.y + p.h - py);
    }
    const size = fitPage(right + 2 * ex, bottom + 2 * ey, o, maxW, maxH);
    return {
      ...size,
      regions: placed.map((p) => {
        const it = items[p.i];
        return { name: it.name, x: p.x + ex, y: p.y + ey, width: it.width, height: it.height, rotate: p.rotated ? 90 : 0 };
      }),
    };
  };

  const pages = [];
  let rest = boxes;
  while (rest.length) {
    const subset = rest;
    const area = subset.reduce((n, b) => n + b.w * b.h, 0);
    const widest = Math.max(...subset.map((b) => (o.rotation ? Math.min(b.w, b.h) : b.w)));
    const tallest = Math.max(...subset.map((b) => (o.rotation ? Math.min(b.w, b.h) : b.h)));
    const minW = Math.max(o.minWidth ?? 1, widest - px + 2 * ex);
    const minH = Math.max(o.minHeight ?? 1, tallest - py + 2 * ey);
    const combos = combosOf(subset);
    const local = (W, H) => tryAll(combos, W, H);
    // Smallest page that holds everything left: each width, then the least height.
    let best = null;
    const consider = (placed) => {
      const page = toPage(placed);
      if (!page.width) return;
      const key = pageKey(page);
      if (!best || better(key, best.key)) best = { key, page };
    };
    if (o.square) {
      for (const s of sides(Math.max(minW, minH, Math.ceil(Math.sqrt(area))), Math.min(maxW, maxH), o, effort.step)) {
        const placed = local(s, s);
        if (placed) {
          consider(placed);
          break;
        }
      }
    } else {
      const heights = o.pot ? sides(minH, maxH, o, 2) : null;
      for (const W of sides(minW, maxW, o, effort.step)) {
        if (!local(W, maxH)) continue;
        const lo0 = Math.max(minH, Math.ceil(area / (W + 2 * px)));
        let found = null;
        if (heights) {
          for (const H of heights) if (H >= Math.min(lo0, maxH) && (found = local(W, H))) break;
        } else {
          let lo = Math.min(lo0, maxH);
          let hi = maxH;
          found = local(W, hi);
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            const r = local(W, mid);
            if (r) [hi, found] = [mid, r];
            else lo = mid + 1;
          }
        }
        if (found) consider(found);
        if (best && W * minH > best.key[1] && best.key[0] === 0) break;
      }
    }
    if (best) {
      pages.push(best.page);
      break;
    }
    // More than one page: fill a full page with what fits best, then go on with the rest.
    const [bw, bh] = bin(maxW, maxH);
    let most = null;
    for (const { sorted, rule } of combos) {
      const r = fill(sorted, bw, bh, rule, o.rotation, { all: false });
      if (!most || r.area > most.area) most = r;
    }
    if (!most?.placed.length) throw new Error(`images do not fit in an ${maxW}x${maxH} atlas page`);
    pages.push(toPage(most.placed));
    const done = new Set(most.placed.map((p) => p.i));
    rest = subset.filter((b) => !done.has(b.i));
  }
  return pages;
}

// ---- polygons -----------------------------------------------------------------------------------

/** The x extent of a convex polygon between y0 and y1, or null. */
function stripExtent(poly, y0, y1) {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (x) => ((lo = Math.min(lo, x)), (hi = Math.max(hi, x)));
  for (let k = 0; k < poly.length; k++) {
    const [ax, ay] = poly[k];
    const [bx, by] = poly[(k + 1) % poly.length];
    if (ay >= y0 && ay <= y1) take(ax);
    // Where the edge crosses the strip's top and bottom lines.
    for (const yy of [y0, y1]) {
      if ((ay - yy) * (by - yy) < 0) take(ax + ((yy - ay) / (by - ay)) * (bx - ax));
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

/**
 * Pixel spans of a convex polygon grown by `dx`, `dy`, for rows -dy .. rows + dy - 1 (index shifted by
 * dy): [x0, x1) per row, or null for an empty row.
 */
function grownSpans(poly, rows, dx, dy) {
  const base = [];
  for (let y = 0; y < rows; y++) base.push(stripExtent(poly, y, y + 1));
  const out = [];
  for (let y = -dy; y < rows + dy; y++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = Math.max(0, y - dy); k <= Math.min(rows - 1, y + dy); k++) {
      if (!base[k]) continue;
      lo = Math.min(lo, base[k][0]);
      hi = Math.max(hi, base[k][1]);
    }
    out.push(lo <= hi ? [Math.floor(lo - dx), Math.ceil(hi + dx)] : null);
  }
  return out;
}

/** An item's shapes for `rotate`: copy spans (footprint rows) and its collision mask in grid cells. */
function shapeOf(it, rotate, cell, gx, gy) {
  const fw = rotate ? it.height : it.width;
  const fh = rotate ? it.width : it.height;
  const poly = (it.hull ?? [[0, 0], [it.width, 0], [it.width, it.height], [0, it.height]]).map(([x, y]) => toFootprint(x, y, it.width, rotate));
  // Copy: the outline grown a pixel (texture filtering reads one past it), inside the footprint.
  const spans = it.hull
    ? grownSpans(poly, fh, 1, 0).map((s) => (s ? [Math.max(0, s[0]), Math.min(fw, s[1])] : null))
    : null;
  // Collision: the outline grown by half the padding plus the filtering pixel, as cells.
  const grown = grownSpans(poly, fh, gx, gy);
  const mask = [];
  for (let y = 0; y < grown.length; y++) {
    const s = grown[y];
    if (!s) continue;
    const my = y; // rows from -gy, so mask pixel row = y
    const r = Math.floor(my / cell);
    const a = Math.floor((s[0] + gx) / cell);
    const b = Math.floor((s[1] + gx - 1) / cell);
    mask[r] = mask[r] ? [Math.min(mask[r][0], a), Math.max(mask[r][1], b)] : [a, b];
  }
  const rows = [];
  for (let r = 0; r < mask.length; r++) rows.push(mask[r] ?? null);
  const width = Math.max(1, ...rows.filter(Boolean).map((s) => s[1] + 1));
  const area = rows.reduce((n, s) => n + (s ? s[1] - s[0] + 1 : 0), 0);
  return { rotate, spans, rows, width, height: rows.length, area, fw, fh };
}

/** The highest occupied cell in [a, b] of a row bitset, or -1. */
function lastSet(row, a, b) {
  for (let x = b; x >= a; ) {
    const word = row[x >> 5];
    if (!word) {
      x = (x & ~31) - 1;
      continue;
    }
    if (word & (1 << (x & 31))) return x;
    x--;
  }
  return -1;
}

function packPolygons(items, o, maxW, maxH) {
  const effort = EFFORT[o.effort] ?? EFFORT.normal;
  const area = items.reduce((n, it) => n + (it.width + o.paddingX) * (it.height + o.paddingY), 0);
  const cell = Math.max(1, Math.min(8, Math.ceil(Math.sqrt(area) / 384)));
  const gx = 1 + Math.ceil(o.paddingX / 2);
  const gy = 1 + Math.ceil(o.paddingY / 2);
  const inset = o.edgePadding ? Math.max(0, Math.max(o.paddingX, o.paddingY) - Math.max(gx, gy) + 1) : 0;
  const shapes = items.map((it) => [shapeOf(it, 0, cell, gx, gy), ...(o.rotation && it.width !== it.height ? [shapeOf(it, 90, cell, gx, gy)] : [])]);
  for (const [k, it] of items.entries()) {
    if (!shapes[k].some((s) => s.width * cell + 2 * inset <= maxW && s.height * cell + 2 * inset <= maxH)) {
      throw new Error(`image '${it.name}' (${it.width}x${it.height}) is bigger than an atlas page (${maxW}x${maxH} at most)`);
    }
  }
  const order = items.map((_, i) => i).sort((a, b) => shapes[b][0].area - shapes[a][0].area || a - b);

  /** Places what fits in a page `W` wide and up to `H` tall, bottom-left first. */
  const run = (list, W, H) => {
    const cw = Math.floor((W - 2 * inset) / cell);
    const ch = Math.floor((H - 2 * inset) / cell);
    const words = (cw + 31) >> 5;
    const grid = Array.from({ length: ch }, () => new Uint32Array(words));
    const placed = [];
    for (const i of list) {
      let best = null;
      for (const s of shapes[i]) {
        if (s.width > cw || s.height > ch) continue;
        search: for (let cy = 0; cy + s.height <= ch; cy++) {
          if (best && cy > best.cy) break;
          for (let cx = 0; cx + s.width <= cw; ) {
            let jump = -1;
            for (let r = 0; r < s.height; r++) {
              const sp = s.rows[r];
              if (!sp) continue;
              const hit = lastSet(grid[cy + r], cx + sp[0], cx + sp[1]);
              if (hit >= 0) jump = Math.max(jump, hit - sp[0] + 1);
            }
            if (jump < 0) {
              if (!best || cy < best.cy || (cy === best.cy && cx < best.cx)) best = { s, cx, cy };
              break search;
            }
            cx = jump;
          }
        }
      }
      if (!best) continue;
      const { s, cx, cy } = best;
      for (let r = 0; r < s.height; r++) {
        const sp = s.rows[r];
        if (!sp) continue;
        const row = grid[cy + r];
        for (let x = cx + sp[0]; x <= cx + sp[1]; x++) row[x >> 5] |= 1 << (x & 31);
      }
      placed.push({ i, s, x: inset + cx * cell + gx, y: inset + cy * cell + gy });
    }
    return placed;
  };
  const toPage = (placed) => {
    let right = 0;
    let bottom = 0;
    for (const p of placed) {
      right = Math.max(right, p.x + p.s.fw + gx);
      bottom = Math.max(bottom, p.y + p.s.fh + gy);
    }
    return {
      ...fitPage(right + inset, bottom + inset, o, maxW, maxH),
      regions: placed.map((p) => ({ name: items[p.i].name, x: p.x, y: p.y, width: items[p.i].width, height: items[p.i].height, rotate: p.s.rotate, spans: p.s.spans })),
    };
  };

  const pages = [];
  let rest = order;
  while (rest.length) {
    const widest = Math.max(...rest.map((i) => Math.min(...shapes[i].map((s) => s.width)))) * cell + 2 * inset;
    let best = null;
    for (const W of sides(Math.max(o.minWidth ?? 1, widest), maxW, o, Math.max(effort.step, 1.08))) {
      const H = o.square ? Math.min(W, maxH) : maxH;
      const placed = run(rest, W, H);
      if (placed.length < rest.length) continue;
      const page = toPage(placed);
      if (!page.width) continue;
      const key = pageKey(page);
      if (!best || better(key, best.key)) best = { key, page };
      // Wider pages only get flatter from here.
      if (best && W > 2 * best.page.height) break;
    }
    if (best) {
      pages.push(best.page);
      break;
    }
    const placed = run(rest, maxW, maxH);
    if (!placed.length) throw new Error(`images do not fit in an ${maxW}x${maxH} atlas page`);
    pages.push(toPage(placed));
    const done = new Set(placed.map((p) => p.i));
    rest = rest.filter((i) => !done.has(i));
  }
  return pages;
}

/**
 * Lays out `items` in pages for the normalized options `o` (readPackOptions). `max` overrides the
 * page limit ({ width, height }), for tests. Polygon packing applies to items with a `hull`; the
 * others are packed as rectangles on the same grid.
 */
export function layoutAtlas(items, o, max = null) {
  const maxW = max?.width ?? o.maxWidth;
  const maxH = max?.height ?? o.maxHeight;
  if (!items.length) return [];
  const rects = () => packRectangles(items.map(({ hull, ...it }) => it), o, maxW, maxH);
  if (o.packing !== 'polygons' || !items.some((it) => it.hull)) return rects();
  // Outlines only help when they leave room: keep whichever layout is smaller.
  const poly = packPolygons(items, o, maxW, maxH);
  const plain = rects();
  const total = (pages) => [pages.length, pages.reduce((n, p) => n + p.width * p.height, 0)];
  const [a, b] = [total(poly), total(plain)];
  return a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? poly : plain;
}
