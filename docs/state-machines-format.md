# State machine format

This is **version 1** of the format and its behaviour, introduced in Rigby2D 0.7. Version 1 files
stay readable forever.

A state machine is stored with the skeleton. The artist builds it in the editor (see [State machines](state-machines.md)). The game sets
**inputs**, and every runtime picks the same states, blends them the same way and fires the same
events on the same frame. This page is the contract that the reference runtime (`src/core/statemachine.js`)
and its ports (Rust, C++, C#, Python) follow. When this page and `src/core` disagree, `src/core` is
right; please open an issue so this page can be fixed.

## Where it is stored

| File | Storage |
| --- | --- |
| Skeleton JSON (3.8, 4.2, 4.3) | A top-level `"stateMachines"` object. Other tools ignore unknown top-level keys, so the file still loads in them. |
| Binary `.skel` | A Rigby extension block appended after the skeleton data (see [Binary block](#binary-block)). |
| `.rigby` work file | Inside `project.json`, the same object. |

```json
"stateMachines": {
  "version": 1,
  "machines": [ { "name": "hero", "inputs": [], "layers": [] } ]
}
```

- `version` is the format version of everything inside. A reader that meets a higher version than it
  knows loads the skeleton, skips the machines and warns.
- Readers keep every key they don't know, at every level, and writers write it back (import and
  export are lossless).
- Names are case-sensitive. References use names in the file; runtimes resolve them to indices when
  they load.
- Keys named `editor` (graph positions, colors, notes) are for the editor only. Runtimes ignore them.
- `markers` (optional) carries the animations' timeline markers, which skeleton JSON has no place for:
  `{ "walk": [{ "time": 0.1, "name": "L" }, { "time": 0.6, "name": "R" }] }`. Writers fill it from
  the animations, and readers give the markers back to them (see [Sync markers](#sync-markers)).

## Machine

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `name` | string | required | Unique in the skeleton. |
| `inputs` | Input[] | `[]` | What the game controls. |
| `layers` | Layer[] | required, at least one | Applied in order, first to last. |

## Inputs

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `name` | string | required | Unique in the machine. |
| `type` | `"bool"`, `"number"`, `"trigger"`, `"enum"`, `"vector2"` | required | |
| `default` | by type | `false`, `0`, none, first value, `[0, 0]` | Value when the machine starts or resets. |
| `min`, `max` | number | none | `number` only: values set by the game are clamped to this range. |
| `values` | string[] | required for `enum` | The allowed names, in order. |
| `buffer` | number ≥ 0 | `0` | `trigger` only: seconds a fired trigger waits for a transition to use it. |
| `description` | string | none | Shown in the editor and in generated code. |

- A **trigger** is set by `fire(name)` and stays set until the end of the next `update`. Every layer
  sees it during that update; then it resets, whether or not a transition used it.
- A trigger with a **`buffer`** stays set for longer: until the end of the update in which a transition
  uses it, or until `buffer` seconds of updates have passed (see [Input buffer](#input-buffer)). A
  press that comes a moment early is not lost.
- Setting an `enum` to a name that is not in `values` is an error in the editor and is ignored by
  runtimes (they log a warning in debug builds).

## Layers

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `name` | string | required | Unique in the machine. |
| `mode` | `"override"`, `"additive"` | `"override"` | How the layer combines with the layers below it. |
| `weight` | number 0..1 | `1` | The layer's influence. |
| `weightInput` | input name | none | A `number` input. When set, the weight is `weight × clamp(input, 0, 1)`. |
| `mask` | Mask | none | Per-bone, per-slot and per-constraint weights. No mask means 1 everywhere. |
| `entry` | state name | required | The state the layer starts in. |
| `states` | State[] | required | |
| `groups` | Group[] | `[]` | Sub-state machines (see [Groups](#groups-sub-state-machines)). |
| `transitions` | Transition[] | `[]` | In priority order: earlier wins. |

### Mask

```json
"mask": { "default": 0, "bones": { "spine": 1, "arm_l": 1, "arm_r": 1 }, "slots": { "gun": 1 }, "constraints": {} }
```

`default` (0..1, default 1) applies to every bone, slot and constraint that is not listed. Values are
explicit per bone: a mask never spreads to children by itself (the editor's presets and "include
children" fill the children in).

## States

Every state has `name` (unique in the layer, and different from every group name in the layer; `any`
is reserved) and `type`, plus:

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `group` | group name | none | The group the state belongs to. |
| `speed` | number | `1` | Playback speed. Negative plays backwards. |
| `speedInput` | input name | none | A `number` input multiplied into the speed. |
| `loop` | bool | `true` | Wrap at the end, or hold the last frame. |
| `actions` | Action[] | `[]` | Run on enter and exit (see [Actions](#actions)). |

### `animation`

| Key | Type | Meaning |
| --- | --- | --- |
| `animation` | animation name | The animation played. |

### `blend1d`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `input` | input name | required | A `number` input. |
| `points` | `{ "animation", "at" }[]` | required | Sorted by `at` on load; equal `at` values keep file order. |
| `sync` | `"normalized"`, `"markers"`, `"none"` | `"normalized"` | How the animations' times are kept together. |

### `blend2d`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `input` | input name | required | A `vector2` input. |
| `points` | `{ "animation", "at": [x, y] }[]` | required | At least one point. |
| `mode` | `"freeform"`, `"directional"` | `"freeform"` | See [Blend weights](#blend-weights). |
| `sync` | as `blend1d` | `"normalized"` | |

### `direct`

| Key | Type | Meaning |
| --- | --- | --- |
| `points` | `{ "animation", "input" }[]` | Each animation's weight is its `number` input, clamped to 0..1. |
| `sync` | as `blend1d` | Default `"none"`. |

### `empty`

Contributes nothing: the layer passes the pose below it through. Useful as the resting state of an
upper layer.

## Groups (sub-state machines)

```json
"groups": [ { "name": "combat", "entry": "slash", "parent": null } ]
```

A group gathers states (and other groups, through `parent`) into one box in the editor. In the
runtime:

- A transition **to** a group goes to the group's `entry` (which may itself be a group).
- A transition **from** a group is available while the current state is anywhere inside that group,
  like an any-state transition that only works inside the group.

Groups are a way to organise and scope transitions; the layer always has exactly one current state.

## Transitions

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `from` | state or group name, or `"any"` | required | |
| `to` | state or group name | required | |
| `conditions` | Condition[] | `[]` | All must hold. Several transitions with the same `from` and `to` act as OR. |
| `exitTime` | number ≥ 0 | none | Normalised time of the source state the transition waits for (see below). |
| `window` | `[start, end]` | none | The part of the source state, in normalised time (0 ≤ start < end ≤ 1), in which the transition may fire (see [Window](#window)). |
| `weight` | number > 0 | none | Makes the transition part of a random pick, taken in proportion to its weight (see [Random picks](#random-picks)). |
| `repeat` | bool | `true` | With `weight`: whether a pick may take it twice in a row. |
| `duration` | number ≥ 0 | `0` | Length of the blend. `0` switches at once. |
| `durationUnit` | `"seconds"`, `"normalized"` | `"seconds"` | `normalized` is a fraction of the source state's length. |
| `offset` | number | `0` | Normalised time the target starts at. |
| `curve` | `"linear"`, `"smooth"`, `[cx1, cy1, cx2, cy2]` | `"linear"` | Blend curve; the array is a cubic Bézier from (0, 0) to (1, 1), evaluated as animation keys are. |
| `mode` | `"crossfade"`, `"inertialize"` | `"crossfade"` | See [Blending](#blending-a-transition). |
| `syncMarkers` | bool | `false` | Start the target at the same marker phase as the source (see [Sync markers](#sync-markers)). |
| `interrupt` | `"none"`, `"source"`, `"target"`, `"sourceThenTarget"`, `"targetThenSource"` | `"none"` | Which transitions may cut in while this one blends. |
| `orderedInterruption` | bool | `true` | With `source`: only source transitions earlier than this one may interrupt. |
| `self` | bool | `false` | `from: "any"` (or a group) only: may fire when the current state is already `to`. |
| `actions` | Action[] | `[]` | Run when the transition starts. |

A transition with no conditions and no `exitTime` fires as soon as it is checked. The editor warns
about this (it is usually a mistake), but it is valid.

### Conditions

| Input type | Shape | Holds when |
| --- | --- | --- |
| `bool` | `{ "input": "grounded", "value": true }` | the input equals `value` (default `true`). |
| `number` | `{ "input": "speed", "op": ">", "value": 0.1 }` | the comparison holds. `op` is one of `==`, `!=`, `<`, `<=`, `>`, `>=`. |
| `trigger` | `{ "input": "jump" }` | the trigger is set. |
| `enum` | `{ "input": "weapon", "op": "==", "value": "bow" }` | `op` is `==` or `!=`. |
| `vector2` | `{ "input": "move", "component": "length", "op": ">", "value": 0.5 }` | `component` is `x`, `y` or `length`; numeric ops. |

Numbers are compared exactly as stored (64-bit floats in every runtime).

### Exit time

A state's **length** is its animation's duration (for blend states, see [Blend weights](#blend-weights)).
Its **normalised time** `n` is the time played divided by the length; it keeps growing past 1 on a
looping state. A state with length 0 has `n = 1` from the start.

When `n` moves from `n0` to `n1` in an update, a transition's `exitTime` `e` is met:

- if the state loops and `e < 1`: when `floor(n0 - e) < floor(n1 - e)`, that is, each time a loop
  passes `e`;
- otherwise: once `n1 ≥ e`, and from then on until the state is left.

On the update a state is entered, `n0 = n1 = offset`, so an exit time equal to the offset is met at once.

### Window

A `window` `[s, e]` lets a transition fire only in that part of the source state: an attack that can be
cancelled into a dash between 40% and 70% has `"window": [0.4, 0.7]`. It does not fire anything by
itself: the conditions (and the exit time, if there is one) must hold too. For a transition from `any`
or from a group it is measured on the current state.

With `lo` and `hi` the smaller and the larger of `n0` and `n1`, the window is open:

- if the state loops: when `e + floor(hi − s) > lo`, or `e + floor(hi − s) ≥ hi`, so it opens in
  every loop;
- otherwise, with `lo` and `hi` clamped to 0..1: when `hi ≥ s`, and `e > lo` or `e ≥ hi`. The state
  holds its end, so a window whose end is 1 stays open after the animation is over.

### Random picks

Transitions with a `weight` are picked at random, so an idle can lead to one of several fidgets or an
attack to one of several swings:

```json
{ "from": "idle", "to": "look", "exitTime": 1, "weight": 3, "repeat": false },
{ "from": "idle", "to": "yawn", "exitTime": 1, "weight": 1, "repeat": false }
```

Transitions are still checked in order ([Update](#update) step 4). When the first one that may fire has
no `weight`, it fires. When it has one, the choice is made among it and the later transitions with a
`weight` in the same list (those of any state, of one group or of the state) that may fire now:

1. When there are two or more, those with `repeat: false` that were the last one picked are left out.
   The last one picked is remembered per layer and `from`, also when it was the only one that could fire.
2. If one is left, it fires, and no random number is drawn.
3. Otherwise a number `r` is drawn and multiplied by the sum of the weights. Going through them in
   order, each weight is subtracted from `r`, and the first to bring it below 0 fires (the last one if
   none does).

While a picked transition blends, the others with a `weight` and the same `from` cannot interrupt it.
A trigger is used only by the transition that fires. `travel` and `setState` pick nothing.

**The generator** is mulberry32, one per machine, shared by its layers. Its state is a 32-bit unsigned
integer that starts at the machine's seed. All steps are 32-bit unsigned, wrapping:

```
state = state + 0x6D2B79F5
x = state
x = (x ^ (x >> 15)) * (x | 1)
x = x ^ (x + (x ^ (x >> 7)) * (x | 61))
r = (x ^ (x >> 14)) / 4294967296
```

With the seed 1, the first three numbers are 0.6270739405881613, 0.002735721180215478, 0.5274470399599522.

The seed is not in the file. A machine made without one gets the next number of a counter, so a crowd
of one character does not move alike. The game can set it (`setSeed`, `set_seed`) to get the same picks
again, for a replay or in step over a network. A reset starts from the seed again and forgets the last
picks.

That is, some of what the state played in this update lies inside the window, so a long frame cannot
jump over a short one.

## Actions

```json
{ "on": "enter", "type": "setInput", "input": "attacking", "value": true }
{ "on": "exit", "type": "event", "name": "footstep", "int": 0, "float": 0, "string": null }
{ "type": "fire", "input": "landed" }
```

| Key | Meaning |
| --- | --- |
| `on` | `enter` or `exit`, on states only; transition actions run when the transition starts. |
| `type` | `setInput` (any type except trigger), `fire` (a trigger), or `event`. |
| `event` | Fires a skeleton event through the machine's listeners. Missing values come from the event's definition in the skeleton, as for event keys. |

An input set by an action is seen by the layers after this one in the same update and by every layer
in the next. A trigger fired by an action stays set until the end of the next update, so the layers
before this one see it then. Its `buffer`, if it has one, starts to run in that next update.

## Runtime behaviour

This section is what every runtime implements identically. `t` is seconds.

### Update

`update(dt)` runs these steps:

0. **Start** (first update after creating or resetting the machine only). Each layer, in order,
   enters its `entry` state at time 0: `stateEnter`, then the state's enter actions.
1. For each layer, in order:
   1. **Advance.** The current state (and, during a transition, the source too, unless it is frozen)
      advances by `dt × speed`, with blend weights computed from the inputs now. Transition progress
      advances by `dt`.
   2. **Events.** Event keys passed during the advance fire: the source's first, then the target's.
      A key exactly at the time a state started from fires on that state's first advance. A blend
      state fires only from its point with the highest weight (lowest index on a tie). A layer whose
      effective weight is 0 fires no event keys. A state playing backwards fires none.
   3. **Finish.** A transition whose progress reached 1 ends: `transitionEnd`, then `stateExit` of the
      source, then its exit actions.
   4. **Choose.** At most one transition fires per layer per update. The candidates, in order: the
      layer's `any` transitions, then those from the groups containing the current state (outermost
      group first), then those from the current state, each list in file order. While a transition
      is blending, the candidates are the `any` transitions, then the ones its `interrupt` allows:
      `source` means the source state's transitions (with `orderedInterruption`, only those listed
      before the blending one), `target` the current state's; the blending transition itself is never
      a candidate. The first candidate whose conditions, exit time and window hold fires (exit time and
      window measured on the source for source transitions, else on the current state). Every trigger
      among its conditions is now used:
      1. if a transition was blending, it is interrupted: `transitionEnd`, `stateExit` of its source
         and the source's exit actions. The pose it had reached is frozen and is the new source;
      2. `transitionStart`, then the transition's actions;
      3. the target becomes current at time `offset`: `stateEnter`, then its enter actions;
      4. with a duration of 0 (a cut), it ends at once: `transitionEnd`, `stateExit` of the source,
         then the source's exit actions.
2. Every trigger set before this update resets, except one whose buffer keeps it waiting.

#### Input buffer

Firing a trigger sets its remaining time to `buffer` and marks it unused; firing it again starts the
wait over. In step 2, `dt` is taken off the remaining time of every trigger set before this update. The
trigger stays set when the time left is above 0 and no transition used it, and resets otherwise. So:

- a `buffer` of 0 is the same as none;
- the layers after the one that used the trigger still see it in the same update, and nobody sees it
  in the next;
- a trigger is used by a transition that has it as a condition. `travel` and `setState` use none;
- the time is the machine's own, `dt` as given to `update`. It also runs while a layer blends, so where
  a press should come through during a blend, let the blend be interrupted (`interrupt`).

A transition from `any` or from a group does not fire to the state that is already current unless
it has `self: true`. A transition written from a state to that same state always may: it restarts
the state.

Callbacks name the layer and the state. An event action reports the state it belongs to (for a
transition's actions, the state being left).

### Blend weights

- **1D:** the input is clamped to the first and last `at`. Between two neighbouring points the weights
  are linear; exactly on a point it gets weight 1.
- **2D freeform:** the points are triangulated once, when loading, so that every runtime gets the
  same triangles:
  1. With `s` the largest `|x|` or `|y|` distance of any point from point 0, a triangle counts as
     degenerate when twice its area is at most `1e-12·s²`.
  2. Visit every triple `i < j < k` in lexicographic order. Take it when it is not degenerate, no other
     point lies inside its circumcircle by more than `1e-9·s⁴` (the in-circle determinant, signed so
     that inside is positive), and it does not overlap a triangle already taken (two edges cross
     properly, or one triangle's centroid lies strictly inside the other). Points on one circle, such
     as a square's corners, so get the diagonal from the lowest index.
  3. The hull edges are the edges (`[a, b]`, `[b, c]`, `[a, c]` of each triangle, `a < b < c`) used
     by exactly one triangle, in the order first met.
  4. No triangle (fewer than three points, or all on one line): sort the points by their projection
     on the line from point 0 to the point farthest from it (ties by index); the edges join each
     neighbouring pair whose projections differ.

  An input inside a triangle (barycentric weights all ≥ `−1e-9`; the first such triangle) uses its
  barycentric weights, clamped to 0 and divided by their sum. Outside, it is projected onto every hull
  edge (clamped to the edge) and the nearest projection wins, the first edge on a tie; the weights are
  linear along that edge. One point: weight 1.
- **2D directional:** the origin is the first point at exactly `[0, 0]` (there may be none). The other
  points are sorted by angle `atan2(y, x)` in `[0, 2π)`, ties by index. The input's angle picks the
  last direction at or below it and the next one (wrapping round); the weight between them is linear
  in angle. Its length `len` then blends from the origin to them: with `r` the radius interpolated the
  same way, the two directions get `min(1, len / r)` of the weight and the origin the rest. Without an
  origin the length does not matter (`[0, 0]` counts as angle 0); with one, `[0, 0]` gives it weight 1.
- **Direct:** each point's weight is its input. If the weights sum to more than 1 they are divided by
  the sum.
- **Length of a blend state:** the weighted average of the durations of points with weight > 0.

`sync: "normalized"`: the state keeps one phase `p` that advances by `dt × speed / length`; each point
plays at `p × its duration`. `sync: "none"`: each point keeps its own time. `sync: "markers"`: each
point keeps its own time like `none`, then is aligned by markers (see [Sync markers](#sync-markers)).

### Applying the pose

`apply(pose)` resets the pose to the setup pose, then for each layer:

1. **Layer input** `B`: the pose as the layers below left it.
2. **Contributions.** Each playing animation `i` with weight `wᵢ` is applied at full strength to a copy
   of `B` (an additive layer applies it additively: its change from the setup pose) and gives the
   delta `Dᵢ = Pᵢ − B` for every continuous value.
3. **State result** `R = B + Σ wᵢ·Dᵢ`, in the order the animations are listed (a state's points in
   order; during a transition the source's, then the target's). During a crossfade with blend factor
   `w = curve(progress)`, the source's contributions are scaled by `1 − w` and the target's by `w`.
   An `empty` state, or weights that sum to less than 1, leave the rest of `B`.
4. **Layer result:** each value `v` becomes `v + layerWeight × mask(v) × (R − v)`. `R` is kept: an
   interrupted transition blends from it (its last `R` is the frozen source, with weight `1 − w`).

Continuous values: bone `x`, `y`, `rotation`, `scaleX`, `scaleY`, `shearX`, `shearY`; slot color and
dark color (when both sides have one); deform vertices (a missing entry counts as zeros); IK mix and
softness; every number in the transform, path, physics and slider constraint state. Rotation is
blended as a plain number, as animation keys are. Masks: bones by bone, colors, attachments, sequence
frames and deform by slot, IK and other constraints by constraint name (`mask.default` when not
listed).

Discrete values (attachments, sequence frames, draw order, bone inherit, dark color appearing or
disappearing, IK bend direction, compress and stretch, and any constraint value that is not a number)
take the value of the contribution with the largest weight (the first on a tie; `B`'s when no
contribution has weight above 0). A layer replaces the discrete values below it where
`layerWeight × mask ≥ 0.5`; draw order uses `layerWeight` alone.

After the layers come constraints and physics, as for `AnimationState`.

### Blending a transition

- **Crossfade:** both states play during the blend (step 3 above).
- **Inertialize:** only the target plays. When the transition starts, the runtime records, for each
  continuous value, the offset `x₀ = previous result − target` and its velocity `v₀` (from the last two
  results). Each frame adds a decaying offset `x(t)` to the target, with `t₁` the transition's duration:
  - if `x₀ < 0`, negate `x₀` and `v₀` (and the result);
  - if `v₀ > 0`, set `v₀ = 0`; if `v₀ < 0`, `t₁ = min(t₁, −5·x₀ / v₀)`;
  - `a₀ = (−8·v₀·t₁ − 20·x₀) / t₁²`,
    `A = −(a₀·t₁² + 6·v₀·t₁ + 12·x₀) / (2·t₁⁵)`,
    `B = (3·a₀·t₁² + 16·v₀·t₁ + 30·x₀) / (2·t₁⁴)`,
    `C = −(3·a₀·t₁² + 12·v₀·t₁ + 20·x₀) / (2·t₁³)`;
  - `x(t) = A·t⁵ + B·t⁴ + C·t³ + a₀/2·t² + v₀·t + x₀` for `t < t₁`, then 0.

  "Results" are the layer's `R` (step 3), before its weight and mask. The offset is measured on the
  first `apply` after the transition starts: `x₀` from the last `R` (the pose shown) and the target's
  `R` now, `v₀` from the last two `R` and the time between those two applies (0 when there are not two,
  or no time passed). `t` is the transition's elapsed time. Bone rotations take the short way round:
  differences are wrapped to −180..180. A deform entry missing on one side counts as zeros; a value
  only one side has otherwise gets no offset. The source state does not play, advance or fire events
  during the blend, and discrete values come from the target at once.
- **Interrupted transition:** the current layer result is frozen and becomes the source of the new
  transition (crossfade), or its offset (inertialize).

### Sync markers

Animations can have named markers (the editor's timeline markers, stored in `markers`; see
[Where it is stored](#where-it-is-stored)), sorted by time, equal times keeping file order.

A **marker phase** is a marker name and a fraction `f`. At time `t` (wrapped or clamped as the state
plays it) an animation is at the last marker with `time ≤ t`, `f` of the way to the next marker. After
the last marker the next is the first one plus the duration when looping, else the end. Before the
first marker a looping animation is in the last marker's stretch (that marker's time minus the
duration, to the first); a once-playing one has no phase. The time of a phase in another animation
uses its first marker of that name and the marker after it, the same way.

- **Transition with `syncMarkers`:** the source's leader (its animation, or a blend's heaviest point,
  the first on a tie) gives a phase; the target starts with its leader at the time of that phase. When
  either has no phase or the name is missing, `offset` applies.
- **Blend state with `sync: "markers"`:** after every advance, the heaviest point leads; each other
  point is put at the leader's phase, or at the leader's normalised time when it has none.

### Travel

`travel(layer, state)` finds the shortest path of transitions from the current state to `state` (a
state, or a group meaning its entry): fewest transitions, searched breadth-first with each state's
candidates in the order of [Update](#update) step 4, so ties go to the candidate checked first.
Conditions and windows are ignored. In step 4 of each update the layer then takes the next step once no
transition is blending and the step's exit time (if any) is met. Normal transitions are not checked
while travelling. `setState` or another `travel` cancels it. It returns false, and does nothing, when
there is no path; travelling to the current state succeeds with no steps.

### Set state

`setState(layer, state, duration = 0)` switches at once, outside the graph, as a transition with no
conditions or actions would: a cut, or a linear crossfade over `duration` seconds, with the usual
callbacks (and interrupting a blending transition). Before the first update it makes the layer start
in `state` instead of its entry.

### Listener callbacks

`stateEnter(layer, state)`, `stateExit(layer, state)`, `transitionStart(layer, from, to)`,
`transitionEnd(layer, from, to)` and `event(layer, state, event)`, with `event` shaped as
`AnimationState`'s. Callbacks come in the order given in [Update](#update). Runtimes may queue them
and deliver them after `update` returns, in the same order.

## Binary block

A `.skel` file ends where its skeleton data ends. Rigby2D appends zero or more extension blocks:

```
4 bytes   "RGBY"
1 byte    block kind (1 = state machines)
varint    payload length in bytes
payload   kind 1: the "stateMachines" object as UTF-8 JSON
```

Readers stop at the end of the skeleton data, read blocks while bytes remain, and skip kinds they don't
know. Bytes after the data that do not start with `RGBY` are an error, as before.

## Example

```json
"stateMachines": {
  "version": 1,
  "machines": [{
    "name": "hero",
    "inputs": [
      { "name": "speed", "type": "number", "default": 0, "min": 0, "max": 1 },
      { "name": "grounded", "type": "bool", "default": true },
      { "name": "jump", "type": "trigger", "buffer": 0.15 },
      { "name": "aim", "type": "number", "default": 0, "min": 0, "max": 1 }
    ],
    "layers": [
      {
        "name": "base",
        "entry": "locomotion",
        "states": [
          { "name": "locomotion", "type": "blend1d", "input": "speed",
            "points": [{ "animation": "idle", "at": 0 }, { "animation": "walk", "at": 0.5 }, { "animation": "run", "at": 1 }] },
          { "name": "jump", "type": "animation", "animation": "jump", "loop": false },
          { "name": "fall", "type": "animation", "animation": "fall" }
        ],
        "transitions": [
          { "from": "locomotion", "to": "jump", "conditions": [{ "input": "jump" }], "duration": 0.1, "mode": "inertialize" },
          { "from": "jump", "to": "fall", "exitTime": 1, "duration": 0.15 },
          { "from": "fall", "to": "locomotion", "conditions": [{ "input": "grounded" }], "duration": 0.1, "syncMarkers": true }
        ]
      },
      {
        "name": "aim",
        "weightInput": "aim",
        "mask": { "default": 0, "bones": { "spine": 1, "arm_l": 1, "arm_r": 1, "head": 1 } },
        "entry": "aiming",
        "states": [{ "name": "aiming", "type": "animation", "animation": "aim" }]
      }
    ]
  }]
}
```

## Debugger sessions

The editor's debugger records what happens to a machine while it is previewed, and can save it as a
**session** file. A session is a test: replaying it on any runtime must give the same states, events
and pose on every update, so the same file can check a game's character and become a golden test of
the runtimes (`runtimes/rust/rigby-runtime/tests/golden/machine.mjs --session`).

```json
{
  "format": "rigby2d-machine-session",
  "seed": 12345,
  "version": 1,
  "machine": "hero",
  "steps": [0.016667, 0.016667, 0, 0.033333],
  "script": [[0, "set", "speed", 0.7], [2, "fire", "jump"], [3, "travel", "base", "fall"]]
}
```

- `seed`: the seed of the machine's random picks (1 when missing).
- `steps`: the seconds of each `update`, in order. `0` is an update that only takes in what was just
  set (the preview does this when paused).
- `script`: operations, each `[update, operation, ...arguments]`, run before update number `update`
  (counting from 0), in the order listed. Operations are `"set"` (input, value as `set` takes it),
  `"fire"` (trigger), `"travel"` (layer, state) and `"setState"` (layer, state, duration).
- To replay: build the machine, set its seed, then for each update `f`, run the operations for `f`, call
  `update(steps[f])` and `apply` the pose. `apply` runs on every update, because inertialized
  transitions and physics depend on the poses applied.
- A reader refuses a higher `version` than it knows. An operation the machine refuses (an input or
  state that no longer exists) is reported, and the replay goes on.
