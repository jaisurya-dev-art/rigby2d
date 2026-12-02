// SPDX-License-Identifier: MIT OR Apache-2.0
// The 2D blend pad in the State machine panel: a blend2d state's points on a plane, with the
// triangles (freeform) or directions (directional) the runtime blends between, and a probe whose
// position shows each point's weight. Drag a point to move it (saved on release); drag anywhere else
// to move the probe. While previewing, the probe is the machine's input, so dragging it steers the
// character.

import { directionalWeights, directions, freeformWeights, triangulate } from '../core/blend2d.js';
import { canvasColor } from './canvascolors.js';

const HEIGHT = 180;
const HIT = 8;

export class BlendPad {
  /**
   * `onMove(index, [x, y])`: a point was dragged there. `onProbe([x, y])`: the probe moved (the
   * pad keeps it either way).
   */
  constructor({ onMove, onProbe }) {
    this.onMove = onMove;
    this.onProbe = onProbe;
    this.points = [];
    this.names = [];
    this.mode = 'freeform';
    this.probe = [0, 0];
    this.drag = null;
    this.el = document.createElement('canvas');
    this.el.className = 'sm-pad';
    this.el.style.height = `${HEIGHT}px`;
    this.el.addEventListener('pointerdown', (e) => this.down(e));
    this.el.addEventListener('pointermove', (e) => this.move(e));
    this.el.addEventListener('pointerup', (e) => this.up(e));
    this.el.addEventListener('pointercancel', (e) => this.up(e));
  }

  /** Shows `points` ({ animation, at }), blended by `mode`. */
  set(points, mode) {
    this.points = points.map((p) => [Number(p.at?.[0]) || 0, Number(p.at?.[1]) || 0]);
    this.names = points.map((p) => p.animation ?? '');
    this.mode = mode === 'directional' ? 'directional' : 'freeform';
    this.prep = this.mode === 'directional' ? directions(this.points) : triangulate(this.points);
    // The view keeps its scale while a point is dragged, so the point stays under the pointer.
    if (!this.drag) {
      let e = 1;
      for (const [x, y] of this.points) e = Math.max(e, Math.abs(x), Math.abs(y));
      this.extent = e * 1.2;
    }
  }

  /** Each point's weight at the probe. */
  weights() {
    const out = new Float64Array(this.points.length);
    if (!this.points.length) return out;
    const [x, y] = this.probe;
    return this.mode === 'directional' ? directionalWeights(this.prep, x, y, out) : freeformWeights(this.points, this.prep, x, y, out);
  }

  frame() {
    const w = this.el.clientWidth || 200;
    const ht = this.el.clientHeight || HEIGHT;
    const r = Math.min(w, ht) / 2 - 14;
    return { w, ht, cx: w / 2, cy: ht / 2, k: r / this.extent };
  }

  toScreen([x, y]) {
    const f = this.frame();
    return [f.cx + x * f.k, f.cy - y * f.k];
  }

  fromScreen(sx, sy) {
    const f = this.frame();
    const snap = (v) => Math.round(v * 20) / 20;
    return [snap((sx - f.cx) / f.k), snap((f.cy - sy) / f.k)];
  }

