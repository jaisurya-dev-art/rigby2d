# Importing art

Rigby2D animates bitmap artwork. Draw your character in any paint program, in separate pieces that
can move on their own, and bring the pieces in as a layered PSD, an Aseprite file, an SVG with
layers, or PNG files.

## Preparing artwork

- **One piece per moving part.** A head, a torso, an upper arm, a forearm, a hand. Parts that bend
  (a torso, a sleeve, a tail) can be one piece that becomes a [mesh](meshes.md).
- **Overlap the joints.** Draw a little extra where parts meet (the top of a forearm under the
  sleeve), so no gap opens when the joint rotates.
- **Draw alternates as separate layers.** Open and closed eyes, mouth shapes, hand poses. They become
  extra attachments of the same slot, swapped during animation.
- **Name the layers** after the body part and side, such as `upperarm_l` or `Hand Right`. AutoRig
  reads the names; see [naming layers](autorig.md#naming-layers).
- **Draw at the size you need.** Images are used at their pixel size. Big films can use big art; for
  games, keep the atlas small.

## Importing a PSD

*File ▸ Import ▸ Photoshop (PSD)…* imports every pixel layer:

- Each layer becomes an image in its own slot on the root bone, exactly where it sits in the canvas.
- The canvas's bottom center becomes the origin of the world, so a character drawn standing on the
  canvas bottom stands on the ground line.
- Layer order becomes draw order (the bottom layer is drawn first, at the back).
- Groups are flattened into their layers and become folders in **Draw order**. Hidden layers (or
  layers in hidden groups) are imported but not shown.
- **Clipping masks** are painted into the layer they clip to, or kept as parts (see below).
- Layer opacity, fill opacity and the opacity of the groups around a layer are baked into the image.
- **Blend modes** carry over to the slot (see below).
- **Frame sequences** on the Photoshop timeline become one part and an animation (see below).
- Smart objects are placed where their transform puts them, as Photoshop and Photopea show them,
  even when the file stores their pixels somewhere else.
- If the project is still untitled, it takes the PSD's file name.

![A layered PSD of NILA imported into Rigby2D](images/psd-imported.jpg "NILA's 72 layers, imported in place")

Next: rig it in one step with [AutoRig](autorig.md), or by hand with
[bones](bones-and-slots.md#bones).

### Blend modes

A slot draws in one of four blend modes: normal, additive, multiply and screen. PSD layers keep
theirs where a slot has the same mode, and get the closest one otherwise:

| Photoshop blend mode | Slot blend |
| --- | --- |
| Normal, Pass Through | Normal |
| Multiply | Multiply |
| Screen | Screen |
| Linear Dodge (Add) | Additive |
| Darken, Color Burn, Linear Burn, Darker Color | Multiply (closest) |
| Lighten, Color Dodge, Lighter Color | Screen (closest) |
| Overlay, Soft Light, Hard Light and the other contrast modes | Screen for a light layer, Multiply for a dark one (closest) |
| Difference, Hue, Color and the other modes | Normal |

A layer in a group takes the group's blend mode when its own is Normal. After the import, the status
bar lists the layers drawn with the closest mode, so you can check them.

### Clipping masks

Layers clipped to the layer below (*Create Clipping Mask* in Photoshop, *Clip to Layer Below* in
Clip Studio Paint) stay inside that layer, as they do in the PSD. You don't have to merge them
first. [Import options](#import-options) choose how:

- **Painted into the layer below** (the default): each clipped layer is painted into the layer it
  clips to, in its own blend mode and opacity. The part keeps that layer's outline, so shading,
  highlights and textures never spill past it. Every Photoshop blend mode is painted exactly except
  Dissolve, Darker Color and Lighter Color, which get the closest one.
- **As parts, with a clipping mask**: each clipped layer is a part of its own, with its blend mode,
  and a clipping mask traced from the layer below clips them (*Head clip* for a layer named *Head*).
  Choose this to animate them on their own: a shadow that slides as the head turns stays inside the
  head.

![The same face PSD imported three ways](images/psd-clipping.jpg "Before, clipped layers came in as plain parts and spilled out. Painted in, they stay inside the head. As parts, the shadow can move and stays clipped")

- Hidden clipped layers are left out when painted in.
- A layer clipped to a group, or with no layer below it, comes in as a part of its own.
- Reimporting paints them again, so keep editing the PSD with its clipping masks. A clipped layer the
  project already has as a part (imported as parts, or before clipping masks were supported) stays a
  part and is updated like any other.

### Import options

*File ▸ Import ▸ Import options…* sets how art comes in. The settings are kept for every project
and used by every import from then on:

| Option | What it does |
| --- | --- |
| Clipped layers | Painted into the layer below, or as parts with a clipping mask (see above). |
| Hidden layers | On: hidden PSD layers come in as hidden parts you can show later. Off: they are left out. |
| Groups as folders | Each PSD group becomes a folder in **Draw order**. |
| Image folders from groups | The images of each PSD group go into a folder in the **Images** list, nested like the groups. |
| Detect pixel art | When the art is pixel art, the pixel grid is turned on and textures stay sharp (see [Pixel grid](#pixel-grid)). |

![The Import options dialog](images/import-options.jpg "File ▸ Import ▸ Import options…")

### Frame sequences

Painted frame-by-frame animation in Photoshop's video timeline comes in ready to play. Numbered
layers such as `Torso_00000`, `Torso_00001`, `Torso_00002` that take turns on the timeline (each one
showing while the others are off) become **one part** with a picture per frame, and the timeline
becomes an **animation**, named after the file, that swaps the pictures at the timeline's frame rate.
Bones, meshes and constraints can go on top, as with an [Aseprite](#importing-an-aseprite-file)
animation.

![A PSD with frame sequences imported: the arms change pose on each frame of the animation](images/psd-frame-sequences.gif "Frame sequences from the Photoshop timeline, played as an animation (slowed down). Art: Hatshepsut by SimonArt")

- A part made of a sequence is named after the layers (`Torso`), or after their group when the group
  holds only that sequence.
- Numbered layers that are visible at the same time stay separate parts, so an ordinary layered PSD
  with numbered layer names imports as before.
- Without a timeline (or when no layer is cut short on it), nothing is merged and no animation is
  added.

### Reimporting a PSD

After the artist updates the PSD, *File ▸ Reimport ▸ Photoshop (PSD)…* brings the new art into the rig
you already built. Pick the updated file, and every part whose layer has the same name gets the new
pixels:

- Bones, meshes, weights, constraints and animations stay as they are. An image that grew, shrank
  or moved in the canvas is refitted, so it stays where the PSD draws it: a region is moved and
  resized, and a mesh keeps its vertices with its texture mapped onto the new picture.
- Layers that are new in the PSD are added as new parts. Parts whose layer is gone are left alone,
  and the status bar names them.
- The reimport is one undo step.

## Organizing images

The tree's **Images** section lists every picture in the project. Sort them into folders:

- Click the folder button in the header or press **Ctrl+G** to make a folder. Picked images go into
  it, and its name box opens so you can type a name. Right-click a folder for **New folder inside**.
- Ctrl+click and Shift+click pick several images. Ctrl+A picks every image shown, Esc clears the picks.
- Drag images onto a folder, or a folder into another one. Drop on the **Images** title to take them
  out to the top. A folded folder opens if you hold the drag over it.
- Right-click an image for **Move to folder…**, the folders you used last, and **Take out of the
  folder**. Click a folder and press <kbd>F2</kbd> to rename it.
- Folders start folded. With more than 20 images a find box and an **Unused** switch appear, which
  show only the matching or unused images.
- Double-click an image to select the part that shows it.
- Right-click a folder and choose **Color** to label it. Its images get a thin bar of that color, and
  folders inside it without a color of their own show it too.

With **Image folders from groups** on (in the PSD import options, on by default) the images of each
PSD group go into a folder, nested like the groups. Folders are saved in the work file only:
exports are the same with or without them.

## Removing unused images

Deleting a part also removes its images when nothing else uses them, so a reimported PSD gets its
layer names back instead of numbered copies (`Hair_Side2`). Images left over in older projects can be
removed with the **Remove unused images** button in the header of the tree's **Images** section.
Images used by an attachment, a particle emitter or a stage are kept.

To delete images yourself, pick them and press <kbd>Del</kbd>. Images still used by parts are never
deleted: when some of the picked ones are in use, Rigby2D lists them and asks before deleting the
rest. Deleting a folder asks first and keeps the images that are in use. **Remove folder** keeps
everything and moves its contents up one level.

## Importing an Aseprite file

*File ▸ Import ▸ Aseprite…* opens `.aseprite` and `.ase` files directly, with no export step:

- Each **image layer** becomes a slot on the **selected bone** (the root when nothing is selected),
  placed where it was drawn, like a PSD. Groups are flattened; hidden layers and groups come in
  hidden. Layer and cel opacity are baked into the images.
- Every **different picture** a layer shows over the frames becomes an image of that slot (the same
  drawing on several frames, or a linked cel, is one image), so the slot can swap between them.
- **Frames and tags become animations.** Each tag is an animation with the tag's name, playing its
  frames at Aseprite's frame durations, forward, in reverse or ping-pong. A file with frames but no
  tags gets one animation named after the file. They are image swaps (stepped keys on the slots
  whose picture changes), so a sprite animation plays as drawn, and you can add bones, meshes and
  constraints on top.
- **Hidden layers are variants** you switch on (another screen, an outfit, an expression): each one
  gets its own animation of the same frames with that layer shown, named after the layer (with
  tags, `walk · Heart`). Every animation hides the other variants at its start, so switching
  animations in a game never leaves one showing.
- AI assistants can do the same with the MCP tool `import_aseprite`, which writes a new `.rigby`
  work file (see [AI assistants](mcp.md)).
- It is pixel art, so the [pixel grid](#pixel-grid) turns on at 1 unit per pixel in a project
  without images, and the art stays sharp.
- **Blend modes**: Multiply, Screen and Addition layers keep their blend on the slot. Layers in other
  blend modes (Overlay, Soft Light, Color Burn and the rest) are usually colour grading: they are
  baked into the layers below them, so every part looks as it does in Aseprite, and are not imported
  themselves. A hidden one comes in as a normal, hidden part.
- Layers are clipped to the canvas, as Aseprite shows them.
- Indexed, grayscale and RGBA sprites all work. Tilemap layers, reference layers and per-cel z-order
  are left out; the status bar lists what was, and which blend layers were baked.

## Importing an SVG

Choose *File ▸ Import ▸ SVG…* and select your artwork. Pick the size you expect to use in
your game (50% to 400%). Rigby2D places the parts in drawing order, ready for [AutoRig](autorig.md).

- Give parts stable IDs in your drawing app. Group shapes that should move together, like the
  fingers of a hand. Named groups containing subgroups become folders in **Draw order**.
- A single outer wrapper can expose individual shapes. Groups with a mask, clipping path,
  filter or opacity stay together so the effect applies to the full part.
- Hidden layers start hidden. Embed linked images and install any fonts the drawing needs.

Try the [layered fox artwork](images/fox.svg). Save the SVG to your computer, import it
and expand **Fox** in **Draw order**. Click the eye next to **Ears** to hide both ears,
then click it again to restore them.

![Imported fox drawing with the Scarf slot selected and nested groups in Draw order](images/svg-import.jpg "The fox arrives as separate parts in their original positions")

### Updating an imported SVG

Save your changes in the drawing app, then choose *File ▸ Reimport ▸ SVG…* and select
the file with the same name. Rigby2D uses the original import scale and matches layer IDs
or, when absent, the layer name and folder path. Unnamed layers depend on their order.

Matched parts keep their slots, bones, weights and animation keys. If the crop changes,
Rigby2D adjusts image placement and mesh UVs. Check the mesh outline if you enlarged a part.
New, missing, ambiguous and locally edited parts are skipped. The status bar gives the counts.
The SVG option is disabled when no imported parts are eligible, including when you edited
every part in Rigby2D. Older projects without source information need a fresh import.

To try a pose and send it back to your drawing app, [export the pose as SVG](export.md#pose-as-svg).

## Drawing and editing vectors

In **Setup**, select a bone and choose *Edit ▸ Add vector drawing*. You can also right-click a
bone and choose **Add vector drawing**. The new slot opens with the brush selected. Draw inside
the dashed box. To change an existing drawing or an imported SVG part, select its slot and
choose **Edit vectors** in the Inspector.

![The left ear of the fox selected for vector editing with the Vector inspector open](images/svg-edit.jpg "Select Left ear and choose Edit vectors to adjust its outline")

- **Brush** draws a filled shape in the fill colour. Pen pressure varies its width.
- **Pen** adds a corner with a click or a curve with a drag. Click the first point to close the
  shape, or press Enter to leave it open.
- **Select** moves shapes and edits points. Shift+click adds a shape. Drag a point or its handles,
  Alt+drag a corner to pull out handles, or double-click a point to switch between curved and
  sharp. Double-click an edge to add a point. Delete removes the selected point or shapes.
- **Eraser** cuts across all shapes it touches in this drawing.

Select a shape and use the **Fill** and **Stroke** switches to turn each paint on or off.
Click the colour swatch to open the editor’s colour picker. Adjust **Stroke width** separately.
In **Shapes**, you can duplicate or mirror a selection, bring it to the front, send it to the
back, simplify its outline or smooth its curves. These operations affect the shapes inside
one image. Use **Draw order** to reorder whole slots.

For example, to cut a hole in a wheel, draw the inner circle on top of the outer one. Select
both and choose **Subtract**. **Unite** joins shapes, **Intersect** keeps the overlap and
**Exclude** leaves the overlap out. Each operation is one undo step.

Choose **Finish editing** to return to the slot. The drawing belongs to the image, so other
slots using that image also change. The work file keeps the SVG source. The editor redraws it
as you zoom, while game exports use the image pixels at the part's original resolution.
Keep the original SVG for complex effects, text and embedded images that may not round-trip
through path editing.

## Importing PNG images

*File ▸ Import ▸ PNG images…* adds one or more PNG files as images on the **selected bone** (the root
when nothing is selected).

- **Layers exported from a drawing**: when every file has the same size, as with Photoshop's *Export
  Layers to Files* or any layer export that keeps the full canvas (turn off trimming), the files are
  taken as the layers of one canvas. Each is cropped to its visible pixels and placed where it was drawn,
  exactly like a PSD, so the character arrives assembled and ready for [AutoRig](autorig.md). Order
  numbers in the file names (`07_pelvis.png`, Photoshop's `_0003_Head.png`) are dropped from the
  names, and Photoshop's numbering, which counts from the top layer, sets the drawing order.
- **Separate images** of different sizes go side by side above the bone. Move them into place with
  the Translate tool in Setup mode.

To add an image to an existing slot, for example a new mouth shape, select the slot and use
**Add image to this slot…** in the inspector. See [Attachments](bones-and-slots.md#attachments).

## Texture filtering and pixel art

Open the inspector's **Project** tab (or select nothing). Its **Textures** setting decides how images are drawn
when scaled:

| Setting | Use it for | Effect |
| --- | --- | --- |
| **Smooth (linear)** | Painted and vector-style art | Smooth scaling. Exported atlases use `filter: Linear, Linear`. |
| **Pixel art (nearest)** | Pixel art | Every pixel stays sharp in the viewport, in renders and in games: exported atlases use `filter: Nearest, Nearest`, which the runtimes follow. |

Opening a skeleton export picks the setting up from its atlas. Importing pixel art (PNGs or a PSD
with hard edges and a small palette) into a project without images turns the **Pixel grid** below
on by itself, at the scale the art was exported at (1× to 4×); the status bar says so, and the
Project panel changes it back.

### Pixel grid

Sharp textures keep each pixel crisp, but a rotated or bent part still lands between screen pixels,
so its pixels come out tilted and in mixed sizes ("mixels"). The Project panel's **Pixel grid**
fixes that: the viewport and renders draw the skeleton at the art's own pixel size, then scale that
up sharp, so every part, however it turns, is drawn in whole pixels on one grid, as a pixel-art game
shows it.

- **On: 1 unit per pixel** for art imported at its real size (the usual case). Use 2 to 4 units per
  pixel for art you imported at 2× to 4×.
- The grid is fixed to the world (from the origin), so a part that doesn't move keeps its pixels.
- Zoom in and each pixel's outline appears, for placing pivots and checking silhouettes.
- Turning it on also sets **Textures** to *Pixel art (nearest)*.
- Sprite sheets exported at 100% already draw one sheet pixel per art pixel; use 100% and let the
  game scale them up.

The setting is saved with the project. Game runtimes draw the skeleton at the game's own resolution;
for the same look in a game, render it into a target at the art's size and scale that up.

## Opening a packed skeleton

Open a skeleton `.json` or supported `.skel` with its `.atlas` and page PNGs beside it.
Rigby2D unpacks the images and restores rotated regions and transparent trim borders. When a
region's packed rectangle overlaps another region on the same page, as with polygon packing,
it clears pixels outside the mesh's UV triangles. Nonoverlapping regions keep all their artwork
so you can extend the mesh later. Rectangles that only touch at an edge do not trigger masking.

Concave outlines and holes follow the actual triangles, with one extra pixel retained around
them for linear filtering. These edge pixels keep their original colour and alpha.

If several meshes or skins share an image, their triangles are combined. Linked meshes use
their parent's geometry; mesh sequence frames are masked individually. Images also used by
region attachments, or meshes with missing or invalid geometry, keep the full atlas region.
Image dimensions, UVs, weights and animation are preserved. Loose image files are left intact.
CLI and MCP conversions apply the same mesh masking when unpacking an atlas.

Save as `.rigby` to keep the unpacked images in the work file. Existing `.rigby` images are
not masked again; reopen the source skeleton to unpack its atlas with mesh masking.

## Images in the project

The **Images** section of the tree and the Project panel list every image with its size. Images are
stored inside the `.rigby` work file, so a project is one self-contained file. Exports pack the
images that are actually used into an atlas (more pages when they don't fit on one); see [Export](export.md).
