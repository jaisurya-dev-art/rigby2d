// SPDX-License-Identifier: MIT OR Apache-2.0
// Project files, art import (PSD / SVG / PNG) and game export (JSON + packed atlas).
// File access goes through a platform file system (see platform.js); PNG coding uses canvas.


import { parseAtlas, regionPlacement, textureFilterOf } from '../core/atlas.js';
import { moveImages } from './imagefolders.js';
import { readSkeletonBinary, writeSkeletonBinary } from '../core/binary.js';
import { isSkeletonJson, readSkeletonJson, writeSkeletonJson } from '../core/interop.js';

import { transform } from '../core/math.js';
import { writeSceneManifest } from '../core/scene.js';
import { Pose } from '../core/pose.js';
import { sequenceFrameName } from '../core/sequence.js';
import { Skeleton, makeAttachment, makeSlot, uniqueName } from '../core/model.js';
import { atlasFiles, atlasPage, atlasSets, atlasText, encodePage, imageHulls, meshUvBounds } from './atlaspack.js';
import { imageMeshTriangles, maskMeshImage, overlappingAtlasRegions } from './atlasmask.js';
import { crc32, unzip, zip } from './zip.js';
import { dragonBonesToSkeleton, isDragonBones, isDragonBonesAtlas } from './dragonbones.js';
import { alphaBounds, backToFront, fileName, isLayerSet, layerCenter, layerName, pixelArtScale } from './pngset.js';
import { addToGroup, groupOf, uniqueGroupName } from './slotgroups.js';
import { stageImages } from './playstage.js';
import { bakeClipped, bakesExactly, clipBases } from './psdparts.js';
import { traceMask } from './slotops.js';
import { SOUND_FOLDER, withSoundEvents } from './soundevents.js';

const IMAGE_DIR = 'images';

// ---- paths ------------------------------------------------------------------------------------

const SEP = /[\\/]/;

export function dirname(path) {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i < 0 ? '.' : path.slice(0, i) || path.slice(0, 1);
}

export function basename(path) {
  return path.split(SEP).pop();
}

export function stem(path) {
  const base = basename(path);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

export function withExtension(path, ext) {
  const dir = dirname(path);
  const name = `${stem(path)}.${ext}`;
  return dir === '.' && !SEP.test(path) ? name : joinPath(dir, name);
}

export function joinPath(dir, rel) {
  const sep = dir.includes('\\') ? '\\' : '/';
  const parts = rel.split(SEP).filter(Boolean);
  return [dir.replace(/[\\/]+$/, ''), ...parts].join(sep);
}

// ---- PNG coding -------------------------------------------------------------------------------

export async function decodeImage(bytes) {
  const bitmap = await createImageBitmap(new Blob([bytes]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

export async function encodePng(canvas) {
  const blob = await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'),
  );
  return new Uint8Array(await blob.arrayBuffer());
}

async function loadImage(fs, path) {
  return decodeImage(await fs.readFile(path));
}

// ---- projects ---------------------------------------------------------------------------------

/** Work-file extension (like .blend): the editor's own single-file format. */
export const WORKFILE_EXT = 'rigby';

/**
 * Opens a `.rigby` work file, or imports a skeleton (.json or binary .skel, with its .atlas or loose
 * images from the skeleton's images folder). Returns { doc, warnings, imported }.
 */
/**
 * Whether a picked file is a project to open, and how good a pick it is: `rank` 0 (a work file),
 * 1 (binary skeleton), 2 (DragonBones skeleton), 3 (skeleton JSON), 4 (a work file backup). Null for
 * the files that come with a project (images, atlases, a DragonBones texture atlas, other JSON).
 * `text` is the file's text, needed for .json only.
 */
export function projectKind(name, text = null) {
  if (/\.rigby$/i.test(name)) return { rank: 0, kind: 'Rigby2D work file' };
  if (/\.skel$/i.test(name)) return { rank: 1, kind: 'binary skeleton' };
  if (/\.rigby\d$/i.test(name)) return { rank: 4, kind: 'Rigby2D backup' };
  if (!/\.json$/i.test(name) || text === null) return null;
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (isDragonBones(obj)) return { rank: 2, kind: 'DragonBones skeleton' };
  if (isSkeletonJson(obj)) return { rank: 3, kind: 'skeleton JSON' };
  return null;
}

/** Whether JSON text is a DragonBones texture atlas (the _tex.json that comes with a _ske.json). */
export function isDragonBonesAtlasText(text) {
  try {
    return isDragonBonesAtlas(JSON.parse(text));
  } catch {
    return false;
  }
}

/**
 * The files an opened project still needs, from its import warnings: image and atlas page names,
 * and whether the DragonBones texture atlas was missing.
 */
export function missingFiles(warnings) {
  const images = [];
  const pages = [];
  let dragonBonesAtlas = false;
  for (const w of warnings) {
    const image = /^image '(.+)' (?:not found|is missing)$/.exec(w);
    const page = /^atlas page (\S+):/.exec(w);
    if (image) images.push(image[1]);
    else if (page) pages.push(page[1]);
    else if (/no DragonBones texture atlas/.test(w)) dragonBonesAtlas = true;
  }
  // A missing atlas page holds the images: ask for the page, not each image in it.
  return { names: pages.length ? pages : images, dragonBonesAtlas };
}

export async function openProject(path, fs, images) {
  // Numbered backups (walk.rigby1, see recovery.js) are work files too.
  if (/\.rigby\d?$/i.test(path)) return { ...(await openWorkfile(path, fs, images)), imported: false };
  if (path.toLowerCase().endsWith('.skel')) {
    const obj = readSkeletonBinary(await fs.readFile(path));
    return { ...(await openSkeletonJson(path, fs, obj, images)), imported: true };
  }
  const json = await fs.readText(path).catch((e) => {
    throw new Error(`reading ${path}: ${e}`);
  });
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new Error(`invalid JSON: ${e.message}`);
  }
  if (isDragonBones(parsed)) return { ...(await openDragonBones(path, fs, parsed, images)), imported: true };
  if (isDragonBonesAtlas(parsed)) throw new Error('this is a DragonBones texture atlas: open the skeleton (_ske.json) next to it');
  if (!isSkeletonJson(parsed)) throw new Error('not a skeleton JSON file');
  return { ...(await openSkeletonJson(path, fs, parsed, images)), imported: true };
}

/**
 * `.rigby` work file: a ZIP holding `project.json` (the complete editor document) and every image
 * as `images/<name>.png`. It keeps everything, including data the export formats cannot hold.
 */
/** `extra`: more files to store, [{ path, bytes }] (sounds as audio/<name>); `backups`: see platform.js writeFileSafe. */
export async function saveWorkfile(path, fs, doc, images, extra = [], { backups = 0 } = {}) {
  const enc = new TextEncoder();
  const entries = [{ path: 'project.json', bytes: enc.encode(doc.toJson()) }, ...extra];
  const warnings = [];
  // Play mode's stage backgrounds are kept too (never exported: usedImages leaves them out).
  for (const name of new Set([...usedImages(doc), ...doc.images.map((i) => i.name), ...stageImages(doc.playStage)])) {
    const canvas = images.get(name);
    if (canvas) entries.push({ path: `images/${name}.png`, bytes: await encodePng(canvas) });
    else warnings.push(`image '${name}' is missing`);
  }
  // A file system that can replace files safely (the desktop's) keeps `backups` previous versions.
  const bytes = zip(entries);
  await (fs.writeFileSafe ? fs.writeFileSafe(path, bytes, { backups }) : fs.writeFile(path, bytes)).catch((e) => {
    throw new Error(`writing ${path}: ${e}`);
  });
  return { warnings };
}

async function openWorkfile(path, fs, images) {
  const files = unzip(await fs.readFile(path));
  const project = files.get('project.json');
  if (!project) throw new Error('not a Rigby2D work file (project.json missing)');
  const doc = Skeleton.fromJson(new TextDecoder().decode(project));
  const warnings = [];
  const loaded = new Map();
  for (const [entry, bytes] of files) {
    if (!entry.startsWith('images/') || !entry.endsWith('.png')) continue;
    try {
      loaded.set(entry.slice('images/'.length, -'.png'.length), await decodeImage(bytes));
    } catch (e) {
      warnings.push(`${entry}: ${e}`);
    }
  }
  images.clear();
  const revs = new Map(doc.images.map((i) => [i.name, i.rev ?? 0]));
  for (const [name, canvas] of loaded) images.insert(name, canvas, revs.get(name) ?? 0);
  for (const name of usedImages(doc)) if (!loaded.has(name)) warnings.push(`image '${name}' is missing`);
  const audio = new Map([...files].filter(([k]) => k.startsWith('audio/')).map(([k, bytes]) => [k.slice('audio/'.length), bytes]));
  // A scene's actors: the characters' own work files, stored under actors/<id>/ (see actors.js).
  const actorFiles = new Map([...files].filter(([k]) => k.startsWith('actors/')));
  return { doc, warnings, audio, actorFiles };
}

/** Every image referenced by an attachment in any skin. */
export function usedImages(doc) {
  const names = new Set();
  const visit = (a) => attachmentImages(a).forEach((n) => names.add(n));
  for (const s of doc.slots) s.attachments.forEach(visit);
  for (const skin of doc.skins) for (const e of skin.slots) e.attachments.forEach(visit);
  return [...names].sort();
}

/** The image names an attachment draws (every frame of a sequence). */
function attachmentImages(a) {
  if (!(a.type === 'region' || a.type === 'mesh' || a.type === 'linkedmesh' || a.type === undefined)) return [];
  if (!a.sequence) return [a.image];
  return Array.from({ length: a.sequence.count ?? 1 }, (_, i) => sequenceFrameName(a, i));
}

/** The slots (indices, draw order) with a part showing image `name`, in the setup or in a skin. */
export function slotsUsingImage(doc, name) {
  const uses = (list) => list.some((a) => attachmentImages(a).includes(name));
  return doc.slots.map((s, k) => k).filter((k) => uses(doc.slots[k].attachments) || doc.skins.some((skin) => skin.slots.some((e) => e.slot === k && uses(e.attachments))));
}

/** Converts premultiplied-alpha pixels to straight alpha in place. */
/**
 * True when RGBA pixels look premultiplied: no colour brighter than its alpha in any partly
 * transparent pixel. Straight-alpha art breaks this along nearly every soft edge. Used for atlases in
 * the older format, which has no `pma:` line to say so (#51).
 */
export function looksPremultiplied(data) {
  let soft = 0;
  let brighter = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0 || a === 255) continue;
    soft++;
    if (Math.max(data[i], data[i + 1], data[i + 2]) > a + 1) brighter++;
  }
  return soft >= 64 && brighter <= soft * 0.001;
}

