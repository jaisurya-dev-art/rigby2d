// SPDX-License-Identifier: MIT OR Apache-2.0
// The canvas: draws the rig and handles pan/zoom, selection and the transform tools.

import { has } from './workspaces.js';
import { applyForEditing } from './corrective.js';
import { animationBounds, describeOutput, outputFrame } from './output.js';
import { Affine, toAffine, transform, wrapDegrees } from '../core/math.js';
import { makeBone } from '../core/model.js';
import { Pose } from '../core/pose.js';
import { FPS, Mode, selBone, selSlot } from './app.js';
import * as edit from './edit.js';
import { GLView } from './glview.js';
import { actorSlots } from '../core/scene.js';
import { actorBounds, actorOfBone, imageKey } from './actors.js';
import { MeshTool } from './meshtool.js';
import { ShapeTool } from './shapetool.js';
import { VectorTool } from './vectortool.js';
import { WarpTool } from './warptool.js';
import { GLOW_COLORS } from './draworderdnd.js';
import { h, popupMenu } from './widgets.js';
import { statusMessage, t, tn } from './i18n.js';
import { canvasColor } from './canvascolors.js';
import { FLINCH, backgroundTiles, stageFor, stageShown } from './playstage.js';
import { isBoneHidden, isBoneLocked, isSlotHidden, isSlotLocked } from './visibility.js';
import { boneMenu, slotMenu } from './tree.js';

/** The highest a Play mode pop-up starts, in pixels: clear of the banner with a full stack above it. */
const POPUP_TOP = 150;

const SELECTED = 'rgb(255,170,40)';
const BONE = 'rgb(110,200,230)';
// Magenta so the hover glow stands clear of the cyan bones (BONE) and the orange selection.
const HOVER = 'rgb(255,70,205)';
/** Shift+rotate snaps to this many degrees. */
const ROTATE_STEP = 15;
const DRAG_THRESHOLD = 3;
/** Width of the pixel rulers (screen px), and how close to a guide line counts as a grab. */
const RULER_W = 18;
const GUIDE_GRAB = 5;

const rgba = (rgb, a) => rgb.replace('rgb(', 'rgba(').replace(')', `,${a})`);
/** A bone's own color ('rrggbbaa' as in skeleton files) as 'rgb(r,g,b)', or null. */
const boneRgb = (hex) => (typeof hex === 'string' && /^[0-9a-f]{6}/i.test(hex) ? `rgb(${[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')})` : null);
const rgbCss = (rgb) => `rgb(${rgb.slice(0, 3).map((x) => Math.round(x * 255)).join(',')})`;

