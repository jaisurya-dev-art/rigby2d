# Export

Games and apps load **skeleton exports**: the skeleton data plus a texture atlas. Your `.rigby` work
file stays the source; export again whenever it changes.

## Export commands

| Command | Writes |
| --- | --- |
| *File ▸ Export ▸ Pose as SVG…* | A still image of the visible character in its current pose. |
| *File ▸ Export ▸ JSON + atlas…* (<kbd>Ctrl</kbd>+<kbd>E</kbd>) | `name.json` in the project's format version, `name.atlas`, `name.png` |
| *Export ▸ JSON version ▸ 3.8… / 4.2… / 4.3…* | The same, in that skeleton JSON version. |
| *Export ▸ Binary .skel + atlas (4.3)…* | Binary `name.skel` (smaller, faster to load), `name.atlas`, `name.png` |
| *Export ▸ Defold model…* | A Rigby2D model for [Defold](runtimes.md#defold): `name.rigbyskel`, the images in `images/` with a Defold atlas `name.atlas`, the component `name.rigbymodel` and a game object `name.go`. The Defold editor plays the model live in the scene view. Save into your Defold project: the paths inside come from its `game.project` (the browser editor asks for the folder). |
| *Export ▸ Sprite sheet…* | Animations rendered as frames: a packed sheet with its data, a Defold atlas with frames, or PNG frames. See [Sprite sheets](#sprite-sheets). |
| *Export ▸ Scene for runtimes…* (scenes only) | A [scene](scenes.md#in-games-and-apps): `name.scene.json`, plus the stage and each character as skeleton JSON 4.3 with their own atlas |

The images actually used are packed into one atlas page, up to 8192 × 8192 pixels. When they don't fit
on one page, the export adds more: `name_2.png`, `name_3.png` and so on, all listed in `name.atlas`, and
every runtime loads them. Only an image bigger than a page on its own stops the export. The pages'
filter follows the project's **Textures** setting (`Linear` or, for pixel art, `Nearest`).

### Atlas options

*File ▸ Export ▸ Atlas options…* sets how the JSON, binary and scene exports pack the atlas, with the
settings texture packers have. The options are saved with the project, so every export (and
`rigby export`) uses them, and undo works as for any other change. The dialog shows how many pages,
and how large, the images will make. **Save settings…** and **Load settings…** keep them in a JSON
file, to use the same settings in other projects.

**Pages**

| Option | Default | What it does |
|---|---|---|
| **Max width**, **Max height** | 8192 px | The largest page. Lower them for mobile GPUs (2048 is safe on every phone). Images that don't fit go on more pages. |
| **Min width**, **Min height** | 16 px | The smallest page. |
| **Power-of-two page sizes** | on | Sides of 16, 32, 64, … Turn off for pages cut to their content. |
| **Sides divisible by 4** | off | For compressed texture formats that work in 4 × 4 blocks. |
| **Square pages** | off | Pages as wide as they are tall. |

**Packing**

| Option | Default | What it does |
|---|---|---|
| **Packing** | Rectangles | *Rectangles* places each image's box (MaxRects, the tightest common method). *Polygons (mesh outlines)* packs images that only meshes draw by the outline of their mesh: their boxes can overlap while their pixels never do, which saves space when meshes follow the art. Other images are still rectangles, and the export keeps whichever layout is smaller. |
| **Effort** | Normal | *Fast* tries one placement rule, *Normal* a few, *Best* every rule and image order (slower, a little tighter). |
| **Rotation** | off | Images may be turned 90° to fit. Every Rigby2D runtime turns them back. |
| **Store identical images once** | on | Images with the same pixels share one place in the page. |

**Regions**

| Option | Default | What it does |
|---|---|---|
| **Strip empty columns**, **Strip empty rows** | off | Packs only the visible part of each image (left and right, top and bottom) and writes where it sat (`offsets`), so the runtimes draw it in the same place. The part a mesh maps onto is always kept. |
| **Alpha threshold** | 0 | Pixels with this alpha (of 255) or less count as empty when stripping. |

**Padding**

| Option | Default | What it does |
|---|---|---|
| **Padding X**, **Padding Y** | 2 px | Pixels between images (0 to 32). |
| **Edge padding** | on | Also keeps the padding at the page edges. |
| **Duplicate padding** | off | Repeats each image's edge pixels into half the padding, so filtering never reads past an edge into a gap. |
| **Bleed** | off | Transparent pixels take the colour of their neighbours (alpha stays 0), which stops dark fringes with linear filtering. Not used with premultiplied alpha. |

**Output**

| Option | Default | What it does |
|---|---|---|
| **Image scale** | 100% | Packs the images smaller (75%, 50%, 25%). Attachments keep their size in the game: only the textures get smaller, so a 50% atlas looks softer but takes a quarter of the memory. |
| **Also export at** | none | More atlases at other scales next to the main one: `name@0.5x.atlas` with `name@0.5x.png`, for low-end devices. |
| **Resample** | Auto | How images are scaled: *Smooth* averages pixels, *Bilinear* uses a triangle filter, *Bicubic* uses Catmull-Rom, *Lanczos 3* uses a three-lobe filter, and *Nearest* keeps pixels sharp. *Auto* uses Nearest for pixel art. Filters use premultiplied colors to avoid dark transparent edges. |
| **Format** | PNG | *JPG* pages are smaller but have no transparency: for opaque art. |
| **Pixel format** | RGBA8888 | The `format` line the engine reads (RGBA4444, RGB888, RGB565, LuminanceAlpha, Alpha, Intensity); the pages are rounded to it, so what you see is what the engine shows. |
| **Auto scale** | off | Shrinks the images until everything fits on one page. |
| **Premultiplied alpha** | off | Writes premultiplied pages, marked `pma: true`. Turn on only when your engine expects premultiplied textures; every Rigby2D runtime reads the mark. |
| **Debug** | off | Outlines every region in magenta, to check the layout. |

**Runtime**

| Option | Default | What it does |
|---|---|---|
| **Filter min**, **Filter mag** | Auto | The page filters. Auto follows the project's **Textures** setting (`Linear` or, for pixel art, `Nearest`); the MipMap filters are for engines that build mipmaps. |
| **Repeat** | None | The page's wrap mode: X, Y or both. |
| **Atlas extension** | `.atlas` | `.atlas.txt` for engines that only import text files under that name (such as Unity). |
| **Old atlas format** | Auto | The atlas format before 4.0 (`xy`, `size`, `orig`, `offset`), which runtimes for skeleton JSON 3.8 read. Auto writes it for *JSON version ▸ 3.8…* exports. |

## Pose as SVG

Pose your character in Setup or pause on a frame in Animate. Hide any unwanted slots with
the eye in **Draw order**, then choose *File ▸ Export ▸ Pose as SVG…*. Open the resulting
`name-pose.svg` in a browser or drawing app. The page fits the bounds of the visible parts.

The file embeds SVG artwork as vector images and bitmap parts as PNGs. It keeps the draw
order, clipping masks, tint and opacity. Deformed meshes use clipped triangles, which can
show fine seams in some viewers. Blend modes depend on the viewer. Embedded SVGs may
contain hidden layers from the source file. The file contains no rig or animation keys.
Scene projects and film effects are outside this command.

![The exported fox pose tilted to one side, with no rig or editor overlays](images/pose-export.jpg "A test pose exported from the layered fox, shown on a light background")

To reproduce this pose, [import the fox](importing-art.md#importing-an-svg), rotate the root
bone by 12° and export the pose. The background in the SVG is transparent.

For PNG sequences, GIF and video, the frame renderer redraws vector artwork as it grows
on screen, up to 16× the import resolution and a 4096 px limit on enlargement per side.
Game atlases use the imported image size.

## Sprite sheets

For engines and tools that play frames instead of bones (or to hand an animation to a 2D artist),
*File ▸ Export ▸ Sprite sheet…* renders the chosen animations frame by frame.

| Format | Writes | For |
| --- | --- | --- |
| **JSON hash + PNG** | `name.png` and `name.json` (or several sheets, below): TexturePacker's JSON hash with each frame's duration and a pivot at the skeleton's origin, Aseprite's `frameTags` (one per animation) and PixiJS's `animations` lists | Phaser, PixiJS, Godot and Unity importers, anything that reads TexturePacker or Aseprite JSON |
| **Defold atlas + frames** | `name/<animation>_000.png` … and `name.atlas` with one animation per animation, at the frame rate | Defold sprites (put the folder and the atlas at the project root, or edit the paths) |
| **PNG frames** | `name/<animation>_000.png` … | Video tools, other engines |

- **Frame rate**, **size** (25 % to 200 %) and **skin** are yours to pick. All frames share one
  canvas, so the character's origin stays on the same pixel in every frame.
- **Loops**: the last frame, which repeats the first, is left out, and physics plays the loop once
  before the frames are taken, so hair and cloth carry over from the last frame into the first.
- **Sheets** are packed tight or laid out in a grid, with padding, trimmed to each frame's visible
  pixels (the JSON keeps where each frame sits on the full canvas), and identical frames are stored
  once. **Power-of-two sheet sizes** round each sheet up for engines and GPUs that need them.
- **Grid** sheets are made to be sliced by rows and columns, as in Godot's sprite frames editor or
  Unity's grid slicing: every frame gets its own cell, in order, all the same size, and the sheet
  is exactly that many cells (never rounded to a power of two). Trimming cuts every frame to one
  shared box, so the character stays put. The dialog shows the columns, rows and cell size to enter.
- **Max sheet size** is the largest side of each sheet: 2048 loads on every phone, 4096 on most
  devices, 16384 on desktop GPUs. Frames that don't fit go on more sheets: `name-0.png` +
  `name-0.json`, `name-1.png` + `name-1.json` … (each JSON names the others in
  `related_multi_packs`, so PixiJS loads them all from the first), and `name.json`, a multi-atlas
  over every sheet for Phaser's `load.multiatlas`. When everything fits, you get one `name.png` and
  `name.json` as before.
- **Before you export**, the dialog shows the frame size and how many sheets it will take at most,
  and the largest size that fits on one sheet.

Frames are drawn on the GPU when there is one (WebGL), and by a renderer built into Rigby2D
otherwise (the same one the [MCP server](mcp.md) uses), with two-color tint and every blend mode, so
a sheet looks the same wherever it is made.
- **Pixel art**: with the project's **Textures** set to `Nearest`, frames are sampled without
  smoothing, one sample per pixel.

## What is exported

Bones, slots, skins, all attachment types, IK, transform, path, physics and slider constraints,
events, and every animation with bone, slot, deform, sequence, constraint, draw-order and event keys.
Import and export are lossless: a file opened and exported again keeps its data.

Not exported (editor-only, kept in `.rigby`): film output settings, poses and face controls and
the workspace. What they produced (keys) is exported.

### Sounds

Audio tracks (*File ▸ Import ▸ Audio…*, in either workspace) are exported as **sound events**. Each
sound becomes an event whose `audio` is the sound's file name, keyed on its animation where the
sound starts, with the track's volume. The sound files are written to an `audio` folder next to the
skeleton, and the skeleton's `audio` field points to it. A runtime plays them by playing the event's
audio when the event fires (see [Events](runtimes.md#events)). Sounds that start before the
animation or after its end are left out, with a warning.

Turn this off in *Preferences ▸ Files ▸ Audio as sound events* to export animations without sounds.

> [!NOTE]
> Binary `.skel` covers format 4.3 rigs. Rigs using features it cannot hold (point attachments,
> separate RGB / alpha color keys) export to `.json` instead; `validate_project` in the
> [MCP server](mcp.md) tells you before you try.

## Opening exports

*File ▸ Open* also imports `.json` and `.skel` exports (with their `.atlas` or an `images` folder),
in the Game workspace. Save them as `.rigby` to keep working.

Next: [play the export in your game](runtimes.md).

## Share to Discord

*Help ▸ Community ▸ Share to Discord…* turns an animation into a clip for the community in one step:

1. Pick the animation, **GIF** (plays everywhere) or **MP4** (sharper and smaller, where the
   browser can encode video), the size (360 to 720 pixels on the longer side) and the frame rate.
   **Fit the animation** frames the character itself; a project with a fixed framing can keep it.
   GIFs sit on a background colour, or are transparent with hard edges.
2. Choose where to save the file. The clip is rendered (up to 20 seconds) and saved.
3. The **#showcase** forum of the [Rigby2D Discord](https://discord.gg/VQZ875eq6s) opens. Start a post,
   drop the file in, pick a tag and post. (First time? Join with the link above.)

GIFs use one palette for the whole clip and store only what changes between frames, so a short
loop is usually well under a megabyte.
