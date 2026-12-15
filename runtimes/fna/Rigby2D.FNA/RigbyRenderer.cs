// SPDX-License-Identifier: MIT OR Apache-2.0
// Draws Rigby2D characters with FNA. Between Begin and End, Draw only records: vertices go into one
// array for the whole frame and consecutive batches with the same page, blend and sampler merge into
// one draw call, across characters. End (or Flush) uploads everything at once into a dynamic vertex
// and index buffer and issues the draws in order, so draw order is exactly the core's.
//
//   var renderer = new RigbyRenderer(GraphicsDevice);
//   renderer.Begin(Matrix.CreateOrthographicOffCenter(left, right, bottom, top, -1, 1));   // Y up
//   renderer.Draw(hero, Matrix.CreateTranslation(x, y, 0));
//   renderer.End();
//
// One RigbyRenderer serves one thread at a time: Draw appends to shared arrays, so two threads drawing
// through the same instance overwrite each other's vertices. Use one renderer per thread.

using System;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame
#else
namespace Rigby2D.Fna
#endif
{
    public sealed class RigbyRenderer : IDisposable
    {
        readonly GraphicsDevice device;
        readonly RigbyEffect effect;
#if RIGBY_MONOGAME
        readonly RigbyDeviceStates deviceStates;
#endif
        readonly RigbyBatcher batcher = new RigbyBatcher();
        DynamicVertexBuffer vertexBuffer;
        DynamicIndexBuffer indexBuffer, wideIndexBuffer;
        // Write positions in the GPU buffers: each flush appends after the last one (NoOverwrite)
        // and starts over with Discard only when a buffer is full, so the GPU never waits on us.
        int vertexOffset, indexOffset, wideIndexOffset;
        Matrix viewProjection;
        bool begun, disposed;

        /// <summary>Rasterizer state for every draw. The default draws both faces, so mirrored characters show.</summary>
        public RasterizerState RasterizerState = RasterizerState.CullNone;
        /// <summary>Depth and stencil state for every draw. The default ignores depth, like the editor.</summary>
        public DepthStencilState DepthStencilState = DepthStencilState.None;
        /// <summary>When set, replaces the atlas pages' samplers (for example to force point sampling).</summary>
        public SamplerState SamplerOverride;
        /// <summary>When set, replaces the slots' blend modes (for example additive for a glow pass).</summary>
        public BlendState BlendOverride;

        /// <summary>
        /// Characters with at most this many vertices (default 256) are moved on the CPU so that they
        /// share draw calls; larger ones are moved by the GPU, one draw call each at least. 0 leaves
        /// every transform to the GPU; int.MaxValue moves everything on the CPU.
        /// </summary>
        public int CpuTransformLimit
        {
            get => batcher.CpuTransformLimit;
            set => batcher.CpuTransformLimit = Math.Max(0, value);
        }

        /// <summary>
        /// Draw calls of the last Begin/End. A new draw call starts wherever the page, blend, sampler,
        /// alpha mode or GPU world matrix (characters over CpuTransformLimit) changes, and when a draw
        /// would reach past 65,535 vertices with 16-bit indices.
        /// </summary>
        public int DrawCalls { get; private set; }
        /// <summary>Vertices uploaded since the last Begin.</summary>
        public int VertexCount { get; private set; }
        /// <summary>Triangles drawn since the last Begin.</summary>
        public int TriangleCount { get; private set; }

        public RigbyRenderer(GraphicsDevice device)
        {
            this.device = device ?? throw new ArgumentNullException(nameof(device));
            effect = new RigbyEffect(device);
#if RIGBY_MONOGAME
            deviceStates = RigbyDeviceStates.For(device);
#endif
        }

        /// <summary>
        /// For the CPU tests only: a renderer with no device and no effect, so the Begin, Draw, End and
        /// Dispose bookkeeping can be checked without a GPU. Anything that would reach the GPU throws.
        /// </summary>
        internal RigbyRenderer()
        {
        }

        /// <summary>The shared blend descriptor for a Rigby2D mode. Use the device overload
        /// when binding directly on MonoGame, especially across device recreation.</summary>
#if RIGBY_MONOGAME
        internal static BlendState BlendStateFor(Rigby2D.Blend blend) => RigbyBatcher.BlendFor(blend);
#else
        public static BlendState BlendStateFor(Rigby2D.Blend blend) => RigbyBatcher.BlendFor(blend);
#endif

        /// <summary>Returns the runtime's borrowed state for this device. Do not dispose it.</summary>
        public static BlendState BlendStateFor(GraphicsDevice device, Rigby2D.Blend blend)
        {
            if (device == null) throw new ArgumentNullException(nameof(device));
#if RIGBY_MONOGAME
            return RigbyDeviceStates.For(device).Blend(RigbyBatcher.BlendFor(blend));
#else
            return RigbyBatcher.BlendFor(blend);
#endif
        }

        void SetBlend(BlendState blend)
        {
#if RIGBY_MONOGAME
            device.BlendState = deviceStates.Blend(blend);
#else
            device.BlendState = blend;
#endif
        }

        void SetSampler(SamplerState sampler)
        {
#if RIGBY_MONOGAME
            device.SamplerStates[0] = deviceStates.Sampler(sampler);
#else
            device.SamplerStates[0] = sampler;
#endif
        }

        /// <summary>Starts a frame (or a group of draws). viewProjection maps world units to clip space.</summary>
        public void Begin(Matrix viewProjection)
        {
            ThrowIfDisposed();
            if (begun) throw new InvalidOperationException("Begin was called twice: call End first.");
            this.viewProjection = viewProjection;
            DrawCalls = VertexCount = TriangleCount = 0;
            begun = true;
        }

        /// <summary>Records a character at its own origin.</summary>
        public void Draw(RigbyCharacter character)
        {
            if (character == null) throw new ArgumentNullException(nameof(character));
            Draw(character.Mesh, character.Skeleton, Matrix.Identity, true);
        }

        /// <summary>
        /// Records a character moved by world: on the CPU up to CpuTransformLimit vertices, so it can
        /// share a draw call with its neighbours, and by the GPU for larger characters.
        /// </summary>
        public void Draw(RigbyCharacter character, Matrix world)
        {
            if (character == null) throw new ArgumentNullException(nameof(character));
            Draw(character.Mesh, character.Skeleton, world, world == Matrix.Identity);
        }

        /// <summary>
        /// Records a frozen CPU snapshot between Begin and End. The existing
        /// batching and CPU/GPU world-transform policy still apply, so compatible
        /// small instances can share draws. No pose evaluation or mesh build occurs.
        /// </summary>
        public void DrawFrozen(RigbyFrozenMesh mesh, Matrix world)
        {
            ThrowIfDisposed();
            if (!begun) throw new InvalidOperationException("Draw was called outside Begin/End.");
            if (mesh == null) throw new ArgumentNullException(nameof(mesh));
            mesh.Record(batcher, SamplerOverride, BlendOverride, world, world == Matrix.Identity);
        }

        /// <summary>
        /// Draws persistent geometry without a per-frame upload. Flushes preceding dynamic draws
        /// before drawing in place, preserving transparent submission order. Unlike the CPU path,
        /// this path does not merge separate instances into one draw: choose it explicitly.
        /// VertexCount retains its existing meaning (vertices uploaded during the frame).
        /// DrawCalls and TriangleCount include resident geometry. Atlas page, PMA and
        /// sampler tables are read at draw time; keep their resources alive.
        /// </summary>
        public void DrawFrozenGpu(RigbyFrozenGpuMesh mesh, Matrix world)
        {
            ThrowIfDisposed();
            if (!begun) throw new InvalidOperationException("Draw was called outside Begin/End.");
            if (mesh == null) throw new ArgumentNullException(nameof(mesh));
            mesh.Validate(device);
            if (mesh.Draws.Length == 0) return;
            // Do not reorder later dynamic geometry around this immediate draw.
            Flush();
            try
            {
                device.RasterizerState = RasterizerState;
                device.DepthStencilState = DepthStencilState;
                device.SetVertexBuffer(mesh.Vertices);
                effect.WorldViewProjection = world == Matrix.Identity ? viewProjection : world * viewProjection;
                var skeleton = mesh.Skeleton;
                foreach (var draw in mesh.Draws)
                {
                    int page = draw.Page;
                    if ((uint)page >= (uint)skeleton.Pages.Length || skeleton.Pages[page] == null) continue;
                    device.Indices = draw.Wide ? mesh.Wide : mesh.Narrow;
                    SetBlend(BlendOverride ?? RigbyBatcher.BlendFor(draw.Blend));
                    effect.Texture = skeleton.Pages[page];
                    effect.PremultipliedAlpha = skeleton.PremultipliedAlpha[page];
                    effect.CurrentTechnique.Passes[0].Apply();
                    SetSampler(SamplerOverride ?? skeleton.Samplers[page]);
                    int primitives = draw.Count / 3;
                    DrawIndexed(draw.BaseVertex, draw.NumVertices, draw.Start, primitives);
                    DrawCalls++;
                    TriangleCount += primitives;
                }
            }
            finally
            {
                device.SetVertexBuffer(null);
                device.Indices = null;
            }
        }

        /// <summary>
        /// Draws a baked static chunk as one ordered stream of persistent commands.
        /// Each instance placement and its captured material state are already baked.
        /// Global sampler/blend overrides may replace the captured states for this
        /// call, but never reorder or merge the already recorded commands. The group
        /// world acts after baking; camera projection comes from Begin. This immediate
        /// draw flushes earlier dynamic commands and does not upload vertex/index data.
        /// </summary>
        public void DrawFrozenGroup(RigbyFrozenGpuGroup group, Matrix world)
        {
            ThrowIfDisposed();
            if (!begun) throw new InvalidOperationException("Draw was called outside Begin/End.");
            if (group == null) throw new ArgumentNullException(nameof(group));
            group.Validate(device);
            if (group.DrawCount == 0) return;
            Flush();
            try
            {
                device.RasterizerState = RasterizerState;
                device.DepthStencilState = DepthStencilState;
                device.SetVertexBuffer(group.Vertices);
                effect.WorldViewProjection = world == Matrix.Identity ? viewProjection : world * viewProjection;
                Texture2D texture = null;
                BlendState blend = null;
                SamplerState sampler = null;
                bool first = true, pma = false, wide = false;
                foreach (var cmd in group.Commands)
                {
                    var nextBlend = BlendOverride ?? cmd.Blend;
                    var nextSampler = SamplerOverride ?? cmd.Sampler;
                    if (first || !ReferenceEquals(blend, nextBlend))
                        SetBlend(blend = nextBlend);
                    if (first || wide != cmd.Wide)
                    {
                        wide = cmd.Wide;
                        device.Indices = wide ? group.Wide : group.Narrow;
                    }
                    // Apply only when shader parameters change. A sampler must
                    // be rebound after Apply because an effect pass may set it.
                    bool apply = first;
                    if (!ReferenceEquals(texture, cmd.Texture))
                    {
                        effect.Texture = texture = cmd.Texture;
                        apply = true;
                    }
                    if (first || pma != cmd.Pma)
                    {
                        effect.PremultipliedAlpha = pma = cmd.Pma;
                        apply = true;
                    }
                    if (apply) effect.CurrentTechnique.Passes[0].Apply();
                    if (apply || !ReferenceEquals(sampler, nextSampler))
                        SetSampler(sampler = nextSampler);
                    int primitives = cmd.IndexCount / 3;
                    DrawIndexed(cmd.BaseVertex,
                        cmd.NumVertices, cmd.StartIndex, primitives);
                    DrawCalls++;
                    TriangleCount += primitives;
                    first = false;
                }
            }
            finally
            {
                device.SetVertexBuffer(null);
                device.Indices = null;
            }
        }

        /// <summary>Records a composed scene in the stage's draw order, including all actor atlases.</summary>
        public void DrawScene(RigbyScene scene, Matrix world)
        {
            ThrowIfDisposed();
            if (!begun) throw new InvalidOperationException("Draw was called outside Begin/End.");
            if (scene == null) throw new ArgumentNullException(nameof(scene));
            scene.CheckAlive();
            batcher.Add(scene.Mesh, scene.Pages, scene.PremultipliedAlpha, scene.Samplers,
                SamplerOverride, BlendOverride, world, world == Matrix.Identity);
        }

        /// <summary>Records a mesh built from skeleton's data (MeshBuilder.Interleave must be true).</summary>
        public void Draw(MeshBuilder mesh, RigbySkeleton skeleton, Matrix world) => Draw(mesh, skeleton, world, world == Matrix.Identity);

        void Draw(MeshBuilder mesh, RigbySkeleton skeleton, in Matrix world, bool identity)
        {
            ThrowIfDisposed();
            if (!begun) throw new InvalidOperationException("Draw was called outside Begin/End.");
            if (mesh == null) throw new ArgumentNullException(nameof(mesh));
            if (skeleton == null) throw new ArgumentNullException(nameof(skeleton));
            batcher.Add(mesh, skeleton.Pages, skeleton.PremultipliedAlpha, skeleton.Samplers, SamplerOverride, BlendOverride, world, identity);
        }

        /// <summary>
        /// Draws what was recorded so far and keeps the frame open. Call it before drawing something
        /// else (a SpriteBatch, say) that must appear above the characters recorded until now.
        /// </summary>
        public void Flush()
        {
            ThrowIfDisposed();
            if (!begun) throw new InvalidOperationException("Flush was called outside Begin/End.");
            if (batcher.CommandCount == 0)
            {
                batcher.Clear();
                return;
            }
            try
            {
                DrawRecorded();
            }
            finally
            {
                // Whether or not the draws went through, the recorded frame is spent: a failed upload
                // (an invalid or disposed graphics resource, say) must not be drawn again by the next Flush.
                batcher.Clear();
                device?.SetVertexBuffer(null);
                if (device != null) device.Indices = null;
            }
        }

        // Uploads the recorded frame and issues its draw calls.
        void DrawRecorded()
        {
            if (device.GraphicsProfile == GraphicsProfile.Reach && batcher.WideIndexCount != 0)
                batcher.MakeNarrow();
            Upload(out int vertexStart, out int indexStart, out int wideIndexStart);

            device.RasterizerState = RasterizerState;
            device.DepthStencilState = DepthStencilState;
            device.SetVertexBuffer(vertexBuffer);

            // Change only what differs from the previous draw; Apply when an effect parameter changed.
            Texture2D texture = null;
            SamplerState sampler = null;
            BlendState blend = null;
            int world = -1;
            bool pma = false, wideBound = false, first = true;
            var commands = batcher.Commands;
            for (int c = 0; c < batcher.CommandCount; c++)
            {
                ref RigbyDrawCommand cmd = ref commands[c];
                if (first || !ReferenceEquals(blend, cmd.Blend)) SetBlend(blend = cmd.Blend);
                if (first || cmd.Wide != wideBound)
                {
                    wideBound = cmd.Wide;
                    device.Indices = wideBound ? wideIndexBuffer : indexBuffer;
                }
                bool apply = first;
                if (cmd.World != world)
                {
                    world = cmd.World;
                    effect.WorldViewProjection = world == 0 ? viewProjection : batcher.Worlds[world] * viewProjection;
                    apply = true;
                }
                if (!ReferenceEquals(texture, cmd.Texture))
                {
                    effect.Texture = texture = cmd.Texture;
                    apply = true;
                }
                if (first || pma != cmd.Pma)
                {
                    effect.PremultipliedAlpha = pma = cmd.Pma;
                    apply = true;
                }
                if (apply) effect.CurrentTechnique.Passes[0].Apply();
                // After Apply, which binds the effect's texture to sampler 0.
                if (apply || !ReferenceEquals(sampler, cmd.Sampler)) SetSampler(sampler = cmd.Sampler);
                first = false;

                int primitives = cmd.IndexCount / 3;
                DrawIndexed(vertexStart + cmd.BaseVertex, cmd.NumVertices,
                    (cmd.Wide ? wideIndexStart : indexStart) + cmd.StartIndex, primitives);
                DrawCalls++;
                TriangleCount += primitives;
            }
            VertexCount += batcher.VertexCount;
        }

        /// <summary>
        /// Draws everything recorded since Begin and ends the frame. The frame ends even when drawing
        /// throws, so Begin can start the next one.
        /// </summary>
        public void End()
        {
            ThrowIfDisposed();
            if (!begun) throw new InvalidOperationException("End was called without Begin.");
            try
            {
                Flush();
            }
            finally
            {
                begun = false;
            }
        }

        void ThrowIfDisposed()
        {
            // After Dispose the effect's native resources are gone: drawing would use freed memory.
            if (disposed) throw new ObjectDisposedException(nameof(RigbyRenderer));
        }

        // One SetData per buffer for the whole flush.
        void Upload(out int vertexStart, out int indexStart, out int wideIndexStart)
        {
            int vertices = batcher.VertexCount;
            if (vertexBuffer == null || vertexBuffer.VertexCount < vertices)
            {
                vertexBuffer?.Dispose();
                vertexBuffer = new DynamicVertexBuffer(device, RigbyVertex.Declaration, Capacity(vertices, 4096, RigbyVertex.SizeInBytes), BufferUsage.WriteOnly);
                vertexOffset = 0;
            }
            vertexStart = Reserve(ref vertexOffset, vertices, vertexBuffer.VertexCount, out SetDataOptions vertexOptions);
            vertexBuffer.SetData(vertexStart * RigbyVertex.SizeInBytes, batcher.Vertices, 0, vertices, RigbyVertex.SizeInBytes, vertexOptions);

            indexStart = 0;
            int indices = batcher.IndexCount;
            if (indices > 0)
            {
                if (indexBuffer == null || indexBuffer.IndexCount < indices)
                {
                    indexBuffer?.Dispose();
                    indexBuffer = new DynamicIndexBuffer(device, IndexElementSize.SixteenBits, Capacity(indices, 6144, 2), BufferUsage.WriteOnly);
                    indexOffset = 0;
                }
                indexStart = Reserve(ref indexOffset, indices, indexBuffer.IndexCount, out SetDataOptions options);
                indexBuffer.SetData(indexStart * 2, batcher.Indices, 0, indices, options);
            }

            wideIndexStart = 0;
            int wide = batcher.WideIndexCount;
            if (wide > 0)
            {
                if (device.GraphicsProfile == GraphicsProfile.Reach)
                    throw new NotSupportedException("A wide index command reached the Reach upload path without being partitioned.");
                if (wideIndexBuffer == null || wideIndexBuffer.IndexCount < wide)
                {
                    wideIndexBuffer?.Dispose();
                    wideIndexBuffer = new DynamicIndexBuffer(device, IndexElementSize.ThirtyTwoBits, Capacity(wide, 6144, 4), BufferUsage.WriteOnly);
                    wideIndexOffset = 0;
                }
                wideIndexStart = Reserve(ref wideIndexOffset, wide, wideIndexBuffer.IndexCount, out SetDataOptions options);
                wideIndexBuffer.SetData(wideIndexStart * 4, batcher.WideIndices, 0, wide, options);
            }
        }

        // FNA keeps the XNA overload; MonoGame uses the modern overload.
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.AggressiveInlining)]
        void DrawIndexed(int baseVertex, int numVertices, int startIndex, int primitiveCount)
        {
#if RIGBY_MONOGAME
            device.DrawIndexedPrimitives(PrimitiveType.TriangleList, baseVertex, startIndex, primitiveCount);
#else
            device.DrawIndexedPrimitives(PrimitiveType.TriangleList, baseVertex, 0, numVertices, startIndex, primitiveCount);
#endif
        }

        // Appends count elements after offset, or starts the buffer over when they do not fit.
        static int Reserve(ref int offset, int count, int capacity, out SetDataOptions options)
        {
            if (offset + count > capacity)
            {
                offset = 0;
                options = SetDataOptions.Discard;
            }
            else options = offset == 0 ? SetDataOptions.Discard : SetDataOptions.NoOverwrite;
            int start = offset;
            offset += count;
            return start;
        }

        /// <summary>
        /// Elements to allocate for a buffer that must hold needed of them: room for about four frames of
        /// this size, so flushes append instead of discarding. Grows by doubling from minimum, never less
        /// than needed, and never more than fits in int.MaxValue bytes (FNA sizes and offsets buffers in
        /// bytes as int).
        /// </summary>
        /// <param name="needed">Elements this flush uploads.</param>
        /// <param name="minimum">Starting size, in elements.</param>
        /// <param name="elementSize">Bytes per element.</param>
        static int Capacity(int needed, int minimum, int elementSize)
        {
            long limit = int.MaxValue / elementSize;
            if (needed > limit)
                throw new NotSupportedException($"One flush needs {needed} elements of {elementSize} bytes, more than a GPU buffer can address: call Flush between groups of characters.");
            long size = minimum;
            while (size < (long)needed * 4 && size < limit) size *= 2;
            return (int)Math.Max(needed, Math.Min(size, limit));
        }

        /// <summary>Releases the effect and the GPU buffers. Further calls to Begin, Draw, Flush or End throw ObjectDisposedException.</summary>
        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            begun = false;
            batcher.Clear();
            effect?.Dispose();
            vertexBuffer?.Dispose();
            indexBuffer?.Dispose();
            wideIndexBuffer?.Dispose();
            vertexBuffer = null;
            indexBuffer = wideIndexBuffer = null;
        }
    }
}
