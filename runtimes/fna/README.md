# Rigby2D for FNA

Plays Rigby2D animations in [FNA](https://fna-xna.github.io) games, from C# or VB.NET. It loads the
editor's skeleton exports (binary `.skel` or skeleton JSON, with their `.atlas`) and draws them with
FNA's own graphics API and effect format, with nothing specific to one FNA3D driver. It also plays
exported scenes (`.scene.json`), including stage layers and independently textured actors. It is tested
on Windows with Direct3D 11 and Vulkan.

Animation comes from [Rigby2D.Core](../csharp) (the C# runtime that the Unity package also uses,
tested against the editor frame by frame in CI): meshes, weights, skins, IK, transform, path,
physics and slider constraints, image sequences, clipping, events, tracks with crossfades and
state machines. This library adds only the drawing: a 28-byte vertex that matches the core's
output, an effect with two-color tint, and a renderer that batches characters together.

| Folder | What it is |
| --- | --- |
| `Rigby2D.FNA` | The library (`netstandard2.0`, namespace `Rigby2D.Fna`). |
| `Rigby2D.FNA.Demo` | Export viewer, interactive action, animation gallery and cinematic scene examples. |
| `Rigby2D.FNA.Tests` | CPU tests: vertex layout, batching, indices, samplers, scene ordering and allocations. |

## Start here

- [Demos and controls](Rigby2D.FNA.Demo/README.md): interactive action, animation gallery,
  the exported cinematic scene, and the original skeleton viewer.
- [Performance and validation](PERFORMANCE.md): rendering architecture, reproducible benchmarks,
  allocation tests, measured results and remaining validation.
- [Core API](../csharp/README.md): shared animation evaluation and optional compiled bone plans.

The renderer is independent of the FNA3D driver. The demos leave driver selection to FNA by
default. On Windows, Direct3D 11 is the reference backend for the current test campaign;
use `--driver Vulkan` to run the same demos and measurements on Vulkan. Do not hard-code
a graphics backend in the runtime. Neither Linux nor macOS has been validated by these
demo tests.

## Install

FNA is not on NuGet, so the projects build against an FNA checkout (26.12 or newer). Clone it into
`runtimes/fna/FNA` (ignored by Git), or point `FnaPath` at your own:

```sh
git clone --recursive --branch 26.12 https://github.com/FNA-XNA/FNA runtimes/fna/FNA
dotnet build runtimes/fna/Rigby2D.FNA -c Release                          # or -p:FnaPath=/path/to/FNA
```

In your game, reference `Rigby2D.FNA.csproj` (it brings `Rigby2D.Core`) next to your FNA project.
The library compiles against FNA but does not copy it: your game provides FNA and its native
libraries ([fnalibs](https://fna-xna.github.io/docs/1%3A-Setting-Up-FNA/)), as usual.

## Use

Export the skeleton (`.skel` or `.json`) and pack its atlas with *Premultiplied alpha* turned on:
FNA draws premultiplied pages exactly, with clean edges (straight pages work too, see
[How it draws](#how-it-draws)).

```csharp
using Rigby2D.Fna;

RigbySkeleton hero;            // shared by every hero on screen: data, atlas, textures
RigbyCharacter player;         // one hero: its pose, tracks and vertices
RigbyRenderer renderer;        // one per GraphicsDevice

protected override void LoadContent()
{
    renderer = new RigbyRenderer(GraphicsDevice);
    hero = RigbySkeleton.Load(GraphicsDevice, "Content/hero.skel", "Content/hero.atlas");
    player = new RigbyCharacter(hero);
    player.State.SetAnimation(hero.Data, 0, "walk", true, 0.2);
}

protected override void Update(GameTime gameTime)
{
    player.Update(gameTime.ElapsedGameTime.TotalSeconds);
    foreach (var e in player.Events) { /* starts, completes, footsteps keyed in the editor */ }
}

protected override void Draw(GameTime gameTime)
{
    // World units, Y up like the editor: here 1 unit = 1 pixel, origin at the bottom left.
    var vp = GraphicsDevice.Viewport;
    renderer.Begin(Matrix.CreateOrthographicOffCenter(0, vp.Width, 0, vp.Height, -1, 1));
    renderer.Draw(player, Matrix.CreateTranslation(400, 100, 0));
    renderer.End();
}
```

The same game-loop integration in VB.NET (members of your FNA Game subclass):

```vbnet
Imports Microsoft.Xna.Framework
Imports Rigby2D.Fna

Private hero As RigbySkeleton
Private player As RigbyCharacter
Private renderer As RigbyRenderer

Protected Overrides Sub LoadContent()
    renderer = New RigbyRenderer(GraphicsDevice)
    hero = RigbySkeleton.Load(GraphicsDevice, "Content/hero.skel", "Content/hero.atlas")
    player = New RigbyCharacter(hero)
    player.State.SetAnimation(hero.Data, 0, "walk", True, 0.2)
End Sub

Protected Overrides Sub Update(gameTime As GameTime)
    player.Update(gameTime.ElapsedGameTime.TotalSeconds)
    For Each animationEvent In player.Events
        ' Handle an animation event here.
    Next
End Sub

Protected Overrides Sub Draw(gameTime As GameTime)
    Dim vp = GraphicsDevice.Viewport
    Dim viewProjection = Matrix.CreateOrthographicOffCenter(0, vp.Width, 0, vp.Height, -1, 1)
    renderer.Begin(viewProjection)
    renderer.Draw(player, Matrix.CreateTranslation(400, 100, 0))
    renderer.End()
End Sub

Protected Overrides Sub UnloadContent()
    renderer?.Dispose()
    hero?.Dispose()
End Sub
```

These snippets assume the game already owns a GraphicsDevice and that the clip and export
paths exist. The C# sample likewise needs to dispose its renderer and skeleton in UnloadContent.
Keep the shared skeleton and its atlas textures alive until every recorded draw using them
has finished. The world matrix can express your own engine's placement and unit scale,
including a perspective view-projection for 2.5D rendering.

- `player.State` is the full animation state: tracks, crossfades, queues, speed.
- `player.Machine = new StateMachine(hero.Data, "hero")` drives the character with a state machine
  instead; set inputs with `Set` and `Fire`, read `player.MachineEvents`.
- `player.Tint` multiplies every color (fades, flashes); `player.Pose` gives bone world transforms.
- `renderer.Flush()` draws what was recorded so far, so a `SpriteBatch` drawn next appears on top.
- `renderer.BlendOverride` and `renderer.SamplerOverride` replace the slots' blend modes and the
  pages' samplers (a glow pass, pixel art).
- `RigbySkeleton.Load` throws `LoadException` with the reason for an invalid file, and
  `FileNotFoundException` for a missing page image. To load textures yourself (a content
  manager, an archive), build the skeleton with `new RigbySkeleton(data, atlas, pages, ownsPages)`.
- Dispose the renderer and the skeletons in `UnloadContent`. A skeleton disposes the textures it
  loaded, never ones you passed with `ownsPages: false`. A disposed renderer throws
  `ObjectDisposedException` instead of drawing.
- If drawing throws inside `End` (for example 32-bit indices on a `Reach` device), the frame still
  ends: the recorded draws are dropped and the next `Begin` works.
- A renderer and each mutable pose must be used by one thread at a time. Keep graphics
  resource creation, upload, submission and disposal on the graphics device's owning thread.
  Separate renderer instances do not make a shared GraphicsDevice thread-safe.

## Exported scenes

```csharp
using var scene = RigbyScene.Load(GraphicsDevice, "Content/intro.scene.json");
scene.Play(scene.Player.Shot, true);

// Update once per game tick.
scene.Update(gameTime.ElapsedGameTime.TotalSeconds);

// Draw without evaluating the pose a second time.
renderer.Begin(viewProjection);
renderer.DrawScene(scene, Matrix.Identity);
renderer.End();
```

VB.NET scene integration uses the same named DrawScene method:

```vbnet
' During LoadContent:
scene = RigbyScene.Load(GraphicsDevice, "Content/intro.scene.json")
If Not scene.Play(scene.Player.Shot, True) Then
    Throw New InvalidOperationException("The scene shot was not found.")
End If

' During Update:
scene.Update(gameTime.ElapsedGameTime.TotalSeconds)

' During Draw (viewProjection is supplied by the game):
renderer.Begin(viewProjection)
renderer.DrawScene(scene, Matrix.Identity)
renderer.End()

' During UnloadContent, after rendering has finished:
scene?.Dispose()
```

Declare scene as a RigbyScene field and keep it alive across the game loop. Play returns
False for an unknown shot. Update takes elapsed seconds, not milliseconds. Use Build
after changing the core player's evaluated pose directly; it rebuilds geometry, not
the scene timeline.

The manifest and all referenced skeletons and atlases must retain their relative paths;
each skeleton uses an atlas with the same base name. `RigbyScene` owns its loaded textures.
The shared core evaluates the timeline, actor placement, constraints and parallax. Geometry
is appended in the stage's draw order, and local atlas page indices are mapped into one page
table before the usual FNA batching. No per-actor pose evaluation happens during drawing.
The application chooses the projection; the cinematic example follows the camera bone
and zoom using the same framing as the Godot demo.

`Player` gives access to the underlying `ScenePlayer`. If you change it directly, call
`Build()` before drawing. Keep the scene alive until `End()` completes. The scene and renderer
are not intended to be mutated concurrently. As in the Unity scene runtime, stage mesh runs
are split at actor boundaries; a clipping attachment in one run does not clip another actor.

## Optional compiled bone animations

The default character constructor continues to use live mutable evaluation. For a loaded
asset with stable bone timelines, opt in once before creating characters:

```csharp
using var skeleton = RigbySkeleton.Load(graphicsDevice, "hero.skel", "hero.atlas");
skeleton.CompileBoneAnimations();
var a = new RigbyCharacter(skeleton);
var b = new RigbyCharacter(skeleton);
a.State.SetAnimation(skeleton.Data, 0, "walk", true, 0);
```

The same API is available from VB.NET:

```vbnet
Using skeleton = RigbySkeleton.Load(GraphicsDevice, "hero.skel", "hero.atlas")
    skeleton.CompileBoneAnimations()
    Dim a As New RigbyCharacter(skeleton)
    Dim b As New RigbyCharacter(skeleton)
    a.State.SetAnimation(skeleton.Data, 0, "walk", True, 0)
    ' Update and draw the characters as usual while the asset is alive.
End Using
```

The asset owns the default plan reference; characters share that immutable snapshot
but retain independent poses, playback and sampling scratch. No automatic compilation
happens during character creation or Update. Existing characters are not silently
changed by recapture or clearing the asset default:

```csharp
var replacement = skeleton.CompileBoneAnimations();
a.Pose.SetCompiledBones(replacement); // explicitly refresh an existing character
skeleton.ClearCompiledBoneAnimations(); // future characters are mutable
b.Pose.SetCompiledBones(null); // detach an existing character
```

Only bone timelines (numeric channels and inheritance keys) are captured. Editing their
keys or curves requires recapture. Pose manipulation, skin changes, mixing, state machines,
constraint evaluation and geometry building retain the usual API. The plan is managed
memory, independent of graphics resources. Keep the shared skeleton and its textures alive
for every character that uses it. Do not recapture or mutate input data concurrently with
updates or character construction.

See [the core documentation](../csharp/README.md#optional-compiled-bone-animations)
for the capture contract and tests. Compilation is optional: it trades loading time and
managed memory for less sampling work, and not every asset benefits equally.

## Frozen geometry

Use an explicit snapshot for a pose whose geometry does not need to be rebuilt every frame.
Capture copies the geometry already built by the character or by a caller-owned interleaved
MeshBuilder; it does not advance animation, constraints or physics. Changes to the original
pose, attachment, tint, deform or clipping do not change a snapshot. Capture again when
those baked values must change. The external world matrix remains freely adjustable.

```csharp
// Build/update the character once, then capture its current geometry.
character.Update(0);
var frozen = RigbyFrozenMesh.Capture(character);

// CPU batching: share one snapshot across identical static instances.
renderer.Begin(viewProjection);
renderer.DrawFrozen(frozen, world);
renderer.End();

// Alternatively, create persistent GPU buffers on the graphics thread.
using var resident = frozen.Upload(graphicsDevice);
renderer.Begin(viewProjection);
renderer.DrawFrozenGpu(resident, world);
renderer.End();
```

The CPU path retains ordinary batching and prevalidates index ranges once. The GPU path uploads
vertices and indices once and flushes earlier dynamic draws before drawing in submission order.
It does not merge separate instances into one draw call, so prefer the CPU path for many small
objects that batch together. Choose based on measurements. Renderer VertexCount counts the
vertices uploaded during the frame; a resident mesh adds none. TriangleCount and DrawCalls
still include its draws.

Both snapshots borrow the skeleton atlas resources; keep them alive. Dispose resident buffers on
the owning graphics thread before disposing the device. Retain the CPU snapshot and recreate
resident buffers after device loss/reset. Automatic device-reset recovery is not implemented.
The two named draw methods preserve the existing Draw overloads, including for VB.NET callers.

### Static groups

Bake consecutive static instances into a single persistent scene chunk when their relative
placements and materials are fixed. Compatible consecutive draw commands are merged; the
original submission order is preserved, including transparency. Each placement must be a
finite affine matrix. Camera projection remains in Begin.

```csharp
var chunk = RigbyFrozenGroup.Bake(new[] {
    new RigbyFrozenInstance(frozen, firstPlacement),
    new RigbyFrozenInstance(frozen, secondPlacement)
});
using var gpuChunk = chunk.Upload(graphicsDevice);
renderer.Begin(viewProjection);
renderer.DrawFrozenGroup(gpuChunk, Matrix.Identity);
renderer.End();
```

The group duplicates the placed geometry in exchange for fewer draw calls and no per-frame
buffer uploads. Use reasonably sized chunks and retain the ordering of dynamic objects between
chunks. Min and Max are conservative group-space bounds; use them only when HasFiniteBounds
is true. The caller implements visibility testing and loading. A group can move as a whole;
changing an individual placement or baked material requires baking/uploading a replacement.
The group borrows texture and sampler/blend resources. Keep them alive and recreate GPU buffers
from the CPU group after a device reset. The persistent path has been tested on Windows Vulkan
with HiDef, including mixed 16/32-bit indices and perspective. Other profiles and device-reset
recovery still require validation.

## How it draws

- **One vertex format, no conversion.** `MeshBuilder` writes 28-byte interleaved vertices
  (position, light color, UV, dark color); `RigbyVertex` has the same layout, so a character's
  vertices are copied to the frame buffer with one block copy.
- **Recorded, then drawn in one go.** Between `Begin` and `End`, `Draw` only records. Consecutive
  batches with the same page, blend mode, sampler, alpha mode and GPU world matrix become one draw
  call, across characters:
  a crowd of characters on one atlas page is a single draw call. `End` uploads the frame's vertices
  and indices once, into dynamic buffers that are appended to (`NoOverwrite`) and only discarded
  when full, then issues the draws in the core's order. Draw order, clipping and transparency are
  exactly the core's.
- **Small characters are moved on the CPU, large ones on the GPU.** For a character of up to
  `CpuTransformLimit` vertices (256 by default), `Draw(character, world)` moves the copied
  vertices on the CPU (a translation is three additions per vertex), so characters at different
  places share one draw call. A larger character keeps its block copy and the GPU applies `world`:
  transforming a thousand vertices costs more than the draw call it would save.
- **16-bit indices.** Each draw indexes at most 65,536 vertices from its base vertex, which every
  FNA profile supports; a longer run starts a new draw. A single batch larger than that uses 32-bit
  indices, which needs `GraphicsProfile.HiDef`.
- **Two-color tint and alpha in the shader.** `RigbySkeleton.fx` maps the texture's white to the
  light color and black to the dark color, reads pages with premultiplied or straight alpha (the
  atlas's `pma` flag) and writes premultiplied color, so the four blend modes (normal, additive,
  multiply, screen) use one set of blend states for every page.
- **Straight pages are premultiplied when loaded.** FNA's image loader clears the color of fully
  transparent pixels, which undoes the editor's *Bleed* option, so filtering straight color darkens
  the edges of every image. `RigbySkeleton.Load` premultiplies straight pages once and draws them as
  premultiplied, which filters edges correctly. Textures you load yourself are drawn as the atlas's
  `pma` flag says.
- **Recommended export: premultiplied alpha.** For FNA, pack the atlas with *Premultiplied alpha*
  turned on (it writes `pma: true`). Pages then load as they are, with no conversion, and their
  edges are right whatever the loader does to transparent pixels.
- **Reusable buffers.** The renderer is designed to avoid allocations after its buffers
  have reached the necessary capacity. The synthetic steady-state tests verify zero allocations
  for update and batching across 100 characters and for a composed scene without parallax.
  Animation events, buffer growth and the core's scene evaluation may allocate. In particular,
  the current cinematic scene's parallax path allocates 264 managed bytes per measured frame.
  See [Performance and validation](PERFORMANCE.md) for the actual measurements.
- **States.** Each flush sets the rasterizer (no culling, so mirrored characters show), depth
  (off), blend, sampler, vertex and index buffers it uses, and does not restore the previous ones.

The renderer leaves the render target and viewport alone, so it draws into whatever is bound.

## Shader

`Rigby2D.FNA/Shaders/RigbySkeleton.fx` is compiled to `RigbySkeleton.fxb` (fx_2_0, the effect
format FNA reads on every driver) and embedded in the library. The `.fxb` is checked in; after
changing the shader, rebuild it with the Windows SDK's `fxc` (on Linux and macOS, under Wine):

```sh
pwsh runtimes/fna/Rigby2D.FNA/Shaders/build.ps1
```

## Demos

The [complete demo guide](Rigby2D.FNA.Demo/README.md) includes setup, keyboard controls,
backend selection, screenshot commands, troubleshooting and performance measurement.

```sh
dotnet build runtimes/fna/Rigby2D.FNA.Demo -c Release -p:FnaLibsPath=/path/to/fnalibs/x64
dotnet runtimes/fna/Rigby2D.FNA.Demo/bin/Release/net8.0/Rigby2D.FNA.Demo.dll [skeleton atlas]
```

Without arguments it plays Rigbytron. Space switches animations, Up and Down change how many
characters are on screen (up to 2,000), and the title bar shows frames per second, draw calls,
vertices and the CPU time of the update and of the draw. `--screenshot file.png`, `--bench
seconds`, `--count n` and `--animation name` are for tests and measurements. `--driver D3D11`
(or `Vulkan`, `OpenGL`) picks the graphics driver, like setting `FNA3D_FORCE_DRIVER` before FNA
starts, which is also how a game chooses one.

For the interactive examples, run from the repository after building:

```sh
dotnet runtimes/fna/Rigby2D.FNA.Demo/bin/Release/net8.0/Rigby2D.FNA.Demo.dll --demo action
dotnet runtimes/fna/Rigby2D.FNA.Demo/bin/Release/net8.0/Rigby2D.FNA.Demo.dll --demo gallery
dotnet runtimes/fna/Rigby2D.FNA.Demo/bin/Release/net8.0/Rigby2D.FNA.Demo.dll --demo scene
```

- **Action:** move Rigbytron with Left/Right, Space starts the slash and queues the return to hold,
  F mirrors, P pauses, R resets.
- **Gallery:** 1-3 or Tab selects Rigbytron, NILA or Mammoth; Space changes the selected animation,
  F mirrors, P pauses, R resets.
- **Scene:** plays the original Godot demo's exported cinematic scene, including the moving camera
  and parallax. Space restarts the shot; P pauses. Escape exits every demo.

All three examples accept `--driver`, `--size`, `--frames` and `--screenshot`. A screenshot
run uses deterministic 1/60-second simulation steps. In scene mode, `--bench 5` measures average
CPU microseconds and managed bytes per frame for the core, mesh building and renderer submission
separately after 180 warm-up frames. GPU execution time is not measured.

The examples reference existing exports under `branding/` and `runtimes/godot/demo/scene/`;
they do not duplicate or relicense the artwork. NILA / Rigbytron and Mammoth are Rigby2D demo
content; see the [demo content license](../../branding/DEMO-LICENSE.md) and
[TRADEMARKS.md](../../TRADEMARKS.md).

## Tests

```sh
dotnet run -c Release --project runtimes/fna/Rigby2D.FNA.Tests
```

They need no graphics device: a synthetic rig is built by the core and fed to the batcher, which
must keep every vertex unchanged, draw exactly the core's triangles in the core's order however
the draws are merged, split at the 16-bit limit, switch to 32-bit indices for a larger batch, map
the atlas's filter, repeat and `pma` settings, refuse meshes whose arrays or indices do not match
their vertex count, end a frame whose draw throws, refuse to draw after `Dispose`, and allocate
nothing in a steady frame. Scene tests also check multi-atlas page mapping, tint, exact
vertex words and triangle order, lifecycle and steady-state allocations without parallax.

## Notes

- Requires FNA 26.12 or newer. Tested on Windows with Direct3D 11 and Vulkan (same pixels on both);
  not yet on Linux, macOS, Metal or OpenGL. The cross-driver capture comparison covers
  sampled frames, not every possible asset or graphics path.
- The library targets `netstandard2.0`; the demo and tests target .NET 8.
- Mipmaps are not generated: pages with a mipmap filter are sampled at full size, nearest for
  `MipMapNearest*` and linear otherwise. Minification and magnification filters are applied
  separately (`filter: Linear, Nearest` shrinks smoothly and enlarges crisply).
- Scene geometry and renderer buffers are reused after warm-up; the core's scene evaluation may
  allocate independently (the current parallax path does so). Use the scene benchmark to measure
  the core separately.
- A cold-start D3D11 issue with externally supplied straight-alpha textures is under review.
  Premultiplied atlas exports are the recommended path.
- Source code: [MIT](../../LICENSE-MIT) or [Apache-2.0](../../LICENSE-APACHE).
  Demo artwork has separate terms; see [DEMO-LICENSE.md](../../branding/DEMO-LICENSE.md)
  and [TRADEMARKS.md](../../TRADEMARKS.md).

Before contributing, see [CONTRIBUTING.md](../../CONTRIBUTING.md) and run the applicable
runtime and repository checks. The measured results describe this development snapshot,
not an upstream release or a completed cross-platform certification.


## Optional setup snapshots and exact Bezier sharing

For stable loaded assets:

```csharp
skeleton.CompileBoneAnimations(true); // optional exact Bezier sharing
skeleton.CompileSetupPose();          // optional shared reset snapshot
var character = new RigbyCharacter(skeleton);
```

```vbnet
skeleton.CompileBoneAnimations(True)
skeleton.CompileSetupPose()
Dim character As New RigbyCharacter(skeleton)
```

Neither option is automatic. New characters inherit asset defaults; existing
characters retain their plan references. Use ClearCompiledBoneAnimations()
and ClearCompiledSetupPose() for future characters, and
character.Pose.SetCompiledBones(null) / SetCompiledSetup(null) (Nothing in
VB.NET) to detach existing ones. Recapture after edits, outside updates.
See the [core capture contract](../csharp/README.md#optional-setup-snapshots-and-exact-bezier-sharing).
Bezier sharing trades loading cost and memory for CPU time; profile each
asset. The scene adapter does not implicitly opt in.

Straight-alpha pages: the embedded effect forwards the alpha-mode value
from the vertex stage to the pixel stage, including the first draw. Cold
checks on Windows D3D11 and Vulkan cover externally supplied straight and
premultiplied textures; additive blend semantics are unchanged.
