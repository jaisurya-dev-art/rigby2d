// SPDX-License-Identifier: MIT OR Apache-2.0
// Editing vector images in the viewport (Setup mode), on Paper.js (vectorpaper.js). Tools:
//   select: click a shape to select it (Shift adds), drag it to move it, drag its points and their
//           handles, Alt+drag a point to pull out smooth handles, double-click a point to make it a
//           corner or smooth, double-click the outline to add a point, Delete removes a point or shape;
//   pen:    click for corners, drag for smooth points, click the first point to close, Enter ends;
//   brush:  freehand strokes with pen pressure (perfect-freehand), as filled shapes;
//   eraser: strokes cut away from the shapes they cross.
// Every gesture writes the image's SVG source back (one undo step) and draws its pixels again.

import { canvasColor } from './canvascolors.js';
import { applyVectorPaint, strokeOutline, vectorOf } from './vectorgeometry.js';
import { Mode } from './app.js';
import { fitAffine } from '../core/meshgeom.js';
import { Pose } from '../core/pose.js';
import { statusMessage } from './i18n.js';
import { drawVector, openVector, paper, saveVector } from './vectorpaper.js';
import { vectorScale } from './vectorart.js';

const HIT = 7; // px
const DOUBLE = 350; // ms between clicks of a double-click

/** Current drawing settings, shared by the tools (kept for the session). */
export const vectorStyle = { fill: canvasColor('--vector-fill', 'white'), stroke: canvasColor('--vector-stroke', 'black'), strokeWidth: 0, brush: 12, eraser: 20, fillOn: true, strokeOn: false };

export class VectorTool {
  constructor(app, viewport) {
    this.app = app;
    this.viewport = viewport;
    this.drag = null;
    this.open = null; // { image, source, v }
    this.buffers = [null, null];
    this.bufferIndex = 0;
    this.lastClick = null;
    this.pen = null; // the path being drawn with the pen
    this.stroke = null; // brush or eraser points
    this.style = vectorStyle;
    app.vectorTool = this; // the inspector's vector panel works through it
  }

  /** Drop transient paths, handles and previews on undo, document switch or leaving the tool. */
  reset() {
    if (this.open) {
      const { image, v } = this.open;
      if (this.buffers.includes(this.app.images.hires.get(image))) this.app.images.setDisplay(image, null);
      v.scope.remove();
      this.open = null;
    }
    this.drag = this.pen = this.stroke = this.lastClick = null;
    this.buffers = [null, null];
    if (this.app.vectorEdit) {
      this.app.vectorEdit.selected = [];
      this.app.vectorEdit.point = null;
    }
  }

  /** Both the docked and detached inspectors send these commands to the viewport. */
  command({ slot, op, value }) {
    const app = this.app;
    if (app.mode !== Mode.Setup || app.sel?.slot !== slot) return;
    if (op === 'start') {
      app.meshEdit = app.shapeEdit = app.warpEdit = null;
      app.vectorEdit = { slot, tool: 'select', selected: [], point: null };
    } else if (!this.active || app.vectorEdit.slot !== slot) return;
    else if (op === 'finish') {
      this.finishPen();
      this.reset();
      app.vectorEdit = null;
    } else if (op === 'style' || op === 'previewStyle') {
      const preview = op === 'previewStyle';
      for (const key of Object.keys(vectorStyle)) {
        if (typeof value[key] === typeof vectorStyle[key]) vectorStyle[key] = value[key];
      }
      if (app.vectorEdit.tool === 'select' && app.vectorEdit.selected.length) return this.applyStyle(value, preview);
      if (this.pen) {
        styled(this.pen.path, { pen: true });
        const t = this.target();
        this.preview(t, this.drawing(t));
      }
      if (preview) return;
    } else if (op === 'setTool' && ['select', 'brush', 'pen', 'eraser'].includes(value)) this.setTool(value);
    else if (op === 'combine' && ['subtract', 'unite', 'intersect', 'exclude'].includes(value)) this.combine(value);
    else if (['flip', 'arrange', 'simplify', 'smooth', 'duplicate', 'selectAll'].includes(op)) this[op](value);
    app.changed();
  }

  // ---- operations on the selected shapes (the inspector's vector panel) ----

