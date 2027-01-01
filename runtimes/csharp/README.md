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

The same project compares `SetWorlds` with an immediate recomputation and the interleaved
`MeshBuilder` output with the separate arrays. Runtimes CI runs it; locally, with the .NET 8 SDK or later:

```bash
dotnet run -c Release --project runtimes/csharp/Rigby2D.Core.Tests
```

## Engine layers

Rendering lives in a layer per engine on top of this library. The FNA layer
(`runtimes/fna`) is being built now, with MonoGame to follow from the same sources.
