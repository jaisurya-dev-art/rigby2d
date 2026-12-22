# Poses and face controls

The **pose library** stores poses you reuse: expressions, hand shapes, mouth shapes, a character's
idle stance. **Face controls** are sliders that blend between poses, so a single slider takes a face
from happy to thinking. Both live at the bottom of the inspector, in **Poses & face controls**.

![NILA's three face poses: Happy, Surprised and Thinking](images/expressions.jpg "NILA's pose library: Happy, Surprised and Thinking, each a saved pose of bones and image swaps")

## The pose library

![The Poses & face controls section with NILA's three poses and her Mood slider](images/poses-faces.jpg "Three poses and one face control in NILA's project")

### Saving a pose

1. Pose the character. Select the bones the pose is about (for a face: the head, brows, eyes,
   pupils and mouth), or select nothing to save every bone.
2. Type a name and press **Save pose** (**Save pose (all)** with nothing selected).

A pose stores the bones' transforms **and the images their slots show**, so mouth shapes, eyes
closed or open, and hand drawings are part of it.

### Using a pose

| Button | Does |
| --- | --- |
| **Apply** | Puts the pose on the rig, at the **Apply at** amount (0 to 100%). In Setup mode it changes the setup pose; in Animate mode it sets keys at the current frame. |
| **Update** | Replaces the pose with the current pose of the same bones. |
| **✕** | Deletes the pose. |

Applying at less than 100% blends from the current pose toward the saved one: a half smile, a
slight lean.

## Copying and flipping a pose

*Edit ▸ Pose ▸ Copy pose* (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd>) copies how the selected bones (every
bone when none is selected) are posed at this frame. *Edit ▸ Pose ▸ Paste pose* (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd>)
puts it back at the playhead: keys in Animate mode, the setup pose in Setup mode. Use it to hold a
pose, or to reuse one in another animation.

*Edit ▸ Pose ▸ Paste flipped* (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd>) swaps left and
right: the left arm's pose goes onto the right arm (by name: `_l`/`_r`, `.L`/`.R`, `left`/`right`) and
centre bones turn the other way. Each bone's change from its setup pose is mirrored, so it works for
any rig whose two sides were built as mirrors (for example with *Mirror to the other side*). That's
the quick way to make the second half of a walk cycle.

## Face controls

Face controls are sliders (in the Film workspace) that blend from one pose to another. Use them to
build a face rig: *Brows up*, *Eyes closed*, *Mouth open*, or a *Mood* slider from happy to thinking.

### Adding a control

Save the poses first. Then, under **Face controls**, type a name, choose the pose it blends to, and
press **Add control**. A control blends from the setup pose to its pose; choose a **from** pose to
blend between two poses instead (NILA's *Mood* goes from *Happy* to *Thinking*).

### Using a control

- In **Setup mode**, dragging the slider blends the setup pose.
- In **Animate mode**, dragging the slider keys the blend at the current frame.

Rotations take the short way round, and image swaps switch at the halfway point, so eyes close and
mouths change cleanly in the middle of a blend.

### Lip-sync from loudness

Each control has a **Lip-sync** button: it keys the control on every frame from the loudness of the
animation's first audio track. A *Mouth open* control then opens on speech and closes in silence.
For mouth shapes per sound, use [viseme lip-sync](lip-sync.md) instead.

## 2.5D turn

A head (or a body) can turn left and right, and tilt up and down, as if it were 3D, with one control. Select the bone the
parts hang from (the head) and, in the inspector's **2.5D turn** section, press **Make turnable**.
Every picture on that bone and the bones below it turns together:

- Each part gets a **depth** from the draw order: front hair and the nose near, the face in the
  middle, ears and back hair far. Near parts move more when the head turns; parts behind move the
  other way.
- The parts sit on a **curved surface** across their width, so the side turning away foreshortens
  and the side turning in widens.
- Image parts become grid meshes, so they can bend.

Drag the new **control bone** (`head-turn-control`, placed above the head): left and right turns the
head, up and down tilts it, and diagonally does both. Or use the **Turn** and **Tilt** sliders in the
section (double-click one for straight ahead). In Animate mode the sliders key the control bone; key
it like any bone to make a character look around.

| Setting | Meaning |
| --- | --- |
| **Angle** | The largest turn, at the control's full reach (20° by default). |
| **Tilt angle** | The largest tilt up or down (12° by default). |
| **Roundness** | How curved the surface is: 0 flat (parts only slide), 1 a full cylinder. |
| **Depth of each part** | How near each part is: higher moves more. |

### Shaping a side by hand

The automatic turn is a first draft. To make a side look exactly right (a cheek that should hide, a
nose that should poke out further), shape it by hand:

1. Under **Shape a side by hand**, press **Left**, **Right**, **Up** or **Down** (in Setup mode).
   The head turns fully that way in the viewport and an orange grid appears over it.
2. Drag the orange points until that view looks right. Shift-click picks several points, and so does
   a box: drag from outside the grid, or hold Shift or Ctrl and drag anywhere. Dragging inside the
   grid moves them all.
3. Press **Done**. The head goes back to straight ahead.

Every angle in between blends from straight ahead to the shape you drew, so you only fix the far
sides. A shaped side shows a check mark; press it again to change it, or **Reset this side** to go
back to the automatic turn. The shaping is a [warp deformer](meshes.md#warp-deformers) named
`head-turn-shape`, baked into the turn animations, so it exports with them.

**Rebuild** measures the parts again after you change the pictures or bones (shaped sides are kept);
**Remove** takes the turn out (the meshes stay). Changing the angle, roundness or a depth rebuilds it at once, and keys on
the control bone are kept.

The turn is ordinary skeleton data, so every runtime plays it: two animations of mesh deform keys
(`head-turn`, left to right, and `head-turn-tilt`, down to up) and two additive slider constraints
that play them from the control bone's x and y. Additive means turn and tilt combine, and they add to
any other mesh animation on those parts. In a game, move the control bone to make the character look
at something: the player, the cursor, whoever is talking.

## Limb depth

An arm or a leg can swing toward or away from the camera, like a knee raised at the viewer, a punch
thrown at the camera or a leg kicking back, with one control per limb. Select the upper arm or thigh
and, in the inspector's **Limb depth** section, press **Add depth** (in Setup mode). The section finds
the limb's bones (the upper limb, the lower limb below it, and the hand or foot below that) and the
parts on them.

Drag the new **control bone** (`upperarm-depth-control`, beside the elbow or knee): along the limb
swings the forearm or shin around the elbow or knee, across it swings the upper arm or thigh around
the shoulder or hip. Or use the **Forearm** (**Shin**) and **Upper arm** (**Thigh**) sliders: left is
away from the camera, right is toward it, double-click for flat. In Animate mode the sliders key the
control bone.

Or tick **Drag the hand to set the depth** (**Drag the foot**): a **handle** bone appears where the
hand or foot is. Drag it and the forearm or shin turns to follow it. Drag it toward the elbow or
knee and the forearm or shin swings toward the camera, the hand or foot landing right on the handle,
like pushing a punch at the viewer. Keying the handle animates both at once. The upper arm or thigh
still swings with the control bone.

The swing starts from whatever pose the limb is in. To raise a knee at the camera, turn the thigh out
to the side and let the shin hang, then swing the thigh toward the camera: the thigh shortens, the
knee comes up in front of the hip, and the shin keeps hanging below it at its full length.

When a bone swings:

- Its parts **foreshorten** along the bone like a tube: the end keeps some depth (an opening seen
  at an angle), what reaches past the joint keeps its shape and outline, and with **perspective**
  the near end gets wider.
- The next bone comes in to the shortened joint and keeps its own direction and length.
- The **hand or foot** grows toward the camera and foreshortens with the forearm or shin.
- **In front and behind** change places: a forearm swinging away goes behind the upper arm and its
  sleeve covers the hand; a forearm, or a thigh, swinging toward the camera comes in front.
- With **In front of the body**, a limb pointing at the camera comes in front of everything else
  but the part it hangs from (a thigh stays tucked under the hips).
- An **elbow or knee piece** keeps its shape. A **cuff** (a sleeve opening, a trouser hem) is drawn
  as seen pointing at the camera: it opens up from a flat line as its bone turns toward the camera,
  and the hand or foot comes out in front of it.
- Pointing at the camera, you **see into the sleeve** or trouser leg: a darker copy of the forearm
  or shin becomes the opening at its end, rimmed by its own outline. It is made for you when the
  forearm or shin is a sleeve or trouser leg (it has a cuff or a wrist or ankle piece, or its name
  says so). A bare forearm or shin has none: the hand or foot closes it.
- A **wrist or ankle** piece (a bit of bare arm or leg drawn under the sleeve, named wrist, ankle or
  exposed) comes out of that opening, with the hand or foot in front of it.
- With **Shading**, the side swinging away gets darker.

| Setting | Meaning |
| --- | --- |
| **Angle** | The largest swing out of the picture, at the control's full reach (80° by default). |
| **Perspective** | How much wider the near end gets: 0 none. |
| **Hand size** / **Foot size** | How much the hand or foot grows toward the camera. |
| **Shading** | How much darker the far side gets: 0 off. |
| **In front of the body** | A limb pointing at the camera is drawn in front of everything but the part it hangs from (on by default). |
| **See into the sleeve** / **See into the trouser leg** | Pointing at the camera, the end of the forearm or shin opens into the sleeve or trouser leg (on for clothing, off for a bare limb). |
| **Drag the hand** / **Drag the foot** | The forearm or shin follows a handle, and swings toward the camera as the handle nears the elbow or knee (off by default). |
| **Parts** | Each part's role: upper limb, lower limb, hand or foot, elbow or knee piece, cuff, wrist or ankle, or not part of it. |

Parts are found from the bones they are on; a part named elbow, knee or joint becomes the elbow or
knee piece, and one named cuff, opening or hem becomes the cuff. Nothing is drawn for you: draw what
a swing reveals yourself, such as a separate hand, the forearm under a sleeve, an elbow piece or the
sleeve opening.

**Rebuild** measures the limb again after you change the pictures or bones; **Remove** takes the
depth out (the meshes stay). Changing a setting rebuilds it at once, and keys on the control bone are
kept.

The depth is ordinary skeleton data, so every runtime plays it: two animations (`upperarm-depth` for
the lower limb and `upperarm-depth-upper` for the upper one) with mesh keys in each bone's own space,
translate keys that bring the next bone in, hand or foot scale keys, and alpha keys on copies of the
limb's parts (named `-over`) that put the near part in front. Two additive slider constraints play
them from the control bone's x and y. The copies are how parts change places without draw order keys,
which would replace the character's own draw order. Deform keys you add to the limb's parts yourself
are not copied to the copies.

## Poses in exports

Poses and face controls are editing tools: they are saved in the `.rigby` file but not in skeleton
exports. What they produce (keys and image swaps) is ordinary animation data, so it exports and plays
in every runtime.

## Through MCP

`save_pose`, `apply_pose`, `delete_pose`, `add_face_control`, `set_face_control` and
`delete_face_control` work on `.rigby` files. See the [MCP tools](mcp-tools.md).