  /** Runs `fn(items, t, v)` on the selected shapes and writes the result. False with none selected. */
  withSelection(fn, { min = 1 } = {}) {
    const t = this.target();
    if (!t) return false;
    const v = this.drawing(t);
    const items = this.selectedItems(t, v);
    if (items.length < min) {
      this.app.setStatus(min > 1 ? statusMessage('Select {count} or more shapes (Shift+click adds)', { count: min }) : statusMessage('Select a shape first'));
      return false;
    }
    t.edit.point = null;
    fn(items, t, v);
    this.commit(t, v);
    return true;
  }

  /** Only touch the changed channel. A fill change must preserve mixed strokes and vice versa. */
  applyStyle(patch, preview) {
    const t = this.target();
    const v = this.drawing(t);
    for (const item of this.selectedItems(t, v)) applyVectorPaint(item, vectorStyle, patch);
    if (preview) this.preview(t, v);
    else this.commit(t, v);
  }

  /** Reads the first selected shape's fill and stroke into vectorStyle (so the panel shows them). */
  pickStyle() {
    const t = this.target();
    if (!t) return;
    const item = this.selectedItems(t, this.drawing(t))[0];
    if (!item) return;
    const hex = (c) => (c && c.toCSS ? c.toCSS(true) : null);
    vectorStyle.fillOn = !!item.fillColor;
    if (item.fillColor && item.fillColor.type !== 'gradient') vectorStyle.fill = hex(item.fillColor) ?? vectorStyle.fill;
    vectorStyle.strokeOn = !!item.strokeColor && item.strokeWidth > 0;
    if (item.strokeColor && item.strokeColor.type !== 'gradient') vectorStyle.stroke = hex(item.strokeColor) ?? vectorStyle.stroke;
    vectorStyle.strokeWidth = vectorStyle.strokeOn ? Math.round(item.strokeWidth * 100) / 100 : 0;
  }

  /** Bring to front (1) or send to back (-1) within their group. */
  arrange(dir) {
    return this.withSelection((items) => {
      for (const item of dir > 0 ? items : [...items].reverse()) dir > 0 ? item.bringToFront() : item.sendToBack();
    });
  }

  /** Boolean operations: 'unite' | 'subtract' (the top shape from the others) | 'intersect' | 'exclude'. */
  combine(op) {
    return this.withSelection((items, t) => {
      // Back to front, as drawn.
      const ordered = [...items].sort((a, b) => (a.isAbove(b) ? 1 : -1));
      if (op === 'subtract') {
        const top = ordered.pop();
        for (const item of ordered) {
          const left = item.subtract(top, { insert: false });
          if (left) item.replaceWith(left);
        }
        top.remove();
        t.edit.selected = [];
        return;
      }
      let result = ordered[0];
      for (const item of ordered.slice(1)) {
        const next = result[op](item, { insert: false });
        if (result !== ordered[0]) result.remove();
        result = next;
      }
      result.insertAbove(ordered[ordered.length - 1]);
      for (const item of ordered) item.remove();
      t.edit.selected = [result.id];
    }, { min: 2 });
  }

  /** Fewer points along the same outline. */
  simplify() {
    return this.withSelection((items) => {
      for (const item of items) for (const p of item.className === 'CompoundPath' ? item.children : [item]) p.simplify(1.5);
    });
  }

  /** Rounds every corner of the selected shapes into smooth curves. */
  smooth() {
    return this.withSelection((items) => {
      for (const item of items) for (const p of item.className === 'CompoundPath' ? item.children : [item]) p.smooth({ type: 'continuous' });
    });
  }

  /** Copies of the selected shapes, nudged and selected. */
  duplicate() {
    return this.withSelection((items, t, v) => {
      const map = this.mapping(t, v);
      const nudge = 10 / Math.max(1e-6, map.unitPx);
      t.edit.selected = items.map((item) => {
        const copy = item.clone();
        copy.translate(new paper.Point(nudge, nudge));
        return copy.id;
      });
    });
  }

  /** Mirrors the selected shapes left to right (1) or top to bottom (-1) around their centre. */
  flip(axis) {
    return this.withSelection((items) => {
      const box = items.reduce((b, i) => (b ? b.unite(i.bounds) : i.bounds), null);
      for (const item of items) item.scale(axis > 0 ? -1 : 1, axis > 0 ? 1 : -1, box.center);
    });
  }

