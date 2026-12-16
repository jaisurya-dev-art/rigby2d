// SPDX-License-Identifier: MIT OR Apache-2.0
// Folders of the Images list (the tree). No DOM, so it is unit-tested in Node: the page side is
// imagelist.js. A folder is a path of names joined by "/" ("Character/Face"). An image lists under
// one folder (`image.folder`, none at the top). `doc.imageFolders` keeps the folders made by hand, so
// a folder stays while it is empty. Both are editor only: exports never change.

export const SEP = '/';

/** A folder path made tidy: names trimmed, empty names dropped ("  a / /b " → "a/b"). */
export function cleanFolder(path) {
  return String(path ?? '')
    .split(SEP)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(SEP);
}

/** The folder a folder sits in ('' at the top). */
export const parentFolder = (path) => (path.includes(SEP) ? path.slice(0, path.lastIndexOf(SEP)) : '');

/** A folder's own name, without the folders it sits in. */
export const folderName = (path) => path.slice(path.lastIndexOf(SEP) + 1);

/** `name` inside `parent`. */
export const joinFolder = (parent, name) => cleanFolder(parent ? `${parent}${SEP}${name}` : name);

/** True when `path` is `folder` or inside it. */
export const inFolder = (path, folder) => path === folder || path.startsWith(folder + SEP);

