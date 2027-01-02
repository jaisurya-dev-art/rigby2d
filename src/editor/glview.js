// SPDX-License-Identifier: MIT OR Apache-2.0
// WebGL layer of the viewport: background, grid and attachments, drawn with the runtime's
// WebGL renderer. Bones, handles and other overlays stay on the 2D canvas above it.

import { PixelGrid } from '../webgl/pixelgrid.js';
import { FilmDrawer } from '../webgl/filmdraw.js';
import { ParticleField, hasFilmFx } from '../core/filmfx.js';
import { has } from './workspaces.js';
import { WebGLRenderer } from '../webgl/renderer.js';
import { actorSlots } from '../core/scene.js';
import { imageKey } from './actors.js';
import { canvasRgba } from './canvascolors.js';
import { viewSkip } from './visibility.js';
import { backgroundTiles, stageFor, stageShown } from './playstage.js';

const BACKGROUND = [38 / 255, 38 / 255, 38 / 255, 1];
const GRID = [48 / 255, 48 / 255, 48 / 255, 1];
const X_AXIS = [90 / 255, 60 / 255, 60 / 255, 1];
const Y_AXIS = [60 / 255, 90 / 255, 60 / 255, 1];
/** The art pixels' outlines, over the art when zoomed in on a pixel grid. */
const PIXEL_LINES = [1, 1, 1, 0.07];
/** Play mode's ground: the band under it and its line. */
const WHITE = [1, 1, 1, 1];
const GROUND_FILL = [0, 0, 0, 0.22];
const GROUND_LINE = [1, 1, 1, 0.38];
/** Screen pixels per art pixel from which the pixel outlines show. */
const PIXEL_LINES_FROM = 12;
const identity = (u, v, out) => ((out[0] = u), (out[1] = v), out);

export class GLView {
  /** Returns null when WebGL is unavailable (the viewport then draws with Canvas 2D). */
  static create(canvas) {
    try {
      const options = { alpha: false, premultipliedAlpha: true, antialias: true, preserveDrawingBuffer: false };
      const gl = canvas.getContext('webgl2', options) ?? canvas.getContext('webgl', options);
      return gl ? new GLView(canvas, gl) : null;
    } catch {
      return null;
    }
  }

