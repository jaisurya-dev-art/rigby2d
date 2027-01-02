// SPDX-License-Identifier: MIT OR Apache-2.0
// Turns a posed skeleton into textured triangles for an engine to draw: regions and meshes in draw
// order, mapped into atlas pages, masked by clipping attachments, split into batches by atlas page
// and blend mode. Matches the reference WebGL renderer (src/webgl/renderer.js) and the Rust
// RenderOutput, but writes one shared vertex buffer with an index range per batch, so an engine
// can upload a single mesh with one sub-mesh per batch. Buffers are reused: no garbage per frame.

using System;
using System.Collections.Generic;

namespace Rigby2D
{
    /// <summary>Atlas regions by skeleton image name id.</summary>
    public sealed class RegionLookup
    {
        readonly RegionUv[] regions;
        readonly bool[] has;
        readonly float[] cornerUvs;

        public RegionLookup(SkeletonData sk, Atlas atlas)
        {
            var map = atlas.Lookup();
            regions = new RegionUv[sk.Names.Count];
            has = new bool[sk.Names.Count];
            cornerUvs = new float[8 * sk.Names.Count];
            for (int i = 0; i < sk.Names.Count; i++)
                if (map.TryGetValue(sk.Names[i], out var r))
                {
                    regions[i] = r;
                    has[i] = true;
                    // Store the same four Map evaluations in the same order used by a quad.
                    // FlipV remains a property of the builder and is applied at emission.
                    int offset = 8 * i;
                    SetCornerUv(r, r.TrimU0, r.TrimV0, offset);
                    SetCornerUv(r, r.TrimU1, r.TrimV0, offset + 2);
                    SetCornerUv(r, r.TrimU1, r.TrimV1, offset + 4);
                    SetCornerUv(r, r.TrimU0, r.TrimV1, offset + 6);
                }
        }

        void SetCornerUv(in RegionUv region, double u, double v, int offset)
        {
            region.Map(u, v, out double mappedU, out double mappedV);
            cornerUvs[offset] = (float)mappedU;
            cornerUvs[offset + 1] = (float)mappedV;
        }

        // Called only for an image already returned by TryGet on this lookup.
        internal void CopyCornerUvs(int image, float[] destination) =>
            Array.Copy(cornerUvs, 8 * image, destination, 0, 8);

        internal bool HasRegion(int image) => image >= 0 && image < has.Length && has[image];

        internal ref readonly RegionUv RegionAt(int image) => ref regions[image];

        // Only the builder reads this construction-time UV snapshot.
        internal float[] CornerUvData => cornerUvs;

        public bool TryGet(int image, out RegionUv region)
        {
            if (image >= 0 && image < has.Length && has[image])
            {
                region = regions[image];
                return true;
            }
            region = default;
            return false;
        }

        /// <summary>Images the skeleton's region and mesh attachments use that have no atlas region.</summary>
        public List<string> Missing(SkeletonData sk)
        {
            var used = new SortedSet<int>();
            void Visit(Attachment a)
            {
                if (a.Kind != AttachmentKind.Region && a.Kind != AttachmentKind.Mesh && a.Kind != AttachmentKind.LinkedMesh) return;
                if (a.Sequence != null)
                    foreach (int f in a.Sequence.Frames) used.Add(f);
                else used.Add(a.Image);
            }
            foreach (var slot in sk.Slots)
            foreach (var a in slot.Attachments)
                Visit(a);
            foreach (var skin in sk.Skins)
            foreach (var e in skin.Slots)
            foreach (var a in e.Value)
                Visit(a);
            var output = new List<string>();
            foreach (int i in used)
                if (!TryGet(i, out _)) output.Add(sk.Name(i));
            return output;
        }
    }

    /// <summary>Triangles that share an atlas page and a blend mode, in draw order: indices [IndexStart, IndexStart + IndexCount).</summary>
    public struct MeshBatch
    {
        /// <summary>Which skeleton's atlas Page belongs to: the source given to Append (0 for Build).</summary>
        public int Source;
        public int Page;
        public Blend Blend;
        public int IndexStart, IndexCount;
    }

