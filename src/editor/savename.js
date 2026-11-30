// SPDX-License-Identifier: MIT OR Apache-2.0
// File names for saving: the next incremental version of a work file (walk_v005.rigby ->
// walk_v006.rigby) and the name Save as suggests. Pure, so the editor and the tests share it.

/** Splits a path into its folder (with the trailing separator), stem and extension (with the dot). */
export function splitPath(path) {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
  const dir = path.slice(0, cut);
  const file = path.slice(cut);
  const dot = file.lastIndexOf('.');
  return dot > 0 ? { dir, stem: file.slice(0, dot), ext: file.slice(dot) } : { dir, stem: file, ext: '' };
}

/**
 * The next incremental version of `path`: the number at the end of the name goes up by one, keeping
 * its zero padding (file_v005 -> file_v006, shot9 -> shot10, v099 -> v100). A name without a number
 * gets `_v002` (the file itself counts as the first version).
 */
export function nextVersion(path) {
  const { dir, stem, ext } = splitPath(path);
  const m = /^(.*?)(\d+)$/.exec(stem);
  if (!m) return `${dir}${stem}_v002${ext}`;
  const next = String(Number(m[2]) + 1).padStart(m[2].length, '0');
  return `${dir}${m[1]}${next}${ext}`;
}

/**
 * The first incremental version of `path` that `taken(path)` says is free (versions saved earlier
 * are never overwritten). Gives up after `limit` tries and returns null.
 */
export async function freeVersion(path, taken, limit = 1000) {
  let next = nextVersion(path);
  for (let i = 0; i < limit; i++) {
    if (!(await taken(next))) return next;
    next = nextVersion(next);
  }
  return null;
}

/**
 * What Save as suggests: the open work file's own path (so the dialog starts in its folder with its
 * current name, e.g. walk_v005.rigby), else the project's name with the work file extension.
 */
export function saveAsName(path, docName, ext) {
  if (path && splitPath(path).ext.toLowerCase() === `.${ext}`) return path;
  return `${docName || 'untitled'}.${ext}`;
}
