# Keyboard shortcuts

Rigby2D has two shortcut presets, and you can make your own. Choose one in *Preferences ▸ Interface*;
*Help ▸ Keyboard shortcuts* lists the keys of the active preset, with a search box and the preset
switch. On macOS, <kbd>Ctrl</kbd> also works as <kbd>Cmd</kbd>. Buttons show their shortcut in the
tooltip when you hover them, in the keys of the active preset.

- **Spine-like** (default): the keys Spine animators know, with tools and playback on the left hand (B, N, C, V, X, Z; Q, W, E, A, S, D,
  R, F), as in common 2D animation tools.
- **Blender-like**: G, R, S for translate, rotate and scale, I to key, the arrow keys for time.

Actions named *State machine panel: …* work only while the pointer is over that panel, as
Blender's <kbd>T</kbd> and <kbd>N</kbd> open a region's sidebars. Over the panel, <kbd>T</kbd>
shows or hides the Inputs column and <kbd>N</kbd> the Inspector; everywhere else those keys keep
their editor-wide action (<kbd>N</kbd> is the create bone tool in the Spine-like preset).

## Your own shortcuts

**Customize…** next to *Keyboard shortcuts* in *Edit ▸ Preferences ▸ Interface* (or in *Help ▸
Keyboard shortcuts*) makes a **Custom**
keymap, starting from the preset you use. Every action can then be changed:

| To | Do |
| --- | --- |
| Change a key | Click it and press the new key (with <kbd>Ctrl</kbd>, <kbd>Shift</kbd> or <kbd>Alt</kbd> if you like). <kbd>Esc</kbd> cancels. |
| Add another key | Click **+** and press it. An action can have several. |
| Remove a key | Hover it and click **×**. |
| Undo your changes to an action | Click the reset button (the circular arrow): it goes back to the preset you started from. |
| Start over | **Start again from** a preset. |
| Keep or share a keymap | **Export…** saves it as a `.json` file; **Import…** loads one. |

A key that another action already used moves to the new one, and the dialog says which action lost
it. <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>1</kbd> to <kbd>9</kbd> stay with saved layouts.
Changes save as you go, apply to every Rigby2D window at once (detached panels too), and switching
to another preset keeps your keymap for later.

## The presets

This table is generated from the editor's keymap, so it always matches the current version.

<!-- generated:shortcuts -->

| Action | Spine-like (default) | Blender-like |
| --- | --- | --- |
| Pose tool | <kbd>B</kbd> | <kbd>P</kbd> |
| Create bone tool | <kbd>N</kbd> | <kbd>B</kbd> |
| Rotate tool | <kbd>C</kbd> | <kbd>R</kbd> |
| Translate tool | <kbd>V</kbd> | <kbd>G</kbd> |
| Scale tool | <kbd>X</kbd> | <kbd>S</kbd> |
| Shear tool | <kbd>Z</kbd> | <kbd>H</kbd> |
| Switch Setup / Animate | <kbd>Tab</kbd> | <kbd>Tab</kbd> |
| Play forward / stop | <kbd>Space</kbd> or <kbd>D</kbd> | <kbd>Space</kbd> |
| Play backward / stop | <kbd>A</kbd> | <kbd>Shift</kbd>+<kbd>Space</kbd> |
| Play mode: try the character with game controls | <kbd>F5</kbd> | <kbd>F5</kbd> |
| Go to first frame | <kbd>Q</kbd> | <kbd>Home</kbd> |
| Go to last key | <kbd>E</kbd> | <kbd>End</kbd> |
| Next key | <kbd>W</kbd> | <kbd>↑</kbd> |
| Previous key | <kbd>S</kbd> | <kbd>↓</kbd> |
| Next frame | <kbd>R</kbd> or <kbd>→</kbd> | <kbd>→</kbd> |
| Previous frame | <kbd>F</kbd> or <kbd>←</kbd> | <kbd>←</kbd> |
| Forward 10 frames | <kbd>Shift</kbd>+<kbd>R</kbd> | <kbd>Shift</kbd>+<kbd>→</kbd> |
| Back 10 frames | <kbd>Shift</kbd>+<kbd>F</kbd> | <kbd>Shift</kbd>+<kbd>←</kbd> |
| Toggle looping | <kbd>Ctrl</kbd>+<kbd>R</kbd> | <kbd>Ctrl</kbd>+<kbd>R</kbd> |
| Key changed properties | <kbd>K</kbd> | <kbd>I</kbd> |
| Key the current tool's property | <kbd>L</kbd> | <kbd>K</kbd> |
| Key all transforms of the selection | <kbd>Ctrl</kbd>+<kbd>L</kbd> | <kbd>Ctrl</kbd>+<kbd>K</kbd> |
| Key everything shown in the dopesheet | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd> |
| Toggle auto key | – | – |
| Deselect | <kbd>Esc</kbd> | <kbd>Alt</kbd>+<kbd>A</kbd> or <kbd>Esc</kbd> |
| Fit the skeleton in view | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> | <kbd>F</kbd> |
| Frame the selection | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd> | <kbd>.</kbd> |
| Select all bones | <kbd>Ctrl</kbd>+<kbd>A</kbd> | <kbd>A</kbd> or <kbd>Ctrl</kbd>+<kbd>A</kbd> |
| Select the parent bone | <kbd>[</kbd> | <kbd>[</kbd> |
| Select the child bones | <kbd>]</kbd> | <kbd>]</kbd> |
| Select the whole branch | <kbd>Ctrl</kbd>+<kbd>]</kbd> | <kbd>Ctrl</kbd>+<kbd>]</kbd> |
| Duplicate the selected bone with its branch | <kbd>Ctrl</kbd>+<kbd>D</kbd> | <kbd>Shift</kbd>+<kbd>D</kbd> |
| Add an empty slot (for a clipping mask, bounding box, point or path) | <kbd>Shift</kbd>+<kbd>N</kbd> | <kbd>Shift</kbd>+<kbd>N</kbd> |
| Group the selected slots into a folder | <kbd>Ctrl</kbd>+<kbd>G</kbd> | <kbd>Ctrl</kbd>+<kbd>G</kbd> |
| Ungroup the selected slot's folder | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> |
| Mirror the selected bone to the other side | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> |
| Copy pose | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> |
| Paste pose | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> |
| Paste pose flipped | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> |
| Zoom to 100% | <kbd>Ctrl</kbd>+<kbd>F</kbd> | <kbd>Ctrl</kbd>+<kbd>F</kbd> |
| Hide or show overlays | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd> | <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>Z</kbd> |
| Show or hide bones | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> |
| State machine panel: show or hide the inputs | <kbd>T</kbd> | <kbd>T</kbd> |
| State machine panel: show or hide the Inspector | <kbd>N</kbd> | <kbd>N</kbd> |
| Cut selected keys | <kbd>Ctrl</kbd>+<kbd>X</kbd> | <kbd>Ctrl</kbd>+<kbd>X</kbd> |
| Copy selected keys | <kbd>Ctrl</kbd>+<kbd>C</kbd> | <kbd>Ctrl</kbd>+<kbd>C</kbd> |
| Paste keys at the playhead | <kbd>Ctrl</kbd>+<kbd>V</kbd> | <kbd>Ctrl</kbd>+<kbd>V</kbd> |
| Paste keys reversed at the playhead | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> |
| Delete selected key, bone or slot | <kbd>Delete</kbd> or <kbd>Backspace</kbd> | <kbd>Delete</kbd> or <kbd>Backspace</kbd> |
| Undo | <kbd>Ctrl</kbd>+<kbd>Z</kbd> | <kbd>Ctrl</kbd>+<kbd>Z</kbd> |
| Redo | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> or <kbd>Ctrl</kbd>+<kbd>Y</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> or <kbd>Ctrl</kbd>+<kbd>Y</kbd> |
| Open | <kbd>Ctrl</kbd>+<kbd>O</kbd> | <kbd>Ctrl</kbd>+<kbd>O</kbd> |
| Save | <kbd>Ctrl</kbd>+<kbd>S</kbd> | <kbd>Ctrl</kbd>+<kbd>S</kbd> |
| Save as | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> |
| Save incremental | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> |
| Export | <kbd>Ctrl</kbd>+<kbd>E</kbd> | <kbd>Ctrl</kbd>+<kbd>E</kbd> |
| Close menus | <kbd>Esc</kbd> | <kbd>Esc</kbd> |
| Preferences | <kbd>Ctrl</kbd>+<kbd>,</kbd> | <kbd>Ctrl</kbd>+<kbd>,</kbd> |
| Find a command | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> | <kbd>F3</kbd> or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> |

