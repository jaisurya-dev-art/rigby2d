// SPDX-License-Identifier: MIT OR Apache-2.0
// Clipping attachments: a polygon that masks the slots drawn after it (up to its end slot). The
// polygon is split into triangles (it may be concave) and each drawn triangle is clipped against
// each of them, interpolating UVs. A port of runtimes/rust/rigby-runtime/src/clipping.rs.

using System;
using System.Collections.Generic;

namespace Rigby2D
{
    public sealed class Clipper
    {
        struct V
        {
            public double X, Y, U, Vv;
        }

        /// <summary>Triangles of the clip polygon in world space, 6 numbers each.</summary>
        readonly List<double[]> triangles = new List<double[]>();
        // Sutherland-Hodgman buffers: a triangle clipped by a triangle has at most 9 vertices (3 + 2 per
        // edge, as an upper bound); polyCount is the current polygon's size.
        V[] poly = new V[9], tmp = new V[9];
        int polyCount;

        public int TriangleCount => triangles.Count;

        /// <summary>Sets the clip polygon (flat world positions).</summary>
        public void SetPolygon(IList<double> polygon)
        {
            // The common renderer input is a private reusable List<double>.
            // Require that exact runtime type: a custom IList may implement
            // indexed reads with different semantics or observable side effects.
            List<double> list = polygon as List<double>;
            bool cacheable = list != null && list.GetType() == typeof(List<double>) && (list.Count & 1) == 0;
            if (cacheable && cachedPolygonCount == list.Count)
            {
                int i = 0;
                for (; i < list.Count; i++)
                    if (BitConverter.DoubleToInt64Bits(list[i]) != BitConverter.DoubleToInt64Bits(cachedPolygon[i])) break;
                if (i == list.Count)
                {
                    stablePolygon = true;
                    return;
                }
            }
            // Invalidate before any operation that could throw. The existing
            // triangulation and edge preparation remain the sole cache producer.
            cachedPolygonCount = -1;
            // A changed polygon invalidates all side masks, even if a slot
            // keeps identical world coordinates. Retain the arrays, not their
            // validity; a later stable polygon can reuse the storage safely.
            if (stablePolygon && perSlotMasks != null)
                foreach (var cache in perSlotMasks.Values) cache.Count = 0;
            stablePolygon = false;
            // Reuse the triangle arrays of the last polygon.
            foreach (var t in triangles) spare.Push(t);
            triangles.Clear();
            Triangulate(polygon, triangles, work, spare);
            PrepareEdges();
            if (cacheable)
            {
                if (cachedPolygon.Length < list.Count) cachedPolygon = new double[list.Count];
                list.CopyTo(cachedPolygon, 0);
                cachedPolygonCount = list.Count;
            }
        }

        // Snapshot of the last successfully prepared polygon. The count is -1
        // until populated and after calls through the generic IList path.
        double[] cachedPolygon = new double[0];
        int cachedPolygonCount = -1;
        bool stablePolygon;

        struct MaskVertex
        {
            public double X, Y;
            public ulong Mask;
        }

        sealed class MaskCache
        {
            public MaskVertex[] Vertices = new MaskVertex[0];
            public int Count;
        }

        // Lazily allocated only when a polygon actually repeats. A slot key
        // selects storage; coordinate comparison is the authority for reuse.
        Dictionary<int, MaskCache> perSlotMasks;

        /// <summary>The most clip triangles whose edges fit in one 64-bit mask (3 bits each).</summary>
        const int MaxMaskTriangles = 21;

        /// <summary>Edges of the clip triangles, 4 numbers each (ax, ay, bx - ax, by - ay), edge e of
        /// triangle j at 4 * (3j + e): the same values ClipConvex computes for its side test.</summary>
        double[] edges = new double[0];

