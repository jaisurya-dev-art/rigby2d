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
