// SPDX-License-Identifier: MIT OR Apache-2.0
// Explicit static scene chunk. Bake the same CPU placement and ordered
// material batching that the dynamic renderer would use with its transform
// limit raised. No sorting by texture: transparent overlap must remain ordered.
// The result owns immutable geometry, borrows texture and render-state
// references, and never reads the source poses again.
//
// Rebuild and upload a new chunk when an individual placement or baked
// material changes. Move the entire chunk with the renderer's world matrix.
// This is deliberately separate from a freely movable shared FrozenMesh.

using System;
using System.Collections.Generic;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame
#else
namespace Rigby2D.Fna
#endif
{
    /// <summary>A captured mesh and its fixed affine placement within a chunk.</summary>
    public readonly struct RigbyFrozenInstance
    {
        /// <summary>The captured geometry to copy into the group.</summary>
        public readonly RigbyFrozenMesh Mesh;
        /// <summary>A finite affine transform from mesh space to group space.</summary>
        public readonly Matrix Placement;
        /// <summary>Optional replacement for the atlas page sampler at bake time.</summary>
        public readonly SamplerState SamplerOverride;
        /// <summary>Optional replacement for each batch blend mode at bake time.</summary>
        public readonly BlendState BlendOverride;

        /// <summary>Describes one static placement; Bake validates the matrix and captures its material state.</summary>
        public RigbyFrozenInstance(RigbyFrozenMesh mesh, Matrix placement,
            SamplerState samplerOverride = null, BlendState blendOverride = null)
        {
            Mesh = mesh ?? throw new ArgumentNullException(nameof(mesh));
            Placement = placement;
            SamplerOverride = samplerOverride;
            BlendOverride = blendOverride;
        }
    }

    /// <summary>Immutable CPU geometry and ordered commands for one static scene chunk.</summary>
    /// <remarks>
    /// Each placement duplicates its vertices in group space. In exchange, consecutive
    /// compatible materials can share a draw, and the uploaded group needs no per-frame
    /// geometry updates. Split large scenes into chunks so visibility and memory can be
    /// managed independently. Keep the CPU copy if GPU buffers must be recreated.
    /// </remarks>
    public sealed class RigbyFrozenGroup
    {
        internal readonly RigbyVertex[] Vertices;
        internal readonly short[] Narrow;
        internal readonly int[] Wide;
        internal readonly RigbyDrawCommand[] Commands;
        /// <summary>Number of placed vertices, including duplicates of a shared source mesh.</summary>
        public int VertexCount => Vertices.Length;
        /// <summary>Number of indices in complete, recorded triangles.</summary>
        public int IndexCount => Narrow.Length + Wide.Length;
        /// <summary>Number of ordered draw commands after consecutive compatible batches merge.</summary>
        public int DrawCount => Commands.Length;
        /// <summary>Vertex/index payload bytes; excludes command arrays, textures and object overhead.</summary>
        public long BufferBytes => (long)VertexCount * RigbyVertex.SizeInBytes + (long)Narrow.Length * 2 + (long)Wide.Length * 4;
        /// <summary>Minimum group-space vertex coordinates; meaningful only when HasFiniteBounds is true.</summary>
        public Vector3 Min { get; }
        /// <summary>Maximum group-space vertex coordinates; meaningful only when HasFiniteBounds is true.</summary>
        public Vector3 Max { get; }
        /// <summary>False for empty groups or non-finite vertex positions: do not frustum-cull using these bounds.</summary>
        public bool HasFiniteBounds { get; }

        RigbyFrozenGroup(RigbyBatcher b)
        {
            Vertices = new RigbyVertex[b.VertexCount];
            Narrow = new short[b.IndexCount];
            Wide = new int[b.WideIndexCount];
            Commands = new RigbyDrawCommand[b.CommandCount];
            Array.Copy(b.Vertices, Vertices, Vertices.Length);
            Array.Copy(b.Indices, Narrow, Narrow.Length);
            Array.Copy(b.WideIndices, Wide, Wide.Length);
            Array.Copy(b.Commands, Commands, Commands.Length);
            // Bounds are conservative: include even vertices that belong to
            // skipped or incomplete batches. Do not silently drop primitives.
            var min = new Vector3(float.PositiveInfinity);
            var max = new Vector3(float.NegativeInfinity);
            bool finite = Vertices.Length > 0;
            foreach (var vertex in Vertices)
            {
                var p = vertex.Position;
                finite &= Finite(p.X) && Finite(p.Y) && Finite(p.Z);
                min = Vector3.Min(min, p);
                max = Vector3.Max(max, p);
            }
            Min = min; Max = max; HasFiniteBounds = finite;
            foreach (var cmd in Commands)
            {
                if (cmd.Texture == null || cmd.Sampler == null || cmd.Blend == null)
                    throw new ArgumentException("A static chunk contains an incomplete material.");
            }
        }

        static bool Finite(float v) => !float.IsNaN(v) && !float.IsInfinity(v);

        // Restrict baking to affine 2.5D placements. Projection belongs in
        // Begin, not in these vertex transforms. Match the batcher's actual
        // arithmetic; do not compose the placement into skeletal matrices.
        static void ValidatePlacement(in Matrix m)
        {
            if (m.M14 != 0 || m.M24 != 0 || m.M34 != 0 || m.M44 != 1 ||
                !Finite(m.M11) || !Finite(m.M12) || !Finite(m.M13) ||
                !Finite(m.M21) || !Finite(m.M22) || !Finite(m.M23) ||
                !Finite(m.M31) || !Finite(m.M32) || !Finite(m.M33) ||
                !Finite(m.M41) || !Finite(m.M42) || !Finite(m.M43))
                throw new ArgumentException("Frozen group placements must be finite affine matrices.");
        }

        /// <summary>
        /// Bake in enumeration order, including per-instance material overrides.
        /// Missing pages are omitted at bake time. The actual texture/sampler/blend
        /// references and PMA flag are captured; later atlas table changes require
        /// a new group. The caller retains ownership of these resources.
        /// </summary>
        public static RigbyFrozenGroup Bake(IEnumerable<RigbyFrozenInstance> instances)
        {
            if (instances == null) throw new ArgumentNullException(nameof(instances));
            // Reuse the normal ordered batcher, but bake all affine placements
            // on the CPU. No per-instance world matrices remain in the commands.
            // Projection and the group world transform are still applied at draw time.
            var b = new RigbyBatcher { CpuTransformLimit = int.MaxValue };
            foreach (var item in instances)
            {
                if (item.Mesh == null) throw new ArgumentException("A frozen group entry has no mesh.", nameof(instances));
                ValidatePlacement(item.Placement);
                // The original batcher sizes its arrays with int offsets and
                // doubles capacity. Reject impossible chunks before copying.
                if ((long)b.VertexCount + item.Mesh.VertexCount > int.MaxValue / RigbyVertex.SizeInBytes ||
                    (long)b.IndexCount + b.WideIndexCount + item.Mesh.IndexCount > int.MaxValue / 4)
                    throw new NotSupportedException("Static chunk exceeds supported buffer size; split it into smaller chunks.");
                item.Mesh.Record(b, item.SamplerOverride, item.BlendOverride, item.Placement, item.Placement == Matrix.Identity);
            }
            return new RigbyFrozenGroup(b);
        }

        /// <summary>Creates persistent vertex/index buffers on the owning graphics thread.</summary>
        public RigbyFrozenGpuGroup Upload(GraphicsDevice device) => new RigbyFrozenGpuGroup(device, this);
    }

    /// <summary>
    /// Persistent buffers belonging to one graphics device. Dispose on its
    /// graphics thread. Atlas textures and material state are borrowed, not owned.
    /// Retain the CPU group if the application needs to recreate buffers after reset.
    /// </summary>
    public sealed class RigbyFrozenGpuGroup : IDisposable
    {
        internal readonly GraphicsDevice Device;
        internal readonly RigbyDrawCommand[] Commands;
        internal VertexBuffer Vertices;
        internal IndexBuffer Narrow, Wide;
        /// <summary>Number of vertices uploaded at creation.</summary>
        public int VertexCount { get; }
        /// <summary>Number of ordered draw commands.</summary>
        public int DrawCount => Commands.Length;
        /// <summary>Vertex/index payload bytes; excludes textures and driver overhead.</summary>
        public long BufferBytes { get; }
        /// <summary>True after this object has released its owned buffers.</summary>
        public bool IsDisposed { get; private set; }

        internal RigbyFrozenGpuGroup(GraphicsDevice device, RigbyFrozenGroup source)
        {
            Device = device ?? throw new ArgumentNullException(nameof(device));
            // Commands are immutable within the runtime and can be shared with
            // the CPU snapshot. The GPU object retains no CPU vertex/index arrays.
            var vertices = source.Vertices;
            var narrow = source.Narrow;
            var wide = source.Wide;
            Commands = source.Commands;
            if (wide.Length > 0 && device.GraphicsProfile == GraphicsProfile.Reach)
            {
                var packed = new RigbyNarrower<RigbyDrawCommand>();
                packed.Convert(vertices, narrow, wide, Commands, Commands.Length);
                vertices = RigbyNarrower<RigbyDrawCommand>.Used(packed.Vertices, packed.VertexCount);
                narrow = RigbyNarrower<RigbyDrawCommand>.Used(packed.Indices, packed.IndexCount);
                Commands = RigbyNarrower<RigbyDrawCommand>.Used(packed.Commands, packed.CommandCount);
                wide = Array.Empty<int>();
            }
            VertexCount = vertices.Length;
            BufferBytes = (long)VertexCount * RigbyVertex.SizeInBytes + (long)narrow.Length * 2 + (long)wide.Length * 4;
            ValidateResources();
            try
            {
                if (VertexCount > 0)
                {
                    Vertices = new VertexBuffer(device, RigbyVertex.Declaration, VertexCount, BufferUsage.WriteOnly);
                    Vertices.SetData(vertices);
                }
                if (narrow.Length > 0)
                {
                    Narrow = new IndexBuffer(device, IndexElementSize.SixteenBits, narrow.Length, BufferUsage.WriteOnly);
                    Narrow.SetData(narrow);
                }
                if (wide.Length > 0)
                {
                    Wide = new IndexBuffer(device, IndexElementSize.ThirtyTwoBits, wide.Length, BufferUsage.WriteOnly);
                    Wide.SetData(wide);
                }
            }
            // Release any partially created buffers on failure; material
            // resources are borrowed and are never disposed by this object.
            catch { Dispose(); throw; }
        }

        void ValidateResources()
        {
            foreach (var cmd in Commands)
            {
                if (cmd.Texture.IsDisposed || cmd.Sampler.IsDisposed || cmd.Blend.IsDisposed)
                    throw new ObjectDisposedException("Frozen group material");
                if (!ReferenceEquals(cmd.Texture.GraphicsDevice, Device))
                    throw new InvalidOperationException("Frozen group texture belongs to another graphics device.");
            }
        }

        internal void Validate(GraphicsDevice device)
        {
            if (IsDisposed || (Vertices != null && Vertices.IsDisposed) ||
                (Narrow != null && Narrow.IsDisposed) || (Wide != null && Wide.IsDisposed))
                throw new ObjectDisposedException(nameof(RigbyFrozenGpuGroup));
            if (!ReferenceEquals(Device, device))
                throw new InvalidOperationException("Frozen group belongs to another graphics device.");
            // Check before flushing earlier dynamic submissions, so invalid
            // borrowed resources cannot silently partially draw this chunk.
            ValidateResources();
        }

        /// <summary>Releases owned GPU buffers; does not release atlas textures or material states.</summary>
        public void Dispose()
        {
            if (IsDisposed) return;
            IsDisposed = true;
            Vertices?.Dispose(); Narrow?.Dispose(); Wide?.Dispose();
            Vertices = null; Narrow = null; Wide = null;
        }
    }
}
