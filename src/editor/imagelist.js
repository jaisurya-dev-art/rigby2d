// SPDX-License-Identifier: MIT OR Apache-2.0
// The Images list in the tree: the project's images, in folders like a small file browser. Folders
// nest ("Character/Face"), start folded, and stay while empty. Images and folders are picked with a
// click (Ctrl+click adds, Shift+click a run, Ctrl+A all), dragged onto folders, renamed in place and
// deleted with the Delete key. Folders only organize the list: exports never change. The folder
// logic itself is in imagefolders.js (unit-tested); this file is the page side.

import { imagesInUse, slotsUsingImage } from './io.js';
import { childFolders, folderColor, folderName, imagesIn, imagesUnder, inFolder, listFolders, parentFolder, setFolderColor } from './imagefolders.js';
import { colorMenu, tintRow } from './foldercolors.js';
import { joinStatus, statusMessage, t } from './i18n.js';
import { askChoice, askText } from './resultui.js';
import { iconButton, uiIcon } from './ui.js';
import { h, popupMenu } from './widgets.js';

/** Above this many images, the list gets a filter box and the Unused switch. */
const FILTER_FROM = 20;
/** Pointer travel before a press turns into a drag, px. */
const DRAG_START = 4;
/** How long a drag rests on a folded folder before it opens, ms. */
const OPEN_DELAY = 650;

const picked = new Set(); // image names
let lastPicked = null;
let pickedFolder = null; // a folder row clicked last (F2, Delete act on it while no image is picked)
const openFolders = new Set();
const recent = []; // folders images were last moved to, newest first (the menu offers these)
let query = '';
let unusedOnly = false;
let editing = null; // { path, fresh } while a folder's name is edited in its row
let active = false; // the last press in the tree was in the Images list: its keys go here
let drag = null;

/**
 * The Images section's rows. `ui` comes from tree.js: { row, label, chevron, rerender } (rerender
 * redraws the tree at once, for typing in the filter and for a drag that opens a folder).
 */
