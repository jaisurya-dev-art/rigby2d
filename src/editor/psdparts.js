// SPDX-License-Identifier: MIT OR Apache-2.0
// What a PSD import makes from the file's layers (no DOM: tested under Node): blend modes mapped to
// the ones slots draw, and frame sequences (layers taking turns on Photoshop's video timeline)
// joined into one part each, with the timeline as an animation of image swaps. The result has the
// shape asepriteParts makes, so addAsepriteParts adds it to the document.

/** Photoshop blend modes slots draw exactly. */
const EXACT = { normal: 'normal', 'pass through': 'normal', multiply: 'multiply', screen: 'screen', 'linear dodge': 'additive' };
/** The rest, drawn with the closest mode a slot has (contrast modes pick by how light the layer is). */
const DARKEN = ['darken', 'color burn', 'linear burn', 'darker color'];
const LIGHTEN = ['lighten', 'color dodge', 'lighter color'];
const CONTRAST = ['overlay', 'soft light', 'hard light', 'vivid light', 'linear light', 'pin light', 'hard mix'];

/**
 * The slot blend mode for a Photoshop blend mode: { blend, exact }. `luminance` (0..1, the layer's
 * average lightness) decides contrast modes such as overlay: light layers lighten (screen), dark
 * ones darken (multiply). Modes with no near match (difference, hue, color…) draw as normal.
 */
export function psdBlend(mode = 'normal', luminance = 0.5) {
  if (EXACT[mode]) return { blend: EXACT[mode], exact: true };
  if (DARKEN.includes(mode)) return { blend: 'multiply', exact: false };
  if (LIGHTEN.includes(mode)) return { blend: 'screen', exact: false };
  if (CONTRAST.includes(mode)) return { blend: luminance >= 0.5 ? 'screen' : 'multiply', exact: false };
  return { blend: 'normal', exact: false };
}

/** Average lightness (0..1) of RGBA pixels, weighted by alpha. */
export function averageLuminance(data) {
  let sum = 0;
  let weight = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (!a) continue;
    sum += ((0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255) * a;
    weight += a;
  }
  return weight ? sum / weight : 0.5;
}

/** A layer name's frame number: "Torso_00002" is { base: 'Torso', number: 2 }; null without one. */
export function frameNumber(name) {
  const m = /^(.*?)[ _.-]?(\d+)$/.exec(name.trim());
  return m && m[1].trim() ? { base: m[1].trim(), number: Number(m[2]) } : null;
}

const EPS = 1e-6;

/**
 * Parts from a PSD's pixel layers, bottom-most first: [{ name, group (the enclosing group's name or
 * null), hidden, blend, clip ({ start, end } seconds on the timeline, or null), picture (with x, y,
 * width, height) }]. `timeline`: { duration, fps } when the PSD has an enabled video timeline.
 * Neighbouring layers with one name and frame numbers (Arm_00000, Arm_00001…) whose timeline clips
 * take turns become one part, named after their group when it holds only them. When clips show or
 * hide layers during the timeline, it becomes one animation named `stem`.
 * Returns { slots: [{ name, hidden, blend, pictures, shown }], animations, frames: [part names] }.
 */