        void PrepareEdges()
        {
            int ct = triangles.Count;
            if (ct > MaxMaskTriangles) return; // Clip uses Classify instead
            // Created at the first polygon: most MeshBuilders never clip (see outPos).
            if (edges.Length < 12 * ct) edges = new double[12 * ct];
            for (int j = 0; j < ct; j++)
            {
                var tri = triangles[j];
                for (int e = 0; e < 3; e++)
                {
                    double ax = tri[2 * e], ay = tri[2 * e + 1];
                    double bx = tri[(2 * e + 2) % 6], by = tri[(2 * e + 3) % 6];
                    int o = 4 * (3 * j + e);
                    edges[o] = ax;
                    edges[o + 1] = ay;
                    edges[o + 2] = bx - ax;
                    edges[o + 3] = by - ay;
                }
            }
        }

        readonly List<double> work = new List<double>();
        readonly Stack<double[]> spare = new Stack<double[]>();

        /// <summary>Signed area of a flat [x, y, ...] polygon (positive when counter-clockwise, Y up).</summary>
        static double SignedArea(IList<double> p)
        {
            int n = p.Count;
            double a = 0.0;
            for (int i = 0; i + 1 < n; i += 2)
            {
                int j = (i + 2) % n;
                a += p[i] * p[j + 1] - p[j] * p[i + 1];
            }
            return a / 2.0;
        }

        /// <summary>Ear-clipping triangulation of a simple polygon; counter-clockwise triangles (6 numbers each).</summary>
        public static void Triangulate(IList<double> polygon, List<double[]> output) => Triangulate(polygon, output, new List<double>(), null);

        /// <summary>Work buffers of the triangulation (one set per thread, grown as needed).</summary>
        sealed class TriWork
        {
            public double[] P = new double[32];
            public int[] Idx = new int[16];
            // Per vertex (by its index in P): the cached verdict as a candidate ear, valid while its
            // neighbours are still CacheA and CacheC. Kind 0: none; 1: reflex or degenerate corner;
            // 2: blocked by vertex CacheQ.
            public int[] CacheA = new int[16], CacheC = new int[16], CacheQ = new int[16];
            public byte[] Kind = new byte[16];
            public bool[] Removed = new bool[16];

            public void Ensure(int values, int vertices)
            {
                if (P.Length < values) P = new double[System.Math.Max(values, 2 * P.Length)];
                if (Idx.Length < vertices)
                {
                    int n = System.Math.Max(vertices, 2 * Idx.Length);
                    Idx = new int[n];
                    CacheA = new int[n];
                    CacheC = new int[n];
                    CacheQ = new int[n];
                    Kind = new byte[n];
                    Removed = new bool[n];
                }
            }
        }

        [ThreadStatic] static TriWork triWork;

