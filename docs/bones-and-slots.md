# Bones, slots and attachments

A rig has three layers: **bones** form the skeleton, **slots** sit on bones and set draw order and
color, and each slot shows one **attachment** at a time: an image, a mesh or a shape. This page covers
building them by hand. [AutoRig](autorig.md) builds the same things for you.

![The inspector for the upperarm_l bone of NILA, with the tree above it](images/bone-inspector.jpg "A bone selected in Setup mode: the tree and the bone's settings")

## Bones

### Creating bones

Bones are created in **Setup mode**:

- Pick the **Create** tool (<kbd>N</kbd>) and drag in the viewport: the bone starts where you press
  and points where you release. It becomes a child of the selected bone (the root when nothing is
  selected), and is selected itself, so the next drag continues the chain.
  Press near the selected bone's tip to start the new bone exactly on it.
- **Alt+drag** with the Create tool redraws the selected bone: it gets a new start, direction and
  length, and its children and images stay where they are.
- **Click** without dragging to add a **point bone** there (see below).
- **+ Bone** in the tree adds a child to the selected bone, and **+ Point** a point bone at its tip.

Every project has a `root` bone at the origin. <kbd>Delete</kbd> removes the selected bone together
with its children.

### Duplicating and mirroring

In Setup mode, select a bone and use *Edit ▸ Duplicate bone* (<kbd>Ctrl</kbd>+<kbd>D</kbd>;
<kbd>Shift</kbd>+<kbd>D</kbd> with the Blender-like keys) or the tree's right-click menu. The copy has
every bone below it and their slots, under the same parent, with `_copy` added to the names.

*Edit ▸ Mirror to the other side* (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>) builds the other
side from one: select `arm_l`, and you get `arm_r` with its hand, mirrored across the vertical line
through the root, with the images flipped and weighted meshes moved to the new bones. Side names
follow the usual patterns (`_l`/`_r`, `.L`/`.R`, `l_`/`r_`, `left`/`right`); a name with no side gets
`_mirror`, and a name that's already taken gets a number.

### Moving a joint after the rig is built

To fix a joint that is in the wrong place, select the bone in Setup mode and move, turn or scale it
with the Translate, Rotate or Scale tool (or type new values in the inspector). Normally the bone carries
its child bones and images along, for example to place a whole arm. Turn on **Bone only** (the pin
button on the viewport toolbar, Setup mode) to change only the bone: its child bones and its images,
including the parts of weighted meshes bound to it, stay where they are drawn. Child bones selected
together with it always move along. The Pose tool always turns whole chains.

**Bone only** is off by default and remembered between sessions. While it's on, its button is
highlighted and the menu bar shows **Bone only on** (click it to turn Bone only off), like the
*Onion skin on* notice. The first time you move a bone with it on, a short tip over the button
explains it and offers to turn it off.

### Point bones

A point bone has a length of 0: a pivot or anchor, such as a shoulder joint, a hip origin, a prop
attachment point or a common parent for several limbs.

![A rig with point bones for the hip, a shoulder and a prop anchor; the selected hip shows its rotate handle, and the tree marks point bones with a ring](images/point-bones.png "Point bones: the hip (selected, with its rotate handle), a shoulder and a prop anchor")

It has a position, rotation and scale like any
bone, can be the parent of regular bones and can bind mesh vertices. In the viewport it is a small
ring with a crosshair, the same size at any zoom, and a tick showing its rotation; the bone tree shows
it with its own icon.

To turn a selected point bone, drag the round handle at the end of its dotted line (it works with any
transform tool), or use the Rotate tool. Setting a bone's **Length** to 0 turns it into a point bone,
and a length above 0 turns it back; children don't move, since length is visual only.

### Bone settings