/** Names in the order people expect: "Folder 2" before "Folder 10", case aside. */
export function naturalCompare(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Every folder (made by hand, holding images, or holding such a folder), sorted. */
export function listFolders(doc) {
  const all = new Set();
  const add = (path) => {
    for (let p = cleanFolder(path); p && !all.has(p); p = parentFolder(p)) all.add(p);
  };
  (doc.imageFolders ?? []).forEach(add);
  doc.images.forEach((i) => i.folder && add(i.folder));
  return [...all].sort(naturalCompare);
}

/** The folders directly inside `parent` ('' for the top), sorted. */
export function childFolders(folders, parent) {
  return folders.filter((f) => parentFolder(f) === parent);
}

/** The images directly in `folder` ('' for the top), sorted by name. */
export function imagesIn(images, folder) {
  return images.filter((i) => (i.folder ?? '') === folder).sort((a, b) => naturalCompare(a.name, b.name));
}

/** The images in `folder` or any folder inside it. */
export function imagesUnder(images, folder) {
  return images.filter((i) => i.folder && inFolder(i.folder, folder));
}

/** A folder name not yet used inside `parent`: "New folder", then "New folder 2"... */
export function uniqueFolder(doc, parent, base) {
  const taken = new Set(listFolders(doc));
  let name = cleanFolder(base).replaceAll(SEP, ' ') || 'Folder';
  for (let n = 2; taken.has(joinFolder(parent, name)); n++) name = `${cleanFolder(base) || 'Folder'} ${n}`;
  return joinFolder(parent, name);
}

/** Keeps a folder (and the folders it sits in) even while empty. Returns its tidy path, or ''. */
export function addFolder(doc, path) {
  const p = cleanFolder(path);
  if (!p) return '';
  doc.imageFolders ??= [];
  if (!doc.imageFolders.includes(p)) doc.imageFolders.push(p);
  return p;
}

/** Lists images under `folder` ('' takes them out of their folder). Returns how many moved. */
export function moveImages(doc, names, folder) {
  const to = cleanFolder(folder);
  if (to) addFolder(doc, to);
  const want = new Set(names);
  let moved = 0;
  for (const i of doc.images) {
    if (!want.has(i.name) || (i.folder ?? '') === to) continue;
    if (to) i.folder = to;
    else delete i.folder;
    moved++;
  }
  return moved;
}

/** Rewrites every path in or under `from` to start with `to` instead. */
function repath(doc, from, to) {
  const swap = (p) => (inFolder(p, from) ? cleanFolder(to + p.slice(from.length)) : p);
  for (const i of doc.images) {
    if (!i.folder) continue;
    const p = swap(i.folder);
    if (p) i.folder = p;
    else delete i.folder;
  }
  doc.imageFolders = [...new Set((doc.imageFolders ?? []).map(swap).filter(Boolean))];
  recolor(doc, swap);
}

/** Moves folder colors along with a change of paths (`swap(path)`: the new path, or '' for gone). */
function recolor(doc, swap) {
  const out = {};
  for (const [f, c] of Object.entries(doc.imageFolderColors ?? {})) {
    const p = swap(f);
    if (p) out[p] = c;
  }
  doc.imageFolderColors = out;
}

/** A folder's color key: its own, or the nearest folder around it that has one. Null for none. */
export function folderColor(doc, path) {
  for (let p = cleanFolder(path); p; p = parentFolder(p)) {
    const c = doc.imageFolderColors?.[p];
    if (c) return c;
  }
  return null;
}

/** Sets (or with null clears) a folder's own color. */
export function setFolderColor(doc, path, key) {
  const p = cleanFolder(path);
  if (!p) return;
  doc.imageFolderColors ??= {};
  if (key) doc.imageFolderColors[p] = key;
  else delete doc.imageFolderColors[p];
}

/**
 * Renames or moves a folder, with what is inside it. Refused (false) when the new path is taken, or
 * would put the folder inside itself.
 */
export function renameFolder(doc, from, to) {
  const a = cleanFolder(from);
  const b = cleanFolder(to);
  if (!a || !b || a === b) return false;
  if (inFolder(b, a)) return false;
  if (listFolders(doc).includes(b)) return false;
  repath(doc, a, b);
  addFolder(doc, b);
  return true;
}

/** Moves a folder into `parent` ('' for the top), keeping its name. False when refused (see renameFolder). */
export function moveFolder(doc, path, parent) {
  const p = cleanFolder(path);
  if (parentFolder(p) === cleanFolder(parent)) return false;
  return renameFolder(doc, p, joinFolder(parent, folderName(p)));
}

/** Removes a folder but keeps everything in it: its images and folders move up one level. */
export function removeFolder(doc, path) {
  const p = cleanFolder(path);
  if (!p) return false;
  const up = parentFolder(p);
  // Inner folders move up; one with the same name as a folder already there joins it.
  const swap = (x) => (x === p ? up : inFolder(x, p) ? joinFolder(up, x.slice(p.length + 1)) : x);
  for (const i of doc.images) {
    if (!i.folder) continue;
    const next = swap(i.folder);
    if (next) i.folder = next;
    else delete i.folder;
  }
  doc.imageFolders = [...new Set((doc.imageFolders ?? []).map(swap).filter(Boolean))];
  // The removed folder's own color goes with it; the folders inside keep theirs.
  delete doc.imageFolderColors?.[p];
  recolor(doc, swap);
  return true;
}

/**
 * Deletes a folder and the images in it (and in the folders inside it). Images in `inUse` stay, and
 * so do the folders that still hold them. Returns { removed, kept } (image names).
 */
export function deleteFolder(doc, path, inUse) {
  const p = cleanFolder(path);
  const removed = [];
  const kept = [];
  for (const i of imagesUnder(doc.images, p)) (inUse.has(i.name) ? kept : removed).push(i.name);
  const gone = new Set(removed);
  doc.images = doc.images.filter((i) => !gone.has(i.name));
  doc.imageFolders = (doc.imageFolders ?? []).filter((f) => !inFolder(f, p));
  const still = new Set(listFolders(doc));
  recolor(doc, (f) => (still.has(f) ? f : ''));
  return { removed, kept };
}

/** Image folders from a work file: tidy paths, no repeats. */
export function readImageFolders(raw) {
  return Array.isArray(raw) ? [...new Set(raw.filter((f) => typeof f === 'string').map(cleanFolder).filter(Boolean))] : [];
}
