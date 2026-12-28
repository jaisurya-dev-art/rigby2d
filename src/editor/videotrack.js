// SPDX-License-Identifier: MIT OR Apache-2.0
// Video to skeleton, the tracking half: MediaPipe Pose finds the actor's 33 body points in each frame
// of a video, on this computer (the GPU when it can, else the CPU). The wasm and the model ship with
// the editor (vite.config.js serves them at /mediapipe/), so nothing is uploaded and it works
// offline and MediaPipe's usage metrics are taken out. The result is the track core/mocap.js turns into keys.

import { unswap } from '../core/mocap.js';

let loading = null;

/** The pose tracker, made once: { tracker, device ('GPU' or 'CPU') }. */
export function poseTracker() {
  loading ??= (async () => {
    const { FilesetResolver, PoseLandmarker } = await import('@mediapipe/tasks-vision');
    const base = new URL(`${import.meta.env.BASE_URL}mediapipe`, location.href).href;
    const fileset = await FilesetResolver.forVisionTasks(base);
    const make = (delegate) =>
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${base}/pose_landmarker_full.task`, delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
    try {
      return { tracker: await make('GPU'), device: 'GPU' };
    } catch {
      return { tracker: await make('CPU'), device: 'CPU' };
    }
  })();
  loading.catch(() => (loading = null));
  return loading;
}

/** A video element playing `bytes` (a File, Blob or Uint8Array), ready to seek. */
export async function openVideo(bytes, type = 'video/mp4') {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  await new Promise((resolve, reject) => {
    video.onloadeddata = resolve;
    video.onerror = () => reject(new Error('This video cannot be played here (try an MP4 or WebM).'));
  });
  return { video, url, close: () => URL.revokeObjectURL(url) };
}

/** Moves `video` to `time` seconds and waits until that frame is shown. */
export function seek(video, time) {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - time) < 1e-4 && video.readyState >= 2) return resolve();
    const done = () => {
      video.removeEventListener('seeked', done);
      resolve();
    };
    video.addEventListener('seeked', done);
    video.currentTime = time;
  });
}

const round = (v, d) => Math.round(v * d) / d;

const mix = (a, b, k, d) => a.map((p, j) => p.map((v, c) => round(v + (b[j][c] - v) * k, d[c])));

/**
 * The tracked pictures (`samples`: [{ time, frame }], rising times) as `n` frames at `fps` from
 * `start`: a frame between two pictures is mixed from both, unless they are over `gap` seconds apart
 * or the actor was lost in one, where the nearer picture counts.
 */
export function resample(samples, { fps, start, n, gap = 0.25 }) {
  const out = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const time = start + i / fps;
    while (k + 1 < samples.length && samples[k + 1].time <= time) k++;
    const a = samples[k];
    const b = samples[k + 1];
    if (!a) out.push(null);
    else if (!b || time <= a.time) out.push(a.frame);
    else {
      const w = (time - a.time) / (b.time - a.time);
      if (a.frame && b.frame && b.time - a.time <= gap && w > 0.02 && w < 0.98) out.push({ image: mix(a.frame.image, b.frame.image, w, [100, 100, 1e4, 1e3]), world: mix(a.frame.world, b.frame.world, w, [1e4, 1e4, 1e4]) });
      else out.push(w < 0.5 ? a.frame : b.frame);
    }
  }
  return out;
}

/** Playback speeds browsers accept. */
const SLOWEST = 0.0625;
const FASTEST = 2;

/**
 * Plays `video` from its current time and calls `each(time)` for the pictures it shows, up to `end`.
 * Playback slows down to what `each` can keep up with. Returns the time it reached: before `end` when
 * the video does not play (a hidden window shows no pictures).
 */
async function playThrough(video, end, each, signal) {
  if (!video.requestVideoFrameCallback) return video.currentTime;
  const { muted } = video;
  let reached = video.currentTime;
  let interval = 1 / 30; // seconds between the video's pictures
  let cost = 0.08; // seconds one picture takes
  let last = null;
  let handle = 0;
  let timer = 0;
  video.muted = true;
  video.playbackRate = 0.25;
  try {
    await new Promise((resolve, reject) => {
      const alive = () => {
        clearTimeout(timer);
        timer = setTimeout(resolve, 3000);
      };
      const shown = (now, meta) => {
        if (signal?.aborted) return resolve();
        const time = meta.mediaTime;
        if (time > end + 1e-3) {
          reached = end;
          return resolve();
        }
        handle = video.requestVideoFrameCallback(shown);
        try {
          if (time > reached + 1e-4) {
            if (last !== null) interval = Math.min(interval, Math.max(1 / 240, time - last));
            last = time;
            const t0 = performance.now();
            each(time);
            cost += ((performance.now() - t0) / 1000 - cost) * 0.2;
            reached = time;
            const rate = Math.max(SLOWEST, Math.min(FASTEST, interval / (cost * 1.35)));
            if (Math.abs(rate - video.playbackRate) > video.playbackRate * 0.1) video.playbackRate = rate;
          }
        } catch (e) {
          return reject(e);
        }
        alive();
      };
      video.onended = () => {
        reached = end;
        resolve();
      };
      alive();
      handle = video.requestVideoFrameCallback(shown);
      video.play().catch(() => resolve());
    });
  } finally {
    clearTimeout(timer);
    video.cancelVideoFrameCallback(handle);
    video.onended = null;
    video.pause();
    video.playbackRate = 1;
    video.muted = muted;
  }
  return reached;
}

/**
 * Tracks the actor in `video` from `start` to `end` seconds, as `fps` frames a second. `box` ({ x, y,
 * w, h } in video pixels) tracks only that part of the picture, for a video with several people.
 * The video is played through once, which is far faster than seeking to each frame: a video with few
 * keyframes decodes from the last one at every seek. Seeking is the fallback.
 * `onFrame(time, frame)` hears each tracked picture (frame is null when no one was found); `signal`
 * (an AbortSignal) stops it.
 * Returns { width, height, fps, frames: [{ image: [[x, y, z, visibility]…], world: [[x, y, z]…] } |
 * null] }, image points in video pixels and world points in meters about the hips.
 */
export async function trackVideo(video, { fps = 30, start = 0, end = video.duration, box = null, onFrame = null, signal = null } = {}) {
  const { tracker } = await poseTracker();
  const width = video.videoWidth;
  const height = video.videoHeight;
  const crop = box ? { x: Math.round(box.x), y: Math.round(box.y), w: Math.max(16, Math.round(box.w)), h: Math.max(16, Math.round(box.h)) } : { x: 0, y: 0, w: width, h: height };
  let source = video;
  if (box) {
    source = document.createElement('canvas');
    source.width = crop.w;
    source.height = crop.h;
  }
  const ctx = box ? source.getContext('2d') : null;
  const n = Math.max(1, Math.floor((end - start) * fps + 1e-6) + 1);
  const samples = [];
  // VIDEO mode wants rising timestamps: a fresh run starts after the last one.
  const offset = (trackVideo.clock = (trackVideo.clock ?? 0) + 1e7);
  const each = (time) => {
    if (ctx) {
      ctx.clearRect(0, 0, crop.w, crop.h);
      ctx.drawImage(video, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    }
    const result = tracker.detectForVideo(source, offset + (time - start) * 1000);
    const lm = result.landmarks[0];
    const wl = result.worldLandmarks[0];
    const frame = lm
      ? {
          image: lm.map((p) => [round(crop.x + p.x * crop.w, 100), round(crop.y + p.y * crop.h, 100), round(p.z, 1e4), round(p.visibility ?? 0, 1e3)]),
          world: wl.map((p) => [round(p.x, 1e4), round(p.y, 1e4), round(p.z, 1e4)]),
        }
      : null;
    samples.push({ time, frame });
    onFrame?.(time, frame);
  };
  const stopped = () => {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
  };
  stopped();
  await seek(video, Math.min(start, video.duration - 1e-3));
  each(start);
  const last = start + (n - 1) / fps;
  const reached = n > 1 ? await playThrough(video, last, each, signal) : last;
  stopped();
  // Whatever playing did not reach.
  for (let i = Math.floor((reached - start) * fps + 1e-6) + 1; i < n; i++) {
    stopped();
    const time = start + i / fps;
    await seek(video, Math.min(time, video.duration - 1e-3));
    each(time);
    // Let the dialog draw now and then.
    if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
  }
  // Left and right are put straight first: mixing a swapped picture with a good one would fold the limbs.
  const { frames } = unswap(samples.map((s) => s.frame));
  return { width, height, fps, frames: resample(samples.map((s, i) => ({ time: s.time, frame: frames[i] })), { fps, start, n }) };
}

/** The lines between tracked points drawn over the video (pairs of MediaPipe indices). */
export const BONES = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [15, 19], [12, 14], [14, 16], [16, 20],
  [23, 25], [25, 27], [27, 31], [27, 29], [24, 26], [26, 28], [28, 32], [28, 30],
  [0, 7], [0, 8],
];
