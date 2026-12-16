// SPDX-License-Identifier: MIT OR Apache-2.0
// Drag-and-drop reordering for the Draw order list. While a row is dragged, a side viewer
// shows the slot being moved between the two slots it will sit between once dropped, so the
// resulting stacking (front at the top, back at the bottom) is visible before releasing.

import { h, widgetState } from './widgets.js';
import { t } from './i18n.js';
import { groupOf, groupSlots, placeSlots, ungroupSlots } from './slotgroups.js';

const EDGE_SCROLL = 28; // px from the tree's top or bottom where a drag scrolls it

const THUMB = 52; // preview thumbnail size, px
const START = 6; // pointer travel before a click turns into a drag, px (a shaky click stays a click)

/**
 * Glow colour per role, one source of truth for the viewport render and the preview card so they
 * match: a distinct hue tells the three images apart (drawn in front / moving / drawn behind).
 */
export const GLOW_COLORS = {
  above: 'rgb(95,220,130)', // ends up drawn in front (top cell)
  dragged: 'rgb(95,185,255)', // the slot being moved (middle cell)
  below: 'rgb(255,165,90)', // ends up drawn behind (bottom cell)
};

let drag = null; // the active gesture, or null when idle

/**
 * Wires pointer-drag reordering onto a slot row in the Draw order list.
 * `handle` is the slot row element, `from` its draw-order index, `n` the slot count. A group's
 * folder row passes `group` (and its frontmost slot as `from`): the whole group moves.
 * The row keeps its own `onclick` for selection: a press that does not travel stays a click.
 */