    /// <summary>Reusable geometry output (its buffers are kept between frames).</summary>
    public sealed class MeshBuilder
    {
        /// <summary>Vertex count of the last build.</summary>
        public int VertexCount;
        /// <summary>World positions, 2 per vertex, Y up.</summary>
        public float[] Positions = new float[256];
        /// <summary>Page UVs, 2 per vertex, 0..1 with v down (flip for engines with v up).</summary>
        public float[] Uvs = new float[256];
        /// <summary>Light color (straight alpha), 4 per vertex: slot tint × attachment color × build tint.</summary>
        public float[] Colors = new float[512];
        /// <summary>Dark color for two-color tint (rgb), 4 per vertex; a = 1 when the slot has one.</summary>
        public float[] Darks = new float[512];
        public int IndexCount;
        public int[] Indices = new int[384];
        public readonly List<MeshBatch> Batches = new List<MeshBatch>();

        /// <summary>Bounds of the last build (world units, Y up); empty when nothing was drawn.</summary>
        public float MinX, MinY, MaxX, MaxY;

        /// <summary>Interleaved output for engines that upload one vertex buffer: when on, the separate
        /// arrays are left empty and Interleaved holds InterleavedStride 32-bit words per vertex
        /// (28 bytes): x, y, 0 as floats (scaled by ScaleX / ScaleY), the light color as 4 bytes
        /// (r, g, b, a, 0..255), u, v as floats (v flipped when FlipV), and the dark color as 4 bytes
        /// (r, g, b, and 255 when the slot has one). Floats are stored by their bits, so the buffer
        /// copies to the GPU as it is.</summary>
        public bool Interleave;
        public const int InterleavedStride = 7;
        public int[] Interleaved = new int[7 * 64];
        public float ScaleX = 1f, ScaleY = 1f;
        public bool FlipV;

        int source;
        readonly Clipper.MaskBuffer scratchP = new Clipper.MaskBuffer();
        readonly List<double> scratchUv = new List<double>();
        readonly List<double> clipP = new List<double>(), clipUv = new List<double>();
        readonly List<int> clipT = new List<int>();
        readonly Clipper clipper = new Clipper();
        static readonly int[] Quad = { 0, 1, 2, 0, 2, 3 };

        /// <summary>Builds the geometry of pose. tint multiplies every color.</summary>
        public void Build(SkeletonPose pose, RegionLookup lookup, Color4 tint)
        {
            Clear();
            Append(pose, lookup, tint, pose.DrawOrder, pose.DrawOrder.Length, 0);
        }

        /// <summary>Empties the output before a series of Appends.</summary>
        public void Clear()
        {
            VertexCount = 0;
            IndexCount = 0;
            Batches.Clear();
            MinX = MinY = float.PositiveInfinity;
            MaxX = MaxY = float.NegativeInfinity;
        }

        /// <summary>Adds the geometry of some slots of pose (slots, in draw order) after what is already built. Several skeletons can be layered this way (a scene's stage and characters); source tells their atlases apart in the batches.</summary>
        public void Append(SkeletonPose pose, RegionLookup lookup, Color4 tint, int[] slots, int slotCount, int source)
        {
            this.source = source;
            var sk = pose.Data;
            bool clipping = false;
            int clipEnd = -1;
            for (int s = 0; s < slotCount; s++)
            {
                int i = slots[s];
                if (i < 0 || i >= sk.Slots.Count) continue;
                var att = pose.SlotAttachment(i);
                if (att != null)
                {
                    switch (att.Kind)
                    {
                        case AttachmentKind.Clipping:
                            var vertices = att.Vertices;
                            bool rigid = vertices != null && !vertices.IsWeighted &&
                                Math.Abs(pose.World[sk.Slots[i].Bone].Determinant) > 1e-12 &&
                                !pose.Deform.ContainsKey(SkeletonPose.DeformKey(i, att.Name));
                            scratchP.Select(rigid ? vertices.Plain : null);
                            pose.WorldVertices(i, att, scratchP);
                            clipper.SetPolygon(scratchP, att.Inverse);
                            clipping = true;
                            clipEnd = att.End == i ? -1 : att.End; // ending at its own slot: to the end
                            break;
                        case AttachmentKind.Region:
                            if (Interleave && !clipping)
                                DrawRegion(pose, sk.Slots[i], i, att, lookup, tint);
                            else DrawAttachment(pose, sk, i, att, lookup, tint, clipping);
                            break;
                        case AttachmentKind.Mesh:
                        case AttachmentKind.LinkedMesh:
                            DrawAttachment(pose, sk, i, att, lookup, tint, clipping);
                            break;
                    }
                }
                if (clipping && clipEnd == i) clipping = false;
            }
        }

