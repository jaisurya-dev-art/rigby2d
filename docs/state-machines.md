# State machines

A state machine decides which animation plays from what the game tells it: is the character
moving, how fast, is it on the ground, was jump pressed. You build it once in the editor, it is
saved with the skeleton, and every runtime plays it the same way. The game only sets **inputs**: it
never picks animations or crossfades by hand.

![The State machine panel: the inputs on the left, the graph of the base layer in the middle, and a selected state in the Inspector on the right](images/state-machine-panel.jpg "NILA's state machine in the State machine panel")

State machines belong to the **Game** workspace: Film projects play animations on a timeline.

## The State machine panel

Open it from **View › Window › Panels › State machine**. It opens as a tab beside the timeline, and
on the desktop it can be popped out into its own window.

- **The toolbar** picks the machine and the layer, adds machines (**+** after the machine list),
  layers (**+** after the layers), and states (**Add state**). The problems button shows whether the
  machine is ready to export (see [Problems](#problems)). **Preview** runs the machine in the
  viewport.
- **The inputs** column is on the left. <kbd>T</kbd> shows or hides it while the pointer is over the
  panel.
- **The graph** in the middle shows one layer: its states as boxes and its transitions as arrows.
- **The Inspector** on the right edits what is selected in the graph. <kbd>N</kbd> shows or hides
  it. Drag the edge between the columns to resize them, double-click it to reset.

In the graph:

| To | Do |
| --- | --- |
| Add a state | Double-click or right-click the background, then pick an animation or a blend |
| Connect two states | Drag from the dot on a state's right edge to the other state |
| Move a state | Drag it |
| Rename a state or group | Double-click it, type, <kbd>Enter</kbd> |
| Pan and zoom | Drag the background, scroll |
| Frame everything | <kbd>F</kbd> |
| Delete | <kbd>Delete</kbd>, or the bin in the Inspector |

Right-clicking a state can make it the layer's **entry** (the state it starts in, marked with a
green arrow) or put it in a **group**. Right-clicking a transition changes its priority.

Every change is an ordinary edit: <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes it, and it is saved in the
`.rigby` file and in skeleton exports.

## Inputs

Inputs are what the game sets. Add one with **+** at the top of the inputs column and pick its
type:

| Type | For | Example |
| --- | --- | --- |
| **Bool** | Something on or off | `grounded`, `crouching` |
| **Number** | A value | `speed`, `health` |
| **Trigger** | A moment: a press, off again once it is used | `jump`, `attack`, `hurt` |
| **Enum** | One of a list of names | `weapon`: `none`, `sword`, `bow` |
| **Vector 2** | A direction or a position | `move`, `aim` |

Select an input to edit its **Name**, its **Default** (the value it starts with), a **Range** for
numbers, the **Values** of an enum, and a **Description** that tells the game's programmer what it
is for. The description is exported with the skeleton.

A trigger also has a **Buffer**: how long a press waits for a transition that can use it. A player who
presses attack just before the last swing ends expects the next swing, so new triggers wait 0.15 s.
The buffer is part of the machine and every runtime does the same, so the game needs no code for it.
Set it to 0 for a trigger that must count at that moment or not at all, such as a hit taken.

Name inputs for what they mean in the game (`speed`, `grounded`), not for an animation
(`play_run`). A good machine reads like the game's rules: *when grounded is false, fall*.

## States

Each state plays something. Pick the **Type** in the Inspector:

- **Animation** plays one animation.
- **Blend 1D** blends animations by a number input, such as idle, walk and run by `speed`. Each
  animation sits at a value, and the two around the input's value are mixed.
- **Blend 2D** blends animations by a vector 2 input, such as eight walk directions by `move`. Each
  animation is a point on a pad. **Freeform** blends the nearest points. **Directional** blends by
  angle, with a point at 0, 0 for standing still.
- **Direct blend** weights each animation by its own number input, for things like breathing or
  a face's expression, mixed freely.
- **Empty** shows the layers below unchanged. On an upper layer it means "nothing here right now".

![A Blend 2D state in the Inspector: the pad with an animation at each point and the weights where it is dragged](images/state-machine-blend.jpg "Dragging on the pad shows each animation's weight there")

On the Blend 2D pad, drag a point to move it, or drag anywhere else to see the weights there. While
previewing, dragging the pad sets the input.

A state also has:

- **Speed**: how fast it plays (1 is normal, 0.5 half speed). A **Speed input** multiplies it by a
  number input, so a walk can play faster as the character speeds up.
- **Loop**: off plays the animation once and holds its last frame.
- **Sync** (blends): **Same phase** keeps the animations at the same point of their cycle, so a walk
  and a run step together. **By markers** lines them up by the timeline markers of the same name,
  for animations whose steps are not evenly spaced (put a `left` and a `right` marker on each foot
  contact). **Own times** lets each animation play at its own pace.

## Transitions

A transition moves the layer from one state to another when its **conditions** hold. Select an arrow
to edit it.

![A transition in the Inspector: a condition on the mood input, then where the transition goes, its exit time, time window, duration and start](images/state-machine-transition.jpg "The transition from idle to react")

**Conditions** compare an input with a value: a bool *is true* or *is false*, a number with `<`,
`>`, `==` and the others, a vector 2 by its `x`, its `y` or its `length`, an enum `==` or `!=` a
value, and a trigger *is fired*. All of a transition's conditions must hold. For "or", make two
transitions between the same states.

- **Exit time** waits until the state has played this far before the transition can fire: 1 is the
  end of the animation, 0.5 the middle. With exit time and no conditions, the state plays to that
  point and moves on, as an attack returning to idle does.
- **Time window** lets the transition fire only in one part of the state, from 0 (its start) to 1 (its
  end). It makes **cancel windows**: an attack with a window of 0.4 to 0.7 on its *dash* transition can
  be cancelled into a dash in the middle of the swing, not before and not after. With a buffer on the
  trigger, a press just before the window waits for it to open. On a looping state the window opens in
  every loop. The arrow in the graph shows it (*dash & 40% to 70%*).
- **Random** makes the transition one of a random pick. Turn it on for two or more transitions out of
  the same state, and each time one of them can fire, one is picked: an idle that sometimes looks
  around and sometimes yawns, or an attack that is not always the same swing. The number is its
  **weight**: 3 is picked three times as often as 1, and the chance is shown next to it and on the
  arrow. Turn off **Can be picked twice in a row** to never see the same one twice running. To make a
  long idle rarely do something, add a transition from the idle to itself with a high weight.
- A transition with no condition, no exit time and no later window fires at once. The Inspector warns
  about it.
- **Duration** is how long the blend takes, in **seconds** or as a fraction **of the state**. 0 cuts
  straight to the target.
- **Start at** starts the target that many seconds in. **Match markers** starts it at the same point
  between markers as the source instead, so a walk into a run keeps the feet in step.
- **Curve**: **Linear** or **Smooth** (eases in and out).
- **Blend**: **Crossfade** plays both states during the transition and mixes them. **Inertialize**
  plays only the target and fades out the difference, which looks better for sudden changes such as
  a hit reaction, and costs less.
- **Interrupted by**: whether another transition can take over while this one is blending. **Nothing**
  lets it finish. **Transitions of the source** lets the state it is leaving change its mind (a
  jump pressed just as a landing starts), **Transitions of the target** lets the next state move on
  early. With the source's transitions, **Only earlier transitions interrupt** limits it to the ones
  checked before this one.
- **Priority**: when several transitions out of a state can fire, the first one wins. The arrows'
  order is in the Inspector of the state (**Transitions out**) and changes with the arrows by
  **Priority**.

![An idle with random transitions to curious, thinking and happy, each with its chance on the arrow, and the Random row in the Inspector](images/state-machine-random.jpg "One of three fidgets each time the idle ends")

### Any state

**Any state** in the graph is the source of transitions that can fire whatever state the layer is
in: *hurt* and *die* usually come from Any state, so they don't need an arrow from every state. A
transition from Any state never restarts the state it goes to unless **Can restart the state it goes
to** is on (a second hit restarting the hurt animation).

### Groups

A group puts states together, such as everything a character does in the air. Right-click a state and
pick **New group**, then set other states' **Group** in the Inspector. A transition to the group goes
to its **Entry** state, and a transition from the group can fire from any state inside it, so
*landing* needs one arrow from the air group instead of one from each air state. Groups can be
inside groups.

## Actions

States and transitions can do something when they happen:

- **Set** an input to a value, such as clearing `attacking` when the attack state exits.
- **Fire** a trigger.
- **Event**: fire one of the skeleton's events, which the game receives like an event key on the
  timeline.

A state's action runs **On enter** or **On exit**, a transition's when it starts.

## Layers

A machine can have several layers, each with its own states. They are applied in order, each on top
of the ones before it:

- **Override** replaces the pose of the layers below. **Additive** adds to it, for a breathing or a
  recoil that works with any animation underneath.
- **Weight** (0 to 1) is how much of the layer shows. A **Weight input** sets it from the game, to
  fade an aim layer in and out.
- **Mask** (*Only some bones*) limits a layer to the bones and slots you list, so an upper body
  layer can shoot while the legs keep running. **Add bone › With children** adds a whole arm at once,
  and each bone or slot can have its own weight.
- **Order**: the arrows move a layer earlier or later.

Select the layer's tab (or click the graph's background) to edit the layer. The machine's own name
and its delete button are in the same place.

