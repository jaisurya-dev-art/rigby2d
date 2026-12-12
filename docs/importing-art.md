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

*File ▸ Import ▸ PSD…* imports every pixel layer:

- Each layer becomes an image in its own slot on the root bone, exactly where it sits in the canvas.
- The canvas's bottom center becomes the origin of the world, so a character drawn standing on the
  canvas bottom stands on the ground line.
- Layer order becomes draw order (the bottom layer is drawn first, at the back).
- Groups are flattened into their layers. Hidden layers (or layers in hidden groups) are imported
  but not shown.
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

After the artist updates the PSD, *File ▸ Import ▸ Reimport PSD…* brings the new art into the rig
you already built. Pick the updated file, and every part whose layer has the same name gets the new
pixels:

- Bones, meshes, weights, constraints and animations stay as they are. An image that grew, shrank
  or moved in the canvas is refitted, so it stays where the PSD draws it: a region is moved and
  resized, and a mesh keeps its vertices with its texture mapped onto the new picture.
- Layers that are new in the PSD are added as new parts. Parts whose layer is gone are left alone,
  and the status bar names them.
- The reimport is one undo step.

## Removing unused images

Deleting a part also removes its images when nothing else uses them, so a reimported PSD gets its
layer names back instead of numbered copies (`Hair_Side2`). Images left over in older projects can be
removed with the **Remove unused images** button in the header of the tree's **Images** section.
Images used by an attachment, a particle emitter or a stage are kept.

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

*File ▸ Import ▸ SVG…* brings in a vector drawing from Inkscape, Affinity, Illustrator or any tool
that saves SVG, the same way as a PSD: every layer becomes a part, placed where it was drawn, in
drawing order, ready for [AutoRig](autorig.md).

- **Layers**: Inkscape's layers (a sublayer is a part of its own), or the groups Affinity and other
  tools export (a single group around everything is looked inside). Names come from the layer names.
- **Hidden layers** come in hidden, so spare parts (another hat, a closed hand) are there to switch on.
- **Size**: vector art stays sharp at any size, so you choose how large to draw it (50 % to 400 %
  of the drawing's own size). Pick the size the character will have in your game, or larger.
- Shapes that are in no layer come in as one more part, `background`, at the back.

Text is drawn with the fonts on your computer, and images linked from outside the file are left out
(embedded images are kept).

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

## Images in the project

The **Images** section of the tree and the Project panel list every image with its size. Images are
stored inside the `.rigby` work file, so a project is one self-contained file. Exports pack the
images that are actually used into an atlas (more pages when they don't fit on one); see [Export](export.md).
