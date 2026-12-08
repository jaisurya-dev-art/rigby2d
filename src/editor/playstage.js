// SPDX-License-Identifier: MIT OR Apache-2.0
// Play mode's stage (playmode.js): the ground, background images with parallax, and a camera that
// follows the character. No DOM: unit-tested in Node.
//
// Settings are kept in the work file (`doc.playStage`), exports leave them out:
// { ground, follow, backgrounds: [{ image, parallax, y, scale }] }. A background's image is in the
// editor's image store (under BACKGROUND_PREFIX), saved with the work file but never packed into an
// export's atlas. `parallax` 1 moves with the world, 0 stays put on screen; `y` is where its bottom
// edge sits in the world (0 is the ground).

export const STAGE_DEFAULTS = Object.freeze({ ground: true, follow: true });
/** Names of background images in the image store start with this. */
export const BACKGROUND_PREFIX = 'play-stage/';

const num = (v, fallback, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/** One background layer cleaned, or null. */
export function readBackground(b) {
  if (!b || typeof b !== 'object' || typeof b.image !== 'string' || !b.image) return null;
  return { image: b.image, parallax: num(b.parallax, 0.5, 0, 1), y: num(b.y, 0, -1e6, 1e6), scale: num(b.scale, 1, 0.01, 100) };
}

/** The stage settings from `stored` (doc.playStage) over the defaults. */
export function stageFor(stored) {
  const o = stored && typeof stored === 'object' ? stored : {};
  return {
    ground: typeof o.ground === 'boolean' ? o.ground : STAGE_DEFAULTS.ground,
    follow: typeof o.follow === 'boolean' ? o.follow : STAGE_DEFAULTS.follow,
    backgrounds: (Array.isArray(o.backgrounds) ? o.backgrounds : []).map(readBackground).filter(Boolean),
  };
}

/** Images the stage uses (saved with the work file). */
export function stageImages(stored) {
  return stageFor(stored).backgrounds.map((b) => b.image);
}

/**
 * Where a background tile starts, left to right, to cover world x from `x0` to `x1`. `cameraX` is
 * the world x at the middle of the view, `width` the tile's width in the world.
 */
export function parallaxTiles(x0, x1, cameraX, parallax, width) {
  if (!(width > 0) || !(x1 > x0)) return [];
  // A layer that moves less than the world is carried along by the camera.
  const offset = cameraX * (1 - parallax) - width / 2;
  const first = Math.floor((x0 - offset) / width) * width + offset;
  const out = [];
  for (let x = first; x < x1 && out.length < 1000; x += width) out.push(x);
  return out;
}

/**
 * The camera following a point: `view` ({ panX, panY, zoom }), `point` the character's place on
 * screen relative to the view's middle (pixels, y down), `size` the view's [width, height]. The
 * point may move freely inside a dead zone in the middle; past it the camera eases after it.
 * Returns the new { panX, panY }.
 */
export function follow(view, point, size, dt, { zone = [0.3, 0.4], ease = 6 } = {}) {
  const k = 1 - Math.exp(-ease * Math.max(0, dt));
  const shift = (p, half) => (p > half ? p - half : p < -half ? p + half : 0);
  const dx = shift(point[0], (size[0] * zone[0]) / 2);
  const dy = shift(point[1], (size[1] * zone[1]) / 2);
  return { panX: view.panX - dx * k, panY: view.panY - dy * k };
}
