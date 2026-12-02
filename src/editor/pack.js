// SPDX-License-Identifier: MIT OR Apache-2.0
// Texture atlas packing.

const PAD = 2;
const MAX = 8192;

export function nextPowerOfTwo(n) {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/**
 * Layout options from a page size (the old signature) or { max, padding, pot, square }: `max` the
 * largest page side (8192), `padding` the pixels between images and around the edge (2), `pot`
 * power-of-two page sizes (true), `square` pages as wide as they are tall (false).
 */
function layout(opts) {
  const o = typeof opts === 'number' ? { max: opts } : (opts ?? {});
  return { max: o.max ?? MAX, pad: o.padding ?? PAD, pot: o.pot ?? true, square: o.square ?? false };
}

/** The page size for content reaching `w` x `h` (padding included). */
function pageSize(w, h, { pot, square }) {
  let width = pot ? nextPowerOfTwo(w) : w;
  let height = pot ? nextPowerOfTwo(h) : h;
  if (square) width = height = Math.max(width, height);
  return { width, height };
}

/**
 * Shelf-packs `items` ({ name, width, height }) into one sheet (see `layout` for the options; the
 * defaults give a power-of-two sheet with 2px padding, at most 8192px on a side).
 * Returns { width, height, regions } with regions sorted by name.
 */
export function pack(items, opts) {
  const o = layout(opts);
  const { max, pad } = o;
  const order = items.map((_, i) => i).sort((a, b) => items[b].height - items[a].height);
  const widest = items.reduce((m, it) => Math.max(m, it.width + pad * 2), 1);
  let width = Math.max(256, nextPowerOfTwo(widest));
  for (;;) {
    let x = pad;
    let y = pad;
    let shelf = 0;
    let right = 0;
    const placed = [];
    for (const i of order) {
      const { width: w, height: h } = items[i];
      if (x + w + pad > width) {
        x = pad;
        y += shelf + pad;
        shelf = 0;
      }
      placed.push({ i, x, y });
      x += w + pad;
      right = Math.max(right, x);
      shelf = Math.max(shelf, h);
    }
    const height = nextPowerOfTwo(y + shelf + pad);
    if (height <= width * 2 || width >= max) {
      // The shelves are laid out in a power-of-two width; other pages are cut to what they hold.
      const size = o.pot ? pageSize(width, height, o) : pageSize(Math.max(1, right), y + shelf + pad, o);
      if (size.width > max || size.height > max) throw new Error(`images do not fit in an ${max}px atlas`);
      const regions = placed.map(({ i, x, y }) => ({ name: items[i].name, x, y, width: items[i].width, height: items[i].height }));
      regions.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return { width: size.width, height: size.height, regions };
    }
    width *= 2;
  }
}

/**
 * Packs `items` into as few atlas pages as it takes, each at most `max` pixels square: one page when
 * everything fits (the same result as `pack`), otherwise more, filled largest image first. Returns
 * a list of { width, height, regions }. An image too big for the padding around it (up to `max`
 * itself) gets a page of its own, at 0,0. Throws only when one image is bigger than a page.
 * `opts` as for `pack` (a number is the page size).
 */
export function packPages(items, opts) {
  const o = layout(opts);
  const { max, pad } = o;
  try {
    return [pack(items, opts)];
  } catch {
    // more than one page
  }
  for (const it of items) {
    if (it.width > max || it.height > max) {
      throw new Error(`image '${it.name}' (${it.width}x${it.height}) is bigger than an atlas page (${max}x${max} at most)`);
    }
  }
  const alone = (it) => it.width + pad * 2 > max || it.height + pad * 2 > max;
  const order = items.map((_, i) => i).sort((a, b) => items[b].width * items[b].height - items[a].width * items[a].height || a - b);
  const pages = [];
  for (const i of order) {
    const page = alone(items[i]) ? null : pages.find((p) => !alone(p[0]) && fits([...p, items[i]], opts));
    if (page) page.push(items[i]);
    else pages.push([items[i]]);
  }
  return pages.map((p) => {
    if (!alone(p[0])) return pack(p, opts);
    const { name, width, height } = p[0];
    const size = pageSize(width, height, o);
    return { width: Math.min(max, size.width), height: Math.min(max, size.height), regions: [{ name, x: 0, y: 0, width, height }] };
  });
}

function fits(items, opts) {
  try {
    pack(items, opts);
    return true;
  } catch {
    return false;
  }
}
