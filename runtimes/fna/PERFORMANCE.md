# Performance and validation

This document describes the FNA runtime's performance model, measured results and ways
to reproduce them. It describes a development snapshot, not a production performance
guarantee.

## Architecture

FNA shares the same C# animation core as Unity. It does not duplicate the animation
solver, constraint system, skin evaluator or clipping algorithm.

```text
Skeleton / atlas export         Scene manifest and its assets
         |                                  |
   RigbySkeleton                        RigbyScene
         |                                  |
   RigbyCharacter                       ScenePlayer (core)
   pose + playback                      stage + actor poses
         |                                  |
         +---------> MeshBuilder <----------+
                        |
                 Interleaved geometry
                        |
                   RigbyBatcher
                        |
                  RigbyRenderer
                        |
                FNA / graphics driver
```

Update each dynamic character or scene once per simulation tick. Submitting the geometry
for another pass does not advance animation. Share assets across instances, not mutable poses.

- Shared assets: skeleton data, atlas lookups and textures; independent animation states
  and geometry buffers for characters.
- Interleaved geometry: 28-byte vertices in the format consumed by FNA, avoiding a separate
  conversion pass.
- Ordered batching: merge compatible consecutive draws without changing transparency order.
- Reusable storage: retain geometry, command and dynamic GPU buffers, growing as needed.
- CPU/GPU placement: transform small dynamic characters on the CPU to merge draws; keep
  larger geometry local and use a GPU world transform.
- Static geometry: opt-in Frozen Mesh and static group snapshots can avoid rebuilding and
  transferring unchanged poses, in exchange for memory.
- Compiled bone plans: explicit opt-in immutable snapshots of stable bone timelines, with
  independent pose sampling state. The mutable evaluation path remains the default.

See the [runtime integration guide](README.md) for ownership and invalidation rules.
Choose a technique based on measured workload, not only draw count.

## Exported scene path

RigbyScene.Update advances ScenePlayer and builds geometry once. RigbyScene.Build reuses
a list of scene layers, stage slot scratch storage and one interleaved MeshBuilder.
Consecutive stage slots and actor geometry are appended in authored order. A per-source
offset maps local atlas page numbers into one table of textures, samplers and alpha flags.

The page remap touches batch descriptors, not vertex arrays. DrawScene records the
result through the same batcher as standalone characters. This avoids separate GPU
submissions for every slot and a second evaluation of the scene during Draw.

Scene playback currently uses the core's normal mutable path. Compiled plans and frozen
geometry are not automatically used by every scene. Actor/stage run boundaries delimit
clipping, as in the other C# scene integration.

## Reproduce the measurements

Build and run the [demo project](Rigby2D.FNA.Demo/README.md) in Release mode with
matching FNA native libraries. From the repository root:

```powershell
$demo = "runtimes/fna/Rigby2D.FNA.Demo/bin/Release/net8.0/Rigby2D.FNA.Demo.dll"
dotnet $demo --demo scene --driver D3D11 --size 1280x720 --bench 5
dotnet $demo --demo scene --driver Vulkan --size 1280x720 --bench 5
```

The scene benchmark disables requested VSync, uses a fixed 1/60-second simulation step,
warms up for 180 frames, then restarts the shot and measures for the requested wall-clock
duration. Its phases are:

| Output field | Meaning |
| --- | --- |
| `frames` | Number of measured frames after warm-up |
| `core_us` | Average CPU microseconds for ScenePlayer.Update |
| `mesh_us` | Average CPU microseconds for RigbyScene.Build |
| `submit_us` | Average CPU microseconds for camera matrix, Begin, DrawScene and End |
| `core_B/frame`, `mesh_B/frame`, `submit_B/frame` | Managed bytes allocated on the measuring thread, divided by measured frames |
| `draws` | Minimum and maximum number of runtime draw calls |
| `max_vertices` | Maximum number of vertices reported by the renderer |

CPU submit time includes work done by the graphics API on the calling thread, but not a
direct measurement of GPU execution. Present, window events, clear operations and the
rest of the game loop are not all included in these three timers. Do not convert their
sum into a claimed game FPS. Run several trials, record the device, driver, runtime
version, clip, count and resolution, and compare the same workloads.

For a separate standalone-character workload, use the original viewer:

```powershell
dotnet $demo --count 100 --animation hold --driver D3D11 --bench 5
dotnet $demo --count 1000 --animation hold --driver D3D11 --bench 5
```

The viewer measures update and draw CPU costs and reports wall-clock FPS. Its timings
are not interchangeable with the scene benchmark's narrower phase timers.

