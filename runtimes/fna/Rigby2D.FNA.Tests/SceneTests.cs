// SPDX-License-Identifier: MIT OR Apache-2.0
// Scene geometry uses the core's ordering and tint; FNA resolves each local atlas page
// without changing the interleaved vertices or the index stream.

using System;
using System.Collections.Generic;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using Rigby2D;
#if RIGBY_MONOGAME
using Rigby2D.MonoGame;
#else
using Rigby2D.Fna;
#endif

static class SceneTests
{
    public static void Run(RigbySkeleton stage, Func<Texture2D> texture, Action<bool, string> check)
    {
        var atlas = Atlas.Parse("actor-a.png\nsize: 64, 64\nfilter: Nearest, Nearest\npma: true\nred\nbounds: 0, 0, 16, 16\n\nactor-b.png\nsize: 64, 64\nfilter: Linear, Linear\ngreen\nbounds: 0, 0, 16, 16\nblue\nbounds: 16, 0, 16, 16\n");
        using var actor = new RigbySkeleton(stage.Data, atlas, new[] { texture(), texture() }, false);
        var data = new SceneData();
        var placement = new Actor { Id = "hero", Name = "Hero", Bone = "arm", Slot = "glow", Flip = true, Ground = 7 };
        placement.Clips.Add(new KeyValuePair<string, List<Clip>>("swing",
            new List<Clip> { new Clip { Animation = "swing", Speed = 1, Loops = 0 } }));
        data.Actors.Add(placement);
        var actors = new List<KeyValuePair<string, RigbySkeleton>> { new KeyValuePair<string, RigbySkeleton>("hero", actor) };
        using var scene = new RigbyScene(stage, data, actors, false);
        check(scene.Pages.Length == 3 && ReferenceEquals(scene.Pages[0], stage.Pages[0]) &&
            ReferenceEquals(scene.Pages[1], actor.Pages[0]) && ReferenceEquals(scene.Pages[2], actor.Pages[1]), "source page table");
        check(scene.PremultipliedAlpha[1] && !scene.PremultipliedAlpha[2] &&
            ReferenceEquals(scene.Samplers[1], actor.Samplers[0]), "source sampler and PMA");
        check(scene.Play("swing") && !scene.Play("not-a-shot"), "named shots");
        scene.Update(.35);
        check(Math.Abs(scene.Player.Time - .35) < 1e-12, "one scene time step");
        var tint = new Color4(.5, .75, .25, .6);
        scene.Player.Pose.Color[1] = tint;
        scene.Build();

        // Independent expected draw sequence: back, complete actor, front.
        var back = new MeshBuilder { Interleave = true };
        back.Clear(); back.Append(scene.Player.Pose, stage.Lookup, Color4.White, new[] { 0 }, 1, 0);
        var middle = new MeshBuilder { Interleave = true };
        middle.Build(scene.Player.Characters[0].Pose, actor.Lookup, tint);
        var front = new MeshBuilder { Interleave = true };
        front.Clear(); front.Append(scene.Player.Pose, stage.Lookup, Color4.White, new[] { 2 }, 1, 0);
        var parts = new[] { back, middle, front };
        var mesh = scene.Mesh;
        int vertex = 0, index = 0, batchIndex = 0;
        for (int p = 0; p < parts.Length; p++)
        {
            var part = parts[p];
            for (int i = 0; i < part.VertexCount * MeshBuilder.InterleavedStride; i++)
                check(mesh.Interleaved[vertex * MeshBuilder.InterleavedStride + i] == part.Interleaved[i], "scene vertex word");
            for (int i = 0; i < part.IndexCount; i++)
                check(mesh.Indices[index + i] == part.Indices[i] + vertex, "scene triangle order");
            foreach (var b in part.Batches)
            {
                var actual = mesh.Batches[batchIndex++];
                check(actual.Source == (p == 1 ? 1 : 0) && actual.Page == b.Page + (p == 1 ? 1 : 0) &&
                    actual.Blend == b.Blend && actual.IndexStart == b.IndexStart + index &&
                    actual.IndexCount == b.IndexCount, "scene batch source and page");
            }
            vertex += part.VertexCount;
            index += part.IndexCount;
        }
        check(mesh.VertexCount == vertex && mesh.IndexCount == index && mesh.Batches.Count == batchIndex, "scene geometry sizes");

        var batcher = new RigbyBatcher();
        void Frame()
        {
            scene.Update(1.0 / 60);
            batcher.Clear();
            batcher.Add(scene.Mesh, scene.Pages, scene.PremultipliedAlpha, scene.Samplers, null, null, Matrix.Identity, true);
        }
        batcher.Add(mesh, scene.Pages, scene.PremultipliedAlpha, scene.Samplers, null, null, Matrix.Identity, true);
        check(batcher.CommandCount == mesh.Batches.Count, "different sources/blends preserve ordered commands");
        for (int i = 0; i < batcher.CommandCount; i++)
        {
            var b = mesh.Batches[i];
            var cmd = batcher.Commands[i];
            check(ReferenceEquals(cmd.Texture, scene.Pages[b.Page]) && cmd.Pma == scene.PremultipliedAlpha[b.Page] &&
                ReferenceEquals(cmd.Sampler, scene.Samplers[b.Page]), "correct texture/alpha/sampler on each command");
        }
        scene.Player.Pose.Color[1] = new Color4(1, 1, 1, 0);
        scene.Build();
        check(scene.Mesh.VertexCount == back.VertexCount + front.VertexCount, "transparent actor has no geometry");
        scene.Play("swing");
        for (int i = 0; i < 180; i++) Frame();
        long before = GC.GetAllocatedBytesForCurrentThread();
        for (int i = 0; i < 1000; i++) Frame();
        long bytes = GC.GetAllocatedBytesForCurrentThread() - before;
        Console.WriteLine($"        scene update + geometry + batch (1000 frames, no parallax): {bytes} bytes allocated");
        check(bytes == 0, "no wrapper or batch allocations in a steady scene without parallax");

        using var renderer = new RigbyRenderer();
        bool rejected = false;
        try { renderer.DrawScene(scene, Matrix.Identity); }
        catch (InvalidOperationException) { rejected = true; }
        check(rejected, "scene draw requires Begin");
        renderer.Begin(Matrix.Identity);
        renderer.DrawScene(scene, Matrix.Identity);
        try { renderer.End(); }
        catch { /* No device: the upload deliberately fails, as in the other lifecycle test. */ }
        renderer.Begin(Matrix.Identity);
        renderer.End();
        scene.Dispose();
        scene.Dispose();
        check(stage.Pages[0] != null && actor.Pages[0] != null, "borrowed assets are not disposed");
        rejected = false;
        try { scene.Update(0); }
        catch (ObjectDisposedException) { rejected = true; }
        check(rejected, "disposed scene rejects updates");
        renderer.Begin(Matrix.Identity);
        rejected = false;
        try { renderer.DrawScene(scene, Matrix.Identity); }
        catch (ObjectDisposedException) { rejected = true; }
        check(rejected, "disposed scene rejects draws");
        renderer.End();
    }
}