  local(e) {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  down(e) {
    if (e.button !== 0) return;
    const [sx, sy] = this.local(e);
    let hit = -1;
    let best = HIT * HIT;
    this.points.forEach((p, i) => {
      const [px, py] = this.toScreen(p);
      const d = (px - sx) ** 2 + (py - sy) ** 2;
      if (d <= best) {
        best = d;
        hit = i;
      }
    });
    this.el.setPointerCapture(e.pointerId);
    this.drag = hit >= 0 && this.onMove ? { point: hit } : { probe: true };
    this.move(e);
  }

  move(e) {
    if (!this.drag) {
      this.hover(e);
      return;
    }
    const at = this.fromScreen(...this.local(e));
    if (this.drag.probe) {
      this.probe = at;
      this.onProbe?.(at.slice());
    } else {
      this.points[this.drag.point] = at;
      this.prep = this.mode === 'directional' ? directions(this.points) : triangulate(this.points);
    }
    this.draw();
  }

  up(e) {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    if (drag.point !== undefined) this.onMove(drag.point, this.points[drag.point].slice());
  }

  hover(e) {
    const [sx, sy] = this.local(e);
    const over = this.points.some((p) => {
      const [px, py] = this.toScreen(p);
      return (px - sx) ** 2 + (py - sy) ** 2 <= HIT * HIT;
    });
    this.el.style.cursor = over && this.onMove ? 'grab' : 'crosshair';
  }

  draw() {
    const el = this.el;
    const dpr = globalThis.devicePixelRatio || 1;
    const { w, ht, cx, cy, k } = this.frame();
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(ht * dpr)) {
      el.width = Math.round(w * dpr);
      el.height = Math.round(ht * dpr);
    }
    const g = el.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const c = {
      bg: canvasColor('--tl-bg', canvasColor('--surface-0', 'black')),
      grid: canvasColor('--line-soft', canvasColor('--line', 'dimgray')),
      line: canvasColor('--tl-line', canvasColor('--line', 'dimgray')),
      text: canvasColor('--tl-text', canvasColor('--fg', 'white')),
      dim: canvasColor('--tl-label', canvasColor('--fg-muted', 'gray')),
      accent: canvasColor('--accent', canvasColor('--ui-accent', 'royalblue')),
      probe: canvasColor('--warning', 'orange'),
    };
    g.fillStyle = c.bg;
    g.fillRect(0, 0, w, ht);
    // Unit grid and the axes through 0, 0.
    g.strokeStyle = c.grid;
    g.lineWidth = 1;
    g.beginPath();
    for (let v = -Math.floor(this.extent); v <= this.extent; v++) {
      g.moveTo(cx + v * k + 0.5, 0);
      g.lineTo(cx + v * k + 0.5, ht);
      g.moveTo(0, cy - v * k + 0.5);
      g.lineTo(w, cy - v * k + 0.5);
    }
    g.stroke();
    // What the runtime blends between.
    const pts = this.points;
    const at = (i) => this.toScreen(pts[i]);
    g.strokeStyle = c.line;
    g.beginPath();
    if (this.mode === 'directional') {
      const { origin, dirs } = this.prep;
      const o = origin >= 0 ? at(origin) : [cx, cy];
      dirs.forEach((d, i) => {
        const p = at(d.index);
        g.moveTo(...o);
        g.lineTo(...p);
        if (dirs.length > 1) {
          g.lineTo(...at(dirs[(i + 1) % dirs.length].index));
        }
      });
    } else {
      for (const [a, b, cc] of this.prep.triangles) {
        g.moveTo(...at(a));
        g.lineTo(...at(b));
        g.lineTo(...at(cc));
        g.closePath();
      }
      if (!this.prep.triangles.length) {
        for (const [a, b] of this.prep.edges) {
          g.moveTo(...at(a));
          g.lineTo(...at(b));
        }
      }
    }
    g.stroke();
    // Points, sized and lit by their weight at the probe.
    const weights = this.weights();
    g.font = '10px system-ui, sans-serif';
    g.textBaseline = 'middle';
    pts.forEach((p, i) => {
      const [x, y] = at(i);
      const wt = weights[i];
      g.globalAlpha = 0.35 + 0.65 * wt;
      g.fillStyle = c.accent;
      g.beginPath();
      g.arc(x, y, 3.5 + 4 * wt, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
      g.fillStyle = wt > 0 ? c.text : c.dim;
      const label = wt > 0.005 ? `${this.names[i]} ${Math.round(wt * 100)}%` : this.names[i];
      const right = x < w - 80;
      g.textAlign = right ? 'left' : 'right';
      g.fillText(label, x + (right ? 10 : -10), y);
    });
    // The probe.
    const [px, py] = this.toScreen(this.probe);
    g.strokeStyle = c.probe;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(px, py, 5, 0, Math.PI * 2);
    g.moveTo(px - 9, py);
    g.lineTo(px - 6, py);
    g.moveTo(px + 6, py);
    g.lineTo(px + 9, py);
    g.moveTo(px, py - 9);
    g.lineTo(px, py - 6);
    g.moveTo(px, py + 6);
    g.lineTo(px, py + 9);
    g.stroke();
  }
}