function unpremultiply(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a > 0 && a < 255) {
      d[i] = Math.min(255, (d[i] * 255) / a);
      d[i + 1] = Math.min(255, (d[i + 1] * 255) / a);
      d[i + 2] = Math.min(255, (d[i + 2] * 255) / a);
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Cuts a region out of an atlas page into an upright canvas of the region's original size. */
function extractRegion(page, region) {
  const p = regionPlacement(region);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, p.originalWidth);
  canvas.height = Math.max(1, p.originalHeight);
  const ctx = canvas.getContext('2d');
  ctx.translate(p.dst.x + p.dst.width / 2, p.dst.y + p.dst.height / 2);
  // Stored rotated counter-clockwise: rotate back clockwise (positive angles in canvas space).
  ctx.rotate((p.rotate * Math.PI) / 180);
  ctx.drawImage(page, p.src.x, p.src.y, p.src.width, p.src.height, -p.src.width / 2, -p.src.height / 2, p.src.width, p.src.height);
  return canvas;
}

async function tryReadText(fs, path) {
  try {
    return await fs.readText(path);
  } catch {
    return null;
  }
}

/**
 * Finds the texture atlas for a skeleton: one with the same name, otherwise the `.atlas` file in
 * the same folder whose regions cover the most of the skeleton's images. Returns its text or null.
 */
async function findAtlas(path, fs, doc) {
  const same = (await tryReadText(fs, withExtension(path, 'atlas'))) ?? (await tryReadText(fs, `${withExtension(path, 'atlas')}.txt`));
  if (same !== null) return same;
  const dir = dirname(path);
  const names = ((await fs.list?.(dir)) ?? []).filter((n) => /.atlas(.txt)?$/i.test(n)).sort();
  const wanted = new Set(usedImages(doc));
  let best = null;
  let bestScore = 0;
  for (const name of names) {
    const text = await tryReadText(fs, joinPath(dir, name));
    if (text === null) continue;
    let score = 0;
    for (const page of parseAtlas(text).pages) for (const r of page.regions) if (wanted.has(r.name)) score++;
    // Prefer straight-alpha atlases over premultiplied ones when both cover the same images.
    if (score > bestScore || (score === bestScore && best?.pma && !/pma/i.test(name))) {
      best = { text, pma: /pma/i.test(name) };
      bestScore = score;
    }
  }
  return best ? best.text : null;
}

/** Opens skeleton JSON: reads the JSON, then images from a sibling atlas or the images folder. */
/**
 * A DragonBones project: `<name>_ske.json` with `<name>_tex.json` and its image next to it. It is
 * converted to skeleton JSON and an atlas (dragonbones.js), then imported like any skeleton.
 */