        /// <summary>Atlas UVs of a mesh for one image: they never change, so they are worked out once.</summary>
        sealed class UvCache
        {
            public int Image;
            public float[] Uv;
        }

        readonly Dictionary<Attachment, UvCache> uvCache = new Dictionary<Attachment, UvCache>();
        double[] world = new double[64];
        readonly double[] quad = new double[8];
        readonly float[] quadUv = new float[8];

        float[] MeshUvs(Attachment source, int image, in RegionUv entry)
        {
            if (uvCache.TryGetValue(source, out var c) && c.Image == image) return c.Uv;
            var meshUvs = source.Uvs ?? new double[0];
            var uv = new float[meshUvs.Length & ~1];
            for (int k = 0; k + 1 < meshUvs.Length; k += 2)
            {
                entry.Map(meshUvs[k], meshUvs[k + 1], out double pu, out double pv);
                uv[k] = (float)pu;
                uv[k + 1] = (float)pv;
            }
            uvCache[source] = new UvCache { Image = image, Uv = uv };
            return uv;
        }

        // Fast region dispatch has the same lookup, alpha and tint semantics
        // as DrawAttachment, but no linked-mesh resolution or scratch buffers.
        void DrawRegion(SkeletonPose pose, SlotData slot, int i, Attachment att, RegionLookup lookup, in Color4 tint)
        {
            int image = pose.ImageOf(i, att);
            if (!lookup.HasRegion(image)) return;
            ref readonly var entry = ref lookup.RegionAt(image);
            var c = pose.Color[i];
            var ac = att.Color;
            float la = (float)(c.A * ac.A * tint.A);
            if (la <= 0f) return;
            float lr = (float)(c.R * ac.R * tint.R), lg = (float)(c.G * ac.G * tint.G), lb = (float)(c.B * ac.B * tint.B);
            int dark = 0;
            if (pose.HasDark[i])
            {
                var d = pose.Dark[i];
                dark = Pack((float)d.R, (float)d.G, (float)d.B, 1f);
            }
            // The slot and its bone index are already available here. Reuse the
            // local offset cache directly, but compose with the current bone world
            // matrix on every build, just as AttachmentWorldCached does.
            var m = pose.World[slot.Bone].Mul(att.OffsetMatrix());
            EmitRegion(entry, slot.Blend, m, att.Width, att.Height, lookup.CornerUvData, image * 8, Pack(lr, lg, lb, la), dark);
        }