## Previewing

**Preview** runs the machine in the viewport. The inputs column becomes its controls: tick bools,
drag numbers, press **Fire** for triggers and drag on the pad for vector 2 inputs. In the graph, the
states the layer is in glow, and a transition shows how far it has blended. Double-click a state to
travel there along the transitions.

![Previewing: the inputs as controls on the left, the current state glowing in the graph, and the history under it with a lane per layer](images/state-machine-preview.jpg "Previewing NILA's machine: the history records every update")

Editing the machine while it runs changes it at once, keeping the input values and the states the
layers are in.

### The history

While previewing, the history under the graph records the session: a lane per layer with the states
it was in (a transition shows as the state it leaves narrowing away), and marks for the inputs set,
triggers fired, the events and where the machine was edited.

- Click or drag on the history to look back at any moment. The viewport, the graph and the inputs
  show that moment, and hovering says what each layer was doing.
- The step buttons go one update back or forward, **Go to the end** returns to now.
- **Resume from here** goes on from the moment you are looking at, dropping what came after it.
  Setting an input does the same.
- After an edit, looking back replays the session with the edited machine, so you see what the
  change does with exactly the same inputs.
- **Log** lists the states entered, the transitions, the events, and the presses that did nothing, with
  the reason (see [Play mode](play-mode.md#when-a-press-does-nothing)).
- **Save session…** writes the session to a file, and **Load session…** opens one. A saved session
  replays exactly, in the editor and in the runtimes' tests (see
  [State machine format](state-machines-format.md#debugger-sessions)), so a bug a tester found can be
  sent as a file.

To try the machine with a keyboard or a gamepad, with the character moving on a stage, use
[Play mode](play-mode.md). Every play is recorded in the same history.

## Problems

The problems button in the toolbar says whether the machine is ready:

- **Problems** are what the runtimes refuse, such as a transition to a state that no longer exists
  or a blend without an input. A runtime will not play a machine with problems.
- **Warnings** are what is allowed but almost certainly a mistake: a transition that can never fire
  (its conditions contradict each other, its exit time is outside its time window, or an earlier
  transition always takes its place), a state
  that plays once and has no way out, or a layer that changes nothing.
- **Notes** are worth a look: a state no transition reaches, two transitions that can both hold
  (and which one wins), an input nothing uses.

Click a finding to select the state or transition it is about. The graph marks them too: dashed
arrows can never fire, and dimmed states are never reached. The same checks run in the
[AI tools](mcp.md) (`lint_state_machines`).

## In the game

The machine is exported inside the skeleton JSON and the binary `.skel`. In the game, start it by
name, set its inputs every frame and listen for its states and events. Each engine's calls are in
[Runtimes](runtimes.md#state-machines). The full format and the exact behaviour every runtime
follows are in [State machine format](state-machines-format.md).