        /// <summary>
        /// Ear-clipping triangulation, as the original loop: repeatedly take the first corner (in the
        /// current vertex order) that is convex and holds no other remaining vertex, emit it, remove it.
        /// </summary>
        /// <remarks>
        /// Same decisions as testing every candidate from scratch, with fewer tests: a candidate's verdict
        /// depends only on its corner (a, b, c) and on which vertices remain. Cross(a, b, c) does not
        /// change while a and c stay its neighbours; "blocked by q" stays true while q remains (the set of
        /// vertices only shrinks). So a cached reflex verdict, or a cached blocker that is still present,
        /// gives the same answer the full test would; anything else is tested again in full. The
        /// predicates are computed by the same expressions on the same coordinates, so every verdict, and
        /// the triangles, are identical.
        /// </remarks>
        static void Triangulate(IList<double> polygon, List<double[]> output, List<double> unused, Stack<double[]> spare)
        {
            var w = triWork ?? (triWork = new TriWork());
            int values = polygon.Count;
            int count = values / 2;
            w.Ensure(values, count);
            var p = w.P;
            if (SignedArea(polygon) < 0.0)
            {
                int o = 0;
                for (int i = values - 2; i >= 0; i -= 2)
                {
                    p[o++] = polygon[i];
                    p[o++] = polygon[i + 1];
                }
            }
            else
                for (int i = 0; i < values; i++) p[i] = polygon[i];
            var idx = w.Idx;
            var kind = w.Kind;
            var cacheA = w.CacheA;
            var cacheC = w.CacheC;
            var cacheQ = w.CacheQ;
            var removed = w.Removed;
            for (int i = 0; i < count; i++)
            {
                idx[i] = i;
                kind[i] = 0;
                removed[i] = false;
            }
            int n = count;
            int guard = 0;
            while (n > 3 && guard < 10000)
            {
                guard++;
                bool clipped = false;
                for (int k = 0; k < n; k++)
                {
                    int a = idx[(k + n - 1) % n], b = idx[k], c = idx[(k + 1) % n];
                    // A cached verdict for the same corner, still valid (see remarks).
                    if (kind[b] != 0 && cacheA[b] == a && cacheC[b] == c && (kind[b] == 1 || !removed[cacheQ[b]])) continue;
                    if (Cross(p, a, b, c) <= 0.0)
                    {
                        // Reflex or degenerate corner.
                        kind[b] = 1;
                        cacheA[b] = a;
                        cacheC[b] = c;
                        continue;
                    }
                    int blocker = -1;
                    for (int m = 0; m < n; m++)
                    {
                        int q = idx[m];
                        if (q != a && q != b && q != c && Inside(p, a, b, c, q))
                        {
                            blocker = q;
                            break;
                        }
                    }
                    if (blocker >= 0)
                    {
                        kind[b] = 2;
                        cacheA[b] = a;
                        cacheC[b] = c;
                        cacheQ[b] = blocker;
                        continue;
                    }
                    output.Add(Tri(spare, p[2 * a], p[2 * a + 1], p[2 * b], p[2 * b + 1], p[2 * c], p[2 * c + 1]));
                    // Remove idx[k], keeping the order of the others (as List.RemoveAt).
                    Array.Copy(idx, k + 1, idx, k, n - k - 1);
                    n--;
                    removed[b] = true;
                    clipped = true;
                    break;
                }
                if (!clipped) break; // self-intersecting input: keep what we have
            }
            if (n == 3) output.Add(Tri(spare, p[2 * idx[0]], p[2 * idx[0] + 1], p[2 * idx[1]], p[2 * idx[1] + 1], p[2 * idx[2]], p[2 * idx[2] + 1]));
        }

        // The original's local functions, on the work array: the same expressions.
        static double Cross(double[] p, int a, int b, int c) => (p[2 * b] - p[2 * a]) * (p[2 * c + 1] - p[2 * a + 1]) - (p[2 * b + 1] - p[2 * a + 1]) * (p[2 * c] - p[2 * a]);
        static bool Inside(double[] p, int a, int b, int c, int q) => Cross(p, a, b, q) >= 0.0 && Cross(p, b, c, q) >= 0.0 && Cross(p, c, a, q) >= 0.0;

        static double[] Tri(Stack<double[]> spare, double ax, double ay, double bx, double by, double cx, double cy)
        {
            var t = spare != null && spare.Count > 0 ? spare.Pop() : new double[6];
            t[0] = ax;
            t[1] = ay;
            t[2] = bx;
            t[3] = by;
            t[4] = cx;
            t[5] = cy;
            return t;
        }