  /** Selects every visible shape. */
  selectAll() {
    const t = this.target();
    if (!t) return;
    t.edit.selected = this.shapes(this.drawing(t)).map((s) => s.id);
    t.edit.point = null;
    this.pickStyle();
    this.app.changed();
  }

  /** Switches tool ('select' | 'pen' | 'brush' | 'eraser'), ending a pen path first. */
  setTool(tool) {
    const t = this.target();
    if (!t) return;
    if (this.pen) this.finishPen(t);
    t.edit.tool = tool;
    t.edit.point = null;
    if (tool !== 'select') t.edit.selected = [];
    else this.pickStyle();
    this.lastClick = null;
    this.app.setStatus(vectorHint(tool));
  }

  target() {
    const app = this.app;
    const e = app.vectorEdit;
    if (!e || app.mode !== Mode.Setup) return null;
    const found = vectorOf(app.doc, e.slot, app.doc.slots[e.slot]?.attachment ?? null);
    if (!found) return null;
    return { slot: e.slot, edit: e, ...found };
  }

  get active() {
    return this.target() !== null;
  }

  /** The Paper.js drawing of the target image, opened again whenever its source changed (undo). */
  drawing(t) {
    if (!this.open || this.open.image !== t.img.name || this.open.source !== t.img.vector) {
      this.reset();
      this.open = { image: t.img.name, source: t.img.vector, v: openVector(t.img.vector) };
      t.edit.selected = [];
      t.edit.point = null;
    }
    this.open.v.scope.activate();
    return this.open.v;
  }

  /** Maps between the SVG's user units and the world (setup pose): { toWorld, toUser, unitPx }. */
  mapping(t, v) {
    const doc = this.app.doc;
    const pose = new Pose(doc);
    const { att } = t;
    let uvs;
    let world;
    if (att.type === 'region') {
      const m = pose.attachmentWorld(doc, t.slot, att);
      const w = att.width / 2;
      const h = att.height / 2;
      uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
      world = [m.apply([-w, h]), m.apply([w, h]), m.apply([w, -h]), m.apply([-w, -h])];
    } else {
      const vs = pose.worldVertices(doc, t.slot, att);
      uvs = [];
      world = [];
      for (let i = 0; i + 1 < att.uvs.length; i += 2) {
        uvs.push([att.uvs[i], att.uvs[i + 1]]);
        world.push([vs[i], vs[i + 1]]);
      }
    }
    const f = fitAffine(uvs, world);
    const [x, y, w, h] = v.viewBox;
    const o = f([0, 0]);
    const ux = f([1, 0]);
    const uy = f([0, 1]);
    // world = o + (u * a) + (v * b), with u, v the texture coordinates of a user point.
    const a = [ux[0] - o[0], ux[1] - o[1]];
    const b = [uy[0] - o[0], uy[1] - o[1]];
    const det = a[0] * b[1] - a[1] * b[0] || 1e-9;
    const toWorld = (p) => {
      const u = (p.x - x) / w;
      const vv = (p.y - y) / h;
      return [o[0] + u * a[0] + vv * b[0], o[1] + u * a[1] + vv * b[1]];
    };
    const toUser = (q) => {
      const dx = q[0] - o[0];
      const dy = q[1] - o[1];
      const u = (dx * b[1] - dy * b[0]) / det;
      const vv = (a[0] * dy - a[1] * dx) / det;
      return new paper.Point(x + u * w, y + vv * h);
    };
    const zoom = this.app.view.zoom;
    const unitPx = (Math.hypot(a[0], a[1]) / w) * zoom; // screen px per user unit (along u)
    return { toWorld, toUser, unitPx };
  }

  screen(map, p) {
    return this.viewport.toScreen(map.toWorld(p));
  }

  /** Shapes that can be picked: visible paths and compound paths, top first. */
  shapes(v) {
    const out = [];
    const visit = (item) => {
      if (!item.visible) return;
      if (item.className === 'Path' || item.className === 'CompoundPath') out.push(item);
      else if (item.children) for (const c of item.children) visit(c);
    };
    for (const c of v.layer.children) visit(c);
    return out.reverse();
  }