## Example scene measurements

Recorded on 12 December 2026 using FNA 26.12, Windows, .NET 8 x64,
NVIDIA GeForce RTX 2060, Release build and the default 1280x720 viewport.
The official nine-second meet scene contains two animated actors. The measurements
use the existing optimized core baseline, with the new FNA scene adapter.

| Metric | Direct3D 11 | Vulkan |
| --- | ---: | ---: |
| Measured frames | 20,394 | 7,470 |
| Core update (microseconds/frame) | 20.244 | 29.232 |
| Mesh build (microseconds/frame) | 34.435 | 45.321 |
| CPU renderer submission (microseconds/frame) | 32.231 | 65.809 |
| Sum of timed CPU phases (milliseconds/frame) | 0.086910 | 0.140362 |
| Core managed bytes/frame | 264.000 | 264.000 |
| Mesh managed bytes/frame | 0.059 | 0.161 |
| Submit managed bytes/frame | 0.000 | 0.000 |
| Runtime draw calls | 3-4 | 3-4 |
| Maximum vertices | 1,058 | 1,058 |

These are single example runs, not an exhaustive driver comparison. D3D11 is the
reference backend for Windows demo reproduction; the runtime does not force it.
Small fractional allocation averages represent allocation totals divided by the number
of frames. They are not evidence that the scene mesh path is universally allocation-free.
The current core parallax path allocates managed memory independently of the FNA
renderer. Reducing that cost is a candidate core improvement, not a change included
in the FNA scene adapter.

## CPU correctness and allocation tests

```sh
dotnet run -c Release --project runtimes/fna/Rigby2D.FNA.Tests
```

If using a non-default FNA checkout, pass the same -p:FnaPath=/path/to/FNA property.
The executable test suite needs no graphics device. It checks vertex layout, copy and
transform correctness, blend states, batching order, index limits, atlas samplers,
error handling and renderer lifecycle. It also tests static snapshots, compiled
animation integration and scene atlas mapping against independent mesh runs.

The development snapshot passed **141,100 counted checks**, including these steady-state
allocation cases:

| Test workload | Managed bytes allocated in measured loop |
| --- | ---: |
| 100 characters x 1,000 frames, update and batch | 0 |
| Synthetic composed scene x 1,000 frames, update, mesh and batch, without parallax | 0 |

These are synthetic steady-state tests after warm-up. They do not measure texture
loading, initial buffer growth, gameplay, scene parallax, user interface allocations
or event-heavy playback. The full suite contains many individual geometry assertions,
not 141,100 separate test cases.

The C# core also has its own golden and compiled-animation tests:

```sh
dotnet run -c Release --project runtimes/csharp/Rigby2D.Core.Tests
```

Run the repository's required contribution checks as described in
[CONTRIBUTING.md](../../CONTRIBUTING.md) before submitting a pull request.

## Graphics smoke tests

The three interactive examples were captured with fixed simulation steps on Windows
Direct3D 11 and Vulkan. Each pair of PNG files had the same SHA-256 hash on the tested
machine. The sampled runtime counts were:

| Demo and frame | Runtime draws | Vertices | Observation |
| --- | ---: | ---: | --- |
| Action, 45 | 2 | 36 | Release clip; slash event |
| Gallery, 60 | 3 | 1,884 | Rigbytron hold, NILA wave, Mammoth trumpet |
| Scene, 180 | 3 | 1,050 | Three seconds into meet |
| Original viewer, 10 characters (D3D11) | 1 | 320 | Shared atlas batching |

Action also returned to hold after release in the 240-frame D3D11 capture.
Use the [demo capture commands](Rigby2D.FNA.Demo/README.md#deterministic-screenshots)
to reproduce the samples. Matching PNG hashes are a cross-driver smoke test for those
particular captures, not a reference-image comparison against the editor or proof of
all graphics paths.

## Remaining validation

- Interactive visual inspection, input controls, resizing and extended playback.
- Re-run the suite after integrating the contribution with the current upstream core.
- Additional graphics profiles, devices, drivers and operating systems; Linux, macOS,
  OpenGL and Metal have not been verified by this demo campaign.
- Device-reset recovery for persistent buffers remains application-managed.
- The normal FNA loader premultiplies straight atlas pages. A cold-start D3D11 case with
  externally supplied straight-alpha textures has been identified separately; use
  premultiplied atlas pages for the recommended path until that issue has been reviewed.
- Scene parallax allocation reduction and other core-level changes require separate
  correctness and performance review. No automatic optimization or approximate solver
  is introduced by this scene adapter.

Update this document with actual results when any of those gates are completed.