| Setting | Meaning |
| --- | --- |
| **Name** | Unique name. Animations and runtimes refer to bones by name. |
| **Parent** | The bone it hangs from. Changing it keeps the bone where it is in the world. You can also drag the bone's row in the tree onto its new parent (or onto the skeleton's title for the root). With several bones selected (Ctrl+click), dragging one moves them all. |
| **Length** | Visual length, and the reach used by IK and some constraints. 0 makes a [point bone](#point-bones). |
| **Color** | The bone's color in the viewport, to tell limbs or sides apart (applies to every selected bone; **×** goes back to the default). Saved in the skeleton file, as in Spine. |
| **Inherit** | What it takes from its parent: `normal` (everything), `onlyTranslation`, `noRotationOrReflection`, `noScale` or `noScaleOrReflection`. Use `noScale` for parts that should not stretch when the parent does. |
| **Setup pose** / **Pose at current frame** | Position, rotation, scale and shear relative to the parent: the setup pose in Setup mode, the animated pose (with key buttons) in Animate mode. |

The viewport toolbar shows the same values for the active tool, in the *Local*, *Parent* or *World*
axes.

## Slots

A slot is a place in the draw order on a bone. It shows one attachment at a time, so a slot called
`mouth` can hold `mouth_smile`, `mouth_A`, `mouth_O` and the others, and an animation swaps between
them.

![The inspector for NILA's mouth slot: its bone, tint, blend mode and the list of mouth images](images/slot-inspector.jpg "A slot with many attachments: the mouth shapes used by lip-sync")

| Setting | Meaning |
| --- | --- |
| **Name** | Unique name. |
| **Bone** | The bone it follows. Changing it keeps the images where they are. |
| **Tint** | A color and alpha multiplied into the attachment. Edit either in Animate mode to set a key at the playhead. |
| **Blend** | `normal`, `additive`, `multiply` or `screen`. |
| **Attachments** | Which attachment is visible: pick one, or *(none)*. In Animate mode this sets an image-swap key. |

### Adding slots

**+ Slot** in the tree's header (or <kbd>Shift</kbd>+<kbd>N</kbd>) adds an empty slot on the
selected bone, drawn just behind the selected slot, ready for images or a shape. The right-click
menus add slots too:

- On a bone: **Add slot**.
- On a slot: **Add slot behind**, and **Add clipping mask**, which adds a slot with a clipping shape
  that masks the selected slot. The mask starts as a box around that slot's art: select it and use
  **Edit shape** to draw the mask. See [Attachments](#attachments).

### Draw order

Slots are drawn back to front in the **Draw order** section of the tree. Select a slot and use
*Draw in front* or *Draw behind* to move it one step, or **drag a row** to drop it anywhere in the
list. While you drag, a line marks where the slot will land and a side preview shows the slot between
the two it will sit between (the one drawn in front of it on top, the one drawn behind it below),
each with its image, so you can read the resulting stacking before releasing. The preview says
*Nothing in front* or *Nothing behind* when the slot would become the front- or back-most. At the
same time those three images glow in the viewport, each in its own colour (matching the preview, with
the dragged one brighter), so you can tell them apart in the render, not just in the tree. PSD imports
keep the layer order. Draw order can also change during an animation (draw-order keys from imported
files are kept and exported).

<figure><video src="videos/draw-order-drag.mp4" poster="videos/draw-order-drag.jpg" controls muted loop playsinline preload="none" aria-label="Dragging a slot in the Draw order list, with the side preview and the viewport glow"></video><figcaption>Dragging a slot in the Draw order list, with the side preview and the viewport glow (video by @maruccimauro)</figcaption></figure>

### Slot groups and masks

In **Draw order**, Ctrl+click to pick several slots or Shift+click to pick a range (the header
shows how many are picked, Ctrl+A picks every slot shown and Esc clears the picks). Press **Ctrl+G**
or click the folder button: the new group opens with its name box, so type a name and press Enter.

To put a slot in a group, drag it onto the group's folder row (the folder lights up), or right-click
it and choose **Move to group…** (type to find a group, or a new name to make one). The groups you
used last are listed in the same menu. Slots join at the front of the group. To take a slot out,
right-click it and choose **Remove from group**: it keeps its place in the draw order. Drag a folder
onto another folder to nest it, and choose **Move out of** in its menu to bring it back up.

Click a folder to pick it: <kbd>F2</kbd> or a double-click renames it in place and <kbd>Del</kbd>
ungroups it (its slots stay where they are). Drag a folder to move all its slots together. A small
wobble while clicking is not a drag, and letting go where a row started changes nothing. Dragging
near the top or bottom of the tree scrolls it. In long lists a **Find a slot** box shows only the
matching slots with the folders they are in; rows don't drag while it filters. Folders and their
nesting are saved in the work file.

Right-click a folder and choose **Color** to give it a color label. Its folder icon takes the color
and its slots get a thin bar of it, so you can tell the groups apart while you scroll. A folder inside
it with no color of its own shows the same color. Colors are the same in every theme and, like the
folders, never reach exports.

Click the folder eye to hide or show all its slots, including nested folders. The lock
prevents picking those slots in the viewport. Both controls leave the folder open or closed
as you had it. The disclosure arrow only folds the list. Hidden slots are omitted from
**Pose as SVG**. The eye has no effect on game exports.

![Draw order showing the eye and lock on the Ears folder above its two member slots](images/slot-group.jpg "Hover over Ears to show the controls for both ears")

In Setup, right-click a group and choose **Add clipping mask**. The new mask sits behind
the group and ends at its front slot. Hover over a clipped slot in Draw order to see which
mask affects it. To start from an image outline, select the mask and choose **Trace from art**.
Use **Edit shape** to adjust the points.

## Attachments

| Type | What it is | Create it with |
| --- | --- | --- |
| **Image** (region) | A bitmap placed on the slot's bone. | Import, or **Add image to this slot…** |
| **Mesh** | An image with vertices that can bend, bound to one or more bones with weights. | **Convert to mesh** on an image. See [Meshes](meshes.md). |
| **Linked mesh** | Another image sharing a mesh's shape and weights (and optionally its deform keys). | **Linked mesh with image…** on a mesh. |
| **Bounding box** | A polygon for hit testing in games. | **Add shape… ▸ Bounding box** |
| **Clipping** | A polygon that masks the slots drawn after it, up to **Clip until**. Option: *Inverse* shows only what lies outside the polygon, cutting a hole instead. | **Add shape… ▸ Clipping** |
| **Path** | A curve other bones can follow with a [path constraint](constraints.md#path). Options: *Closed*, *Constant speed*. | **Add shape… ▸ Path** |
| **Point** | A position and rotation, for spawning effects or attaching items in a game. | **Add shape… ▸ Point** |

### Placing images

Select an image's slot in Setup mode. **Image placement** shows its image, **Position**, **Rotation**,
**Scale** and **Size** relative to the bone; **Reset size** goes back to the image's pixel size. You
can also drag the image with the Translate, Rotate and Scale tools.

> [!NOTE]
> Image placement is part of the setup pose. To move an image over time, animate its bone, or turn
> the image into a mesh and key its deformation.

### Editing shapes

For bounding boxes, clipping polygons and paths, **Edit shape** edits the vertices in the
viewport: drag vertices, click near an edge to add one, and press <kbd>Delete</kbd> to remove the
selected one. Path points have Bézier handles (<kbd>Alt</kbd>+drag moves one handle on its own).
**Finish editing** finishes.

## Image sequences

A mesh can play numbered images (`flame01`, `flame02`, …) one after another, for flipbook effects
such as fire, smoke and blinking lights. Tick **Image sequence** in Setup mode. When the image is
already one of the numbered frames (`guy-01`), the base name (`guy-`), start, digits and frame count
are read from the images you imported. Otherwise set:

| Setting | Meaning |
| --- | --- |
| **Frames** | How many images. |
| **Start** | The number of the first image. |
| **Digits** | Zero padding of the numbers (`2` gives `01`, `02`, …; `0` gives `1`, `2`, …). |
| **Setup frame** | The image shown in the setup pose. |

The panel shows the image names it expects and how many it found.

In Animate mode, the **Sequence** section keys how the sequence plays from the current frame on:

| Setting | Meaning |
| --- | --- |
| **Mode** | *Hold* (stay on **Frame**), *Once*, *Loop*, *Ping-pong*, and their *reverse* variants. |
| **Frame** | The image to show or start from. |
| **Frame time** | Seconds per image. |

## Renaming safely

Rename bones and slots in the inspector at any time: animations and constraints in the project keep
working. Game code that refers to the old name must change too.
