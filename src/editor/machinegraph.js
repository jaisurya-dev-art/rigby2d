// SPDX-License-Identifier: MIT OR Apache-2.0
// The State machine panel's graph: one layer's states as boxes, its transitions as arrows, drawn on
// a canvas. Drag a state to move it, drag from the dot on its right edge to another state to make a
// transition, drag the background to pan, and scroll to zoom. While the preview runs, the states the
// layer is in glow and a transition shows how far it has blended.
//
// Positions are the states' `editor` { x, y } (their centres, editor-only data the runtimes ignore).
// The graph only draws and reports gestures: the panel (machineui.js) makes the edits.

import { canvasColor } from './canvascolors.js';
import { t } from './i18n.js';
import { anyPosition, conditionText, groupMembers, statePositions, pickChance } from './machineedit.js';
import { ANY } from '../core/machinedata.js';

const NODE_W = 150;
const NODE_H = 40;
const ANY_W = 112;
const ANY_H = 30;
const GROUP_PAD = 26;
const PORT_R = 5;
const FONT = 'system-ui, "Segoe UI", sans-serif';

/** The graph's colours: theme tokens (themes.js, style.css), so it follows the theme. */
const colors = () => ({
  bg: canvasColor('--tl-bg', canvasColor('--surface-0', 'black')),
  grid: canvasColor('--graph-grid', canvasColor('--line', 'dimgray')),
  node: canvasColor('--tl-row', canvasColor('--surface-2', 'black')),
  nodeHi: canvasColor('--tl-row-hi', canvasColor('--surface-hover', 'dimgray')),
  line: canvasColor('--tl-line', canvasColor('--line', 'dimgray')),
  text: canvasColor('--tl-text', canvasColor('--fg', 'white')),
  dim: canvasColor('--tl-label', canvasColor('--fg-muted', 'gray')),
  soft: canvasColor('--line-soft', 'transparent'),
  accent: canvasColor('--accent', canvasColor('--ui-accent', 'royalblue')),
  entry: canvasColor('--success', 'seagreen'),
  active: canvasColor('--warning', 'orange'),
  warn: canvasColor('--danger', 'tomato'),
});

/** Where a transition end sits on a rectangle's edge, heading from its centre towards (tx, ty). */
function edgePoint(r, tx, ty) {
  const dx = tx - r.x;
  const dy = ty - r.y;
  if (!dx && !dy) return { x: r.x, y: r.y };
  const sx = r.w / 2 / Math.abs(dx || 1e-9);
  const sy = r.h / 2 / Math.abs(dy || 1e-9);
  const s = Math.min(sx, sy);
  return { x: r.x + dx * s, y: r.y + dy * s };
}

/** Distance from point p to segment ab. */
function segDist(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const k = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + dx * k), p.y - (a.y + dy * k));
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Text never drawn smaller than this on screen (px), however far the graph is zoomed out. */
const MIN_TEXT = 10;

/** Text cut to fit `max` px, with an ellipsis. */
function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

export class MachineGraph {
  /**
   * `on` receives the gestures: select(sel), move(kind, name, x, y) during a drag, moved() when it
   * ends, connect(from, to), open(sel, worldX, worldY, clientX, clientY) (double-click), menu(sel, worldX, worldY, clientX, clientY),
   * remove(sel). A selection is { kind: 'state' | 'any' | 'group' | 'transition', name | index } or null.
   */
  constructor(canvas, on) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.on = on;
    this.layer = null;
    this.sel = null;
    /** Pan and zoom per layer key: { x, y, zoom } (screen = world × zoom + (x, y)). */
    this.views = new Map();
    this.key = '';
    /** While the preview runs: { state, transition: { from, to, progress }, time } for this layer. */
    this.live = null;
    /** Lint on the layer shown: { states: Map(name → 'unreachable' | 'warning' | 'info'), dead: Set(transition index) }, or null. */
    this.lint = null;
    this.drag = null;
    this.hover = null;
    this.dirty = true;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.moveEvent(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', () => this.cancel());
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    canvas.addEventListener('dblclick', (e) => this.dblclick(e));
    canvas.addEventListener('contextmenu', (e) => this.contextmenu(e));
    canvas.addEventListener('keydown', (e) => this.keydown(e));
    canvas.tabIndex = 0;
  }