export class Viewport {
  constructor(app, canvas, glCanvas = null) {
    this.app = app;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    /** WebGL layer under this canvas for attachments, or null (Canvas 2D only). */
    this.glCanvas = glCanvas;
    this.glView = glCanvas ? GLView.create(glCanvas) : null;
    this.meshTool = new MeshTool(app, this);
    this.shapeTool = new ShapeTool(app, this);
    this.vectorTool = new VectorTool(app, this);
    this.warpTool = new WarpTool(app, this);
    this.meshPress = false;
    this.width = 1;
    this.height = 1;
    /** Active tool drag: { kind: 'bone'|'slot'|'create', index, start, last }. */
    this.drag = null;
    /** Active guide drag: creating from a ruler, moving a placed guide, or the corner menu. */
    this.guideDrag = null;
    this.press = null;
    this.panning = null;
    canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    canvas.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerleave', () => {
      app.setHover(null);
      if (this.meshTool.hover) {
        this.meshTool.hover = null;
        if (app.meshEdit?.mode === 'weights') app.changed({ pose: true });
      }
    });
    // Delete / Backspace while dragging a guide removes it (capture phase, to beat the keymap).
    window.addEventListener('keydown', (e) => this.onGuideKey(e), true);
  }

  toScreen(p) {
    const v = this.app.view;
    return [this.width / 2 + v.panX + p[0] * v.zoom, this.height / 2 + v.panY - p[1] * v.zoom];
  }

  toWorld(p) {
    const v = this.app.view;
    return [(p[0] - this.width / 2 - v.panX) / v.zoom, -(p[1] - this.height / 2 - v.panY) / v.zoom];
  }

  /** World-to-screen as an affine matrix. */
  screenAffine() {
    const v = this.app.view;
    return new Affine(v.zoom, 0, 0, -v.zoom, this.width / 2 + v.panX, this.height / 2 + v.panY);
  }

  eventPos(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, r.width);
    this.height = Math.max(1, r.height);
    const w = Math.round(this.width * dpr);
    const h = Math.round(this.height * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return dpr;
  }

  /** Play mode's background pictures with Canvas 2D (glview.js draws them otherwise). */
  drawBackgrounds() {
    const { app, ctx } = this;
    const [x0, y1] = this.toWorld([0, 0]);
    const [x1, y0] = this.toWorld([this.width, this.height]);
    for (const { canvas, x, y, w, h } of backgroundTiles(stageFor(app.doc.playStage), app.images, { x0, x1, y0, y1, cameraX: (x0 + x1) / 2 })) {
      const [left, top] = this.toScreen([x, y + h]);
      const [right, bottom] = this.toScreen([x + w, y]);
      ctx.drawImage(canvas, left, top, right - left, bottom - top);
    }
  }

  draw() {
    const app = this.app;
    const dpr = this.resize();
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (app.frameRequest) {
      this.frameAll();
      app.frameRequest = false;
    }
    const pose = app.pose();
    this.lastPose = pose; // reused for cheap bone hover-testing between frames
    this.lastPoseDoc = app.doc;
    const t0 = performance.now();
    const gl = app.renderer !== 'canvas' && this.glView?.draw(app, pose, this.width, this.height, dpr);
    if (this.glCanvas) this.glCanvas.hidden = !gl;
    if (gl) {
      // The WebGL layer drew the background, grid and attachments; this canvas only overlays.
      ctx.clearRect(0, 0, this.width, this.height);
      if (!app.hideOverlays) this.drawOutlines(pose);
    } else {
      ctx.fillStyle = canvasColor('--canvas-bg', 'rgb(38,38,38)');
      ctx.fillRect(0, 0, this.width, this.height);
      this.drawGrid();
      // Play mode's backgrounds and ground, as the WebGL layer draws them.
      if (stageShown(app)) this.drawBackgrounds();
      if (stageShown(app) && app.doc.playStage?.ground !== false) {
        const y = Math.round(this.toScreen([0, 0])[1]) + 0.5;
        this.line([0, y], [this.width, y], canvasColor('--fg-faint'), 2);
      }
      this.drawAttachments(pose, dpr);
    }
    this.attachmentTime = performance.now() - t0;
    // View ▸ Hide overlays: only the art (and what a tool in use draws), to watch the animation.
    const overlays = !app.hideOverlays;
    if (overlays) this.drawShapes(pose);
    if (overlays && app.imageGlow) this.drawImageGlow(pose);
    if (overlays && app.motionPaths && app.mode === Mode.Animate) this.drawMotionPaths();
    if (overlays && app.showBones) this.drawBones(pose);
    if (overlays) this.drawGuides(pose);
    // Play mode: hitboxes, the dummy and event pop-ups.
    const play = app.playMode?.on ? app.playMode.overlay?.() : null;
    if (play) this.drawPlay(play);
    this.meshTool.draw(this.ctx);
    this.shapeTool.draw(this.ctx);
    this.vectorTool.draw(this.ctx);
    this.warpTool.draw(this.ctx);
    if (this.drag?.kind === 'box') {
      const { from, to } = this.drag;
      this.ctx.save();
      this.ctx.setLineDash([4, 3]);
      this.polygon([from, [to[0], from[1]], to, [from[0], to[1]]], 'rgba(255,170,40,0.08)', SELECTED, 1);
      this.ctx.restore();
    }
    if (this.drag?.kind === 'create') {
      this.line(this.toScreen(this.drag.start), this.toScreen(this.drag.last), SELECTED, 2);
    }
    if (app.showFrame && has(app, 'outputFrame')) this.drawFrameGate();
    if (app.guides.enabled && overlays) {
      this.drawStaticGuides();
      this.drawRulers();
    }
    this.drawOverlay();
  }

  /** The output frame in world units for the current animation (auto framing is cached briefly). */
  outputFrame() {
    const app = this.app;
    const s = app.doc.settings;
    if (s.frame?.camera) {
      const i = app.doc.bones.findIndex((b) => b.name === 'camera');
      const pose = app.pose();
      if (i >= 0) {
        const m = pose.world[i];
        return outputFrame({ ...s, frame: { x: m.tx, y: m.ty, scale: s.frame.scale / (Math.hypot(m.a, m.b) || 1) } }, null);
      }
    }
    if (s.frame) return outputFrame(s, null);
    const key = `${app.mode}:${app.anim}`;
    const now = performance.now();
    if (!this.autoFrame || this.autoFrame.key !== key || now - this.autoFrame.at > 1000) {
      this.autoFrame = { key, at: now, bounds: animationBounds(app.doc, app.mode === 'animate' ? app.anim : null, s.fps) };
    }
    return outputFrame(s, this.autoFrame.bounds);
  }

  /** A fixed output frame that fits in the visible part of the viewport. */
  frameFromView() {
    const s = this.app.doc.settings;
    const [cx, cy] = this.toWorld([this.width / 2, this.height / 2]);
    const zoom = this.app.view.zoom;
    const scale = Math.max(1e-6, (Math.min(this.width / s.width, this.height / s.height) * 0.9) / zoom);
    return { x: cx, y: cy, scale };
  }

  /** Darkens what lies outside the output frame and outlines it. */
  drawFrameGate() {
    const f = this.outputFrame();
    const [x0, y0] = this.toScreen([f.x0, f.y1]);
    const [x1, y1] = this.toScreen([f.x1, f.y0]);
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(0, 0, this.width, Math.max(0, y0));
    ctx.fillRect(0, y1, this.width, Math.max(0, this.height - y1));
    ctx.fillRect(0, y0, Math.max(0, x0), y1 - y0);
    ctx.fillRect(x1, y0, Math.max(0, this.width - x1), y1 - y0);
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
    ctx.font = '11px system-ui, "Segoe UI", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.textBaseline = 'bottom';
    const label = `${describeOutput(this.app.doc.settings)}${this.app.doc.settings.frame ? '' : ' · auto framing'}`;
    ctx.fillText(label, x0 + 4, y0 - 3);
  }

  line(a, b, color, width = 1) {
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  }

  frameAll() {
    const app = this.app;
    const pose = new Pose(app.doc);
    const pts = pose.quads(app.doc).flatMap((q) => q.positions);
    for (const e of app.actorPoses(pose).values()) for (const q of e.pose.quads(e.doc)) pts.push(...q.positions);
    app.doc.bones.forEach((b, i) => {
      pts.push(pose.world[i].apply([0, 0]));
      pts.push(pose.world[i].apply([b.length, 0]));
    });
    this.framePoints(pts);
  }

  /**
   * Frames the selection as it is posed now: the selected bones (with their slots' images) or the
   * selected slot. Nothing selected frames everything. Returns whether something was framed.
   */
  frameSelected() {
    const app = this.app;
    const pose = app.pose();
    const bones = new Set(app.selectedBones());
    const slot = selSlot(app.sel);
    if (!bones.size && slot === null) {
      this.frameAll();
      return false;
    }
    const pts = pose.quads(app.doc).filter((q) => (slot !== null ? q.slot === slot : bones.has(app.doc.slots[q.slot].bone))).flatMap((q) => q.positions);
    for (const i of bones) {
      const b = app.doc.bones[i];
      pts.push(pose.world[i].apply([0, 0]), pose.world[i].apply([Math.max(b.length, 1), 0]));
    }
    this.framePoints(pts, 0.6);
    return true;
  }

  /** Pans and zooms so the world points fill `fill` of the viewport. */
  framePoints(pts, fill = 0.8) {
    const app = this.app;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of pts) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    if (!pts.length || (x1 - x0 < 1 && y1 - y0 < 1)) {
      app.view = { panX: 0, panY: this.height * 0.25, zoom: 1 };
      return;
    }
    const zoom = Math.min(20, Math.max(0.05, Math.min(this.width / Math.max(1, x1 - x0), this.height / Math.max(1, y1 - y0)) * fill));
    const cx = (x0 + x1) * 0.5;
    const cy = (y0 + y1) * 0.5;
    app.view = { panX: -cx * zoom, panY: cy * zoom, zoom };
    app.changed();
  }

  drawGrid() {
    const zoom = this.app.view.zoom;
    let step = 50;
    while (step * zoom < 24) step *= 2;
    while (step * zoom > 120) step /= 2;
    const tl = this.toWorld([0, 0]);
    const br = this.toWorld([this.width, this.height]);
    const ctx = this.ctx;
    ctx.strokeStyle = canvasColor('--canvas-grid', 'rgb(48,48,48)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = Math.floor(tl[0] / step) * step; x <= br[0]; x += step) {
      const sx = Math.round(this.toScreen([x, 0])[0]) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, this.height);
    }
    for (let y = Math.floor(br[1] / step) * step; y <= tl[1]; y += step) {
      const sy = Math.round(this.toScreen([0, y])[1]) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(this.width, sy);
    }
    ctx.stroke();
    const o = this.toScreen([0, 0]);
    this.line([0, o[1]], [this.width, o[1]], 'rgb(90,60,60)');
    this.line([o[0], 0], [o[0], this.height], 'rgb(60,90,60)');
  }

  drawAttachments(pose, dpr) {
    const app = this.app;
    // Scenes: each actor is drawn at its stage slot, tinted by the slot (see core/scene.js).
    const posed = app.actorPoses(pose);
    const bySlot = posed.size ? actorSlots(app.doc, app.doc.scene) : new Map();
    const stageQuads = pose.quads(app.doc);
    const quadAt = new Map(stageQuads.map((q) => [q.slot, q]));
    for (const i of pose.drawOrder) {
      const actor = bySlot.get(i);
      const e = actor && posed.get(actor.name);
      if (e) {
        const tint = pose.color[i];
        for (const q of e.pose.quads(e.doc)) this.drawQuad({ ...q, image: imageKey(actor.id, q.image), color: q.color.map((c, k) => c * tint[k]) }, e.doc, e.pose, dpr, false);
      }
      const q = quadAt.get(i);
      if (q && !isSlotHidden(app.doc, i) && app.showImages !== false) this.drawQuad(q, app.doc, pose, dpr, true);
    }
  }

  /** Draws one drawable of `doc` posed by `pose` with Canvas 2D (`own`: a stage drawable, outlined when selected). */
  drawQuad(q, doc, pose, dpr, own) {
    const app = this.app;
    const ctx = this.ctx;
    const screen = this.screenAffine();
    {
      const att = q.attachment;
      const img = app.images.tinted(q.image, q.color);
      const pts = q.positions.map((p) => this.toScreen(p));
      const hasImage = img && img.width > 0 && img.height > 0;
      ctx.save();
      ctx.globalAlpha = Math.min(1, Math.max(0, q.color[3]));
      ctx.globalCompositeOperation = BLEND_OPS[q.blend] ?? 'source-over';
      ctx.imageSmoothingEnabled = app.doc.textureFilter !== 'nearest';
      if (q.kind === 'mesh') {
        if (hasImage) this.drawMesh(img, pts, q.uvs, q.triangles, dpr);
      } else if (hasImage) {
        // Image pixel (px, py) -> attachment-local point, then world, then screen.
        const toLocal = new Affine(att.width / img.width, 0, 0, -att.height / img.height, -att.width / 2, att.height / 2);
        const m = screen.mul(pose.attachmentWorld(doc, q.slot, att)).mul(toLocal);
        ctx.setTransform(dpr * m.a, dpr * m.b, dpr * m.c, dpr * m.d, dpr * m.tx, dpr * m.ty);
        ctx.drawImage(img, 0, 0);
      }
      ctx.restore();
      if (!own) return;
      if (!hasImage) this.outline(q, pts, 'rgb(255,0,200)');
      if (selSlot(app.sel) === q.slot) this.outline(q, pts, SELECTED);
    }
  }

  /**
   * Play mode's overlay (playmode.overlay): hurtboxes in the accent colour, hitboxes in red, the
   * dummy (flashing and shaking when hit) and event pop-ups rising and fading by the character.
   */
  drawPlay({ boxes, shown, touching, dummy, popups }) {
    const ctx = this.ctx;
    const hurt = canvasColor('--ui-accent');
    const hit = canvasColor('--danger');
    const ink = canvasColor('--fg');
    const faint = canvasColor('--fg-faint');
    const shade = canvasColor('--surface-3');
    ctx.save();
    if (dummy) {
      const flash = dummy.flinch > 0;
      const shake = dummy.shake;
      const pts = dummy.box.map(([x, y]) => this.toScreen([x + shake, y]));
      const [x0, y0] = pts[3];
      const [x1, y1] = pts[1];
      const w = x1 - x0;
      const h = y1 - y0;
      // A padded target on a post: rounded body, a ring in the middle, a base on the ground.
      ctx.beginPath();
      ctx.roundRect(x0, y0, w, h * 0.78, Math.min(w / 2, 24));
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = shade;
      ctx.fill();
      // A hit tints it red, fading with the flinch.
      if (flash) {
        ctx.globalAlpha = 0.6 * (dummy.flinch / FLINCH);
        ctx.fillStyle = hit;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = flash ? hit : faint;
      ctx.stroke();
      ctx.globalAlpha = 1;
      const cx = x0 + w / 2;
      const cy = y0 + h * 0.36;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.min(w, h) * 0.22, 0, Math.PI * 2);
      ctx.moveTo(cx + Math.min(w, h) * 0.09, cy);
      ctx.arc(cx, cy, Math.min(w, h) * 0.09, 0, Math.PI * 2);
      ctx.strokeStyle = flash ? ink : faint;
      ctx.stroke();
      this.line([cx, y0 + h * 0.78], [cx, y1], faint, 3);
      this.line([cx - w * 0.35, y1], [cx + w * 0.35, y1], faint, 3);
      // Its hurtbox, when boxes are shown.
      if (shown) {
        ctx.setLineDash([4, 3]);
        this.polygon(pts, null, hurt, 1);
        ctx.setLineDash([]);
      }
      if (dummy.hits) {
        ctx.font = `600 ${11}px ${getComputedStyle(document.body).fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = faint;
        ctx.fillText(t('Hits: {n}', { n: dummy.hits }), cx, y0 - 6);
      }
    }
    for (const b of boxes ?? []) {
      const pts = b.points.map((p) => this.toScreen(p));
      const color = b.kind === 'hit' ? hit : hurt;
      ctx.globalAlpha = b.kind === 'hit' && touching.has(b.slot) ? 0.45 : 0.18;
      this.polygon(pts, color, null, 0);
      ctx.globalAlpha = 1;
      this.polygon(pts, null, color, 1.5);
    }
    ctx.font = `600 ${12}px ${getComputedStyle(document.body).fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    // Newest lowest: older pop-ups have risen above it.
    (popups ?? []).forEach((p, i, all) => {
      const at = this.toScreen(p.at);
      // Close up, the place can be off screen or under the play banner: keep the text in sight.
      const half = ctx.measureText(p.text).width / 2 + 12;
      const x = Math.max(half, Math.min(this.canvas.clientWidth - half, at[0]));
      const y = Math.max(POPUP_TOP, at[1]);
      // A hit pops up above the dummy's hit count, not over it. The others stack, a line each.
      const rise = 28 * p.life + (p.hit ? 24 : all.slice(i + 1).filter((o) => !o.hit).length * 18);
      ctx.globalAlpha = Math.max(0, 1 - p.life * p.life);
      ctx.lineWidth = 3;
      ctx.strokeStyle = shade;
      ctx.strokeText(p.text, x, y - rise);
      ctx.fillStyle = p.hit ? hit : p.dropped ? ink : canvasColor('--warning');
      ctx.fillText(p.text, x, y - rise);
    });
    ctx.restore();
  }

  /** Bounding boxes, clipping polygons, paths and points: shapes without an image. */
  drawShapes(pose) {
    const doc = this.app.doc;
    const ctx = this.ctx;
    const selected = selSlot(this.app.sel);
    const colors = { boundingbox: 'rgb(96,240,0)', clipping: 'rgb(206,58,58)', path: 'rgb(255,127,0)', point: 'rgb(241,241,0)' };
    ctx.save();
    const shown = this.app.showShapes;
    for (let i = 0; i < doc.slots.length; i++) {
      const att = pose.slotAttachment(doc, i);
      if (!att || !(att.type in colors)) continue;
      if (isSlotHidden(doc, i) && i !== selected) continue;
      // Kinds turned off in the View menu, unless selected (so it can still be edited).
      if (shown && shown[att.type] === false && i !== selected) continue;
      const color = att.color ? `rgb(${att.color.slice(0, 3).map((c) => Math.round(c * 255)).join(',')})` : colors[att.type];
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = i === selected ? 2.5 : 1.25;
      if (att.type === 'point') {
        const m = pose.attachmentWorld(doc, i, att);
        const [o, tip] = [m.apply([0, 0]), m.apply([20 / this.app.view.zoom, 0])].map((p) => this.toScreen(p));
        ctx.beginPath();
        ctx.arc(o[0], o[1], 4, 0, Math.PI * 2);
        ctx.moveTo(o[0], o[1]);
        ctx.lineTo(tip[0], tip[1]);
        ctx.stroke();
        continue;
      }
      const flat = pose.worldVertices(doc, i, att);
      const pts = [];
      for (let k = 0; k + 1 < flat.length; k += 2) pts.push(this.toScreen([flat[k], flat[k + 1]]));
      if (att.type === 'path') {
        // Points are stored as [in-handle, point, out-handle].
        const n = Math.floor(pts.length / 3);
        const curves = att.closed ? n : n - 1;
        ctx.beginPath();
        for (let c = 0; c < curves; c++) {
          const p0 = pts[3 * c + 1];
          const c1 = pts[3 * c + 2];
          const next = (c + 1) % n;
          const c2 = pts[3 * next];
          const p1 = pts[3 * next + 1];
          if (c === 0) ctx.moveTo(p0[0], p0[1]);
          ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], p1[0], p1[1]);
        }
        ctx.stroke();
        if (i === selected) {
          for (let k = 0; k < n; k++) {
            const [hIn, p, hOut] = [pts[3 * k], pts[3 * k + 1], pts[3 * k + 2]];
            ctx.globalAlpha = 0.6;
            ctx.beginPath();
            ctx.moveTo(hIn[0], hIn[1]);
            ctx.lineTo(hOut[0], hOut[1]);
            ctx.stroke();
            ctx.globalAlpha = 1;
            ctx.fillRect(p[0] - 3, p[1] - 3, 6, 6);
          }
        }
        continue;
      }
      ctx.beginPath();
      pts.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.closePath();
      if (att.type === 'clipping') ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  /** Outlines of the selected slot and of attachments whose image is missing. */
  drawOutlines(pose) {
    const app = this.app;
    this.drawActorFrames(pose);
    const selected = selSlot(app.sel);
    for (const q of pose.quads(app.doc)) {
      const img = app.images.get(q.image);
      const missing = !img || !img.width || !img.height;
      if (!missing && selected !== q.slot) continue;
      const pts = q.positions.map((p) => this.toScreen(p));
      if (missing) this.outline(q, pts, 'rgb(255,0,200)');
      if (selected === q.slot) this.outline(q, pts, SELECTED);
    }
  }

  /** A dashed box around the selected actor (its anchor bone is selected), and its name. */
  drawActorFrames(pose) {
    const app = this.app;
    const b = selBone(app.sel);
    const actor = b === null ? null : actorOfBone(app.doc, b);
    const e = actor && app.actorPoses(pose).get(actor.name);
    const box = e && actorBounds(e.doc, e.pose);
    if (!box) return;
    const [x0, y0] = this.toScreen([box[0], box[3]]);
    const [x1, y1] = this.toScreen([box[2], box[1]]);
    const ctx = this.ctx;
    ctx.save();
    ctx.setLineDash([6, 4]);
    this.polygon([[x0 - 6, y0 - 6], [x1 + 6, y0 - 6], [x1 + 6, y1 + 6], [x0 - 6, y1 + 6]], 'rgba(255,140,215,0.05)', 'rgb(255,140,215)', 1.5);
    ctx.restore();
    ctx.font = '12px system-ui, "Segoe UI", sans-serif';
    ctx.fillStyle = 'rgb(255,140,215)';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`🎬 ${actor.name}`, x0 - 6, y0 - 9);
  }

  /** Outline of a drawable: the quad, or the mesh hull. */
  outline(q, pts, color) {
    if (q.kind === 'mesh') {
      const hull = (this.app.doc.meshSource(q.slot, q.attachment)?.hull || pts.length) | 0;
      this.polygon(pts.slice(0, Math.max(3, Math.min(hull, pts.length))), null, color, 1.5);
    } else {
      this.polygon(pts, null, color, 1.5);
    }
  }

  /** Draws a textured triangle mesh: each triangle maps its UV triangle onto its screen triangle. */
  drawMesh(img, pts, uvs, triangles, dpr) {
    const ctx = this.ctx;
    const w = img.width;
    const h = img.height;
    for (let i = 0; i + 2 < triangles.length; i += 3) {
      const [i0, i1, i2] = [triangles[i], triangles[i + 1], triangles[i + 2]];
      const p0 = pts[i0];
      const p1 = pts[i1];
      const p2 = pts[i2];
      if (!p0 || !p1 || !p2) continue;
      const s0 = [uvs[i0][0] * w, uvs[i0][1] * h];
      const s1 = [uvs[i1][0] * w, uvs[i1][1] * h];
      const s2 = [uvs[i2][0] * w, uvs[i2][1] * h];
      // Affine map taking image pixels s0, s1, s2 to screen points p0, p1, p2.
      const su = [s1[0] - s0[0], s1[1] - s0[1]];
      const sv = [s2[0] - s0[0], s2[1] - s0[1]];
      const det = su[0] * sv[1] - sv[0] * su[1];
      if (Math.abs(det) < 1e-9) continue;
      const pu = [p1[0] - p0[0], p1[1] - p0[1]];
      const pv = [p2[0] - p0[0], p2[1] - p0[1]];
      const a = (pu[0] * sv[1] - pv[0] * su[1]) / det;
      const b = (pu[1] * sv[1] - pv[1] * su[1]) / det;
      const c = (pv[0] * su[0] - pu[0] * sv[0]) / det;
      const d = (pv[1] * su[0] - pu[1] * sv[0]) / det;
      const tx = p0[0] - a * s0[0] - c * s0[1];
      const ty = p0[1] - b * s0[0] - d * s0[1];
      // Clip to the screen triangle, grown by half a pixel to hide seams between triangles.
      const cx = (p0[0] + p1[0] + p2[0]) / 3;
      const cy = (p0[1] + p1[1] + p2[1]) / 3;
      const grow = (p) => {
        const dx = p[0] - cx;
        const dy = p[1] - cy;
        const l = Math.hypot(dx, dy) || 1;
        return [p[0] + (dx / l) * 0.5, p[1] + (dy / l) * 0.5];
      };
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.beginPath();
      for (const [k, p] of [p0, p1, p2].map(grow).entries()) (k ? ctx.lineTo : ctx.moveTo).call(ctx, p[0], p[1]);
      ctx.closePath();
      ctx.clip();
      ctx.setTransform(dpr * a, dpr * b, dpr * c, dpr * d, dpr * tx, dpr * ty);
      ctx.drawImage(img, 0, 0);
      ctx.restore();
    }
  }

  polygon(pts, fill, stroke, width) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }

  circle(c, r, fill, stroke, width) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.arc(c[0], c[1], r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  /**
   * Dashed links from bones to their parents (View ▸ Bones ▸ Bone links), so a hierarchy reads where a child
   * does not start at its parent's tip: from the parent's origin to the child's. Drawn under the bones.
   */
  drawBoneLinks(pose, selection) {
    const app = this.app;
    const mode = app.boneLinks ?? 'selected';
    if (mode === 'off') return;
    const bones = app.doc.bones;
    let show = null;
    if (mode === 'selected') {
      if (!selection.size) return;
      show = new Set();
      for (const i of selection) {
        // The selected bone's ancestors, and its direct children.
        for (let b = i; b !== null && b !== undefined && !show.has(b); b = bones[b].parent) show.add(b);
        bones.forEach((b, c) => b.parent === i && show.add(c));
      }
    }
    const ctx = this.ctx;
    ctx.save();
    ctx.setLineDash([4, 4]);
    bones.forEach((b, i) => {
      const p = b.parent;
      if (p === null || p === undefined || (show && !(show.has(i) && show.has(p)))) return;
      if (isBoneHidden(app.doc, i) || isBoneHidden(app.doc, p)) return;
      const c = this.toScreen(pose.world[i].apply([0, 0]));
      const tip = this.toScreen(pose.world[p].apply([bones[p].length, 0]));
      // A child that starts at its parent's tip is already visibly joined.
      if (!isPointBone(bones[p]) && Math.hypot(c[0] - tip[0], c[1] - tip[1]) < 3) return;
      const o = this.toScreen(pose.world[p].apply([0, 0]));
      const color = boneRgb(bones[i].color) ?? BONE;
      this.line(o, c, rgba(color, show ? 0.8 : 0.45), 1);
    });
    ctx.restore();
  }

  drawBones(pose) {
    const app = this.app;
    const selection = new Set(app.selectedBones());
    const s = app.prefs?.get('view.boneSize') ?? 1; // View ▸ Bones ▸ Bone size
    this.drawBoneLinks(pose, selection);
    app.doc.bones.forEach((b, i) => {
      if (isBoneHidden(app.doc, i)) return;
      const selected = selection.has(i);
      const hovered = i === app.hoverBone;
      const color = selected ? SELECTED : (boneRgb(b.color) ?? BONE);
      // A short, tight glow on the outline marks the hovered bone (and the selection), synced with
      // the tree and timeline. Hover wins the glow colour so it reads even over a selected bone.
      const glow = hovered ? HOVER : selected ? SELECTED : null;
      const o = this.toScreen(pose.world[i].apply([0, 0]));
      const t = this.toScreen(pose.world[i].apply([b.length, 0]));
      const dir = [t[0] - o[0], t[1] - o[1]];
      const len = Math.hypot(dir[0], dir[1]);
      // Hover gets a touch more presence than the selection glow, while staying tight.
      const glowOpts = hovered ? { blur: 9, width: 2.5 } : undefined;
      if (isPointBone(b)) {
        // A point bone: a ring with a crosshair, the same size at any zoom, and a tick along its
        // X axis so its rotation reads. Selected, it gets a handle to turn it.
        const ax = this.pointAxis(pose, i);
        const r = 7 * s;
        if (glow) this.glowOutline(() => this.arcPath(o, r), glow, glowOpts);
        this.circle(o, r, rgba(color, selected ? 0.45 : 0.25), color, 1.5);
        this.line([o[0] - 3 * s, o[1]], [o[0] + 3 * s, o[1]], color, 1);
        this.line([o[0], o[1] - 3 * s], [o[0], o[1] + 3 * s], color, 1);
        this.line([o[0] + ax[0] * r, o[1] + ax[1] * r], [o[0] + ax[0] * 13 * s, o[1] + ax[1] * 13 * s], color, 2);
        if (selected && selection.size === 1) {
          const k = this.pointKnob(pose, i);
          this.ctx.save();
          this.ctx.setLineDash([2, 3]);
          this.line([o[0] + ax[0] * 13 * s, o[1] + ax[1] * 13 * s], k, color, 1);
          this.ctx.restore();
          this.circle(k, 4.5, rgba(color, 0.6), color, 1.5);
        }
        return;
      }
      if (len < 4) {
        if (glow) this.glowOutline(() => this.arcPath(o, 6 * s), glow, glowOpts);
        this.circle(o, 6 * s, rgba(color, 0.35), color, 1.5);
        return;
      }
      const w = Math.min(12, Math.max(3, len * 0.1)) * s;
      const n = [(-dir[1] / len) * w, (dir[0] / len) * w];
      const mid = [o[0] + dir[0] * 0.18, o[1] + dir[1] * 0.18];
      const shape = [o, [mid[0] + n[0], mid[1] + n[1]], t, [mid[0] - n[0], mid[1] - n[1]]];
      if (glow) this.glowOutline(() => this.polyPath(shape), glow, glowOpts);
      this.polygon(shape, rgba(color, selected ? 0.55 : 0.3), color, 1.5);
      this.circle(o, w * 0.55, 'rgb(30,30,30)', color, 1.5);
    });
    if (app.showNames) this.drawBoneNames(pose, selection);
  }

  /**
   * Motion paths (View ▸ Motion paths): where the tip of each selected bone goes over the whole
   * animation, a frame at a time, with a dot per key and the current frame ringed. Recomputed only
   * when the document, the animation or the selection changes.
   */
  drawMotionPaths() {
    const app = this.app;
    const anim = app.currentAnimation();
    const bones = app.selectedBones();
    if (!anim || !bones.length) return;
    const key = `${app.version}|${app.anim}|${bones.join(',')}|${app.docEpoch ?? ''}`;
    if (this.pathCache?.key !== key) {
      const frames = Math.max(1, Math.round(anim.duration * FPS));
      const step = frames > 600 ? Math.ceil(frames / 600) : 1;
      const tracks = bones.map(() => []);
      const pose = new Pose(app.doc);
      for (let f = 0; f <= frames; f += step) {
        pose.reset(app.doc);
        applyForEditing(app.doc, pose, anim, f / FPS);
        bones.forEach((b, i) => tracks[i].push(pose.world[b].apply([app.doc.bones[b].length, 0])));
      }
      const keyed = bones.map((b) => new Set(Object.values(anim.boneTimeline(b) ?? {}).filter(Array.isArray).flatMap((ks) => ks.map((k) => Math.round(k.time * FPS / step)))));
      this.pathCache = { key, tracks, keyed, step };
    }
    const { tracks, keyed, step } = this.pathCache;
    const ctx = this.ctx;
    const now = Math.round((app.time * FPS) / step);
    ctx.save();
    tracks.forEach((pts, i) => {
      const screen = pts.map((p) => this.toScreen(p));
      ctx.strokeStyle = rgba(SELECTED, 0.55);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      screen.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      screen.forEach(([x, y], k) => {
        const isKey = keyed[i].has(k);
        ctx.fillStyle = isKey ? SELECTED : rgba(SELECTED, 0.5);
        ctx.beginPath();
        ctx.arc(x, y, isKey ? 3.5 : 1.5, 0, Math.PI * 2);
        ctx.fill();
      });
      const c = screen[Math.min(now, screen.length - 1)];
      if (c) this.circle(c, 6, 'transparent', SELECTED, 2);
    });
    ctx.restore();
  }

  /** Bone names (Show and select panel ▸ names): beside each bone's middle, on a dark pill. */
  drawBoneNames(pose, selection) {
    const app = this.app;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '11px Inter, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    app.doc.bones.forEach((b, i) => {
      if (isBoneHidden(app.doc, i) || !pose.world[i]) return;
      const [x, y] = this.toScreen(pose.world[i].apply([b.length * 0.5, 0]));
      const w = ctx.measureText(b.name).width + 8;
      ctx.fillStyle = selection.has(i) ? SELECTED : canvasColor('--tl-bg', 'black');
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x + 6, y - 8, w, 16, 4);
      else ctx.rect(x + 6, y - 8, w, 16);
      ctx.fill();
      ctx.fillStyle = selection.has(i) ? canvasColor('--tl-bg', 'black') : canvasColor('--tl-text', 'white');
      ctx.fillText(b.name, x + 10, y);
    });
    ctx.restore();
  }

  /** Screen-space unit vector along a bone's X axis (its rotation as drawn). */
  pointAxis(pose, i) {
    const o = this.toScreen(pose.world[i].apply([0, 0]));
    const x = this.toScreen(pose.world[i].apply([1, 0]));
    const d = Math.hypot(x[0] - o[0], x[1] - o[1]);
    return d > 1e-9 ? [(x[0] - o[0]) / d, (x[1] - o[1]) / d] : [1, 0];
  }

  /** The rotate handle of a selected point bone, a fixed distance out along its X axis. */
  pointKnob(pose, i) {
    const o = this.toScreen(pose.world[i].apply([0, 0]));
    const ax = this.pointAxis(pose, i);
    return [o[0] + ax[0] * POINT_KNOB, o[1] + ax[1] * POINT_KNOB];
  }

  /** The selected point bone whose rotate handle is under a screen position, or null. */
  hitPointKnob(pose, pos) {
    const app = this.app;
    if (!app.showBones || app.hideOverlays) return null;
    const sel = app.selectedBones();
    if (sel.length !== 1 || !isPointBone(app.doc.bones[sel[0]]) || !pose.world[sel[0]]) return null;
    const k = this.pointKnob(pose, sel[0]);
    return Math.hypot(pos[0] - k[0], pos[1] - k[1]) <= 8 ? sel[0] : null;
  }

  polyPath(pts) {
    const ctx = this.ctx;
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]);
    ctx.closePath();
  }

  arcPath(c, r) {
    this.ctx.arc(c[0], c[1], r, 0, Math.PI * 2);
  }

  /** Strokes `trace`'s path as a short, tight halo — the hover / selection highlight. */
  glowOutline(trace, color, { blur = 7, width = 2 } = {}) {
    const ctx = this.ctx;
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = blur;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    trace();
    ctx.stroke();
    ctx.restore();
  }

  // ---- rulers and static guides -------------------------------------------------------------

  /** A "nice" ruler step in world units so labels stay ~60 px apart at the current zoom. */
  niceStep() {
    const target = 60 / (this.app.view.zoom || 1);
    const pow = Math.pow(10, Math.floor(Math.log10(target)));
    for (const m of [1, 2, 5]) if (pow * m >= target) return pow * m;
    return pow * 10;
  }

  /** Draws the placed static guides, plus the one being created or moved (follows the cursor). */
  drawStaticGuides() {
    const d = this.guideDrag;
    this.app.doc.guides.forEach((ln, i) => {
      if (d?.index === i) return; // the dragged guide is drawn at its live position below
      this.drawGuideLine(ln, false);
    });
    if (d && d.axis != null && d.pos != null) this.drawGuideLine({ axis: d.axis, pos: d.pos }, true);
  }

  /** Draws one guide line. axis 'x' = vertical, 'y' = horizontal, 'd' = main diagonal,
   *  'a' = antidiagonal. `active` = currently dragged. */
  drawGuideLine(ln, active) {
    const g = this.app.guides;
    let color;
    if (ln.axis === 'x') {
      if (!g.static.vertical.enabled && !active) return;
      color = rgbCss(g.static.vertical.color);
    } else if (ln.axis === 'y') {
      if (!g.static.horizontal.enabled && !active) return;
      color = rgbCss(g.static.horizontal.color);
    } else if (ln.axis === 'd') {
      if (!g.static.diagonal.enabled && !active) return;
      color = rgbCss(g.static.diagonal.color);
    } else {
      if (!g.static.antidiagonal.enabled && !active) return;
      color = rgbCss(g.static.antidiagonal.color);
    }
    const ctx = this.ctx;
    const del = active && this.guideDrag?.overRuler;
    ctx.strokeStyle = del ? 'rgb(255,70,70)' : active ? 'rgb(255,120,120)' : color;
    ctx.lineWidth = active ? 1.5 : 1;
    ctx.save();
    if (del) ctx.setLineDash([5, 4]);
    else if (ln.locked) ctx.setLineDash([1, 3]); // locked: dotted, and clicks go through it
    ctx.beginPath();
    if (ln.axis === 'x') {
      const x = Math.round(this.toScreen([ln.pos, 0])[0]) + 0.5;
      if (x >= RULER_W) {
        ctx.moveTo(x, RULER_W);
        ctx.lineTo(x, this.height);
      }
    } else if (ln.axis === 'y') {
      const y = Math.round(this.toScreen([0, ln.pos])[1]) + 0.5;
      if (y >= RULER_W) {
        ctx.moveTo(RULER_W, y);
        ctx.lineTo(this.width, y);
      }
    } else {
      // Diagonal: 'd' is world y = x + pos, 'a' is y = -x + pos. Drawn full-width; the rulers,
      // painted afterwards, cover the parts that fall under the ruler strips.
      const xL = this.toWorld([RULER_W, 0])[0];
      const xR = this.toWorld([this.width, 0])[0];
      const yOf = (xw) => (ln.axis === 'd' ? xw + ln.pos : -xw + ln.pos);
      const p0 = this.toScreen([xL, yOf(xL)]);
      const p1 = this.toScreen([xR, yOf(xR)]);
      ctx.moveTo(p0[0], p0[1]);
      ctx.lineTo(p1[0], p1[1]);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Outlines the images a draw-order drag is moving with the same glow used for bones, each in its
   *  role's colour (drawn in front / moving / drawn behind), so the three slots in the Tree preview
   *  are easy to tell apart in the render. */
  drawImageGlow(pose) {
    const { above, dragged, below } = this.app.imageGlow;
    const lit = new Map(); // slot -> glow colour
    if (above !== null && above !== undefined) lit.set(above, GLOW_COLORS.above);
    if (below !== null && below !== undefined) lit.set(below, GLOW_COLORS.below);
    if (dragged !== null && dragged !== undefined) lit.set(dragged, GLOW_COLORS.dragged);
    for (const q of pose.quads(this.app.doc)) {
      const color = lit.get(q.slot);
      if (!color) continue;
      // Region quads already carry their four corners; a mesh gives its hull a tight outline.
      const outline = (q.kind === 'mesh' ? convexHull(q.positions) : q.positions).map((p) => this.toScreen(p));
      if (outline.length < 2) continue;
      const strong = q.slot === dragged;
      this.glowOutline(() => this.polyPath(outline), color, { blur: strong ? 16 : 10, width: strong ? 3 : 2 });
    }
  }

  /** Draws the Photoshop-style pixel rulers (top = world X, left = world Y) and the corner. */
  drawRulers() {
    const ctx = this.ctx;
    const w = this.width;
    const hgt = this.height;
    const gd = this.guideDrag;
    const diag = !!gd && (gd.axis === 'd' || gd.axis === 'a');
    const dragging = !!gd && (gd.axis === 'x' || gd.axis === 'y');
    ctx.save();
    ctx.font = '9px ui-monospace, Consolas, monospace';
    ctx.textBaseline = 'top';
    ctx.fillStyle = canvasColor('--ruler-bg', 'rgb(28,28,30)');
    ctx.fillRect(0, 0, w, RULER_W);
    ctx.fillRect(0, 0, RULER_W, hgt);
    // While dragging a guide, flash the ruler(s) it can be dropped on to delete: the matching ruler
    // for a vertical/horizontal guide, or both rulers for a diagonal.
    if (dragging || diag) {
      const flash = 0.35 + 0.4 * Math.abs(Math.sin(performance.now() / 180));
      ctx.fillStyle = `rgba(220,50,50,${flash})`;
      if (diag) {
        ctx.fillRect(0, 0, w, RULER_W);
        ctx.fillRect(0, 0, RULER_W, hgt);
      } else if (gd.axis === 'y') {
        ctx.fillRect(0, 0, w, RULER_W);
      } else {
        ctx.fillRect(0, 0, RULER_W, hgt);
      }
    }
    ctx.fillStyle = canvasColor('--ruler-text', 'rgb(150,150,155)');
    ctx.strokeStyle = canvasColor('--ruler-tick', 'rgb(90,90,95)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    const step = this.niceStep();
    const leftW = this.toWorld([RULER_W, 0])[0];
    const rightW = this.toWorld([w, 0])[0];
    for (let x = Math.ceil(leftW / step) * step; x <= rightW; x += step) {
      const sx = Math.round(this.toScreen([x, 0])[0]) + 0.5;
      if (sx < RULER_W) continue;
      ctx.moveTo(sx, RULER_W - 6);
      ctx.lineTo(sx, RULER_W);
      ctx.fillText(String(Math.round(x)), sx + 2, 2);
    }
    const botW = this.toWorld([0, hgt])[1];
    const topW = this.toWorld([0, RULER_W])[1];
    for (let y = Math.ceil(botW / step) * step; y <= topW; y += step) {
      const sy = Math.round(this.toScreen([0, y])[1]) + 0.5;
      if (sy < RULER_W) continue;
      ctx.moveTo(RULER_W - 6, sy);
      ctx.lineTo(RULER_W, sy);
      // Turned to run along the ruler (read bottom to top), just past the tick like the top ruler's.
      ctx.save();
      ctx.translate(2, sy - 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(String(Math.round(y)), 0, 0);
      ctx.restore();
    }
    ctx.stroke();
    // Corner (the intersection): click opens the guide menu.
    ctx.fillStyle = canvasColor('--ruler-corner', 'rgb(44,44,48)');
    ctx.fillRect(0, 0, RULER_W, RULER_W);
    ctx.strokeStyle = canvasColor('--ruler-tick', 'rgb(90,90,95)');
    ctx.strokeRect(0.5, 0.5, RULER_W - 1, RULER_W - 1);
    if (dragging || diag) this.drawTrashIcon();
    ctx.restore();
  }

  /** Trash-can icon(s) on the ruler(s) a dragged guide can be dropped on to delete: the matching
   *  ruler for a vertical/horizontal guide, or both for a diagonal. */
  drawTrashIcon() {
    const ax = this.guideDrag.axis;
    if (ax === 'd' || ax === 'a') {
      this.trashAt(this.width / 2, RULER_W / 2);
      this.trashAt(RULER_W / 2, this.height / 2);
    } else if (ax === 'y') {
      this.trashAt(this.width / 2, RULER_W / 2);
    } else {
      this.trashAt(RULER_W / 2, this.height / 2);
    }
  }

  /** Draws one trash-can icon centered at (cx, cy). */
  trashAt(cx, cy) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = 'rgb(255,235,235)';
    ctx.lineWidth = 1.2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-4, -3);
    ctx.lineTo(4, -3);
    ctx.lineTo(3, 6);
    ctx.lineTo(-3, 6);
    ctx.closePath();
    ctx.moveTo(-6, -3);
    ctx.lineTo(6, -3);
    ctx.moveTo(-2, -3);
    ctx.lineTo(-2, -5);
    ctx.lineTo(2, -5);
    ctx.lineTo(2, -3);
    ctx.moveTo(-1.5, -1);
    ctx.lineTo(-1.5, 4);
    ctx.moveTo(1.5, -1);
    ctx.lineTo(1.5, 4);
    ctx.stroke();
    ctx.restore();
  }

  /** A left press on a ruler, the corner or a guide. Returns true if it consumed the event. */
  rulerPointerDown(pos) {
    const inTop = pos[1] < RULER_W;
    const inLeft = pos[0] < RULER_W;
    if (inTop && inLeft) {
      this.guideDrag = { corner: true };
      return true;
    }
    if (inTop) {
      this.guideDrag = { axis: 'y', origin: 'ruler', pos: this.toWorld(pos)[1], overRuler: false };
      return true;
    }
    if (inLeft) {
      this.guideDrag = { axis: 'x', origin: 'ruler', pos: this.toWorld(pos)[0], overRuler: false };
      return true;
    }
    const idx = this.guideAt(pos);
    if (idx !== null) {
      const ln = this.app.doc.guides[idx];
      this.guideDrag = { axis: ln.axis, origin: 'canvas', index: idx, pos: ln.pos, overRuler: false };
      return true;
    }
    return false;
  }

  /** Index of the placed guide within grab distance of a screen position, or null. Locked guides
   *  are skipped unless `locked` is true (the right-click menu still finds them). */
  guideAt(pos, { locked = false } = {}) {
    const g = this.app.guides;
    const lines = this.app.doc.guides;
    if (pos[0] < RULER_W || pos[1] < RULER_W) return null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const ln = lines[i];
      if (ln.locked && !locked) continue;
      if (ln.axis === 'x') {
        if (g.static.vertical.enabled && Math.abs(pos[0] - this.toScreen([ln.pos, 0])[0]) <= GUIDE_GRAB) return i;
      } else if (ln.axis === 'y') {
        if (g.static.horizontal.enabled && Math.abs(pos[1] - this.toScreen([0, ln.pos])[1]) <= GUIDE_GRAB) return i;
      } else if (
        ((ln.axis === 'd' && g.static.diagonal.enabled) || (ln.axis === 'a' && g.static.antidiagonal.enabled)) &&
        this.diagDistance(ln, pos) <= GUIDE_GRAB
      ) {
        return i;
      }
    }
    return null;
  }

  /** Perpendicular screen distance from `pos` to a diagonal guide line. */
  diagDistance(ln, pos) {
    const xL = this.toWorld([RULER_W, 0])[0];
    const xR = this.toWorld([this.width, 0])[0];
    const yOf = (xw) => (ln.axis === 'd' ? xw + ln.pos : -xw + ln.pos);
    const a = this.toScreen([xL, yOf(xL)]);
    const b = this.toScreen([xR, yOf(xR)]);
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const len = Math.hypot(vx, vy) || 1;
    return Math.abs((pos[0] - a[0]) * vy - (pos[1] - a[1]) * vx) / len;
  }

  guideDragMove(pos) {
    const d = this.guideDrag;
    // Only vertical/horizontal guides can be dropped back on their ruler to delete.
    d.overRuler = d.axis === 'x' ? pos[0] < RULER_W : d.axis === 'y' ? pos[1] < RULER_W : pos[0] < RULER_W || pos[1] < RULER_W;
    d.pos = this.posFor(d.axis, this.toWorld(pos));
  }

  /** The stored `pos` for a guide axis at a world point. */
  posFor(axis, w) {
    return axis === 'x' ? w[0] : axis === 'y' ? w[1] : axis === 'd' ? w[1] - w[0] : w[1] + w[0];
  }

  guideDragStop(pos, e) {
    const app = this.app;
    const d = this.guideDrag;
    this.guideDrag = null;
    if (!d) return;
    if (d.corner) {
      this.intersectionMenu(e.clientX, e.clientY);
      return;
    }
    const overRuler = d.axis === 'x' ? pos[0] < RULER_W : d.axis === 'y' ? pos[1] < RULER_W : pos[0] < RULER_W || pos[1] < RULER_W;
    const lines = app.doc.guides;
    if (d.origin === 'ruler') {
      if (overRuler) return void app.changed();
      lines.push({ axis: d.axis, pos: this.posFor(d.axis, this.toWorld(pos)) });
      app.setStatus(statusMessage('Added a guide'));
    } else if (overRuler) {
      lines.splice(d.index, 1);
      app.setStatus(statusMessage('Deleted a guide'));
    } else {
      const to = this.posFor(d.axis, this.toWorld(pos));
      if (to === lines[d.index].pos) return void app.changed();
      lines[d.index].pos = to;
      app.setStatus(statusMessage('Moved a guide'));
    }
    app.changed();
  }

  /** Delete / Backspace while dragging a guide removes it (the one being moved), or cancels a new
   *  one being dragged out of a ruler. */
  onGuideKey(e) {
    const d = this.guideDrag;
    if (!d || d.axis == null) return;
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    if (d.origin === 'canvas') {
      this.app.doc.guides.splice(d.index, 1);
      this.app.setStatus(statusMessage('Deleted a guide'));
    }
    this.guideDrag = null;
    this.app.changed();
    e.preventDefault();
    e.stopPropagation();
  }

  /** Menu at the ruler intersection: add a guide (main diagonal / antidiagonal / vertical /
   *  horizontal, through the origin), lock or unlock them all, or delete the placed guides by type. */
  intersectionMenu(x, y) {
    const app = this.app;
    const lines = () => app.doc.guides;
    const done = (status) => {
      app.setStatus(statusMessage(status));
      app.changed();
    };
    const add = (axis) => () => {
      lines().push({ axis, pos: 0 });
      done('Added a guide');
    };
    const count = (axis) => lines().filter((l) => l.axis === axis).length;
    const remove = (label, axis) => ({
      label,
      action: () => {
        app.doc.guides = lines().filter((l) => l.axis !== axis);
        done('Deleted guides');
      },
    });
    const items = [
      { label: t('Add main diagonal'), action: add('d') },
      { label: t('Add antidiagonal'), action: add('a') },
      'separator',
      { label: t('Add vertical guide'), action: add('x') },
      { label: t('Add horizontal guide'), action: add('y') },
    ];
    if (lines().length) {
      const allLocked = lines().every((l) => l.locked);
      items.push('separator', {
        label: allLocked ? t('Unlock guides') : t('Lock guides'),
        action: () => {
          for (const l of lines()) l.locked = !allLocked;
          done(allLocked ? 'Unlocked the guides' : 'Locked the guides');
        },
      });
    }
    const dels = [];
    if (count('x')) dels.push(remove(t('Delete all vertical ({count})', { count: count('x') }), 'x'));
    if (count('y')) dels.push(remove(t('Delete all horizontal ({count})', { count: count('y') }), 'y'));
    if (count('d')) dels.push(remove(t('Delete all diagonal ({count})', { count: count('d') }), 'd'));
    if (count('a')) dels.push(remove(t('Delete all antidiagonal ({count})', { count: count('a') }), 'a'));
    if (lines().length) {
      dels.push({
        label: t('Delete all ({count})', { count: lines().length }),
        action: () => {
          lines().length = 0;
          done('Deleted guides');
        },
      });
    }
    if (dels.length) items.push('separator', ...dels);
    popupMenu(x, y, items);
  }

  /** Right-click menu of one placed guide: lock or unlock it, or delete it. */
  guideMenu(index, x, y) {
    const app = this.app;
    const ln = app.doc.guides[index];
    popupMenu(x, y, [
      {
        label: ln.locked ? t('Unlock guide') : t('Lock guide'),
        action: () => {
          ln.locked = !ln.locked;
          app.setStatus(statusMessage(ln.locked ? 'Locked the guide' : 'Unlocked the guide'));
          app.changed();
        },
      },
      {
        label: t('Delete guide'),
        action: () => {
          app.doc.guides.splice(app.doc.guides.indexOf(ln), 1);
          app.setStatus(statusMessage('Deleted a guide'));
          app.changed();
        },
      },
    ]);
  }

  drawOverlay() {
    const app = this.app;
    // Mode, animation, frame and tool are on the toolbar and timeline already; the viewport only
    // shows what happens in it: events as they fire, and a red frame in Animate mode.
    const ctx = this.ctx;
    // Shift clear of the rulers when guides are on, so the status text isn't hidden under them.
    const ox = app.guides.enabled ? RULER_W + 6 : 10;
    const oy = app.guides.enabled ? RULER_W + 4 : 8;
    ctx.font = '13px system-ui, "Segoe UI", sans-serif';
    ctx.textBaseline = 'top';
    // Events fired during playback fade out over a moment.
    const now = performance.now();
    let row = 0;
    for (const f of app.firedEvents) {
      const age = (now - f.at) / 1200;
      if (age >= 1) continue;
      ctx.fillStyle = `rgba(255,200,90,${1 - age})`;
      ctx.fillText(`⚑ ${f.name}`, ox, oy + row++ * 18);
    }
  }

  /** The nearest bone under a screen position (index), or null. Bones only — used for hover. */
  hitBone(pose, pos) {
    return this.hitBones(pose, pos)[0] ?? null;
  }

  /** Every bone under a screen position, nearest first (indices). */
  hitBones(pose, pos) {
    const app = this.app;
    // Hidden, or not pickable in the Show and select panel.
    if (!app.showBones || app.hideOverlays || app.pickable?.bones === false) return [];
    const s = app.prefs?.get('view.boneSize') ?? 1;
    const found = [];
    app.doc.bones.forEach((b, i) => {
      const m = pose.world[i];
      if (!m) return; // a pose from before the skeleton changed (#25)
      if (isBoneHidden(app.doc, i) || isBoneLocked(app.doc, i)) return;
      const o = this.toScreen(m.apply([0, 0]));
      const t = this.toScreen(m.apply([b.length, 0]));
      const d = distToSegment(pos, o, t);
      const len = Math.hypot(t[0] - o[0], t[1] - o[1]);
      const reach = Math.max(5, (len < 4 ? (isPointBone(b) ? 9 : 8) : Math.min(12, Math.max(5, len * 0.1))) * s);
      if (d <= reach) found.push({ d, i });
    });
    return found.sort((a, b) => a.d - b.d).map((f) => f.i);
  }

  /**
   * Everything a click at a screen position could pick, in the order Alt+click cycles through it:
   * the bones under it (nearest first), then the images and meshes (front to back).
   */
  hitAll(pose, pos) {
    const app = this.app;
    const out = this.hitBones(pose, pos).map((bone) => ({ bone }));
    const world = this.toWorld(pos);
    const seen = new Set();
    for (let quads = pose.quads(app.doc); ; ) {
      const q = this.hitDrawables(quads, app.doc, pose, world, (n) => n);
      if (!q) break;
      if (!seen.has(q.slot)) out.push({ slot: q.slot });
      seen.add(q.slot);
      quads = quads.filter((x) => x !== q);
    }
    return out;
  }

  /** Right-click: the tree's menu for the bone or image under the cursor (selecting it first). */
  contextMenu(pos, x, y) {
    const app = this.app;
    if (app.pick || this.meshTool.active || this.shapeTool.active || this.warpTool.active || this.vectorTool.active) return;
    const guide = app.guides.enabled ? this.guideAt(pos, { locked: true }) : null;
    if (guide !== null) return this.guideMenu(guide, x, y);
    const hit = this.hitTest(app.pose(), pos);
    if (!hit) return;
    app.select(hit);
    if (hit.bone !== undefined) boneMenu(app, hit.bone, x, y);
    else if (hit.slot !== undefined) slotMenu(app, hit.slot, x, y);
  }

  /** Alt+click: selects the next of everything under the cursor after what is selected now. */
  cyclePick(pos) {
    const app = this.app;
    const all = this.hitAll(app.pose(), pos);
    if (!all.length) return app.deselect();
    const same = (a, b) => (a?.bone ?? null) === (b?.bone ?? null) && (a?.slot ?? null) === (b?.slot ?? null);
    const at = all.findIndex((x) => same(x, app.sel && { bone: selBone(app.sel), slot: selSlot(app.sel) }));
    const next = all[(at + 1) % all.length];
    app.select(next);
    const name = next.bone !== undefined ? app.doc.bones[next.bone].name : app.doc.slots[next.slot].name;
    app.setStatus(statusMessage('{name} ({n} of {count} under the cursor, Alt+click again for the next)', { name, n: ((at + 1) % all.length) + 1, count: all.length }));
  }

  /** Finds the bone or slot under a screen position (bones first, then topmost image). */
  hitTest(pose, pos) {
    const app = this.app;
    const bone = this.hitBone(pose, pos);
    if (bone !== null) return { bone };
    const world = this.toWorld(pos);
    // Actors: clicking one selects its anchor bone, so the transform tools move, turn and scale it.
    const posed = app.actorPoses(pose);
    if (posed.size) {
      const bySlot = actorSlots(app.doc, app.doc.scene);
      const stageQuads = new Set(pose.quads(app.doc).map((q) => q.slot));
      for (const i of [...pose.drawOrder].reverse()) {
        if (stageQuads.has(i) && this.hitStageSlot(pose, world, i)) break;
        const actor = bySlot.get(i);
        const e = actor && posed.get(actor.name);
        if (e && pose.color[i][3] > 0 && this.hitDrawables(e.pose.quads(e.doc), e.doc, e.pose, world, (n) => imageKey(actor.id, n))) {
          const b = app.doc.boneIndex(actor.bone);
          if (b !== null) return { bone: b };
        }
      }
    }
    const hit = this.hitDrawables(pose.quads(app.doc), app.doc, pose, world, (n) => n);
    return hit ? { slot: hit.slot } : null;
  }

  /** The front-most of `quads` (of `doc` posed by `pose`) under a world point, or null. */
  hitDrawables(quads, doc, pose, world, keyOf) {
    const app = this.app;
    for (const q of [...quads].reverse()) {
      const att = q.attachment;
      // Hidden or locked in the tree, or images hidden or not pickable in the Show and select panel.
      if (doc === app.doc && (isSlotHidden(doc, q.slot) || isSlotLocked(doc, q.slot) || app.showImages === false || app.pickable?.images === false)) continue;
      if (q.kind === 'mesh') {
        const t = q.triangles;
        for (let i = 0; i + 2 < t.length; i += 3) {
          if (pointInTriangle(world, q.positions[t[i]], q.positions[t[i + 1]], q.positions[t[i + 2]])) return q;
        }
        continue;
      }
      const [lx, ly] = pose.attachmentWorld(doc, q.slot, att).inverse().apply(world);
      const { width: w, height: h } = att;
      if (Math.abs(lx) > w * 0.5 || Math.abs(ly) > h * 0.5) continue;
      const key = keyOf(q.image);
      const img = app.images.get(key);
      let opaque = true;
      if (img) {
        const px = Math.min(Math.floor((lx / w + 0.5) * img.width), img.width - 1);
        const py = Math.min(Math.floor((0.5 - ly / h) * img.height), img.height - 1);
        opaque = app.images.alphaAt(key, px, py) > 16;
      }
      if (opaque) return q;
    }
    return null;
  }

  /** Whether the stage drawable of slot `i` covers a world point. */
  hitStageSlot(pose, world, i) {
    return !!this.hitDrawables(pose.quads(this.app.doc).filter((q) => q.slot === i), this.app.doc, pose, world, (n) => n);
  }

  // ---- input --------------------------------------------------------------------------------

  onWheel(e) {
    e.preventDefault();
    const app = this.app;
    const delta = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
    const factor = Math.exp(-delta * 0.0015);
    if (Math.abs(factor - 1) <= 1e-4) return;
    const cursor = this.eventPos(e);
    const old = app.view.zoom;
    const zoom = Math.min(20, Math.max(0.05, old * factor));
    if (zoom === old) return;
    const rel = [cursor[0] - this.width / 2 - app.view.panX, cursor[1] - this.height / 2 - app.view.panY];
    app.view.panX += rel[0] - rel[0] * (zoom / old);
    app.view.panY += rel[1] - rel[1] * (zoom / old);
    app.view.zoom = zoom;
    // The viewport and zoom readout draw every frame; the document and panels are unchanged.
  }

  onPointerDown(e) {
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is already gone (a very quick tap): handle the press without capture.
    }
    document.activeElement?.blur?.();
    const pos = this.eventPos(e);
    // Play mode locks editing: any button pans the view.
    if (this.app.playMode?.on) {
      e.preventDefault();
      this.press = null;
      this.rightPress = null;
      this.panning = pos;
      return;
    }
    // Guides: a press on a ruler, the corner or a guide is handled here, not as selection.
    if (e.button === 0 && this.app.guides.enabled && this.rulerPointerDown(pos)) {
      this.press = null;
      return;
    }
    const editTool = this.vectorTool.active ? this.vectorTool : this.warpTool.active ? this.warpTool : this.meshTool.active ? this.meshTool : this.shapeTool.active ? this.shapeTool : null;
    // Painting weights: Alt+drag a bone to try a pose (the test pose; the setup pose stays).
    if (e.button === 0 && e.altKey && this.app.testPosing) {
      e.preventDefault();
      this.press = { pos, started: false, add: false, testPose: true };
    } else if (e.button === 0 && (e.ctrlKey || e.metaKey) && this.app.testPosing && editTool === this.meshTool) {
      // A missed pick must not paint the mesh underneath.
      e.preventDefault();
      const bone = this.hitBone(this.app.pose(), pos);
      if (bone !== null) this.app.select({ bone }, true);
    } else if (e.button === 0 && editTool) {
      this.meshPress = editTool;
      editTool.down(pos, e);
    } else if (e.button === 0) {
      this.press = { pos, started: false, add: e.ctrlKey || e.metaKey, cycle: e.altKey };
    } else if (e.button === 1 || e.button === 2) {
      e.preventDefault();
      this.panning = pos;
      // A right-click that doesn't move opens the menu of what's under it (pointer up).
      this.rightPress = e.button === 2 ? { pos, clientX: e.clientX, clientY: e.clientY } : null;
    }
  }

  onPointerMove(e) {
    const app = this.app;
    const pos = this.eventPos(e);
    if (this.guideDrag) {
      if (this.guideDrag.axis != null) {
        this.guideDragMove(pos);
        app.changed();
      }
      return;
    }
    if (this.meshTool.active) {
      this.meshTool.hover = pos;
      if (this.meshPress === this.meshTool && e.buttons & 1) this.meshTool.move(pos);
      else if (app.meshEdit?.mode === 'weights') app.changed({ pose: true }); // brush outline and readout follow the cursor
    }
    if (this.meshPress === this.shapeTool && e.buttons & 1) this.shapeTool.move(pos);
    if (this.meshPress === this.vectorTool && e.buttons & 1) this.vectorTool.move(pos, e);
    if (this.meshPress === this.warpTool && e.buttons & 1) this.warpTool.move(pos);
    if (this.panning) {
      app.view.panX += pos[0] - this.panning[0];
      app.view.panY += pos[1] - this.panning[1];
      this.panning = pos;
      // The viewport draws every frame; panning changes only its local camera, not the document.
    }
    if (this.press && e.buttons & 1) {
      if (!this.press.started && Math.hypot(pos[0] - this.press.pos[0], pos[1] - this.press.pos[1]) > DRAG_THRESHOLD) {
        this.press.started = true;
        this.dragStart(this.press.pos);
      }
      if (this.press.started) this.dragMove(pos, e.shiftKey);
    }
    // Shared bone highlight: light up the bone under the cursor, unless dragging or in a sub-editor.
    if (!this.panning && !this.press && !this.app.playMode?.on && !this.meshTool.active && !this.shapeTool.active && !this.warpTool.active && !this.vectorTool.active) {
      // The last drawn pose, unless the skeleton changed since (a bone added, an undo, another file).
      const last = this.lastPose;
      const fresh = last && last.world.length === app.doc.bones.length && this.lastPoseDoc === app.doc;
      app.setHover(this.hitBone(fresh ? last : app.pose(), pos));
    }
  }

  onPointerUp(e) {
    if (this.guideDrag) {
      if (e.type === 'pointercancel') this.guideDrag = null;
      else this.guideDragStop(this.eventPos(e), e);
      return;
    }
    if (e.button === 2 && this.rightPress && e.type === 'pointerup') {
      const r = this.rightPress;
      const up = this.eventPos(e);
      if (Math.hypot(up[0] - r.pos[0], up[1] - r.pos[1]) <= DRAG_THRESHOLD) this.contextMenu(r.pos, r.clientX, r.clientY);
    }
    if (e.button === 2) this.rightPress = null;
    // Play mode pans with any button, so any release ends it (also when play stopped mid-drag):
    // with no button left down, nothing pans.
    if (e.button === 1 || e.button === 2 || this.app.playMode?.on || e.buttons === 0) this.panning = null;
    if (this.meshPress && (e.button === 0 || e.type === 'pointercancel')) {
      this.meshPress.up();
      this.meshPress = false;
      return;
    }
    if (e.button === 0 && this.press) {
      if (this.press.started) this.dragStop();
      else if (e.type === 'pointerup') this.click(this.press.pos, this.press.add, this.press.cycle);
      this.press = null;
    }
    if (e.type === 'pointercancel') {
      this.panning = null;
      this.press = null;
      this.drag = null;
      this.guideSnapshot = null;
    }
  }

  /**
   * In Animate mode an image under the cursor stands for the bone that carries it: images are placed
   * in the setup pose and move over time with their bones, so a click or drag on one picks its bone.
   * (The tree still selects the slot itself, for its attachment and color keys.)
   */
  animateHit(hit) {
    const app = this.app;
    if (!hit || app.mode !== Mode.Animate || selBone(hit) !== null) return hit;
    const slot = selSlot(hit);
    if (slot === null) return hit;
    const bone = app.doc.slots[slot].bone;
    return isBoneLocked(app.doc, bone) ? null : { bone };
  }

  /** Click: select what is under the cursor; Ctrl adds or removes bones; empty space deselects. */
  click(pos, add, cycle = false) {
    const app = this.app;
    if (this.press?.testPose) return;
    if (cycle && !app.pick && app.tool !== 'create') {
      this.cyclePick(pos);
      app.selectedKeys.clear();
      app.changed();
      return;
    }
    // Picking a bone for a field (a constraint's driver, an IK target...): the click answers it.
    if (app.pick) {
      const b = this.hitBone(app.pose(), pos);
      if (b !== null && b !== undefined) app.finishPick(b);
      return;
    }
    const hit = this.animateHit(this.hitTest(app.pose(), pos));
    // Create tool: a click on empty space adds a point bone (dragging draws a regular bone).
    if (app.tool === 'create' && !hit && !add) {
      if (app.mode === Mode.Animate) {
        app.setStatus(statusMessage('Bones can only be created in Setup mode (Tab)'));
        return;
      }
      const parent = selBone(app.sel) ?? 0;
      const i = edit.addPointBone(app, parent, this.toWorld(pos));
      app.setStatus(statusMessage('Created point bone {name}: drag to draw a regular bone', { name: app.doc.bones[i].name }));
      app.changed();
      return;
    }
    if (hit) app.select(hit, add);
    else if (!add) app.deselect();
    app.selectedKeys.clear();
    app.changed();
  }

  dragStart(press) {
    const app = this.app;
    const start = this.toWorld(press);
    const add = this.press?.add;
    let drag = null;
    // A selected point bone's handle turns it, whatever the tool (it has no tip to drag).
    const knob = app.tool === 'create' || this.press?.testPose ? null : this.hitPointKnob(app.pose(), press);
    if (app.pick) {
      drag = null;
    } else if (this.press?.testPose) {
      // Test pose: near a bone's origin moves it, elsewhere on it turns it toward the cursor.
      const pose = app.pose();
      const b = this.hitBone(pose, press);
      if (b !== null && b !== undefined) {
        const origin = this.toScreen(pose.world[b].apply([0, 0]));
        drag = { kind: Math.hypot(press[0] - origin[0], press[1] - origin[1]) < 10 ? 'poseTranslate' : 'poseAim', index: b };
      }
    } else if (knob !== null) {
      drag = { kind: 'poseAim', index: knob };
    } else if (app.tool === 'create') {
      if (app.mode === Mode.Animate) app.setStatus(statusMessage('Bones can only be created in Setup mode (Tab)'));
      else {
        const sel = selBone(app.sel);
        const pose = app.pose();
        if (this.press?.cycle && sel) {
          // Alt+drag redraws the selected bone (its children and images stay where they are).
          drag = { kind: 'create', index: sel, redraw: true };
        } else {
          drag = { kind: 'create', index: sel ?? 0 };
          // Pressing near the selected bone's tip starts the new bone exactly on it.
          if (sel !== null) {
            const tip = pose.world[sel].apply([app.doc.bones[sel].length, 0]);
            const s = this.toScreen(tip);
            if (Math.hypot(press[0] - s[0], press[1] - s[1]) < 12) drag.start = tip;
          }
        }
      }
    } else if (add) {
      drag = { kind: 'box', from: press, to: press };
    } else {
      const pose = app.pose();
      const hit = this.animateHit(this.hitTest(pose, press));
      const bones = app.selectedBones();
      if (hit && selBone(hit) !== null) {
        if (!bones.includes(selBone(hit))) app.select(hit);
        if (app.tool === 'pose') {
          const b = selBone(hit);
          const origin = this.toScreen(pose.world[b].apply([0, 0]));
          const nearOrigin = Math.hypot(press[0] - origin[0], press[1] - origin[1]) < 10;
          drag = { kind: nearOrigin ? 'poseTranslate' : 'poseAim', index: b };
        } else {
          drag = { kind: 'bones' };
        }
      } else if (hit) {
        app.select(hit);
        drag = { kind: 'slot', index: selSlot(hit) };
      } else if (bones.length && app.tool !== 'pose') {
        // Dragging empty space transforms the current selection.
        drag = { kind: 'bones' };
      } else if (selSlot(app.sel) !== null && app.tool !== 'pose' && app.mode === Mode.Animate) {
        // Animate mode keys bones, not image placement: the selected image's bone moves instead.
        app.select({ bone: app.doc.slots[selSlot(app.sel)].bone });
        drag = { kind: 'bones' };
      } else if (selSlot(app.sel) !== null && app.tool !== 'pose') {
        drag = { kind: 'slot', index: selSlot(app.sel) };
      } else {
        drag = { kind: 'box', from: press, to: press };
      }
      // Shear has three drag modes, chosen by where the press lands on the bone's sphere widget:
      // on the X-axis great circle (shear_x), on the Y-axis one (shear_y), or inside (free, both).
      if (drag?.kind === 'bones' && app.tool === 'shear') {
        const b = hit && selBone(hit) !== null ? selBone(hit) : selBone(app.sel);
        drag.shearMode = this.pickShearMode(pose, b, press);
        app.setStatus(statusMessage('Shear: {mode}', { mode: statusMessage({ x: tn('X axis'), y: tn('Y axis'), free: tn('free') }[drag.shearMode]) }));
      }
    }
    this.drag = drag ? { ...drag, start: drag.start ?? start, last: drag.start ?? start } : null;
    this.guideSnapshot = this.drag ? this.makeGuideSnapshot(this.drag) : null;
    app.changed();
  }

  dragMove(pos, shift = false) {
    const d = this.drag;
    if (!d) return;
    const app = this.app;
    let world = this.toWorld(pos);
    // Translating with Shift held moves along one axis only: the one the drag has gone further on.
    const translating = (d.kind === 'bones' && app.tool === 'translate') || d.kind === 'poseTranslate';
    // Rotating with Shift held turns in 15° steps.
    const rotating = d.kind === 'bones' && app.tool === 'rotate';
    if (rotating && shift && !d.snapRotate) app.setStatus(statusMessage('Turning in 15° steps (release Shift to turn freely)'));
    d.snapRotate = rotating && shift;
    if (translating && shift) {
      const dx = world[0] - d.start[0];
      const dy = world[1] - d.start[1];
      world = Math.abs(dx) >= Math.abs(dy) ? [world[0], d.start[1]] : [d.start[0], world[1]];
      if (!d.axisLockShown) app.setStatus(statusMessage('Moving along one axis (release Shift to move freely)'));
      d.axisLockShown = true;
    }
    if (d.kind === 'box') {
      d.to = pos;
    } else {
      const pose = app.pose();
      if (d.kind === 'bones') {
        for (const b of this.topLevel(app.selectedBones())) this.dragBone(pose, b, d.last, world, app.tool);
      } else if (d.kind === 'poseTranslate') {
        this.dragBone(pose, d.index, d.last, world, 'translate');
      } else if (d.kind === 'poseAim') {
        this.aimBone(pose, d.index, world);
      } else if (d.kind === 'slot') {
        this.dragSlot(pose, d.index, d.last, world);
      }
    }
    d.last = world;
    // Keep structural panels intact during the gesture; dragStop refreshes them on release.
    app.changed({ pose: true });
  }

  dragStop() {
    const d = this.drag;
    this.drag = null;
    this.guideSnapshot = null;
    if (d?.kind === 'create' && d.redraw) {
      if (Math.hypot(d.last[0] - d.start[0], d.last[1] - d.start[1]) * this.app.view.zoom >= 4) edit.redrawBone(this.app, d.index, d.start, d.last);
    } else if (d?.kind === 'create') this.createBone(this.app.pose(), d.index, d.start, d.last);
    if (d?.kind === 'box') this.boxSelect(d.from, d.to, this.press?.add);
    this.app.changed();
  }

  /** Which shear axis a press selects: 'x' / 'y' when near that axis line, else 'free' (both). The
   *  bone's axes are compared in screen space (that is where the press and the sphere widget live). */
  pickShearMode(pose, b, press) {
    if (b == null || b >= pose.world.length) return 'free';
    const W = pose.world[b];
    const o = this.toScreen(W.apply([0, 0]));
    const len = this.app.doc.bones[b].length || 10;
    const dirOf = (v) => { const p = this.toScreen(W.apply(v)); return Math.atan2(p[1] - o[1], p[0] - o[0]); };
    const pAng = (Math.atan2(press[1] - o[1], press[0] - o[0]) * 180) / Math.PI;
    // Gap to a line is the smaller of the gaps to its two rays (an axis line runs both ways).
    const gapTo = (ang) => {
      const d = (ang * 180) / Math.PI;
      return Math.min(Math.abs(wrapDegrees(pAng - d)), Math.abs(wrapDegrees(pAng - d - 180)));
    };
    const gx = gapTo(dirOf([len, 0]));
    const gy = gapTo(dirOf([0, len]));
    const TOL = 22;
    if (gx <= TOL && gx <= gy) return 'x';
    if (gy <= TOL) return 'y';
    return 'free';
  }

  /** Snapshots a transform drag so real-time guides can show where each bone's tip started. */
  makeGuideSnapshot(drag) {
    const app = this.app;
    const type =
      drag.kind === 'bones'
        ? ['rotate', 'translate', 'scale', 'shear'].includes(app.tool)
          ? app.tool
          : null
        : drag.kind === 'poseAim'
          ? 'rotate'
          : drag.kind === 'poseTranslate'
            ? 'translate'
            : null;
    if (!type) return null;
    const pose = app.pose();
    const list = drag.kind === 'bones' ? app.selectedBones() : [drag.index];
    const bones = list
      .filter((b) => b != null && b < app.doc.bones.length)
      .map((b) => {
        const len = app.doc.bones[b].length;
        const W = pose.world[b];
        // y0w and the start shear values let the shear guide show where each axis began.
        return {
          bone: b,
          len,
          o0w: W.apply([0, 0]),
          t0w: W.apply([len, 0]),
          y0w: W.apply([0, len || 1]),
          sx0: pose.local[b].shear_x ?? 0,
          sy0: pose.local[b].shear_y ?? 0,
        };
      });
    return bones.length ? { type, mode: drag.shearMode ?? null, bones } : null;
  }

  /** Real-time guides: while a bone is transformed, trace where its tip was and where it is now. */
  drawGuides(pose) {
    const app = this.app;
    if (!app.guides.enabled) return;
    const snap = this.guideSnapshot;
    if (snap) {
      const cfg = app.guides.realtime[snap.type];
      if (!cfg?.enabled) return;
      const color = rgbCss(cfg.color);
      for (const s of snap.bones) {
        if (s.bone >= app.doc.bones.length) continue;
        if (snap.type === 'shear') {
          this.drawShearSphere(pose, s.bone, color, { active: true, mode: snap.mode, snap: s });
          continue;
        }
        const o0 = this.toScreen(s.o0w);
        const t0 = this.toScreen(s.t0w);
        const o1 = this.toScreen(pose.world[s.bone].apply([0, 0]));
        const t1 = this.toScreen(pose.world[s.bone].apply([s.len, 0]));
        this.guideShape(snap.type, o0, t0, o1, t1, color);
      }
      return;
    }
    // Not dragging: show the shear sphere on the selected bone so the three drag regions (X-axis
    // line, Y-axis line, free interior) can be aimed before the press.
    const shearCfg = app.guides.realtime.shear;
    if (app.tool === 'shear' && shearCfg?.enabled && !this.meshTool.active && !this.shapeTool.active) {
      const b = selBone(app.sel);
      if (b != null && b < app.doc.bones.length) this.drawShearSphere(pose, b, rgbCss(shearCfg.color), { active: false });
    }
  }

  /** Shear widget: a sphere around the anchor whose two great circles are the X- and Y-axis shear
   *  lines, with each axis's current tilt shown in degrees (counting whole turns and sign). While
   *  dragging it also ghosts where each axis started and arcs the sweep. */
  drawShearSphere(pose, b, color, opts = {}) {
    const ctx = this.ctx;
    if (b >= pose.world.length) return;
    const W = pose.world[b];
    const len = this.app.doc.bones[b].length || 1;
    const o = this.toScreen(W.apply([0, 0]));
    const tip = this.toScreen(W.apply([len, 0]));
    const R = Math.max(44, Math.min(120, Math.hypot(tip[0] - o[0], tip[1] - o[1]) || 44));
    const dirOf = (v) => { const p = this.toScreen(W.apply(v)); return Math.atan2(p[1] - o[1], p[0] - o[0]); };
    const curX = dirOf([len, 0]);
    const curY = dirOf([0, len]);
    const sx = pose.local[b].shear_x ?? 0;
    const sy = pose.local[b].shear_y ?? 0;
    const ghost = rgba(color, 0.3);
    const dim = rgba(color, 0.55);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.font = '11px system-ui, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    // Sphere silhouette.
    ctx.strokeStyle = ghost;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(o[0], o[1], R, 0, Math.PI * 2);
    ctx.stroke();
    // Great circles (foreshortened ellipses) along each axis = the clickable X / Y shear lines.
    const greatCircle = (rot, on) => {
      ctx.strokeStyle = on ? color : ghost;
      ctx.lineWidth = on ? 1.5 : 1;
      ctx.beginPath();
      ctx.ellipse(o[0], o[1], R, R * 0.3, rot, 0, Math.PI * 2);
      ctx.stroke();
    };
    greatCircle(curX, opts.mode === 'x');
    greatCircle(curY, opts.mode === 'y');
    // Ghost the start axes and arc the sweep while dragging.
    if (opts.active && opts.snap) {
      const o0 = this.toScreen(opts.snap.o0w);
      const startX = Math.atan2(this.toScreen(opts.snap.t0w)[1] - o0[1], this.toScreen(opts.snap.t0w)[0] - o0[0]);
      const startY = Math.atan2(this.toScreen(opts.snap.y0w)[1] - o0[1], this.toScreen(opts.snap.y0w)[0] - o0[0]);
      this.line(o, [o[0] + Math.cos(startX) * R, o[1] + Math.sin(startX) * R], ghost, 1);
      this.line(o, [o[0] + Math.cos(startY) * R, o[1] + Math.sin(startY) * R], ghost, 1);
      this.drawShearSweep(o, R * 0.82, startX, curX, sx - opts.snap.sx0, dim);
      this.drawShearSweep(o, R * 0.92, startY, curY, sy - opts.snap.sy0, dim);
    }
    // Current axes with their degree readout. In a locked mode only that axis is emphasised.
    const spoke = (ang, label, strong) => {
      const e = [o[0] + Math.cos(ang) * R, o[1] + Math.sin(ang) * R];
      this.line(o, e, strong ? color : dim, strong ? 2 : 1.25);
      this.dot(e, strong ? color : dim);
      ctx.fillStyle = color;
      ctx.textAlign = Math.cos(ang) < -0.3 ? 'right' : Math.cos(ang) > 0.3 ? 'left' : 'center';
      ctx.fillText(label, o[0] + Math.cos(ang) * (R + 15), o[1] + Math.sin(ang) * (R + 15));
    };
    spoke(curX, `X ${shearReadout(sx)}`, opts.mode !== 'y');
    spoke(curY, `Y ${shearReadout(sy)}`, opts.mode !== 'x');
    ctx.restore();
  }

  /** The shear sweep arc, from the start axis angle to the current one. It follows the real swept
   *  direction (`deltaDeg` = signed shear change), so it keeps filling past 180° and restarts after a
   *  whole turn instead of flipping to the short side. Whole turns show in the spoke's degree label. */
  drawShearSweep(c, r, startAngle, curAngle, deltaDeg, color) {
    const m = Math.abs(deltaDeg) % 360;
    if (m < 0.5) return;
    let short = curAngle - startAngle;
    while (short > Math.PI) short -= 2 * Math.PI;
    while (short < -Math.PI) short += 2 * Math.PI;
    // Short way while under half a turn; past that, the long way keeps the same rotational sense.
    const anticlockwise = m > 180 ? short >= 0 : short < 0;
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(c[0], c[1], r, startAngle, curAngle, anticlockwise);
    ctx.stroke();
  }

  /** Draws one real-time guide: a thin arc for rotate, a gentle curve for the other transforms. */
  guideShape(type, o0, t0, o1, t1, color) {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = 'round';
    const ghost = rgba(color, 0.35);
    if (type === 'rotate') {
      const r = Math.hypot(t1[0] - o1[0], t1[1] - o1[1]);
      if (r > 2) {
        const a0 = Math.atan2(t0[1] - o1[1], t0[0] - o1[0]);
        const a1 = Math.atan2(t1[1] - o1[1], t1[0] - o1[0]);
        let d = a1 - a0;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(o1[0], o1[1], r, a0, a0 + d, d < 0);
        ctx.stroke();
      }
      this.line(o1, t0, ghost, 1.25);
      this.line(o1, t1, color, 1.25);
    } else if (type === 'translate') {
      // Translate moves base and tip by the same vector: two straight travel guides, one from the
      // anchor base and one from the opposite tip, with the start pose ghosted behind them.
      this.line(o0, t0, ghost, 1.25);
      this.line(o0, o1, color, 1.25);
      this.line(t0, t1, color, 1.25);
      this.dot(o1, color);
    } else {
      this.line(o0, t0, ghost, 1.25);
      this.guideCurve(t0, t1, color);
    }
    this.dot(t1, color);
    ctx.restore();
  }

  /** A gentle bowed curve from `a` to `b` (real-time guide for translate / scale / shear). */
  guideCurve(a, b, color) {
    const ctx = this.ctx;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const bow = Math.min(18, len * 0.2);
    const cx = (a[0] + b[0]) / 2 - (dy / len) * bow;
    const cy = (a[1] + b[1]) / 2 + (dx / len) * bow;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.quadraticCurveTo(cx, cy, b[0], b[1]);
    ctx.stroke();
  }

  dot(p, color) {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  /** Selects the bones whose origin or tip lies inside the screen rectangle. */
  boxSelect(a, b, add) {
    const app = this.app;
    const pose = app.pose();
    const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
    const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
    const inside = (p) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
    const hits = [];
    app.doc.bones.forEach((bone, i) => {
      if (isBoneHidden(app.doc, i) || isBoneLocked(app.doc, i) || !app.showBones || app.pickable?.bones === false) return;
      const o = this.toScreen(pose.world[i].apply([0, 0]));
      const t = this.toScreen(pose.world[i].apply([bone.length, 0]));
      if (inside(o) || inside(t)) hits.push(i);
    });
    const bones = new Set(add ? app.selectedBones() : []);
    for (const h of hits) bones.add(h);
    app.multi = bones;
    app.sel = bones.size ? { bone: hits[0] ?? [...bones][0] } : null;
    app.setStatus(bones.size ? (bones.size === 1 ? statusMessage('1 bone selected') : statusMessage('{count} bones selected', { count: bones.size })) : statusMessage('Nothing selected'));
  }

  /** Bones without a selected ancestor (their descendants move with them). */
  topLevel(bones) {
    const set = new Set(bones);
    const doc = this.app.doc;
    return bones.filter((b) => {
      for (let p = doc.bones[b].parent; p !== null; p = doc.bones[p].parent) if (set.has(p)) return false;
      return true;
    });
  }

  dragBone(pose, b, last, cur, tool) {
    const app = this.app;
    const local = { ...pose.local[b] };
    const parentIdx = app.doc.bones[b].parent;
    const parent = parentIdx === null ? new Affine() : pose.world[parentIdx];
    const origin = pose.world[b].apply([0, 0]);
    const sign = parent.determinant() < 0 ? -1 : 1;
    switch (tool) {
      case 'rotate': {
        const d = this.drag;
        if (d?.snapRotate) {
          // Shift: the turn since the drag began, in 15° steps, from where the bone started.
          d.rot0 ??= new Map();
          if (!d.rot0.has(b)) d.rot0.set(b, local.rotation - sign * angleBetween(origin, d.start, last));
          const total = sign * angleBetween(origin, d.start, cur);
          local.rotation = d.rot0.get(b) + Math.round(total / ROTATE_STEP) * ROTATE_STEP;
        } else {
          if (d?.rot0) d.rot0 = null; // Shift let go: free rotation from here
          local.rotation += sign * angleBetween(origin, last, cur);
        }
        break;
      }
      case 'translate': {
        const d = parent.inverse().applyVector([cur[0] - last[0], cur[1] - last[1]]);
        local.x += d[0];
        local.y += d[1];
        break;
      }
      case 'scale': {
        const r = distanceRatio(origin, last, cur);
        local.scale_x *= r;
        local.scale_y *= r;
        break;
      }
      case 'shear': {
        const d = sign * angleBetween(origin, last, cur);
        const mode = this.drag?.shearMode ?? 'y';
        if (mode === 'x') {
          local.shear_x = (local.shear_x ?? 0) + d;
        } else if (mode === 'y') {
          local.shear_y = (local.shear_y ?? 0) + d;
        } else {
          // Free: tilt whichever current axis the cursor is nearer, so one sweep can reach both.
          const xw = pose.world[b].applyVector([1, 0]);
          const yw = pose.world[b].applyVector([0, 1]);
          const curAng = Math.atan2(cur[1] - origin[1], cur[0] - origin[0]);
          const gap = (vec) => {
            let g = Math.abs(curAng - Math.atan2(vec[1], vec[0])) % (2 * Math.PI);
            return g > Math.PI ? 2 * Math.PI - g : g;
          };
          if (gap(xw) <= gap(yw)) local.shear_x = (local.shear_x ?? 0) + d;
          else local.shear_y = (local.shear_y ?? 0) + d;
        }
        break;
      }
      default:
        return;
    }
    edit.setBoneLocal(app, b, local);
  }

  /** Pose tool: rotates the bone so it points at the cursor. */
  aimBone(pose, b, cur) {
    const app = this.app;
    const w = pose.world[b];
    const origin = w.apply([0, 0]);
    const parentIdx = app.doc.bones[b].parent;
    const sign = parentIdx !== null && pose.world[parentIdx].determinant() < 0 ? -1 : 1;
    const desired = (Math.atan2(cur[1] - origin[1], cur[0] - origin[0]) * 180) / Math.PI;
    const local = { ...pose.local[b] };
    local.rotation += sign * wrapDegrees(desired - w.rotation());
    edit.setBoneLocal(app, b, local);
  }

  dragSlot(pose, s, last, cur) {
    const app = this.app;
    const att = pose.slotAttachment(app.doc, s);
    if (!att) return;
    if (!att.offset) {
      app.status = statusMessage('Only region images can be moved with the transform tools. Meshes follow their bones');
      return;
    }
    const boneWorld = pose.world[app.doc.slots[s].bone];
    const center = boneWorld.mul(toAffine(att.offset)).apply([0, 0]);
    switch (app.tool) {
      case 'rotate':
        att.offset.rotation += (boneWorld.determinant() < 0 ? -1 : 1) * angleBetween(center, last, cur);
        break;
      case 'translate': {
        const d = boneWorld.inverse().applyVector([cur[0] - last[0], cur[1] - last[1]]);
        att.offset.x += d[0];
        att.offset.y += d[1];
        break;
      }
      case 'scale': {
        const r = distanceRatio(center, last, cur);
        att.offset.scale_x *= r;
        att.offset.scale_y *= r;
        break;
      }
      default:
        break;
    }
    if (app.mode === Mode.Animate) {
      app.status = statusMessage('Image placement is part of the setup pose. Animate bones to move images over time');
    }
  }

  createBone(pose, parent, start, end) {
    const app = this.app;
    if (Math.hypot(end[0] - start[0], end[1] - start[1]) * app.view.zoom < 4) return;
    const inv = pose.world[parent].inverse();
    const p = inv.apply(start);
    const d = inv.applyVector([end[0] - start[0], end[1] - start[1]]);
    const name = app.doc.uniqueBoneName('bone');
    const setup = transform(p[0], p[1], (Math.atan2(d[1], d[0]) * 180) / Math.PI);
    const i = app.doc.addBone(makeBone(name, parent, setup, Math.hypot(d[0], d[1])));
    app.sel = { bone: i };
    app.setStatus(statusMessage('Created {name}: drag again to chain a child bone', { name }));
  }
}

