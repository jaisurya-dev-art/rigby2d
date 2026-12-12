# Rigby2D FNA demos

The examples use the public FNA runtime API in a real game loop. They demonstrate loading,
playback, animation events, mixing, world transforms, batching and exported scene playback.
No Unity installation, additional content pipeline or editor connection is required.

See the [runtime integration guide](../README.md) for C# and VB.NET usage and
[Performance and validation](../PERFORMANCE.md) for measured costs and test coverage.

## Choose a demo

| Mode | Purpose | Source |
| --- | --- | --- |
| Viewer (default) | Play an arbitrary export, share an atlas across independent characters, increase instance count and measure CPU costs. | [DemoGame.cs](DemoGame.cs) |
| Action | Interactive Rigbytron slash, animation events, queued return to hold, mixing, mirroring and world-space movement. | [ShowcaseGame.cs](ShowcaseGame.cs) |
| Gallery | Rigbytron, NILA and Mammoth, independent atlases and playback states, selectable clips and crossfades. | [ShowcaseGame.cs](ShowcaseGame.cs) |
| Cinematic Scene | Play an exported multi-actor scene with camera animation, parallax, stage draw order and actor timelines. | [SceneDemoGame.cs](SceneDemoGame.cs) |

All four modes share one executable. Action and Gallery are illustrative examples, not separate
games. Cinematic Scene loads the same export as the Godot demo; it does not recreate its
timeline in FNA.

## Build and run

Run these commands from the Rigby2D repository root. Requirements:

- .NET 8 SDK or newer, with the .NET 8 runtime for the demo.
- FNA 26.12 or newer, checked out recursively with its submodules.
- Matching x64 native FNA libraries (fnalibs) for the operating system.
- A working graphics device. Direct3D 11 and Vulkan were tested on Windows.

Clone FNA into its ignored default location, or use an existing checkout:

```sh
git clone --recursive --branch 26.12 https://github.com/FNA-XNA/FNA runtimes/fna/FNA
dotnet build runtimes/fna/Rigby2D.FNA.Demo -c Release -p:FnaLibsPath=/path/to/fnalibs/x64
```

With a separate FNA checkout, a PowerShell example is:

```powershell
dotnet build runtimes/fna/Rigby2D.FNA.Demo -c Release "-p:FnaPath=C:/dev/FNA" "-p:FnaLibsPath=C:/dev/fnalibs/x64"
```

Replace the example paths with your own. The project copies the native libraries from
FnaLibsPath next to the executable; this does not install graphics drivers.

```powershell
$demo = "runtimes/fna/Rigby2D.FNA.Demo/bin/Release/net8.0/Rigby2D.FNA.Demo.dll"
dotnet $demo
dotnet $demo --demo action
dotnet $demo --demo gallery
dotnet $demo --demo scene
```

Keep the original demo export folders available. The new examples locate them relative to
the executable or repository (the original viewer searches from the executable).
To view your own character, pass its skeleton and atlas:

```powershell
dotnet $demo "Content/hero.skel" "Content/hero.atlas" --animation walk
```

The example paths and clip name must exist in the export. If the atlas argument is omitted,
the viewer looks for the same base name with the extension .atlas.

## Graphics backend