  /** Shows `layer` (stored data), whose pan and zoom are remembered under `key`. */
  show(layer, key, sel) {
    if (this.key !== key) this.dirty = true;
    this.layer = layer;
    this.key = key;
    this.sel = sel;
    if (!this.views.has(key)) {
      this.views.set(key, { x: 0, y: 0, zoom: 1, fresh: true });
    }
    this.dirty = true;
  }

  get view() {
    return this.views.get(this.key) ?? { x: 0, y: 0, zoom: 1 };
  }

  // ---- Geometry ----

  /** The boxes of the graph: states, the any-state node and groups, as { kind, name, x, y, w, h }. */
  boxes() {
    const layer = this.layer;
    if (!layer) return [];
    const out = [];
    const states = Array.isArray(layer.states) ? layer.states : [];
    const at = statePositions(layer);
    // Outer groups first, so inner ones draw on top; a group's box holds its states and inner groups.
    const groups = Array.isArray(layer.groups) ? layer.groups : [];
    const depth = (g) => {
      let d = 0;
      for (let p = g.parent; p && d < 64; p = groups.find((x) => x.name === p)?.parent) d++;
      return d;
    };
    for (const g of [...groups].sort((a, b) => depth(a) - depth(b))) {
      const members = groupMembers(layer, g.name).map((s) => at.get(s));
      if (!members.length) continue;
      const pad = GROUP_PAD - Math.min(3, depth(g)) * 7;
      const x0 = Math.min(...members.map((p) => p.x)) - NODE_W / 2 - pad;
      const x1 = Math.max(...members.map((p) => p.x)) + NODE_W / 2 + pad;
      const y0 = Math.min(...members.map((p) => p.y)) - NODE_H / 2 - pad - 12;
      const y1 = Math.max(...members.map((p) => p.y)) + NODE_H / 2 + pad;
      out.push({ kind: 'group', name: g.name, x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 });
    }
    const any = anyPosition(layer);
    out.push({ kind: 'any', name: ANY, x: any.x, y: any.y, w: ANY_W, h: ANY_H });
    for (const s of states) out.push({ kind: 'state', name: s.name, state: s, x: at.get(s).x, y: at.get(s).y, w: NODE_W, h: NODE_H });
    return out;
  }

  /** The box a transition end names ('any', a state or a group). */
  boxOf(boxes, name) {
    if (name === ANY) return boxes.find((b) => b.kind === 'any');
    return boxes.find((b) => b.kind === 'state' && b.name === name) ?? boxes.find((b) => b.kind === 'group' && b.name === name);
  }

  /** Each transition's drawn line: { index, t, a, b, loop } in world units. */
  arrows(boxes) {
    const list = Array.isArray(this.layer?.transitions) ? this.layer.transitions : [];
    const seen = new Map();
    const out = [];
    list.forEach((tr, index) => {
      const from = this.boxOf(boxes, tr.from);
      const to = this.boxOf(boxes, tr.to);
      if (!from || !to) return;
      const pair = `${tr.from}\u0000${tr.to}`;
      const k = seen.get(pair) ?? 0;
      seen.set(pair, k + 1);
      if (from === to) {
        out.push({ index, t: tr, loop: true, box: from, k });
        return;
      }
      // Lines run between the centres, moved sideways (to their right) so that A→B and B→A, and
      // several A→B, stay apart.
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const off = 7 + k * 11;
      const a = edgePoint(from, to.x + nx * off, to.y + ny * off);
      const b = edgePoint(to, from.x + nx * off, from.y + ny * off);
      out.push({ index, t: tr, a: { x: a.x + nx * off, y: a.y + ny * off }, b: { x: b.x + nx * off, y: b.y + ny * off } });
    });
    return out;
  }