export function psdParts(layers, timeline = null, stem = 'animation') {
  // Runs of frame layers: same group, same base name, each with a clip, clips taking turns.
  const runs = [];
  for (let i = 0; i < layers.length; ) {
    const f = frameNumber(layers[i].name);
    let j = i + 1;
    if (f && layers[i].clip) {
      while (j < layers.length && layers[j].group === layers[i].group && layers[j].clip && frameNumber(layers[j].name)?.base === f.base) j++;
    }
    const run = layers.slice(i, j);
    const byStart = [...run].sort((a, b) => a.clip?.start - b.clip?.start);
    const turns = run.length > 1 && byStart.every((l, k) => k === 0 || l.clip.start >= byStart[k - 1].clip.end - EPS);
    if (turns) runs.push({ layers: run, base: f.base });
    else for (const l of run) runs.push({ layers: [l], base: null });
    i = j;
  }
  const groupSize = new Map();
  for (const l of layers) if (l.group !== null && l.group !== undefined) groupSize.set(l.group, (groupSize.get(l.group) ?? 0) + 1);

  const duration = timeline?.duration ?? 0;
  const partial = (l) => l.clip && (l.clip.start > EPS || l.clip.end < duration - EPS);
  const animated = !!timeline && duration > 0 && layers.some(partial);
  const count = animated ? Math.max(1, Math.round(duration * (timeline.fps || 30))) : 1;
  // Exactly on the frames (no rounding), so frame n shows frame n's picture.
  const times = Array.from({ length: count }, (_, i) => i / (timeline?.fps || 30));

  const frames = [];
  const slots = runs.map(({ layers: run, base }) => {
    const first = run[0];
    const sequence = run.length > 1;
    const name = sequence ? (first.group && groupSize.get(first.group) === run.length ? first.group : base) : first.name;
    if (sequence) frames.push(name);
    // Which picture shows at each frame: the one whose clip covers it (all of a still layer's).
    const shown = times.map((t) => {
      if (!animated) return sequence ? Math.max(0, run.findIndex((l) => l.clip.start <= t + EPS && t < l.clip.end - EPS)) : 0;
      return run.findIndex((l) => !l.clip || (l.clip.start <= t + EPS && t < l.clip.end - EPS));
    });
    // The PSD group it sits in becomes a slot group (not when the part took the group's name).
    const group = first.group && name !== first.group ? first.group : null;
    return { name, group, hidden: run.every((l) => l.hidden), blend: first.blend, pictures: run.map((l) => l.picture), shown };
  });
  const animations = animated ? [{ name: stem, steps: times.map((time, frame) => ({ frame, time })), duration: Math.round(duration * 1e6) / 1e6, variant: null }] : [];
  return { slots, animations, frames };
}

// Clipping masks. A layer clipped to the one below it (Photoshop's and Clip Studio's "clip to layer
// below") only shows inside that layer's pixels. Slots can't do that cheaply, so on import the
// clipped layers are painted into the layer they clip to, with their blend modes, and the result
// keeps the base layer's outline. The PSD stays editable: reimport bakes it again.

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lum = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;
function clipColor(r, g, b) {
  const l = lum(r, g, b);
  const n = Math.min(r, g, b);
  const x = Math.max(r, g, b);
  if (n < 0) [r, g, b] = [r, g, b].map((c) => l + ((c - l) * l) / (l - n || 1));
  if (x > 1) [r, g, b] = [r, g, b].map((c) => l + ((c - l) * (1 - l)) / (x - l || 1));
  return [r, g, b];
}
const setLum = (r, g, b, l) => {
  const d = l - lum(r, g, b);
  return clipColor(r + d, g + d, b + d);
};
const sat = (r, g, b) => Math.max(r, g, b) - Math.min(r, g, b);
function setSat(c, s) {
  const order = [0, 1, 2].sort((i, j) => c[i] - c[j]);
  const out = [0, 0, 0];
  const [lo, mid, hi] = order;
  if (c[hi] > c[lo]) {
    out[mid] = ((c[mid] - c[lo]) * s) / (c[hi] - c[lo]);
    out[hi] = s;
  }
  return out;
}

