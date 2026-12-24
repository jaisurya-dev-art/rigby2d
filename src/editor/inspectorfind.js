// SPDX-License-Identifier: MIT OR Apache-2.0
// The Inspector's Find box: hides the rows of a built panel that do not match. It works on the
// elements every panel is made of (headings, field grids, foldable sections), so a new field is found
// without registering it anywhere. Uses only plain element properties: tested under Node.

/** Class of what the search hides, and of a folded section it opens to show a match. */
const HIDDEN = 'find-hidden';
const OPENED = 'find-open';

/** Lowercase, without accents, so "posicion" finds "Posición". */
const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const has = (el, cls) => el.classList.contains(cls);
const tag = (el) => el.tagName.toUpperCase();

/** 1 for a panel's title (an empty one ends the part before it), 2 for a heading inside it, 0 for anything else. */
const headingLevel = (el) => (tag(el) === 'H2' ? 1 : tag(el) === 'STRONG' || has(el, 'section-title') ? 2 : 0);

const isGrid = (el) => has(el, 'grid') || has(el, 'ui-fields');

/** Whether `el` groups fields or headings, so its parts are searched one by one. */
const isGroup = (el) =>
  ['DIV', 'SECTION'].includes(tag(el)) && (isGrid(el) || has(el, 'ui-section') || [...el.children].some((c) => headingLevel(c) || isGroup(c)));

/** What a person would call `el`: its text and the names of its controls, not the options of a menu. */
export function nameOf(el) {
  if (tag(el) === 'SELECT') return el.getAttribute('aria-label') ?? '';
  const own = ['aria-label', 'placeholder'].map((a) => el.getAttribute(a) ?? '');
  const inside = [...el.childNodes].map((n) => (n.nodeType === 3 ? n.textContent : n.nodeType === 1 ? nameOf(n) : ''));
  const text = [...own, ...inside].filter(Boolean).join(' ').trim();
  return text || (el.getAttribute('title') ?? '');
}

/**
 * Shows only what matches `query` in `root`: every word must be in a field's name or in the headings
 * above it, and a heading that has them all keeps everything under it. Returns whether anything is
 * left (true for an empty query, which hides nothing).
 */
export function filterFields(root, query) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hit = (...texts) => {
    const text = plain(texts.join(' '));
    return words.every((w) => text.includes(w));
  };
  const show = (el, on) => el.classList.toggle(HIDDEN, !on);

  const filterGrid = (el, path) => {
    // A row is a label and what follows it, up to the next label.
    const rows = [];
    for (const c of el.children) {
      if (tag(c) === 'LABEL' || !rows.length) rows.push([]);
      rows.at(-1).push(c);
    }
    let any = false;
    for (const r of rows) {
      const on = hit(path, ...r.map(nameOf));
      for (const c of r) show(c, on);
      any ||= on;
    }
    return any;
  };

  const filterSection = (el, path) => {
    const [head, body] = el.children;
    const title = `${path} ${nameOf(head)}`;
    const any = hit(title) || filterList(body, title);
    if (any) el.classList.add(OPENED);
    return any;
  };

  const filterGroup = (el, path) => (isGrid(el) ? filterGrid(el, path) : has(el, 'ui-section') ? filterSection(el, path) : filterList(el, path));

  const filterList = (el, path) => {
    let any = false;
    let heads = [];
    for (const c of el.children) {
      const level = headingLevel(c);
      if (level) {
        heads = [...heads.filter((x) => x.level < level), { level, el: c, name: nameOf(c) }];
        show(c, false);
        continue;
      }
      // A foldable section has its own title: it is not under the small heading before it.
      if (has(c, 'ui-section')) heads = heads.filter((x) => x.level < 2);
      const above = [path, ...heads.map((x) => x.name)].join(' ');
      const on = tag(c) !== 'HR' && (hit(above) || (isGroup(c) ? filterGroup(c, above) : hit(above, nameOf(c))));
      show(c, on);
      if (!on) continue;
      any = true;
      for (const x of heads) show(x.el, x.name !== '');
    }
    return any;
  };

  return filterList(root, '');
}