The demos are backend-independent. By default they let FNA choose its graphics driver
(or respect the environment's FNA3D_FORCE_DRIVER setting). For repeatable tests, explicitly
select a driver:

```powershell
dotnet $demo --demo scene --driver D3D11
dotnet $demo --demo scene --driver Vulkan
```

Direct3D 11 is the recommended reference backend for the current Windows demo tests.
Vulkan remains an equally valid option for running and comparing the examples. The
sampled captures were identical on both backends, and D3D11 had lower CPU costs in
the recorded scene benchmark. That is a local result, not a universal driver ranking.
Do not force D3D11 in the library or in cross-platform applications. Linux, macOS,
OpenGL and Metal remain unverified in this demo campaign.

## 01 - Interactive Action

Rigbytron starts in the looping hold animation. Space switches to the one-shot release
animation with a short mix. A queued hold returns the character to idle after release
completes. The keyed slash event appears in the console and on the display. Moving or
mirroring changes the external transform, not the animation data.

| Key | Action |
| --- | --- |
| Left / Right | Move and face the selected direction |
| Space | Slash, then return to hold |
| F | Mirror |
| P | Pause / resume |
| R | Reset playback, position and event counters |
| Escape | Exit |

This example illustrates how games can use animation events for gameplay or effects without
embedding game-specific logic in the animation runtime. Movement is a demo transform,
not a walk cycle or a physics controller.

## 02 - Animation Gallery

Rigbytron, NILA and Mammoth each have their own atlas, pose and animation clock.
Select a character and cycle its clips to see different skeleton sizes, weighted meshes
and crossfades. Framing is sampled at load time and remains stable during playback.

| Key | Action |
| --- | --- |
| 1 / 2 / 3 or Tab | Select a character |
| Space | Play the selected character's next animation |
| F | Mirror the selected character |
| P | Pause / resume all characters |
| R | Reset playback |
| Escape | Exit |

All characters are submitted in one renderer Begin/End block. The displayed draw count
is the runtime count, excluding the additional SpriteBatch work for the interface.

## 03 - Cinematic Scene

The example opens [scene.scene.json](../../godot/demo/scene/scene.scene.json) from the
existing Godot demo. Its nine-second meet shot contains stage layers, NILA and Rigbytron,
actor clip timing, blend intervals, placement and depth settings.

RigbyScene delegates playback to the shared C# ScenePlayer, builds the ordered geometry
with MeshBuilder and maps each source's atlas pages into a combined table. DrawScene
submits the result to the FNA batcher. The demo follows the stage's camera bone using
1920 x 1.2 world units and a 16:9 frame. Draw does not evaluate the animation a second time.

| Key | Action |
| --- | --- |
| Space | Restart the current shot |
| P | Pause / resume |
| Escape | Exit |

The core provides the authored animation, parallax and depth behavior; the application
chooses the projection. This is not a general-purpose 3D scene graph, and clipping does
not cross the stage runs split by actor boundaries.

## Viewer and stress test

Space changes the animation. Up / Down changes the number of characters (1, 10, 100,
250, 500, 1000 or 2000). The title reports FPS, draw calls, vertices, update and draw time.
Instances share skeleton data and textures but have independent poses and animation clocks.
This is a useful batching workload, not a universal capacity guarantee.

```powershell
dotnet $demo --count 100 --animation hold --bench 5 --driver D3D11
dotnet $demo --count 1000 --animation hold --bench 5 --driver Vulkan
```

## Command-line reference

| Option | Default | Scope / meaning |
| --- | --- | --- |
| `--demo action\|gallery\|scene` | Viewer | Select an interactive example |
| `--animation <name>` | First clip | Viewer: starting animation |
| `--count <n>` | 1 | Viewer: instance count |
| `--cpu-transform-limit <n>` | 256 | Viewer: CPU/GPU transform threshold |
| `--size <w>x<h>` | 1280x720 | All: output/window dimensions; minimum 320x180 |
| `--driver <name>` | FNA's choice | All: graphics driver override |
| `--screenshot <file>` | Off | All: capture a PNG and exit |
| `--frames <n>` | 60 | All: frame count before a screenshot |
| `--bench <seconds>` | Off | Viewer or Scene: timed benchmark |

Use positive finite benchmark durations. Do not combine a scene benchmark with a
screenshot. Use the viewer for a custom skeleton or instance count.

## Deterministic screenshots

Screenshot mode advances simulation in fixed 1/60-second steps. Action automatically
triggers the slash; Gallery switches clips on predetermined frames. The program captures
the requested frame and exits.

```powershell
dotnet $demo --demo action --driver D3D11 --frames 45 --screenshot artifacts/action-d3d11.png
dotnet $demo --demo gallery --driver D3D11 --frames 60 --screenshot artifacts/gallery-d3d11.png
dotnet $demo --demo scene --driver D3D11 --frames 180 --screenshot artifacts/scene-d3d11.png
dotnet $demo --demo scene --driver Vulkan --frames 180 --screenshot artifacts/scene-vulkan.png
Get-FileHash artifacts/scene-d3d11.png, artifacts/scene-vulkan.png
dotnet $demo --demo action --driver D3D11 --frames 240 --screenshot artifacts/action-return.png
```

At 240 frames Action should have completed the one-shot animation and returned to hold.
The sampled PNGs matched across D3D11 and Vulkan on the tested machine. Other drivers
may require a pixel comparison with a suitable tolerance. Do not commit generated
captures or build artifacts by default.

## Profile the cinematic scene

```powershell
dotnet $demo --demo scene --driver D3D11 --bench 5
dotnet $demo --demo scene --driver Vulkan --bench 5
```

The benchmark uses a fixed simulation step, warms up for 180 frames, restarts the shot,
and reports average CPU time and managed bytes per frame for the core, mesh building
and renderer submission separately. It also reports the draw-call range and maximum
vertex count. These figures are not GPU execution time or the frame rate of a complete
game. See [Performance and validation](../PERFORMANCE.md).

## Troubleshooting

| Symptom | Check |
| --- | --- |
| FNA project not found | Clone FNA recursively or supply the correct FnaPath. |
| Native-library loading error | Check the architecture and version of fnalibs and use FnaLibsPath. |
| Demo export not found | Run with the original repository demo folders intact. |
| Missing texture / empty attachment | Keep the atlas and all referenced images together; check export names. |
| Dark or incorrect transparent edges | Prefer atlas exports with premultiplied alpha; see the runtime guide. |
| Unsupported 32-bit index draw | Use HiDef for meshes with a batch exceeding the 16-bit vertex limit. |
| Unexpected timing result | Use Release, the same driver, window size, export and clip; repeat without other workloads. |

## Content and license

The source code is licensed under MIT OR Apache-2.0. The sample characters, rigs, images and
cinematic stage have their own [demo content license](../../../branding/DEMO-LICENSE.md).
See also [TRADEMARKS.md](../../../TRADEMARKS.md).

The examples reference existing exports under branding/ and runtimes/godot/demo/scene/.
They do not grant any additional right to redistribute that artwork or use it in a shipped
product. NILA / Rigbytron (c) Rigby2D, from the Rigby2D demo projects.


## Validation on Windows

Action, gallery and cinematic scene examples ran on an RTX 2060 with D3D11
and SDL_GPU Vulkan. Deterministic screenshots at 45, 60 and 180 frames
matched across both drivers (640x360). The cinematic scene also completed
720 frames at 1280x720, including looping, with matching captures. A separate
scripted test harness exercised the actual update handlers (selection, clip
switch, attack/queued return and event, mirroring, movement, pause/resume,
reset/restart) and real backbuffer changes 640x360 -> 800x600 -> 1280x720
on each driver. This is a scripted handler test, not a physical keyboard
or manual window-drag test. No other OS or graphics backend is implied.