        /// <summary>Clips a convex polygon against a counter-clockwise triangle (Sutherland-Hodgman). The
        /// result is poly[0 .. polyCount).</summary>
        void ClipConvex(V a0, V a1, V a2, double[] tri)
        {
            poly[0] = a0;
            poly[1] = a1;
            poly[2] = a2;
            polyCount = 3;
            for (int e = 0; e < 3; e++)
            {
                if (polyCount == 0) break;
                double ax = tri[2 * e], ay = tri[2 * e + 1];
                double bx = tri[(2 * e + 2) % 6], by = tri[(2 * e + 3) % 6];
                var t = poly;
                poly = tmp;
                tmp = t;
                int tmpCount = polyCount;
                int count = 0;
                // The input polygon is nonempty here and stays unchanged for
                // this edge: poly is a separate output buffer. Each adjacent
                // segment shares a vertex, so its side expression is identical.
                double dx = bx - ax, dy = by - ay;
                double firstSide = dx * (tmp[0].Y - ay) - dy * (tmp[0].X - ax);
                double sp = firstSide;
                for (int i = 0; i < tmpCount; i++)
                {
                    ref var p = ref tmp[i];
                    bool closes = i + 1 == tmpCount;
                    ref var q = ref tmp[closes ? 0 : i + 1];
                    double sq = closes ? firstSide : dx * (q.Y - ay) - dy * (q.X - ax);
                    if (count + 2 > poly.Length) Array.Resize(ref poly, poly.Length * 2);
                    if (sp >= 0.0) poly[count++] = p;
                    if ((sp >= 0.0) != (sq >= 0.0))
                    {
                        double f = sp / (sp - sq);
                        poly[count++] = new V { X = p.X + (q.X - p.X) * f, Y = p.Y + (q.Y - p.Y) * f, U = p.U + (q.U - p.U) * f, Vv = p.Vv + (q.Vv - p.Vv) * f };
                    }
                    // q is the next segment's p. The cached side belongs only
                    // to the current edge, not to the subsequent clipping edge.
                    sp = sq;
                }
                polyCount = count;
            }
        }

        /// <summary>Per vertex of the mesh being clipped: bit 3j + e set when the vertex is inside edge e
        /// of clip triangle j (see SideMask).</summary>
        ulong[] masks = new ulong[0];

        // Bit 3j of every group (G0), and the bits of edges 1 and 2 (G1, G2), for up to 21 groups.
        const ulong G0 = 0x1249249249249249UL, G1 = G0 << 1, G2 = G0 << 2;

        /// <summary>
        /// The inside bits of the point (x, y): bit 3j + e when (bx - ax) * (y - ay) - (by - ay) * (x - ax)
        /// >= 0 for edge e of clip triangle j, the side test of ClipConvex and Classify on the same values
        /// (false for NaN).
        /// </summary>
        ulong SideMask(double x, double y, int ct)
        {
            var ed = edges;
            ulong m = 0;
            int bits = 3 * ct;
            for (int k = 0; k < bits; k++)
            {
                int o = 4 * k;
                double ax = ed[o], ay = ed[o + 1];
                m |= ((ed[o + 2] * (y - ay) - ed[o + 3] * (x - ax)) >= 0.0 ? 1UL : 0UL) << k;
            }
            return m;
        }

        /// <summary>Index of the lowest set bit of a nonzero value (de Bruijn multiplication).</summary>
        static int LowestBit(ulong v) => DeBruijn[(int)(((v & (~v + 1)) * 0x03F79D71B4CB0A89UL) >> 58)];

        static readonly int[] DeBruijn =
        {
            0, 1, 48, 2, 57, 49, 28, 3, 61, 58, 50, 42, 38, 29, 17, 4,
            62, 55, 59, 36, 53, 51, 43, 22, 45, 39, 33, 30, 24, 18, 12, 5,
            63, 47, 56, 27, 60, 41, 37, 16, 54, 35, 52, 21, 44, 32, 23, 11,
            46, 26, 40, 15, 34, 20, 31, 10, 25, 14, 19, 9, 13, 8, 7, 6,
        };

        // The mesh being clipped: its vertices (Vertex's values, see ClipVertices) and their count.
        V[] verts = new V[16];
        int vertCount;

        // Output of the last clipping: positions and UVs, 2 numbers per vertex (UVs as double for the
        // public Clip, as float for MeshBuilder), and triangle indices from 0. Small at first and grown
        // as needed: every MeshBuilder has a Clipper, most never clip, and large idle arrays per
        // character spread the data the frame does touch. outUvD is created only by the public Clip.
        double[] outPos = new double[32];
        double[] outUvD = new double[0];
        float[] outUvF = new float[32];
        int[] outTri = new int[48];
        int outPosCount, outTriCount;
        bool floatUv;
        // The first triangle with a negative index (where the original threw), or -1.
        int badTriangle;

