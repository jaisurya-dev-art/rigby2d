// SPDX-License-Identifier: MIT OR Apache-2.0
// Small DOM helpers: element builder, draggable number fields and popup menus.
import { icon } from './icons.js';
import { closeDropdown } from './dropdown.js';

/** Shared widget state: panels are not rebuilt while a value is being dragged. */
export const widgetState = { dragging: false };

/** Creates an element. Props starting with `on` become listeners; known DOM properties are set directly. */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else if (v === false) continue;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

const round = (v, decimals) => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};

/**
 * A number field edited by dragging horizontally, or by clicking to type a value.
 * `onChange(value)` is called for every change.
 */
export function dragValue(value, onChange, opts = {}) {
  const { speed = 1, prefix = '', suffix = '', decimals = 2, min = -Infinity, max = Infinity, disabled = false, format = null, parse = parseFloat } = opts;
  const clamp = (v) => Math.min(max, Math.max(min, v));
  // `format` shows the value; `parse` reads what is typed (both optional).
  const fmt = (v) => (format ? format(v) : `${prefix}${round(v, decimals)}${suffix}`);
  let cur = value;
  const input = h('input', { class: 'drag', type: 'text', readOnly: true, disabled, value: fmt(cur), spellcheck: false });
  let startX = null;
  let startValue = 0;
  let moved = false;

  input.addEventListener('pointerdown', (e) => {
    if (!input.readOnly || disabled || e.button !== 0) return;
    e.preventDefault();
    startX = e.clientX;
    startValue = cur;
    moved = false;
    input.setPointerCapture(e.pointerId);
    widgetState.dragging = true;
  });
  input.addEventListener('pointermove', (e) => {
    if (startX === null) return;
    const dx = e.clientX - startX;
    if (!moved && Math.abs(dx) < 2) return;
    moved = true;
    const fine = e.shiftKey ? 0.1 : 1;
    cur = clamp(round(startValue + dx * speed * fine, decimals));
    input.value = fmt(cur);
    onChange(cur);
  });
  const edit = () => {
    input.readOnly = false;
    input.value = String(round(cur, decimals));
    input.select();
  };
  const end = () => {
    if (startX === null) return;
    startX = null;
    widgetState.dragging = false;
    if (!moved) {
      edit();
      input.focus();
    }
  };
  input.addEventListener('pointerup', end);
  input.addEventListener('pointercancel', end);
  // Keyboard focus (Tab, Shift+Tab) starts editing right away, like a click.
  input.addEventListener('focus', () => {
    if (input.readOnly && !disabled && startX === null) edit();
  });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') {
      input.value = String(cur);
      input.blur();
    }
  });
  input.addEventListener('blur', () => {
    if (input.readOnly) return;
    input.readOnly = true;
    const v = parse(input.value);
    if (Number.isFinite(v) && clamp(v) !== cur) {
      cur = clamp(v);
      onChange(cur);
    }
    input.value = fmt(cur);
  });
  return input;
}

/** A text field; Enter confirms. */
export function textField(value, onInput, { disabled = false, width, placeholder } = {}) {
  const input = h('input', { type: 'text', value, disabled, placeholder, spellcheck: false, style: width ? { width } : undefined });
  input.addEventListener('input', () => onInput(input.value));
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' || e.key === 'Escape') input.blur();
  });
  return input;
}

/** A <select>; `options` is a list of [value, label]. Values are compared as strings. */
export function select(options, value, onChange, { disabled = false, placeholder, tut = null } = {}) {
  const el = h(
    'select',
    { disabled, 'data-tut': tut },
    placeholder ? h('option', { value: '', disabled: true }, placeholder) : null,
    options.map(([v, label]) => h('option', { value: String(v) }, label)),
  );
  el.value = placeholder && value === undefined ? '' : String(value);
  el.addEventListener('change', () => {
    const picked = options.find(([v]) => String(v) === el.value);
    el.blur();
    if (picked) onChange(picked[0]);
  });
  return el;
}

let openMenu = null;

export function closeMenu() {
  closeDropdown();
  if (openMenu) {
    openMenu.remove();
    openMenu = null;
  }
}

/** Builds one popup entry: a separator, a raw DOM node, or a { label, shortcut, disabled, action } item. */
function menuEntry(it) {
  if (it === 'separator') return h('div', { class: 'sep' });
  if (it instanceof Node) return it;
  return h(
    'button',
    {
      class: `item${it.class ? ` ${it.class}` : ''}`,
      'data-tut': `item:${it.label}`,
      title: it.title ?? null,
      disabled: !!it.disabled,
      onclick: () => {
        it.onpreview?.(false);
        closeMenu();
        it.action();
      },
      // `onpreview(on)`: called as the pointer enters and leaves the item, to preview what it does.
      onpointerenter: it.onpreview ? () => it.onpreview(true) : null,
      onpointerleave: it.onpreview ? () => it.onpreview(false) : null,
    },
    // `checked` (true or false): the item is a choice; the current one shows a check.
    // `swatch` (a CSS color): a small color dot before the label.
    it.checked === undefined ? h('span', null, it.label) : h('span', { class: 'item-label' }, h('span', { class: 'item-check' }, it.checked ? icon('check', 14) : null), it.swatch ? h('span', { class: 'menu-swatch', style: { background: it.swatch } }) : null, it.label),
    it.shortcut ? h('span', { class: 'shortcut' }, it.shortcut) : null,
  );
}

