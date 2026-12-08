// SPDX-License-Identifier: MIT OR Apache-2.0
// Shared names and config for detachable panels. A panel (the timeline, the bone tree, …) can pop
// out into its own OS window (e.g. on a second monitor). The editor window stays the single
// authority (document, undo, selection); the windows mirror its state over these events. Adding a
// panel is: one entry in PANELS here, one builder in panel.js, and a detach button + CSS in the host.
import { tn } from './i18n.js';

/** Detachable panels, by id. width/height size the pop-out window; label titles it. */
export const PANELS = {
  timeline: { label: tn('Timeline'), width: 940, height: 340 },
  tree: { label: tn('Tree'), width: 340, height: 640 },
  inspector: { label: tn('Inspector'), width: 340, height: 560 },
  rig: { label: tn('Rig'), width: 340, height: 640 },
  // Popped out, its preview runs in its window and sends the pose here for the viewport (posewire.js).
  machine: { label: tn('State machine'), width: 1100, height: 560 },
};

/** The OS window label for a panel (a glob the capability `panel` grants: "panel-*"). */
export const panelLabel = (id) => `panel-${id}`;

/** Editor → windows: the shared editor-state snapshot (broadcast to every detached window). */
export const EV_SYNC = 'rigby:panel-sync';

/** Window → editor: { ready } on startup, { action } to forward a shortcut, else a state snapshot. */
export const EV_CONTROL = 'rigby:panel-control';

/** Window → editor: { panel } is closing, so that panel docks back into the editor. */
export const EV_CLOSED = 'rigby:panel-closed';

/** Editor → a window: { panel, x, y, w, h } (logical px): reposition/resize yourself. Used when a
 *  saved window layout is loaded and an already-open panel has to move (see panelsync / layouts). */
export const EV_PLACE = 'rigby:panel-place';

/** Editor → windows: { name, url } the pixels of one image, as a PNG data URL, sent in reply to a
 *  window's { needImage } request. Images are not in the state snapshot (large, rarely needed), so a
 *  detached window fetches each one on demand the first time it has to draw it. */
export const EV_IMAGE = 'rigby:panel-image';

/** Editor → a window: { panel, bone } the bone clicked for that window's pick (null: cancelled). A
 *  detached window has no viewport, so it sends { pickStart: { prompt, vars } } and the editor
 *  window picks for it (see panel.js and panelsync). */
export const EV_PICK = 'rigby:panel-pick';