export function dragOrderRow(app, handle, from, n, group = null) {
  // A detached panel has no image pixels until it asks for them: warm this slot's image now so its
  // thumbnail is ready for the first drag (a no-op in the editor window, where images are loaded).
  const setup = app.doc.slots[from]?.attachment;
  const warm = setup ? app.doc.attachment(from, setup) : null;
  if (warm && warm.image) app.ensureImage(warm.image);

  handle.addEventListener('pointerdown', (e) => {
    // Pointer capture redirects the click to the row. Leave folder controls to their buttons.
    if (drag || e.button !== 0 || n < 2 || e.target.closest('button, .twisty')) return;
    drag = { app, from, n, group, handle, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, started: false };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onUp);
  handle.addEventListener('pointercancel', onUp);
}

function onMove(e) {
  const d = drag;
  if (!d) return;
  if (!d.started) {
    if (Math.abs(e.clientX - d.startX) < START && Math.abs(e.clientY - d.startY) < START) return;
    startDrag(d);
  }
  d.y = e.clientY;
  update(d, e.clientY);
}

/** While dragging near the tree's top or bottom edge, it scrolls, and the drop follows. */
function autoScroll(d) {
  const tick = () => {
    if (drag !== d || !d.started) return;
    const box = d.list.closest('.tree-scroll, .scroll');
    if (box && d.y !== undefined) {
      const r = box.getBoundingClientRect();
      const step = d.y < r.top + EDGE_SCROLL ? -8 : d.y > r.bottom - EDGE_SCROLL ? 8 : 0;
      if (step) {
        const was = box.scrollTop;
        box.scrollTop += step;
        if (box.scrollTop !== was) update(d, d.y);
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function onUp(e) {
  const d = drag;
  if (!d) return;
  try {
    d.handle.releasePointerCapture(d.pointerId);
  } catch {
    /* capture may already be gone */
  }
  if (d.started) {
    const drop = computeDrop(d, e.clientY);
    cleanup(d);
    const doc = d.app.doc;
    const before = doc.slots.map((s) => s.name).join('\n') + JSON.stringify(doc.slotGroups);
    const name = doc.slots[d.from].name;
    const into = drop.into ? doc.slotGroups.find((g) => g.name === drop.into) : null;
    if (drop.still) {
      // Let go where it started: nothing moves, and it stays in its group.
    } else if (into && d.group) {
      // A folder dropped on a folder goes inside it, at its front.
      const moving = doc.slotGroups.find((g) => g.name === d.group);
      if (moving) moving.parent = into.name;
      const members = groupSlots(doc, into).filter((i) => !d.moving.includes(i));
      placeSlots(doc, d.moving, members.length ? members[members.length - 1] : null);
    } else if (into) {
      // A slot dropped on a folder joins it, at its front.
      ungroupSlots(doc, [d.from]);
      into.slots.push(name);
      const members = groupSlots(doc, into).filter((i) => i !== doc.slotIndex(name));
      if (members.length) placeSlots(doc, [doc.slotIndex(name)], members[members.length - 1]);
    } else if (d.group) {
      // Moving a nested folder outside its parent promotes it to the root.
      const moving = doc.slotGroups.find((g) => g.name === d.group);
      if (moving?.parent) delete moving.parent;
    } else {
      // Dropped among a group's slots: it joins that group; anywhere else: it leaves its group.
      const join = drop.join ? doc.slotGroups.find((g) => g.name === drop.join) : null;
      if (groupOf(doc, d.from) !== join) {
        ungroupSlots(doc, [d.from]);
        join?.slots.push(name);
      }
    }
    if (!drop.still && !into) placeSlots(doc, d.moving, drop.below);
    if (doc.slots.map((s) => s.name).join('\n') + JSON.stringify(doc.slotGroups) !== before) {
      d.app.select({ slot: doc.slotIndex(name) });
    } else {
      d.app.changed(); // nothing moved: just rebuild the frozen panel
    }
    // Swallow the click this drag would otherwise fire, so it does not re-select. `once`
    // removes it when that click lands; the timeout removes it if the browser fires no click,
    // so it can never eat a later, unrelated click.
    const docu = d.handle.ownerDocument;
    const swallow = (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    docu.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => docu.removeEventListener('click', swallow, true), 400);
  }
  drag = null;
}

function startDrag(d) {
  d.started = true;
  widgetState.dragging = true; // freeze the panel rebuild for the whole gesture
  d.list = d.handle.closest('.order-list');
  d.rows = [...d.list.querySelectorAll('.order-row')]; // visual order, top (front) to bottom (back)
  const doc = d.app.doc;
  const g = d.group ? doc.slotGroups.find((x) => x.name === d.group) : null;
  d.moving = g ? groupSlots(doc, g) : [d.from];
  d.handle.closest('.order-row').classList.add('dragging');
  // The rows that move: the dragged one, and for a folder every row under it.
  const own = d.handle.closest('.order-row');
  const at = d.rows.indexOf(own);
  let end = at;
  if (d.group) {
    const names = new Set(d.moving.map((i) => String(i)));
    const groups = new Set(doc.slotGroups.filter((x) => groupSlots(doc, x).every((i) => d.moving.includes(i))).map((x) => x.name));
    while (end + 1 < d.rows.length && (names.has(d.rows[end + 1].dataset.slot) || groups.has(d.rows[end + 1].dataset.group))) end++;
  }
  d.span = [at, end];
  autoScroll(d);
  const body = d.handle.ownerDocument.body;
  d.line = h('div', { class: 'order-dropline' });
  d.viewer = h('div', { class: 'order-viewer' });
  body.append(d.line, d.viewer);
}

/**
 * Maps the pointer to an insertion gap and the resulting neighbours. Rows are top (front) to bottom
 * (back): slot rows (data-slot, data-member when in a group) and group folder rows (data-group).
 * The rows being moved are left out, so they never appear as their own neighbours. Returns `above`
 * and `below` (the slots drawn just in front of and behind the drop, or null), and `join`, the
 * group whose slots the drop lands among.
 */
function computeDrop(d, y) {
  const rows = d.rows;
  const doc = d.app.doc;
  // On the middle of another folder's row: into that folder (not into itself or one inside it).
  for (const el of rows) {
    if (el.dataset.group === undefined) continue;
    const r = el.getBoundingClientRect();
    if (y < r.top + r.height * 0.25 || y > r.bottom - r.height * 0.25) continue;
    const g = doc.slotGroups.find((x) => x.name === el.dataset.group);
    if (!g || el.dataset.group === d.group || (d.group && insideOf(doc, g, d.group))) break;
    return { gf: -1, above: null, below: null, join: null, into: g.name, row: el };
  }
  let gf = rows.length; // full gap: below everything by default
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k].getBoundingClientRect();
    if (y < r.top + r.height / 2) {
      gf = k;
      break;
    }
  }
  const moving = new Set(d.moving);
  // Each row as the slots it stands for (a folder row: its group's slots), without the moving ones.
  const entries = rows.map((el, k) => {
    let slots;
    if (el.dataset.group !== undefined) {
      const g = doc.slotGroups.find((x) => x.name === el.dataset.group);
      slots = el.dataset.group === d.group || !g ? [] : groupSlots(doc, g);
    } else slots = [+el.dataset.slot];
    slots = slots.filter((s) => !moving.has(s));
    return { k, slots, member: el.dataset.member ?? null };
  }).filter((e) => e.slots.length);
  const rest = entries.filter((e) => e.k < gf);
  const after = entries.filter((e) => e.k >= gf);
  const aboveEntry = rest.length ? rest[rest.length - 1] : null;
  const belowEntry = after.length ? after[0] : null;
  const above = aboveEntry ? aboveEntry.slots[0] : null; // its backmost slot
  const below = belowEntry ? belowEntry.slots[belowEntry.slots.length - 1] : null; // its frontmost
  const join = belowEntry?.member ?? null;
  // A gap next to the moving rows themselves puts them back where they were.
  const still = !!d.span && gf >= d.span[0] && gf <= d.span[1] + 1;
  return { gf, above, below, join, still };
}

/** True when group `g` sits inside the group named `outer` (at any depth). */
function insideOf(doc, g, outer) {
  for (let k = 0, p = g.parent; p && k < 64; k++) {
    if (p === outer) return true;
    p = doc.slotGroups.find((x) => x.name === p)?.parent;
  }
  return false;
}

function update(d, y) {
  const drop = computeDrop(d, y);
  const { gf, above, below } = drop;
  const lr = d.list.getBoundingClientRect();
  const win = d.handle.ownerDocument.defaultView;
  // Onto a folder: the folder lights up instead of a line between rows.
  for (const el of d.list.querySelectorAll('.order-row.drop-target')) if (el !== drop.row) el.classList.remove('drop-target');
  if (drop.into) {
    drop.row.classList.add('drop-target');
    d.line.style.display = 'none';
    d.app.setImageGlow({ above: null, dragged: d.from, below: null });
    d.viewer.style.display = 'none';
    return;
  }
  d.line.style.display = '';

  // Glow the same three images in the viewport (shared, so it shows even with the Tree detached).
  d.app.setImageGlow({ above, dragged: d.from, below });

  // Insertion line across the list at the chosen gap.
  const lineY = gf === 0 ? d.rows[0].getBoundingClientRect().top : d.rows[gf - 1].getBoundingClientRect().bottom;
  Object.assign(d.line.style, { left: `${lr.left + 2}px`, width: `${lr.width - 4}px`, top: `${lineY}px` });

  // Side viewer: in front (top), the moving slot (middle), behind (bottom).
  const pose = d.app.pose();
  d.viewer.replaceChildren(
    h('div', { class: 'ov-cap' }, t('▲ In front')),
    cell(d.app, pose, above, 'above'),
    h('div', { class: 'ov-seam' }),
    cell(d.app, pose, d.from, 'dragged'),
    h('div', { class: 'ov-seam' }),
    cell(d.app, pose, below, 'below'),
    h('div', { class: 'ov-cap' }, t('▼ Behind')),
  );

  placeViewer(d, y, lr, win);
}

// Viewer placement, in px.
const GAP = 12; // space between the viewer and the list
const EDGE = 8; // keep this clear of the window edges
const FULL = 148; // the viewer's natural width (matches the CSS)
const MIN = 100; // below this it is unreadable, so hide it instead
const NAMES = 150; // width the row names are assumed to take before the overlay may start

/**
 * Parks the viewer near the list. First choice is the full card in the gutter beside the list
 * (right, else left): this is the docked panel, with the canvas or another panel alongside.
 * A detached panel fills its own window and has no gutter: there the names sit at the left, so
 * the viewer overlays the empty strip to their right, anchored a fixed distance from the rows
 * (never flung to the window edge) and shrunk to fit, or hidden when even that is too narrow,
 * leaving the insertion line to show the drop.
 */
function placeViewer(d, y, lr, win) {
  const v = d.viewer;
  const winW = win.innerWidth;
  let width = FULL;
  let x;
  if (winW - EDGE - (lr.right + GAP) >= FULL) {
    x = lr.right + GAP; // gutter on the right
  } else if (lr.left - GAP - EDGE >= FULL) {
    x = lr.left - FULL - GAP; // gutter on the left
  } else {
    x = lr.left + NAMES + GAP; // no gutter: overlay the empty strip past the names
    if (x + width > winW - EDGE) width = winW - EDGE - x;
    if (width < MIN) {
      v.style.display = 'none';
      return;
    }
  }
  v.style.display = '';
  v.style.width = `${width}px`;
  const vh = v.getBoundingClientRect().height;
  const top = Math.max(EDGE, Math.min(y - vh / 2, win.innerHeight - vh - EDGE));
  Object.assign(v.style, { left: `${Math.max(EDGE, x)}px`, top: `${top}px` });
}

function cell(app, pose, slot, role) {
  if (slot == null) {
    return h(
      'div',
      { class: `ov-cell ov-empty ov-${role}` },
      h('span', { class: 'ov-empty-icon' }, '∅'),
      h('span', { class: 'ov-empty-text' }, role === 'above' ? t('Nothing in front') : t('Nothing behind')),
    );
  }
  const name = app.doc.slots[slot].name;
  const canvas = thumb(app, pose, slot);
  // A left bar in the cell's glow colour, so the card is a legend for the viewport glow.
  return h(
    'div',
    { class: `ov-cell ov-${role}`, style: { borderLeft: `3px solid ${GLOW_COLORS[role]}` } },
    h('div', { class: 'ov-thumb' }, canvas ?? h('span', { class: 'ov-noimg' }, '▣')),
    h('div', { class: 'ov-name', title: name }, name),
  );
}

/** A square thumbnail of a slot's visible attachment, or null when it has no image. */
function thumb(app, pose, slot) {
  const doc = app.doc;
  const name = pose.attachment[slot] ?? doc.slots[slot].attachment;
  const att = name ? doc.attachment(slot, name) : null;
  if (!att || !att.image) return null;
  const src = app.images.get(att.image);
  if (!src || !src.width || !src.height) {
    app.ensureImage(att.image); // detached panel: pull the pixels from the editor; it redraws on arrival
    return null;
  }
  const c = document.createElement('canvas');
  c.width = THUMB;
  c.height = THUMB;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  const s = Math.min(THUMB / src.width, THUMB / src.height);
  const w = src.width * s;
  const hgt = src.height * s;
  ctx.drawImage(src, (THUMB - w) / 2, (THUMB - hgt) / 2, w, hgt);
  return c;
}

function cleanup(d) {
  for (const el of d.list?.querySelectorAll('.order-row.drop-target') ?? []) el.classList.remove('drop-target');
  d.line?.remove();
  d.viewer?.remove();
  d.handle.closest('.order-row')?.classList.remove('dragging');
  d.app.setImageGlow(null);
  widgetState.dragging = false;
}
