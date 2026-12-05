// SPDX-License-Identifier: MIT OR Apache-2.0
// Timeline helpers: the play range (an editor-only start and end frame that playback loops inside,
// saved in the work file but never exported) and frame/second text for the Length field.

/** [start, end] in seconds that playback stays between: the play range, or the whole animation. */
export function playBounds(anim) {
  const d = anim.duration;
  const r = anim.range;
  if (!r) return [0, d];
  const lo = Math.min(Math.max(r[0], 0), d);
  const hi = Math.min(Math.max(r[1], lo), d);
  return hi > lo ? [lo, hi] : [0, d];
}

/**
 * Reads a length typed as frames ("90", "90f") or seconds ("3s", "1.5 s"), in frames at `fps`.
 * NaN when it is neither.
 */
export function parseFrames(text, fps) {
  const m = /^\s*(-?\d+(?:\.\d+)?|-?\.\d+)\s*(s|sec|secs|seconds?|f|frames?)?\s*$/i.exec(String(text));
  if (!m) return NaN;
  const v = Number(m[1]);
  return m[2] && m[2][0].toLowerCase() === 's' ? Math.round(v * fps) : Math.round(v);
}

/** "27 f (0.89 s)": frames, with the seconds they make at `fps`. */
export function framesText(frames, fps) {
  return `${frames} f (${(frames / fps).toFixed(2)} s)`;
}
