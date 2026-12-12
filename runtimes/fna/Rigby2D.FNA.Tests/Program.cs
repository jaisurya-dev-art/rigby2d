// SPDX-License-Identifier: MIT OR Apache-2.0
// CPU tests of Rigby2D.FNA: everything the renderer decides before it touches the GPU. A small
// synthetic rig (three slots: normal, additive with a dark color, normal) is built by the core and
// fed to the batcher; the tests check that the vertices reach RigbyVertex unchanged, that merged
// draw commands still draw exactly the core's triangles in the core's order, and that a steady frame
// allocates nothing. Exits with 1 on any failure.
//
//   dotnet run -c Release --project runtimes/fna/Rigby2D.FNA.Tests

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using Rigby2D;
using Rigby2D.Fna;

static class Program
{
    static int failures, checks;

    const string RigJson = @"{
  ""skeleton"": { ""spine"": ""4.2.40"" },
  ""bones"": [
    { ""name"": ""root"" },
    { ""name"": ""arm"", ""parent"": ""root"", ""x"": 10, ""y"": 20, ""rotation"": 30, ""length"": 50 }
  ],
  ""slots"": [
    { ""name"": ""back"", ""bone"": ""root"", ""attachment"": ""red"", ""color"": ""ff8040c0"" },
    { ""name"": ""glow"", ""bone"": ""arm"", ""attachment"": ""green"", ""dark"": ""204060"", ""blend"": ""additive"" },
    { ""name"": ""front"", ""bone"": ""arm"", ""attachment"": ""blue"" }
  ],
  ""skins"": [ { ""name"": ""default"", ""attachments"": {
    ""back"": { ""red"": { ""width"": 40, ""height"": 30 } },
    ""glow"": { ""green"": { ""x"": 20, ""width"": 20, ""height"": 20, ""rotation"": 15 } },
    ""front"": { ""blue"": { ""x"": 40, ""width"": 30, ""height"": 10 } }
  } } ],
  ""animations"": { ""swing"": { ""bones"": { ""arm"": { ""rotate"": [ { ""time"": 0, ""value"": 0 }, { ""time"": 1, ""value"": 90 } ] } } } }
}";

    const string RigAtlas = "page.png\nsize: 64, 64\nfilter: Linear, Linear\nred\nbounds: 0, 0, 16, 16\ngreen\nbounds: 16, 0, 16, 16\nblue\nbounds: 32, 0, 16, 16\n";

    static int Main()
    {
        var sw = Stopwatch.StartNew();
        var data = Skeletons.Load(System.Text.Encoding.UTF8.GetBytes(RigJson));
        var atlas = Atlas.Parse(RigAtlas);
        var skeleton = new RigbySkeleton(data, atlas, new[] { FakeTexture() }, false);

        Run("vertex layout", VertexLayout);
        Run("interleaved copy equals the core's separate arrays", () => Copy(skeleton));
        Run("world transform on the CPU", () => Transformed(skeleton));
        Run("large characters keep their vertices, the GPU moves them", () => GpuWorlds(skeleton));
        Run("blend states", BlendStates);
        Run("batches merge across characters, draw order kept", () => Merging(skeleton));
        Run("different pages never merge", () => Pages(data, atlas, skeleton));
        Run("16-bit reach: commands split at 65,536 vertices", () => NarrowLimit(skeleton));
        Run("32-bit indices for a batch over 65,536 vertices", WideBatch);
        Run("atlas samplers and alpha mode", Samplers);
        Run("readable errors", () => Errors(data, atlas, skeleton));
        Run("renderer lifecycle: failed End, Dispose", () => Lifecycle(skeleton));
        Run("no allocations in a steady frame", () => Allocations(skeleton));
        Run("composed scene atlas mapping and steady allocations", () => SceneTests.Run(skeleton, FakeTexture, Check));
        Run("frozen mesh and static group snapshots", () => FrozenMeshTests.Run(skeleton));
        Run("explicit compiled animation asset and character integration", () => CompiledAnimations(skeleton));

        Console.WriteLine(failures == 0
            ? $"PASS: {checks} checks ({sw.ElapsedMilliseconds} ms)"
            : $"FAIL: {failures} of {checks} checks failed");
        return failures == 0 ? 0 : 1;
    }


    // Opt in once on the shared asset, not during every Update. The old
    // character remains mutable; new instances share the captured plan.
    static void CompiledAnimations(RigbySkeleton skeleton)
    {
        using var asset = new RigbySkeleton(skeleton.Data, skeleton.Atlas, skeleton.Pages, false);
        var live = Posed(asset, 0);
        Check(live.Pose.CompiledBones == null && asset.CompiledBones == null, "compiled mode is opt-in");
        var plan = asset.CompileBoneAnimations(true);
        var setup = asset.CompileSetupPose();
        var a = Posed(asset, 0);
        var b = Posed(asset, .35);
        Check(ReferenceEquals(a.Pose.CompiledBones, plan) && ReferenceEquals(b.Pose.CompiledBones, plan), "characters share one captured plan");
        Check(live.Pose.CompiledBones == null, "compilation does not change existing characters");
        Check(ReferenceEquals(a.Pose.CompiledSetup, setup) && ReferenceEquals(b.Pose.CompiledSetup, setup),
            "characters share one setup snapshot");
        Check(live.Pose.CompiledSetup == null, "existing live setup remains live");
        for (int frame = 0; frame < 180; frame++)
        {
            live.Update(1.0 / 60);
            a.Update(1.0 / 60);
            b.Update(1.0 / 60);
            var expected = live.Mesh;
            var actual = a.Mesh;
            Check(expected.VertexCount == actual.VertexCount && expected.IndexCount == actual.IndexCount,
                "same geometry sizes at frame " + frame);
            for (int k = 0; k < expected.VertexCount * MeshBuilder.InterleavedStride; k++)
                Check(expected.Interleaved[k] == actual.Interleaved[k], "compiled vertex word " + k);
            for (int k = 0; k < expected.IndexCount; k++)
                Check(expected.Indices[k] == actual.Indices[k], "compiled index " + k);
            Check(expected.Batches.Count == actual.Batches.Count, "same batch count");
            for (int k = 0; k < expected.Batches.Count; k++)
            {
                var x = expected.Batches[k]; var y = actual.Batches[k];
                Check(x.Source == y.Source && x.Page == y.Page && x.Blend == y.Blend &&
                    x.IndexStart == y.IndexStart && x.IndexCount == y.IndexCount, "same ordered batch " + k);
            }
        }

        var next = asset.CompileBoneAnimations();
        Check(!ReferenceEquals(next, plan) && ReferenceEquals(a.Pose.CompiledBones, plan),
            "recapture replaces only the asset default");
        Check(ReferenceEquals(new RigbyCharacter(asset).Pose.CompiledBones, next),
            "new character receives replacement plan");
        a.Pose.SetCompiledBones(next);
        Check(ReferenceEquals(a.Pose.CompiledBones, next), "explicitly refresh an existing character");
        asset.ClearCompiledBoneAnimations();
        Check(asset.CompiledBones == null && new RigbyCharacter(asset).Pose.CompiledBones == null,
            "clear restores the mutable default");
        Check(ReferenceEquals(a.Pose.CompiledBones, next), "clear does not alter existing poses");
        a.Pose.SetCompiledBones(null);
        Check(a.Pose.CompiledBones == null, "detach restores live evaluation");
        asset.ClearCompiledSetupPose();
        Check(new RigbyCharacter(asset).Pose.CompiledSetup == null, "future character uses live setup");
        Check(ReferenceEquals(a.Pose.CompiledSetup, setup), "existing character retains setup snapshot");
        a.Pose.SetCompiledSetup(null);
        Check(a.Pose.CompiledSetup == null, "explicit setup detach");
    }

    static void Run(string name, Action test)
    {
        int before = failures;
        try { test(); }
        catch (Exception e) { Fail($"{name}: {e.GetType().Name}: {e.Message}"); }
        Console.WriteLine((failures == before ? "  ok    " : "  FAIL  ") + name);
    }

    static void Check(bool condition, string what)
    {
        checks++;
        if (!condition) Fail(what);
    }

    static void Fail(string what)
    {
        failures++;
        if (failures <= 20) Console.WriteLine("        " + what);
    }

    // A Texture2D with no device behind it: the batcher only compares references.
    static Texture2D FakeTexture()
    {
        var texture = (Texture2D)RuntimeHelpers.GetUninitializedObject(typeof(Texture2D));
        GC.SuppressFinalize(texture);
        return texture;
    }

    static RigbyCharacter Posed(RigbySkeleton skeleton, double time)
    {
        var c = new RigbyCharacter(skeleton);
        c.State.SetAnimation(skeleton.Data, 0, "swing", true, 0);
        c.Update(time);
        return c;
    }

    static MeshBuilder Separate(RigbyCharacter c)
    {
        var mesh = new MeshBuilder();
        mesh.Build(c.Pose, c.Skeleton.Lookup, c.Tint);
        return mesh;
    }

    static RigbyBatcher Batch(RigbySkeleton skeleton, params RigbyCharacter[] characters)
    {
        var batcher = new RigbyBatcher();
        foreach (var c in characters)
            batcher.Add(c.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, Matrix.Identity, true);
        return batcher;
    }

    static void VertexLayout()
    {
        Check(Marshal.SizeOf<RigbyVertex>() == 28, "sizeof(RigbyVertex) is 28");
        Check(RigbyVertex.SizeInBytes == MeshBuilder.InterleavedStride * 4, "SizeInBytes matches the core's stride");
        Check(RigbyVertex.Declaration.VertexStride == 28, "declaration stride is 28");
        var e = RigbyVertex.Declaration.GetVertexElements();
        Check(e.Length == 4, "four elements");
        Check(e[0].Offset == 0 && e[0].VertexElementUsage == VertexElementUsage.Position, "position at 0");
        Check(e[1].Offset == 12 && e[1].VertexElementUsage == VertexElementUsage.Color && e[1].UsageIndex == 0, "light color at 12 (COLOR0)");
        Check(e[2].Offset == 16 && e[2].VertexElementUsage == VertexElementUsage.TextureCoordinate, "uv at 16");
        Check(e[3].Offset == 24 && e[3].VertexElementUsage == VertexElementUsage.Color && e[3].UsageIndex == 1, "dark color at 24 (COLOR1)");
        Check(Marshal.OffsetOf<RigbyVertex>(nameof(RigbyVertex.Light)).ToInt32() == 12 && Marshal.OffsetOf<RigbyVertex>(nameof(RigbyVertex.Dark)).ToInt32() == 24, "struct field offsets");
    }

    static void Copy(RigbySkeleton skeleton)
    {
        for (double t = 0; t < 1; t += 0.1)
        {
            var c = Posed(skeleton, t);
            var reference = Separate(c);
            var batcher = Batch(skeleton, c);
            Check(batcher.VertexCount == reference.VertexCount && reference.VertexCount == 12, $"12 vertices at t={t}");
            for (int i = 0; i < reference.VertexCount; i++)
            {
                var v = batcher.Vertices[i];
                Check(v.Position.X == reference.Positions[2 * i] && v.Position.Y == reference.Positions[2 * i + 1] && v.Position.Z == 0, $"position {i} at t={t}");
                Check(v.TextureCoordinate.X == reference.Uvs[2 * i] && v.TextureCoordinate.Y == reference.Uvs[2 * i + 1], $"uv {i} at t={t}");
                Check(SameColor(v.Light, reference.Colors, i) && SameColor(v.Dark, reference.Darks, i), $"colors {i} at t={t}: {v.Light} {v.Dark}");
            }
        }
        // The additive slot's dark color is flagged present (alpha 255); the others are not.
        var b = Batch(skeleton, Posed(skeleton, 0));
        Check(b.Vertices[4].Dark.A == 255 && b.Vertices[4].Dark.R == 0x20 && b.Vertices[0].Dark.A == 0, "dark color flag");
    }

    // The core rounds v * 255 + 0.5 in single precision; allow one step for values that land on .5.
    static bool SameColor(Color c, float[] values, int i) =>
        Near(c.R, values[4 * i]) && Near(c.G, values[4 * i + 1]) && Near(c.B, values[4 * i + 2]) && Near(c.A, values[4 * i + 3]);

    static bool Near(byte packed, float value) => Math.Abs(packed - Math.Round(Math.Clamp(value, 0f, 1f) * 255.0)) <= 1;

    static void Transformed(RigbySkeleton skeleton)
    {
        var c = Posed(skeleton, 0.37);
        var world = Matrix.CreateScale(2f, -1.5f, 1f) * Matrix.CreateRotationZ(0.7f) * Matrix.CreateTranslation(100f, -40f, 0.25f);
        var batcher = new RigbyBatcher();
        batcher.Add(c.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, world, false);
        var plain = Batch(skeleton, c);
        for (int i = 0; i < plain.VertexCount; i++)
        {
            var expected = Vector3.Transform(plain.Vertices[i].Position, world);
            var v = batcher.Vertices[i];
            Check(Vector3.Distance(expected, v.Position) < 1e-3f, $"vertex {i}: {v.Position} expected {expected}");
            Check(v.Light == plain.Vertices[i].Light && v.Dark == plain.Vertices[i].Dark && v.TextureCoordinate == plain.Vertices[i].TextureCoordinate, $"vertex {i} keeps color and uv");
        }
    }

    static void GpuWorlds(RigbySkeleton skeleton)
    {
        var a = Posed(skeleton, 0.1);
        var b = Posed(skeleton, 0.5);
        var plainA = Batch(skeleton, a);
        var placeA = Matrix.CreateTranslation(30, 40, 0);
        var placeB = Matrix.CreateRotationZ(0.5f) * Matrix.CreateTranslation(-10, 5, 0);

        // Translation only, on the CPU: the fast path matches the general transform.
        var moved = new RigbyBatcher();
        moved.Add(a.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, placeA, false);
        for (int i = 0; i < plainA.VertexCount; i++)
            Check(Vector3.Distance(moved.Vertices[i].Position, Vector3.Transform(plainA.Vertices[i].Position, placeA)) < 1e-4f, $"translated vertex {i}");

        // Above the limit: vertices copied unchanged, each character keeps its world, nothing merges across them.
        var gpu = new RigbyBatcher { CpuTransformLimit = 0 };
        gpu.Add(a.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, placeA, false);
        gpu.Add(b.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, placeB, false);
        bool unchanged = true;
        for (int i = 0; i < plainA.VertexCount; i++) unchanged &= gpu.Vertices[i].Position == plainA.Vertices[i].Position;
        Check(unchanged, "vertices left to the GPU are not moved");
        Check(gpu.CommandCount == 6, $"two characters with their own worlds: 3 + 3 draws (got {gpu.CommandCount})");
        Check(gpu.WorldCount == 3 && gpu.Worlds[1] == placeA && gpu.Worlds[2] == placeB, "worlds recorded in order");
        Check(gpu.Commands[0].World == 1 && gpu.Commands[2].World == 1 && gpu.Commands[3].World == 2 && gpu.Commands[5].World == 2, "commands point at their character's world");
        CheckSameTriangles(gpu, new[] { a, b });

        // The identity needs no world, so it merges with characters moved on the CPU.
        var mixed = new RigbyBatcher { CpuTransformLimit = 0 };
        mixed.Add(a.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, Matrix.Identity, true);
        mixed.Add(b.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, Matrix.Identity, true);
        Check(mixed.CommandCount == 5 && mixed.WorldCount == 1, $"identity: merged, no world recorded (got {mixed.CommandCount})");

        // Consecutive characters with the same GPU world share its entry, so their draws merge too.
        var same = new RigbyBatcher { CpuTransformLimit = 0 };
        same.Add(a.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, placeA, false);
        same.Add(b.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, placeA, false);
        Check(same.WorldCount == 2 && same.CommandCount == 5, $"same world: one entry, merged (worlds {same.WorldCount}, draws {same.CommandCount})");
        CheckSameTriangles(same, new[] { a, b });
        gpu.Clear();
        Check(gpu.WorldCount == 1 && gpu.CommandCount == 0, "Clear forgets the worlds");
    }

    static void BlendStates()
    {
        var normal = RigbyRenderer.BlendStateFor(Rigby2D.Blend.Normal);
        Check(normal.ColorSourceBlend == Microsoft.Xna.Framework.Graphics.Blend.One && normal.ColorDestinationBlend == Microsoft.Xna.Framework.Graphics.Blend.InverseSourceAlpha, "normal: one, 1 - src alpha");
        var add = RigbyRenderer.BlendStateFor(Rigby2D.Blend.Additive);
        Check(add.ColorSourceBlend == Microsoft.Xna.Framework.Graphics.Blend.One && add.ColorDestinationBlend == Microsoft.Xna.Framework.Graphics.Blend.One, "additive: one, one");
        var mul = RigbyRenderer.BlendStateFor(Rigby2D.Blend.Multiply);
        Check(mul.ColorSourceBlend == Microsoft.Xna.Framework.Graphics.Blend.DestinationColor && mul.ColorDestinationBlend == Microsoft.Xna.Framework.Graphics.Blend.InverseSourceAlpha, "multiply: dst color, 1 - src alpha");
        var screen = RigbyRenderer.BlendStateFor(Rigby2D.Blend.Screen);
        Check(screen.ColorSourceBlend == Microsoft.Xna.Framework.Graphics.Blend.One && screen.ColorDestinationBlend == Microsoft.Xna.Framework.Graphics.Blend.InverseSourceColor, "screen: one, 1 - src color");
        foreach (var s in new[] { normal, add, mul, screen })
            Check(s.AlphaSourceBlend == s.ColorSourceBlend && s.AlphaDestinationBlend == s.ColorDestinationBlend, s.Name + ": alpha blends like color (premultiplied)");
    }

    static void Merging(RigbySkeleton skeleton)
    {
        var one = Posed(skeleton, 0.2);
        var single = Batch(skeleton, one);
        Check(single.CommandCount == 3, $"one character: normal, additive, normal = 3 draws (got {single.CommandCount})");

        var characters = new RigbyCharacter[50];
        for (int i = 0; i < characters.Length; i++) characters[i] = Posed(skeleton, i * 0.03);
        var batcher = Batch(skeleton, characters);
        // The last normal draw of a character joins the first of the next: 1 + 2 per character.
        Check(batcher.CommandCount == 1 + 2 * characters.Length, $"50 characters: 101 draws (got {batcher.CommandCount})");
        CheckSameTriangles(batcher, characters);
    }

    // The commands, read back as absolute vertex indices, are the core's triangles in the core's order.
    static void CheckSameTriangles(RigbyBatcher batcher, IList<RigbyCharacter> characters)
    {
        var expected = new List<int>();
        int vertexBase = 0;
        foreach (var c in characters)
        {
            foreach (var batch in c.Mesh.Batches)
                for (int i = batch.IndexStart; i < batch.IndexStart + batch.IndexCount; i++) expected.Add(c.Mesh.Indices[i] + vertexBase);
            vertexBase += c.Mesh.VertexCount;
        }
        var actual = new List<int>();
        for (int k = 0; k < batcher.CommandCount; k++)
        {
            var cmd = batcher.Commands[k];
            Check(cmd.NumVertices <= RigbyBatcher.MaxNarrowRange || cmd.Wide, $"command {k} within 16-bit reach");
            for (int i = cmd.StartIndex; i < cmd.StartIndex + cmd.IndexCount; i++)
            {
                int local = cmd.Wide ? batcher.WideIndices[i] : (ushort)batcher.Indices[i];
                Check(local < cmd.NumVertices, $"command {k}: index {local} outside its {cmd.NumVertices} vertices");
                actual.Add(cmd.BaseVertex + local);
            }
        }
        Check(actual.Count == expected.Count, $"{actual.Count} indices drawn, {expected.Count} built");
        int mismatches = 0;
        for (int i = 0; i < Math.Min(actual.Count, expected.Count); i++) if (actual[i] != expected[i]) mismatches++;
        Check(mismatches == 0, $"{mismatches} indices differ from the core's");
    }

    static void Pages(SkeletonData data, Atlas atlas, RigbySkeleton first)
    {
        var second = new RigbySkeleton(data, atlas, new[] { FakeTexture() }, false);
        var a = Posed(first, 0.1);
        var b = Posed(second, 0.1);
        var batcher = new RigbyBatcher();
        batcher.Add(a.Mesh, first.Pages, first.PremultipliedAlpha, first.Samplers, null, null, Matrix.Identity, true);
        batcher.Add(b.Mesh, second.Pages, second.PremultipliedAlpha, second.Samplers, null, null, Matrix.Identity, true);
        Check(batcher.CommandCount == 6, $"two textures: 3 + 3 draws (got {batcher.CommandCount})");
        CheckSameTriangles(batcher, new[] { a, b });

        // A blend override (a glow pass) turns the three draws of each character into one.
        var glow = new RigbyBatcher();
        var additive = RigbyRenderer.BlendStateFor(Rigby2D.Blend.Additive);
        glow.Add(a.Mesh, first.Pages, first.PremultipliedAlpha, first.Samplers, null, additive, Matrix.Identity, true);
        glow.Add(a.Mesh, first.Pages, first.PremultipliedAlpha, first.Samplers, null, additive, Matrix.Identity, true);
        Check(glow.CommandCount == 1 && ReferenceEquals(glow.Commands[0].Blend, additive), $"blend override: 1 draw (got {glow.CommandCount})");
    }

    static void NarrowLimit(RigbySkeleton skeleton)
    {
        // 12 vertices per character: 6,000 characters = 72,000 vertices, more than 16-bit reach.
        var characters = new RigbyCharacter[6000];
        for (int i = 0; i < characters.Length; i++) characters[i] = Posed(skeleton, (i % 30) * 0.03);
        var batcher = Batch(skeleton, characters);
        int widest = 0;
        for (int k = 0; k < batcher.CommandCount; k++) widest = Math.Max(widest, batcher.Commands[k].NumVertices);
        Check(batcher.VertexCount == 72000, "72,000 vertices recorded");
        Check(widest <= RigbyBatcher.MaxNarrowRange, $"widest command {widest} vertices");
        Check(batcher.WideIndexCount == 0, "no 32-bit indices needed");
        CheckSameTriangles(batcher, characters);
    }

    static void WideBatch()
    {
        // A hand-made mesh whose single batch spans 70,000 vertices.
        const int n = 70000;
        var mesh = new MeshBuilder { Interleave = true, VertexCount = n, Interleaved = new int[n * MeshBuilder.InterleavedStride] };
        var indices = new List<int>();
        for (int i = 0; i + 2 < n; i += 3) { indices.Add(i); indices.Add(n - 1 - i); indices.Add(i + 1); }
        mesh.Indices = indices.ToArray();
        mesh.IndexCount = indices.Count;
        mesh.Batches.Add(new MeshBatch { Page = 0, IndexStart = 0, IndexCount = indices.Count });
        var batcher = new RigbyBatcher();
        batcher.Add(mesh, new[] { FakeTexture() }, new[] { false }, new[] { SamplerState.LinearClamp }, null, null, Matrix.Identity, true);
        Check(batcher.CommandCount == 1 && batcher.Commands[0].Wide, "one 32-bit command");
        Check(batcher.Commands[0].NumVertices == n, $"covers {n} vertices");
        bool same = true;
        for (int i = 0; i < indices.Count; i++) same &= batcher.WideIndices[i] == indices[i];
        Check(same, "32-bit indices unchanged");
    }

    static void Samplers()
    {
        var data = Skeletons.Load(System.Text.Encoding.UTF8.GetBytes(RigJson));
        string pages =
            "a.png\nsize: 64, 64\nfilter: Nearest, Nearest\npma: true\nred\nbounds: 0, 0, 16, 16\n\n" +
            "b.png\nsize: 64, 64\nfilter: Linear, Linear\nrepeat: xy\ngreen\nbounds: 0, 0, 16, 16\n\n" +
            "c.png\nsize: 64, 64\nfilter: MipMapLinearLinear, Linear\nrepeat: x\nblue\nbounds: 0, 0, 16, 16\n";
        var atlas = Atlas.Parse(pages);
        var s = new RigbySkeleton(data, atlas, new[] { FakeTexture(), FakeTexture(), FakeTexture() }, false);
        Check(s.PremultipliedAlpha[0] && !s.PremultipliedAlpha[1] && !s.PremultipliedAlpha[2], "pma read per page");
        Check(ReferenceEquals(s.Samplers[0], SamplerState.PointClamp), "nearest, no repeat: PointClamp");
        Check(ReferenceEquals(s.Samplers[1], SamplerState.LinearWrap), "linear, repeat xy: LinearWrap");
        Check(s.Samplers[2].Filter == TextureFilter.Linear && s.Samplers[2].AddressU == TextureAddressMode.Wrap && s.Samplers[2].AddressV == TextureAddressMode.Clamp, "repeat x: wraps U only");
        Check(s.MissingRegions().Count == 0, "every region found");

        // Minification and magnification apart: smooth shrinking with crisp enlarging, and the reverse.
        string filters =
            "a.png\nsize: 64, 64\nfilter: Linear, Nearest\nred\nbounds: 0, 0, 16, 16\n\n" +
            "b.png\nsize: 64, 64\nfilter: Nearest, Linear\nrepeat: xy\ngreen\nbounds: 0, 0, 16, 16\n\n" +
            "c.png\nsize: 64, 64\nfilter: MipMapNearestNearest, Nearest\nblue\nbounds: 0, 0, 16, 16\n";
        var f = new RigbySkeleton(data, Atlas.Parse(filters), new[] { FakeTexture(), FakeTexture(), FakeTexture() }, false);
        Check(f.Samplers[0].Filter == TextureFilter.MinLinearMagPointMipPoint && f.Samplers[0].AddressU == TextureAddressMode.Clamp, "Linear, Nearest: linear down, point up");
        Check(f.Samplers[1].Filter == TextureFilter.MinPointMagLinearMipPoint && f.Samplers[1].AddressV == TextureAddressMode.Wrap, "Nearest, Linear with repeat: point down, linear up, wraps");
        Check(ReferenceEquals(f.Samplers[2], SamplerState.PointClamp), "MipMapNearestNearest, Nearest: point");
        var again = new RigbySkeleton(data, Atlas.Parse(filters), new[] { FakeTexture(), FakeTexture(), FakeTexture() }, false);
        Check(ReferenceEquals(f.Samplers[0], again.Samplers[0]), "mixed samplers are shared");
    }

    static void Errors(SkeletonData data, Atlas atlas, RigbySkeleton skeleton)
    {
        Check(Throws<ArgumentException>(() => new RigbySkeleton(data, atlas, new Texture2D[2], false)), "page count mismatch");
        var c = Posed(skeleton, 0);
        var plain = new MeshBuilder();
        plain.Build(c.Pose, skeleton.Lookup, Color4.White);
        Check(Throws<InvalidOperationException>(() => new RigbyBatcher().Add(plain, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, Matrix.Identity, true)), "non-interleaved mesh");

        // VertexCount promises more vertices than the interleaved array holds (a mesh filled by hand,
        // or built with Interleave off and switched on): the block copy must not run.
        var shortMesh = new MeshBuilder { Interleave = true, VertexCount = 100, Interleaved = new int[10 * MeshBuilder.InterleavedStride], Indices = new[] { 0, 1, 2 }, IndexCount = 3 };
        shortMesh.Batches.Add(new MeshBatch { Page = 0, IndexStart = 0, IndexCount = 3 });
        var batcher = new RigbyBatcher();
        Check(Throws<InvalidOperationException>(() => batcher.Add(shortMesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, Matrix.Identity, true)), "interleaved array shorter than VertexCount");
        Check(batcher.VertexCount == 0 && batcher.CommandCount == 0, "nothing recorded from the short mesh");

        // A hand-made mesh whose indices point past its vertices is refused before anything is recorded.
        var bad = new MeshBuilder { Interleave = true, VertexCount = 3, Interleaved = new int[3 * MeshBuilder.InterleavedStride], Indices = new[] { 0, 1, 3 }, IndexCount = 3 };
        bad.Batches.Add(new MeshBatch { Page = 0, IndexStart = 0, IndexCount = 3 });
        var before = Posed(skeleton, 0);
        batcher.Add(before.Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, Matrix.Identity, true);
        int vertices = batcher.VertexCount, commands = batcher.CommandCount, indices = batcher.IndexCount;
        Check(Throws<InvalidOperationException>(() => batcher.Add(bad, new[] { FakeTexture() }, new[] { true }, new[] { SamplerState.LinearClamp }, null, null, Matrix.Identity, true)), "index past the mesh's vertices");
        Check(batcher.VertexCount == vertices && batcher.CommandCount == commands && batcher.IndexCount == indices, "the frame is left as it was");
    }

    // Begin, Draw, End and Dispose without a GPU: the device-less renderer fails wherever it would
    // upload, which stands in for a draw that throws (32-bit indices on a Reach device, say).
    static void Lifecycle(RigbySkeleton skeleton)
    {
        var character = Posed(skeleton, 0.2);
        var renderer = new RigbyRenderer();
        Check(Throws<InvalidOperationException>(renderer.End), "End without Begin");
        renderer.Begin(Matrix.Identity);
        renderer.Draw(character);
        Check(ThrowsAny(renderer.End), "a failing upload throws out of End");
        bool restarted = !ThrowsAny(() => renderer.Begin(Matrix.Identity));
        Check(restarted, "the frame ended anyway: Begin works again");
        if (restarted) Check(!ThrowsAny(renderer.End), "nothing left to draw from the failed frame");

        renderer.Dispose();
        renderer.Dispose();
        Check(Throws<ObjectDisposedException>(() => renderer.Begin(Matrix.Identity)), "Begin after Dispose");
        Check(Throws<ObjectDisposedException>(() => renderer.Draw(character)), "Draw after Dispose");
        Check(Throws<ObjectDisposedException>(renderer.Flush), "Flush after Dispose");
        Check(Throws<ObjectDisposedException>(renderer.End), "End after Dispose");
    }

    static bool ThrowsAny(Action action)
    {
        try { action(); }
        catch (Exception) { return true; }
        return false;
    }

    static bool Throws<T>(Action action) where T : Exception
    {
        try { action(); }
        catch (T e) { return e.Message.Length > 0; }
        return false;
    }

    static void Allocations(RigbySkeleton skeleton)
    {
        var characters = new RigbyCharacter[100];
        for (int i = 0; i < characters.Length; i++) characters[i] = Posed(skeleton, i * 0.01);
        var batcher = new RigbyBatcher();
        var world = Matrix.CreateTranslation(5, 5, 0);
        void Frame(int f)
        {
            batcher.Clear();
            for (int i = 0; i < characters.Length; i++)
            {
                characters[i].Update(1.0 / 60.0);
                batcher.Add(characters[i].Mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, null, null, world, (i & 1) == 0);
            }
        }
        for (int f = 0; f < 120; f++) Frame(f);
        long before = GC.GetAllocatedBytesForCurrentThread();
        for (int f = 0; f < 1000; f++) Frame(f);
        long bytes = GC.GetAllocatedBytesForCurrentThread() - before;
        Console.WriteLine($"        100 characters x 1000 frames (update + batch): {bytes} bytes allocated");
        Check(bytes == 0, $"{bytes} bytes allocated");
    }
}
