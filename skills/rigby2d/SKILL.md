---
name: rigby2d
description: Create, read, edit, check and fix Rigby2D projects (.rigby files, a ZIP of project.json and images) for 2D skeletal animation. Use when asked to rig or animate a 2D character for Rigby2D, turn layered PNGs or a PSD into a .rigby file, write or edit keyframes, or find out why a .rigby file does not open or looks wrong. Also covers the rigby command line and the Rigby2D MCP tools. Not for playing exported animations in a game engine.
license: MIT OR Apache-2.0
---

# Rigby2D projects

Rigby2D is an open-source 2D skeletal animation editor. Its work file is `.rigby`. The `.json`, `.skel`
and `.atlas` files are exports for game engines: change the `.rigby` and export again.

## Pick the way to work

Use the first one you have. The tools run the editor's own code, so they cannot write a broken file.

1. **Rigby2D MCP tools** (`inspect_project`, `autorig`, `batch_edit`, ...): use them for everything.
2. **The `rigby` command**, from a clone of github.com/jaisurya-dev-art/rigby2d (the npm package named
   `rigby` is unrelated): `npx rigby --help`, and `npx rigby call <tool>` for every MCP tool.
3. **Only Python** (a web chat, an API sandbox): use `scripts/rigby_file.py`, next to this file. It needs
   Python 3.8 and nothing else.
4. **No code at all**: write `project.json` by the rules below and tell the user it has not been checked.

Read [references/tools.md](references/tools.md) for 1 and 2.

## Working with only Python

```bash
python scripts/rigby_file.py layers art/ hero.rigby      # same-size PNG layers -> unrigged project
python scripts/rigby_file.py unpack hero.rigby hero/     # hero/project.json + hero/images/*.png
python scripts/rigby_file.py pack hero/ hero.rigby       # checks, then writes the file
python scripts/rigby_file.py check hero.rigby            # errors and warnings, exit code 1 on errors
```

To edit a file: `unpack`, change `project.json`, `pack`. `pack` refuses a project with errors. Add
`--force` to replace an existing file, after the user has agreed or you have kept a copy.

## Rules that make or break a file

1. **References are array indexes, not names**: `bones[].parent`, `slots[].bone`, `ik[].bones`,
   `ik[].target`, and `bone` / `slot` / `constraint` in animations. Inserting or removing a bone or slot
   shifts every index after it. Append new ones at the end when you can.
2. **Parents come first.** A bone's `parent` is smaller than its own index. Bone 0 is `root`, with no
   `parent`. Bone names are unique, and so are slot names.
3. **`slots` is the draw order**, back to front.
4. **Y points up.** Angles are degrees counterclockwise, times are seconds, units are artwork pixels.
   A bone's `x`, `y` and `rotation` are relative to its parent. A region's are relative to its slot's bone,
   and `x`, `y` is the image's center.
5. **A slot shows only the attachment named in `attachment`.** Leave it out and nothing is drawn.
6. **Images match by name**: attachment `image` (or `name` without one) = `images[].name` =
   `images/<name>.png`. `images[].width` and `height` are the PNG's size in whole pixels.
7. **Keys are changes from the setup pose, not absolute values.** `rotate` and `translate` are added,
   `scale` multiplies. "No change" is `0`, `[0, 0]` and `[1, 1]`.
8. **Keys are in time order.** They are not sorted on load. Before its first key a channel shows the setup
   pose, so put a key at time 0.
9. **Unknown keys are dropped** when the editor saves. Do not invent any. Keep the ones you do not
   recognize in a file you edit: they are editor data.

## Smallest project

One image on the root bone. Everything left out has a default.

```json
{
  "format": "rigby-snapshot/1",
  "name": "hero",
  "bones": [{ "name": "root" }],
  "slots": [
    { "name": "head", "bone": 0, "attachment": "head",
      "attachments": [{ "name": "head", "x": 0, "y": 528, "width": 122, "height": 166 }] }
  ],
  "images": [{ "name": "head", "width": 122, "height": 166 }],
  "animations": []
}
```

## Making a character

1. **Get layered art.** One transparent PNG per moving part, all the same canvas size. A single flattened
   image cannot be rigged: say so, and do not fake it. See [references/artwork.md](references/artwork.md).
2. **Make the unrigged project**: `layers` above, or `rigby import-psd`.
3. **Rig it with AutoRig**, not by hand: it places joints, meshes, weights and IK. Use the `autorig` tool,
   `rigby autorig hero.rigby --out rigged.rigby`, or ask the user to run *Tools > AutoRig artwork...* in the
   editor. The browser editor at https://rigby2d.com/editor/ works too, with nothing to install.
   AutoRig needs a project with no bones except the root.
4. **Animate** the rigged file. Read [references/animation.md](references/animation.md) first.
5. **Check and look.** Run `check` or `validate_project`, then look at a rendered frame if you can.
   A valid file can still look wrong.

Write bones by hand only for simple things: a prop, a sign, a machine, a tail.

## Reference files

- [references/project-json.md](references/project-json.md): every part of `project.json`, with examples.
  Read it before writing or editing one.
- [references/animation.md](references/animation.md): keys, curves, and how to build motion that loops.
- [references/artwork.md](references/artwork.md): preparing and naming layers, where to place images.
- [references/tools.md](references/tools.md): MCP tools and the `rigby` command by task.

## When you finish

Say which checks you ran and what they reported. If you could not open the file in Rigby2D, say that and
ask the user to try *File > Open*. If the editor shows an error, fix what it names and check again.
