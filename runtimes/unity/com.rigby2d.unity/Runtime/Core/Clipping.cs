// SPDX-License-Identifier: MIT OR Apache-2.0
// Clipping masks are partitioned into convex pieces and clipped in world space. An inverse mask (4.3)
// keeps what is outside the polygon: each convex piece is cut out of what is left of a drawn triangle.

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

        readonly struct Point
        {
            public readonly double X, Y;
            public Point(double x, double y) { X = x; Y = y; }
        }

        readonly struct Edge
        {
            readonly double x, y, dx, dy;
            public Edge(Point a, Point b)
            {
                x = a.X;
                y = a.Y;
                dx = b.X - x;
                dy = b.Y - y;
            }

            // All contours are counter-clockwise. Positive distances lie inside.
            public double Side(double px, double py) => dx * (py - y) - dy * (px - x);
        }

        // A triangle edge remains in the same slot while we splice the contours on either side.
        struct Link
        {
            public Point Origin;
            public int Prev, Next;
        }

        struct Piece
        {
            public int Start, End;
        }

        readonly List<int> indices = new List<int>();
        readonly List<Piece> pieces = new List<Piece>();
        Link[] links = Array.Empty<Link>();
        int[] boundary = Array.Empty<int>();
        readonly List<Edge> edges = new List<Edge>();
        List<V> poly = new List<V>(9), tmp = new List<V>(9);

        public int TriangleCount => indices.Count / 3;

        /// <summary>True when the mask keeps what is outside its polygon.</summary>
        public bool Inverse { get; private set; }

        /// <summary>Sets a possibly concave clip polygon (flat world positions); `inverse` keeps what is outside it.</summary>
        public void SetPolygon(IList<double> polygon, bool inverse = false)
        {
            Inverse = inverse;
            edges.Clear();
            pieces.Clear();
            indices.Clear();
            if (polygon.Count < 6 || (polygon.Count & 1) != 0) return;
            TriangulateIndices(polygon, work, indices);
            BuildPieces();
        }

        // Ear clipping removes B from A -> B -> C. The closing edge C -> A of that ear
        // is the twin of the new boundary edge A -> C. Index it by A so a later ear can
        // find its neighbour in O(1), without comparing floating-point positions.
        void BuildPieces()
        {
            int n = work.Count / 2;
            if (boundary.Length < n) boundary = new int[n * 2];
            else Array.Clear(boundary, 0, n);
            int count = indices.Count;
            if (links.Length < count) links = new Link[count * 2];

            for (int i = 0; i < count; i += 3)
            {
                for (int j = i; j < i + 3; j++)
                {
                    int k = indices[j] * 2;
                    links[j] = new Link
                    {
                        Origin = new Point(work[k], work[k + 1]),
                        Prev = j == i ? i + 2 : j - 1,
                        Next = j == i + 2 ? i : j + 1
                    };
                }

                // The last triangle was not tested as an ear. It can collapse or flip
                // when the mask folds. Keep the public triangulation result unchanged.
                if (i + 3 == count)
                {
                    var p = links[i + 2].Origin;
                    if (new Edge(links[i].Origin, links[i + 1].Origin).Side(p.X, p.Y) <= 0)
                    {
                        count -= 3;
                        break;
                    }
                }

                for (int j = i; j < i + 3; j++)
                {
                    int vertex = indices[j];
                    int twin = boundary[vertex];
                    // The closing edge can start at another cut. Match both endpoints.
                    if (twin == 0 || indices[twin] != indices[links[j].Next]) continue;
                    boundary[vertex] = 0;
                    TryMerge(j, twin);
                }
                boundary[indices[i]] = i + 2;
            }

            // Flatten the remaining cycles once per mask.
            for (int i = 0; i < count; i++)
            {
                if (links[i].Next < 0) continue;
                var piece = new Piece { Start = edges.Count };
                int j = i;
                do
                {
                    int next = links[j].Next;
                    edges.Add(new Edge(links[j].Origin, links[next].Origin));
                    links[j].Next = -1;
                    j = next;
                } while (j != i);
                piece.End = edges.Count;
                pieces.Add(piece);
            }
        }

        // Both contours are convex and counter-clockwise. Only the two turns at the
        // shared diagonal can become reflex when it is removed.
        bool ConvexTurn(int incoming, int outgoing)
        {
            var edge = new Edge(links[incoming].Origin, links[outgoing].Origin);
            var p = links[links[outgoing].Next].Origin;
            return edge.Side(p.X, p.Y) >= 0;
        }

        void TryMerge(int a, int b)
        {
            int ap = links[a].Prev, an = links[a].Next;
            int bp = links[b].Prev, bn = links[b].Next;
            if (!ConvexTurn(ap, bn) || !ConvexTurn(bp, an)) return;
            links[ap].Next = bn;
            links[bn].Prev = ap;
            links[bp].Next = an;
            links[an].Prev = bp;
            links[a].Next = links[b].Next = -1;
        }

        readonly List<double> work = new List<double>();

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

        // A rigid mask keeps the same ears under an invertible affine transform. Remember
        // removal offsets, never world positions. Keep a few shapes per builder so alternating
        // masks can hit the cache without retaining attachments or growing with skin changes.
        internal sealed class MaskBuffer : List<double>
        {
            internal sealed class Split
            {
                public double[] Local = Array.Empty<double>();
                public int[] Ears = Array.Empty<int>();
                public int Count;
                public bool Ready, Reversed;

                public bool Matches(double[] xy)
                {
                    if (Count != xy.Length) return false;
                    for (int i = 0; i < Count; i++)
                        if (Local[i] != xy[i]) return false;
                    return true;
                }
            }

            readonly Split[] recent = new Split[4];
            int next;
            internal Split Current;

            internal void Select(double[] xy)
            {
                Current = null;
                if (xy == null || xy.Length < 8 || xy.Length % 2 != 0) return;
                foreach (var split in recent)
                    if (split != null && split.Matches(xy))
                    {
                        Current = split;
                        return;
                    }

                var entry = recent[next] ?? (recent[next] = new Split());
                next = (next + 1) % recent.Length;
                if (entry.Local.Length < xy.Length)
                {
                    entry.Local = new double[xy.Length];
                    entry.Ears = new int[xy.Length / 2 - 3];
                }
                Array.Copy(xy, entry.Local, xy.Length);
                entry.Count = xy.Length;
                entry.Ready = false;
                Current = entry;
            }
        }

        /// <summary>Ear-clipping triangulation of a simple polygon; counter-clockwise triangles (6 numbers each).</summary>
        public static void Triangulate(IList<double> polygon, List<double[]> output)
        {
            var p = new List<double>();
            var indices = new List<int>();
            TriangulateIndices(polygon, p, indices);
            for (int i = 0; i < indices.Count; i += 3)
            {
                int a = indices[i] * 2, b = indices[i + 1] * 2, c = indices[i + 2] * 2;
                output.Add(new[] { p[a], p[a + 1], p[b], p[b + 1], p[c], p[c + 1] });
            }
        }

        [ThreadStatic] static List<int> idxBuffer;

        static void TriangulateIndices(IList<double> polygon, List<double> p, List<int> output)
        {
            p.Clear();
            bool reversed = SignedArea(polygon) < 0.0;
            if (reversed)
                for (int i = polygon.Count - 2; i >= 0; i -= 2)
                {
                    p.Add(polygon[i]);
                    p.Add(polygon[i + 1]);
                }
            else
                for (int i = 0; i < polygon.Count; i++) p.Add(polygon[i]);
            var idx = idxBuffer ?? (idxBuffer = new List<int>());
            idx.Clear();
            for (int i = 0; i < p.Count / 2; i++) idx.Add(i);
            double X(int i) => p[2 * i];
            double Y(int i) => p[2 * i + 1];
            double Cross(int a, int b, int c) => (X(b) - X(a)) * (Y(c) - Y(a)) - (Y(b) - Y(a)) * (X(c) - X(a));
            bool Inside(int a, int b, int c, int q) => Cross(a, b, q) >= 0.0 && Cross(b, c, q) >= 0.0 && Cross(c, a, q) >= 0.0;
            var split = (polygon as MaskBuffer)?.Current;
            if (split != null && split.Count != p.Count) split = null;
            bool reuse = split != null && split.Ready && split.Reversed == reversed;
            int guard = 0;
            while (idx.Count > 3 && guard < 10000)
            {
                guard++;
                bool clipped = false;
                for (int k = reuse ? split.Ears[guard - 1] : 0; k < idx.Count; k++)
                {
                    int a = idx[(k + idx.Count - 1) % idx.Count], b = idx[k], c = idx[(k + 1) % idx.Count];
                    if (Cross(a, b, c) <= 0.0)
                    {
                        // Rounding can collapse a previously valid ear. Search this ring again.
                        if (reuse)
                        {
                            reuse = false;
                            k = -1;
                        }
                        continue;
                    }
                    bool blocked = false;
                    if (!reuse)
                        foreach (int q in idx)
                            if (q != a && q != b && q != c && Inside(a, b, c, q))
                            {
                                blocked = true;
                                break;
                            }
                    if (blocked) continue;
                    output.Add(a);
                    output.Add(b);
                    output.Add(c);
                    idx.RemoveAt(k);
                    if (split != null && !reuse) split.Ears[guard - 1] = k;
                    clipped = true;
                    break;
                }
                if (split != null && !reuse)
                {
                    split.Reversed = reversed;
                    split.Ready = idx.Count == 3;
                }
                if (!clipped) break; // self-intersecting input: keep what we have
            }
            if (idx.Count == 3)
            {
                output.Add(idx[0]);
                output.Add(idx[1]);
                output.Add(idx[2]);
            }
        }

        // Keep the part of the current polygon inside this counter-clockwise edge.
        void Split(Edge edge)
        {
            var input = poly;
            poly = tmp;
            tmp = input;
            Split(input, edge, 1, poly);
        }

        // The part of `input` inside the edge (sign 1) or outside it (sign -1), points on the edge included.
        static void Split(List<V> input, Edge edge, double sign, List<V> output)
        {
            output.Clear();
            var poly = output;
            var p = input[input.Count - 1];
            double sp = sign * edge.Side(p.X, p.Y);
            foreach (var q in input)
            {
                double sq = sign * edge.Side(q.X, q.Y);
                if ((sp < 0 && sq > 0) || (sp > 0 && sq < 0))
                {
                    double f = sp / (sp - sq);
                    var cut = new V
                    {
                        X = p.X + (q.X - p.X) * f, Y = p.Y + (q.Y - p.Y) * f,
                        U = p.U + (q.U - p.U) * f, Vv = p.Vv + (q.Vv - p.Vv) * f
                    };
                    poly.Add(cut);
                }
                if (sq >= 0) poly.Add(q);
                p = q;
                sp = sq;
            }
        }

        static void Append(V p, List<double> outP, List<double> outUv)
        {
            outP.Add(p.X);
            outP.Add(p.Y);
            outUv.Add(p.U);
            outUv.Add(p.Vv);
        }

        static void Emit(List<V> fragment, List<double> outP, List<double> outUv, List<int> outT)
        {
            if (fragment.Count < 3) return;
            int b = outP.Count / 2;
            foreach (var p in fragment) Append(p, outP, outUv);
            for (int k = 1; k < fragment.Count - 1; k++)
            {
                outT.Add(b);
                outT.Add(b + k);
                outT.Add(b + k + 1);
            }
        }

        /// <summary>Clips a triangle mesh (flat positions and UVs, vertex indices), appending the result.</summary>
        public void Clip(List<double> positions, List<double> uvs, int[] tris, int triCount, List<double> outP, List<double> outUv, List<int> outT)
        {
            for (int t = 0; t + 2 < triCount; t += 3)
            {
                var a = Vertex(positions, uvs, tris[t]);
                var b = Vertex(positions, uvs, tris[t + 1]);
                var c = Vertex(positions, uvs, tris[t + 2]);
                double area = (b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X);
                if (area == 0) continue;
                if (area < 0) (b, c) = (c, b);

                if (Inverse)
                {
                    Subtract(a, b, c, outP, outUv, outT);
                    continue;
                }
                foreach (var piece in pieces)
                {
                    ClipConvex(a, b, c, piece.Start, piece.End, outP, outUv, outT);
                }
            }
        }

        List<List<V>> keep = new List<List<V>>(), next = new List<List<V>>();
        readonly Stack<List<V>> spare = new Stack<List<V>>();

        List<V> Take()
        {
            var list = spare.Count > 0 ? spare.Pop() : new List<V>(9);
            list.Clear();
            return list;
        }

        // Inverse: cut every convex piece of the mask out of the triangle. Outside the first edge of a
        // piece is kept, then outside the second of what is inside the first, and so on: convex parts
        // that don't overlap.
        void Subtract(V a, V b, V c, List<double> outP, List<double> outUv, List<int> outT)
        {
            var first = Take();
            first.Add(a);
            first.Add(b);
            first.Add(c);
            keep.Add(first);
            foreach (var piece in pieces)
            {
                foreach (var part in keep)
                {
                    var inside = part;
                    for (int i = piece.Start; i < piece.End && inside.Count >= 3; i++)
                    {
                        var outside = Take();
                        Split(inside, edges[i], -1, outside);
                        if (outside.Count >= 3) next.Add(outside);
                        else spare.Push(outside);
                        var rest = Take();
                        Split(inside, edges[i], 1, rest);
                        spare.Push(inside);
                        inside = rest;
                    }
                    spare.Push(inside);
                }
                keep.Clear();
                (keep, next) = (next, keep);
            }
            foreach (var part in keep)
            {
                Emit(part, outP, outUv, outT);
                spare.Push(part);
            }
            keep.Clear();
        }

        void ClipConvex(V a, V b, V c, int start, int end, List<double> outP, List<double> outUv, List<int> outT)
        {
            poly.Clear();
            poly.Add(a);
            poly.Add(b);
            poly.Add(c);
            for (int i = start; i < end && poly.Count >= 3; i++)
                Split(edges[i]);
            Emit(poly, outP, outUv, outT);
        }

        static V Vertex(List<double> positions, List<double> uvs, int i)
        {
            if (2 * i + 1 >= positions.Count || 2 * i + 1 >= uvs.Count) return default;
            return new V { X = positions[2 * i], Y = positions[2 * i + 1], U = uvs[2 * i], Vv = uvs[2 * i + 1] };
        }
    }
}