        void DrawAttachment(SkeletonPose pose, SkeletonData sk, int i, Attachment att, RegionLookup lookup, Color4 tint, bool clipping)
        {
            bool isRegion = att.Kind == AttachmentKind.Region;
            var source = isRegion ? att : sk.MeshSource(i, att, pose.Skin);
            if (source == null) return;
            int image = pose.ImageOf(i, att.Kind == AttachmentKind.Mesh ? source : att);
            if (!lookup.HasRegion(image)) return;
            ref readonly var entry = ref lookup.RegionAt(image);
            var c = pose.Color[i];
            var ac = att.Color;
            float lr = (float)(c.R * ac.R * tint.R), lg = (float)(c.G * ac.G * tint.G), lb = (float)(c.B * ac.B * tint.B), la = (float)(c.A * ac.A * tint.A);
            if (la <= 0f) return; // invisible: skip the geometry
            float dr = 0, dg = 0, db = 0, da = 0;
            if (pose.HasDark[i])
            {
                var d = pose.Dark[i];
                dr = (float)d.R;
                dg = (float)d.G;
                db = (float)d.B;
                da = 1f;
            }
            var blend = sk.Slots[i].Blend;
            double[] pos;
            float[] uvs;
            int n;
            int[] triangles;
            int triCount;
            if (isRegion)
            {
                // The packed (trimmed) part of the image, as corners of the attachment quad.
                var m = pose.AttachmentWorldCached(i, att);
                double hw = att.Width / 2.0, hh = att.Height / 2.0;
                Corner(m, entry.TrimU0, entry.TrimV0, hw, hh, att, 0);
                Corner(m, entry.TrimU1, entry.TrimV0, hw, hh, att, 1);
                Corner(m, entry.TrimU1, entry.TrimV1, hw, hh, att, 2);
                Corner(m, entry.TrimU0, entry.TrimV1, hw, hh, att, 3);
                lookup.CopyCornerUvs(image, quadUv);
                pos = quad;
                uvs = quadUv;
                n = 4;
                triangles = Quad;
                triCount = 6;
            }
            else
            {
                if (source.Kind != AttachmentKind.Mesh) return;
                // Direct emission is useful for larger weighted meshes with complete
                // UVs and no deform, clipping or V flip. Small meshes and other cases
                // retain the general path: the threshold is a measured trade-off,
                // not a requirement of the mesh format.
                if (Interleave && !clipping && !FlipV && source.Vertices?.Weighted is Weight[][] weights && weights.Length >= 64)
                {
                    int deformName = att.Kind == AttachmentKind.LinkedMesh && att.Deform ? att.Parent : att.Name;
                    if (!pose.Deform.TryGetValue(SkeletonPose.DeformKey(i, deformName), out var deform) || deform == null)
                    {
                        uvs = MeshUvs(source, image, entry);
                        if (uvs.Length / 2 >= weights.Length)
                        {
                            EmitWeighted(entry.Page, blend, pose.World, weights, uvs, source.Triangles,
                                         Pack(lr, lg, lb, la), Pack(dr, dg, db, da));
                            return;
                        }
                    }
                }
                int count = pose.WorldVertices(i, att, ref world);
                pos = world;
                n = count / 2;
                uvs = MeshUvs(source, image, entry);
                triangles = source.Triangles;
                triCount = triangles.Length;
            }
            if (clipping)
            {
                scratchP.Clear();
                scratchUv.Clear();
                for (int k = 0; k < n; k++)
                {
                    scratchP.Add(pos[2 * k]);
                    scratchP.Add(pos[2 * k + 1]);
                    scratchUv.Add(2 * k + 1 < uvs.Length ? uvs[2 * k] : 0.0);
                    scratchUv.Add(2 * k + 1 < uvs.Length ? uvs[2 * k + 1] : 0.0);
                }
                clipP.Clear();
                clipUv.Clear();
                clipT.Clear();
                clipper.Clip(scratchP, scratchUv, triangles, triCount, clipP, clipUv, clipT);
                if (clipT.Count == 0) return;
                int cn = clipP.Count / 2;
                if (clipPos.Length < clipP.Count) clipPos = new double[clipP.Count * 2];
                if (clipUvF.Length < clipUv.Count) clipUvF = new float[clipUv.Count * 2];
                if (clipTri.Length < clipT.Count) clipTri = new int[clipT.Count * 2];
                for (int k = 0; k < clipP.Count; k++) clipPos[k] = clipP[k];
                for (int k = 0; k < clipUv.Count; k++) clipUvF[k] = (float)clipUv[k];
                for (int k = 0; k < clipT.Count; k++) clipTri[k] = clipT[k];
                Emit(entry.Page, blend, clipPos, clipUvF, cn, clipTri, clipT.Count, lr, lg, lb, la, dr, dg, db, da);
            }
            else Emit(entry.Page, blend, pos, uvs, n, triangles, triCount, lr, lg, lb, la, dr, dg, db, da);
        }

        double[] clipPos = new double[0];
        float[] clipUvF = new float[0];
        int[] clipTri = new int[0];

