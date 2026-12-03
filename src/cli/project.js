// SPDX-License-Identifier: MIT OR Apache-2.0
// Project files for the `rigby` CLI under Node: work files from skeleton exports, PSD imports, and
// skeleton exports with a packed atlas (as the editor's File > Export writes them).

import fs from 'node:fs/promises';
import path from 'node:path';

import { readPackOptions } from '../core/atlas.js';
import { writeSkeletonBinary } from '../core/binary.js';
import { writeSkeletonJson } from '../core/interop.js';
import { usedImages } from '../editor/io.js';
import { atlasFiles, atlasPage, atlasSets, atlasText, encodePage, imageHulls, meshUvBounds } from '../editor/atlaspack.js';
import { zip } from '../editor/zip.js';
import { decodePng, encodePng } from '../mcp/png.js';
import { ToolError } from '../mcp/protocol.js';
import { importPsd } from '../mcp/rigging.js';
import { loadProject, projectImages } from '../mcp/tools.js';

export const exists = (file) => fs.stat(file).then(() => true, () => false);

/** Refuses to replace existing files unless `force`. */
export async function checkTargets(files, force) {
  if (force) return;
  for (const f of files) if (await exists(f)) throw new ToolError(`${f} already exists. Pass --force to replace it.`);
}

/** Writes through a temporary file, so a failure never leaves a half-written file. */
export async function writeAtomic(file, bytes) {
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, bytes);
  try {
    await fs.rename(temp, file);
  } catch (e) {
    await fs.rm(temp, { force: true });
    throw e;
  }
}

/** A picture from projectImages as { width, height, data (RGBA) }. */
function rgbaOf(picture) {
  if (picture.bytes) return decodePng(picture.bytes);
  return { width: picture.width, height: picture.height, data: picture.rgba };
}

/** The work file (ZIP) bytes of a document and its images (Map name -> PNG bytes). */
export function workfileBytes(doc, pngs) {
  const enc = new TextEncoder();
  return zip([{ path: 'project.json', bytes: enc.encode(doc.toJson()) }, ...[...pngs].map(([name, bytes]) => ({ path: `images/${name}.png`, bytes }))]);
}

/**
 * A skeleton export (.json / .skel with its atlas or images folder) as a .rigby work file, as the
 * editor opens and saves it. Returns { output, images, missingImages }.
 */
export async function toWorkfile(input, output, { force = false } = {}) {
  const p = await loadProject(input);
  if (p.format === 'rigby') throw new ToolError(`${input} is already a .rigby work file.`);
  await checkTargets([output], force);
  const used = new Set(usedImages(p.doc));
  const found = await projectImages(p, used);
  const pngs = new Map();
  p.doc.images = [];
  for (const [name, picture] of found) {
    const rgba = rgbaOf(picture);
    pngs.set(name, picture.bytes ?? encodePng(rgba));
    p.doc.images.push({ name, path: null, width: rgba.width, height: rgba.height });
  }
  await writeAtomic(output, workfileBytes(p.doc, pngs));
  return { input: p.file, output, format: 'rigby', images: pngs.size, missingImages: [...used].filter((n) => !pngs.has(n)), warnings: p.warnings };
}

/** A PSD as a new work file: one slot per pixel layer, laid out as drawn. Returns { output, slots, images }. */
export async function psdToWorkfile(input, output, { force = false } = {}) {
  await checkTargets([output], force);
  const { doc, entries } = await importPsd(input);
  const pngs = new Map([...entries].map(([k, bytes]) => [k.slice('images/'.length, -'.png'.length), bytes]));
  await writeAtomic(output, workfileBytes(doc, pngs));
  return { input, output, slots: doc.slots.length, images: pngs.size, layers: doc.slots.map((s) => s.name) };
}

/**
 * Exports skeleton JSON (`version` 3.8 / 4.2 / 4.3) or binary .skel (by the output extension) with
 * every image the skeleton uses packed into `<name>.atlas` and `<name>.png` next to it (and
 * `<name>_2.png`, ... when the images need more than one page, and `<name>@0.5x.atlas`, ... for extra
 * scales). The atlas is packed with the project's packing options (File > Export > Atlas options),
 * each overridden by `packing` (any key of PACK_DEFAULTS in core/atlas.js). `pageSize` (any page
 * size, not only the offered ones) is for tests.
 * Returns { output, format, version, files, atlasSize, atlasPages, regions, missingImages, warnings }.
 */
export async function exportWithAtlas(input, output, { version = '4.3', force = false, pageSize = undefined, packing = {} } = {}) {
  const ext = path.extname(output).toLowerCase();
  if (ext !== '.json' && ext !== '.skel') throw new ToolError('The output must end in .json or .skel.');
  if (ext === '.skel' && version !== '4.3') throw new ToolError('Binary .skel files are written as format 4.3.');
  const p = await loadProject(input);
  if (p.doc.scene) throw new ToolError('Scenes are exported from the editor (File > Export scene).');
  const base = output.slice(0, -ext.length);
  const options = readPackOptions({ ...p.doc.atlasPacking, ...packing });
  const first = atlasFiles(base, '', 1, options);
  if (path.resolve(output) === path.resolve(p.file)) throw new ToolError('The output must be a different file than the input.');
  await checkTargets([output, first.atlas, first.pages[0]], force);

  const used = usedImages(p.doc);
  const found = await projectImages(p, new Set(used));
  const items = used.filter((n) => found.has(n)).map((name) => ({ name, ...rgbaOf(found.get(name)) }));
  const missing = used.filter((n) => !found.has(n));
  let written;
  try {
    written = ext === '.skel' ? writeSkeletonJson(p.doc, { version: '4.3', binary: true }) : writeSkeletonJson(p.doc, { version });
  } catch (e) {
    throw new ToolError(`Export failed: ${e.message}`);
  }
  const files = [];
  let size = null;
  let pageCount = 0;
  if (items.length) {
    const hulls = imageHulls(p.doc);
    const boxes = meshUvBounds(p.doc);
    let sets;
    try {
      sets = atlasSets(items.map((it) => ({ ...it, hull: hulls.get(it.name) ?? null, uvBox: boxes.get(it.name) ?? null })), options, { nearest: p.doc.textureFilter === 'nearest', ...(pageSize ? { max: { width: pageSize, height: pageSize } } : {}) });
    } catch (e) {
      throw new ToolError(`Packing the atlas failed: ${e.message}`);
    }
    for (const set of sets) {
      const names = atlasFiles(base, set.suffix, set.pages.length, options);
      await checkTargets(set.suffix ? [names.atlas, ...names.pages] : names.pages.slice(1), force);
      const pages = [];
      for (const [i, page] of set.pages.entries()) {
        await writeAtomic(names.pages[i], encodePage(page, options, encodePng));
        pages.push(atlasPage(path.basename(names.pages[i]), page, options, p.doc.textureFilter));
      }
      await writeAtomic(names.atlas, atlasText(pages, options, ext === '.skel' ? '4.3' : version));
      files.push(names.atlas, ...names.pages);
    }
    size = [sets[0].pages[0].width, sets[0].pages[0].height];
    pageCount = sets[0].pages.length;
  }
  const bytes = ext === '.skel' ? writeSkeletonBinary(written.json) : new TextEncoder().encode(JSON.stringify(written.json, null, 2));
  await writeAtomic(output, bytes);
  return {
    input: p.file,
    output,
    format: ext.slice(1),
    version: ext === '.skel' ? '4.3' : version,
    files: [output, ...files],
    atlasSize: size,
    atlasPages: pageCount,
    regions: items.length,
    missingImages: missing,
    warnings: written.warnings,
  };
}
