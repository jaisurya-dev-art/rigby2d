# Runtimes

Rigby2D animations play in games and apps through the included runtimes. All of them load skeleton
`.json` (3.8, 4.2, 4.3) or binary `.skel` (4.2, 4.3) with an `.atlas`, and evaluate meshes, weights, skins,
image sequences, clipping, IK, transform, path, physics and slider constraints, draw order, events,
layered tracks with crossfades and [state machines](#state-machines). They also play [scenes](scenes.md#in-games-and-apps): several
characters on a stage with a moving camera and parallax.

<div class="cards engines">
<a href="#godot" data-mark="godot"><strong>Godot <span class="status">Complete</span></strong><code>RigbySkeleton2D</code> and <code>RigbyScene2D</code> nodes, a GDExtension on the Rust core. <small>Godot 4.3+ · Windows, macOS, Linux</small></a>
<a href="#unity" data-mark="unity"><strong>Unity <span class="status">Complete</span></strong><code>RigbySkeleton</code> and <code>RigbyScene</code> components in C#, multi-core, no garbage. <small>Unity 2021.3+ and Unity 6 · every platform</small></a>
<a href="#fna-and-monogame" data-mark="fna-monogame"><strong>FNA and MonoGame <span class="status">New</span></strong><code>RigbyCharacter</code> and a batching <code>RigbyRenderer</code> on the Unity package's C# core, from C# or VB.NET. <small>FNA 26.12+ · MonoGame 3.8.5+ DesktopGL and WindowsDX</small></a>
<a href="#defold" data-mark="defold"><strong>Defold <span class="status">Complete</span></strong>A native extension: the runtime in C++, golden-tested like the Rust one, a model component the Defold editor plays live, and a Lua player. <small>Defold 1.14+ · every platform</small></a>
<a href="#sdl3"><strong>SDL3 <span class="status">Preview</span></strong>C++ for SDL3's 2D renderer: the Defold runtime's golden-tested core, drawn with <code>SDL_RenderGeometry</code>. <small>SDL 3.2+ · CMake · every SDL3 renderer</small></a>
<a href="#cocos-creator" data-mark="cocos"><strong>Cocos Creator <span class="status">Complete</span></strong>A <code>RigbySkeleton</code> component for 2D scenes, drawn in order with sprites and UI. <small>Cocos Creator 3.8 · web and native</small></a>
<a href="#phaser" data-mark="phaser"><strong>Phaser <span class="status">Complete</span></strong>A plugin: <code>this.add.rigby()</code>, on the JavaScript runtime. <small>Phaser 3.60+ and 4 · WebGL</small></a>
<a href="#pixijs" data-mark="pixijs"><strong>PixiJS <span class="status">Complete</span></strong>Native PixiJS display objects, batched with your sprites. <small>PixiJS 8 · WebGL and WebGPU</small></a>
<a href="#renpy" data-mark="renpy"><strong>Ren'Py <span class="status">New</span></strong>A <code>Rigby</code> displayable: animations and expressions as image attributes, lip-sync from dialogue and voice, blinks and gaze. Pure Python, nothing to install. <small>Ren'Py 8.3+ · every platform</small></a>
<a href="#javascript" data-mark="javascript"><strong>JavaScript <span class="status">Complete</span></strong>No dependencies, with a ready-made WebGL renderer. <small><code>src/core</code> · <code>src/webgl</code></small></a>
<a href="#rust" data-mark="rust"><strong>Rust <span class="status">Complete</span></strong>No dependencies; matches the JavaScript runtime frame by frame, 3 to 4× faster. <small><code>runtimes/rust/rigby-runtime</code></small></a>
</div>

The landing page of the [website](https://rigby2d.com/) plays NILA with the
JavaScript runtime.

**From the editor:** *Tools ▸ Get runtimes…* downloads the runtimes that match your editor's version:
the Unity package (or its git URL), the Godot addon for your system (or installs it straight into a
Godot project), the Cocos Creator package (or installs it straight into a Cocos project), the
Ren'Py runtime (or installs it straight into a Ren'Py project's game folder) and its demo game, and the
Phaser and PixiJS bundles. The welcome screen also offers a **Phaser game starter**: a
small playable game with NILA to build on.

## JavaScript

Copy `src/core/` into your project (and `src/webgl/` for a ready-made renderer):

```js
import { AnimationState, Pose, parseAtlas, readSkeletonJson } from './core/index.js';
import { WebGLRenderer } from './webgl/renderer.js';

const { skeleton } = readSkeletonJson(JSON.parse(jsonText), 'hero'); // hero.json
const pose = new Pose(skeleton);
const state = new AnimationState();
state.play(skeleton, 'walk', true, 0.2);              // track 0, 0.2 s crossfade
state.setAnimation(skeleton, 1, 'shoot', false, 0.1); // track 1 layers on top
state.addAnimation(skeleton, 0, 'idle', true, 0.3);   // queued after walk

const renderer = new WebGLRenderer(gl);
const textures = renderer.atlasTextures(parseAtlas(atlasText), { 'hero.png': pageImage });

function frame(dt) {
  state.update(skeleton, dt);
  state.apply(skeleton, pose);
  renderer.begin(canvas.width, canvas.height, { x: 0, y: 200, zoom: 1 });
  renderer.drawSkeleton(skeleton, pose, textures);
  renderer.end();
}
```

For `.skel` files use `readSkeletonJson(readSkeletonBinary(bytes), 'hero')`. With another renderer,
draw `pose.quads(skeleton)`: world-space positions (Y up), UVs, tint and blend mode per region and
mesh. `examples/webgl.html` is a small player (`npm run web:dev`, then open `/examples/webgl.html`).

### Events

```js
state.addListener({
  start: (entry) => {},
  complete: (entry) => {},
  event: (entry, e) => playSound(e.audio ?? e.name, e.volume), // { name, time, int, float, string, audio, volume, balance }
});
```

Audio tracks from the editor arrive as events like this: `e.audio` is the file name in the `audio`
folder next to the skeleton (the skeleton's `audio` field), `e.volume` the track's volume. Play it
when the event fires.

Physics simulates while `AnimationState` updates; `pose.resetPhysics()` starts it over.

## Rust

```rust
use rigby_runtime::{load_skeleton, Atlas, AnimationState, Pose, RegionLookup, RenderOutput};

let data = load_skeleton(&std::fs::read("hero.skel")?)?;
let atlas = Atlas::parse(&std::fs::read_to_string("hero.atlas")?);
let lookup = RegionLookup::new(&data, &atlas);
let (mut pose, mut state, mut out) = (Pose::new(&data), AnimationState::new(), RenderOutput::default());
state.play(&data, "walk", true, 0.2);

// Every frame:
state.update(&data, dt);
state.apply(&data, &mut pose);
out.build(&data, &pose, &lookup, [1.0; 4]);
for batch in out.batches() { /* positions, UVs, colors, indices for atlas page `batch.page` */ }
```

Scenes: `rigby_runtime::scene::load_scene(&manifest, |file| std::fs::read(dir.join(file)))` returns a
`ScenePlayer` (`play`, `update`, `draw_list`).

It matches the JavaScript runtime frame by frame (golden tests, including a scene). Build and test with
`cargo test --release --workspace` in `runtimes/rust`. See the
[runtimes README](../runtimes/README.md).

## Phaser

![The Phaser tutorial: its main.js in VS Code, and NILA in the game running in Chrome](images/runtime-phaser.jpg)

A plugin for [Phaser](https://phaser.io) 3.60 or newer, and Phaser 4 (WebGL). Download `rigby2d-phaser-<version>.mjs`
or the script-tag `rigby2d-phaser-<version>.js` from the
[latest release](https://github.com/jaisurya-dev-art/rigby2d/releases/latest):

```js
import { rigbyPhaser } from './rigby2d-phaser-<version>.mjs';
const { RigbyPlugin } = rigbyPhaser(Phaser);
// game config: plugins: { scene: [{ key: 'RigbyPlugin', plugin: RigbyPlugin, mapping: 'rigby' }] }

// in a scene:
preload() { this.load.rigby('hero', 'assets/hero.skel', 'assets/hero.atlas'); }
create() {
  const hero = this.add.rigby(400, 500, 'hero', 'idle');
  hero.play('run', true, 0.2);                       // crossfade over 0.2 s
  hero.on('event', (entry, e) => console.log(e.name));
}
```

A `RigbySkeleton` is an ordinary Phaser game object (position, scale, rotation, alpha, depth, flips,
input) with the full animation state: tracks, crossfades, queues, skins, events and bone positions
for attaching objects. It plays exactly as the editor does. See the
[Phaser guide](https://github.com/jaisurya-dev-art/rigby2d/blob/develop/runtimes/phaser/README.md).

## PixiJS

Native [PixiJS](https://pixijs.com) 8 display objects, on WebGL and WebGPU. Download
`rigby2d-pixi-<version>.mjs` or the script-tag `rigby2d-pixi-<version>.js` from the
[latest release](https://github.com/jaisurya-dev-art/rigby2d/releases/latest):

```js
import * as PIXI from 'pixi.js';
import { rigbyPixi } from './rigby2d-pixi-<version>.mjs';
const { loadRigby, RigbySkeleton } = rigbyPixi(PIXI);

const hero = new RigbySkeleton(await loadRigby('assets/hero.skel', 'assets/hero.atlas'), { animation: 'idle' });
hero.position.set(400, 550);
app.stage.addChild(hero);
hero.play('run', true, 0.2);                         // crossfade over 0.2 s
hero.attachToBone('hand_r', sword);                  // any display object follows a bone
```

If you preload assets with PixiJS bundles, initialize the runtime before loading the bundle.
Then pass the loaded aliases to `getRigby`:

```js
const { getRigby, RigbySkeleton } = rigbyPixi(PIXI);

PIXI.Assets.addBundle('scene', [
  { alias: 'hero-skeleton', src: 'assets/hero.skel' },
  { alias: 'hero-atlas', src: 'assets/hero.atlas', parser: 'rigby-atlas' },
]);
await PIXI.Assets.loadBundle('scene');

const hero = new RigbySkeleton(getRigby('hero-skeleton', 'hero-atlas'), { animation: 'idle' });
app.stage.addChild(hero);
```

The runtime is typed (`RigbySkeleton`, `RigbyData`, `TrackEntry`, `SkeletonEvent` and more) and also
builds as the npm package `@rigby2d/pixi-js` (`npm install pixi.js @rigby2d/pixi-js`; `pixi.js` is a
peer dependency). See the
[PixiJS guide](https://github.com/jaisurya-dev-art/rigby2d/blob/develop/runtimes/pixi/README.md).

A `RigbySkeleton` is a PixiJS `Container`. Its attachments are PixiJS meshes that go through
PixiJS's batcher, so a character is usually one batched mesh, drawn in the same draw calls as your
sprites. Filters, masks, tint, alpha, blend modes, bounds and pointer events work as for any display
object. It has the full animation state (tracks, crossfades, queues, per-object skins, events),
two-color tint on WebGL and WebGPU, and bone positions for attaching objects. It plays exactly as
the editor does. See the
[PixiJS guide](https://github.com/jaisurya-dev-art/rigby2d/blob/develop/runtimes/pixi/README.md).

## Defold

![The Defold 1.14 editor with the demo project, and the game it launched playing a Rigby2D scene](images/runtime-defold.jpg)

The `rigby2d` native extension for Defold 1.14 or newer. Its runtime is a C++ port of the Rust one,
tested frame by frame against the JavaScript runtime in CI, and Defold's build server compiles it
for every platform (Windows, macOS, Linux, Android, iOS, HTML5). Add the library to *game.project ▸
Dependencies* and choose *Project ▸ Fetch Libraries*:

```
https://github.com/jaisurya-dev-art/rigby2d/releases/latest/download/rigby2d-defold.zip
```

**Rigby2D models, live in the Defold editor.** *File ▸ Export ▸ Defold model…* saves a character into
your Defold project as a **Rigby2D Model** component (`hero.rigbymodel`, with its skeleton, its images
in a Defold atlas, and a game object `hero.go`). Drag `hero.go` into a collection: the Defold editor
plays the model in the scene view through the Rigby2D runtime itself, so pick an animation and a
skin in its properties and press **Play** (<kbd>Space</kbd>) to watch it move. In the game it plays
natively, and scripts drive it:

![Rigbytron, a Rigby2D model, in the Defold editor's scene view](images/runtime-defold-editor.jpg)

```lua
rigby.play("hero#rigbymodel", "attack", { loop = false, mix = 0.1 })
rigby.queue("hero#rigbymodel", "idle", { mix = 0.2 })
rigby.on_event("hero#rigbymodel", function(self, event) print(event.kind, event.name) end)
```

`rigby.set_skin`, `rigby.bone` (to attach things to bones), `rigby.stop` and `go.get` / `go.set` of
`animation`, `skin` and `playback_rate` do the rest.

**Or play a skeleton from a script**, to create characters from code or play scenes (they appear
when the game runs). Put your export (`.skel` or `.json`, `.atlas` and its `.png`) in a folder listed in *Custom
Resources*. On the character's game object, add a factory with the id `rigby2d` and the prototype
`/rigby2d/piece.go`, and a script:

```lua
local rigby2d = require("rigby2d.rigby2d")

function init(self)
	self.hero = rigby2d.new({ skeleton = "/assets/hero.skel", atlas = "/assets/hero.atlas", animation = "walk" })
	self.hero:add_animation(0, "idle", true, 0.3)
	self.hero:on_event(function(e) if e.name == "footstep" then sound.play("#step") end end)
end

function update(self, dt) self.hero:update(dt) end
function final(self) self.hero:delete() end
```

The C++ runtime writes the triangles straight into the vertex buffers of a few mesh components:
no work per vertex in Lua and no allocation in steady playback. `player:bone(name)` places
weapons and effects on bones, and `rigby2d.new_scene({ scene = "/assets/intro/intro.scene.json" })`
plays a whole scene, with the stage's camera to follow. The demo (`rigby2d-defold-demo` on the Releases page) plays
Rigbytron as a Rigby2D model and NILA from a script. See the [Defold guide](../runtimes/defold/README.md) for every call.

## SDL3

For C++ games on [SDL3](https://libsdl.org)'s 2D renderer. Download `rigby2d-sdl3-<version>.zip`
from the release (a CMake project), or build `runtimes/sdl3` from the repository:

```cpp
#include "rigby_sdl.h"

rigby::sdl::Skeleton nila;                       // load once, share between characters
std::string err;
nila.load(renderer, "nila.skel", "nila.atlas", err);
rigby::sdl::Character c(nila);
c.state.set_animation(nila.data, 0, "idle", true, 0.0);

// every frame
c.update(dt);
c.draw(renderer, rigby::sdl::View(640, 600, 0.5f));   // origin on screen, pixels per unit
```

The animation runtime is the C++ core of the [Defold](#defold) runtime, tested against the editor
frame by frame; the SDL3 layer loads the atlas pages as textures (PNG with SDL 3.4, or SDL3_image on 3.2) and draws with
`SDL_RenderGeometry`, so every SDL3 renderer works. Screen blending uses a custom SDL blend mode
(the software renderer falls back to additive), and two-colour tint is not drawn. See the
[SDL3 guide](https://github.com/jaisurya-dev-art/rigby2d/blob/main/runtimes/sdl3/README.md) and the
example player in `runtimes/sdl3/example`.

## Cocos Creator

The `RigbySkeleton` component for Cocos Creator 3.8: a 2D renderer, so under a Canvas it draws in
order with your sprites and labels, follows the node's color and opacity, and works in 2D-only
projects. It plays every Rigby2D feature with the JavaScript runtime, so characters move exactly as
in the editor. Tested in Cocos Creator 3.8.8.

1. Unzip `rigby2d-cocos-<version>.zip` into your project's `assets/` (or use *Tools ▸ Get runtimes… ▸
   Install into a project…*).
2. Copy your exported `.json` (or `.skel`), `.atlas` and `.png` into `assets/`. Cocos turns the
   `.json` + `.atlas` pair into a *Skeleton Data* asset.
3. Add **Rigby2D ▸ RigbySkeleton** to a node under your Canvas, set **Skeleton Data** to that asset
   and **Animation** to the one to play.

```ts
const rigby = this.getComponent(RigbySkeleton)!;
rigby.setAnimation(0, 'run', true, 0.2);
rigby.addAnimation(0, 'idle', true, 0.3);
this.node.on(RigbySkeleton.EVENT, (e: RigbyEvent) => console.log(e.name, e.time));
```

`RigbyBoneFollower` keeps any node (a weapon, particles, a collider) on a bone. Coming from DragonBones?
Open your project in Rigby2D first ([Coming from DragonBones](migrating-from-dragonbones.md)), then
export it for Cocos. See the [Cocos Creator guide](../runtimes/cocos/README.md)
([中文](../runtimes/cocos/README.zh-CN.md)) for every property and method.

## Unity

![Unity 6.3 in Play mode: Rigbytron slashing in the Game view, the Rigby Skeleton component in the Inspector](images/runtime-unity.jpg)

The `com.rigby2d.unity` package for Unity 2021.3 or newer (Unity 6 included), Built-in or
Universal render pipeline. In Unity: *Window ▸ Package Manager ▸ + ▸ Install package from git URL…*

```
https://github.com/jaisurya-dev-art/rigby2d.git?path=/runtimes/unity/com.rigby2d.unity
```

Drop an export (`.skel` or `.json`, `.atlas` and its `.png`) into `Assets`: the `.atlas` becomes a
skeleton asset. Drag it into the scene, pick an animation, and it plays (in the editor too). Scenes
exported with *File ▸ Export ▸ Scene for runtimes* import the same way and play with the `RigbyScene`
component, which can drive a camera.

```csharp
var hero = GetComponent<RigbySkeleton>();
hero.Play("walk", loop: true, mix: 0.2f);
hero.AddAnimation(0, "idle", loop: true, mix: 0.3f);
hero.AnimationEvent += (s, e) => { if (e.Name == "footstep") step.Play(); };
gun.position = hero.GetBoneWorldPosition("gun-tip");
```

- **Every core, no garbage**: playing skeletons pose and build their meshes in parallel, and steady
  playback allocates nothing. 200 NILAs (39 bones, 1,002 skinned vertices each) take 5.0 ms a frame
  in an IL2CPP player on a 4-core laptop, upload included: 25 µs a character.
- **Tested** in Unity 6.3 (Built-in and Universal render pipelines) and 2022.3, in IL2CPP and Mono
  players.
- **Clean edges in Gamma and Linear color space**: the shader handles straight or premultiplied
  atlases itself, with two-color tint and every blend mode.
- **The same animation as the editor**: the C# runtime is tested frame by frame against the
  JavaScript runtime, like the Rust one.
- **Unity 6.5** and newer use the new drag and drop handlers and `EntityId`, so imports work there
  without warnings.

See the [Unity guide](https://github.com/jaisurya-dev-art/rigby2d/blob/develop/runtimes/unity/com.rigby2d.unity/README.md) for every component, property and event.

## FNA and MonoGame

Rigby2D plays in [FNA](https://fna-xna.github.io) and [MonoGame](https://monogame.net) games, from
C# or VB.NET. Both draw with the same renderer on **Rigby2D.Core**, the C# runtime the Unity package
uses, so they play every feature the Unity runtime does (state machines and scenes included) and
are tested frame by frame against the editor the same way.

```csharp
var hero = RigbySkeleton.Load(GraphicsDevice, "Content/hero.skel", "Content/hero.atlas");
var player = new RigbyCharacter(hero);          // one character: pose, tracks, vertices
var renderer = new RigbyRenderer(GraphicsDevice);
player.State.SetAnimation(hero.Data, 0, "walk", true, 0.2);

// Update
player.Update(gameTime.ElapsedGameTime.TotalSeconds);
foreach (var e in player.Events) { /* footsteps and other keyed events */ }

// Draw: world units, Y up like the editor
renderer.Begin(viewProjection);
renderer.Draw(player, world);
renderer.End();
```

- **FNA** (`runtimes/fna`, FNA 26.12 or newer): the library builds against your FNA checkout and
  works with every FNA3D driver (Direct3D 11, Vulkan and others).
- **MonoGame** (`runtimes/monogame`, MonoGame 3.8.5 or newer): **DesktopGL** (Windows, Linux) and
  **WindowsDX**. The effects are embedded, so no content pipeline step is needed.
- **Characters batch together**: many characters with the same atlas draw in few calls.
- **Load from streams** as well as files: `RigbySkeleton.Load(device, skeletonStream, atlasStream,
  openPage)`, for packed content and mobile storage.
- **Debug drawing**: `RigbyDebugRenderer` draws the posed bones, their links and local axes over
  the art.
- Pack the atlas with *Premultiplied alpha* on for the cleanest edges; straight pages work too.

**Rigby2D.Core** (`runtimes/csharp`) is also a plain `netstandard2.0` library with no dependencies,
for any other .NET engine: .NET Framework 4.6.1+, Mono and .NET 6+. It loads exports and scenes,
plays them and builds the vertices to draw. See the
[FNA guide](https://github.com/jaisurya-dev-art/rigby2d/blob/develop/runtimes/fna/README.md),
the [MonoGame guide](https://github.com/jaisurya-dev-art/rigby2d/blob/develop/runtimes/monogame/README.md)
and the [Core API](https://github.com/jaisurya-dev-art/rigby2d/blob/develop/runtimes/csharp/README.md).

## Godot

![The Godot 4.7 editor with a RigbyScene2D node selected: the scene plays in the viewport, and the running game logs to Output](images/runtime-godot.jpg)

The `RigbySkeleton2D` node for Godot 4.3+ (prebuilt for Windows x64, macOS and Linux x64).
Install the `rigby2d-godot-addon` zip for your system from the
[Releases](https://github.com/jaisurya-dev-art/rigby2d/releases), or with *Tools ▸ Get runtimes…* in
the editor, into your project, add the node, and set *Skeleton File*, *Atlas File* and *Animation*.

```gdscript
@onready var hero: RigbySkeleton2D = $Hero

func _ready() -> void:
	hero.animation_event.connect(_on_event)
	hero.play("walk", true, 0.2)
	hero.queue(0, "idle", true, 0.3, -1.0)
```

For scenes, the `RigbyScene2D` node plays a `.scene.json` export: the stage, every character
and their clips, with the stage's camera available for a `Camera2D`. See the
[Godot guide](../runtimes/godot/addons/rigby2d/README.md) for every property and method.

In C#, the addon's typed wrappers replace `Call()` and string method names:

```csharp
var hero = GetNode("Hero").AsRigbySkeleton();   // using Rigby2D;
hero.AnimationEvent += e => GD.Print(e.Name);
hero.Play("walk");
```

## Ren'Py

Copy `runtimes/renpy/game/rigby2d/` and `runtimes/renpy/game/rigby2d.rpy` into your game's `game/`
folder, export your character as **JSON + atlas** into `game/images/nila/`, and show it:

```renpy
image nila = Rigby("images/nila", expressions=["happy", "surprised"], once=["wave"])
define n = Character("Nila", image="nila")

label start:
    show nila idle
    n "Hi! I'm Nila."          # lip-synced to the words, or to the voice line
    show nila wave happy       # waves, then back to idle; the face crossfades to happy
```

Animations are image attributes: motions crossfade on the base track, `expressions` are an
exclusive face layer, `overlays` combine freely, and skins switch outfits. Characters defined with
`image=` lip-sync on their own, from their voice lines (with Rhubarb, Whisper, ElevenLabs or
Papagayo timing files when present) or from the text as it types, using the nine mouth shapes of the
editor's [lip-sync](lip-sync.md). They blink, can look at the mouse (pupils and
[2.5D turns](poses-and-faces.md#25d-turn)), and run their physics. The runtime underneath
(`game/rigby2d`) is pure Python, a port of the Rust core tested against the JavaScript runtime frame
by frame, so it needs no native library and runs everywhere Ren'Py does. See the
[Ren'Py guide](https://github.com/jaisurya-dev-art/rigby2d/blob/main/runtimes/renpy/README.md) and
the demo game in `runtimes/renpy/demo`.

## State machines

A [state machine](state-machines-format.md) made in the editor travels with the skeleton (in the
`.json`, and in a block of the `.skel`), and every runtime plays it the same way, frame by frame:
states, 1D and 2D blends, transitions with conditions, exit times and cancel windows, buffered triggers, random picks, sync markers,
inertialization, layers with masks and additive layers, travel and actions. Your game only sets
inputs; the machine picks the animations.

| Engine | Start it | Drive it | Hear from it |
| --- | --- | --- | --- |
| JavaScript | `new StateMachine(skeleton, 'hero')`, then `update(dt)` and `apply(pose)` each frame | `set('speed', 3)`, `fire('jump')`, `travel('base', 'aim')`, `setState('base', 'idle', 0.2)` | `addListener({ stateEnter, stateExit, transitionStart, transitionEnd, event })` |
| Rust | `StateMachine::new(&data, Some("hero"))?` | `set("speed", Value::Number(3.0))`, `fire("jump")` | `drain_events()` |
| Godot | `state_machine` in the Inspector, or `use_state_machine("hero")` | `set_input("speed", 3.0)`, `fire("jump")`, `travel("base", "aim")` | `state_entered`, `state_exited`, `transition_started`, `transition_ended`; keys as `animation_event` |
| Unity | *State Machine* in the Inspector, or `UseStateMachine("hero")` | `SetInput("speed", 3f)`, `Fire("jump")`, `Travel("base", "aim")` | `StateEntered`, `StateExited`, `TransitionStarted`, `TransitionEnded`; keys as `AnimationEvent` |
| Defold | `rigby.use_state_machine(url, "hero")`, or `player:use_state_machine("hero")` | `rigby.set_input(url, "speed", 3)`, `rigby.fire(url, "jump")` | `rigby.on_event`: `state_enter`, `state_exit`, `transition_start`, `transition_end`, `event` |
| Phaser, PixiJS | `skeleton.useStateMachine('hero')` | `machine.set('speed', 3)`, `machine.fire('jump')` | `'stateEnter'`, `'stateExit'`, `'transitionStart'`, `'transitionEnd'`, `'event'` |
| Cocos Creator | *State Machine* in the Inspector, or `useStateMachine('hero')` | `machine.set('speed', 3)`, `machine.fire('jump')` | `RigbySkeleton.STATE_ENTER`, `STATE_EXIT`, `TRANSITION_START`, `TRANSITION_END`, `EVENT` |
| Ren'Py | `Rigby("images/hero", state_machine="hero")` | `$ rigby.set_input("hero", "mood", "happy")`, `$ rigby.fire("hero", "wave")` | `on_event` for event keys |
| SDL3 | `character.use_state_machine("hero", err)` | `character.machine->set("speed", MachineValue::number(3))`, `fire("jump")` | `character.machine_events()` |
| Python, C++, C# | `StateMachine(sk, "hero")` | `set`, `fire`, `travel`, `set_state` | `drain_events()` |

Inputs take a bool, a number (clamped to its range), an enum value's name or a 2D vector; setting
an input that does not exist, or a value of the wrong kind, returns false and changes nothing. A fired
trigger waits for the buffer set in the editor, so there is no need to fire it again every frame.
Random transitions differ from one character to the next. To get the same picks again (a replay, a
network game), give the machine a seed when it starts: `setSeed(42)` in JavaScript, `set_seed` in Rust,
C++, Python, Ren'Py and Defold, `set_machine_seed` in Godot, `SetMachineSeed` in Unity.
Playing an animation (`play`, `set_animation`) hands the skeleton back to the animation tracks.

```js
const machine = new StateMachine(skeleton, 'hero');
machine.addListener({ stateEnter: (layer, state) => console.log(layer, state) });

function frame(dt) {
  machine.set('speed', player.speed);
  if (jumpPressed) machine.fire('jump');
  machine.update(dt);
  machine.apply(pose);
}
```

## Community runtimes

Runtimes built outside the project. They live on their own repositories, under their own licences,
and their authors maintain them; report their issues there.

| Runtime | Engine | Notes |
| --- | --- | --- |
| [RigAxis](https://github.com/zrurf/RigAxis) by zrurf | Unreal Engine 5 | `.skel`, skeleton `.json` and `.atlas` importers, tracks with crossfades, Blueprint events, a bone follower, scenes with parallax and camera. Bundles the Rigby2D Rust runtime. Tested on Windows. |

Built something on Rigby2D? Tell us on [Discord](https://discord.gg/VQZ875eq6s) or open an issue, and we'll
list it here.

## Performance

One character, one frame (apply, constraints, world transforms and vertices), median of 2,000 frames:

| Rig | JavaScript | Rust |
| --- | ---: | ---: |
| 67 bones, 276 mesh vertices | 50 µs | 14.5 µs |
| 76 bones, 667 weighted vertices, 9 IK | 71 µs | 22 µs |
| 143 bones, 879 vertices, 21 transform/path constraints | 90 µs | 22 µs |