async function openDragonBones(path, fs, ske, images) {
  const dir = dirname(path);
  const candidates = [path.replace(/_ske\.json$/i, '_tex.json'), joinPath(dir, `${ske.name ?? stem(path)}_tex.json`)];
  for (const name of (await fs.list?.(dir)) ?? []) if (/_tex\.json$/i.test(name)) candidates.push(joinPath(dir, name));
  let tex = null;
  for (const c of candidates) {
    const text = await tryReadText(fs, c);
    if (text === null) continue;
    try {
      const parsed = JSON.parse(text);
      if (isDragonBonesAtlas(parsed)) {
        tex = parsed;
        break;
      }
    } catch {
      // not the atlas
    }
  }
  const { json, atlas, warnings } = dragonBonesToSkeleton(ske, tex);
  if (!tex) warnings.push('no DragonBones texture atlas (_tex.json) found next to the skeleton: images are looked up by name instead');
  // The converted atlas stands in for an .atlas file next to the skeleton.
  const atlasPath = withExtension(path, 'atlas');
  const overlay = { ...fs, readText: (p) => (atlas !== null && p === atlasPath ? Promise.resolve(atlas) : fs.readText(p)) };
  const opened = await openSkeletonJson(path, overlay, json, images);
  opened.doc.name = stem(path).replace(/_ske$/i, '');
  return { doc: opened.doc, warnings: [...warnings, ...opened.warnings] };
}

async function openSkeletonJson(path, fs, obj, images) {
  const { skeleton: doc, warnings } = readSkeletonJson(obj, stem(path));
  const dir = dirname(path);
  const loaded = new Map();
  const atlasText = await findAtlas(path, fs, doc);
  if (atlasText !== null) {
    const { pages } = parseAtlas(atlasText);
    const meshes = imageMeshTriangles(doc);
    // The older atlas format (`xy:` per region) has no `pma:` line: tell from the pixels.
    const legacy = /^\s+xy:/m.test(atlasText);
    // A pixel-art (Nearest) atlas stays sharp in the editor and is exported as Nearest again.
    doc.textureFilter = textureFilterOf(pages);
    for (const page of pages) {
      let sheet;
      try {
        sheet = await loadImage(fs, joinPath(dir, page.name));
      } catch (e) {
        warnings.push(`atlas page ${page.name}: ${e}`);
        continue;
      }
      let pma = page.pma;
      if (!pma && legacy) {
        const ctx = sheet.getContext('2d', { willReadFrequently: true });
        pma = looksPremultiplied(ctx.getImageData(0, 0, sheet.width, sheet.height).data);
        if (pma) warnings.push(`atlas page ${page.name}: premultiplied alpha detected (the atlas does not say), edges restored`);
      }
      if (pma) unpremultiply(sheet);
      const overlapping = overlappingAtlasRegions(page);
      for (const r of page.regions) {
        const name = r.index >= 0 ? `${r.name}${r.index}` : r.name;
        const canvas = extractRegion(sheet, r);
        const triangles = overlapping.has(r) ? meshes.get(name) : null;
        if (triangles) {
          const ctx = canvas.getContext('2d');
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
          maskMeshImage(pixels.data, canvas.width, canvas.height, triangles);
          ctx.putImageData(pixels, 0, 0);
        }
        loaded.set(name, canvas);
      }
    }
  }
  const folder = joinPath(dir, (obj.skeleton.images ?? '').trim() || 'images');
  for (const name of usedImages(doc)) {
    if (loaded.has(name)) continue;
    let found = false;
    for (const base of [folder, dir]) {
      for (const ext of ['png', 'jpg', 'jpeg']) {
        try {
          loaded.set(name, await loadImage(fs, joinPath(base, `${name}.${ext}`)));
          found = true;
          break;
        } catch {
          // try the next location
        }
      }
      if (found) break;
    }
    if (!found) warnings.push(`image '${name}' not found`);
  }
  images.clear();
  doc.images = [];
  for (const [name, canvas] of loaded) {
    images.insert(name, canvas);
    doc.images.push({ name, path: null, width: canvas.width, height: canvas.height });
  }
  return { doc, warnings };
}

/** The images used by `doc` as RGBA, with their mesh outline when only meshes draw them. */
function atlasImages(doc, images) {
  const hulls = imageHulls(doc);
  const boxes = meshUvBounds(doc);
  return usedImages(doc).map((name) => {
    const canvas = images.get(name);
    if (!canvas) throw new Error(`image '${name}' is missing`);
    return { name, ...rgbaOf(canvas), hull: hulls.get(name) ?? null, uvBox: boxes.get(name) ?? null };
  });
}

/**
 * RGBA pixels as PNG bytes, exactly as given (premultiplied pages must not pass through a canvas,
 * which would round them). Falls back to a canvas where CompressionStream is missing.
 */
async function encodeRgbaPng({ width, height, data }) {
  if (typeof CompressionStream === 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, width * height * 4), width, height), 0, 0);
    return encodePng(canvas);
  }
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const deflated = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const chunk = (kind, body) => {
    const out = new Uint8Array(12 + body.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, body.length);
    out.set(new TextEncoder().encode(kind), 4);
    out.set(body, 8);
    v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
    return out;
  };
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflated), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, (o += p.length) - p.length);
  return out;
}

/** The PNG file of atlas page `i` (0-based) for an export at `path`: `<name>.png`, then `<name>_2.png`, ... */
export function atlasPagePath(path, i) {
  return atlasFiles(path.replace(/\.[^./\\]*$/, ''), '', i + 1, { outputFormat: 'png' }).pages[i];
}

/**
 * Audio tracks as sound events (soundevents.js): writes the sounds to `audio/` next to `path` and
 * returns the document to export, with the events added. `sounds` maps sound names to file bytes;
 * without it, or without audio tracks, the document is exported as it is.
 */
async function writeSounds(path, fs, doc, sounds) {
  if (!sounds?.size || !doc.audio?.length) return { doc, warnings: [] };
  const result = withSoundEvents(doc, sounds);
  if (!result.sounds.length) return result;
  const folder = joinPath(dirname(path), SOUND_FOLDER);
  await fs.mkdir?.(folder);
  for (const name of result.sounds) await fs.writeFile(joinPath(folder, name), sounds.get(name));
  return result;
}

/**
 * Exports skeleton JSON: `<name>.json` (version "3.8" or "4.2"), `<name>.atlas` and
 * `<name>.png`. Returns { atlasPath, warnings }.
 */
export async function exportSkeletonJson(path, fs, doc, images, version, sounds = null) {
  const withSounds = await writeSounds(path, fs, doc, sounds);
  doc = withSounds.doc;
  const { json, warnings } = writeSkeletonJson(doc, { version });
  warnings.unshift(...withSounds.warnings);
  const atlasPath = await writePackedAtlas(path, fs, doc, images, doc.atlasPacking, version);
  await fs.writeText(path, JSON.stringify(json, null, 2));
  return { atlasPath, warnings };
}

/** Exports a binary skeleton: `<name>.skel` (format 4.3), `<name>.atlas` and `<name>.png`. */
export async function exportSkeletonBinary(path, fs, doc, images, sounds = null) {
  const withSounds = await writeSounds(path, fs, doc, sounds);
  doc = withSounds.doc;
  const { json, warnings } = writeSkeletonJson(doc, { version: '4.3', binary: true });
  warnings.unshift(...withSounds.warnings);
  const bytes = writeSkeletonBinary(json);
  const atlasPath = await writePackedAtlas(path, fs, doc, images);
  await fs.writeFile(path, bytes);
  return { atlasPath, warnings };
}