        // The builder normally writes every point to a scratch double array and immediately
        // reads it back to encode an interleaved vertex. This path keeps the exact arithmetic
        // and accumulation order, then encodes each point directly in the public output.
        void EmitWeighted(int page, Blend blend, Affine[] worldMatrices, Weight[][] weights,
                          float[] uvs, int[] triangles, int light, int dark)
        {
            int n = weights.Length, baseVertex = VertexCount;
            bool continues = Batches.Count > 0 && Batches[Batches.Count - 1].Source == source
                && Batches[Batches.Count - 1].Page == page && Batches[Batches.Count - 1].Blend == blend;
            if (!continues) Batches.Add(new MeshBatch { Source = source, Page = page, Blend = blend, IndexStart = IndexCount, IndexCount = 0 });
            int need = (baseVertex + n) * InterleavedStride;
            if (Interleaved.Length < need) Array.Resize(ref Interleaved, Math.Max(need, Interleaved.Length * 2));
            var output = Interleaved;
            float sx = ScaleX, sy = ScaleY;
            float minX = MinX, minY = MinY, maxX = MaxX, maxY = MaxY;
            int word = baseVertex * InterleavedStride;
            for (int k = 0, p = 0; k < n; k++, p += 2, word += InterleavedStride)
            {
                double x = 0.0, y = 0.0;
                var vertex = weights[k];
                for (int q = 0; q < vertex.Length; q++)
                {
                    ref var wt = ref vertex[q];
                    if ((uint)wt.Bone >= (uint)worldMatrices.Length) continue;
                    ref var m = ref worldMatrices[wt.Bone];
                    double bx = wt.X, by = wt.Y;
                    x += (m.A * bx + m.C * by + m.Tx) * wt.W;
                    y += (m.B * bx + m.D * by + m.Ty) * wt.W;
                }
                float px = (float)x, py = (float)y;
                if (px < minX) minX = px;
                if (px > maxX) maxX = px;
                if (py < minY) minY = py;
                if (py > maxY) maxY = py;
                output[word + 6] = dark;
                output[word + 5] = FloatBits.ToInt(uvs[p + 1]);
                output[word + 4] = FloatBits.ToInt(uvs[p]);
                output[word + 3] = light;
                output[word + 2] = 0;
                output[word + 1] = FloatBits.ToInt(py * sy);
                output[word] = FloatBits.ToInt(px * sx);
            }
            MinX = minX;
            MinY = minY;
            MaxX = maxX;
            MaxY = maxY;
            VertexCount += n;
            AddTriangles(triangles, triangles.Length, n, baseVertex);
        }