export function imageRows(app, ui) {
  const doc = app.doc;
  const { row, label, chevron } = ui;
  const used = imagesInUse(doc);
  const names = new Set(doc.images.map((i) => i.name));
  for (const n of [...picked]) if (!names.has(n)) picked.delete(n);
  const folders = listFolders(doc);
  if (pickedFolder !== null && !folders.includes(pickedFolder)) pickedFolder = null;

  // The filter keeps images whose name or folder matches (and, with Unused on, that no part uses).
  const filtering = doc.images.length > FILTER_FROM || unusedOnly;
  const q = filtering ? query.trim().toLowerCase() : '';
  const keep = (i) => (!unusedOnly || !used.has(i.name)) && (!q || i.name.toLowerCase().includes(q) || i.folder?.toLowerCase().includes(q));
  const shownImages = q || unusedOnly ? doc.images.filter(keep) : doc.images;
  const narrowed = !!(q || unusedOnly);
  // While narrowed, a folder shows when something in it does, or its own name matches.
  const shownFolder = (f) => !narrowed || imagesUnder(shownImages, f).length > 0 || (!!q && !unusedOnly && f.toLowerCase().includes(q));
  const isOpen = (f) => narrowed || openFolders.has(f);

  // Display order of the images (for Shift+click runs and Ctrl+A).
  const order = [];
  const walk = (parent) => {
    for (const f of childFolders(folders, parent)) {
      if (!shownFolder(f)) continue;
      if (isOpen(f)) walk(f);
    }
    for (const i of imagesIn(shownImages, parent)) order.push(i.name);
  };
  walk('');

  const pickImage = (name, e) => {
    pickedFolder = null;
    if (e.shiftKey && lastPicked && order.includes(lastPicked) && order.includes(name)) {
      const [a, b] = [order.indexOf(lastPicked), order.indexOf(name)].sort((x, y) => x - y);
      if (!(e.ctrlKey || e.metaKey)) picked.clear();
      order.slice(a, b + 1).forEach((n) => picked.add(n));
    } else if (e.ctrlKey || e.metaKey) {
      if (!picked.delete(name)) picked.add(name);
      lastPicked = name;
    } else {
      picked.clear();
      picked.add(name);
      lastPicked = name;
    }
    app.changed();
  };

  const pickedList = () => order.filter((n) => picked.has(n));

  const imageRow = (i, depth) => {
    const free = !used.has(i.name);
    const r = row(label('image', i.name, free), {
      depth,
      selected: picked.has(i.name),
      cls: `image-row${free ? ' image-unused' : ''}`,
      title: `${i.width}×${i.height}${free ? `\n${t('Not used by any part')}` : `\n${t('Double-click: select the part that shows it')}`}`,
      onclick: (e) => pickImage(i.name, e),
    });
    r.dataset.image = i.name;
    r.addEventListener('dblclick', (e) => {
      e.preventDefault();
      showUsage(app, i.name);
    });
    r.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!picked.has(i.name)) {
        picked.clear();
        picked.add(i.name);
        lastPicked = i.name;
        pickedFolder = null;
        app.changed();
      }
      imageMenu(app, pickedList(), folders, e.clientX, e.clientY);
    });
    draggable(app, ui, r, { images: () => (picked.has(i.name) ? pickedList() : [i.name]) });
    if (i.folder) tintRow(r, folderColor(doc, i.folder));
    return r;
  };

  const folderRow = (f, depth) => {
    const open = isOpen(f);
    const count = imagesUnder(doc.images, f).length;
    const fold = (e) => {
      e?.stopPropagation();
      if (open) openFolders.delete(f);
      else openFolders.add(f);
      app.changed();
    };
    const name = editing?.path === f ? renameBox(app, f) : h('span', { class: 'row-name' }, folderName(f));
    const r = row([h('span', { class: 'row-icon' }, uiIcon(open ? 'folder-open' : 'folder', 'sm')), name], {
      depth,
      selected: pickedFolder === f,
      cls: 'group-row image-folder',
      title: t('Image folder: drag images onto it. F2 or double-click renames it'),
      onclick: (e) => {
        if (e.target.closest('input')) return;
        picked.clear();
        pickedFolder = f;
        fold(e);
      },
      extra: [h('span', { class: 'count' }, String(count)), h('span', { class: 'twisty right', title: open ? t('Collapse') : t('Expand'), onclick: fold }, chevron(open))],
    });
    r.dataset.folder = f;
    r.addEventListener('dblclick', (e) => {
      if (e.target.closest('input, .twisty')) return;
      e.preventDefault();
      startRename(app, f);
    });
    r.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      picked.clear();
      pickedFolder = f;
      app.changed();
      folderMenu(app, f, open, fold, e.clientX, e.clientY);
    });
    draggable(app, ui, r, { folder: f });
    tintRow(r, folderColor(doc, f));
    return r;
  };

  const out = [];
  const build = (parent, depth) => {
    for (const f of childFolders(folders, parent)) {
      if (!shownFolder(f)) continue;
      out.push(folderRow(f, depth));
      if (!isOpen(f)) continue;
      const before = out.length;
      build(f, depth + 1);
      if (out.length === before && !narrowed) out.push(h('div', { class: 'row image-empty small weak', style: `--depth: ${depth + 1}` }, t('Empty: drag images here')));
    }
    for (const i of imagesIn(shownImages, parent)) out.push(imageRow(i, depth));
  };
  build('', 0);

  const tools = filtering ? filterBar(app, ui) : null;
  const none = narrowed && !out.length ? h('div', { class: 'small weak pad' }, unusedOnly && !q ? t('Every image is in use.') : t('No image or folder matches “{query}”.', { query: query.trim() })) : null;
  const body = h('div', {
    class: 'tree-images',
    // A press here gives the Images list the keyboard (F2, Delete, Ctrl+A, Ctrl+G).
    onpointerdown: () => {
      active = true;
    },
    // Right-click on empty space: a new folder at the top.
    oncontextmenu: (e) => {
      if (e.target.closest('.row')) return;
      e.preventDefault();
      popupMenu(e.clientX, e.clientY, [{ label: t('New folder'), shortcut: 'Ctrl+G', action: () => newFolder(app, '', []) }]);
    },
  }, tools, none, out);
  return body;
}

