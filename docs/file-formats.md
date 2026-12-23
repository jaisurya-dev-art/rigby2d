# File formats

| File | What it is | Made by |
| --- | --- | --- |
| `.rigby` | The work file: a ZIP with `project.json` (the whole document) and `images/*.png`, plus `audio/*` for audio tracks. | *File ▸ Save* |
| `.json` | Skeleton JSON, format 3.8, 4.2 or 4.3. | *Export ▸ JSON + atlas* |
| `.skel` | Binary skeleton. Rigby2D writes format 4.3 and reads 4.2 and 4.3 ([see below](#binary-skel-42)). | *Export ▸ Binary .skel + atlas* |
| `.atlas` + `.png` | Packed images and the position of each image. | Skeleton JSON and binary exports with an atlas |
| `.svg` | A still image of the current pose, with embedded vector and bitmap artwork. | [File ▸ Export ▸ Pose as SVG…](export.md#pose-as-svg) |
| `.scene.json` | A scene for runtimes: actors, clips and depths, naming the stage and character skeletons next to it. | *Export ▸ Scene for runtimes* |

## The `.rigby` work file

One self-contained file, like a `.blend`: bones, slots, skins, constraints, events, animations,
images, and the editor-only data (workspace, film output settings, poses, face controls, audio
tracks). Open it with *File ▸ Open*. Keep it in version control or back it up; exports can always be
made again from it.

When you [import an SVG](importing-art.md#importing-an-svg), the work file keeps the vector
source for each part alongside its rendered pixels. It also remembers the original file name,
layer identifiers, import scale and crop positions for [reimport](importing-art.md#updating-an-imported-svg).
[Slot folders](bones-and-slots.md#slot-groups-and-masks) and their nesting stay in the work file.
Keep the original drawing for external edits and the `.rigby` file for rigging and animation.

To write or edit work files with your own tools, see
[every part of `project.json`](https://github.com/jaisurya-dev-art/rigby2d/blob/develop/skills/rigby2d/references/project-json.md),
with examples, and the [script that checks a file](mcp.md#the-rigby2d-skill).

## Skeleton JSON and `.skel`

The interchange formats runtimes load. Bones are listed so parents come first, slots are in draw
order, attachments live in skins, and animations hold timelines with keys relative to the setup
pose. Images come from the `.atlas` or from loose files in the skeleton's `images` folder.

Rigby2D reads and writes these formats losslessly, for interoperability with your own exported files.
Support was implemented clean-room from public documentation and observation of exported data.

## Scene manifest (`.scene.json`)

```json
{
  "rigbyScene": 1,
  "stage": "street.json",
  "focal": 1000,
  "depth": { "hills": 500 },
  "actors": [
    {
      "id": "nila", "name": "NILA", "bone": "NILA", "slot": "NILA",
      "skeleton": "street.nila.json", "skin": null, "flip": false, "ground": -276,
      "clips": { "meet": [{ "animation": "wave", "start": 0, "in": 0, "out": null, "speed": 1, "loops": 1, "blend": 0 }] }
    }
  ]
}
```

`stage` and `skeleton` are relative to the manifest; each skeleton's atlas has the same name with
`.atlas`. An actor stands on the stage bone `bone` (raised by `ground`, mirrored when `flip`) and is
drawn at the stage slot `slot`. Clips are listed per shot (stage animation): `in`/`out` in
animation seconds (`out` null = the end), `loops` 0 = until the next clip, `blend` = crossfade
seconds from the clip before. `depth` moves top-level stage bones for parallax: a layer at depth
`z` follows `focal / (focal + z)` of the camera bone's motion.

## Coordinates and units

- Units are pixels of the artwork at scale 1.
- Y points **up** (runtimes for Y-down engines, such as Godot, convert).
- Angles are in degrees, counterclockwise.
- Times are in seconds.

## Binary .skel 4.2

Older binary skeletons in format 4.2 open in the editor, convert with `rigby convert` and the MCP
tools, and load in the Rust, C++ (Defold) and C# (Unity) runtimes. Rigby2D always writes 4.3.

Reading 4.2 covers bones, slots, IK, transform and path constraints, regions, weighted meshes and
paths, and animations with bone, IK and deform keys. A 4.2 file that uses anything else (slot colours
or blend modes, named skins, events, physics, slot or draw-order keys) stops with a message naming
it; export that skeleton as JSON instead, which is read in full.