const BLEND_OPS = { normal: 'source-over', additive: 'lighter', multiply: 'multiply', screen: 'screen' };

/** Screen distance of a point bone's rotate handle from its origin. */
const POINT_KNOB = 28;

/** A point bone: length 0, a pivot or anchor drawn as a point. */
function isPointBone(b) {
  return !(b.length > 0);
}

function pointInTriangle(p, a, b, c) {
  if (!a || !b || !c) return false;
  const sign = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
  const d1 = sign(p, a, b);
  const d2 = sign(p, b, c);
  const d3 = sign(p, c, a);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

function distToSegment(p, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1]];
  const lenSq = ab[0] * ab[0] + ab[1] * ab[1];
  const t = lenSq > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / lenSq)) : 0;
  return Math.hypot(p[0] - (a[0] + ab[0] * t), p[1] - (a[1] + ab[1] * t));
}

/** Convex hull of 2D points (Andrew's monotone chain), counter-clockwise. Used to outline a mesh
 *  attachment with a single tight loop for the draw-order glow. */
function convexHull(points) {
  if (points.length < 3) return points.slice();
  const pts = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (src) => {
    const h = [];
    for (const p of src) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(pts), ...half(pts.reverse())];
}

/** Formats a shear angle for the sphere readout: sign, whole-turn count (⟳×n) and the remainder. */
function shearReadout(v) {
  const sign = v < 0 ? '-' : '+';
  const a = Math.abs(v);
  const turns = Math.floor(a / 360);
  const rem = a - turns * 360;
  return turns >= 1 ? `${sign}⟳×${turns} ${rem.toFixed(0)}°` : `${sign}${a.toFixed(0)}°`;
}

function angleBetween(origin, a, b) {
  const a0 = Math.atan2(a[1] - origin[1], a[0] - origin[0]);
  const a1 = Math.atan2(b[1] - origin[1], b[0] - origin[0]);
  let d = ((a1 - a0) * 180) / Math.PI;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return d;
}

function distanceRatio(origin, a, b) {
  const da = Math.hypot(a[0] - origin[0], a[1] - origin[1]);
  const db = Math.hypot(b[0] - origin[0], b[1] - origin[1]);
  return da < 1 ? 1 : db / da;
}