/**
 * Exports a scene for runtimes: `<name>.scene.json` (the manifest, see core/scene.js), the stage as
 * `<name>.json` and each character as `<name>.<actor id>.json`, every skeleton (format 4.3) with its
 * own `.atlas` and `.png`. `actorDocs` lists { id, doc, images } for the characters the scene uses.
 * Returns { files, warnings }.
 */
export async function exportScene(path, fs, doc, images, actorDocs) {
  const base = path.replace(/(\.scene)?\.json$/i, '');
  const files = [];
  const warnings = [];
  const write = async (file, sk, imgs, label) => {
    const { json, warnings: w } = writeSkeletonJson(sk, { version: '4.3' });
    warnings.push(...w.map((x) => `${label}: ${x}`));
    if (usedImages(sk).length) files.push(await writePackedAtlas(file, fs, sk, imgs, doc.atlasPacking));
    await fs.writeText(file, JSON.stringify(json, null, 2));
    files.push(file);
  };
  await write(`${base}.json`, doc, images, 'stage');
  const actorFiles = new Map();
  for (const { id, doc: actorDoc, images: actorImages } of actorDocs) {
    if (actorFiles.has(id)) continue;
    actorFiles.set(id, `${basename(base)}.${id}.json`);
    await write(`${base}.${id}.json`, actorDoc, actorImages, id);
  }
  const missing = (doc.scene?.actors ?? []).filter((a) => !actorFiles.has(a.id));
  if (missing.length) warnings.push(`no character loaded for ${missing.map((a) => a.name).join(', ')}`);
  const manifest = writeSceneManifest(doc.scene, basename(`${base}.json`), actorFiles);
  await fs.writeText(`${base}.scene.json`, JSON.stringify(manifest, null, 2));
  files.unshift(`${base}.scene.json`);
  return { files, warnings };
}

/**
 * Packs the used images into `<name>.png` (and `<name>_2.png`, ... when they need more than one
 * page) with the packing `options` (the project's, by default) and writes `<name>.atlas` listing
 * every page, plus `<name>@0.5x.atlas` and its pages for each extra scale. `version` is the skeleton
 * format (3.8 gets the old atlas format unless the options say otherwise). Returns the atlas path.
 */
async function writePackedAtlas(path, fs, doc, images, options = doc.atlasPacking, version = '4.3') {
  const base = path.replace(/\.[^./\\]*$/, '');
  let main = null;
  for (const set of atlasSets(atlasImages(doc, images), options, { nearest: doc.textureFilter === 'nearest' })) {
    const files = atlasFiles(base, set.suffix, set.pages.length, options);
    const pages = [];
    for (const [i, page] of set.pages.entries()) {
      await fs.writeFile(files.pages[i], await encodePage(page, options, encodeRgbaPng));
      pages.push(atlasPage(basename(files.pages[i]), page, options, doc.textureFilter));
    }
    await fs.writeText(files.atlas, atlasText(pages, options, version));
    main ??= files.atlas;
  }
  return main;
}

// ---- import -----------------------------------------------------------------------------------

/**
 * Names of images something in the project still needs: the project's image list, attachments in
 * any skin, film particle emitters and Play mode backgrounds.
 */
function takenImageNames(doc) {
  return new Set([...doc.images.map((i) => i.name), ...usedImages(doc), ...(doc.film?.emitters ?? []).map((e) => e.image).filter(Boolean), ...stageImages(doc.playStage)]);
}

export function uniqueImageName(doc, base) {
  base = base.trim() || 'image';
  const taken = takenImageNames(doc);
  return uniqueName(base, (n) => taken.has(n));
}

/**
 * Adds `canvas` to the project as image `name`. A name a deleted part used before keeps its old
 * pixels as an earlier revision, so undoing back to that part shows them again.
 */
export function addImage(doc, images, name, canvas, source = null) {
  const rev = images.nextRev(name);
  images.insert(name, canvas, rev);
  doc.images.push({ name, path: null, width: canvas.width, height: canvas.height, ...(rev ? { rev } : {}), ...(source ? { source } : {}) });
}

/**
 * After parts were deleted: removes from the project's image list the images in `before` (the
 * names usedImages gave before the delete) that nothing uses any more, so importing the art again
 * gets the same names. Images that no part ever used stay. Returns the names removed.
 */
export function dropUnusedImages(doc, before) {
  const now = imagesInUse(doc);
  const gone = new Set(before.filter((n) => !now.has(n)));
  if (!gone.size) return [];
  const removed = doc.images.filter((i) => gone.has(i.name)).map((i) => i.name);
  doc.images = doc.images.filter((i) => !gone.has(i.name));
  return removed;
}

/** The names of the images a part, skin, film effect or Play mode background uses. */
export function imagesInUse(doc) {
  return new Set([...usedImages(doc), ...(doc.film?.emitters ?? []).map((e) => e.image).filter(Boolean), ...stageImages(doc.playStage)]);
}

/**
 * Deletes images by name. Images still in use stay, so no part loses its picture.
 * Returns { removed, kept } (names).
 */
export function deleteImages(doc, names) {
  const used = imagesInUse(doc);
  const want = new Set(names);
  const removed = [];
  const kept = [];
  for (const i of doc.images) if (want.has(i.name)) (used.has(i.name) ? kept : removed).push(i.name);
  const gone = new Set(removed);
  doc.images = doc.images.filter((i) => !gone.has(i.name));
  return { removed, kept };
}

/** Removes the project's images that no part, skin, film effect or Play mode background uses. Returns their names. */
export function removeUnusedImages(doc) {
  return dropUnusedImages(doc, doc.images.map((i) => i.name));
}

/** Adds an image and a slot showing it on `bone`, placed at `world` position in the setup pose. */
function addImageSlot(doc, images, base, canvas, bone, world, visible, source = null, vector = null) {
  const name = uniqueImageName(doc, base);
  const { width: w, height: h } = canvas;
  addImage(doc, images, name, canvas, source);
  if (vector) doc.images.find((i) => i.name === name).vector = vector;
  const setup = new Pose(doc);
  const local = setup.world[bone].inverse().apply(world);
  const att = makeAttachment(name, name, transform(local[0], local[1], 0), w, h);
  const slot = makeSlot(doc.uniqueSlotName(name), bone, att);
  if (!visible) slot.attachment = null;
  doc.slots.push(slot);
}

/** A canvas' pixels as { width, height, data (RGBA) }. */
function rgbaOf(canvas) {
  const { width, height } = canvas;
  return { width, height, data: canvas.getContext('2d').getImageData(0, 0, width, height).data };
}

/**
 * After importing images into a project that had none: when they are pixel art (see
 * pixelArtScale), turns on the pixel grid at their scale, so they stay sharp. Returns the pixel
 * grid set, or 0 when nothing changed.
 */
