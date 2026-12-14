// SPDX-License-Identifier: MIT OR Apache-2.0
// An explicit immutable snapshot of a built Rigby mesh. No inference from
// PlaybackState: a character with no tracks can still change its constraints,
// physics, attachments and colors. Capturing never updates the pose or physics.
//
//   var frozen = RigbyFrozenMesh.Capture(character);
//   renderer.Begin(viewProjection);
//   renderer.DrawFrozen(frozen, world);
//   renderer.End();
//
// The source character may subsequently animate or be discarded. The snapshot
// borrows the skeleton's atlas resources, not ownership of its textures.
// Replace the snapshot explicitly when any baked visual property must change.

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame
#else
namespace Rigby2D.Fna
#endif
{
    /// <summary>
    /// A CPU-owned snapshot of built interleaved geometry, suitable for sharing
    /// across instances with identical baked visual state. No pose or playback
    /// state is retained. The source must not be modified during capture.
    /// </summary>
    /// <remarks>
    /// Geometry is immutable, but texture pages, alpha modes and samplers are
    /// resolved from the borrowed skeleton when recorded or drawn. Resource
    /// lifetime and synchronization remain the responsibility of the caller.
    /// </remarks>
    public sealed class RigbyFrozenMesh
    {
        readonly MeshBuilder mesh;
        readonly int[] ranges;
        /// <summary>The borrowed skeleton providing atlas textures and material state.</summary>
        public RigbySkeleton Skeleton { get; }
        /// <summary>Number of captured vertices, not allocated buffer capacity.</summary>
        public int VertexCount => mesh.VertexCount;
        /// <summary>Number of captured indices, including any incomplete final triangle.</summary>
        public int IndexCount => mesh.IndexCount;
        /// <summary>Number of source batches, including batches with no drawable texture.</summary>
        public int BatchCount => mesh.Batches.Count;
        // Bounds are copied from MeshBuilder, in its unscaled coordinate space.
        // They are not recomputed from the scaled interleaved vertex positions.
        public float MinX => mesh.MinX;
        public float MinY => mesh.MinY;
        public float MaxX => mesh.MaxX;
        public float MaxY => mesh.MaxY;

        RigbyFrozenMesh(RigbySkeleton skeleton, MeshBuilder source)
        {
            Skeleton = skeleton ?? throw new ArgumentNullException(nameof(skeleton));
            if (source == null) throw new ArgumentNullException(nameof(source));
            int n = source.VertexCount, ic = source.IndexCount;
            if (!source.Interleave || n < 0 || ic < 0 || source.Interleaved == null ||
                source.Interleaved.Length < (long)n * MeshBuilder.InterleavedStride ||
                source.Indices == null || source.Indices.Length < ic)
                throw new ArgumentException("Capture requires a valid interleaved mesh.", nameof(source));

            // Own only the used ranges. No public array or list aliases the
            // source, so subsequent Build/Append or external edits are harmless.
            mesh = new MeshBuilder
            {
                Interleave = true, VertexCount = n, IndexCount = ic,
                Interleaved = new int[n * MeshBuilder.InterleavedStride],
                Indices = new int[ic],
                MinX = source.MinX, MinY = source.MinY, MaxX = source.MaxX, MaxY = source.MaxY
            };
            Array.Copy(source.Interleaved, mesh.Interleaved, mesh.Interleaved.Length);
            Array.Copy(source.Indices, mesh.Indices, ic);
            mesh.Batches.AddRange(source.Batches);
            ranges = new int[checked(mesh.Batches.Count * 2)];
            // Validate every drawn range, including batches whose atlas page is
            // currently missing. The borrowed page table may change later.
            for (int b = 0; b < mesh.Batches.Count; b++)
            {
                var batch = mesh.Batches[b];
                if (batch.IndexStart < 0 || batch.IndexCount < 0 ||
                    (long)batch.IndexStart + batch.IndexCount > ic)
                    throw new ArgumentException("A mesh batch exceeds its index buffer.", nameof(source));
                int count = batch.IndexCount - batch.IndexCount % 3;
                if (count == 0) continue;
                int min = int.MaxValue, max = int.MinValue;
                for (int i = batch.IndexStart; i < batch.IndexStart + count; i++)
                {
                    int v = mesh.Indices[i];
                    if ((uint)v >= (uint)n)
                        throw new ArgumentException("A mesh index is outside the vertex buffer.", nameof(source));
                    if (v < min) min = v;
                    if (v > max) max = v;
                }
                ranges[2*b] = min;
                ranges[2*b+1] = max;
            }
        }

        /// <summary>
        /// Captures the character's last built mesh, not a new evaluation of its pose.
        /// Build or update it first if its current geometry is required.
        /// </summary>
        public static RigbyFrozenMesh Capture(RigbyCharacter character)
        {
            if (character == null) throw new ArgumentNullException(nameof(character));
            return Capture(character.Skeleton, character.Mesh);
        }

        /// <summary>Copies the geometry already built by the caller, including baked tint and clipping.</summary>
        public static RigbyFrozenMesh Capture(RigbySkeleton skeleton, MeshBuilder source)
            => new RigbyFrozenMesh(skeleton, source);

        // Record only through trusted runtime code and tests. The prevalidated
        // ranges belong to the private immutable index buffer. The optional
        // switch exists for differential tests against normal range scanning.
        internal void Record(RigbyBatcher batcher, SamplerState sampler, BlendState blend, in Matrix world, bool identity, bool prepared = true)
            => batcher.Add(mesh, Skeleton.Pages, Skeleton.PremultipliedAlpha, Skeleton.Samplers,
                sampler, blend, world, identity, prepared ? ranges : null);

        /// <summary>Uploads persistent buffers on the owning graphics thread; the returned object owns only those buffers.</summary>
        public RigbyFrozenGpuMesh Upload(GraphicsDevice device) => new RigbyFrozenGpuMesh(device, this);

        internal FrozenPacket PrepareGpu()
        {
            // Conversion happens once, not every frame. The explicit-layout
            // union is safe managed code and preserves each float word exactly
            // on netstandard2.0, including signed zeros and NaN payloads.
            var vertices = new RigbyVertex[VertexCount];
            for (int i = 0, w = 0; i < vertices.Length; i++, w += 7)
            {
                var words = mesh.Interleaved;
                var light = new Color { PackedValue = unchecked((uint)words[w+3]) };
                var dark = new Color { PackedValue = unchecked((uint)words[w+6]) };
                vertices[i] = new RigbyVertex
                {
                    Position = new Vector3(Float(words[w]), Float(words[w+1]), Float(words[w+2])),
                    Light = light,
                    TextureCoordinate = new Vector2(Float(words[w+4]), Float(words[w+5])),
                    Dark = dark
                };
            }
            // Index width is decided by each batch's local vertex range, not
            // by the total vertex count. Rebase indices to that batch's minimum
            // vertex; BaseVertex restores the original address when drawing.
            // Keep separate index streams so narrow batches stay 16-bit.
            var narrow = new List<short>();
            var wide = new List<int>();
            var draws = new List<FrozenDraw>();
            // Each batch retains its original page, blend and order. The
            // renderer resolves texture, sampler, PMA and overrides at draw time.
            for (int b = 0; b < mesh.Batches.Count; b++)
            {
                var batch = mesh.Batches[b];
                int count = batch.IndexCount - batch.IndexCount % 3;
                if (count == 0) continue;
                int min = ranges[b*2], num = ranges[b*2+1] - min + 1;
                bool isWide = num > RigbyBatcher.MaxNarrowRange;
                int start = isWide ? wide.Count : narrow.Count;
                for (int i = batch.IndexStart; i < batch.IndexStart + count; i++)
                {
                    int index = mesh.Indices[i] - min;
                    if (isWide) wide.Add(index);
                    else narrow.Add(unchecked((short)index));
                }
                draws.Add(new FrozenDraw { Page = batch.Page, Blend = batch.Blend,
                    BaseVertex = min, NumVertices = num, Start = start, Count = count, Wide = isWide });
            }
            return new FrozenPacket { Vertices = vertices, Narrow = narrow.ToArray(), Wide = wide.ToArray(), Draws = draws.ToArray() };
        }

        [StructLayout(LayoutKind.Explicit)]
        struct FloatWord
        {
            [FieldOffset(0)] public int Bits;
            [FieldOffset(0)] public float Value;
        }
        static float Float(int bits) => new FloatWord { Bits = bits }.Value;
    }

    // A draw packet stores offsets in index elements (not bytes), with an
    // independent base vertex for each batch and an explicit index width.
    internal struct FrozenDraw : IRigbyIndexCommand
    {
        public int Page, BaseVertex, NumVertices, Start, Count;
        public Rigby2D.Blend Blend;
        public bool Wide;
        RigbyIndexRange IRigbyIndexCommand.Range
        {
            get => new RigbyIndexRange { Base = BaseVertex, Vertices = NumVertices, Start = Start, Count = Count, Wide = Wide };
            set { BaseVertex = value.Base; NumVertices = value.Vertices; Start = value.Start; Count = value.Count; Wide = value.Wide; }
        }
    }

    internal sealed class FrozenPacket
    {
        public RigbyVertex[] Vertices;
        public short[] Narrow;
        public int[] Wide;
        public FrozenDraw[] Draws;
    }

    /// <summary>
    /// A snapshot resident on one GraphicsDevice. The caller owns this object
    /// and must dispose it on the graphics thread before disposing the device.
    /// After device loss/reset, recreate from the CPU snapshot. The atlas is borrowed.
    /// </summary>
    public sealed class RigbyFrozenGpuMesh : IDisposable
    {
        internal readonly GraphicsDevice Device;
        internal readonly RigbySkeleton Skeleton;
        internal readonly FrozenDraw[] Draws;
        internal VertexBuffer Vertices;
        internal IndexBuffer Narrow, Wide;
        bool disposed;
        /// <summary>True after this object has released its owned buffers.</summary>
        public bool IsDisposed => disposed;
        /// <summary>Number of vertices uploaded at creation.</summary>
        public int VertexCount { get; }
        /// <summary>Number of uploaded indices in complete triangles.</summary>
        public int IndexCount { get; }
        /// <summary>Vertex/index payload bytes; excludes textures and driver overhead.</summary>
        public long BufferBytes { get; }

        internal RigbyFrozenGpuMesh(GraphicsDevice device, RigbyFrozenMesh source)
        {
            Device = device ?? throw new ArgumentNullException(nameof(device));
            Skeleton = source.Skeleton;
            var p = source.PrepareGpu();
            if (p.Wide.Length > 0 && device.GraphicsProfile == GraphicsProfile.Reach)
            {
                var narrow = new RigbyNarrower<FrozenDraw>();
                narrow.Convert(p.Vertices, p.Narrow, p.Wide, p.Draws, p.Draws.Length);
                p.Vertices = RigbyNarrower<FrozenDraw>.Used(narrow.Vertices, narrow.VertexCount);
                p.Narrow = RigbyNarrower<FrozenDraw>.Used(narrow.Indices, narrow.IndexCount);
                p.Draws = RigbyNarrower<FrozenDraw>.Used(narrow.Commands, narrow.CommandCount);
                p.Wide = Array.Empty<int>();
            }
            Draws = p.Draws;
            VertexCount = p.Vertices.Length;
            IndexCount = p.Narrow.Length + p.Wide.Length;
            BufferBytes = (long)VertexCount * RigbyVertex.SizeInBytes + (long)p.Narrow.Length * 2 + (long)p.Wide.Length * 4;
            try
            {
                if (VertexCount > 0)
                {
                    Vertices = new VertexBuffer(device, RigbyVertex.Declaration, VertexCount, BufferUsage.WriteOnly);
                    Vertices.SetData(p.Vertices);
                }
                if (p.Narrow.Length > 0)
                {
                    Narrow = new IndexBuffer(device, IndexElementSize.SixteenBits, p.Narrow.Length, BufferUsage.WriteOnly);
                    Narrow.SetData(p.Narrow);
                }
                if (p.Wide.Length > 0)
                {
                    Wide = new IndexBuffer(device, IndexElementSize.ThirtyTwoBits, p.Wide.Length, BufferUsage.WriteOnly);
                    Wide.SetData(p.Wide);
                }
            }
            // Buffer creation or upload can fail partway through. Release only
            // the buffers already owned by this object; never dispose the atlas.
            catch { Dispose(); throw; }
        }

        internal void Validate(GraphicsDevice device)
        {
            if (disposed || (Vertices != null && Vertices.IsDisposed) ||
                (Narrow != null && Narrow.IsDisposed) || (Wide != null && Wide.IsDisposed))
                throw new ObjectDisposedException(nameof(RigbyFrozenGpuMesh));
            if (!ReferenceEquals(Device, device))
                throw new InvalidOperationException("Frozen buffers belong to another GraphicsDevice.");
        }

        /// <summary>Releases the owned GPU buffers; safe to call again on the graphics thread.</summary>
        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            Vertices?.Dispose(); Narrow?.Dispose(); Wide?.Dispose();
            Vertices = null; Narrow = null; Wide = null;
        }
    }
}