  selectedItems(t, v) {
    const ids = new Set(t.edit.selected ?? []);
    return this.shapes(v).filter((s) => ids.has(s.id));
  }

  /** Points of the selected shapes as { item, path, seg, kind: 'point'|'in'|'out', user }. */
  handles(t, v) {
    const out = [];
    for (const item of this.selectedItems(t, v)) {
      const paths = item.className === 'CompoundPath' ? item.children : [item];
      for (const path of paths) {
        for (const seg of path.segments) {
          const p = seg.point;
          out.push({ item, path, seg, kind: 'point', user: p });
          if (!seg.handleIn.isZero()) out.push({ item, path, seg, kind: 'in', user: p.add(seg.handleIn) });
          if (!seg.handleOut.isZero()) out.push({ item, path, seg, kind: 'out', user: p.add(seg.handleOut) });
        }
      }
    }
    return out;
  }

  hitHandle(t, v, map, pos) {
    let best = null;
    let bestD = HIT;
    for (const h of this.handles(t, v)) {
      const s = this.screen(map, h.user);
      const d = Math.hypot(s[0] - pos[0], s[1] - pos[1]) - (h.kind === 'point' ? 1 : 0);
      if (d <= bestD) {
        bestD = d;
        best = h;
      }
    }
    return best;
  }

  hitShape(v, map, user) {
    const tolerance = HIT / Math.max(1e-6, map.unitPx);
    const hit = v.scope.project.hitTest(user, { fill: true, stroke: true, segments: true, tolerance, match: (r) => r.item.visible && ['Path', 'CompoundPath'].includes(r.item.className) });
    if (!hit) return null;
    // A path inside a compound path picks the compound path.
    return hit.item.parent?.className === 'CompoundPath' ? hit.item.parent : hit.item;
  }

  down(pos, e) {
    const t = this.target();
    if (!t) return;
    const v = this.drawing(t);
    const map = this.mapping(t, v);
    const user = map.toUser(this.viewport.toWorld(pos));
    const now = performance.now();
    const double = this.lastClick && now - this.lastClick.at < DOUBLE && Math.hypot(pos[0] - this.lastClick.pos[0], pos[1] - this.lastClick.pos[1]) < HIT;
    this.lastClick = double ? null : { at: now, pos };
    const tool = t.edit.tool ?? 'select';
    if (tool === 'brush' || tool === 'eraser') {
      this.stroke = { tool, points: [[user.x, user.y, pressure(e)]], map };
      return;
    }
    if (tool === 'pen') return this.penDown(t, v, map, user, pos);
    // Select tool.
    const h = this.hitHandle(t, v, map, pos);
    if (h && double && h.kind === 'point') {
      // Corner <-> smooth.
      if (h.seg.handleIn.isZero() && h.seg.handleOut.isZero()) h.seg.smooth({ type: 'catmull-rom' });
      else {
        h.seg.handleIn = null;
        h.seg.handleOut = null;
      }
      this.commit(t, v);
      return;
    }
    if (h) {
      t.edit.point = { item: h.item.id, index: h.path.segments.indexOf(h.seg), path: h.item.className === 'CompoundPath' ? h.item.children.indexOf(h.path) : -1 };
      this.drag = { kind: h.kind, seg: h.seg, alt: e.altKey, start: h.user.clone(), from: h.seg.point.clone(), handleIn: h.seg.handleIn.clone(), handleOut: h.seg.handleOut.clone() };
      this.app.changed({ pose: true });
      return;
    }
    const item = this.hitShape(v, map, user);
    if (item && double && (t.edit.selected ?? []).includes(item.id)) {
      // Double-click on the outline: a new point there.
      const paths = item.className === 'CompoundPath' ? item.children : [item];
      let best = null;
      for (const p of paths) {
        const loc = p.getNearestLocation(user);
        if (loc && (!best || loc.distance < best.distance)) best = loc;
      }
      if (best && best.distance * map.unitPx <= HIT * 2) {
        const seg = best.path.divideAt(best);
        if (seg?.index !== undefined) t.edit.point = { item: item.id, index: seg.index, path: item.className === 'CompoundPath' ? item.children.indexOf(best.path) : -1 };
        this.commit(t, v);
      }
      return;
    }
    if (item) {
      const sel = new Set(t.edit.selected ?? []);
      if (e.shiftKey) sel.has(item.id) ? sel.delete(item.id) : sel.add(item.id);
      else if (!sel.has(item.id)) sel.clear(), sel.add(item.id);
      t.edit.selected = [...sel];
      t.edit.point = null;
      this.drag = { kind: 'move', start: user, items: this.selectedItems(t, v), moved: false };
    } else if (!e.shiftKey) {
      t.edit.selected = [];
      t.edit.point = null;
    }
    this.pickStyle();
    this.app.changed();
  }