  /**
   * Where the title of state or group `name` is drawn, on screen (px from the canvas's corner), for
   * renaming it in place: { x, y (middle), w, align, font }, or null.
   */
  titleBox(kind, name) {
    const b = this.boxes().find((x) => x.kind === kind && x.name === name);
    if (!b) return null;
    const v = this.view;
    const sx = (x) => x * v.zoom + v.x;
    const sy = (y) => y * v.zoom + v.y;
    if (kind === 'group') {
      const size = this.textSize(11) * v.zoom;
      return { x: sx(b.x - b.w / 2 + 10), y: sy(b.y - b.h / 2 + 12), w: (b.w - 20) * v.zoom, align: 'left', font: `600 ${size}px ${FONT}`, size };
    }
    const s = b.state;
    const sub = s.type === 'animation' ? (s.animation ?? '') : typeLabel(s.type);
    const size = this.textSize(12, 11) * v.zoom;
    const w = (b.w - 22) * v.zoom;
    return { x: sx(b.x) - w / 2, y: sy(sub && sub !== s.name ? b.y - 7 : b.y), w, align: 'center', font: `600 ${size}px ${FONT}`, size };
  }

  /** Hides the title of the box being renamed ({ kind, name }, or null). */
  setEditing(sel) {
    this.editing = sel;
    this.dirty = true;
  }

  isEditing(kind, name) {
    return this.editing?.kind === kind && this.editing.name === name;
  }

  toWorld(sx, sy) {
    const v = this.view;
    return { x: (sx - v.x) / v.zoom, y: (sy - v.y) / v.zoom };
  }

