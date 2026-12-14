// SPDX-License-Identifier: MIT OR Apache-2.0
// Desktop: keeps the editor window on the screen. Maximizing a window that is still hidden doesn't
// always take (macOS), and a window bigger than a small display runs off its edge and under the
// Dock or taskbar, cutting off the right side of the editor.

import { PhysicalPosition, PhysicalSize } from '@tauri-apps/api/dpi';
import { currentMonitor, monitorFromPoint } from '@tauri-apps/api/window';

/** The part of rectangle `win` ({ x, y, w, h }) inside `area`, or null when it already fits. */
export function fitRect(win, area) {
  const fits = win.x >= area.x && win.y >= area.y && win.x + win.w <= area.x + area.w && win.y + win.h <= area.y + area.h;
  if (fits) return null;
  const w = Math.min(win.w, area.w);
  const h = Math.min(win.h, area.h);
  const x = Math.min(Math.max(win.x, area.x), area.x + area.w - w);
  const y = Math.min(Math.max(win.y, area.y), area.y + area.h - h);
  return { x, y, w, h };
}

/** Shows `win` maximized, then moves and shrinks it into its monitor's work area if it sticks out. */
export async function showOnScreen(win) {
  if (!win) return;
  await win.maximize().catch(() => {});
  await win.show();
  await win.maximize().catch(() => {});
  try {
    const pos = await win.outerPosition();
    const size = await win.outerSize();
    // The monitor under the window's centre: the splash calls this for the editor window, and
    // currentMonitor() answers for the window running the code.
    const monitor = (await monitorFromPoint(pos.x + size.width / 2, pos.y + size.height / 2).catch(() => null)) ?? (await currentMonitor());
    const area = monitor?.workArea;
    if (!area) return;
    const fit = fitRect({ x: pos.x, y: pos.y, w: size.width, h: size.height }, { x: area.position.x, y: area.position.y, w: area.size.width, h: area.size.height });
    if (!fit) return;
    if (await win.isMaximized()) await win.unmaximize();
    await win.setSize(new PhysicalSize(fit.w, fit.h));
    await win.setPosition(new PhysicalPosition(fit.x, fit.y));
  } catch {
    // Keeping the window on screen is a convenience: a platform without monitor info keeps it as is.
  }
}