        /// <summary>Output of the last ClipMesh: world positions, 2 numbers per vertex.</summary>
        internal double[] OutPositions => outPos;
        /// <summary>Output of the last ClipMesh: UVs as float, 2 numbers per vertex.</summary>
        internal float[] OutUvs => outUvF;
        /// <summary>Output of the last ClipMesh: triangle indices.</summary>
        internal int[] OutTriangles => outTri;
        /// <summary>Vertices in the output of the last ClipMesh.</summary>
        internal int OutVertexCount => outPosCount / 2;
        /// <summary>Triangle indices in the output of the last ClipMesh.</summary>
        internal int OutIndexCount => outTriCount;

        void EnsureVerts(int n)
        {
            if (verts.Length < n) verts = new V[Math.Max(n, 2 * verts.Length)];
        }

        /// <summary>Clips a triangle mesh (flat positions and UVs, vertex indices), appending the result.</summary>
        /// <remarks>
        /// Vertex i is (positions[2i], positions[2i + 1]) with UV (uvs[2i], uvs[2i + 1]) while 2i + 1 is
        /// below both counts, (0, 0) with UV (0, 0) for a larger index. The output is the one the
        /// original wrote polygon by polygon: indices are shifted by outP.Count / 2 at the call, which is
        /// the value the original computed for each polygon (it appends an even count of numbers).
        /// </remarks>
        public void Clip(List<double> positions, List<double> uvs, int[] tris, int triCount, List<double> outP, List<double> outUv, List<int> outT)
        {
            int count = Math.Min(positions.Count / 2, uvs.Count / 2);
            EnsureVerts(count);
            for (int i = 0; i < count; i++)
                verts[i] = new V { X = positions[2 * i], Y = positions[2 * i + 1], U = uvs[2 * i], Vv = uvs[2 * i + 1] };
            vertCount = count;
            floatUv = false;
            if (outUvD.Length < outPos.Length) outUvD = new double[outPos.Length];
            ClipVertices(tris, triCount);
            int b = outP.Count / 2;
            for (int k = 0; k < outPosCount; k++) outP.Add(outPos[k]);
            for (int k = 0; k < outPosCount; k++) outUv.Add(outUvD[k]);
            for (int k = 0; k < outTriCount; k++) outT.Add(outTri[k] + b);
            if (badTriangle >= 0) throw new ArgumentOutOfRangeException("index");
        }

        /// <summary>
        /// Clips the first n vertices of a mesh (positions, float UVs; a vertex whose UVs are missing gets
        /// (0, 0)) into OutPositions, OutUvs and OutTriangles: the result MeshBuilder got from Clip with
        /// the same values in lists, with the UVs converted to float.
        /// </summary>
        internal void ClipMesh(double[] positions, float[] uvs, int n, int[] tris, int triCount, int slot)
        {
            EnsureVerts(n);
            int uvLen = uvs.Length;
            for (int k = 0; k < n; k++)
                verts[k] = new V
                {
                    X = positions[2 * k],
                    Y = positions[2 * k + 1],
                    U = 2 * k + 1 < uvLen ? uvs[2 * k] : 0.0,
                    Vv = 2 * k + 1 < uvLen ? uvs[2 * k + 1] : 0.0,
                };
            vertCount = n;
            floatUv = true;
            if (outUvF.Length < outPos.Length) outUvF = new float[outPos.Length];
            MaskCache cache = null;
            if (stablePolygon && triangles.Count <= MaxMaskTriangles && triCount >= 3)
            {
                if (perSlotMasks == null) perSlotMasks = new Dictionary<int, MaskCache>();
                if (!perSlotMasks.TryGetValue(slot, out cache)) perSlotMasks.Add(slot, cache = new MaskCache());
            }
            ClipVertices(tris, triCount, cache);
            if (badTriangle >= 0) throw new ArgumentOutOfRangeException("index");
        }