        // Unlike the general emitter, this path needs neither scratch positions
        // nor a UV copy or per-triangle validation: all indices are fixed. It is
        // used only for unclipped interleaved regions; the other path handles
        // separate arrays and clipping. Preserve the TL/TR/BR/BL vertex order,
        // unscaled bounds, float conversion and batch order of the general emitter.
        void EmitRegion(in RegionUv entry, Blend blend, Affine m, double width, double height,
                        float[] uv, int u, int light, int dark)
        {
            int baseVertex = VertexCount;
            int last = Batches.Count - 1;
            MeshBatch batch = last >= 0 ? Batches[last] : default;
            if (last < 0 || batch.Source != source || batch.Page != entry.Page || batch.Blend != blend)
            {
                batch = new MeshBatch { Source = source, Page = entry.Page, Blend = blend, IndexStart = IndexCount };
                Batches.Add(batch);
                last++;
            }
            int need = (baseVertex + 4) * InterleavedStride;
            if (Interleaved.Length < need) Array.Resize(ref Interleaved, Math.Max(need, Interleaved.Length * 2));
            var o = Interleaved;
            int w = baseVertex * InterleavedStride;
            double hw = width / 2.0, hh = height / 2.0;
            double lx0 = -hw + entry.TrimU0 * width, lx1 = -hw + entry.TrimU1 * width;
            double ly0 = hh - entry.TrimV0 * height, ly1 = hh - entry.TrimV1 * height;
            // These eight products are exactly the individual products from
            // Affine.Apply. Do not regroup either of the subsequent sums.
            double ax0 = m.A * lx0, ax1 = m.A * lx1, bx0 = m.B * lx0, bx1 = m.B * lx1;
            double cy0 = m.C * ly0, cy1 = m.C * ly1, dy0 = m.D * ly0, dy1 = m.D * ly1;
            float sx = ScaleX, sy = ScaleY;
            bool flip = FlipV;
            float minX = MinX, minY = MinY, maxX = MaxX, maxY = MaxY;
            {
                float x = (float)(ax0 + cy0 + m.Tx), y = (float)(bx0 + dy0 + m.Ty);
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                o[w + 6] = dark;
                float v = uv[u + 1];
                o[w + 5] = FloatBits.ToInt(flip ? 1f - v : v);
                o[w + 4] = FloatBits.ToInt(uv[u]);
                o[w + 3] = light;
                o[w + 2] = 0;
                o[w + 1] = FloatBits.ToInt(y * sy);
                o[w] = FloatBits.ToInt(x * sx);
                w += InterleavedStride; u += 2;
            }
            {
                float x = (float)(ax1 + cy0 + m.Tx), y = (float)(bx1 + dy0 + m.Ty);
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                o[w + 6] = dark;
                float v = uv[u + 1];
                o[w + 5] = FloatBits.ToInt(flip ? 1f - v : v);
                o[w + 4] = FloatBits.ToInt(uv[u]);
                o[w + 3] = light;
                o[w + 2] = 0;
                o[w + 1] = FloatBits.ToInt(y * sy);
                o[w] = FloatBits.ToInt(x * sx);
                w += InterleavedStride; u += 2;
            }
            {
                float x = (float)(ax1 + cy1 + m.Tx), y = (float)(bx1 + dy1 + m.Ty);
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                o[w + 6] = dark;
                float v = uv[u + 1];
                o[w + 5] = FloatBits.ToInt(flip ? 1f - v : v);
                o[w + 4] = FloatBits.ToInt(uv[u]);
                o[w + 3] = light;
                o[w + 2] = 0;
                o[w + 1] = FloatBits.ToInt(y * sy);
                o[w] = FloatBits.ToInt(x * sx);
                w += InterleavedStride; u += 2;
            }
            {
                float x = (float)(ax0 + cy1 + m.Tx), y = (float)(bx0 + dy1 + m.Ty);
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                o[w + 6] = dark;
                float v = uv[u + 1];
                o[w + 5] = FloatBits.ToInt(flip ? 1f - v : v);
                o[w + 4] = FloatBits.ToInt(uv[u]);
                o[w + 3] = light;
                o[w + 2] = 0;
                o[w + 1] = FloatBits.ToInt(y * sy);
                o[w] = FloatBits.ToInt(x * sx);
            }
            MinX = minX; MinY = minY; MaxX = maxX; MaxY = maxY;
            VertexCount += 4;
            EnsureIndices(IndexCount + 6);
            var indices = Indices;
            int ic = IndexCount;
            indices[ic + 5] = baseVertex + 3;
            indices[ic + 4] = baseVertex + 2;
            indices[ic + 3] = baseVertex;
            indices[ic + 2] = baseVertex + 2;
            indices[ic + 1] = baseVertex + 1;
            indices[ic] = baseVertex;
            IndexCount = ic + 6;
            batch.IndexCount += 6;
            Batches[last] = batch;
        }

        void Corner(in Affine m, double u, double v, double hw, double hh, Attachment att, int k)
        {
            double lx = -hw + u * att.Width;
            double ly = hh - v * att.Height;
            m.Apply(lx, ly, out quad[2 * k], out quad[2 * k + 1]);
        }

        void Emit(int page, Blend blend, double[] positions, float[] uvs, int n, int[] triangles, int triCount, float lr, float lg, float lb, float la, float dr, float dg, float db, float da)
        {
            bool continues = Batches.Count > 0 && Batches[Batches.Count - 1].Source == source && Batches[Batches.Count - 1].Page == page && Batches[Batches.Count - 1].Blend == blend;
            if (!continues) Batches.Add(new MeshBatch { Source = source, Page = page, Blend = blend, IndexStart = IndexCount, IndexCount = 0 });
            int baseVertex = VertexCount;
            if (Interleave)
            {
                EmitInterleaved(positions, uvs, n, baseVertex, lr, lg, lb, la, dr, dg, db, da);
                VertexCount += n;
                AddTriangles(triangles, triCount, n, baseVertex);
                return;
            }
            EnsureVertices(VertexCount + n);
            var P = Positions;
            var U = Uvs;
            var C = Colors;
            var Dk = Darks;
            float minX = MinX, minY = MinY, maxX = MaxX, maxY = MaxY;
            int uvLen = uvs.Length;
            for (int k = 0; k < n; k++)
            {
                int v = baseVertex + k;
                float x = (float)positions[2 * k], y = (float)positions[2 * k + 1];
                P[2 * v] = x;
                P[2 * v + 1] = y;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                if (2 * k + 1 < uvLen)
                {
                    U[2 * v] = uvs[2 * k];
                    U[2 * v + 1] = uvs[2 * k + 1];
                }
                else U[2 * v] = U[2 * v + 1] = 0f;
                int c4 = 4 * v;
                C[c4] = lr;
                C[c4 + 1] = lg;
                C[c4 + 2] = lb;
                C[c4 + 3] = la;
                Dk[c4] = dr;
                Dk[c4 + 1] = dg;
                Dk[c4 + 2] = db;
                Dk[c4 + 3] = da;
            }
            MinX = minX;
            MinY = minY;
            MaxX = maxX;
            MaxY = maxY;
            VertexCount += n;
            AddTriangles(triangles, triCount, n, baseVertex);
        }