  move(pos, e) {
    const t = this.target();
    if (!t) return;
    const v = this.drawing(t);
    const map = this.stroke?.map ?? this.mapping(t, v);
    const user = map.toUser(this.viewport.toWorld(pos));
    if (this.stroke) {
      this.stroke.points.push([user.x, user.y, pressure(e)]);
      this.app.changed({ pose: true });
      return;
    }
    if (this.pen?.dragging) {
      const seg = this.pen.path.lastSegment;
      const d = user.subtract(seg.point);
      seg.handleOut = d;
      seg.handleIn = d.multiply(-1);
      this.preview(t, v);
      return;
    }
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'move') {
      const delta = user.subtract(d.start);
      d.start = user;
      for (const item of d.items) item.translate(delta);
      d.moved = true;
    } else if (d.kind === 'point') {
      if (d.alt) {
        // Pull out smooth handles from the point.
        const out = user.subtract(d.from);
        d.seg.handleOut = out;
        d.seg.handleIn = out.multiply(-1);
      } else d.seg.point = d.from.add(user.subtract(d.start));
    } else {
      const handle = user.subtract(d.seg.point);
      const other = d.kind === 'in' ? 'handleOut' : 'handleIn';
      d.seg[d.kind === 'in' ? 'handleIn' : 'handleOut'] = handle;
      if (!d.alt && !d[other].isZero()) d.seg[other] = handle.normalize(-d[other].length);
    }
    d.changed = true;
    this.preview(t, v);
  }

  up() {
    const t = this.target();
    const d = this.drag;
    this.drag = null;
    if (!t) return;
    const v = this.drawing(t);
    if (this.stroke) {
      const s = this.stroke;
      this.stroke = null;
      this.finishStroke(t, v, s);
      return;
    }
    if (this.pen?.dragging) {
      this.pen.dragging = false;
      this.preview(t, v);
      return;
    }
    if (d && (d.moved || d.changed)) this.commit(t, v);
  }

  penDown(t, v, map, user, pos) {
    if (this.pen && this.pen.image === t.img.name && this.pen.path.parent) {
      const first = this.pen.path.firstSegment;
      const s = this.screen(map, first.point);
      if (this.pen.path.segments.length > 2 && Math.hypot(s[0] - pos[0], s[1] - pos[1]) <= HIT) {
        this.pen.path.closed = true;
        this.finishPen(t, v);
        return;
      }
      this.pen.path.add(user);
      this.pen.dragging = true;
      this.preview(t, v);
      return;
    }
    const path = new paper.Path({ segments: [user], insert: false });
    styled(path, { pen: true });
    v.layer.addChild(path);
    this.pen = { image: t.img.name, path, dragging: true };
    t.edit.selected = [path.id];
    this.preview(t, v);
  }

  /** Ends the path being drawn with the pen (Enter, Escape, another tool). */
  finishPen(t = this.target(), v = t && this.drawing(t)) {
    const pen = this.pen;
    this.pen = null;
    if (!t || !pen) return;
    if (pen.path.segments.length < 2) {
      pen.path.remove();
      t.edit.selected = [];
      this.app.images.setDisplay(t.img.name, null);
      this.app.changed();
      return;
    } else if (!pen.path.closed) {
      // An open path shows its line even with no stroke set.
      if (!pen.path.strokeColor || !pen.path.strokeWidth) {
        pen.path.strokeColor = vectorStyle.stroke;
        pen.path.strokeWidth = Math.max(1, vectorStyle.strokeWidth || 2);
      }
    }
    this.commit(t, v);
  }

  finishStroke(t, v, s) {
    if (s.points.length < 2) s.points.push([s.points[0][0] + 0.01, s.points[0][1], s.points[0][2]]);
    const outline = strokeOutline(s.points, s.tool === 'eraser' ? vectorStyle.eraser : vectorStyle.brush, s.map.unitPx);
    if (outline.length < 3) return;
    const shape = new paper.Path({ segments: outline, closed: true, insert: false });
    shape.simplify(0.25 / Math.max(1e-6, s.map.unitPx) + 0.05);
    if (s.tool === 'brush') {
      styled(shape, { brush: true });
      v.layer.addChild(shape);
    } else {
      // The eraser cuts its stroke out of every shape it touches.
      let cut = 0;
      for (const item of this.shapes(v)) {
        if (!item.bounds.intersects(shape.bounds)) continue;
        // Open pen lines have no area. Split their centreline at the eraser instead
        // of closing the ends and subtracting from an imaginary polygon.
        const line = item.className === 'Path' && !item.closed && (!item.fillColor || item.segments.length === 2);
        const left = item.subtract(shape, { insert: false, trace: !line });
        if (!left) continue;
        if (left.isEmpty()) item.remove();
        else item.replaceWith(left);
        cut++;
      }
      if (!cut) return this.app.changed({ pose: true });
    }
    t.edit.selected = [];
    this.commit(t, v);
  }

  /** Shows the drawing as it is now, without writing it yet (while dragging). */
  preview(t, v) {
    const map = this.mapping(t, v);
    // Screen pixels per image pixel decide how sharp the copy on screen is drawn.
    const k = vectorScale(((map.unitPx * v.viewBox[2]) / v.width) * (globalThis.devicePixelRatio || 1), v.width, v.height);
    this.bufferIndex ^= 1;
    this.buffers[this.bufferIndex] ??= document.createElement('canvas');
    this.app.images.setDisplay(t.img.name, drawVector(v, k, this.buffers[this.bufferIndex]));
    this.app.changed({ pose: true });
  }

  /** Writes the drawing back: the image's SVG source and its pixels, as one undo step. */
  commit(t, v) {
    const app = this.app;
    const text = saveVector(v);
    const img = t.img;
    if (text === img.vector) {
      app.images.setDisplay(img.name, null);
      return app.changed();
    }
    img.vector = text;
    if (img.svgSource) img.svgSource.edited = true;
    const rev = app.images.nextRev(img.name);
    app.images.insert(img.name, drawVector(v, 1), rev);
    img.rev = rev;
    this.open.source = text;
    app.changed();
  }

  /** Delete: the selected point, else the selected shapes. */
  deleteSelected() {
    const t = this.target();
    if (!t) return false;
    const v = this.drawing(t);
    const p = t.edit.point;
    if (this.pen) {
      this.pen.path.remove();
      this.pen = null;
      t.edit.selected = [];
      this.app.images.setDisplay(t.img.name, null);
      this.app.changed();
      return true;
    }
    if (p) {
      const item = this.shapes(v).find((s) => s.id === p.item);
      const path = item && (p.path >= 0 ? item.children[p.path] : item);
      const seg = path?.segments[p.index];
      if (seg) {
        seg.remove();
        if (path.segments.length < 2) {
          path.remove();
          if (item.children?.length === 0) item.remove();
          t.edit.selected = t.edit.selected.filter((id) => id !== p.item);
        }
      }
      t.edit.point = null;
      this.commit(t, v);
      return true;
    }
    const items = this.selectedItems(t, v);
    if (!items.length) return false;
    for (const item of items) item.remove();
    t.edit.selected = [];
    this.commit(t, v);
    return true;
  }

  /** Keys while editing: Enter or Escape end the pen path. Returns whether it was used. */
  key(e) {
    if (!this.active) return false;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      this.finishPen();
      this.selectAll();
      return true;
    }
    if (!this.pen || !(e.key === 'Enter' || e.key === 'Escape')) return false;
    this.finishPen();
    return true;
  }

  draw(ctx) {
    const t = this.target();
    if (!t) return;
    const v = this.drawing(t);
    const map = this.mapping(t, v);
    ctx.save();
    // The drawing's box.
    const [x, y, w, h] = v.viewBox;
    const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([a, b]) => this.screen(map, new paper.Point(a, b)));
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = canvasColor('--vector-box', 'white');
    ctx.beginPath();
    corners.forEach((c, i) => (i ? ctx.lineTo(c[0], c[1]) : ctx.moveTo(c[0], c[1])));
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    // Selected shapes: outline, handles, points.
    for (const item of this.selectedItems(t, v)) {
      const paths = item.className === 'CompoundPath' ? item.children : [item];
      ctx.strokeStyle = canvasColor('--ui-accent-hover', 'skyblue');
      ctx.lineWidth = 1.5;
      for (const path of paths) {
        ctx.beginPath();
        const segs = path.segments;
        segs.forEach((seg, i) => {
          const p = this.screen(map, seg.point);
          if (i === 0) ctx.moveTo(p[0], p[1]);
          else {
            const prev = segs[i - 1];
            const c1 = this.screen(map, prev.point.add(prev.handleOut));
            const c2 = this.screen(map, seg.point.add(seg.handleIn));
            ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], p[0], p[1]);
          }
        });
        if (path.closed && segs.length > 1) {
          const last = segs[segs.length - 1];
          const first = segs[0];
          const c1 = this.screen(map, last.point.add(last.handleOut));
          const c2 = this.screen(map, first.point.add(first.handleIn));
          const p = this.screen(map, first.point);
          ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], p[0], p[1]);
        }
        ctx.stroke();
      }
    }
    const sel = t.edit.point;
    for (const hd of this.handles(t, v)) {
      const s = this.screen(map, hd.user);
      if (hd.kind !== 'point') {
        const p = this.screen(map, hd.seg.point);
        ctx.strokeStyle = canvasColor('--vector-handle', 'white');
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(s[0], s[1]);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(s[0], s[1], 3.5, 0, Math.PI * 2);
        ctx.fillStyle = canvasColor('--ui-accent-hover', 'skyblue');
        ctx.fill();
        ctx.strokeStyle = 'black';
        ctx.stroke();
        continue;
      }
      const picked = sel && sel.item === hd.item.id && (sel.path < 0 || hd.item.children[sel.path] === hd.path) && hd.seg.index === sel.index;
      ctx.beginPath();
      ctx.rect(s[0] - 3.5, s[1] - 3.5, 7, 7);
      ctx.fillStyle = picked ? 'white' : canvasColor('--warning', 'orange');
      ctx.fill();
      ctx.strokeStyle = 'black';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // The brush or eraser stroke being drawn.
    if (this.stroke && this.stroke.points.length) {
      const size = this.stroke.tool === 'eraser' ? vectorStyle.eraser : vectorStyle.brush;
      const outline = strokeOutline(this.stroke.points, size, map.unitPx);
      ctx.beginPath();
      outline.forEach((p, i) => {
        const s = this.screen(map, new paper.Point(p[0], p[1]));
        if (i) ctx.lineTo(s[0], s[1]);
        else ctx.moveTo(s[0], s[1]);
      });
      ctx.closePath();
      ctx.fillStyle = this.stroke.tool === 'eraser' ? canvasColor('--vector-eraser', 'red') : vectorStyle.fill;
      ctx.fill();
    }
    ctx.restore();
  }
}

/** Pen pressure from a pointer event (a mouse reports 0 or 0.5): 0.5 when there is none. */
function pressure(e) {
  return e && e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
}

/** Gives a new shape the current fill and stroke. */
function styled(path, { brush = false, pen = false } = {}) {
  if (brush || vectorStyle.fillOn) path.fillColor = vectorStyle.fill;
  else path.fillColor = null;
  if (!brush && vectorStyle.strokeOn && vectorStyle.strokeWidth > 0) {
    path.strokeColor = vectorStyle.stroke;
    path.strokeWidth = vectorStyle.strokeWidth;
  } else if (pen) path.strokeColor = null;
  return path;
}

/** Status for the tool's first use. */
export function vectorHint(tool) {
  return {
    select: statusMessage('Click a shape to select it, drag its points and handles. Double-click a point: corner or smooth. Double-click the outline: add a point'),
    pen: statusMessage('Click for corners, drag for curves, click the first point to close. Enter ends the path'),
    brush: statusMessage('Draw freehand strokes. Pen pressure sets the width'),
    eraser: statusMessage('Strokes cut away from the shapes they cross'),
  }[tool];
}