        /// <summary>
        /// Each triangle of verts[0 .. vertCount) against each clip triangle in order, as Sutherland-Hodgman
        /// would: nothing when the result is empty, the triangle itself when no edge cuts it, ClipConvex
        /// otherwise. Stops before a triangle with a negative index (badTriangle).
        /// </summary>
        /// <remarks>
        /// With at most MaxMaskTriangles clip triangles the decision comes from per-vertex side masks (see
        /// SideMask): for clip triangle j the first edge that does not keep all three vertices decides,
        /// exactly as in Classify. Only the clip triangles that give output are visited, in increasing
        /// order.
        /// </remarks>
        void ClipVertices(int[] tris, int triCount, MaskCache cache = null)
        {
            outPosCount = 0;
            outTriCount = 0;
            badTriangle = -1;
            int ct = triangles.Count;
            bool useMasks = ct <= MaxMaskTriangles;
            int maskCount = vertCount;
            ulong outOfRange = 0;
            if (useMasks && triCount >= 3)
            {
                if (masks.Length < maskCount) masks = new ulong[Math.Max(maskCount, 2 * masks.Length)];
                if (cache == null)
                {
                    for (int i = 0; i < maskCount; i++)
                        masks[i] = SideMask(verts[i].X, verts[i].Y, ct);
                }
                else
                {
                    if (cache.Vertices.Length < maskCount) Array.Resize(ref cache.Vertices, Math.Max(maskCount, 2 * cache.Vertices.Length));
                    var previous = cache.Vertices;
                    int previousCount = cache.Count;
                    cache.Count = 0;
                    for (int i = 0; i < maskCount; i++)
                    {
                        double x = verts[i].X, y = verts[i].Y;
                        ref var p = ref previous[i];
                        // Both coordinates and the clip polygon must match
                        // bit for bit. UVs do not participate in SideMask.
                        if (i >= previousCount ||
                            BitConverter.DoubleToInt64Bits(x) != BitConverter.DoubleToInt64Bits(p.X) ||
                            BitConverter.DoubleToInt64Bits(y) != BitConverter.DoubleToInt64Bits(p.Y))
                        {
                            p.X = x;
                            p.Y = y;
                            p.Mask = SideMask(x, y, ct);
                        }
                        masks[i] = p.Mask;
                    }
                    cache.Count = maskCount;
                }
                // An index past the vertices reads as the vertex (0, 0).
                outOfRange = SideMask(0.0, 0.0, ct);
            }
            for (int t = 0; t + 2 < triCount; t += 3)
            {
                int i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
                if ((i0 | i1 | i2) < 0)
                {
                    badTriangle = t;
                    return;
                }
                var v0 = i0 < vertCount ? verts[i0] : default;
                var v1 = i1 < vertCount ? verts[i1] : default;
                var v2 = i2 < vertCount ? verts[i2] : default;
                // Counter-clockwise, so "inside" is on the left of every edge.
                double area = (v1.X - v0.X) * (v2.Y - v0.Y) - (v1.Y - v0.Y) * (v2.X - v0.X);
                if (area < 0.0)
                {
                    var s = v1;
                    v1 = v2;
                    v2 = s;
                }
                if (useMasks)
                {
                    ulong m0 = i0 < maskCount ? masks[i0] : outOfRange;
                    ulong m1 = i1 < maskCount ? masks[i1] : outOfRange;
                    ulong m2 = i2 < maskCount ? masks[i2] : outOfRange;
                    ulong all = m0 & m1 & m2, any = m0 | m1 | m2;
                    // n: edges that do not keep all three vertices. f: in each group, the first of them
                    // (the shifts stay inside a group: G1 bits only see G0 bits, G2 bits G0 and G1).
                    // Groups past the last clip triangle have no bits in any, so they are never
                    // crossing, and none in all, so never inside: no mask of the used bits is needed.
                    ulong n = ~all;
                    ulong f = (n & G0) | (n & G1 & ~(n << 1)) | (n & G2 & ~(n << 1) & ~(n << 2));
                    ulong cross = f & any;
                    ulong inside = all & (all >> 1) & (all >> 2) & G0;
                    ulong todo = inside | ((cross | (cross >> 1) | (cross >> 2)) & G0);
                    while (todo != 0)
                    {
                        int k = LowestBit(todo);
                        todo &= todo - 1;
                        if (((inside >> k) & 1UL) != 0) AddWhole(in v0, in v1, in v2);
                        else AddClipped(in v0, in v1, in v2, triangles[k / 3]);
                    }
                    continue;
                }
                foreach (var clip in triangles)
                {
                    int side = Classify(in v0, in v1, in v2, clip);
                    if (side == AllOutside) continue;
                    if (side == AllInside) AddWhole(in v0, in v1, in v2);
                    else AddClipped(in v0, in v1, in v2, clip);
                }
            }
        }