export function applyPixelArt(doc, hadImages, scale) {
  if (hadImages || !scale || doc.pixelGrid > 0 || doc.textureFilter !== 'linear') return 0;
  doc.pixelGrid = scale;
  doc.textureFilter = 'nearest';
  return scale;
}

/**
 * Flattens PSD layer groups into pixel layers, bottom-most first, with what their groups add: hidden,
 * opacity, the innermost group's name, and a group's blend mode (pass through keeps the layer's own).
 * Layers clipped to the one below are listed in its `clipped` (to be baked into it), not on their own,
 * unless `keep(layer)` says to keep that one as a layer: then it is listed with `clipTo`, its base.
 */
function pixelLayers(children, parent = { hidden: false, opacity: 1, group: null, path: [], blend: null }, out = [], keep = () => false) {
  const list = children ?? [];
  const bases = clipBases(list.map((layer) => ({ layer, pixel: !layer.children && !!layer.canvas })));
  const entries = new Map();
  list.forEach((layer, i) => {
    const hidden = parent.hidden || !!layer.hidden;
    if (layer.children) {
      const own = layer.blendMode && layer.blendMode !== 'pass through' && layer.blendMode !== 'normal' ? layer.blendMode : null;
      const group = (layer.name ?? '').trim() || null;
      pixelLayers(layer.children, { hidden, opacity: parent.opacity * (layer.opacity ?? 1), group, path: group ? [...parent.path, group] : parent.path, blend: own ?? parent.blend }, out, keep);
    } else if (layer.canvas) {
      const base = entries.get(bases[i]);
      if (base && !keep(layer)) {
        if (!layer.hidden) base.clipped.push({ layer, opacity: parent.opacity });
        return;
      }
      const entry = { layer, hidden, opacity: parent.opacity, group: parent.group, groupPath: parent.path, groupBlend: parent.blend, clipped: [], clipTo: base ?? null };
      entries.set(i, entry);
      out.push(entry);
    }
  });
  return out;
}

/**
 * Where a PSD layer's pixels go, cropped to the canvas: { left, top, width, height } as drawn and
 * the crop { l, t, r, b } (empty when r <= l or b <= t).
 */
function layerBox(layer, cw, ch) {
  const placed = placedBox(layer);
  const left = placed ? placed.x : (layer.left ?? 0);
  const top = placed ? placed.y : (layer.top ?? 0);
  const width = placed ? placed.width : layer.canvas.width;
  const height = placed ? placed.height : layer.canvas.height;
  const l = Math.max(0, Math.floor(left));
  const t = Math.max(0, Math.floor(top));
  const r = Math.max(0, Math.min(cw, Math.ceil(placed ? left + width : (layer.right ?? left + width))));
  const b = Math.max(0, Math.min(ch, Math.ceil(placed ? top + height : (layer.bottom ?? top + height))));
  return { left, top, width, height, l, t, r, b };
}

/** A layer's pixels cropped to its box, with layer, fill and group opacity baked into the alpha. */
function croppedLayer(layer, box, opacity) {
  const crop = document.createElement('canvas');
  crop.width = box.r - box.l;
  crop.height = box.b - box.t;
  const ctx = crop.getContext('2d');
  ctx.globalAlpha = (layer.opacity ?? 1) * (layer.fillOpacity ?? 1) * opacity;
  ctx.drawImage(layer.canvas, box.left - box.l, box.top - box.t, box.width, box.height);
  return crop;
}

/** A time on Photoshop's timeline ({ numerator, denominator }) in seconds. */
const psdTime = (t) => (t && t.denominator ? t.numerator / t.denominator : 0);

/**
 * Where a smart object's pixels go: its transform's box, when the layer's own bounds don't match
 * it (some exporters store the source picture at its full size there). Null to keep the bounds.
 */
function placedBox(layer) {
  const q = layer.placedLayer?.transform;
  if (!Array.isArray(q) || q.length !== 8) return null;
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  const w = (layer.right ?? 0) - (layer.left ?? 0);
  const h = (layer.bottom ?? 0) - (layer.top ?? 0);
  return box.width >= 1 && box.height >= 1 && (Math.abs(w - box.width) > 2 || Math.abs(h - box.height) > 2) ? box : null;
}

/**
 * The pixel layers of a PSD (`file` is { name, bytes }), bottom-most first, each cropped to the
 * canvas: { name, canvas, x, y (top-left in the PSD), hidden, group, mode (Photoshop's blend mode),
 * clip ({ start, end } seconds on the video timeline, or null), clipTo (for a clipped layer kept as
 * a layer: its base, one of the others, or null) }. Layers clipped to the one below are baked into
 * it, except those `keep(name)` keeps. Also the PSD's width and height, its timeline
 * ({ duration, fps }) when it has an enabled one, how many layers were baked (`clipped`) and
 * which of those in an approximated blend mode (`approximated`).
 */
async function readPsdLayers(file, keep = () => false) {
  const { bytes } = file;
  // Loaded on demand: the PSD reader is large and only needed here.
  const { readPsd } = await import('ag-psd');
  const psd = readPsd(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), {
    skipCompositeImageData: true,
    skipThumbnail: true,
  });
  const cw = psd.width;
  const ch = psd.height;
  const info = psd.imageResources?.timelineInformation;
  const timeline = info?.enabled && psdTime(info.duration) > 0 ? { duration: psdTime(info.duration), fps: info.frameRate || 30 } : null;
  const layers = [];
  // ag-psd lists layers bottom-most first, which matches slot draw order (back to front).
  let clipped = 0;
  const approximated = [];
  const layerName = (layer) => (layer.name ?? 'layer').trim() || 'layer';
  const made = new Map(); // pixel entry -> its output layer
  for (const entry of pixelLayers(psd.children, undefined, undefined, (layer) => keep(layerName(layer)))) {
    const { layer, hidden, opacity, group, groupPath, groupBlend, clipped: clips } = entry;
    const box = layerBox(layer, cw, ch);
    const { l, t, r, b } = box;
    if (r <= l || b <= t) continue;
    // Layer, fill and group opacity are baked into the pixels (blend modes stay on the slot).
    const crop = croppedLayer(layer, box, opacity);
    // Layers clipped to this one are painted into it, inside its outline.
    const paint = clips
      .map((c) => ({ c, box: layerBox(c.layer, cw, ch) }))
      .filter(({ box: q }) => q.r > q.l && q.b > q.t)
      .map(({ c, box: q }) => {
        const mode = c.layer.blendMode ?? 'normal';
        if (!bakesExactly(mode)) approximated.push({ name: (c.layer.name ?? 'layer').trim(), mode });
        return { ...rgbaOf(croppedLayer(c.layer, q, c.opacity)), x: q.l, y: q.t, mode };
      });
    if (paint.length) {
      const ctx = crop.getContext('2d');
      const own = ctx.getImageData(0, 0, crop.width, crop.height);
      own.data.set(bakeClipped({ data: own.data, width: crop.width, height: crop.height, x: l, y: t }, paint));
      ctx.putImageData(own, 0, 0);
      clipped += paint.length;
    }
    const clip = timeline && layer.timeline ? { start: psdTime(layer.timeline.start), end: psdTime(layer.timeline.start) + psdTime(layer.timeline.duration) } : null;
    const own = layer.blendMode ?? 'normal';
    const mode = own === 'normal' && groupBlend ? groupBlend : own;
    const out = { name: layerName(layer), canvas: crop, x: l, y: t, hidden, group, groupPath, mode, clip, clipTo: made.get(entry.clipTo) ?? null };
    made.set(entry, out);
    layers.push(out);
  }
  return { width: cw, height: ch, layers, timeline, clipped, approximated };
}

