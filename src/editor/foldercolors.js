// SPDX-License-Identifier: MIT OR Apache-2.0
// Folder colors for the tree's slot groups and image folders, like layer colors in Photoshop: a
// small fixed set, saved by key in the work file. Editor only: exports never see them.

import { t } from './i18n.js';
import { submenuItem } from './widgets.js';

/** The colors, in menu order: key, label, swatch (tokens in style.css). */
const COLORS = [
  ['red', () => t('Red'), 'var(--folder-red)'],
  ['orange', () => t('Orange'), 'var(--folder-orange)'],
  ['yellow', () => t('Yellow'), 'var(--folder-yellow)'],
  ['green', () => t('Green'), 'var(--folder-green)'],
  ['blue', () => t('Blue'), 'var(--folder-blue)'],
  ['purple', () => t('Purple'), 'var(--folder-purple)'],
  ['gray', () => t('Gray'), 'var(--folder-gray)'],
];

/** The CSS color of a key, or null. */
export const colorCss = (key) => COLORS.find((c) => c[0] === key)?.[2] ?? null;

/** Tints a row: its folder icon (folder rows) or a bar at its left edge (rows in the folder). */
export function tintRow(el, key) {
  const css = colorCss(key);
  if (!css) return el;
  el.style.setProperty('--folder-color', css);
  el.classList.add('tinted');
  return el;
}

/** The Color submenu: None and the swatches, the current one checked. `apply(key | null)`. */
export function colorMenu(current, apply) {
  return submenuItem(t('Color'), () => [
    { label: t('None'), checked: !current, action: () => apply(null) },
    ...COLORS.map(([key, label, css]) => ({ label: label(), swatch: css, checked: current === key, action: () => apply(key) })),
  ]);
}
