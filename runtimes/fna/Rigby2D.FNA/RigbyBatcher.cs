// SPDX-License-Identifier: MIT OR Apache-2.0
// The CPU half of RigbyRenderer: gathers a frame's vertices and indices into flat arrays and turns
// the core's mesh batches into draw commands, merging consecutive batches that share a page, blend,
// sampler and world matrix, even across characters (small characters are moved on the CPU so that
// they all share the identity). No GPU calls, so it is tested without a graphics device.
//
//   batcher.Add(mesh, pages, pma, samplers, null, null, world, false);   // per character
//   // batcher.Commands[0 .. CommandCount) in draw order, then batcher.Clear()

using System;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using XnaBlend = Microsoft.Xna.Framework.Graphics.Blend;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame
#else
namespace Rigby2D.Fna
#endif
{
    /// <summary>One draw: a vertex range and its indices, with everything that ends a batch.</summary>
    internal struct RigbyDrawCommand : IRigbyIndexCommand
    {
        public Texture2D Texture;
        public SamplerState Sampler;
        public BlendState Blend;
        public bool Pma;
        /// <summary>True when the indices are 32-bit (a single batch spanning more than 65,535 vertices).</summary>
        public bool Wide;
        /// <summary>First vertex of the range in the frame's vertex array; indices are relative to it.</summary>
        public int BaseVertex;
        public int NumVertices;
        /// <summary>First index in Indices, or in WideIndices when Wide.</summary>
        public int StartIndex;
        public int IndexCount;
        /// <summary>Index in Worlds of the matrix the GPU applies; 0 (identity) for vertices placed on the CPU.</summary>
        public int World;
        RigbyIndexRange IRigbyIndexCommand.Range
        {
            get => new RigbyIndexRange { Base = BaseVertex, Vertices = NumVertices, Start = StartIndex, Count = IndexCount, Wide = Wide };
            set { BaseVertex = value.Base; NumVertices = value.Vertices; StartIndex = value.Start; IndexCount = value.Count; Wide = value.Wide; }
        }
    }

    internal sealed class RigbyBatcher
    {
        /// <summary>The most vertices a 16-bit index can reach from a command's base vertex.</summary>
        // Avoid 0xFFFF: FNA/D3D11 can treat it as a strip-cut index.
        internal const int MaxNarrowRange = 65535;

        // Premultiplied output (see RigbySkeleton.fx), so color and alpha use the same factors.
        internal static readonly BlendState Normal = CreateBlend(Rigby2D.Blend.Normal);
        internal static readonly BlendState Additive = CreateBlend(Rigby2D.Blend.Additive);
        internal static readonly BlendState Multiply = CreateBlend(Rigby2D.Blend.Multiply);
        internal static readonly BlendState Screen = CreateBlend(Rigby2D.Blend.Screen);

        internal static BlendState CreateBlend(Rigby2D.Blend mode)
        {
            switch (mode)
            {
                case Rigby2D.Blend.Additive: return MakeBlend("Rigby2D.Additive", XnaBlend.One, XnaBlend.One);
                case Rigby2D.Blend.Multiply: return MakeBlend("Rigby2D.Multiply", XnaBlend.DestinationColor, XnaBlend.InverseSourceAlpha);
                case Rigby2D.Blend.Screen: return MakeBlend("Rigby2D.Screen", XnaBlend.One, XnaBlend.InverseSourceColor);
                default: return MakeBlend("Rigby2D.Normal", XnaBlend.One, XnaBlend.InverseSourceAlpha);
            }
        }

        public RigbyVertex[] Vertices = new RigbyVertex[1024];
        public int VertexCount;
        public short[] Indices = new short[1536];
        public int IndexCount;
        public int[] WideIndices = new int[0];
        public int WideIndexCount;
        public RigbyDrawCommand[] Commands = new RigbyDrawCommand[64];
        public int CommandCount;
        /// <summary>World matrices of the characters left to the GPU; Worlds[0] is the identity.</summary>
        public Matrix[] Worlds = { Matrix.Identity, Matrix.Identity, Matrix.Identity, Matrix.Identity };
        public int WorldCount = 1;

        /// <summary>
        /// Characters with at most this many vertices are moved on the CPU, so they share draw calls;
        /// larger ones are copied as they are and moved by the GPU, which is cheaper than transforming
        /// that many vertices to save one draw call.
        /// </summary>
        public int CpuTransformLimit = 256;

        // Lowest and highest vertex index of each batch of the mesh being added (2 per batch).
        int[] batchRanges = new int[16];
        RigbyNarrower<RigbyDrawCommand> narrower;

        // Only used when Reach cannot submit a wide command. Swap scratch
        // arrays back into the batcher so uploads use the existing fast path.
        public void MakeNarrow()
        {
            if (WideIndexCount == 0) return;
            if (narrower == null) narrower = new RigbyNarrower<RigbyDrawCommand>();
            try
            {
                narrower.Convert(Vertices, Indices, WideIndices, Commands, CommandCount);
                Array.Clear(Commands, 0, CommandCount);
                var oldVertices = Vertices; Vertices = narrower.Vertices; narrower.Vertices = oldVertices;
                var oldIndices = Indices; Indices = narrower.Indices; narrower.Indices = oldIndices;
                var oldCommands = Commands; Commands = narrower.Commands; narrower.Commands = oldCommands;
                VertexCount = narrower.VertexCount;
                IndexCount = narrower.IndexCount;
                CommandCount = narrower.CommandCount;
                WideIndexCount = 0;
                narrower.CommandCount = 0;
            }
            finally { narrower.Clear(); }
        }

        static BlendState MakeBlend(string name, XnaBlend source, XnaBlend destination) => new BlendState
        {
            Name = name,
            ColorSourceBlend = source,
            AlphaSourceBlend = source,
            ColorDestinationBlend = destination,
            AlphaDestinationBlend = destination,
            ColorBlendFunction = BlendFunction.Add,
            AlphaBlendFunction = BlendFunction.Add,
        };

        /// <summary>The blend state for a Rigby2D blend mode.</summary>
        public static BlendState BlendFor(Rigby2D.Blend blend)
        {
            switch (blend)
            {
                case Rigby2D.Blend.Additive: return Additive;
                case Rigby2D.Blend.Multiply: return Multiply;
                case Rigby2D.Blend.Screen: return Screen;
                default: return Normal;
            }
        }

        /// <summary>Forgets the recorded frame, keeping the arrays (and dropping texture references).</summary>
        public void Clear()
        {
            for (int i = 0; i < CommandCount; i++) Commands[i] = default;
            VertexCount = IndexCount = WideIndexCount = CommandCount = 0;
            WorldCount = 1;
        }

        /// <summary>
        /// Appends a built mesh. pages, pma and samplers are indexed by MeshBatch.Page. world (an affine
        /// transform; identity tells it is the identity) moves the vertices: on the CPU for meshes up to
        /// CpuTransformLimit vertices, so characters drawn at different places still share draw calls,
        /// and on the GPU for larger ones. samplerOverride and blendOverride, when not null, replace the
        /// page's sampler and the slots' blend modes.
        /// </summary>
        /// <remarks>
        /// preparedRanges is an internal trust boundary: only a private immutable
        /// snapshot may provide it (two entries, min/max, per batch). Mutable meshes
        /// must pass null and have their indices validated before copying. The cache
        /// includes ranges for missing atlas pages, since these can become drawable later.
        /// </remarks>
        public unsafe void Add(MeshBuilder mesh, Texture2D[] pages, bool[] pma, SamplerState[] samplers,
            SamplerState samplerOverride, BlendState blendOverride, in Matrix world, bool identity, int[] preparedRanges = null)
        {
            int n = mesh.VertexCount;
            if (n == 0) return;
            if (!mesh.Interleave) throw new InvalidOperationException("Rigby2D draws interleaved meshes: set MeshBuilder.Interleave = true before Build (RigbyCharacter does this).");
            // The block copy below reads n vertices straight from mesh.Interleaved, past any bounds
            // check: a mesh whose VertexCount promises more than its array holds (built with Interleave
            // off and switched on afterwards, or filled by hand) must stop here, not read past the array.
            int[] interleaved = mesh.Interleaved;
            if (interleaved == null || interleaved.Length < (long)n * MeshBuilder.InterleavedStride)
                throw new InvalidOperationException($"MeshBuilder.VertexCount is {n} but Interleaved holds {(interleaved == null ? 0 : interleaved.Length / MeshBuilder.InterleavedStride)} vertices: build the mesh with Interleave = true before drawing it.");

            // Each batch's vertex range, worked out and checked before anything is recorded, so an
            // invalid mesh leaves the frame as it was. The core only emits indices of the mesh's own
            // vertices; a hand-made mesh pointing outside them would make the GPU read another
            // character's vertices, or past the buffer.
            var batches = mesh.Batches;
            int[] meshIndices = mesh.Indices;
            if (preparedRanges == null && batchRanges.Length < batches.Count * 2) batchRanges = new int[Grow(batchRanges.Length, batches.Count * 2)];
            // Immutable snapshots were validated during capture; their range
            // array cannot become stale even when texture pages are replaced.
            if (preparedRanges == null)
            for (int b = 0; b < batches.Count; b++)
            {
                MeshBatch batch = batches[b];
                if (batch.IndexCount < 3 || (uint)batch.Page >= (uint)pages.Length || pages[batch.Page] == null) continue;
                int start = batch.IndexStart, count = batch.IndexCount - batch.IndexCount % 3;
                int min = int.MaxValue, max = int.MinValue;
                for (int i = start; i < start + count; i++)
                {
                    int v = meshIndices[i];
                    if (v < min) min = v;
                    if (v > max) max = v;
                }
                if (min < 0 || max >= n)
                    throw new InvalidOperationException($"Mesh batch {b} uses vertex indices {min}..{max}, but the mesh has {n} vertices.");
                batchRanges[2 * b] = min;
                batchRanges[2 * b + 1] = max;
            }

            var activeRanges = preparedRanges ?? batchRanges;
            int vertexBase = VertexCount;
            if (Vertices.Length < vertexBase + n) Array.Resize(ref Vertices, Grow(Vertices.Length, vertexBase + n));
            int worldIndex = 0;
            fixed (int* source = interleaved)
            fixed (RigbyVertex* target = &Vertices[vertexBase])
            {
                // One block copy, then (on the CPU path) the positions are moved in place.
                Buffer.MemoryCopy(source, target, (long)(Vertices.Length - vertexBase) * RigbyVertex.SizeInBytes, (long)n * RigbyVertex.SizeInBytes);
                if (!identity)
                {
                    if (n > CpuTransformLimit)
                    {
                        // Consecutive large characters with the same matrix (layers of one character,
                        // say) share its entry, so their draws can still merge.
                        if (WorldCount > 1 && Worlds[WorldCount - 1] == world) worldIndex = WorldCount - 1;
                        else
                        {
                            if (WorldCount == Worlds.Length) Array.Resize(ref Worlds, Worlds.Length * 2);
                            Worlds[worldIndex = WorldCount++] = world;
                        }
                    }
                    else if (world.M11 == 1f && world.M12 == 0f && world.M13 == 0f && world.M21 == 0f && world.M22 == 1f && world.M23 == 0f)
                        Translate(target, n, world.M41, world.M42, world.M43);
                    else Transform(target, n, world);
                }
            }
            VertexCount += n;

            for (int b = 0; b < batches.Count; b++)
            {
                MeshBatch batch = batches[b];
                if (batch.IndexCount < 3) continue;
                int page = batch.Page;
                if ((uint)page >= (uint)pages.Length || pages[page] == null) continue;

                int start = batch.IndexStart, count = batch.IndexCount - batch.IndexCount % 3;
                int min = activeRanges[2 * b], max = activeRanges[2 * b + 1];
                int first = vertexBase + min, end = vertexBase + max + 1;
                var texture = pages[page];
                var sampler = samplerOverride ?? samplers[page];
                var blend = blendOverride ?? BlendFor(batch.Blend);
                bool premultiplied = pma[page];

                // Same state as the previous draw and still within 16-bit reach of its base vertex:
                // append to it (the core's batches use increasing, separate vertex ranges).
                if (CommandCount > 0)
                {
                    ref RigbyDrawCommand last = ref Commands[CommandCount - 1];
                    if (!last.Wide && last.World == worldIndex && first >= last.BaseVertex && end - last.BaseVertex <= MaxNarrowRange && ReferenceEquals(last.Texture, texture)
                        && ReferenceEquals(last.Blend, blend) && ReferenceEquals(last.Sampler, sampler) && last.Pma == premultiplied)
                    {
                        AppendNarrow(meshIndices, start, count, vertexBase - last.BaseVertex);
                        last.IndexCount += count;
                        if (end - last.BaseVertex > last.NumVertices) last.NumVertices = end - last.BaseVertex;
                        continue;
                    }
                }

                if (CommandCount == Commands.Length) Array.Resize(ref Commands, Commands.Length * 2);
                bool wide = end - first > MaxNarrowRange;
                Commands[CommandCount++] = new RigbyDrawCommand
                {
                    Texture = texture,
                    Sampler = sampler,
                    Blend = blend,
                    Pma = premultiplied,
                    Wide = wide,
                    BaseVertex = first,
                    NumVertices = end - first,
                    StartIndex = wide ? WideIndexCount : IndexCount,
                    IndexCount = count,
                    World = worldIndex,
                };
                if (wide) AppendWide(meshIndices, start, count, -min);
                else AppendNarrow(meshIndices, start, count, -min);
            }
        }

        // Indices relative to the command's base vertex; offset = (mesh's first vertex) - base.
        void AppendNarrow(int[] source, int start, int count, int offset)
        {
            if (Indices.Length < IndexCount + count) Array.Resize(ref Indices, Grow(Indices.Length, IndexCount + count));
            short[] target = Indices;
            int t = IndexCount;
            for (int i = start, e = start + count; i < e; i++) target[t++] = unchecked((short)(source[i] + offset));
            IndexCount = t;
        }

        void AppendWide(int[] source, int start, int count, int offset)
        {
            if (WideIndices.Length < WideIndexCount + count) Array.Resize(ref WideIndices, Grow(WideIndices.Length, WideIndexCount + count));
            int[] target = WideIndices;
            int t = WideIndexCount;
            for (int i = start, e = start + count; i < e; i++) target[t++] = source[i] + offset;
            WideIndexCount = t;
        }

        // Moves n copied vertices by an affine world matrix (as Vector3.Transform, z included).
        static unsafe void Transform(RigbyVertex* v, int n, in Matrix m)
        {
            float m11 = m.M11, m12 = m.M12, m13 = m.M13, m21 = m.M21, m22 = m.M22, m23 = m.M23;
            float m31 = m.M31, m32 = m.M32, m33 = m.M33, m41 = m.M41, m42 = m.M42, m43 = m.M43;
            for (RigbyVertex* e = v + n; v < e; v++)
            {
                float x = v->Position.X, y = v->Position.Y, z = v->Position.Z;
                v->Position.X = x * m11 + y * m21 + z * m31 + m41;
                v->Position.Y = x * m12 + y * m22 + z * m32 + m42;
                v->Position.Z = x * m13 + y * m23 + z * m33 + m43;
            }
        }

        // The common 2D case: a translation only.
        static unsafe void Translate(RigbyVertex* v, int n, float dx, float dy, float dz)
        {
            for (RigbyVertex* e = v + n; v < e; v++)
            {
                v->Position.X += dx;
                v->Position.Y += dy;
                v->Position.Z += dz;
            }
        }

        static int Grow(int current, int needed)
        {
            int size = Math.Max(current, 16);
            while (size < needed) size *= 2;
            return size;
        }
    }
}
