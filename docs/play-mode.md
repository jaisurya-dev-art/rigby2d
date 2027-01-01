# Play mode

Play mode lets you try a character with game controls, right in the editor. Press **Play** and the
keyboard or a gamepad drives its state machine. It can walk across a stage with the camera following,
show its hitboxes against a dummy, and record a video of what you did. Nothing is exported and the
document does not change.

![NILA in Play mode with a starter machine: the banner with restart, pause, frame step, record and speed, the State card, and the Controls card with an animation on each number key](images/play-mode.jpg "NILA playing a starter machine made from her animations")

Play mode is in the **Game** workspace. It plays a [state machine](state-machines.md), so it shows how the machine
feels with real controls before any engine is involved.

## Starting and stopping

Press **Play** at the right of the viewport toolbar, or <kbd>F5</kbd>. It plays the machine chosen in
the State machine panel (or the first one). <kbd>Esc</kbd> or <kbd>F5</kbd> stops.

- While playing, editing is locked: the panels can be looked at but not changed, and the editor's
  shortcuts are off, so every key goes to the game.
- In the viewport any mouse button pans and the wheel zooms.
- Stopping puts the character and the view back where they were.
- <kbd>F4</kbd> (or the restart button in the banner) starts the play over: the entry states, the
  inputs' defaults, and the character back in its place.

A rig without a state machine gets an offer to make a **starter machine** from its animations'
names: idle, walk, run, jump, fall, attack, hurt and death, with the inputs and transitions between
them. Only what the rig has animations for is made. It is an ordinary machine, so you can change it
in the State machine panel.

## On screen

- **The banner** at the top names the machine and holds the restart, pause, frame step, record and
  speed buttons.
- **State** lists what each layer is in (or the transition it is making), the inputs' values, the
  last events and the frame rate. When a layer is in a state no transition leads out of (a death,
  often), it says so with a **Restart** button.
- **Controls** lists the keys (and gamepad buttons) of each input.

Small viewports hide the cards one by one, so they don't cover the character.

## Controls

Each input of the machine gets keys from its name, so Play works the first time:

| Input | Keys | Gamepad |
| --- | --- | --- |
| A direction (`move`, a vector2) | <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> and the arrows | Left stick and D-pad |
| An aim (`aim`, `look`) | <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> when nothing else moves, else <kbd>I</kbd> <kbd>J</kbd> <kbd>K</kbd> <kbd>L</kbd> | Right stick |
| A speed (a number) | <kbd>Shift</kbd>, or <kbd>D</kbd> and <kbd>A</kbd> without a direction | How far the stick is pushed |
| `jump` | <kbd>Space</kbd> | A |
| `attack`, `shoot` | <kbd>J</kbd> | X |
| `kick`, `special` | <kbd>U</kbd> | Y |
| `block`, `guard` | <kbd>K</kbd> | LB |
| `dash`, `roll` | <kbd>L</kbd> | B |
| `crouch` | <kbd>C</kbd> | LT |
| `run` | <kbd>Shift</kbd> | RB |
| `interact` | <kbd>E</kbd> | Y |
| `hurt`, `hit` | <kbd>H</kbd> | |
| `die`, `dead` | <kbd>X</kbd> | |
| Anything else | <kbd>1</kbd> to <kbd>9</kbd>, then <kbd>0</kbd> | |

To change them, select an input in the State machine panel: its Inspector has a **Play controls**
section.

- Press **+** and then a key to add it, **×** to remove one.
- A bool can be **Hold** (on while the key is down) or **Toggle** (each press flips it).
- A number has a **Ramp**: the seconds it takes to reach its maximum, for a smooth walk to run.
- **Reset** goes back to the guess. A warning shows a key used by two inputs.

