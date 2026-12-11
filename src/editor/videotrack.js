// SPDX-License-Identifier: MIT OR Apache-2.0
// Video to skeleton, the tracking half: MediaPipe Pose finds the actor's 33 body points in each frame
// of a video, on this computer (the GPU when it can, else the CPU). The wasm and the model ship with
// the editor (vite.config.js serves them at /mediapipe/), so nothing is uploaded and it works
// offline. The result is the track core/mocap.js turns into keys.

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

/**
 * Tracks the actor in `video` from `start` to `end` seconds, `fps` frames a second. `box` ({ x, y,
 * w, h } in video pixels) tracks only that part of the picture, for a video with several people.
 * `onFrame(i, n, frame)` hears each frame (frame is null when no one was found); `signal` (an
 * AbortSignal) stops it.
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
  const frames = [];
  // VIDEO mode wants rising timestamps: a fresh run starts after the last one.
  const offset = (trackVideo.clock = (trackVideo.clock ?? 0) + 1e7);
  for (let i = 0; i < n; i++) {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    await seek(video, Math.min(start + i / fps, video.duration - 1e-3));
    if (ctx) {
      ctx.clearRect(0, 0, crop.w, crop.h);
      ctx.drawImage(video, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    }
    const result = tracker.detectForVideo(source, offset + (i * 1000) / fps);
    const lm = result.landmarks[0];
    const wl = result.worldLandmarks[0];
    const frame = lm
      ? {
          image: lm.map((p) => [round(crop.x + p.x * crop.w, 100), round(crop.y + p.y * crop.h, 100), round(p.z, 1e4), round(p.visibility ?? 0, 1e3)]),
          world: wl.map((p) => [round(p.x, 1e4), round(p.y, 1e4), round(p.z, 1e4)]),
        }
      : null;
    frames.push(frame);
    onFrame?.(i, n, frame);
    // Let the dialog draw now and then.
    if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
  }
  return { width, height, fps, frames };
}

/** The lines between tracked points drawn over the video (pairs of MediaPipe indices). */
export const BONES = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [15, 19], [12, 14], [14, 16], [16, 20],
  [23, 25], [25, 27], [27, 31], [27, 29], [24, 26], [26, 28], [28, 32], [28, 30],
  [0, 7], [0, 8],
];
