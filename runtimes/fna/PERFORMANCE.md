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

Scene playback uses the shared core. Actor and stage run boundaries delimit clipping.

## Reproduce the measurements

Build and run the [demo project](Rigby2D.FNA.Demo/README.md) in Release mode with
matching FNA native libraries. From the repository root:

```powershell
$demo = "runtimes/fna/artifacts/bin/Rigby2D.FNA.Demo/release/Rigby2D.FNA.Demo.dll"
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

## CPU correctness and allocation tests

```sh
dotnet run -c Release --project runtimes/fna/Rigby2D.FNA.Tests --artifacts-path runtimes/fna/artifacts
```

If using a non-default FNA checkout, pass the same -p:FnaPath=/path/to/FNA property.
The executable test suite needs no graphics device. It checks vertex layout, copy and
transform correctness, blend states, batching order, index limits, atlas samplers,
error handling, renderer lifecycle, Frozen snapshots and scene atlas mapping.

The standalone build passed **121,831 assertions**, including these steady-state
allocation cases:

| Test workload | Managed bytes allocated in measured loop |
| --- | ---: |
| 100 characters x 1,000 frames, update and batch | 0 |
| Synthetic composed scene x 1,000 frames, update, mesh and batch, without parallax | 0 |

These are synthetic steady-state tests after warm-up. They do not measure texture
loading, initial buffer growth, gameplay, scene parallax, user interface allocations
or event-heavy playback.

Run the repository checks in [CONTRIBUTING.md](../../CONTRIBUTING.md) before submitting a pull request.

## Graphics smoke test

The Windows x64 Release demo captured the `meet` scene at frame 180 (`640x360`) on an
NVIDIA GeForce RTX 2060 with FNA 26.12. Two Direct3D 11 launches and one Vulkan launch produced
the same PNG SHA-256 (`028ca709205eadb2619583b979aa169cb703fea9d4f0d30d69e15f51e876e9f8`) and
reported three draws and 1,050 vertices at the captured frame. The
[demo capture commands](Rigby2D.FNA.Demo/README.md#deterministic-screenshots) reproduce the
scene capture with `--size 640x360`. This covers one scene and frame on one device.
