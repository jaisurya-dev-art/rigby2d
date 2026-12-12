# Rigby2D.Core for .NET

The Rigby2D runtime core as a plain .NET library: load skeleton exports (`.json` or `.skel` with
their `.atlas`) and scenes, play them like the Rigby2D editor does, frame by frame, and build the
vertex data to draw. It has no engine dependencies, so it is the base for FNA, MonoGame and any
other .NET engine, from C# or VB.NET.

- **Target**: `netstandard2.0`, so it runs on .NET Framework 4.6.1 to 4.8, Mono, and .NET 6 and
  later.
- **Dependencies**: none.
- **Features**: everything the Unity package plays. That covers meshes and weights, IK, transform,
  path, physics and slider constraints, skins, sequences, clipping, events, crossfades, layered
  tracks, scenes and state machines.

## One copy of the code

`Rigby2D.Core.csproj` compiles the sources of the Unity package
(`runtimes/unity/com.rigby2d.unity/Runtime/Core`), so the Unity runtime and this library are the
same code. The golden tests check that code against the JavaScript runtime (see
[runtimes/README.md](../README.md)):

```bash
node runtimes/unity/com.rigby2d.unity/Tests~/run.mjs
```

The sources use no API newer than `netstandard2.0`. Keep it that way when changing them, because
CI builds this project and fails on anything missing.

## Building

Needs the [.NET SDK](https://dotnet.microsoft.com/download) 6 or later.

```bash
dotnet build runtimes/csharp/Rigby2D.Core -c Release
dotnet pack runtimes/csharp/Rigby2D.Core -c Release -o dist   # the NuGet package
```

## Mutable-data regression tests

The runtime reads current attachment lists and keyframe times, and refreshes descendant intervals
when parent indices change between pose operations. No invalidation call is required for these edits.
Parent-before-child ordering and the number of bones and slots of an existing pose must remain valid.

The public `AttachmentWorld(slot, offset)` API still takes a Transform2. Region drawing
automatically reuses the attachment's cached local offset matrix internally, checking all seven
offset fields before reuse. No extra call or invalidation is required. In C#, an untyped
`default` retains its original zero-initialized Transform2 meaning; use Transform2.Identity
when an identity offset is intended.

Run the focused regression tests with the .NET 8 SDK or later:

```bash
dotnet run -c Release --project runtimes/csharp/Rigby2D.Core.Tests
```

## Optional compiled bone animations

Normal evaluation remains the default. It reads the public, mutable timeline lists, which
is useful for editors and callers that create or edit animation keys at runtime.

For loaded assets whose bone timelines remain unchanged during playback, capture a plan
once and share it across independent poses:

```csharp
var data = Skeletons.Load(File.ReadAllBytes("hero.skel"));
var plan = new CompiledBoneAnimations(data);
var a = new SkeletonPose(data);
var b = new SkeletonPose(data);
a.SetCompiledBones(plan);
b.SetCompiledBones(plan);
// Evaluate animations, tracks and constraints as usual.
```

The plan captures numeric bone channels and discrete inheritance keys, including their
order, values and curve points. It prepares the active channels and interpolation operands
and shares identical key-time sequences where profitable. Evaluation still uses the
reference double-precision interpolation and curves at arbitrary times, not sampled
frames or approximated curves. Each pose owns its search cursors and scratch windows;
independent poses can share the immutable plan. No additional cursor buffers are allocated
for a pose that never attaches a plan.

Setup transforms, slots, skins, deform, events, duration and other constraint timelines
remain live. Editing a captured bone timeline requires explicitly creating a replacement
plan and attaching it to each affected pose. Newly added animation objects use the
mutable evaluator until captured. A plan must belong to the same SkeletonData object as
the pose. Call `SetCompiledBones(null)` to return to live evaluation. Capture and change
plans between pose operations, not while mutating source data concurrently. Malformed
keys can be rejected during capture rather than when first sampled.

Compilation costs time and memory at load time; the benefit depends on the number and
shape of the active channels. Long synchronized time sequences are a particularly useful
case. Benchmark representative assets before opting in. The file formats, playback API
and editor workflow are unchanged. `NumericPayloadBytes` is an estimate of numeric
payload only, not the retained size of the managed object graph.

The focused differential tests include shared plans, mixing, additive application,
seeks, key edits, recapture, detachment, independent workers and steady-state allocations:

```bash
dotnet run -c Release --project runtimes/csharp/Rigby2D.Core.Tests -- compiled-bones
```

## Engine layers

Rendering lives in a layer per engine on top of this library. The FNA layer
(`runtimes/fna`) is being built now, with MonoGame to follow from the same sources.


## Optional setup snapshots and exact Bezier sharing

For loaded, stable skeleton data, a reset snapshot can be captured independently
of the immutable bone timeline plan:

```csharp
var setup = new CompiledSetupPose(data);
var bones = new CompiledBoneAnimations(data, compileBezier: true);
var pose = new SkeletonPose(data);
pose.SetCompiledSetup(setup);
pose.SetCompiledBones(bones);
```

Both choices are explicit. A setup snapshot contains the setup values copied
by Reset, not an immutable copy of the skeleton. Attach only to poses of the
same valid, stable data, with normally constructed independent pose arrays.
Detach (SetCompiledSetup(null)) and recapture after edits. The existing
single-argument bone-plan constructor does not enable Bezier sharing. The
second argument shares the exact inversion work for matching time grids and X
control points; it never replaces curve math with an approximation.
BezierGroupCount reports the number of captured groups. Enable only where
measured playback gains justify capture time and memory. Each pose has its
own scratch. Capture and attach between updates, never during concurrent
editing. Ordinary mutable editor evaluation stays the default.
