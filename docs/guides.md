# Guides

Guides are optional viewport aids: thin overlays while you transform a bone, and Photoshop-style
rulers with guide lines to align work to. Turn them on with the **Guides** button (a ruler) at the
right of the viewport toolbar; the options button next to it opens the options. Guides are on by
default.

## Options

The options popover has a row per guide type — a checkbox to enable it, a colour swatch and a reset
button — in two groups:

- **Real-time guides**: Rotate, Translate, Scale, Shear.
- **Static guides**: Vertical, Horizontal, Diagonal, Antidiagonal.

Each type keeps its own colour. Once guides are placed, the popover can lock them all (**Lock
guides**) or clear them.

![The Guides options popover: enable and colour for the Rotate, Translate, Scale and Shear guides and the Vertical, Horizontal, Diagonal and Antidiagonal static guides](images/guides-options.jpg "The Guides options")

## Rulers and static guides

With guides on, horizontal and vertical pixel rulers frame the viewport.

- **Create a guide**: drag out of a ruler and drop it on the canvas.
- **Delete a guide**: drag it onto a ruler (a diagonal onto either ruler) — the ruler flashes with
  a trash icon while you hover it — or press <kbd>Delete</kbd> while dragging it.
- **Ruler corner**: click where the two rulers meet for a menu to add a main-diagonal,
  antidiagonal, vertical or horizontal guide (through the origin), to lock or unlock all guides,
  or to delete the placed guides by type (all vertical, horizontal, diagonal, antidiagonal, or all).
- **Lock a guide**: right-click it and choose **Lock guide**. A locked guide is drawn dotted and
  can't be dragged: clicks go through it to the bones and images under it, so a guide marking a
  contact point (a heel strike, a floor line) stays put. Right-click it again for **Unlock guide** or **Delete guide**.

Placed guides belong to the project: they are saved in the `.rigby` work file (never in exports),
and adding, moving, locking or deleting one is a step in the undo history.

<figure><video src="videos/ruler-guides.mp4" poster="videos/ruler-guides.jpg" controls muted loop playsinline preload="none" aria-label="Pixel rulers, dragging out guides, the corner menu and deleting a guide on a ruler"></video><figcaption>Pixel rulers, dragging out guides, the corner menu and deleting a guide on a ruler (video by @maruccimauro)</figcaption></figure>

## Real-time transform guides

While you drag a bone with a transform tool, a thin guide traces the change:

| Tool | Guide |
| --- | --- |
| **Rotate** | An arc from where the tip was to where it is now. |
| **Translate** | Two straight lines, from the anchor base and from the tip. |
| **Scale** | A curve at the tip. |
| **Shear** | A sphere around the anchor (see below). |

<figure><video src="videos/realtime-guides.mp4" poster="videos/realtime-guides.jpg" controls muted loop playsinline preload="none" aria-label="Real-time guides while rotating, translating, scaling and shearing bones"></video><figcaption>Real-time guides while rotating, translating, scaling and shearing bones (video by @maruccimauro)</figcaption></figure>

### Shear sphere

Shear tilts the bone's X and Y axes independently, in degrees (the X axis points along
`rotation + shear_x`, the Y axis along `rotation + 90 + shear_y`). With the **Shear** tool and a
bone selected, a sphere is drawn around the anchor; its two great circles are the X- and Y-axis
lines. Where you press picks what you change:

- on the **X-axis line** — `shear_x` (the X axis);
- on the **Y-axis line** — `shear_y` (the Y axis);
- **inside, off the lines** — free: whichever axis the cursor is nearer.

Each axis shows its tilt in degrees, counting whole turns (for example `⟳×2 20°`) and sign.
