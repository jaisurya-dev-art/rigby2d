# Rigby2D for Godot

Play Rigby2D animations in Godot 4.3 or newer with the `RigbySkeleton2D` node. It loads skeleton
exports (binary `.skel` 4.3 or skeleton `.json` 3.8 / 4.2 / 4.3) with their `.atlas`, and plays
them with the Rigby2D runtime written in Rust: meshes and weights, IK, transform, path, physics and
slider constraints, skins, image sequences, clipping, draw order, events, two-color tint and blend
modes, with layered tracks, crossfades and queued animations.

![The Godot 4.7 editor with a RigbyScene2D node selected, the scene playing in the viewport](https://rigby2d.com/docs/images/runtime-godot.jpg)

## Install

**Download** (Windows x64, macOS universal, Linux x64) from the [Releases](https://github.com/jaisurya-dev-art/rigby2d/releases)
page:

- `rigby2d-godot-addon-<version>-<platform>.zip` (`windows-x64`, `macos` or `linux-x64`): extract it
  into your Godot project folder (it contains `addons/rigby2d`), then restart the Godot editor. `RigbySkeleton2D` appears in the
  *Create New Node* dialog.
- `rigby2d-godot-demo-<version>-<platform>.zip`: a ready-to-run project with the addon and
  Rigbytron, the Rigby2D mascot. Open its folder in Godot and press *Run*.

The library is not code-signed yet; compare the SHA-256 checksum listed with the release.

**Build from source** (any other platform; needs [Rust](https://rustup.rs)):

```bash
cd runtimes/rust
cargo build --release -p rigby-godot
```

This writes `target/release/rigby_godot.dll` (Windows), `librigby_godot.so` (Linux) or
`librigby_godot.dylib` (macOS). Copy `runtimes/godot/addons/rigby2d` into your project and the
library into `addons/rigby2d/bin/`.

## Use

1. Export your skeleton from Rigby2D: *File ▸ Export ▸ Binary .skel + atlas (4.3)* (or *JSON + atlas*).
   Put the `.skel`/`.json`, the `.atlas` and its page images in your project.
2. Add a `RigbySkeleton2D` node and set *Skeleton File* and *Atlas File*.
3. Pick an *Animation*. It plays in the editor too when *Playing* is on.

Skeleton units are pixels; Y points down as everywhere in Godot (the node converts from the
editor's Y-up space). Scale the node to resize the character.

```gdscript
@onready var hero: RigbySkeleton2D = $Hero

func _ready() -> void:
	hero.animation_event.connect(_on_event)
	hero.play("walk", true, 0.2)                 # track 0, 0.2 s crossfade
	hero.set_animation_on(1, "shoot", false, 0.1) # track 1 layers on top
	hero.queue(0, "idle", true, 0.3, -1.0)        # after walk ends

func _on_event(track: int, event_name: String, int_value: int, float_value: float, string_value: String, audio: String) -> void:
	if event_name == "footstep":
		$Step.play()

func _process(_delta: float) -> void:
	$Gun.transform = hero.get_bone_transform("gun-tip") # follow a bone
```

### Properties

| Property | Description |
| --- | --- |
| `skeleton_file` | `.skel` or skeleton `.json` export. |
| `atlas_file` | Texture atlas; page images load from the same folder. |
| `animation`, `looping` | Animation played on track 0 at start (and when changed). |
| `playing` | Advance animations every frame (off: drive time with `advance()`). |
| `speed` | Playback speed multiplier. |
| `skin` | Skin to show (empty: default skin). |
| `show_bones` | Draw the bones over the skeleton. |
| `state_machine` | A state machine of the skeleton that plays it instead of `animation` (empty: none). |

The node's own `modulate`, `visible`, `z_index` and transform apply as usual.

### Methods

| Method | Description |
| --- | --- |
| `play(name, loop, mix)` | Plays on track 0 with a crossfade. Returns false if not found. |
| `set_animation_on(track, name, loop, mix)` | Plays on any track; higher tracks layer over lower ones. |
| `queue(track, name, loop, mix, delay)` | Plays after the current animation (`delay` < 0: when it ends). |
| `clear_track(track)`, `stop()` | Stop a track, or all of them. |
| `set_track_alpha(track, alpha)`, `set_track_time_scale(track, scale)` | Influence and speed of a track. |
| `advance(seconds)` | Moves playback forward and redraws. |
| `get_current_animation(track)`, `get_current_time(track)` | What a track plays. |
| `get_animation_names()`, `get_animation_duration(name)` | Animations. |
| `get_skin_names()`, `get_bone_names()`, `get_event_names()` | Other skeleton data. |
| `get_bone_transform(bone)`, `get_bone_position(bone)` | A bone's current transform in node space. |
| `reset_physics()` | Restarts physics simulation from the current pose. |
| `get_load_error()`, `get_draw_batch_count()` | Diagnostics. |
| `use_state_machine(name)`, `stop_state_machine()`, `has_state_machine()` | Play a state machine (the first when `name` is empty) instead of the tracks; `play` also goes back to them. |
| `set_input(name, value)`, `get_input(name)`, `fire(trigger)` | Drive it: a bool, a number, an enum value's name (String) or a `Vector2`. Returns false for an unknown input or a value of the wrong kind. |
| `set_machine_seed(seed)` | Starts the random picks from a whole number, to get the same picks again. Without it, every character picks differently. |
| `travel(layer, state)`, `set_state(layer, state, duration)` | Walk a layer to a state along its transitions, or switch it now with a crossfade. |
| `get_current_state(layer)`, `get_transition_progress(layer)`, `get_state_machine_names()` | Where a layer (by index) is. |

### Signals

| Signal | When |
| --- | --- |
| `animation_event(track, event_name, int_value, float_value, string_value, audio_path)` | An event key is passed. |
| `animation_started(track, animation_name)` | An animation starts on a track. |
| `animation_completed(track, animation_name)` | An animation reaches its end (every loop when looping). |
| `animation_ended(track, animation_name)` | An animation stops affecting the pose. |
| `state_entered(layer, state)`, `state_exited(layer, state)` | The state machine enters or leaves a state. Its event keys come as `animation_event`, with the layer's index as the track. |
| `transition_started(layer, from, to)`, `transition_ended(layer, from, to)` | A transition starts blending, or finishes. |

```gdscript
func _ready():
    $Hero.use_state_machine("hero")
    $Hero.state_entered.connect(func(layer, state): print(layer, " ", state))

func _physics_process(_delta):
    $Hero.set_input("speed", abs(velocity.x) / 200.0)
    $Hero.set_input("grounded", is_on_floor())
    if Input.is_action_just_pressed("jump"):
        $Hero.fire("jump")
```

## C#

In a Godot .NET project, the addon's `csharp` folder gives both nodes typed C# wrappers, so you
don't need `Call()` or method names in strings. Godot compiles them with your scripts. They're in the
`Rigby2D` namespace.

```csharp
using Godot;
using Rigby2D;

public partial class Player : CharacterBody2D
{
    RigbySkeleton2D _hero;

    public override void _Ready()
    {
        _hero = GetNode("Hero").AsRigbySkeleton();
        _hero.AnimationEvent += e => GD.Print(e.Name, " ", e.Int);
        _hero.UseStateMachine("hero");
        _hero.StateEntered += (layer, state) => GD.Print(layer, " ", state);
    }

    public override void _PhysicsProcess(double delta)
    {
        _hero.SetInput("speed", Mathf.Abs(Velocity.X) / 200.0);
        _hero.SetInput("grounded", IsOnFloor());
        if (Input.IsActionJustPressed("jump")) _hero.Fire("jump");
    }
}
```

- **Get one:** `node.AsRigbySkeleton()` or `RigbySkeleton2D.From(node)` wraps a node from the scene
  tree. `RigbySkeleton2D.Create("res://hero.skel", "res://hero.atlas")` makes a new one: add it with
  `AddChild(hero)`, since it converts to `Node2D`, or use `hero.Node`. `RigbyScene2D` works the same way
  for scenes, with `AsRigbyScene()`.
- **Members** are the node's, in C# style: properties such as `Animation`, `Looping`, `Playing`, `Speed`,
  `Skin` and `StateMachine`, and methods such as `Play`, `Queue`, `SetInput`, `Fire`, `Travel` and
  `GetBoneTransform`. Optional arguments have defaults, so `Play("walk")` loops with a 0.2 s
  crossfade. `GetBoneGlobalTransform(bone)` attaches nodes to bones in global space.
- **Signals are C# events**: `AnimationEvent` (a `RigbyAnimationEvent` with `Track`, `Name`, `Int`,
  `Float`, `String` and `AudioPath`), `AnimationStarted`, `AnimationCompleted`, `AnimationEnded`,
  `StateEntered`, `StateExited`, `TransitionStarted`, `TransitionEnded` and, on scenes, `ShotFinished`.
  For `ToSignal` and tweens, `RigbySkeleton2D.SignalName` and `RigbySkeleton2D.PropertyName` hold the
  Godot names.

The wrappers need Godot 4.3 or newer with .NET. A headless test in `tests/csharp` runs them against
the real nodes on every commit.

## Scenes

`RigbyScene2D` plays a scene made in the Rigby2D editor: a stage with backgrounds and a camera,
several characters, their clips and crossfades, and parallax.

1. In Rigby2D, open the scene and choose *File ▸ Export ▸ Scene for runtimes…*. Put all the files it
   writes (`name.scene.json`, and a `.json`, `.atlas` and `.png` for the stage and each character)
   in one folder of your project.
2. Add a `RigbyScene2D` node and set *Scene File* to the `.scene.json`.
3. Pick a *Shot* (empty: the first). It plays in the editor too when *Playing* is on.

```gdscript
@onready var scene: RigbyScene2D = $Scene

func _ready() -> void:
	scene.shot_finished.connect(func(shot): get_tree().change_scene_to_file("res://level.tscn"))
	scene.play("intro", false)

func _process(_delta: float) -> void:
	var cam := scene.get_camera_transform()            # the stage's camera bone
	$Camera2D.position = cam.origin
	$Sparkle.transform = scene.get_actor_bone_transform("NILA", "hand_r")
```

| Property | Description |
| --- | --- |
| `scene_file` | The `.scene.json` export; the files it names load from its folder. |
| `shot`, `looping` | Shot (stage animation) played at start, and whether it repeats. |
| `playing`, `speed` | Advance every frame, and how fast. |

| Method | Description |
| --- | --- |
| `play(shot, loop)` | Plays a shot from its start. Returns false if not found. |
| `advance(seconds)`, `seek(seconds)` | Moves playback forward, or jumps to a time (physics restarts). |
| `get_shot_names()`, `get_current_shot()`, `get_time()`, `get_duration()` | Shots and time. |
| `get_actor_names()` | The characters, by the names they have in the scene. |
| `get_camera_transform()`, `get_stage_bone_transform(bone)` | The stage's camera bone, or any stage bone, in node space. |
| `get_actor_bone_transform(actor, bone)` | A character's bone in node space. |
| `get_load_error()`, `get_draw_batch_count()` | Diagnostics. |

The signal `shot_finished(shot)` fires when a shot reaches its end (each time round when looping).

The demo project includes `demo/scene.tscn`: NILA and Rigbytron meet while the camera pans, with
a `Camera2D` framed like the editor's film output.

## Notes

- Atlas pages with `pma: true` (premultiplied alpha) are handled; import them with Godot's default
  settings.
- The *screen* blend mode has no exact equivalent in Godot's canvas renderer and is approximated.
  Normal, additive and multiply match the Rigby2D editor.
- The library includes [godot-rust](https://github.com/godot-rust/gdext) (MPL-2.0) for the Godot
  bindings; keep its notice when you distribute the library.
- Rigby2D, NILA and Rigbytron names and artwork (including the demo characters) are trademarks
  of the Rigby2D project; see `TRADEMARKS.md` in the Rigby2D repository. The code is MIT OR Apache-2.0.