<!-- /generated:shortcuts -->

## Mouse

| Where | Action | Does |
| --- | --- | --- |
| Viewport | Click | Select a bone or image. |
| Viewport | <kbd>Ctrl</kbd>+click | Add to or remove from the selection. |
| Viewport | Drag empty space | Box select (or transform the selection with a transform tool). |
| Viewport | Right or middle drag | Pan. |
| Viewport | Wheel | Zoom. |
| Dopesheet | Click / <kbd>Ctrl</kbd>+click / drag a box | Select keys. |
| Dopesheet | Drag a key | Move the selected keys. |
| Dopesheet | Drag a selection edge in the ruler | Retime the selected keys. |
| Dopesheet, graph | Right-click a key | Copy, curve presets and delete. |
| Dopesheet | Right-click anywhere (keys copied) | *Paste here*: paste at that frame. |
| Graph | Wheel / <kbd>Shift</kbd>+wheel | Zoom / pan values. |
| Graph | <kbd>Ctrl</kbd>+wheel / <kbd>Alt</kbd>+wheel | Zoom / pan time. |
| Graph | Double-click | Fit the curves. |
| Graph | <kbd>Alt</kbd>+drag a handle | Move one handle on its own. |
| Mesh vertices | <kbd>Ctrl</kbd>+click / <kbd>Ctrl</kbd>+drag | Select several vertices. |
| Mesh weights | <kbd>Shift</kbd>+drag | Subtract weight. |

## Editing SVG artwork

While [editing vectors](importing-art.md#drawing-and-editing-vectors), <kbd>Ctrl</kbd>+<kbd>A</kbd>
selects every shape in the current drawing. <kbd>Delete</kbd> removes the selected point or
shapes. With the pen, <kbd>Enter</kbd> or <kbd>Esc</kbd> ends the current path.

## Other keys

| Keys | Does |
| --- | --- |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>1</kbd>…<kbd>9</kbd> | Load a saved layout (*View ▸ Panels*). |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Run the script in the script editor. |
| <kbd>F</kbd> or <kbd>Home</kbd> | Frame every state (State machine graph, when it has the focus). |
| <kbd>/</kbd> | Search these docs. |
| <kbd>F5</kbd> | Play mode: start or stop (Game workspace). <kbd>Esc</kbd> also stops. See [Play mode](play-mode.md). |
| <kbd>F4</kbd> | While playing: restart (entry states, default inputs, back in place). |
| <kbd>F6</kbd> / <kbd>F7</kbd> / <kbd>F8</kbd> / <kbd>F9</kbd> | While playing: pause, one frame forward, slow motion, record a video. |
