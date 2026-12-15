# Rigby2D for MonoGame

A MonoGame renderer for Rigby2D skeletons and scenes, using the same C# core and
renderer sources as [FNA](../fna). There is no copied animation engine or
separate batching implementation. Both backends use effects compiled with MonoGame **3.8.6.1**.

| Backend | Target | Tested locally |
| --- | --- | --- |
| DesktopGL (default) | `net8.0` | Windows and Ubuntu under WSLg |
| WindowsDX | `net8.0-windows` | Windows |

See [validation results and limits](VALIDATION.md) for Reach and HiDef coverage.
The stage demo selects HiDef because its 8192 x 4096 atlas exceeds the
WindowsDX Reach texture limit. Smaller assets can use Reach.

## Install

Reference `Rigby2D.MonoGame/Rigby2D.MonoGame.csproj` and use the matching
MonoGame framework package in the game. The default is DesktopGL.

```sh
dotnet build runtimes/monogame/Rigby2D.MonoGame -c Release
dotnet run -c Release --project runtimes/monogame/Rigby2D.MonoGame.Tests
dotnet run -c Release --project runtimes/monogame/Rigby2D.MonoGame.Demo -- --demo gallery
```

For WindowsDX, pass `-p:MonoGameBackend=WindowsDX` to restore
and build on Windows. Do not mix DesktopGL, WindowsDX and FNA in the same game
project. The effect format is selected from MonoGame's public GraphicsBackend
API at runtime, not from the OS. Both MGFX effects are embedded; no content
pipeline is required by the game.

Local pack targets are `Rigby2D.MonoGame.DesktopGL` and
`Rigby2D.MonoGame.WindowsDX`, both exposing `Rigby2D.MonoGame.dll`.
Choose only one. Each package depends on Rigby2D.Core and the corresponding
MonoGame framework in the range `[3.8.5.1, 3.9)`. The shipped effects loaded
and rendered on 3.8.5.1 and 3.8.6.1. MonoGame 3.8.4.1 rejected their MGFX
header on both backends. See [validation](VALIDATION.md) for tested versions.

On .NET SDK 8.0.428, `dotnet run` can build WindowsDX and then look for the
executable under `net8.0`. Specify the Windows target explicitly for tests,
demos and GPU smoke runs:

```sh
dotnet run -c Release --project runtimes/monogame/Rigby2D.MonoGame.Tests -p:MonoGameBackend=WindowsDX -f net8.0-windows
```

## Use

```csharp
using Rigby2D.MonoGame;

// Once on the graphics thread:
var asset = RigbySkeleton.Load(GraphicsDevice, "hero.skel", "hero.atlas");
var character = new RigbyCharacter(asset);
var renderer = new RigbyRenderer(GraphicsDevice);
character.State.SetAnimation(asset.Data, 0, "walk", true, 0.2);

// In Update:
character.Update(gameTime.ElapsedGameTime.TotalSeconds);

// In Draw:
renderer.Begin(viewProjection);
renderer.Draw(character, world);
renderer.End();

// At shutdown, dispose the renderer and asset after their last draw.
```

The same integration in VB.NET:

```vbnet
Imports Rigby2D.MonoGame

Dim asset = RigbySkeleton.Load(GraphicsDevice, "hero.skel", "hero.atlas")
Dim character As New RigbyCharacter(asset)
Dim renderer As New RigbyRenderer(GraphicsDevice)
character.State.SetAnimation(asset.Data, 0, "walk", True, 0.2)

' Update:
character.Update(gameTime.ElapsedGameTime.TotalSeconds)
' Draw:
renderer.Begin(viewProjection)
renderer.Draw(character, world)
renderer.End()
```

World and view-projection matrices are supplied by the game, including
perspective for 2.5D. See the [FNA guide](../fna/README.md) for shared animation,
scene, frozen mesh/group and batching APIs. Keep every atlas
alive until its recorded draws and resident snapshots are finished.

### Streams

`RigbySkeleton.Load(device, skeletonStream, atlasStream, openPage)` accepts
JSON or binary skeletons and an atlas. It reads both streams at their current
position and leaves them open. The callback opens one image stream for each
atlas page; the loader closes those image streams. Non-seekable pages are
buffered temporarily. Loading is synchronous and must run on the graphics
thread. Textures loaded by the runtime are owned by the skeleton; injected
textures can be borrowed with `ownsPages: false`.

### Reach, HiDef and performance

The renderer avoids relative index 0xFFFF and normally uses 16-bit commands.
HiDef can submit a wide command using 32-bit indices. Reach remaps complete
triangles into 16-bit commands, preserving material and triangle order.
Static meshes and baked groups are converted once at upload; dynamic wide
meshes need conversion each flush. Large dense meshes benefit from HiDef or
resident geometry when appropriate. Keep `CpuTransformLimit` configurable.

The local 100-character benchmark measured zero steady-state managed
bytes per frame on the submitting thread for the batched and frozen group
cases on both Windows backends. This excludes GPU completion and does not
predict allocations in other scenes or versions.

### Device lifetime

Dispose and rebuild renderers, texture assets and resident buffers when a
device is replaced. Keep CPU snapshots if the game needs to re-upload them.
Use `RigbyRenderer.BlendStateFor(device, mode)` and
`asset.GetSamplerState(device, page)` when binding runtime states directly.
The returned states are borrowed and must not be disposed or mutated.
The public sampler array contains shared material descriptors or caller
overrides; do not bind its shared custom descriptors directly on MonoGame.
Caller-provided overrides remain caller-owned and must suit the current device.

### Debug drawing

`RigbyDebugRenderer` draws evaluated bones, links and optional local axes.
Draw it outside Begin/End or after Flush. Like the regular renderer it changes
graphics states; set the required state for the next pass. Dispose it separately.

## Effects and tests

The HLSL source is shared under `../fna/Rigby2D.FNA/Shaders`.
From Windows, run `Shaders/build.ps1 -Mgfxc <path-to-mgfxc.dll>` in the
library folder, using the exact 3.8.6.1 compiler. To install a local copy from the library directory:

```powershell
dotnet tool install dotnet-mgfxc --tool-path .mgfxc --version 3.8.6.1
$compiler = (Get-ChildItem .mgfxc -Force -Recurse -Filter mgfxc.dll).FullName
./Shaders/build.ps1 -Mgfxc $compiler
```

Both output files are checked in. A compiler upgrade must regenerate the effects and repeat the GPU
tests. The FNA shader still compiles separately with FXC.

The CPU suite runs without a graphics device. The GPU smoke test requires a
real graphics context. See [Validation](VALIDATION.md) for what has actually
been tested and remaining gates. Official demo art is governed by
`branding/DEMO-LICENSE.md`; do not include it in runtime packages.
