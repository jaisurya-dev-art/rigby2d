# Animating

Animations change the rig over time: bone transforms, image swaps, colors, mesh deformation,
constraint values, draw order and events. Each is stored as keys relative to the setup pose, so
animations work on any skin and can be layered in games.

![The dopesheet of NILA's wave animation: rotate keys for the arm, head and neck, and image swaps](images/dopesheet.jpg "The dopesheet: each row is a channel, each diamond a key")

## Animations

| To | Do |
| --- | --- |
| Create an animation | **+** (*New animation*) in the timeline. You switch to Animate mode. |
| Choose one | The animation menu at the left of the timeline. |
| Rename it | Edit the name field next to **+**. |
| Set its length | **Length**, in frames with the seconds in brackets. Type `90` for 90 frames or `3s` for 3 seconds (converted at the project frame rate). Keys after the end make it longer. |
| Scrub across the loop point | With **Loop** on, dragging the playhead past the end carries on from the start (and past the start from the end), in the dopesheet and the graph, so you can see what changes where the animation loops. |
| Fix keys between frames | Keys keep their time in seconds, so changing the frame rate can leave them between frames (the editor then says how many). Right-click the ruler and choose **Snap keys to frames**: every key in every animation moves to the nearest whole frame. |
| Play part of it | The two frame fields after Length (**Play from** and **Play to**) loop playback inside that range while you work. The range is saved with the project but never exported: games and renders play the whole animation. The x button plays the whole animation again. |
| Delete it | The *Delete animation* button (the bin). |

The frame rate is a project setting, the **fps** menu in the timeline bar (and *Output ▸ Frame rate* in
the Film workspace); keys snap to its frames.

## Setting keys

Switch to **Animate mode** (<kbd>Tab</kbd>), move the time cursor, change the pose, and key it.
The keying and clipboard commands are under **Edit ▸ Keyframes**.

| Command | Default key | Keys |
| --- | --- | --- |
| **Key** (timeline) | | Everything about the selection: all transforms of the selected bones, or a slot's image. |
| *Key changed properties* | <kbd>K</kbd> | Every change you made that is not keyed yet. |
| *Key current tool* | <kbd>L</kbd> | Rotation with the Rotate tool, position with Translate, and so on. |
| *Key all transforms* | <kbd>Ctrl</kbd>+<kbd>L</kbd> | Rotate, translate, scale and shear of the selected bones. |
| *Key everything shown* | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> | Every bone channel in the dopesheet at the current frame, plus unkeyed changes. |
| **◆** next to a value | | That value. |

**Auto key** in the viewport toolbar keys every change right away.

Without auto key, changes you have not keyed are kept on screen until you key them, or until the
time, the animation or the mode changes; then they are discarded and the status bar says so. Key
buttons show the state: keyed at this frame, changed but not keyed, or not keyed.

### Image swaps and colors

- **Images**: pick another attachment for a slot (in the inspector, or by clicking it in the tree)
  to set an image-swap key. Swaps are stepped: the image changes exactly on the key.
- **Colors**: change a slot's tint in Animate mode and key it.
- **Mesh shapes**: see [Deforming in Animate mode](meshes.md#deforming-in-animate-mode).
- **Constraints**: select a constraint; its mixes and values have key buttons. See
  [Constraints](constraints.md).
- **Events**: see [Keying events](skins-and-events.md#keying-events).

## Playback

| Control | Does |
| --- | --- |
| ⏮ | First frame (<kbd>Q</kbd>). |
| ◀ / ▶\| | Previous / next frame (<kbd>F</kbd> / <kbd>R</kbd>, or the arrow keys). <kbd>Shift</kbd> moves 10 frames. |
| ▶ | Play and stop (<kbd>Space</kbd>). <kbd>A</kbd> plays backward. |
| **Loop** | Play the animation in a loop (<kbd>Ctrl</kbd>+<kbd>R</kbd>). |
| **Boomerang** | With Loop on, play to the end and back again (ping-pong), to check a cycle both ways. A preview only: exports are unchanged. |
| Speed | 0.1× to 2× playback speed, for checking timing. |
| fps | The project's frame rate. |
| Time | At the end of the bar: frame and seconds, or timecode (`MM:SS:FF`, minutes:seconds:frames) and frame in the Film workspace. |

<kbd>W</kbd> and <kbd>S</kbd> jump to the next and previous key; <kbd>E</kbd> to the last key.
Keys are listed for the default *Spine-like* preset; see [Keyboard shortcuts](shortcuts.md).

Physics and audio play with the timeline. Editing while playing is allowed and marks the project as
changed.

## The dopesheet

The dopesheet shows a row for every keyed channel of the animation: each bone's rotate, translate,
scale and shear, slot images and colors, mesh deformation, image sequences, IK and other constraints,
draw order and events. Diamonds are keys; their color tells the curve (stepped keys are purple).

Rows are grouped by bone and slot: bones in hierarchy order (parents first), then slots, each with
its channels together. A group's name is written once, in bold, on its first row; the rows below show
only the channel. The **filter** button next to *Dopesheet* and *Graph* shows only the selected bones'
and slots' rows (every row when nothing is selected), which keeps a 40-bone rig readable. Click a
group's name to select its bone or slot.

Above the rows, the ruler marks every frame that has a key in the rows shown, so the timing of the
whole animation reads at a glance. Right-click the ruler to **select the keys at that frame** (to move
a whole pose in time) or **every key shown**.

### Motion paths

*View ▸ Motion paths* draws, in Animate mode, where the tip of each selected bone goes over the whole
animation: a line through every frame, a larger dot on each key and a ring at the current frame. Use
it to check arcs and spacing. It's an editor overlay only.

### Inserting and deleting time

Right-click the ruler at a frame:

- *Insert a frame after frame N* (or *Insert frames…* for several): every key after it, in every
  track (bones, slots, deform, IK and constraints, sequences, draw order, events and markers), moves
  later, and the animation grows. Use it to give a move more time without retiming keys by hand.
- *Delete the frame after frame N* (or *Delete frames…*): the keys on those frames are removed, later
  keys move back, and the animation gets shorter.

### Markers

Right-click the ruler ▸ *Add a marker at frame N…* names a frame: a contact, a beat of the music, a
line of dialogue. Markers show as amber flags with their names on the ruler. Right-click one to
rename or delete it. They move with *Insert* and *Delete time*, are kept in the work file and part of
undo, and are never exported.

### Breakdowns

The **breakdown** button (next to retime) poses the selected bones part of the way between their
previous and next keys, and keys that pose at the playhead: drag its slider (0% is the previous key,
100% the next), or pick 25%, 50% or 75%. With nothing selected it works on every keyed bone. It's the
quickest way to favour one key in an in-between, as with the breakdown tools of Blender and Harmony.

A thin **tween line** joins each key to the next where the value blends between them, so you can see at
a glance where something moves and where it holds. A stepped key has no line after it, and image
swaps, draw order and events never have one, since they switch exactly on the key. Turn the lines off
with *View ▸ Timeline ▸ Tween lines*.

| To | Do |
| --- | --- |
| Move the time cursor | Click or drag in the ruler or an empty area. |
| Select a key | Click it. <kbd>Ctrl</kbd>+click adds to the selection. |
| Select several | Drag a box around them. |
| Move keys | Drag a selected key; the others move with it. |
| Select whole frames | Turn on *Select whole frame columns* (the columns button) and drag across the ruler area: every key in those frame columns. |
| Select several areas | <kbd>Alt</kbd>+drag adds another area, or turn on *Multi-select* (next to it) so every drag adds one. |
| Retime keys | Click *Retime* (the double arrow) and drag an edge of the selection (or right-drag at any time): the keys stretch or squeeze relative to the opposite edge. |
| Change the curve | Right-click a key: *Linear*, *Ease in-out*, *Ease in*, *Ease out* or *Stepped*. |
| Cut, copy and paste | Right-click a key ▸ *Cut* or *Copy*; once keys are copied, right-click any spot ▸ *Paste here* pastes at that frame. |
| Zoom the timeline | <kbd>Ctrl</kbd>+wheel zooms time around the cursor, <kbd>Alt</kbd>+wheel pans. Zoom all the way out to see the whole animation again. |
| Delete keys | Right-click ▸ *Delete key*, or <kbd>Delete</kbd>. |

Keys always land on whole frames.

### Copy and paste keys

Select keys and press <kbd>Ctrl</kbd>+<kbd>C</kbd> (or the *Copy* button, or right-click ▸ *Copy*); <kbd>Ctrl</kbd>+<kbd>X</kbd> cuts them. The copied area stays marked in
green and a preview follows the time cursor; move it to where the first key should land and press
<kbd>Ctrl</kbd>+<kbd>V</kbd> (or the *Paste* button). Right-click ▸ *Paste here* pastes at the frame you clicked.
<kbd>Escape</kbd> cancels.

- Keys keep their tracks by name (bone, slot, deformed attachment, IK constraint), so a paste into
  another animation, or after bones were added or deleted, lands on the same tracks. Deform and IK
  tracks the target lacks are created.
- The paste button cycles how existing keys are treated: **Merge** keeps them, **Overwrite**
  replaces the copied span on the copied tracks, **Overwrite all** clears the whole copied area.
  Keys about to be erased show a red ✕ in the preview.
- A paste that runs past the end of the animation asks whether to extend the animation, paste what
  fits, or cancel.
- **Paste reversed** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>, *Edit ▸ Keyframes ▸ Paste reversed*, or
  right-click ▸ *Paste reversed here*) lays the keys down back to front over the same span, with
  every ease mirrored, so the copied motion plays backwards: copy a reach and paste it reversed for
  the return. Stepped keys stay stepped.

Copy and paste work in the detached timeline too.

## Curves

Each key has a curve that shapes the motion to the next key:

| Curve | Motion |
| --- | --- |
| **Linear** | Constant speed. Mechanical. |
| **Ease in-out** | Slow out of the key, fast in the middle, slow into the next. The natural default for most motion. |
| **Ease in** | Starts slowly, ends fast: falling, swinging into a hit. |
| **Ease out** | Starts fast, ends slowly: settling, landing. |
| **Stepped** | Holds the value until the next key: snappy timing, image swaps. |
| **Custom** | Any Bézier shape, set in the [graph editor](graph-editor.md). |

New bone keys are linear. To start them eased or stepped instead, set *Preferences ▸ Editing ▸ Curve
of new keys*; it changes only keys made from then on.

## Tips for good motion

- **Block first, then refine.** Key the main poses with stepped curves, check the timing, then
  switch to eased curves and add breakdowns.
- **Overlap.** Let the head, hands and hair arrive a few frames after the body. Shift their keys in
  the dopesheet, or let [physics](constraints.md#physics) do it for hair and accessories.
- **Use the graph editor** to fix pops and floaty motion: see [Graph editor](graph-editor.md).
- **Use onion skin** to check arcs and spacing: see [Onion skin](onion-skin.md).
- **Save poses** you reuse, such as expressions and hand shapes: see
  [Poses and face controls](poses-and-faces.md).
