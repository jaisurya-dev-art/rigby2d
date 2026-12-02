// SPDX-License-Identifier: MIT OR Apache-2.0
// Every <select> in the editor opens as the editor's own popup menu (the look of the menu bar's
// menus) instead of the system list. The closed control stays a native <select>, so its value,
// change events, keyboard focus and styling work as before, in every window and dialog.
import { icon } from './icons.js';

let open = null;

/** The entries of a select, with option groups as headings. */
function entries(select) {
  const out = [];
  for (const child of select.children) {
    if (child.tagName === 'OPTGROUP') {
      out.push({ heading: child.label });
      for (const o of child.children) if (o.tagName === 'OPTION') out.push({ option: o });
    } else if (child.tagName === 'OPTION') out.push({ option: child });
  }
  // A placeholder ("Choose…") is not a choice.
  return out.filter((e) => !e.option || !(e.option.hidden || (e.option.disabled && e.option.value === '')));
}

export function closeDropdown({ focus = false } = {}) {
  if (!open) return;
  const { select, menu, frame } = open;
  open = null;
  cancelAnimationFrame(frame);
  menu.remove();
  select.removeAttribute('aria-expanded');
  if (focus && select.isConnected) select.focus({ preventScroll: true });
}

export function isDropdownOpen() {
  return open !== null;
}

function pick(button) {
  if (!open || !button || button.disabled) return;
  const { select } = open;
  const value = button.dataset.value;
  closeDropdown({ focus: true });
  if (select.value === value) return;
  select.value = value;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function setActive(index) {
  const { buttons } = open;
  if (!buttons.length) return;
  open.index = Math.max(0, Math.min(buttons.length - 1, index));
  buttons.forEach((b, i) => b.classList.toggle('hot', i === open.index));
  buttons[open.index].scrollIntoView({ block: 'nearest' });
}

/** Moves to the next choice that is not disabled, in steps of `dir`. */
function step(dir, from = open.index) {
  const { buttons } = open;
  for (let i = from + dir; i >= 0 && i < buttons.length; i += dir) {
    if (!buttons[i].disabled) return setActive(i);
  }
}

function place(select, menu) {
  const r = select.getBoundingClientRect();
  menu.style.minWidth = `${Math.ceil(r.width)}px`;
  const below = window.innerHeight - r.bottom - 6;
  const above = r.top - 6;
  const up = menu.scrollHeight > below && above > below;
  menu.style.maxHeight = `${Math.max(80, up ? above : below)}px`;
  const height = menu.offsetHeight;
  menu.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - menu.offsetWidth - 4))}px`;
  menu.style.top = `${up ? r.top - height - 2 : r.bottom + 2}px`;
}

export function openDropdown(select) {
  closeDropdown();
  const items = entries(select);
  const buttons = [];
  const menu = document.createElement('div');
  menu.className = 'popup dropdown-popup';
  menu.setAttribute('role', 'listbox');
  for (const e of items) {
    if (e.heading !== undefined) {
      const head = document.createElement('div');
      head.className = 'menu-heading';
      head.textContent = e.heading;
      menu.append(head);
      continue;
    }
    const o = e.option;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'item';
    b.tabIndex = -1;
    b.disabled = o.disabled || o.parentElement?.disabled === true;
    b.dataset.value = o.value;
    b.setAttribute('role', 'option');
    if (o.title) b.title = o.title;
    const selected = o.selected;
    b.setAttribute('aria-selected', String(selected));
    const label = document.createElement('span');
    label.className = 'item-label';
    const check = document.createElement('span');
    check.className = 'item-check';
    if (selected) check.append(icon('check', 14));
    const text = document.createElement('span');
    text.textContent = o.textContent;
    label.append(check, text);
    b.append(label);
    b.addEventListener('click', () => pick(b));
    b.addEventListener('pointermove', () => {
      if (!b.disabled && open && open.buttons[open.index] !== b) setActive(buttons.indexOf(b));
    });
    buttons.push(b);
    menu.append(b);
  }
  // Clicks inside the list are not clicks away from a menu or popover it was opened from.
  menu.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
  });
  document.body.append(menu);
  place(select, menu);
  select.setAttribute('aria-expanded', 'true');
  open = { select, menu, buttons, index: -1, typed: '', typedAt: 0, frame: 0 };
  const current = buttons.findIndex((b) => b.getAttribute('aria-selected') === 'true');
  if (current >= 0) setActive(current);
  else step(1, -1);
  // The select can go away under the list (a panel redraw): the list goes with it.
  const watch = () => {
    if (!open) return;
    if (!open.select.isConnected) return closeDropdown();
    open.frame = requestAnimationFrame(watch);
  };
  open.frame = requestAnimationFrame(watch);
}

const opens = (select) => select instanceof HTMLSelectElement && !select.disabled && !select.multiple && select.size <= 1;

function onPointerDown(e) {
  if (open && open.menu.contains(e.target)) return;
  const select = e.target.closest?.('select');
  if (select && opens(select) && e.button === 0) {
    e.preventDefault();
    const again = open?.select === select;
    closeDropdown();
    select.focus({ preventScroll: true });
    if (!again) openDropdown(select);
    return;
  }
  closeDropdown();
}

function typeAhead(e) {
  const now = performance.now();
  open.typed = now - open.typedAt < 800 ? open.typed + e.key.toLowerCase() : e.key.toLowerCase();
  open.typedAt = now;
  const { buttons } = open;
  const n = buttons.length;
  const start = open.typed.length === 1 ? open.index + 1 : open.index;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (!buttons[i].disabled && buttons[i].textContent.trim().toLowerCase().startsWith(open.typed)) return setActive(i);
  }
}

function onKeyDown(e) {
  if (open) {
    const handled = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (e.key === 'ArrowDown') step(1);
    else if (e.key === 'ArrowUp') step(-1);
    else if (e.key === 'Home') step(1, -1);
    else if (e.key === 'End') step(-1, open.buttons.length);
    else if (e.key === 'PageDown') setActive(open.index + 8);
    else if (e.key === 'PageUp') setActive(open.index - 8);
    else if (e.key === 'Enter' || (e.key === ' ' && !open.typed)) pick(open.buttons[open.index]);
    else if (e.key === 'Escape') closeDropdown({ focus: true });
    else if (e.key === 'Tab') return closeDropdown();
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) typeAhead(e);
    else return;
    return handled();
  }
  const select = e.target;
  if (!opens(select)) return;
  if (e.key === ' ' || e.key === 'Enter' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))) {
    e.preventDefault();
    e.stopImmediatePropagation();
    openDropdown(select);
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  // Capture on the window: before dialogs (Escape) and shortcuts see the key, before the system list opens.
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('mousedown', (e) => {
    if (e.button === 0 && e.target.closest?.('select') && opens(e.target.closest('select'))) e.preventDefault();
  }, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('blur', () => closeDropdown());
  window.addEventListener('resize', () => closeDropdown());
  window.addEventListener('scroll', (e) => {
    if (open && !open.menu.contains(e.target)) closeDropdown();
  }, true);
}
