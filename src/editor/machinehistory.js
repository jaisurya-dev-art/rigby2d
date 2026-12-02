// SPDX-License-Identifier: MIT OR Apache-2.0
// The state machine debugger's timeline, under the graph while previewing: the recorded session
// (machinepreview.js) from its start to now, a lane per layer showing which state it was in (a
// transition shows as the state it leaves narrowing away), and marks for what was done to it (inputs
// set, triggers fired, travels), the event keys it fired and where the machine was edited. Click or
// drag to look back at any moment; the hover tip says what each layer was doing then.

import { canvasColor } from './canvascolors.js';
import { t } from './i18n.js';

const RULER = 16;
const LANE = 18;
const MARKS = 14;
const PAD = 8;
/** State colours, picked by name, so a state keeps its colour as the session grows. */
const HUES = [212, 34, 148, 286, 8, 188, 62, 330];
const TICKS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];

function hue(name) {
  let x = 0;
  for (let i = 0; i < name.length; i++) x = (x * 31 + name.charCodeAt(i)) | 0;
  return HUES[Math.abs(x) % HUES.length];
}

export class MachineHistory {
  /** `onSeek(frame)`: the user picked the moment after update `frame` (0: the start). */
  constructor({ onSeek }) {
    this.onSeek = onSeek;
    this.preview = null;
    this.names = [];
    this.drawn = '';
    this.el = document.createElement('div');
    this.el.className = 'sm-history';
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('aria-label', t('State machine history'));
    this.el.append(this.canvas);
    this.drag = false;
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.preview?.frames) return;
      this.drag = true;
      this.canvas.setPointerCapture(e.pointerId);
      this.seekAt(e);
    });
    this.canvas.addEventListener('pointermove', (e) => (this.drag ? this.seekAt(e) : this.hover(e)));
    const up = (e) => {
      this.drag = false;
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    };
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
  }

  /** Shows `preview`'s session; draws only when it changed (or the strip was resized). */
  update(preview, names) {
    this.preview = preview;
    this.names = names;
    const height = RULER + LANE * Math.max(1, names.length) + MARKS;
    if (this.el.style.height !== `${height}px`) this.el.style.height = `${height}px`;
    const w = this.canvas.clientWidth;
    const key = `${preview.revision}|${w}|${height}|${preview.cursor}|${preview.stale}|${names.join('\u0000')}`;
    if (key === this.drawn) return;
    this.drawn = key;
    this.draw();
  }

  /** Seconds the strip spans. */
  span() {
    return Math.max(this.preview.timeAt(this.preview.frames), 1);
  }

  x(seconds) {
    const w = this.canvas.clientWidth || 300;
    return PAD + (seconds / this.span()) * (w - 2 * PAD);
  }

  /** The update at a pointer position. */
  frameAt(e) {
    const w = this.canvas.clientWidth || 300;
    const r = this.canvas.getBoundingClientRect();
    const seconds = ((e.clientX - r.left - PAD) / (w - 2 * PAD)) * this.span();
    const p = this.preview;
    if (seconds >= p.timeAt(p.frames)) return p.frames;
    return p.frameAt(seconds);
  }

  seekAt(e) {
    const f = this.frameAt(e);
    if (f !== this.preview.cursor) this.onSeek(f);
  }

  hover(e) {
    const p = this.preview;
    if (!p?.frames) {
      this.canvas.title = '';
      return;
    }
    const f = this.frameAt(e);
    const h = p.history[Math.max(0, f - 1)];
    const lines = [`${p.timeAt(f).toFixed(2)} s · ${t('update {n}', { n: f })}`];
    if (f > 0 && h) {
      h.layers.forEach(([state, from, , progress], i) => {
        lines.push(`${this.names[i] ?? i}: ${from !== null ? `${from} → ${state} ${Math.round(progress * 100)}%` : state}`);
      });
    }
    for (const op of p.script) if (op[0] === Math.max(0, f - 1)) lines.push(`${op[1]} ${op.slice(2).map((v) => JSON.stringify(v)).join(' ')}`);
    for (const ev of p.events) if (ev.frame === f) lines.push(`${t('event')} ${ev.text}`);
    this.canvas.title = lines.join('\n');
  }

  draw() {
    const el = this.canvas;
    const p = this.preview;
    const dpr = globalThis.devicePixelRatio || 1;
    const w = el.clientWidth || 300;
    const ht = el.clientHeight || 60;
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(ht * dpr)) {
      el.width = Math.round(w * dpr);
      el.height = Math.round(ht * dpr);
    }
    const g = el.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const c = {
      bg: canvasColor('--tl-bg', canvasColor('--surface-0', 'black')),
      line: canvasColor('--tl-line', canvasColor('--line', 'dimgray')),
      text: canvasColor('--tl-text', canvasColor('--fg', 'white')),
      dim: canvasColor('--tl-label', canvasColor('--fg-muted', 'gray')),
      accent: canvasColor('--accent', canvasColor('--ui-accent', 'royalblue')),
      event: canvasColor('--success', 'seagreen'),
      edit: canvasColor('--danger', 'tomato'),
      head: canvasColor('--warning', 'orange'),
    };
    g.fillStyle = c.bg;
    g.fillRect(0, 0, w, ht);
    g.font = '10px system-ui, sans-serif';
    g.textBaseline = 'middle';
    const span = this.span();
    // Ruler: seconds.
    const step = TICKS.find((s) => (s / span) * (w - 2 * PAD) >= 48) ?? 60;
    g.strokeStyle = c.line;
    g.fillStyle = c.dim;
    g.textAlign = 'left';
    g.beginPath();
    for (let s = 0; s <= span + 1e-9; s += step) {
      const x = Math.round(this.x(s)) + 0.5;
      g.moveTo(x, RULER - 5);
      g.lineTo(x, RULER);
      g.fillText(`${+s.toFixed(2)}s`, x + 2, RULER / 2 - 1);
    }
    g.moveTo(0, RULER + 0.5);
    g.lineTo(w, RULER + 0.5);
    g.stroke();
    const lanes = Math.max(1, this.names.length);
    const marksY = RULER + LANE * lanes;
    if (!p.frames) {
      g.fillStyle = c.dim;
      g.textAlign = 'center';
      g.fillText(t('The session records from Start. Click here later to look back.'), w / 2, RULER + (ht - RULER) / 2);
      return;
    }
    // A lane per layer: runs of one state, a transition as the state left narrowing away.
    for (let li = 0; li < this.names.length; li++) {
      const y0 = RULER + li * LANE + 2;
      const lh = LANE - 4;
      let runStart = 0;
      let runState = null;
      const label = (state, a, b) => {
        const x0 = this.x(p.timeAt(a));
        const x1 = this.x(p.timeAt(b));
        if (x1 - x0 < 30) return;
        g.save();
        g.beginPath();
        g.rect(x0, y0, x1 - x0, lh);
        g.clip();
        g.fillStyle = c.text;
        g.textAlign = 'left';
        g.fillText(state, x0 + 4, y0 + lh / 2);
        g.restore();
      };
      // Each pixel column is painted once, with the last update that ends in it (many updates can
      // share a column), so translucent colours don't add up.
      // Edges on device pixels, so neighbouring columns meet without a seam.
      const snap = (v) => Math.round(v * dpr) / dpr;
      let px = snap(this.x(0));
      for (let f = 0; f < p.frames; f++) {
        const [state, from, , progress] = p.history[f].layers[li] ?? [null, null, null, 0];
        if (state === null) continue;
        const end = snap(this.x(p.history[f].time));
        const next = p.history[f + 1];
        if (end > px && !(next && snap(this.x(next.time)) === end)) {
          g.fillStyle = `hsla(${hue(state)}, 55%, 52%, 0.55)`;
          g.fillRect(px, y0, end - px, lh);
          if (from !== null) {
            const part = snap(lh * (1 - progress));
            g.fillStyle = `hsla(${hue(from)}, 55%, 52%, 0.85)`;
            g.fillRect(px, y0 + lh - part, end - px, part);
          }
          px = end;
        }
        if (state !== runState) {
          if (runState !== null) label(runState, runStart, f);
          runState = state;
          runStart = f;
        }
      }
      if (runState !== null) label(runState, runStart, p.frames);
    }
    // Lane names, on the right.
    g.textAlign = 'left';
    for (let li = 0; li < this.names.length; li++) {
      const y = RULER + li * LANE + LANE / 2;
      const tw = g.measureText(this.names[li]).width;
      g.fillStyle = c.bg;
      g.fillRect(w - PAD - tw - 6, y - 6, tw + 6, 12);
      g.fillStyle = c.dim;
      g.fillText(this.names[li], w - PAD - tw - 3, y);
    }
    // Marks: what was done (ticks), events fired (dots), edits (red bars across the lanes).
    g.strokeStyle = c.line;
    g.beginPath();
    g.moveTo(0, marksY + 0.5);
    g.lineTo(w, marksY + 0.5);
    g.stroke();
    const my = marksY + MARKS / 2;
    g.fillStyle = c.accent;
    for (const op of p.script) {
      const x = Math.round(this.x(p.timeAt(op[0])));
      g.fillRect(x - 1, marksY + 2, 2, MARKS - 4);
    }
    g.fillStyle = c.event;
    for (const ev of p.events) {
      g.beginPath();
      g.arc(this.x(p.timeAt(ev.frame)), my, 2.5, 0, Math.PI * 2);
      g.fill();
    }
    if (p.stale && p.edits.length) {
      g.fillStyle = c.edit;
      for (const f of p.edits) g.fillRect(Math.round(this.x(p.timeAt(f))) - 1, RULER, 2, ht - RULER);
      g.textAlign = 'right';
      g.fillText(t('Edited: look back to replay with the edited machine'), w - PAD, my);
    }
    // Playhead: the moment shown.
    const at = p.cursor ?? p.frames;
    const hx = Math.round(this.x(p.timeAt(at))) + 0.5;
    g.strokeStyle = c.head;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(hx, 0);
    g.lineTo(hx, ht);
    g.stroke();
    g.lineWidth = 1;
    g.fillStyle = c.head;
    g.beginPath();
    g.moveTo(hx - 4, 0);
    g.lineTo(hx + 4, 0);
    g.lineTo(hx, 5);
    g.fill();
  }
}