/** The Images heading's buttons: how many images are picked, New folder, Remove unused. */
export function imageActions(app) {
  const n = [...picked].filter((name) => app.doc.images.some((i) => i.name === name)).length;
  return [
    n > 1 ? h('span', { class: 'picked-count small weak' }, t('{count} picked', { count: n })) : null,
    iconButton('folder-plus', { size: 'sm', title: t('New folder (Ctrl+G). Picked images go into it'), onclick: () => newFolderFromPicked(app) }),
    app.doc.images.length ? iconButton('image-minus', { size: 'sm', title: t('Remove unused images'), onclick: () => app.removeUnusedImages() }) : null,
  ];
}

/** Marks the Images heading as a drop target that takes images (and folders) out to the top. */
export function imageHeadingDrop(sectionEl) {
  const heading = sectionEl.querySelector('.tree-heading');
  if (heading) heading.dataset.dropFolder = '';
  return sectionEl;
}

/** Any press in the tree outside the Images list hands the keyboard back to the bones and slots. */
export function treePressed(e) {
  if (!e.target.closest('.tree-images')) active = false;
}

/** The tree's keys while the Images list has them. Returns true when the key was handled. */
export function imageKeys(app, e) {
  if (!active || editing || e.target.closest?.('input, textarea')) return false;
  const ctrl = e.ctrlKey || e.metaKey;
  const handled = () => {
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  if (e.key === 'F2' && pickedFolder !== null) {
    startRename(app, pickedFolder);
    return handled();
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && !ctrl) {
    const list = app.doc.images.filter((i) => picked.has(i.name)).map((i) => i.name);
    if (list.length) deleteImages(app, list);
    else if (pickedFolder !== null) deleteFolder(app, pickedFolder);
    else return false;
    return handled();
  }
  if (ctrl && (e.key === 'a' || e.key === 'A')) {
    // Every image showing (folded folders' images aside), so it follows the filter.
    for (const r of document.querySelectorAll('.tree-images .image-row')) picked.add(r.dataset.image);
    pickedFolder = null;
    app.changed();
    return handled();
  }
  if (ctrl && (e.key === 'g' || e.key === 'G')) {
    newFolderFromPicked(app);
    return handled();
  }
  if (e.key === 'Escape' && (picked.size || pickedFolder !== null)) {
    picked.clear();
    pickedFolder = null;
    app.changed();
    return handled();
  }
  return false;
}

// ---- actions --------------------------------------------------------------------------------------

/** Remembers `folder` as used last (the menu offers the last five), and opens it. */
function touch(folder) {
  if (!folder) return;
  openFolders.add(folder);
  for (let p = parentFolder(folder); p; p = parentFolder(p)) openFolders.add(p);
  recent.splice(0, recent.length, folder, ...recent.filter((f) => f !== folder).slice(0, 4));
}

function move(app, list, folder) {
  if (app.moveImagesToFolder(list, folder)) touch(folder.trim());
}

/** New folder (Ctrl+G): with images picked, it holds them, inside the folder they share; otherwise
 *  an empty one at the top. A folder's menu makes one inside it. */
function newFolderFromPicked(app) {
  const list = app.doc.images.filter((i) => picked.has(i.name));
  const shared = list.length && list.every((i) => (i.folder ?? '') === (list[0].folder ?? '')) ? list[0].folder ?? '' : '';
  newFolder(app, shared, list.map((i) => i.name));
}

/** Makes the folder and opens its name for typing (Escape takes back an empty new folder). */
function newFolder(app, parent, list) {
  const path = app.newImageFolder(parent, list);
  touch(path);
  picked.clear();
  pickedFolder = path;
  editing = { path, fresh: list.length === 0 };
  app.changed();
}

function startRename(app, path) {
  editing = { path, fresh: false };
  app.changed();
}

/** The name box of the folder being renamed. Enter keeps the name, Escape the old one. */
function renameBox(app, path) {
  let done = false;
  const finish = (apply) => {
    if (done) return;
    done = true;
    const was = editing;
    editing = null;
    const name = input.value.trim().replaceAll('/', ' ');
    // Out of the page first: the tree is not redrawn while a box in it has the keyboard.
    input.remove();
    if (apply && name && name !== folderName(path)) {
      const to = parentFolder(path) ? `${parentFolder(path)}/${name}` : name;
      if (app.renameImageFolder(path, to)) {
        if (openFolders.delete(path)) openFolders.add(to);
        if (pickedFolder === path) pickedFolder = to;
        const k = recent.indexOf(path);
        if (k >= 0) recent[k] = to;
      } else app.setStatus(statusMessage('That name is already used'));
    } else if (!apply && was?.fresh && !imagesUnder(app.doc.images, path).length) {
      // Escape on a folder just made, still empty: it was never wanted.
      app.removeImageFolder(path);
      pickedFolder = null;
    }
    app.changed();
  };
  const input = h('input', {
    class: 'row-rename',
    value: folderName(path),
    spellcheck: false,
    'aria-label': t('Folder name'),
    onkeydown: (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    },
    onblur: () => finish(true),
    onclick: (e) => e.stopPropagation(),
    onpointerdown: (e) => e.stopPropagation(),
  });
  // Focused once it is in the page.
  queueMicrotask(() => {
    input.focus();
    input.select();
  });
  return input;
}

/** Deletes images. Images in use stay: when some of them are, a question says so first. */
async function deleteImages(app, list) {
  const used = imagesInUse(app.doc);
  const inUse = list.filter((n) => used.has(n));
  if (inUse.length === list.length) {
    app.setStatus(inUse.length === 1 ? statusMessage('{name} is in use: remove its parts first', { name: inUse[0] }) : statusMessage('{count} image(s) are in use: remove their parts first', { count: inUse.length }));
    return;
  }
  if (inUse.length) {
    const ok = await askChoice({
      title: t('Delete {count} unused image(s)?', { count: list.length - inUse.length }),
      detail: t('Still used by parts, so kept ({used} of {count}):', { used: inUse.length, count: list.length }),
      list: inUse.slice(0, 8).concat(inUse.length > 8 ? [t('and {count} more', { count: inUse.length - 8 })] : []),
      choices: [{ label: t('Cancel'), value: false }, { label: t('Delete'), value: true, primary: true }],
    });
    if (!ok) return;
  }
  app.deleteImages(list);
  for (const n of list) if (!used.has(n)) picked.delete(n);
}

/** Deletes a folder with its images, after asking (images in use stay, with their folders). */
async function deleteFolder(app, path) {
  const inside = imagesUnder(app.doc.images, path);
  if (inside.length) {
    const used = imagesInUse(app.doc);
    const inUse = inside.filter((i) => used.has(i.name)).length;
    const ok = await askChoice({
      title: t('Delete “{folder}” and its {count} image(s)?', { folder: folderName(path), count: inside.length }),
      detail: inUse ? t('Images still used by parts stay in their folders ({count}).', { count: inUse }) : t('Undo brings them back.'),
      choices: [{ label: t('Cancel'), value: false }, { label: t('Delete'), value: true, primary: true }],
    });
    if (!ok) return;
  }
  app.deleteImageFolder(path);
  if (pickedFolder !== null && inFolder(pickedFolder, path)) pickedFolder = null;
  app.changed();
}

/** Picks the parts that show an image: the first one is selected, the status bar says how many. */
function showUsage(app, name) {
  const slots = slotsUsingImage(app.doc, name);
  if (!slots.length) return app.setStatus(statusMessage('{name} is not used by any part', { name }));
  app.select({ slot: slots[0] });
  const first = app.doc.slots[slots[0]].name;
  app.setStatus(slots.length === 1 ? statusMessage('{name} is shown by {slot}', { name, slot: first }) : joinStatus(statusMessage('{name} is shown by {count} parts', { name, count: slots.length }), ': ', slots.slice(0, 6).map((k) => app.doc.slots[k].name).join(', ')));
}

// ---- menus ----------------------------------------------------------------------------------------

function imageMenu(app, list, folders, x, y) {
  const doc = app.doc;
  const folderOf = (n) => doc.images.find((i) => i.name === n)?.folder ?? '';
  const allIn = (f) => list.every((n) => folderOf(n) === f);
  popupMenu(x, y, [
    { label: list.length > 1 ? t('New folder with {count} images', { count: list.length }) : t('New folder with this image'), shortcut: 'Ctrl+G', action: () => newFolderFromPicked(app) },
    { label: t('Move to folder…'), disabled: !folders.length, action: () => moveTo(app, list, folders) },
    // Only the folders used last (at most 5), so the menu stays short however many folders there are.
    ...recent.filter((f) => folders.includes(f) && !allIn(f)).map((f) => ({ label: t('Move to “{folder}”', { folder: f }), action: () => move(app, list, f) })),
    list.some((n) => folderOf(n)) ? { label: t('Take out of the folder'), action: () => move(app, list, '') } : null,
    list.length === 1 ? { label: t('Select the part that shows it'), action: () => showUsage(app, list[0]) } : null,
    'separator',
    { label: list.length > 1 ? t('Delete {count} images', { count: list.length }) : t('Delete image'), shortcut: 'Del', action: () => deleteImages(app, list) },
  ]);
}

function folderMenu(app, path, open, fold, x, y) {
  const n = imagesUnder(app.doc.images, path).length;
  popupMenu(x, y, [
    { label: t('New folder inside'), action: () => newFolder(app, path, []) },
    { label: t('Rename…'), shortcut: 'F2', action: () => startRename(app, path) },
    parentFolder(path) ? { label: t('Move out of “{folder}”', { folder: folderName(parentFolder(path)) }), action: () => app.moveImageFolder(path, parentFolder(parentFolder(path))) } : null,
    'separator',
    { label: t('Remove folder'), title: t('Removes the folder. What is in it moves up a level'), action: () => app.removeImageFolder(path) },
    { label: n ? t('Delete folder and its {count} images', { count: n }) : t('Delete folder'), shortcut: 'Del', action: () => deleteFolder(app, path) },
    'separator',
    colorMenu(app.doc.imageFolderColors?.[path] ?? null, (key) => {
      setFolderColor(app.doc, path, key);
      app.changed();
      app.commitHistory?.();
    }),
    'separator',
    { label: open ? t('Collapse') : t('Expand'), action: fold },
  ]);
}

/** Move to folder…: every folder, narrowed as you type. A new name makes a new folder. */
async function moveTo(app, list, folders) {
  const current = app.doc.images.find((i) => i.name === list[0])?.folder ?? '';
  const folder = await askText({
    title: t('Move {count} image(s) to a folder', { count: list.length }),
    detail: t('Pick a folder or type a new name. Use / for a folder inside another. Leave it empty to take the images out of their folder.'),
    value: current,
    okLabel: 'Move',
    suggestions: folders,
  });
  if (folder !== null) move(app, list, folder);
}

// ---- the filter bar -------------------------------------------------------------------------------

function filterBar(app, ui) {
  const search = h('input', {
    type: 'search',
    class: 'tree-search image-search',
    value: query,
    placeholder: t('Find an image or folder'),
    'aria-label': t('Find an image or folder'),
    spellcheck: false,
    // As with the bone filter: the tree redraws at once and the caret stays.
    oninput: (e) => {
      query = e.target.value;
      const caret = e.target.selectionStart;
      const box = ui.rerender()?.querySelector('.image-search');
      box?.focus();
      box?.setSelectionRange(caret, caret);
    },
    onkeydown: (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' && query) {
        query = '';
        ui.rerender()?.querySelector('.image-search')?.focus();
      }
    },
  });
  const unused = h('button', {
    type: 'button',
    class: `image-unused-toggle${unusedOnly ? ' on' : ''}`,
    'aria-pressed': unusedOnly ? 'true' : 'false',
    title: t('Show only the images no part uses'),
    onclick: () => {
      unusedOnly = !unusedOnly;
      app.changed();
    },
  }, uiIcon('filter', 'sm'), h('span', null, t('Unused')));
  return h('div', { class: 'image-filter' }, search, unused);
}