/** Where a PSD layer's centre lands in the world: the PSD's bottom-centre is the origin. */
const psdCenter = (x, y, w, h, cw, ch) => [x + w * 0.5 - cw * 0.5, ch - (y + h * 0.5)];

/**
 * Imports every pixel layer of a PSD as an image + slot on the root bone, keeping layout.
 * The canvas' bottom-center becomes the origin. Returns the number of layers imported.
 */
/**
 * `file` is { name, bytes }. Layers clipped to the one below are baked into it, or with
 * `keepClipped` come in as parts of their own, clipped by a mask traced from the layer below.
 */
export async function importPsd(file, doc, images, info = {}, { keepClipped = false, hidden = true, groups = true, imageFolders = true } = {}) {
  const read = await readPsdLayers(file, () => keepClipped);
  const { width: cw, height: ch, timeline, clipped, approximated } = read;
  // Without hidden layers, a kept clipped layer whose base is left out is left out too.
  const layers = hidden ? read.layers : read.layers.filter((l) => !l.hidden && !(l.clipTo && l.clipTo.hidden));
  if (layers.length === 0) throw new Error('no pixel layers found');
  const { psdBlend, averageLuminance, psdParts } = await import('./psdparts.js');
  const { addAsepriteParts } = await import('./aseprite.js');
  info.approximated = [];
  info.clipped = clipped;
  info.clipApproximated = approximated;
  const parts = psdParts(
    layers.map((l) => {
      const rgba = rgbaOf(l.canvas);
      const { blend, exact } = psdBlend(l.mode, l.mode === 'normal' ? 0.5 : averageLuminance(rgba.data));
      if (!exact) info.approximated.push({ name: l.name, mode: l.mode, blend });
      return { name: l.name, group: l.group, hidden: l.hidden, blend, clip: l.clip, picture: { name: l.name, canvas: l.canvas, x: l.x, y: l.y, width: l.canvas.width, height: l.canvas.height, folder: imageFolders ? (l.groupPath ?? []).join('/') : '' } };
    }),
    timeline,
    stem(fileName(file.name)) || 'animation',
  );
  const result = addAsepriteParts({ width: cw, height: ch, ...parts, baked: [], skipped: [] }, doc, 0, (base, pic) => {
    const name = uniqueImageName(doc, pic.name);
    addImage(doc, images, name, pic.canvas, { x: pic.x, y: pic.y });
    // The PSD's groups (nested) become folders of the Images list.
    if (pic.folder) moveImages(doc, [name], pic.folder);
    return name;
  });
  // PSD groups become slot groups: folders in the Draw order list.
  const { createGroup, uniqueGroupName } = await import('./slotgroups.js');
  const first = doc.slots.length - parts.slots.length;
  const byGroup = new Map();
  if (groups) parts.slots.forEach((part, k) => part.group && byGroup.set(part.group, [...(byGroup.get(part.group) ?? []), first + k]));
  for (const [name, slots] of byGroup) createGroup(doc, slots, uniqueGroupName(doc, name));
  info.groups = byGroup.size;
  info.masks = keepClipped ? addClipMasks(doc, layers, parts.slots.map((part, k) => ({ part, slot: doc.slots[first + k].name }))) : 0;
  info.frames = parts.frames;
  info.animations = result.animations;
  info.pixelScale = pixelArtScale(layers.map((l) => ({ ...rgbaOf(l.canvas), x: l.x, y: l.y })));
  if (doc.name === 'untitled') doc.name = stem(file.name);
  return layers.length;
}

/**
 * Clipped PSD layers imported as parts: in front of each base layer's part, a clipping mask traced
 * from its art clips the parts of the layers clipped to it (in its slot group, if it has one).
 * `parts` pairs psdParts' parts with their slot names. Returns the number of masks added.
 */
function addClipMasks(doc, layers, parts) {
  const slotOf = (layer) => parts.find(({ part }) => part.pictures.some((p) => p.canvas === layer.canvas))?.slot;
  const byBase = new Map();
  for (const l of layers) if (l.clipTo) byBase.set(l.clipTo, [...(byBase.get(l.clipTo) ?? []), l]);
  let added = 0;
  for (const [base, clipped] of byBase) {
    const baseSlot = slotOf(base);
    const names = clipped.map(slotOf).filter(Boolean);
    if (!baseSlot || !names.length) continue;
    const idx = names.map((n) => doc.slotIndex(n)).sort((a, b) => a - b);
    const b = doc.slotIndex(baseSlot);
    const name = doc.uniqueSlotName(`${baseSlot} clip`);
    const mask = { name, type: 'clipping', image: name, vertexCount: 4, vertices: [0, 0, 1, 0, 1, 1, 0, 1], weights: null, end: null };
    doc.slots.push(makeSlot(name, doc.slots[b].bone, mask));
    doc.moveSlot(doc.slots.length - 1, idx[0]);
    const m = idx[0];
    mask.end = Math.max(...names.map((n) => doc.slotIndex(n)));
    const { width, height, data } = rgbaOf(base.canvas);
    const alpha = new Uint8ClampedArray(width * height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
    traceMask(doc, m, doc.slotIndex(baseSlot), { width, height, data: alpha });
    const group = groupOf(doc, doc.slotIndex(names[0]));
    if (group) addToGroup(doc, m, group);
    added++;
  }
  return added;
}

/** Whether two canvases hold the same pixels. */
function samePixels(a, b) {
  if (a.width !== b.width || a.height !== b.height) return false;
  const da = a.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, a.width, a.height).data;
  const db = b.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, b.width, b.height).data;
  for (let i = 0; i < da.length; i++) if (da[i] !== db[i]) return false;
  return true;
}

/** Every attachment of the project (default and other skins) with the slot it is in: [slot, att]. */
function allAttachments(doc) {
  const out = [];
  doc.slots.forEach((s, i) => s.attachments.forEach((a) => out.push([i, a])));
  for (const skin of doc.skins) for (const e of skin.slots) e.attachments.forEach((a) => out.push([e.slot, a]));
  return out;
}

/**
 * Where image `img`'s top-left sat in a PSD of size `cw`×`ch`: stored by the import, or worked out
 * from an attachment showing it in the setup pose (projects imported before that was stored).
 */