A trigger pressed when the machine cannot take it yet (near the end of an attack, say) waits for its
**Buffer** and is used as soon as a transition can take it, so attacks chain. The buffer is a setting of
the trigger in the [State machine panel](state-machines.md#inputs), and every runtime follows it, so
the game feels the way Play mode does.

Your controls are saved in the `.rigby` work file only. Exports do not change.

A gamepad works in the browser editor and the desktop app (it uses the standard layout). Plug it in
and press a button: the banner's gamepad icon lights up. A stick moved out of its dead zone wins over
the keys. **Back** stops and **Start** pauses.

## Moving on the stage

The gear next to Play opens **Play settings**. **Moves** chooses how the character moves:

| Mode | What moves it |
| --- | --- |
| **In place** (the default) | Nothing: it animates where it stands. Good for checking blends. |
| **By input** | A direction input at a set **Speed**. A **Jump** input launches it at **Jump speed**, **Gravity** pulls it down. |
| **Root motion** | What its animations step: a bone's keyed movement (the **Root bone**) moves the character, and the bone stays in place in the pose. No foot sliding. |

![Play settings: the movement modes, the root bone, the direction and jump inputs, the stage options and the missed presses option](images/play-mode-settings.jpg "Play settings for the mecha, set to root motion")

- **Direction**, **Jump** and **Grounded** are guessed from the inputs' names. Pick **None** to turn
  one off.
- Play mode sets the **Grounded** input itself: off when the character leaves the ground, on when it
  lands. A machine can wait for it to end a jump. **In place**, the character is not lifted, but
  the jump still takes as long and lands.
- **Face the way it moves** mirrors the character when it turns.
- The root bone is guessed as the bone whose animations travel the furthest. A walk cycle keyed to
  step forward moves the character as far as it steps; one keyed in place does not move it.

The **Stage** part sets up the world around it:

- **Ground**: a line at height 0, where the character lands.
- **Camera follows**: the view follows the character once it leaves the middle of the view.
- **Backgrounds**: images behind the character, repeated sideways. **Parallax** 1 moves with the
  ground and 0 stays put, so layers in between give depth. **Bottom** and **Scale** place them.
  While the settings are open the viewport shows the stage, so you can place each layer by eye.
  Background images are saved in the work file and never exported.

## Hitboxes and the dummy

While playing, the rig's [bounding boxes](bones-and-slots.md#attachments) are drawn over the character:

- **Red** boxes deal hits. The name of the slot or of the box says so: it starts with `hit`,
  `attack`, `weapon`, `strike` or `damage`, or has one of them after an underscore (`arm_hit`) or
  before `box` (`hitbox`).
- **Blue** boxes take hits: every other bounding box, such as `body` or `hurt_head`.

When the rig has a red box, a **dummy** stands in front of the character, just clear of it (set
its **Distance** to move it). You don't add the dummy yourself: [make a hitbox](#make-a-hitbox) and
it is there the next time you press Play. When a red box touches it, it shakes and flashes and
a "Hit" pops up. One swing counts once, and the dummy counts the hits. Use it to check when an
attack's hitbox is out, and how far it reaches. **Hitboxes** and **Dummy** are in the Stage
settings.

![The mecha's blade hitbox (red) striking the dummy, with its body hurtbox in blue](images/play-mode-hitboxes.jpg "A blade hitbox in red and a body hurtbox in blue, the dummy flinching")

### Make a hitbox

1. In Setup mode, select the bone that deals the hit, such as the hand or the sword.
2. Press <kbd>Shift</kbd>+<kbd>N</kbd> to add an empty slot on it. In the Inspector, name the slot so
   that it starts with `hit`, for example `hit_sword`.
3. Under **Attachments**, choose **Add shape… ▸ Bounding box**. A square appears on the bone.
4. Press **Edit shape** and drag the corners around the blade or the fist. Click near an edge to add a
   corner. **Finish editing** when it fits.
5. Press **Play** and attack. The box shows in red, and the dummy counts the hit.

The box moves with its bone, so it follows the swing without any keys.

### Show it only during the strike

A box that is always there can hit the dummy while the character only stands next to it. Turn it on
for the frames that should hurt:

1. In Setup mode, select the slot and pick **(none)** under **Attachments**. The box is now off
   unless an animation turns it on.
2. In Animate mode, open the attack and go to the first frame of the strike. Pick the box under
   **Attachments**.
3. Go to the frame after the strike and pick **(none)**.

Each pick sets a key on the slot, as for any [image swap](animating.md#image-swaps-and-colors). The
same keys are exported, so the box is on for the same frames in your game.

### When the dummy is missing or is not hit

- **No dummy**: check the name of the slot or the box, and that **Dummy** is on in the Play
  settings. The dummy only stands for a rig with a red box.
- **The box is blue**: its name does not say that it deals hits.
- **The attack does not reach**: with **Moves** set to **In place** the character cannot walk up to
  the dummy. Lower the **Distance**, or choose **By input** or **Root motion**.
- **No red box during the attack**: check the slot's keys in that animation, and that **Hitboxes** is
  on in the Play settings. The 0.25× speed and the frame step in the banner help to see a short
  strike.

### Events

Event keys pop up above the character as the machine fires them, like a game's debug view.

## When a press does nothing

When you press a key and no transition uses it, a pop-up above the character says why:

![The mecha in the middle of an attack, with the pop-up dash: only from 60% to 80% of attack](images/play-mode-missed.jpg "Dash was pressed too early in the swing")

| Pop-up | What it means |
| --- | --- |
| *attack: nothing from hurt uses it* | No transition out of the current state has this trigger as a condition. |
| *attack: waits for 100% of slash* | The transition is there, but its exit time has not come. |
| *dash: only from 40% to 70% of slash* | The press came outside the transition's time window. |
| *jump: needs grounded* | Another condition of the transition does not hold. |
| *attack: still blending into idle* | The layer is in a transition that cannot be interrupted. |
| *hurt: already in hurt* | The transition goes to the state that is already playing. |
| *dash: another transition went first* | Something with a higher priority fired in the same moment. |
| *wave: no transition uses it* | Nothing in the machine has this trigger as a condition. |

A press with a buffer says so when its time is up, not before. With several transitions that could have
used it, the pop-up tells about the one that came nearest to firing. The same lines are in the **Log** of the
State machine panel. **Missed presses** in Play settings turns the pop-ups off.

## Slow motion and recording

| Key | Does |
| --- | --- |
| <kbd>F6</kbd> | Pause or resume. |
| <kbd>F7</kbd> | One frame forward (pauses first). Hold it to step on. |
| <kbd>F8</kbd> | Speed: 1×, 0.5×, 0.25×. |
| <kbd>F9</kbd> | Record a video of the viewport, and again to stop and save it. |

The recording has what the viewport shows (the character, stage, hitboxes, dummy and pop-ups), not
the cards. It is saved as WebM (MP4 on macOS) when you press <kbd>F9</kbd> again or stop playing.

## After playing

Every play is also recorded as a session of the State machine panel's debugger. With the panel open, the
play stays there after you stop, paused: scrub its timeline to see what each layer did at any moment,
or save the session. A saved session can become a test for every runtime, see
[State machine format](state-machines-format.md).