  local(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** What is under world point p: { kind, name } for a box or port, { kind: 'transition', index }, or null. */
  hit(p) {
    const boxes = this.boxes();
    const zoom = this.view.zoom;
    // The port of a state (its right edge dot) starts a new transition.
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (b.kind === 'group') continue;
      if (Math.hypot(p.x - (b.x + b.w / 2), p.y - b.y) <= (PORT_R + 3) / zoom) return { kind: 'port', name: b.name, box: b };
    }
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (b.kind === 'group') continue;
      if (Math.abs(p.x - b.x) <= b.w / 2 && Math.abs(p.y - b.y) <= b.h / 2) return { kind: b.kind, name: b.name, box: b };
    }
    for (const a of this.arrows(boxes)) {
      const d = a.loop ? Math.abs(Math.hypot(p.x - a.box.x, p.y - (a.box.y - a.box.h / 2 - 12 - a.k * 8)) - 14 - a.k * 4) : segDist(p, a.a, a.b);
      if (d <= 6 / zoom) return { kind: 'transition', index: a.index };
    }
    // A group's title bar.
    for (const b of [...boxes].reverse()) {
      if (b.kind !== 'group') continue;
      if (Math.abs(p.x - b.x) <= b.w / 2 && p.y >= b.y - b.h / 2 && p.y <= b.y - b.h / 2 + 22) return { kind: 'group', name: b.name, box: b };
    }
    return null;
  }

  // ---- Gestures ----

  down(e) {
    if (!this.layer) return;
    this.canvas.focus();
    const s = this.local(e);
    const p = this.toWorld(s.x, s.y);
    const h = e.button === 0 ? this.hit(p) : null;
    this.canvas.setPointerCapture(e.pointerId);
    if (e.button === 1 || (e.button === 0 && !h)) {
      this.drag = { kind: 'pan', sx: s.x, sy: s.y, vx: this.view.x, vy: this.view.y, moved: false };
      return;
    }
    if (e.button !== 0) return;
    if (h.kind === 'port') {
      this.drag = { kind: 'connect', from: h.name, to: null, p };
      return;
    }
    if (h.kind === 'transition') {
      this.on.select({ kind: 'transition', index: h.index });
      return;
    }
    this.on.select({ kind: h.kind, name: h.name });
    if (h.kind === 'state' || h.kind === 'any') this.drag = { kind: 'move', what: h.kind, name: h.name, dx: p.x - h.box.x, dy: p.y - h.box.y, moved: false };
  }

  moveEvent(e) {
    const s = this.local(e);
    const p = this.toWorld(s.x, s.y);
    const d = this.drag;
    if (!d) {
      const h = this.layer ? this.hit(p) : null;
      const hover = h ? `${h.kind}:${h.name ?? h.index}` : null;
      if (hover !== this.hover) {
        this.hover = hover;
        this.hoverName = h?.name ?? null;
        this.canvas.style.cursor = h?.kind === 'port' ? 'crosshair' : h ? 'pointer' : 'grab';
        this.dirty = true;
      }
      return;
    }
    if (d.kind === 'pan') {
      const v = this.view;
      v.x = d.vx + s.x - d.sx;
      v.y = d.vy + s.y - d.sy;
      v.fresh = false;
      d.moved = true;
      this.canvas.style.cursor = 'grabbing';
    } else if (d.kind === 'move') {
      d.moved = true;
      this.on.move(d.what, d.name, p.x - d.dx, p.y - d.dy);
    } else if (d.kind === 'connect') {
      d.p = p;
      const h = this.hit(p);
      d.to = h && (h.kind === 'state' || h.kind === 'group') ? h.name : null;
    }
    this.dirty = true;
  }

  up(e) {
    const d = this.drag;
    this.drag = null;
    if (this.canvas.hasPointerCapture?.(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (!d) return;
    if (d.kind === 'pan' && !d.moved) this.on.select(null);
    if (d.kind === 'move' && d.moved) this.on.moved();
    if (d.kind === 'connect' && d.to) this.on.connect(d.from, d.to);
    this.canvas.style.cursor = 'grab';
    this.dirty = true;
  }

  cancel() {
    if (this.drag?.kind === 'move' && this.drag.moved) this.on.moved();
    this.drag = null;
    this.dirty = true;
  }

  wheel(e) {
    e.preventDefault();
    const s = this.local(e);
    const v = this.view;
    const zoom = Math.min(2.5, Math.max(0.25, v.zoom * Math.exp(-e.deltaY * 0.0015)));
    // Zoom about the pointer.
    v.x = s.x - ((s.x - v.x) / v.zoom) * zoom;
    v.y = s.y - ((s.y - v.y) / v.zoom) * zoom;
    v.zoom = zoom;
    v.fresh = false;
    this.dirty = true;
  }

  dblclick(e) {
    const s = this.local(e);
    const p = this.toWorld(s.x, s.y);
    const h = this.hit(p);
    this.on.open(h && h.kind !== 'port' ? (h.kind === 'transition' ? { kind: 'transition', index: h.index } : { kind: h.kind, name: h.name }) : null, p.x, p.y, e.clientX, e.clientY);
  }

  contextmenu(e) {
    e.preventDefault();
    const s = this.local(e);
    const p = this.toWorld(s.x, s.y);
    const h = this.hit(p);
    const sel = !h ? null : h.kind === 'transition' ? { kind: 'transition', index: h.index } : { kind: h.kind === 'port' ? 'state' : h.kind, name: h.name };
    if (sel) this.on.select(sel);
    this.on.menu(sel, p.x, p.y, e.clientX, e.clientY);
  }

  keydown(e) {
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.sel) this.on.remove(this.sel);
      e.preventDefault();
      e.stopPropagation();
    } else if (e.key === 'f' || e.key === 'F' || e.key === 'Home') {
      this.frame();
      e.preventDefault();
      e.stopPropagation();
    }
  }

  /** Fits the whole graph in view. It stays fitted when the panel is resized, until a pan or zoom. */
  frame() {
    const boxes = this.boxes();
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!boxes.length || !w || !h) return;
    const x0 = Math.min(...boxes.map((b) => b.x - b.w / 2));
    const x1 = Math.max(...boxes.map((b) => b.x + b.w / 2));
    const y0 = Math.min(...boxes.map((b) => b.y - b.h / 2));
    const y1 = Math.max(...boxes.map((b) => b.y + b.h / 2));
    const v = this.view;
    v.zoom = Math.min(1.25, Math.max(0.25, Math.min((w - 60) / (x1 - x0 || 1), (h - 60) / (y1 - y0 || 1))));
    v.x = w / 2 - ((x0 + x1) / 2) * v.zoom;
    v.y = h / 2 - ((y0 + y1) / 2) * v.zoom;
    // Fitted, it keeps following resizes until the user pans or zooms (asked for or not).
    v.fresh = true;
    v.fitted = `${w}x${h}`;
    this.dirty = true;
  }

  /** Scrolls a state or transition (a selection) into view, when it is outside it. */
  reveal(sel) {
    if (!sel || !this.layer) return;
    const boxes = this.boxes();
    let at = null;
    if (sel.kind === 'state') at = boxes.find((b) => b.kind === 'state' && b.name === sel.name);
    else if (sel.kind === 'transition') {
      const a = this.arrows(boxes).find((x) => x.index === sel.index);
      at = a && (a.loop ? a.box : { x: (a.a.x + a.b.x) / 2, y: (a.a.y + a.b.y) / 2 });
    }
    if (!at) return;
    const v = this.view;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const sx = at.x * v.zoom + v.x;
    const sy = at.y * v.zoom + v.y;
    if (sx >= 40 && sx <= w - 40 && sy >= 30 && sy <= h - 30) return;
    v.x = w / 2 - at.x * v.zoom;
    v.y = h / 2 - at.y * v.zoom;
    v.fresh = false;
    this.dirty = true;
  }

  // ---- Drawing ----

  /** Draws when something changed (or always while `live`). */
  draw(force = false) {
    const canvas = this.canvas;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      this.dirty = true;
    }
    // Until the user pans or zooms, a layer stays fitted (also when the panel is resized).
    const size = `${w}x${h}`;
    if (this.view.fresh && this.layer && this.view.fitted !== size) {
      this.frame();
    }
    if (!this.dirty && !force && !this.live) return;
    this.dirty = false;
    const ctx = this.ctx;
    const c = colors();
    const v = this.view;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);
    this.drawGrid(ctx, c, w, h);
    if (!this.layer) return;
    ctx.setTransform(dpr * v.zoom, 0, 0, dpr * v.zoom, dpr * v.x, dpr * v.y);
    const boxes = this.boxes();
    for (const b of boxes) if (b.kind === 'group') this.drawGroup(ctx, c, b);
    const arrows = this.arrows(boxes);
    for (const a of arrows) this.drawArrow(ctx, c, a);
    for (const b of boxes) if (b.kind !== 'group') this.drawNode(ctx, c, b);
    const d = this.drag;
    if (d?.kind === 'connect') {
      const from = this.boxOf(boxes, d.from);
      const to = d.to ? this.boxOf(boxes, d.to) : null;
      const a = { x: from.x + from.w / 2, y: from.y };
      const b = to ? edgePoint(to, a.x, a.y) : d.p;
      this.line(ctx, a, b, c.accent, 2 / v.zoom, true);
    }
  }

  drawGrid(ctx, c, w, h) {
    const v = this.view;
    const step = 40 * v.zoom;
    if (step < 8) return;
    ctx.fillStyle = c.grid;
    const ox = ((v.x % step) + step) % step;
    const oy = ((v.y % step) + step) % step;
    for (let x = ox; x < w; x += step) for (let y = oy; y < h; y += step) ctx.fillRect(x - 1, y - 1, 2, 2);
  }

  drawGroup(ctx, c, b) {
    const sel = this.sel?.kind === 'group' && this.sel.name === b.name;
    roundRect(ctx, b.x - b.w / 2, b.y - b.h / 2, b.w, b.h, 10);
    ctx.fillStyle = c.soft;
    ctx.fill();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = sel ? c.accent : c.line;
    ctx.lineWidth = sel ? 2 : 1;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = c.dim;
    ctx.font = `600 ${this.textSize(11)}px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    if (!this.isEditing('group', b.name)) ctx.fillText(fit(ctx, b.name, b.w - 20), b.x - b.w / 2 + 10, b.y - b.h / 2 + 12);
  }

  drawNode(ctx, c, b) {
    const layer = this.layer;
    const live = this.live;
    const selected = this.sel && this.sel.kind === b.kind && this.sel.name === b.name;
    const isEntry = b.kind === 'state' && layer.entry === b.name;
    const isActive = live && b.kind === 'state' && (live.state === b.name || live.transition?.to === b.name);
    const isLeaving = live?.transition?.from === b.name;
    const x = b.x - b.w / 2;
    const y = b.y - b.h / 2;
    const flag = b.kind === 'state' ? this.lint?.states.get(b.name) : undefined;
    // A state no transition reaches is drawn faded.
    if (flag === 'unreachable' && !isActive) ctx.globalAlpha = 0.45;
    if (isActive) {
      ctx.shadowColor = c.active;
      ctx.shadowBlur = 16;
    }
    roundRect(ctx, x, y, b.w, b.h, b.kind === 'any' ? b.h / 2 : 7);
    ctx.fillStyle = b.kind === 'any' ? c.bg : selected ? c.nodeHi : c.node;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = selected || isActive ? 2 : 1;
    ctx.strokeStyle = isActive ? c.active : selected ? c.accent : isLeaving ? c.active : c.line;
    if (b.kind === 'any') ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    // The entry state: a green bar on its left edge and a marker before it.
    if (isEntry) {
      ctx.fillStyle = c.entry;
      roundRect(ctx, x, y, 5, b.h, 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x - 16, b.y - 6);
      ctx.lineTo(x - 6, b.y);
      ctx.lineTo(x - 16, b.y + 6);
      ctx.closePath();
      ctx.fill();
    }
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    if (b.kind === 'any') {
      ctx.fillStyle = c.dim;
      ctx.font = `italic ${this.textSize(12, 11)}px ${FONT}`;
      ctx.fillText(t('Any state'), b.x, b.y);
    } else {
      const s = b.state;
      const sub = s.type === 'animation' ? (s.animation ?? '') : typeLabel(s.type);
      ctx.fillStyle = c.text;
      ctx.font = `600 ${this.textSize(12, 11)}px ${FONT}`;
      if (!this.isEditing('state', s.name)) ctx.fillText(fit(ctx, s.name, b.w - 22), b.x, sub && sub !== s.name ? b.y - 7 : b.y);
      if (sub && sub !== s.name) {
        ctx.fillStyle = c.dim;
        ctx.font = `${this.textSize(10, 9)}px ${FONT}`;
        ctx.fillText(fit(ctx, sub, b.w - 22), b.x, b.y + 8);
      }
      // How far the state has played (normalised time, looping states wrap).
      if (isActive && live.time !== undefined && live.state === b.name) {
        const f = s.loop === false ? Math.min(1, live.time) : live.time - Math.floor(live.time);
        ctx.fillStyle = c.active;
        ctx.fillRect(x + 6, y + b.h - 4, (b.w - 12) * f, 2);
      }
    }
    ctx.globalAlpha = 1;
    // A lint finding: a dot in the corner (Problems lists what it is).
    if (flag) {
      ctx.beginPath();
      ctx.arc(x + b.w - 7, y + 7, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = flag === 'info' ? c.dim : c.warn;
      ctx.fill();
    }
    // The port: drag from it to make a transition.
    if (selected || this.hoverName === b.name) {
      ctx.beginPath();
      ctx.arc(x + b.w, b.y, PORT_R, 0, Math.PI * 2);
      ctx.fillStyle = c.accent;
      ctx.fill();
    }
  }

  line(ctx, a, b, color, width, head) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    if (!head) return;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const s = 5 + width * 2;
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - Math.cos(ang - 0.45) * s, b.y - Math.sin(ang - 0.45) * s);
    ctx.lineTo(b.x - Math.cos(ang + 0.45) * s, b.y - Math.sin(ang + 0.45) * s);
    ctx.closePath();
    ctx.fill();
  }

  drawArrow(ctx, c, a) {
    const tr = a.t;
    const selected = this.sel?.kind === 'transition' && this.sel.index === a.index;
    const live = this.live?.transition;
    const running = live && live.to === tr.to && (live.from === tr.from || tr.from === ANY);
    // A transition lint says can never fire: dashed, in the warning colour.
    const dead = !selected && !running && this.lint?.dead.has(a.index);
    const color = selected ? c.accent : running ? c.active : dead ? c.warn : c.dim;
    const width = selected || running ? 2 : 1.25;
    if (dead) ctx.setLineDash([5, 4]);
    const text = arrowText(tr, this.layer);
    const label = text || t('always');
    if (a.loop) {
      const b = a.box;
      const cy = b.y - b.h / 2 - 12 - a.k * 8;
      const r = 14 + a.k * 4;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(b.x, cy, r, Math.PI * 0.85, Math.PI * 2.15);
      ctx.stroke();
      ctx.setLineDash([]);
      this.label(ctx, c, label, b.x, cy - r - 8, selected, !text);
      return;
    }
    this.line(ctx, a.a, a.b, color, width, true);
    ctx.setLineDash([]);
    if (running) {
      // How far the blend has gone.
      const k = live.progress;
      this.line(ctx, a.a, { x: a.a.x + (a.b.x - a.a.x) * k, y: a.a.y + (a.b.y - a.a.y) * k }, c.active, 4, false);
    }
    if (this.view.zoom >= 0.55 || selected) this.label(ctx, c, label, (a.a.x + a.b.x) / 2, (a.a.y + a.b.y) / 2, selected, !text);
  }

  /** A font size in graph units that is `size` at 100% and never under `min` px on screen. */
  textSize(size, min = MIN_TEXT) {
    return Math.max(size, min / (this.view.zoom || 1));
  }

  label(ctx, c, text, x, y, selected, warn) {
    const size = this.textSize(10);
    const k = size / 10;
    ctx.font = `${size}px ${FONT}`;
    const s = fit(ctx, text, 140 * k);
    const w = ctx.measureText(s).width + 10 * k;
    roundRect(ctx, x - w / 2, y - 8 * k, w, 16 * k, 8 * k);
    ctx.fillStyle = c.bg;
    ctx.fill();
    ctx.strokeStyle = selected ? c.accent : c.line;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = warn ? c.warn : selected ? c.text : c.dim;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(s, x, y + 0.5);
  }
}

/**
 * A transition's label: its conditions, how far the source must have played ("at 100%") and the part
 * of it in which it may fire ("40% to 70%"), and in `layer`, how often a random pick takes it.
 */
export function arrowText(tr, layer = null) {
  const parts = (Array.isArray(tr.conditions) ? tr.conditions : []).map(conditionText);
  if (typeof tr.exitTime === 'number') parts.push(t('at {percent}%', { percent: Math.round(tr.exitTime * 100) }));
  if (Array.isArray(tr.window)) parts.push(t('{start}% to {end}%', { start: Math.round(tr.window[0] * 100), end: Math.round(tr.window[1] * 100) }));
  if (layer && tr.weight > 0) parts.push(t('{percent}% chance', { percent: Math.round(pickChance(layer, tr) * 100) }));
  return parts.join(' & ');
}

/** The short name of a state type, as the graph and the panel show it. */
export function typeLabel(type) {
  switch (type) {
    case 'blend1d':
      return t('Blend 1D');
    case 'blend2d':
      return t('Blend 2D');
    case 'direct':
      return t('Direct blend');
    case 'empty':
      return t('Empty');
    default:
      return t('Animation');
  }
}