function psdSource(doc, img, cw, ch, setup) {
  if (img.source) return img.source;
  for (const [slot, att] of allAttachments(doc)) {
    if (att.image !== img.name || att.sequence) continue;
    if (att.type === 'region') {
      const [x, y] = setup.attachmentWorld(doc, slot, att).apply([0, 0]);
      return { x: x + cw * 0.5 - img.width * 0.5, y: ch - y - img.height * 0.5 };
    }
    if (att.type === 'mesh' && att.uvs?.length) {
      const v = setup.worldVertices(doc, slot, att);
      const n = v.length / 2;
      if (!n || att.uvs.length !== v.length) continue;
      let sx = 0;
      let sy = 0;
      for (let i = 0; i < n; i++) {
        sx += v[i * 2] + cw * 0.5 - att.uvs[i * 2] * img.width;
        sy += ch - v[i * 2 + 1] - att.uvs[i * 2 + 1] * img.height;
      }
      return { x: sx / n, y: sy / n };
    }
  }
  return null;
}

/**
 * Moves the attachments showing image `name` so new pixels of size `w`×`h`, whose top-left is
 * (`dx`, `dy`) PSD pixels from the old one's, land where the art was drawn: regions shift and
 * resize, meshes keep their vertices and get new UVs.
 */
export function refitAttachments(doc, name, old, w, h, dx, dy) {
  for (const [, att] of allAttachments(doc)) {
    if (att.image !== name || att.sequence) continue;
    if (att.type === 'region') {
      // Units per pixel of this attachment (1 unless it was resized), then its own scale and turn.
      const kx = (att.width / old.width) * (att.offset.scale_x ?? 1);
      const ky = (att.height / old.height) * (att.offset.scale_y ?? 1);
      const px = (dx + (w - old.width) * 0.5) * kx;
      const py = -(dy + (h - old.height) * 0.5) * ky;
      const r = ((att.offset.rotation ?? 0) * Math.PI) / 180;
      att.offset.x += px * Math.cos(r) - py * Math.sin(r);
      att.offset.y += px * Math.sin(r) + py * Math.cos(r);
      att.width *= w / old.width;
      att.height *= h / old.height;
    } else if (att.type === 'mesh' && att.uvs) {
      // Pose caches UV pairs by array identity. Invalidate them when the crop changes.
      att.uvs = att.uvs.slice();
      for (let i = 0; i + 1 < att.uvs.length; i += 2) {
        att.uvs[i] = (att.uvs[i] * old.width - dx) / w;
        att.uvs[i + 1] = (att.uvs[i + 1] * old.height - dy) / h;
      }
      if (att.width !== undefined) att.width *= w / old.width;
      if (att.height !== undefined) att.height *= h / old.height;
    }
  }
}

/**
 * Re-imports a PSD into a project made from it: each layer replaces the pixels of the image with
 * its name, keeping bones, meshes, weights and animations, and the art stays where it was drawn
 * even when a layer grew or shrank. Layers the project doesn't have yet come in as new parts.
 * Returns { updated, unchanged, added: [names], missing: [names] }.
 */
export async function reimportPsd(file, doc, images, info = {}) {
  const used = new Set(usedImages(doc));
  // A clipped layer the project already has as a part stays one (imported with clipped layers as
  // parts, or before they were baked); the others are baked into the layer they clip to.
  const { width: cw, height: ch, layers, clipped } = await readPsdLayers(file, (name) => used.has(name));
  if (layers.length === 0) throw new Error('no pixel layers found');
  info.clipped = clipped;
  const setup = new Pose(doc);
  // Two layers with one name were imported as "Arm" and "Arm2": match them the same way.
  const claimed = new Set();
  const result = { updated: 0, unchanged: 0, added: [], missing: [] };
  for (const l of layers) {
    const name = uniqueName(l.name, (n) => claimed.has(n));
    claimed.add(name);
    const img = doc.images.find((i) => i.name === name);
    if (!img || !used.has(name)) {
      if (img) doc.images = doc.images.filter((i) => i !== img); // an unused leftover: replaced by the new part
      const { width: w, height: h } = l.canvas;
      addImageSlot(doc, images, name, l.canvas, 0, psdCenter(l.x, l.y, w, h, cw, ch), !l.hidden, { x: l.x, y: l.y });
      result.added.push(name);
      continue;
    }
    const current = images.get(name);
    const source = psdSource(doc, img, cw, ch, setup);
    const moved = source && (Math.abs(source.x - l.x) > 1e-6 || Math.abs(source.y - l.y) > 1e-6);
    // Same pixels: leave the part alone (it may have been moved on purpose), unless the layer itself
    // moved in the PSD since the last import.
    if (current && samePixels(current, l.canvas) && (!img.source || !moved)) {
      img.source ??= { x: l.x, y: l.y };
      result.unchanged++;
      continue;
    }
    const { width: w, height: h } = l.canvas;
    const old = { width: img.width, height: img.height };
    if (source) refitAttachments(doc, name, old, w, h, l.x - source.x, l.y - source.y);
    else refitAttachments(doc, name, old, w, h, (old.width - w) * 0.5, (old.height - h) * 0.5);
    const rev = images.nextRev(name);
    images.insert(name, l.canvas, rev);
    Object.assign(img, { width: w, height: h, source: { x: l.x, y: l.y } });
    if (rev) img.rev = rev;
    result.updated++;
  }
  result.missing = doc.images.filter((i) => i.source && !claimed.has(i.name) && used.has(i.name)).map((i) => i.name);
  info.pixelScale = pixelArtScale(layers.map((l) => ({ ...rgbaOf(l.canvas), x: l.x, y: l.y })));
  return result;
}

/**
 * Imports an Aseprite file (`file` is { name, bytes }): every image layer becomes a slot on `bone`,
 * placed where it was drawn, with one image per different picture it shows. When the file has
 * frames, each tag (or the whole timeline) becomes an animation that swaps those images at
 * Aseprite's frame durations. Returns { layers, images, animations, skipped }.
 */
export async function importAseprite(file, bone, doc, images, info = {}) {
  const { readAseprite, asepriteParts, addAsepriteParts } = await import('./aseprite.js');
  const parts = asepriteParts(readAseprite(file.bytes), stem(fileName(file.name)) || 'animation');
  if (!parts.slots.length) throw new Error('no layer shows any pixels');
  const result = addAsepriteParts(parts, doc, bone, (base, pic) => {
    const canvas = document.createElement('canvas');
    canvas.width = pic.width;
    canvas.height = pic.height;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pic.data.buffer, pic.data.byteOffset, pic.data.byteLength), pic.width, pic.height), 0, 0);
    const name = uniqueImageName(doc, base);
    addImage(doc, images, name, canvas);
    return name;
  });
  // Aseprite art is pixel art, drawn at its real pixel size: keep it sharp at 1 unit per pixel.
  info.pixelScale = 1;
  if (doc.name === 'untitled') doc.name = stem(fileName(file.name));
  return result;
}

/** The largest side an imported SVG is drawn at (canvas limits, and memory for many layers). */
export const SVG_MAX_SIDE = 8192;

