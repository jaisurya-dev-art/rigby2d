# project.json

A `.rigby` file is a ZIP, stored or deflated:

| Entry | What it is |
| --- | --- |
| `project.json` | The whole document (required). |
| `images/<name>.png` | One PNG for each entry of `images`. |
| `audio/<file>` | Sounds, when there are audio tracks. |
| `actors/<id>/...` | The characters of a scene. |

Keep entries you did not change exactly as they were.

## Top level

| Key | What it holds |
| --- | --- |
| `format` | `"rigby-snapshot/1"` |
| `name` | Project name |
| `bones` | Required, at least one |
| `slots`, `images`, `animations` | The rest of a normal project |
| `skins`, `ik`, `events` | Optional |
| `settings` | Video output: `{ "fps": 30, "width": 1920, "height": 1080, "background": null, "frame": null }` |
| `textureFilter` | `"nearest"` for pixel art |
| `extra` | Transform, path, physics and slider constraints ([below](#other-constraints)) |

A saved file can hold more: `poses`, `controllers`, `slotGroups`, `hidden`, `locked`, `turns`, `limbs`,
`warps`, `welds`, `stateMachines`, `film`, `scene`, `audio`, `guides` and others. Leave them as they are.
Several refer to bones and slots by name, so rename through the editor or the MCP tools.

## Bones

```json
[
  { "name": "root" },
  { "name": "hip", "parent": 0, "x": 0, "y": 300, "rotation": 90, "length": 120 },
  { "name": "chest", "parent": 1, "x": 120, "length": 140 }
]
```

| Key | Default | |
| --- | --- | --- |
| `name` | required | Unique |
| `parent` | none | Index of an earlier bone |
| `x`, `y`, `rotation` | 0 | In the parent's space |
| `scale_x`, `scale_y` | 1 | |
| `shear_x`, `shear_y` | 0 | |
| `length` | 0 | Drawn along the bone's own X axis |
| `inherit` | `"normal"` | `normal`, `onlyTranslation`, `noRotationOrReflection`, `noScale`, `noScaleOrReflection` |

A bone points along its X axis. `hip` above is turned 90 degrees, so it points up, and its child sits at
`x` = 120, the tip of the bone. That child has rotation 0 and points up as well.

To find a point's local position from its world position, undo the parent: subtract the parent's world
position, rotate by minus its world rotation, divide by its world scale.

## Slots

A slot is one place in the draw order, attached to one bone.

```json
{ "name": "hand_l", "bone": 0, "attachment": "hand_open", "color": [1, 1, 1, 1],
  "attachments": [
    { "name": "hand_open", "x": 20, "y": 0, "width": 64, "height": 60 },
    { "name": "hand_fist", "x": 18, "y": 0, "width": 50, "height": 52 }
  ] }
```

`color` is `[r, g, b, a]` from 0 to 1. `blend` is `normal`, `additive`, `multiply` or `screen`.
`dark` is an optional `[r, g, b]` for two-color tint. Without `attachment` the slot starts empty.

## Attachments

`type` defaults to `region`. The others are `mesh`, `linkedmesh`, `boundingbox`, `path`, `point` and
`clipping`.

**Region**: a rectangle showing one image. `name`, `width` and `height` are required. `x`, `y` is the
center, in the slot bone's space. If the bone is rotated, turn the image back: an upright picture on a bone
whose world rotation is 90 needs `"rotation": -90`.

**Mesh**: an image that bends. This one is a strip weighted to two bones:

```json
{ "name": "arm", "type": "mesh", "width": 200, "height": 40,
  "uvs": [0, 1, 0.5, 1, 1, 1, 1, 0, 0.5, 0, 0, 0],
  "triangles": [0, 1, 4, 0, 4, 5, 1, 2, 3, 1, 3, 4],
  "hull": 6,
  "weights": [
    [{ "bone": 0, "x": 0, "y": -20, "weight": 1 }],
    [{ "bone": 0, "x": 100, "y": -20, "weight": 0.5 }, { "bone": 1, "x": 0, "y": -20, "weight": 0.5 }],
    [{ "bone": 1, "x": 100, "y": -20, "weight": 1 }],
    [{ "bone": 1, "x": 100, "y": 20, "weight": 1 }],
    [{ "bone": 0, "x": 100, "y": 20, "weight": 0.5 }, { "bone": 1, "x": 0, "y": 20, "weight": 0.5 }],
    [{ "bone": 0, "x": 0, "y": 20, "weight": 1 }]
  ] }
```

- `uvs`: `u, v` for each vertex, 0 to 1 across the image. `v` is 0 at the **top**, unlike world Y.
- `triangles`: vertex indexes, three for each triangle.
- `hull`: how many vertices are on the outline. They come first, in order around the edge.
- Then one of these: `vertices`, a flat `x, y` list in the slot bone's space, or `weights`, one list for each
  vertex. In `weights`, `x`, `y` is that vertex in **that bone's** space, and the weights add up to 1.

Prefer the `make_mesh` and `auto_weight` tools, or AutoRig, to writing meshes by hand.

**The rest**: `boundingbox`, `path` and `clipping` take `vertexCount` and `vertices` (or `weights`).
`clipping` also takes `end`, the **slot index** where clipping stops. `point` takes `x`, `y` and `rotation`.
`linkedmesh` takes `parent`, the name of the mesh it shares.

## Images

```json
[{ "name": "arm", "width": 200, "height": 40 }]
```

Crop each PNG to its visible pixels. A region's `width` and `height` normally equal the image's.

## Skins

Slots' own `attachments` are the default skin. Other skins hold replacements with the **same attachment
names**, so animations work with every skin:

```json
{ "name": "knight", "slots": [
  { "slot": 0, "attachments": [{ "name": "hand_open", "image": "knight_hand", "x": 20, "y": 0, "width": 70, "height": 66 }] }
] }
```

## IK

```json
{ "name": "ik_hand_l", "order": 0, "bones": [1, 2], "target": 3, "mix": 1, "bendPositive": true }
```

`bones` is one bone, or a parent and its child. `target` is a bone outside that chain, usually a child of the
root. `bendPositive` picks the side the joint bends to. Animate the target bone with `translate`: IK
overrides the rotation of the bones in the chain.

## Other constraints

They live in `extra.constraints` and use bone **names**. `index` is the order shared with `ik[].order`.

```json
{ "extra": { "constraints": [
  { "index": 1, "data": { "type": "physics", "name": "hair_physics", "bone": "hair", "rotate": 1 } }
] } }
```

Add them with `add_constraint` when you can. It works out the offsets for you.

## Events

Define an event before an animation fires it:

```json
[{ "name": "footstep", "int": 0, "float": 0, "string": null }]
```
