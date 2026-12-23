# Artwork

## What the layers need

- One layer for each part that moves on its own, on a transparent background.
- PNGs: every file has the **same canvas size**, with the part drawn in its place. A layered PSD also works.
- The character stands on the bottom edge of the canvas, centered.
- Parts overlap at the joints. Extend an upper arm under the shoulder and a forearm under the elbow, with round
  ends, so nothing opens up when it bends.
- Hidden parts are drawn complete: the torso behind an arm, the eye behind its lid.

A single flattened picture has none of this. Ask the user for layers.

## Names

AutoRig reads layer names. Case, separators and word order do not matter: `upperarm_l`, `L UpperArm` and
`Left Upper Arm` are the same.

| Part | Names |
| --- | --- |
| Head | `head`, `face`, `neck`, `hair`, `hat`, `ear` |
| Face | `eye`, `pupil`, `brow`, `nose`, `mouth`, `jaw` |
| Body | `torso`, `body`, `chest`, `pelvis`, `hips`, `skirt` |
| Arm | `upperarm`, `forearm`, `hand`, or `arm` for a whole arm |
| Leg | `thigh`, `shin`, `foot`, or `leg` for a whole leg |
| Other | `tail`, `wing` |

- **Sides are the character's own**: `l`, `left`, `r` or `right`. When the character faces the viewer, its left
  is on the **right** of the picture.
- **Order**: number PNG files from back to front, as in `01_hair_back.png` and `12_head.png`. The number is not
  part of the name. Photoshop's `_0000_name.png` exports count from the front, and both the editor and
  `rigby_file.py` handle that.
- **Alternates**, such as `hand_open_l` and `hand_fist_l` or `mouth_a` and `mouth_o`, are separate layers.
  AutoRig puts them on the same bone.

## Where an image goes

Imports put the world origin at the **bottom center** of the canvas. For a layer whose visible pixels run from
`left, top` to `right, bottom` on a canvas `W` by `H` (Y down, `right` and `bottom` exclusive):

```
x = (left + right) / 2 - W / 2
y = H - (top + bottom) / 2
width = right - left
height = bottom - top
```

Crop the PNG to that box. `rigby_file.py layers` does all of this.

On a bone other than the root, convert `x`, `y` into the bone's space and set `rotation` to minus the bone's
world rotation, so the picture stays upright.
