// SPDX-License-Identifier: MIT OR Apache-2.0
// Play mode's stage (playmode.js): the ground, background images with parallax, a camera that
// follows the character, its hitboxes and a dummy to hit. No DOM: unit-tested in Node.
//
// Hitboxes are the rig's bounding box attachments. One whose slot or attachment name starts with
// "hit", "attack" or "weapon" is a hitbox (it deals hits), any other a hurtbox (it takes them).
// When a hitbox touches the dummy, the dummy flinches.
//
// Settings are kept in the work file (`doc.playStage`), exports leave them out:
// { ground, follow, backgrounds: [{ image, parallax, y, scale }] }. A background's image is in the
// editor's image store (under BACKGROUND_PREFIX), saved with the work file but never packed into an
// export's atlas. `parallax` 1 moves with the world, 0 stays put on screen; `y` is where its bottom
// edge sits in the world (0 is the ground). `hitboxes` shows the bounding boxes while playing,
// `dummy` puts a dummy `dummyDistance` in front of the character (null: just clear of it, from
// its size). The dummy stands only for a rig with a hitbox: there is nothing to hit it with
// otherwise. `misses` pops up why a press did nothing (machinewhy.js).

export const STAGE_DEFAULTS = Object.freeze({ ground: true, follow: true, hitboxes: true, dummy: true, dummyDistance: null, misses: true });
/** Names of background images in the image store start with this. */
export const BACKGROUND_PREFIX = 'play-stage/';

