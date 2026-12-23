# Animation

With the MCP tools, `batch_edit` writes many keys in one call. The values below mean the same there, but
bones and slots are given by name.

```json
{
  "name": "wave",
  "duration": 1,
  "bones": [
    { "bone": 1, "rotate": [
      { "time": 0, "value": 0, "curve": { "bezier": [0.42, 0, 0.58, 1] } },
      { "time": 0.5, "value": 25, "curve": { "bezier": [0.42, 0, 0.58, 1] } },
      { "time": 1, "value": 0 }
    ] }
  ],
  "slots": [
    { "slot": 0, "attachment": [{ "time": 0, "value": "hand_open" }, { "time": 0.5, "value": "hand_fist" }] }
  ],
  "events": [{ "time": 0.5, "name": "footstep" }]
}
```

`duration` is required and is not worked out from the keys. Set it to the last key's time or later. Use one
entry for each bone or slot, with all its channels inside.

## Bone channels

| Channel | Value | Applied to the setup pose |
| --- | --- | --- |
| `rotate` | degrees | added |
| `translate` | `[x, y]` | added, in the parent's space |
| `scale` | `[x, y]` | multiplied |
| `shear` | `[x, y]` | added |
| `translateX`, `translateY`, `scaleX`, `scaleY`, `shearX`, `shearY` | number | the same, one axis |
| `inherit` | mode name | replaced |

Use either the combined channel or its single axes on a bone, not both.

Rotation goes straight from one number to the next, with no shortest path. From 170 to -170 turns 340 degrees
the long way. Write 170 to 190.

## Slot channels

| Channel | Value |
| --- | --- |
| `attachment` | attachment name, or `null` to hide it |
| `color` | `[r, g, b, a]`, 0 to 1. Replaces the slot's color |
| `rgb`, `alpha` | the same, separately |
| `rgba2`, `rgb2` | two-color tint: 7 or 6 numbers |

## Curves

A key's `curve` shapes the way **to the next key**: leave it out for linear, `"stepped"` to hold, or
`{ "bezier": [x1, y1, x2, y2] }` as in CSS `cubic-bezier()`. `x1` and `x2` stay within 0 to 1. `y` can go past
it for an overshoot.

- Ease in and out: `[0.42, 0, 0.58, 1]`
- Ease in: `[0.42, 0, 1, 1]`
- Ease out: `[0, 0, 0.58, 1]`

## Other timelines

- `drawOrder`: `{ "time", "value" }`. `value` is a list of `{ "slot": index, "offset": places }` from the setup
  order (positive is toward the front), or `null` to go back to it. List every slot you mean to move.
- `events`: `{ "time", "name" }` and optional `int`, `float`, `string`. The event must be defined in `events`
  at the top level.
- `ik`: `{ "constraint": index, "keys": [{ "time": 0, "value": { "mix": 1, "bendPositive": true } }] }`
- `deform`: vertex offsets of a mesh. Use the editor for these.

## Motion that looks right

- **Loops**: the last key equals the first, and sits at `duration`. For a full turn, end 360 degrees away.
- **Read the rig first.** Look at bone directions, lengths and IK in the setup pose. Which way a positive
  rotation moves a limb depends on how the bone points and on any mirrored parent.
- **Limbs with IK**: move the target bone. Keys on the chain's own rotations do nothing at mix 1.
- **Check the elbow.** IK can solve a raised hand with the elbow up and the hand hanging below it. The file is valid
  and looks wrong. Flip the bend for that animation with an `ik` key at time 0 (`bendPositive`, the opposite of the
  setup value), and keep the target closer than the length of the whole limb.
- **Start small.** 2 to 6 degrees reads as breathing, 10 to 20 as a gesture, 30 or more as an action.
- **Overlap.** Give the chest, head, arms and hair the same motion a little later each, 0.05 to 0.15 seconds.
  Everything turning on the same frame looks mechanical.
- **Loops with offset parts** still need equal first and last values. Shift the middle keys, not the ends.
- **Idle**, 2 to 3 seconds: hip down and up a few pixels, chest and head a few degrees, feet still.
- **Walk**, about 1 second: contact, down, passing, up, then the same mirrored from half the duration. The hip
  is lowest just after contact. Arms swing against the legs. A foot on the ground moves back at an even speed,
  so keep it linear.

Then check it: `lint_animations` finds jumps and loops that do not close, and `sample_pose` gives world
positions at any time. Look at frames at the first key, the middle and the last key.