        /// <summary>What Sutherland-Hodgman returns when no edge cuts: the triangle itself.</summary>
        void AddWhole(in V v0, in V v1, in V v2)
        {
            int b = outPosCount / 2;
            AddVertex(in v0);
            AddVertex(in v1);
            AddVertex(in v2);
            AddTriangle(b, b + 1, b + 2);
        }

        /// <summary>The triangle clipped by ClipConvex, as a fan of triangles.</summary>
        void AddClipped(in V v0, in V v1, in V v2, double[] clip)
        {
            ClipConvex(v0, v1, v2, clip);
            int pc = polyCount;
            if (pc < 3) return;
            int b = outPosCount / 2;
            for (int k = 0; k < pc; k++) AddVertex(in poly[k]);
            for (int k = 1; k < pc - 1; k++) AddTriangle(b, b + k, b + k + 1);
        }

        void AddVertex(in V v)
        {
            int c = outPosCount;
            if (c + 2 > outPos.Length)
            {
                int size = 2 * outPos.Length;
                Array.Resize(ref outPos, size);
                // Only the UV array of this call grows; the other one is resized when its call starts.
                if (floatUv) Array.Resize(ref outUvF, size);
                else Array.Resize(ref outUvD, size);
            }
            outPos[c] = v.X;
            outPos[c + 1] = v.Y;
            if (floatUv)
            {
                outUvF[c] = (float)v.U;
                outUvF[c + 1] = (float)v.Vv;
            }
            else
            {
                outUvD[c] = v.U;
                outUvD[c + 1] = v.Vv;
            }
            outPosCount = c + 2;
        }

        void AddTriangle(int a, int b, int c)
        {
            int k = outTriCount;
            if (k + 3 > outTri.Length) Array.Resize(ref outTri, 2 * outTri.Length);
            outTri[k] = a;
            outTri[k + 1] = b;
            outTri[k + 2] = c;
            outTriCount = k + 3;
        }

        const int AllOutside = 0, AllInside = 1, Crossing = 2;

        /// <summary>
        /// What ClipConvex would do with a triangle, when that is certain without running it: AllOutside
        /// (empty result), AllInside (the triangle unchanged) or Crossing (run ClipConvex).
        /// </summary>
        /// <remarks>
        /// Follows ClipConvex edge by edge with the same side expression. While every earlier edge kept
        /// all three vertices, the polygon entering an edge is still a0, a1, a2. If none of them is
        /// inside the edge (sp >= 0 false, which includes NaN), ClipConvex adds no vertex and no
        /// intersection (all signs agree), so the result is empty. If all are inside, the edge copies
        /// them unchanged and in order. Anything else needs the real clipping.
        /// </remarks>
        static int Classify(in V a0, in V a1, in V a2, double[] tri)
        {
            for (int e = 0; e < 3; e++)
            {
                double ax = tri[2 * e], ay = tri[2 * e + 1];
                double bx = tri[(2 * e + 2) % 6], by = tri[(2 * e + 3) % 6];
                bool i0 = (bx - ax) * (a0.Y - ay) - (by - ay) * (a0.X - ax) >= 0.0;
                bool i1 = (bx - ax) * (a1.Y - ay) - (by - ay) * (a1.X - ax) >= 0.0;
                bool i2 = (bx - ax) * (a2.Y - ay) - (by - ay) * (a2.X - ax) >= 0.0;
                if (i0 & i1 & i2) continue;
                return i0 | i1 | i2 ? Crossing : AllOutside;
            }
            return AllInside;
        }
    }
}