const num = (v, fallback, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/** One background layer cleaned, or null. */
export function readBackground(b) {
  if (!b || typeof b !== 'object' || typeof b.image !== 'string' || !b.image) return null;
  return { image: b.image, parallax: num(b.parallax, 0.5, 0, 1), y: num(b.y, 0, -1e6, 1e6), scale: num(b.scale, 1, 0.01, 100) };
}

/**
 * Whether the viewport draws the stage: while playing, and while Play settings is open
 * (`app.stagePreview` is its panel) so backgrounds are placed by eye.
 */
export function stageShown(app) {
  return !!(app.playMode?.on || app.stagePreview?.isConnected);
}

/** The stage settings from `stored` (doc.playStage) over the defaults. */
export function stageFor(stored) {
  const o = stored && typeof stored === 'object' ? stored : {};
  return {
    ground: typeof o.ground === 'boolean' ? o.ground : STAGE_DEFAULTS.ground,
    follow: typeof o.follow === 'boolean' ? o.follow : STAGE_DEFAULTS.follow,
    hitboxes: typeof o.hitboxes === 'boolean' ? o.hitboxes : STAGE_DEFAULTS.hitboxes,
    dummy: typeof o.dummy === 'boolean' ? o.dummy : STAGE_DEFAULTS.dummy,
    dummyDistance: Number.isFinite(o.dummyDistance) ? num(o.dummyDistance, 0, -1e6, 1e6) : null,
    misses: typeof o.misses === 'boolean' ? o.misses : STAGE_DEFAULTS.misses,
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
 * The background pictures in view, back to front: [{ image, canvas, x, y, w, h }] in the world (y up,
 * from the bottom left). `images` is the editor's image store, `view` { x0, x1, y0, y1, cameraX }.
 * Shared by the WebGL viewport and its Canvas 2D fallback, so both draw the same stage.
 */
export function backgroundTiles(stage, images, { x0, x1, y0, y1, cameraX }) {
  const out = [];
  for (const b of stage.backgrounds) {
    const canvas = images.get(b.image);
    if (!canvas) continue;
    const w = canvas.width * b.scale;
    const h = canvas.height * b.scale;
    if (b.y > y1 || b.y + h < y0) continue;
    for (const x of parallaxTiles(x0, x1, cameraX, b.parallax, w)) out.push({ image: b.image, canvas, x, y: b.y, w, h });
  }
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

// ---- hitboxes ----

/**
 * The character's drawn extent in its setup pose: { x0, x1, y0, y1 } in the world (from its
 * images, else its bones), or null for an empty rig. `pose` is a posed Pose of `sk`.
 */
export function characterBounds(sk, pose) {
  const pts = pose.quads(sk).flatMap((q) => q.positions);
  if (!pts.length) for (const w of pose.world) if (w) pts.push([w.tx, w.ty]);
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** The dummy's size for a character of `bounds`: { width, height }. */
export function dummySize(bounds) {
  const tall = bounds ? Math.max(1, bounds.y1 - Math.min(0, bounds.y0)) : 200;
  return { width: Math.max(20, tall * 0.3), height: Math.max(60, tall * 0.85) };
}

/** Where the dummy stands by default: just clear of the character's right side, with a gap. */
export function autoDummyDistance(bounds) {
  const { width } = dummySize(bounds);
  return Math.round((bounds ? Math.max(0, bounds.x1) : 100) + width * 1.5);
}

/** Whether rig `sk` has a hitbox (a bounding box named as one) in any skin or slot. */
export function hasHitbox(sk) {
  for (let i = 0; i < sk.slots.length; i++) {
    const own = sk.slots[i].attachments ?? [];
    const skinned = (sk.skins ?? []).flatMap((skin) => sk.skinAttachments?.(i, skin.name) ?? []);
    if ([...own, ...skinned].some((a) => a?.type === 'boundingbox' && boxKind(sk.slots[i].name, a.name) === 'hit')) return true;
  }
  return false;
}

const HIT_WORDS = ['hit', 'attack', 'weapon', 'strike', 'damage'];

/** Whether a bounding box named `slotName` / `attachmentName` deals hits ('hit') or takes them ('hurt'). */
export function boxKind(slotName, attachmentName) {
  const hit = (n) => {
    const w = String(n ?? '').toLowerCase();
    if (/^hurt|hurtbox/.test(w)) return false;
    return HIT_WORDS.some((x) => w.startsWith(x) || w.includes(`_${x}`) || w.includes(`/${x}`) || w.includes(`${x}box`));
  };
  return hit(attachmentName) || hit(slotName) ? 'hit' : 'hurt';
}

/**
 * The character's bounding boxes as world polygons: [{ slot, name, kind, points: [[x, y], ...] }].
 * `pose` must be posed (world transforms up to date).
 */
export function hitboxes(sk, pose) {
  const out = [];
  for (let i = 0; i < sk.slots.length; i++) {
    const att = pose.slotAttachment(sk, i);
    if (!att || att.type !== 'boundingbox') continue;
    const flat = pose.worldVertices(sk, i, att);
    const points = [];
    for (let k = 0; k + 1 < flat.length; k += 2) points.push([flat[k], flat[k + 1]]);
    if (points.length >= 3) out.push({ slot: i, name: att.name, kind: boxKind(sk.slots[i].name, att.name), points });
  }
  return out;
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

function segmentsCross(a, b, c, d) {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Whether point `p` is inside polygon `poly` (even-odd). */
export function insidePolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether two polygons (any shape, not only convex) overlap. */
export function polygonsOverlap(a, b) {
  if (a.length < 3 || b.length < 3) return false;
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i];
    const a1 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) if (segmentsCross(a0, a1, b[j], b[(j + 1) % b.length])) return true;
  }
  return insidePolygon(a[0], b) || insidePolygon(b[0], a);
}

/** Seconds the dummy flashes and shakes after a hit. */
export const FLINCH = 0.3;

/**
 * The dummy: a target standing on the ground at `x`, `height` tall. `update` takes the character's
 * hitboxes each frame and returns whether a new hit landed (a hitbox that was not touching it last
 * frame now does), so one swing counts once.
 */
export class Dummy {
  constructor(x, height = 200, width = 70) {
    this.x = x;
    this.height = height;
    this.width = width;
    /** Seconds left of the flinch after a hit. */
    this.flinch = 0;
    this.hits = 0;
    /** Hitboxes touching it last frame (slot indexes). */
    this.touching = new Set();
  }

  /** Its hurtbox in the world. */
  get box() {
    const hw = this.width / 2;
    return [
      [this.x - hw, 0],
      [this.x + hw, 0],
      [this.x + hw, this.height],
      [this.x - hw, this.height],
    ];
  }

  /** The sideways shake now, in world units. */
  get shake() {
    return this.flinch > 0 ? Math.sin(this.flinch * 70) * 6 * (this.flinch / FLINCH) : 0;
  }

  update(dt, boxes) {
    this.flinch = Math.max(0, this.flinch - dt);
    const box = this.box;
    const now = new Set(boxes.filter((b) => b.kind === 'hit' && polygonsOverlap(b.points, box)).map((b) => b.slot));
    const landed = [...now].some((s) => !this.touching.has(s));
    this.touching = now;
    if (landed) {
      this.flinch = FLINCH;
      this.hits++;
    }
    return landed;
  }
}

/**
 * Whether a layer of a running StateMachine (`sm.layers[i]`) is stuck in its state: no transition
 * leaves it, from the state, its groups or Any State (a death state, often). Play mode offers a
 * restart then.
 */
export function noWayOut(layer) {
  const state = layer?.current?.state;
  if (!state || layer.transition) return false;
  const d = layer.data;
  if (state.transitions?.length) return false;
  if ((state.groups ?? []).some((g) => d.groups?.[g]?.transitions?.length)) return false;
  return !(d.any ?? []).some((i) => {
    const tr = d.transitions[i];
    return tr && (tr.self || tr.to !== state.index);
  });
}