/** Photoshop's separable blend modes on one channel (0..1): backdrop b, source s. */
const SEPARABLE = {
  normal: (b, s) => s,
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  overlay: (b, s) => (b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  darken: Math.min,
  lighten: Math.max,
  'color dodge': (b, s) => (b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
  'color burn': (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  'hard light': (b, s) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  'soft light': (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
  subtract: (b, s) => clamp01(b - s),
  divide: (b, s) => (s <= 0 ? 1 : clamp01(b / s)),
  'linear dodge': (b, s) => Math.min(1, b + s),
  'linear burn': (b, s) => Math.max(0, b + s - 1),
  'linear light': (b, s) => clamp01(b + 2 * s - 1),
  'vivid light': (b, s) => (s <= 0.5 ? (s <= 0 ? 0 : clamp01(1 - (1 - b) / (2 * s))) : s >= 1 ? 1 : clamp01(b / (2 * (1 - s)))),
  'pin light': (b, s) => (s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1)),
  'hard mix': (b, s) => (b + s >= 1 ? 1 : 0),
};
/** The non-separable ones, on whole colours. */
const NON_SEPARABLE = {
  hue: (b, s) => setLum(...setSat(s, sat(...b)), lum(...b)),
  saturation: (b, s) => setLum(...setSat(b, sat(...s)), lum(...b)),
  color: (b, s) => setLum(...s, lum(...b)),
  luminosity: (b, s) => setLum(...b, lum(...s)),
};
const ALIASES = { 'pass through': 'normal', dissolve: 'normal', 'darker color': 'darken', 'lighter color': 'lighten' };

const BAKED_EXACTLY = new Set([...Object.keys(SEPARABLE), ...Object.keys(NON_SEPARABLE), 'pass through']);
/** Whether bakeClipped paints `mode` exactly (dissolve, darker and lighter color are approximated). */
export const bakesExactly = (mode = 'normal') => BAKED_EXACTLY.has(mode);

/**
 * Paints `layers` (clipped to `base`, bottom-most first) into a copy of base's pixels. Each picture
 * is { data (RGBA bytes), width, height, x, y } in PSD coordinates, the layers also with `mode`
 * (Photoshop's blend mode name). Layer opacity is expected in the alpha already. The result has
 * base's size and alpha: clipped paint never shows outside it. Returns the new RGBA bytes.
 */
export function bakeClipped(base, layers) {
  const out = new Uint8ClampedArray(base.data);
  const { width: bw, height: bh } = base;
  for (const layer of layers) {
    const mode = ALIASES[layer.mode] ?? layer.mode ?? 'normal';
    const fn = SEPARABLE[mode];
    const whole = NON_SEPARABLE[mode];
    const blend = fn || whole ? mode : 'normal';
    const x0 = Math.max(0, layer.x - base.x);
    const y0 = Math.max(0, layer.y - base.y);
    const x1 = Math.min(bw, layer.x + layer.width - base.x);
    const y1 = Math.min(bh, layer.y + layer.height - base.y);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const d = (y * bw + x) * 4;
        if (out[d + 3] === 0) continue;
        const s = ((y + base.y - layer.y) * layer.width + (x + base.x - layer.x)) * 4;
        const a = layer.data[s + 3] / 255;
        if (a === 0) continue;
        // Blended over the base as if it were opaque: the base's own alpha is kept as the outline.
        const cb = [out[d] / 255, out[d + 1] / 255, out[d + 2] / 255];
        const cs = [layer.data[s] / 255, layer.data[s + 1] / 255, layer.data[s + 2] / 255];
        const mixed = whole ? whole(cb, cs) : cb.map((c, k) => (SEPARABLE[blend] ?? SEPARABLE.normal)(c, cs[k]));
        for (let k = 0; k < 3; k++) out[d + k] = Math.round((cb[k] * (1 - a) + clamp01(mixed[k]) * a) * 255);
      }
    }
  }
  return out;
}

/**
 * Sorts flattened PSD siblings into what gets baked: a layer with `clipping` set joins the nearest
 * pixel layer below it in the same group as one of its `clipped` layers, and is not a part of its
 * own. Clipped to a group, or with nothing below, it stays a part. `entries` are one group's
 * children in order (bottom-most first), each { layer, pixel (a pixel layer, not a group) }.
 * Returns, for each entry, the index of the base it clips to, or -1.
 */
export function clipBases(entries) {
  let base = -1;
  return entries.map((e, i) => {
    if (!e.layer.clipping) {
      base = e.pixel ? i : -1;
      return -1;
    }
    return e.pixel ? base : -1;
  });
}
