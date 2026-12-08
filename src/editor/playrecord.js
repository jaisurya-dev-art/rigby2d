// SPDX-License-Identifier: MIT OR Apache-2.0
// Recording Play mode as a video: what the viewport shows (the character, the stage, hitboxes, the
// dummy and pop-ups, not the HUD) is copied each frame onto one canvas, which the browser's
// MediaRecorder encodes. Good for a devlog clip or a bug report. WebM where the platform can
// write it (Chromium: the browser editor, Windows and Linux), else MP4 (WebKit on macOS).

/** Frames a second the recording asks for. */
const FPS = 60;
/** Bits a second, sharp enough for line art. */
const BITRATE = 12_000_000;

/** The container and codec to record with: { mime, ext }, or null when the platform cannot record. */
export function recordFormat() {
  const MR = globalThis.MediaRecorder;
  if (typeof MR !== 'function' || typeof HTMLCanvasElement?.prototype?.captureStream !== 'function') return null;
  const options = [
    ['video/webm;codecs=vp9', 'webm'],
    ['video/webm;codecs=vp8', 'webm'],
    ['video/webm', 'webm'],
    ['video/mp4;codecs=avc1', 'mp4'],
    ['video/mp4', 'mp4'],
  ];
  const found = options.find(([mime]) => MR.isTypeSupported?.(mime));
  return found ? { mime: found[0], ext: found[1] } : null;
}

export class PlayRecorder {
  /** `layers`: the canvases to copy, bottom first (the WebGL view, then the overlay). */
  constructor(layers) {
    this.layers = layers;
    this.format = recordFormat();
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.chunks = [];
    this.recorder = null;
    this.started = 0;
  }

  get recording() {
    return this.recorder?.state === 'recording';
  }

  /** Seconds recorded so far. */
  get seconds() {
    return this.recording ? (performance.now() - this.started) / 1000 : 0;
  }

  start() {
    if (!this.format || this.recording) return false;
    this.frame();
    const stream = this.canvas.captureStream(FPS);
    this.chunks = [];
    this.recorder = new MediaRecorder(stream, { mimeType: this.format.mime, videoBitsPerSecond: BITRATE });
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.recorder.start(1000);
    this.started = performance.now();
    return true;
  }

  /** Copies the viewport onto the recorded canvas (once a frame while recording). */
  frame() {
    const shown = this.layers.filter((c) => c && !c.hidden && c.width > 0);
    const base = shown[0];
    if (!base) return;
    // Even sizes: video encoders need them.
    const w = base.width & ~1;
    const h = base.height & ~1;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.clearRect(0, 0, w, h);
    for (const c of shown) this.ctx.drawImage(c, 0, 0, w, h);
  }

  /** Stops, resolving with the video's bytes (a Uint8Array), or null when nothing was recorded. */
  stop() {
    const r = this.recorder;
    if (!r || r.state === 'inactive') return Promise.resolve(null);
    return new Promise((resolve) => {
      r.onstop = async () => {
        const blob = new Blob(this.chunks, { type: this.format.mime });
        this.chunks = [];
        this.recorder = null;
        resolve(blob.size ? new Uint8Array(await blob.arrayBuffer()) : null);
      };
      r.stop();
    });
  }
}