/**
 * Imports an SVG drawing (`file` is { name, bytes }) like a PSD: every layer (Inkscape layers, or the
 * groups Affinity and others export) is drawn at `scale` (1 = the drawing's own pixel size), cropped
 * to what it shows and placed where it was drawn, on `bone`, back to front, ready for AutoRig.
 * Anything outside the layers comes in as one more part, at the back. Returns the number of parts.
 */
export async function importSvg(file, bone, doc, images, { scale = 1 } = {}) {
  const { parseSvg, drawLayer } = await import('./svgimport.js');
  const { svgWithView } = await import('./vectorart.js');
  const parsed = parseSvg(new TextDecoder().decode(file.bytes));
  const { size } = parsed;
  const k = Math.min(scale, SVG_MAX_SIDE / Math.max(size.width, size.height));
  const cw = Math.max(1, Math.round(size.width * k));
  const ch = Math.max(1, Math.round(size.height * k));
  let count = 0;
  const [vx, vy, vw, vh] = size.viewBox;
  const folders = new Map();
  const imported = [];
  const place = ({ canvas, text }, layer) => {
    const bounds = alphaBounds(canvas.getContext('2d').getImageData(0, 0, cw, ch).data, cw, ch);
    if (!bounds) return; // nothing drawn
    const crop = document.createElement('canvas');
    crop.width = bounds.width;
    crop.height = bounds.height;
    crop.getContext('2d').drawImage(canvas, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
    // The part keeps its vector source, cropped to the same box, so the editor can draw it sharp
    // at any zoom and edit it (vectorart.js). Exports use the pixels.
    const sx = vw / cw;
    const sy = vh / ch;
    const vector = svgWithView(text, [vx + bounds.x * sx, vy + bounds.y * sy, bounds.width * sx, bounds.height * sy], bounds.width, bounds.height);
    imported.push({ layer, vector, crop, bounds });
  };
  // Decode first. A bad layer must not leave a partially imported rig.
  for (const layer of parsed.layers) place(await drawLayer(parsed, layer, cw, ch, size.viewBox), layer);
  if (!imported.length) throw new Error('nothing is drawn in this SVG');
  const fileName = basename(file.name);
  for (const { layer, vector, crop, bounds } of imported) {
    addImageSlot(doc, images, layer.name, crop, bone, layerCenter(bounds, cw, ch), !layer.hidden, null, vector);
    doc.images.at(-1).svgSource = { file: fileName, key: layer.key, scale, x: bounds.x - cw / 2, y: bounds.y - ch };
    let parent = null;
    for (const folder of layer.folders) {
      if (!folders.has(folder.el)) {
        const g = { name: uniqueGroupName(doc, folder.name), slots: [], ...(parent ? { parent: parent.name } : {}) };
        doc.slotGroups.push(g);
        folders.set(folder.el, g);
      }
      parent = folders.get(folder.el);
    }
    if (parent) parent.slots.push(doc.slots.at(-1).name);
    count++;
  }
  if (doc.name === 'untitled') doc.name = stem(file.name);
  return count;
}

/**
 * Replace only unambiguous matches from this file. Never delete unmatched parts,
 * replace hand-edited paths or rebuild the skeleton. Refit UVs around the old vertices.
 */
export function updateSvgParts(doc, images, incoming, pixels, file) {
  const previous = doc.images.filter((i) => i.svgSource?.file === file);
  const result = { updated: 0, skipped: 0 };
  for (const old of previous) {
    const src = old.svgSource;
    const matches = incoming.images.filter((img) => img.svgSource?.key === src.key);
    if (src.edited || matches.length !== 1 || previous.some((i) => i !== old && i.svgSource.key === src.key)) {
      result.skipped++;
      continue;
    }
    const fresh = matches[0];
    const canvas = pixels.get(fresh.name);
    if (!canvas) {
      result.skipped++;
      continue;
    }
    const { width, height, svgSource, vector } = fresh;
    const dx = svgSource.x - src.x;
    const dy = svgSource.y - src.y;
    if (!dx && !dy && old.vector === vector) continue;
    if (dx || dy || width !== old.width || height !== old.height) refitAttachments(doc, old.name, old, width, height, dx, dy);
    const rev = images.nextRev(old.name);
    images.insert(old.name, canvas, rev);
    Object.assign(old, { width, height, rev, svgSource, vector });
    result.updated++;
  }
  result.skipped += incoming.images.filter((img) => !previous.some((i) => i.svgSource.key === img.svgSource.key)).length;
  return result;
}

/** Older PSD imports only have bitmaps. They can still be matched by layer name.
 * SVG refresh requires an original source key and skips local edits. */
export function reimportFormats(doc) {
  return {
    psd: doc.images.some((img) => img.source || (!img.vector && !img.svgSource)),
    svg: doc.images.some((img) => img.svgSource && !img.svgSource.edited),
  };
}

export async function reimportSvg(file, doc, images) {
  const name = basename(file.name);
  const source = doc.images.find((i) => i.svgSource?.file === name)?.svgSource;
  if (!source) return null;
  const fresh = new Skeleton();
  const { Images } = await import('./images.js');
  const pixels = new Images();
  await importSvg(file, 0, fresh, pixels, { scale: source.scale });
  return updateSvgParts(doc, images, fresh, pixels, name);
}

/**
 * Imports PNG files ([{ name, bytes }]) as slots on `bone`. Files that all share one size are layers
 * exported from a drawing (pngset.js): each is cropped to its visible pixels and placed where it was
 * drawn, like a PSD, ready for AutoRig. Other files are laid out side by side above the origin.
 * Returns the number of images imported.
 */
export async function importPngs(files, bone, doc, images, info = {}) {
  // Names without their folder: the desktop file picker gives full paths.
  const names = files.map((f) => fileName(f.name));
  const canvases = [];
  for (const { name, bytes } of files) {
    canvases.push(
      await decodeImage(bytes).catch((e) => {
        throw new Error(`loading ${name}: ${e}`);
      }),
    );
  }
  info.pixelScale = pixelArtScale(canvases.map(rgbaOf));
  if (isLayerSet(canvases)) {
    const { width: cw, height: ch } = canvases[0];
    let count = 0;
    for (const i of backToFront(names)) {
      const canvas = canvases[i];
      const bounds = alphaBounds(canvas.getContext('2d').getImageData(0, 0, cw, ch).data, cw, ch);
      if (!bounds) continue; // an empty layer
      const crop = document.createElement('canvas');
      crop.width = bounds.width;
      crop.height = bounds.height;
      crop.getContext('2d').drawImage(canvas, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
      addImageSlot(doc, images, layerName(names[i]), crop, bone, layerCenter(bounds, cw, ch), true);
      count++;
    }
    return count;
  }
  let x = 0;
  canvases.forEach((canvas, i) => {
    const { width: w, height: h } = canvas;
    addImageSlot(doc, images, stem(names[i]), canvas, bone, [x + w * 0.5, h * 0.5], true);
    x += w + 10;
  });
  return files.length;
}