/**
 * A menu entry that opens a nested popup to its right (on hover or click). `items` is a list like
 * popupMenu's, or a function returning one (built fresh each time it opens, so it can show live
 * state). The child popup lives inside this entry, so the outside-click logic keeps it open.
 */
/** An on/off menu item: a checkbox and its label, with the shortcut on the right (the menu stays open). */
export function checkItem(label, checked, onChange, { shortcut = null, title = null } = {}) {
  const box = h('input', { type: 'checkbox', checked, onchange: () => onChange(box.checked) });
  return h('label', { class: 'item check-item', title }, h('span', { class: 'item-label' }, box, label), shortcut ? h('span', { class: 'shortcut' }, shortcut) : null);
}

/** A small heading over a group of menu items (not clickable). */
export function menuHeading(text) {
  return h('div', { class: 'menu-heading', role: 'presentation' }, text);
}

/** A line of muted explanation under the menu item before it (not clickable). */
export function menuNote(text) {
  return h('div', { class: 'menu-note', role: 'presentation' }, text);
}

export function submenuItem(label, items, { title } = {}) {
  const btn = h('button', { class: 'item submenu', title: title ?? null, 'aria-label': label, 'aria-expanded': 'false' }, h('span', null, label), h('span', { class: 'shortcut submenu-arrow' }, icon('chevron-right', 14)));
  // Kept for command search (commandsearch.js), which lists the items of every submenu too.
  btn.submenuLabel = label;
  btn.submenuItems = items;
  let child = null;
  let detach;
  const closeChild = () => {
    detach?.();
    detach = null;
    child?.remove();
    child = null;
    btn.setAttribute('aria-expanded', 'false');
  };
  const open = () => {
    if (child) return;
    child = h('div', { class: 'popup submenu-popup' }, (typeof items === 'function' ? items() : items).filter(Boolean).map(menuEntry));
    btn.append(child);
    btn.setAttribute('aria-expanded', 'true');
    const r = btn.getBoundingClientRect();
    // Opens to the right of its menu, or to the left when there is no room: never over the menu itself.
    const menuBox = (btn.closest('.popup') ?? btn).getBoundingClientRect();
    const w = child.offsetWidth;
    const right = menuBox.right - 2;
    const left = menuBox.left - w + 2;
    const x = right + w <= window.innerWidth - 4 || left < 4 ? Math.min(right, window.innerWidth - w - 4) : left;
    child.style.left = `${Math.max(0, x)}px`;
    child.style.top = `${Math.max(0, Math.min(r.top - 4, window.innerHeight - child.offsetHeight - 4))}px`;
    const parent = btn.closest('.popup');
    const onSibling = (e) => {
      const it = e.target.closest('.item');
      if (it && it !== btn && !btn.contains(it)) closeChild();
    };
    parent?.addEventListener('pointerover', onSibling);
    parent?.addEventListener('focusin', onSibling);
    detach = () => {
      parent?.removeEventListener('pointerover', onSibling);
      parent?.removeEventListener('focusin', onSibling);
    };
  };
  btn.addEventListener('pointerenter', open);
  btn.addEventListener('keydown', (e) => {
    // Horizontal arrows belong to the bone size slider while it has focus.
    if (e.target.type === 'range' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.stopPropagation();
      return;
    }
    if (e.target === btn && e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      open();
      child.querySelector('button.item:enabled, input:enabled')?.focus();
    } else if (child && e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      closeChild();
      btn.focus();
    }
  });
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    open();
  });
  return btn;
}

/**
 * Shows a popup menu at screen position (x, y). Items are { label, shortcut, disabled, action }
 * or 'separator' or a DOM node (e.g. submenuItem).
 */
export function popupMenu(x, y, items) {
  closeMenu();
  const menu = h('div', { class: 'popup' }, items.filter(Boolean).map(menuEntry));
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(0, Math.min(x, window.innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(0, Math.min(y, window.innerHeight - r.height - 4))}px`;
  openMenu = menu;
  return menu;
}

export function isMenuOpen() {
  return openMenu !== null;
}

window.addEventListener('pointerdown', (e) => {
  // The colour picker floats outside the popup it was opened from (onion skin, guides): not a click away.
  if (openMenu && !openMenu.contains(e.target) && !e.target.closest?.('.menu-title, .cp-popover')) closeMenu();
});