  constructor(canvas, gl) {
    this.canvas = canvas;
    this.gl = gl;
    this.particles = new ParticleField();
    this.reset();
    // The system can take the GPU away (a driver reset, sleep, another app): the viewport draws with
    // Canvas 2D meanwhile, and everything on the GPU is made again when it comes back.
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => this.reset());
  }

  /** Makes everything that lives on the GPU, at the start and after a lost context. */
  reset() {
    this.renderer = new WebGLRenderer(this.gl);
    this.pixelGrid = new PixelGrid(this.renderer);
    /** Film effects preview (Film workspace, projects with film effects only). */
    this.film = null;
    /** Image name -> { canvas, entry }: textures follow the editor's image store. */
    this.textures = new Map();
    this.lost = false;
  }

  /**
   * Texture entry for an editor image, uploaded on first use and again when the image is replaced
   * or the project's texture filter changes (`linear` false = nearest, for pixel art).
   */
  lookup(images, name, linear = true) {
    const canvas = images.display?.(name) ?? images.get(name);
    if (!canvas || !canvas.width || !canvas.height) return null;
    const hit = this.textures.get(name);
    if (hit && hit.canvas === canvas && hit.linear === linear) return hit.entry;
    if (hit) this.renderer.deleteTexture(hit.entry.tex);
    const entry = { tex: this.renderer.createTexture(canvas, { linear }), trim: [0, 0, 1, 1], map: identity };
    this.textures.set(name, { canvas, linear, entry });
    return entry;
  }

  /** Drops textures of images no longer in the store. */
  prune(images) {
    for (const [name, hit] of this.textures) {
      if ((images.display?.(name) ?? images.get(name)) !== hit.canvas) {
        this.renderer.deleteTexture(hit.entry.tex);
        this.textures.delete(name);
      }
    }
  }

  /** Play mode's stage under the character: background layers (parallax), then the ground. */
  drawStage(app, r, { x0, x1, y0, y1, px, cameraX }) {
    const stage = stageFor(app.doc.playStage);
    for (const { image, x, y, w, h } of backgroundTiles(stage, app.images, { x0, x1, y0, y1, cameraX })) {
      const entry = this.lookup(app.images, image, true);
      if (!entry) continue;
      r.use(entry.tex, 'normal');
      if (!r.reserve(4, 6)) break;
      const base = r.vertexCount;
      r.vertex(x, y, 0, 1, WHITE, null);
      r.vertex(x + w, y, 1, 1, WHITE, null);
      r.vertex(x + w, y + h, 1, 0, WHITE, null);
      r.vertex(x, y + h, 0, 0, WHITE, null);
      r.index(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    if (stage.ground && y0 < 0) {
      r.use(r.white(), 'normal');
      if (r.reserve(4, 6)) {
        const base = r.vertexCount;
        const top = Math.min(0, y1);
        r.vertex(x0, y0, 0.5, 0.5, GROUND_FILL, null);
        r.vertex(x1, y0, 0.5, 0.5, GROUND_FILL, null);
        r.vertex(x1, top, 0.5, 0.5, GROUND_FILL, null);
        r.vertex(x0, top, 0.5, 0.5, GROUND_FILL, null);
        r.index(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      if (y1 > 0) r.line(x0, 0, x1, 0, px * 2, GROUND_LINE);
    }
  }

  /**
   * Draws a frame. `view` is the editor camera ({ zoom, panX, panY } in CSS pixels), `width` and
   * `height` the CSS size and `dpr` the device pixel ratio.
   */
  draw(app, pose, width, height, dpr) {
    if (this.lost) return false;
    const gl = this.gl;
    const w = Math.round(width * dpr);
    const h = Math.round(height * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) [this.canvas.width, this.canvas.height] = [w, h];
    gl.viewport(0, 0, w, h);
    const bg = canvasRgba('--canvas-bg', BACKGROUND);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const { zoom, panX, panY } = app.view;
    const r = this.renderer;
    const camera = { x: -panX / zoom, y: panY / zoom, zoom: zoom * dpr };
    r.begin(w, h, camera);

    const size = app.doc.pixelGrid;
    // Grid: the same spacing rules as the 2D overlay used. On a pixel grid its lines fall on art
    // pixel edges (a power-of-two count of art pixels apart), never between them.
    let step = 50;
    if (size > 0) {
      step = size;
      while (step * zoom < 24) step *= 2;
    } else {
      while (step * zoom < 24) step *= 2;
      while (step * zoom > 120) step /= 2;
    }
    const x0 = (-width / 2 - panX) / zoom;
    const x1 = (width / 2 - panX) / zoom;
    const y0 = (-height / 2 + panY) / zoom;
    const y1 = (height / 2 + panY) / zoom;
    const px = 1 / zoom;
    const grid = canvasRgba('--canvas-grid', GRID);
    for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) r.line(x, y0, x, y1, px, grid);
    for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) r.line(x0, y, x1, y, px, grid);
    // Play mode, and its open settings, draw the stage (backgrounds and the ground) instead of the axes.
    if (stageShown(app)) this.drawStage(app, r, { x0, x1, y0, y1, px, cameraX: -panX / zoom });
    else {
      r.line(x0, 0, x1, 0, px, X_AXIS);
      r.line(0, y0, 0, y1, px, Y_AXIS);
    }

    // A pixel grid samples the art sharp too: it is pixel art.
    const linear = app.doc.textureFilter !== 'nearest' && !(size > 0);
    const lookup = (name) => this.lookup(app.images, name, linear);
    const scene = () => {
      // Onion skinning: ghosts of nearby frames, faded (and optionally masked per bone) behind the pose.
      for (const g of app.onionDraws?.() ?? []) r.drawSkeleton(app.doc, g.pose, lookup, { tint: g.tint, skip: viewSkip(app, g.skip) });
      r.drawSkeleton(app.doc, pose, lookup, { between: sceneActors(app, pose, r, lookup), skip: viewSkip(app) });
    };
    r.end();
    let gridded = false;
    // Film effects preview: only in the Film workspace, for projects that have film effects, and
    // unless turned off (View menu). Everything else draws exactly as before.
    const film = has(app, 'filmFx') && app.filmPreview !== false && hasFilmFx(app.doc);
    if (size > 0 && !film) gridded = this.pixelGrid.draw(w, h, camera, size, scene);
    if (film) {
      r.begin(w, h, camera);
      for (const g of app.onionDraws?.() ?? []) r.drawSkeleton(app.doc, g.pose, lookup, { tint: g.tint, skip: viewSkip(app, g.skip) });
      r.end();
      const world = (name) => {
        const i = app.doc.bones.findIndex((b) => b.name === name);
        return i < 0 ? null : pose.world[i];
      };
      this.film ??= new FilmDrawer(r);
      this.film.draw({ doc: app.doc, pose, lookup, width: w, height: h, camera, target: null, between: sceneActors(app, pose, r, lookup), particles: this.particles.update(app.doc, app.time ?? 0, world) });
    } else if (!gridded) {
      r.begin(w, h, camera);
      scene();
      r.end();
    }
    // Zoomed in on a pixel grid: each art pixel's outline, to place pivots and judge silhouettes.
    if (gridded && camera.zoom * size >= PIXEL_LINES_FROM) {
      r.begin(w, h, camera);
      for (let x = Math.floor(x0 / size) * size; x <= x1; x += size) r.line(x, y0, x, y1, px, PIXEL_LINES);
      for (let y = Math.floor(y0 / size) * size; y <= y1; y += size) r.line(x0, y, x1, y, px, PIXEL_LINES);
      r.end();
    }
    this.stats = { drawCalls: r.drawCalls, pixelGrid: gridded, film };
    return true;
  }
}

/**
 * For scenes: a `between` callback for drawSkeleton that draws each actor at its stage slot, tinted
 * by the slot's color (null for projects without actors). Shared with the offline renderer.
 */
export function sceneActors(app, pose, r, lookup, posed = app.actorPoses(pose)) {
  if (!posed.size) return null;
  const bySlot = actorSlots(app.doc, app.doc.scene);
  return (i) => {
    const actor = bySlot.get(i);
    const e = actor && posed.get(actor.name);
    if (!e) return;
    const tint = pose.color[i];
    if (tint[3] <= 0) return;
    r.drawSkeleton(e.doc, e.pose, (name) => lookup(imageKey(actor.id, name)), { tint });
  };
}