        void AddTriangles(int[] triangles, int triCount, int n, int baseVertex)
        {
            EnsureIndices(IndexCount + triCount);
            var I = Indices;
            int ic = IndexCount;
            for (int k = 0; k + 2 < triCount; k += 3)
            {
                int a = triangles[k], b = triangles[k + 1], c = triangles[k + 2];
                // Skip triangles that reference vertices the mesh does not have (a damaged file).
                if ((uint)a >= (uint)n || (uint)b >= (uint)n || (uint)c >= (uint)n) continue;
                I[ic++] = baseVertex + a;
                I[ic++] = baseVertex + b;
                I[ic++] = baseVertex + c;
            }
            int added = ic - IndexCount;
            IndexCount = ic;
            var batch = Batches[Batches.Count - 1];
            batch.IndexCount += added;
            Batches[Batches.Count - 1] = batch;
        }

        static int Byte(float v) => v <= 0f ? 0 : v >= 1f ? 255 : (int)(v * 255f + 0.5f);

        /// <summary>A color as 4 bytes r, g, b, a in memory order.</summary>
        static int Pack(float r, float g, float b, float a) => Byte(r) | (Byte(g) << 8) | (Byte(b) << 16) | (Byte(a) << 24);

        void EmitInterleaved(double[] positions, float[] uvs, int n, int baseVertex, float lr, float lg, float lb, float la, float dr, float dg, float db, float da)
        {
            int need = (baseVertex + n) * InterleavedStride;
            if (Interleaved.Length < need) Array.Resize(ref Interleaved, Math.Max(need, Interleaved.Length * 2));
            var o = Interleaved;
            float sx = ScaleX, sy = ScaleY;
            float minX = MinX, minY = MinY, maxX = MaxX, maxY = MaxY;
            int uvLen = uvs.Length;
            bool flipV = FlipV;
            int light = Pack(lr, lg, lb, la), dark = Pack(dr, dg, db, da);
            int w = baseVertex * InterleavedStride;
            // Vertices with a UV pair (all of them in a valid file); the rest get (0, 0) as before.
            int withUv = Math.Min(n, uvLen >> 1);
            int zeroV = FloatBits.ToInt(flipV ? 1f : 0f);
            for (int k = 0, p = 0; k < n; k++, p += 2, w += InterleavedStride)
            {
                float x = (float)positions[p], y = (float)positions[p + 1];
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                // Written from the last word down, so one bounds check covers the vertex.
                o[w + 6] = dark;
                if (k < withUv)
                {
                    float v = uvs[p + 1];
                    o[w + 5] = FloatBits.ToInt(flipV ? 1f - v : v);
                    o[w + 4] = FloatBits.ToInt(uvs[p]);
                }
                else
                {
                    o[w + 5] = zeroV;
                    o[w + 4] = 0;
                }
                o[w + 3] = light;
                o[w + 2] = 0;
                o[w + 1] = FloatBits.ToInt(y * sy);
                o[w] = FloatBits.ToInt(x * sx);
            }
            MinX = minX;
            MinY = minY;
            MaxX = maxX;
            MaxY = maxY;
        }

        void EnsureVertices(int n)
        {
            if (Positions.Length >= n * 2) return;
            int cap = Math.Max(n, Positions.Length);
            Array.Resize(ref Positions, cap * 2);
            Array.Resize(ref Uvs, cap * 2);
            Array.Resize(ref Colors, cap * 4);
            Array.Resize(ref Darks, cap * 4);
        }

        void EnsureIndices(int n)
        {
            if (Indices.Length >= n) return;
            Array.Resize(ref Indices, Math.Max(n, Indices.Length * 2));
        }
    }
}