// ---- drag and drop --------------------------------------------------------------------------------
// Pointer events (like the bone and draw order drags), so it works the same in the desktop app.

/** Makes a row draggable: `{ images: () => names }` or `{ folder: path }`. */
function draggable(app, ui, rowEl, what) {
  rowEl.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0 || e.target.closest('input, button, .twisty')) return;
    drag = { app, ui, what, x: e.clientX, y: e.clientY, pointerId: e.pointerId, started: false, target: null, ghost: null, hoverAt: 0, scroll: 0 };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
  });
}

/** Where a drag over (x, y) would drop: { el, folder } ('' for the top), or null. */
function dropAt(d, x, y) {
  const el = document.elementFromPoint(x, y)?.closest('.image-folder[data-folder], [data-drop-folder]');
  if (!el) return null;
  const folder = el.dataset.folder ?? el.dataset.dropFolder ?? '';
  const doc = d.app.doc;
  if (d.what.folder !== undefined) {
    const p = d.what.folder;
    if (inFolder(folder, p) || parentFolder(p) === folder) return null;
  } else if (d.names.every((n) => (doc.images.find((i) => i.name === n)?.folder ?? '') === folder)) return null;
  return { el, folder };
}

function onMove(e) {
  const d = drag;
  if (!d || e.pointerId !== d.pointerId) return;
  if (!d.started) {
    if (Math.abs(e.clientX - d.x) < DRAG_START && Math.abs(e.clientY - d.y) < DRAG_START) return;
    d.started = true;
    d.names = d.what.images?.() ?? [];
    const text = d.what.folder !== undefined ? folderName(d.what.folder) : d.names.length === 1 ? d.names[0] : t('{count} images', { count: d.names.length });
    d.ghost = h('div', { class: 'image-drag-ghost' }, uiIcon(d.what.folder !== undefined ? 'folder' : 'image', 'sm'), h('span', null, text));
    document.body.append(d.ghost);
    document.body.classList.add('image-dragging');
    // Set directly: setStatus would redraw the tree under the drag.
    d.app.status = statusMessage('Drop on a folder to move it there, or on the Images title for the top.');
    autoScroll(d);
  }
  d.ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 8}px)`;
  d.px = e.clientX;
  d.py = e.clientY;
  const target = dropAt(d, e.clientX, e.clientY);
  if (target?.el !== d.target?.el) {
    d.target?.el.classList.remove('drop-target');
    target?.el.classList.add('drop-target');
    d.hoverAt = performance.now();
  }
  d.target = target;
}

/** While dragging: scrolls the tree near its top and bottom, and opens a folded folder rested on. */
function autoScroll(d) {
  const tick = () => {
    if (drag !== d) return;
    const box = document.querySelector('.tree-scroll');
    if (box && d.py !== undefined) {
      const r = box.getBoundingClientRect();
      const edge = 28;
      if (d.py < r.top + edge) box.scrollTop -= 8;
      else if (d.py > r.bottom - edge) box.scrollTop += 8;
    }
    const f = d.target?.folder;
    if (f && !openFolders.has(f) && performance.now() - d.hoverAt > OPEN_DELAY) {
      openFolders.add(f);
      d.ui.rerender();
      d.target = dropAt(d, d.px, d.py);
      d.target?.el.classList.add('drop-target');
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function onUp(e) {
  const d = drag;
  if (!d || e.pointerId !== d.pointerId) return;
  drag = null;
  window.removeEventListener('pointermove', onMove, true);
  window.removeEventListener('pointerup', onUp, true);
  window.removeEventListener('pointercancel', onUp, true);
  if (!d.started) return;
  d.ghost?.remove();
  document.body.classList.remove('image-dragging');
  d.target?.el.classList.remove('drop-target');
  // The press ends as a drag: the click it may end in (on the row) does not pick. Only that click:
  // a release elsewhere makes none, and the next real click must still work.
  const swallow = (c) => c.stopPropagation();
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
  d.app.setStatus('');
  if (e.type !== 'pointerup' || !d.target) return;
  const { folder } = d.target;
  if (d.what.folder !== undefined) {
    if (!d.app.moveImageFolder(d.what.folder, folder)) d.app.setStatus(statusMessage('That name is already used'));
    else touch(folder);
    return;
  }
  move(d.app, d.names, folder);
}
