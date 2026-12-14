// SPDX-License-Identifier: MIT OR Apache-2.0
using System;
using Microsoft.Xna.Framework;
using Rigby2D;
#if RIGBY_MONOGAME
using Rigby2D.MonoGame;
#else
using Rigby2D.Fna;
#endif

static class IndexBoundaryTests
{
    public static void Run(RigbySkeleton asset, Action<bool, string> check)
    {
        foreach (int count in new[] { 65535, 65536 })
        {
            var mesh = new MeshBuilder { Interleave = true, VertexCount = count,
                Interleaved = new int[count * MeshBuilder.InterleavedStride],
                IndexCount = 3, Indices = new[] { 0, 1, count - 1 } };
            mesh.Batches.Add(new MeshBatch { Page = 0, IndexStart = 0, IndexCount = 3 });
            bool wide = count == 65536;
            var batcher = new RigbyBatcher();
            batcher.Add(mesh, asset.Pages, asset.PremultipliedAlpha, asset.Samplers,
                null, null, Matrix.Identity, true);
            check(batcher.CommandCount == 1 && batcher.Commands[0].Wide == wide, "dynamic boundary width");
            check(wide ? batcher.WideIndices[2] == 65535 : (ushort)batcher.Indices[2] == 65534,
                "dynamic boundary retains index");
            var frozen = RigbyFrozenMesh.Capture(asset, mesh);
            var packet = frozen.PrepareGpu();
            check(packet.Draws.Length == 1 && packet.Draws[0].Wide == wide, "frozen boundary width");
            check(wide ? packet.Wide[2] == 65535 : (ushort)packet.Narrow[2] == 65534,
                "frozen boundary retains index");
            var group = RigbyFrozenGroup.Bake(new[] { new RigbyFrozenInstance(frozen, Matrix.Identity) });
            check(group.Commands.Length == 1 && group.Commands[0].Wide == wide, "group boundary width");
            check(wide ? group.Wide[2] == 65535 : (ushort)group.Narrow[2] == 65534,
                "group boundary retains index");
        }
    }
}
