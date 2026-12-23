// SPDX-License-Identifier: MIT OR Apache-2.0
// State machines (docs/state-machines-format.md): 2D blend weights, layer mixing, inertialization,
// compiling a stored machine and playing it. A port of the Rust runtime's blend2d.rs, posemix.rs and
// machine.rs (themselves ports of src/core); the golden tests check it frame by frame.
//
//   var machine = new StateMachine(data, "hero");
//   machine.Set("speed", MachineValue.Number(0.7));
//   machine.Fire("jump");
//   machine.Update(data, 1.0 / 60.0);
//   machine.Apply(data, pose);
//   foreach (var e in machine.DrainEvents()) { /* state changes and event keys */ }

using System;
using System.Collections.Generic;

namespace Rigby2D
{
    // ---- 2D blends --------------------------------------------------------------------------------

    /// <summary>A freeform 2D blend's triangles and hull edges (point indices).</summary>
    public sealed class BlendTriangulation
    {
        public readonly List<int[]> Triangles = new List<int[]>();
        public readonly List<int[]> Edges = new List<int[]>();
    }

    public struct BlendDirection
    {
        public int Index;
        public double Angle, Radius;
    }

    /// <summary>A directional blend: the origin point (the first at [0, 0], or -1) and the others by angle.</summary>
    public sealed class BlendDirections
    {
        public int Origin = -1;
        public readonly List<BlendDirection> Dirs = new List<BlendDirection>();
    }

    /// <summary>2D blend weights: the triangulation is computed once, in a fixed order, with fixed tolerances.</summary>
    public static class Blend2D
    {
        const double Tau = Math.PI * 2.0;

        public static BlendTriangulation Triangulate(double[][] pts)
        {
            int n = pts.Length;
            var output = new BlendTriangulation();
            if (n == 0) return output;
            double scale = 0;
            foreach (var p in pts) scale = Num.Max(Num.Max(scale, Math.Abs(p[0] - pts[0][0])), Math.Abs(p[1] - pts[0][1]));
            double areaEps = 1e-12 * scale * scale;
            double circleEps = 1e-9 * Math.Pow(scale, 4);
            for (int i = 0; i < n; i++)
            {
                for (int j = i + 1; j < n; j++)
                {
                    for (int k = j + 1; k < n; k++)
                    {
                        double area = Cross(pts[i], pts[j], pts[k]);
                        if (!(Math.Abs(area) > areaEps)) continue;
                        double sign = area < 0 ? -1.0 : 1.0;
                        bool empty = true;
                        for (int m = 0; m < n && empty; m++)
                        {
                            if (m == i || m == j || m == k) continue;
                            if (InCircle(pts[i], pts[j], pts[k], pts[m]) * sign > circleEps) empty = false;
                        }
                        if (!empty) continue;
                        var tri = new[] { i, j, k };
                        bool clash = false;
                        foreach (var t in output.Triangles)
                        {
                            if (!Overlaps(pts, t, tri, areaEps)) continue;
                            clash = true;
                            break;
                        }
                        if (!clash) output.Triangles.Add(tri);
                    }
                }
            }
            if (output.Triangles.Count > 0)
            {
                var order = new List<(int a, int b, int count)>();
                foreach (var t in output.Triangles)
                {
                    foreach (var (a, b) in new[] { (t[0], t[1]), (t[1], t[2]), (t[0], t[2]) })
                    {
                        int at = order.FindIndex(e => e.a == a && e.b == b);
                        if (at >= 0) order[at] = (a, b, order[at].count + 1);
                        else order.Add((a, b, 1));
                    }
                }
                foreach (var e in order)
                    if (e.count == 1) output.Edges.Add(new[] { e.a, e.b });
            }
            else if (n >= 2)
            {
                int far = 0;
                double best = -1.0;
                for (int i = 1; i < n; i++)
                {
                    double dx = pts[0][0] - pts[i][0], dy = pts[0][1] - pts[i][1];
                    double d = dx * dx + dy * dy;
                    if (d > best)
                    {
                        best = d;
                        far = i;
                    }
                }
                if (best > 0)
                {
                    double dx = pts[far][0] - pts[0][0];
                    double dy = pts[far][1] - pts[0][1];
                    var along = new List<(double v, int i)>();
                    for (int i = 0; i < n; i++) along.Add(((pts[i][0] - pts[0][0]) * dx + (pts[i][1] - pts[0][1]) * dy, i));
                    StableSort(along, (x, y) => x.v < y.v ? -1 : y.v < x.v ? 1 : x.i.CompareTo(y.i));
                    for (int s = 0; s + 1 < along.Count; s++)
                        if (along[s + 1].v > along[s].v) output.Edges.Add(new[] { along[s].i, along[s + 1].i });
                }
            }
            return output;
        }

        /// <summary>Freeform weights for input (x, y): barycentric inside, nearest hull edge outside.</summary>
        public static void FreeformWeights(double[][] pts, BlendTriangulation prep, double x, double y, double[] output)
        {
            Array.Clear(output, 0, output.Length);
            if (pts.Length == 0) return;
            foreach (var t in prep.Triangles)
            {
                int a = t[0], b = t[1], c = t[2];
                double[] pa = pts[a], pb = pts[b], pc = pts[c];
                double d = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1]);
                double l1 = ((pb[1] - pc[1]) * (x - pc[0]) + (pc[0] - pb[0]) * (y - pc[1])) / d;
                double l2 = ((pc[1] - pa[1]) * (x - pc[0]) + (pa[0] - pc[0]) * (y - pc[1])) / d;
                double l3 = 1.0 - l1 - l2;
                if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9)
                {
                    double w1 = Num.Max(l1, 0.0), w2 = Num.Max(l2, 0.0), w3 = Num.Max(l3, 0.0);
                    double s = w1 + w2 + w3;
                    output[a] = w1 / s;
                    output[b] = w2 / s;
                    output[c] = w3 / s;
                    return;
                }
            }
            if (prep.Edges.Count == 0)
            {
                output[0] = 1.0;
                return;
            }
            double best = double.PositiveInfinity;
            int[] pick = prep.Edges[0];
            double at = 0;
            foreach (var e in prep.Edges)
            {
                double[] pa = pts[e[0]], pb = pts[e[1]];
                double dx = pb[0] - pa[0];
                double dy = pb[1] - pa[1];
                double len = dx * dx + dy * dy;
                double t = len > 0 ? ((x - pa[0]) * dx + (y - pa[1]) * dy) / len : 0.0;
                t = t < 0 ? 0.0 : t > 1 ? 1.0 : t;
                double ex = pa[0] + dx * t - x;
                double ey = pa[1] + dy * t - y;
                double d = ex * ex + ey * ey;
                if (d < best)
                {
                    best = d;
                    pick = e;
                    at = t;
                }
            }
            output[pick[0]] += 1.0 - at;
            output[pick[1]] += at;
        }

        public static BlendDirections Directions(double[][] pts)
        {
            var output = new BlendDirections();
            for (int i = 0; i < pts.Length; i++)
            {
                if (pts[i][0] != 0.0 || pts[i][1] != 0.0) continue;
                output.Origin = i;
                break;
            }
            var dirs = new List<BlendDirection>();
            for (int i = 0; i < pts.Length; i++)
                if (i != output.Origin) dirs.Add(new BlendDirection { Index = i, Angle = AngleOf(pts[i][0], pts[i][1]), Radius = MathUtil.Hypot(pts[i][0], pts[i][1]) });
            StableSort(dirs, (a, b) => a.Angle < b.Angle ? -1 : b.Angle < a.Angle ? 1 : a.Index.CompareTo(b.Index));
            output.Dirs.AddRange(dirs);
            return output;
        }

        public static void DirectionalWeights(BlendDirections prep, double x, double y, double[] output)
        {
            Array.Clear(output, 0, output.Length);
            double len = MathUtil.Hypot(x, y);
            var dirs = prep.Dirs;
            if (dirs.Count == 0 || (len == 0 && prep.Origin >= 0))
            {
                if (prep.Origin >= 0) output[prep.Origin] = 1.0;
                else if (output.Length > 0) output[0] = 1.0;
                return;
            }
            double a = AngleOf(x, y);
            int m = dirs.Count;
            int k = m - 1;
            for (int i = 0; i < m; i++)
                if (dirs[i].Angle <= a) k = i;
            var p = dirs[k];
            var q = dirs[(k + 1) % m];
            double t = 0;
            if (m > 1)
            {
                double span = q.Angle - p.Angle;
                if (span <= 0) span += Tau;
                double d = a - p.Angle;
                if (d < 0) d += Tau;
                t = span > 0 ? Num.Min(d / span, 1.0) : 0.0;
            }
            double r = (1.0 - t) * p.Radius + t * q.Radius;
            double reach = prep.Origin >= 0 ? (r > 0 ? Num.Min(len / r, 1.0) : 1.0) : 1.0;
            output[p.Index] += reach * (1.0 - t);
            output[q.Index] += reach * t;
            if (prep.Origin >= 0) output[prep.Origin] += 1.0 - reach;
        }

        /// <summary>A stable insertion-merge sort (List.Sort is not stable).</summary>
        internal static void StableSort<T>(List<T> list, Comparison<T> cmp)
        {
            var copy = list.ToArray();
            var keys = new int[copy.Length];
            for (int i = 0; i < keys.Length; i++) keys[i] = i;
            Array.Sort(keys, (x, y) =>
            {
                int c = cmp(copy[x], copy[y]);
                return c != 0 ? c : x.CompareTo(y);
            });
            for (int i = 0; i < keys.Length; i++) list[i] = copy[keys[i]];
        }

        static double AngleOf(double x, double y)
        {
            double a = Math.Atan2(y, x);
            return a < 0 ? a + Tau : a;
        }

        static double Cross(double[] a, double[] b, double[] c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

        static double InCircle(double[] a, double[] b, double[] c, double[] d)
        {
            double ax = a[0] - d[0], ay = a[1] - d[1];
            double bx = b[0] - d[0], by = b[1] - d[1];
            double cx = c[0] - d[0], cy = c[1] - d[1];
            return (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay);
        }

        static bool Overlaps(double[][] pts, int[] s, int[] t, double eps)
        {
            int[][] es = { new[] { s[0], s[1] }, new[] { s[1], s[2] }, new[] { s[2], s[0] } };
            int[][] et = { new[] { t[0], t[1] }, new[] { t[1], t[2] }, new[] { t[2], t[0] } };
            foreach (var e1 in es)
            {
                foreach (var e2 in et)
                {
                    int a = e1[0], b = e1[1], c = e2[0], d = e2[1];
                    double d1 = Cross(pts[a], pts[b], pts[c]);
                    double d2 = Cross(pts[a], pts[b], pts[d]);
                    double d3 = Cross(pts[c], pts[d], pts[a]);
                    double d4 = Cross(pts[c], pts[d], pts[b]);
                    if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) return true;
                }
            }
            return Inside(pts, s, Centre(pts, t), eps) || Inside(pts, t, Centre(pts, s), eps);
        }

        static double[] Centre(double[][] pts, int[] t) => new[] { (pts[t[0]][0] + pts[t[1]][0] + pts[t[2]][0]) / 3.0, (pts[t[0]][1] + pts[t[1]][1] + pts[t[2]][1]) / 3.0 };

        static bool Inside(double[][] pts, int[] t, double[] p, double eps)
        {
            double s = Cross(pts[t[0]], pts[t[1]], pts[t[2]]) < 0 ? -1.0 : 1.0;
            return Cross(pts[t[0]], pts[t[1]], p) * s > eps && Cross(pts[t[1]], pts[t[2]], p) * s > eps && Cross(pts[t[2]], pts[t[0]], p) * s > eps;
        }
    }

    // ---- layer mixing -----------------------------------------------------------------------------

    /// <summary>The animatable part of a pose: what a state machine layer reads and writes.</summary>
    public sealed class PoseFrame
    {
        public Transform2[] Local;
        public Inherit[] Inherit;
        public int[] Attachment;
        public Color4[] Color;
        public Color4[] Dark;
        public bool[] HasDark;
        public int[] DrawOrder;
        public long[] Sequence;
        public readonly Dictionary<long, double[]> Deform = new Dictionary<long, double[]>();
        public IkState[] Ik;
        public double[][] ConstraintState;

        static T[] Copy<T>(T[] from, T[] to)
        {
            if (to == null || to.Length != from.Length) to = new T[from.Length];
            Array.Copy(from, to, from.Length);
            return to;
        }

        static void CopyDeform(Dictionary<long, double[]> from, Dictionary<long, double[]> to)
        {
            to.Clear();
            foreach (var e in from) to[e.Key] = (double[])e.Value.Clone();
        }

        static double[][] CopyStates(double[][] from, double[][] to)
        {
            if (to == null || to.Length != from.Length) to = new double[from.Length][];
            for (int i = 0; i < from.Length; i++) to[i] = Copy(from[i], to[i]);
            return to;
        }

        public void CopyPose(SkeletonPose src)
        {
            Local = Copy(src.Local, Local);
            Inherit = Copy(src.Inherit, Inherit);
            Attachment = Copy(src.Attachment, Attachment);
            Color = Copy(src.Color, Color);
            Dark = Copy(src.Dark, Dark);
            HasDark = Copy(src.HasDark, HasDark);
            DrawOrder = Copy(src.DrawOrder, DrawOrder);
            Sequence = Copy(src.Sequence, Sequence);
            CopyDeform(src.Deform, Deform);
            Ik = Copy(src.Ik, Ik);
            ConstraintState = CopyStates(src.ConstraintState, ConstraintState);
        }

        public void CopyFrame(PoseFrame src)
        {
            Local = Copy(src.Local, Local);
            Inherit = Copy(src.Inherit, Inherit);
            Attachment = Copy(src.Attachment, Attachment);
            Color = Copy(src.Color, Color);
            Dark = Copy(src.Dark, Dark);
            HasDark = Copy(src.HasDark, HasDark);
            DrawOrder = Copy(src.DrawOrder, DrawOrder);
            Sequence = Copy(src.Sequence, Sequence);
            CopyDeform(src.Deform, Deform);
            Ik = Copy(src.Ik, Ik);
            ConstraintState = CopyStates(src.ConstraintState, ConstraintState);
        }

        public PoseFrame Clone()
        {
            var f = new PoseFrame();
            f.CopyFrame(this);
            return f;
        }

        /// <summary>Writes this frame into pose.</summary>
        public void Restore(SkeletonPose pose)
        {
            Array.Copy(Local, pose.Local, Local.Length);
            Array.Copy(Inherit, pose.Inherit, Inherit.Length);
            Array.Copy(Attachment, pose.Attachment, Attachment.Length);
            Array.Copy(Color, pose.Color, Color.Length);
            Array.Copy(Dark, pose.Dark, Dark.Length);
            Array.Copy(HasDark, pose.HasDark, HasDark.Length);
            Array.Copy(DrawOrder, pose.DrawOrder, DrawOrder.Length);
            Array.Copy(Sequence, pose.Sequence, Sequence.Length);
            CopyDeform(Deform, pose.Deform);
            Array.Copy(Ik, pose.Ik, Ik.Length);
            for (int i = 0; i < ConstraintState.Length; i++) Array.Copy(ConstraintState[i], pose.ConstraintState[i], ConstraintState[i].Length);
        }
    }

    /// <summary>A layer's mask, compiled: weights by bone and slot, and by constraint name.</summary>
    public sealed class MachineMask
    {
        public double Default = 1.0;
        public double[] Bones, Slots;
        public List<KeyValuePair<string, double>> Constraints = new List<KeyValuePair<string, double>>();

        public double Named(string name)
        {
            foreach (var c in Constraints)
                if (c.Key == name) return c.Value;
            return Default;
        }
    }

    /// <summary>Accumulates a layer's result R = B + sum(w * (P - B)); discrete values come from the heaviest P.</summary>
    public sealed class PoseMix
    {
        public readonly PoseFrame Base = new PoseFrame();
        public readonly PoseFrame Result = new PoseFrame();
        double best;

        /// <summary>Starts from the pose below the layer.</summary>
        public void Begin(SkeletonPose pose)
        {
            Base.CopyPose(pose);
            Result.CopyFrame(Base);
            best = 0;
        }

        /// <summary>Adds w * (src - B).</summary>
        public void Add(SkeletonPose src, double w) => Add(src.Local, src.Inherit, src.Attachment, src.Color, src.Dark, src.HasDark, src.DrawOrder, src.Sequence, src.Deform, src.Ik, src.ConstraintState, w);

        public void Add(PoseFrame src, double w) => Add(src.Local, src.Inherit, src.Attachment, src.Color, src.Dark, src.HasDark, src.DrawOrder, src.Sequence, src.Deform, src.Ik, src.ConstraintState, w);

        void Add(Transform2[] local, Inherit[] inherit, int[] attachment, Color4[] color, Color4[] dark, bool[] hasDark, int[] drawOrder, long[] sequence,
                 Dictionary<long, double[]> deform, IkState[] ik, double[][] states, double w)
        {
            if (!(w > 0)) return;
            var b = Base;
            var r = Result;
            for (int i = 0; i < r.Local.Length; i++)
            {
                ref var rl = ref r.Local[i];
                var s = local[i];
                var bl = b.Local[i];
                rl.X += w * (s.X - bl.X);
                rl.Y += w * (s.Y - bl.Y);
                rl.Rotation += w * (s.Rotation - bl.Rotation);
                rl.ScaleX += w * (s.ScaleX - bl.ScaleX);
                rl.ScaleY += w * (s.ScaleY - bl.ScaleY);
                rl.ShearX += w * (s.ShearX - bl.ShearX);
                rl.ShearY += w * (s.ShearY - bl.ShearY);
            }
            for (int i = 0; i < r.Color.Length; i++)
            {
                for (int k = 0; k < 4; k++) r.Color[i][k] += w * (color[i][k] - b.Color[i][k]);
                if (r.HasDark[i] && hasDark[i] && b.HasDark[i])
                    for (int k = 0; k < 3; k++) r.Dark[i][k] += w * (dark[i][k] - b.Dark[i][k]);
            }
            // Deform: a missing entry is no deformation (zeros).
            foreach (var e in deform)
            {
                var s = e.Value;
                b.Deform.TryGetValue(e.Key, out var bv);
                if (!r.Deform.TryGetValue(e.Key, out var rv))
                {
                    rv = bv != null ? (double[])bv.Clone() : new double[s.Length];
                    r.Deform[e.Key] = rv;
                }
                for (int j = 0; j < s.Length; j++) rv[j] += w * (s[j] - (bv != null ? bv[j] : 0.0));
            }
            foreach (var e in b.Deform)
            {
                if (deform.ContainsKey(e.Key)) continue;
                if (!r.Deform.TryGetValue(e.Key, out var rv)) continue;
                for (int j = 0; j < e.Value.Length; j++) rv[j] -= w * e.Value[j];
            }
            for (int i = 0; i < r.Ik.Length; i++)
            {
                r.Ik[i].Mix += w * (ik[i].Mix - b.Ik[i].Mix);
                r.Ik[i].Softness += w * (ik[i].Softness - b.Ik[i].Softness);
            }
            for (int i = 0; i < r.ConstraintState.Length; i++)
            {
                var rs = r.ConstraintState[i];
                for (int k = 0; k < rs.Length; k++) rs[k] += w * (states[i][k] - b.ConstraintState[i][k]);
            }
            // Discrete values: from the heaviest contribution (the first on a tie).
            if (w > best)
            {
                best = w;
                Array.Copy(inherit, r.Inherit, r.Inherit.Length);
                Array.Copy(attachment, r.Attachment, r.Attachment.Length);
                Array.Copy(sequence, r.Sequence, r.Sequence.Length);
                Array.Copy(drawOrder, r.DrawOrder, r.DrawOrder.Length);
                for (int i = 0; i < r.Ik.Length; i++)
                {
                    r.Ik[i].BendPositive = ik[i].BendPositive;
                    r.Ik[i].Compress = ik[i].Compress;
                    r.Ik[i].Stretch = ik[i].Stretch;
                }
            }
        }

        /// <summary>Moves pose from B toward R by weight times each value's mask weight.</summary>
        public void Write(SkeletonPose pose, SkeletonData sk, double weight, MachineMask mask)
        {
            var b = Base;
            var r = Result;
            for (int i = 0; i < r.Local.Length; i++)
            {
                double k = weight * (mask != null ? mask.Bones[i] : 1.0);
                var rl = r.Local[i];
                var bl = b.Local[i];
                pose.Local[i] = new Transform2(bl.X + k * (rl.X - bl.X), bl.Y + k * (rl.Y - bl.Y), bl.Rotation + k * (rl.Rotation - bl.Rotation), bl.ScaleX + k * (rl.ScaleX - bl.ScaleX),
                    bl.ScaleY + k * (rl.ScaleY - bl.ScaleY), bl.ShearX + k * (rl.ShearX - bl.ShearX), bl.ShearY + k * (rl.ShearY - bl.ShearY));
                pose.Inherit[i] = k >= 0.5 ? r.Inherit[i] : b.Inherit[i];
            }
            for (int i = 0; i < r.Color.Length; i++)
            {
                double k = weight * (mask != null ? mask.Slots[i] : 1.0);
                bool take = k >= 0.5;
                for (int j = 0; j < 4; j++) pose.Color[i][j] = b.Color[i][j] + k * (r.Color[i][j] - b.Color[i][j]);
                if (r.HasDark[i] && b.HasDark[i])
                {
                    pose.HasDark[i] = true;
                    var d = b.Dark[i];
                    for (int j = 0; j < 3; j++) d[j] = b.Dark[i][j] + k * (r.Dark[i][j] - b.Dark[i][j]);
                    pose.Dark[i] = d;
                }
                else
                {
                    pose.HasDark[i] = take ? r.HasDark[i] : b.HasDark[i];
                    pose.Dark[i] = take ? r.Dark[i] : b.Dark[i];
                }
                pose.Attachment[i] = take ? r.Attachment[i] : b.Attachment[i];
                pose.Sequence[i] = take ? r.Sequence[i] : b.Sequence[i];
            }
            Array.Copy(weight >= 0.5 ? r.DrawOrder : b.DrawOrder, pose.DrawOrder, pose.DrawOrder.Length);
            pose.Deform.Clear();
            foreach (var map in new[] { b.Deform, r.Deform })
            {
                foreach (var e in map)
                {
                    if (pose.Deform.ContainsKey(e.Key)) continue;
                    double k = weight * (mask != null ? mask.Slots[(int)(e.Key >> 32)] : 1.0);
                    r.Deform.TryGetValue(e.Key, out var rv);
                    b.Deform.TryGetValue(e.Key, out var bv);
                    int n = rv != null ? rv.Length : bv != null ? bv.Length : 0;
                    var output = new double[n];
                    for (int j = 0; j < n; j++)
                    {
                        double x = bv != null ? bv[j] : 0.0;
                        output[j] = x + k * ((rv != null ? rv[j] : 0.0) - x);
                    }
                    pose.Deform[e.Key] = output;
                }
            }
            for (int i = 0; i < r.Ik.Length; i++)
            {
                double k = weight * (mask != null ? mask.Named(i < sk.Ik.Count ? sk.Ik[i].Name : "") : 1.0);
                var rv = r.Ik[i];
                var bv = b.Ik[i];
                var src = k >= 0.5 ? rv : bv;
                pose.Ik[i] = new IkState
                {
                    Mix = bv.Mix + k * (rv.Mix - bv.Mix),
                    Softness = bv.Softness + k * (rv.Softness - bv.Softness),
                    BendPositive = src.BendPositive,
                    Compress = src.Compress,
                    Stretch = src.Stretch,
                };
            }
            for (int i = 0; i < r.ConstraintState.Length; i++)
            {
                double k = weight * (mask != null ? mask.Named(i < sk.Constraints.Count ? sk.Constraints[i].Name : "") : 1.0);
                var rs = r.ConstraintState[i];
                var bs = b.ConstraintState[i];
                var ps = pose.ConstraintState[i];
                for (int j = 0; j < ps.Length; j++) ps[j] = bs[j] + k * (rs[j] - bs[j]);
            }
        }
    }

    /// <summary>Inertialization: the gap between the pose a layer had shown and the target fades out along a quintic.</summary>
    public sealed class Inertia
    {
        sealed class Layout
        {
            public int Bones, Slots, Ik, Constraints, Count;
            public bool[] Dark;
            public List<KeyValuePair<long, int>> Deform = new List<KeyValuePair<long, int>>();
        }

        /// <summary>f(index, has, value, ref newValue) returns true to set the value.</summary>
        delegate bool Visit(int i, bool has, double v, ref double nv);

        Layout layout;
        double[][] coef;

        /// <summary>
        /// target: the layer's result from the target alone, at the start. prev, prev2: the layer's last
        /// two results (null when none), dt the seconds between them, t1 the duration.
        /// </summary>
        public static Inertia Begin(PoseFrame target, PoseFrame prev, PoseFrame prev2, double dt, double t1)
        {
            var output = new Inertia { layout = LayoutOf(target, prev) };
            var layout = output.layout;
            var t = Flatten(target, layout);
            var p = prev != null ? Flatten(prev, layout) : null;
            var q = dt > 0 && prev2 != null ? Flatten(prev2, layout) : null;
            output.coef = new double[layout.Count][];
            for (int i = 0; i < layout.Count; i++)
            {
                var c = output.coef[i] = new double[8];
                bool angle = i < layout.Bones * 7 && i % 7 == 2;
                double x0 = p != null ? Gap(p[i] - t[i], angle) : 0.0;
                double v0 = p != null && q != null ? Gap(p[i] - q[i], angle) / dt : 0.0;
                if (double.IsNaN(x0) || double.IsInfinity(x0)) x0 = 0;
                if (double.IsNaN(v0) || double.IsInfinity(v0)) v0 = 0;
                double sign = 1.0;
                if (x0 < 0)
                {
                    x0 = -x0;
                    v0 = -v0;
                    sign = -1.0;
                }
                if (v0 > 0) v0 = 0;
                double tt = t1;
                if (v0 < 0) tt = Num.Min(tt, -5.0 * x0 / v0);
                if (!(tt > 0) || (x0 == 0 && v0 == 0))
                {
                    c[6] = 0;
                    continue;
                }
                double a0 = (-8.0 * v0 * tt - 20.0 * x0) / (tt * tt);
                c[0] = x0;
                c[1] = v0;
                c[2] = a0;
                c[3] = -(a0 * tt * tt + 6.0 * v0 * tt + 12.0 * x0) / (2.0 * Math.Pow(tt, 5));
                c[4] = (3.0 * a0 * tt * tt + 16.0 * v0 * tt + 30.0 * x0) / (2.0 * Math.Pow(tt, 4));
                c[5] = -(3.0 * a0 * tt * tt + 12.0 * v0 * tt + 20.0 * x0) / (2.0 * Math.Pow(tt, 3));
                c[6] = tt;
                c[7] = sign;
            }
            return output;
        }

        double Offset(int i, double t)
        {
            var c = coef[i];
            if (!(t < c[6])) return 0.0;
            double x = c[3] * Math.Pow(t, 5) + c[4] * Math.Pow(t, 4) + c[5] * Math.Pow(t, 3) + (c[2] / 2.0) * t * t + c[1] * t + c[0];
            return c[7] * x;
        }

        /// <summary>Adds the offsets at time t to frame (the target's result now).</summary>
        public void Apply(PoseFrame frame, double t)
        {
            Walk(frame, layout, true, (int i, bool has, double v, ref double nv) =>
            {
                if (!has) return false;
                nv = v + Offset(i, t);
                return true;
            });
        }

        /// <summary>Math.round: halves go up.</summary>
        static double JsRound(double v) => Math.Floor(v + 0.5);

        static double Gap(double d, bool angle) => angle ? d - 360.0 * JsRound(d / 360.0) : d;

        static Layout LayoutOf(PoseFrame target, PoseFrame prev)
        {
            var layout = new Layout { Bones = target.Local.Length, Slots = target.Color.Length, Ik = target.Ik.Length, Constraints = target.ConstraintState.Length };
            layout.Dark = new bool[layout.Slots];
            for (int i = 0; i < layout.Slots; i++) layout.Dark[i] = target.HasDark[i] && (prev == null || (i < prev.HasDark.Length && prev.HasDark[i]));
            var keys = new List<long>(target.Deform.Keys);
            keys.Sort();
            foreach (var k in keys) layout.Deform.Add(new KeyValuePair<long, int>(k, target.Deform[k].Length));
            if (prev != null)
            {
                var more = new List<long>();
                foreach (var k in prev.Deform.Keys)
                    if (!target.Deform.ContainsKey(k)) more.Add(k);
                more.Sort();
                foreach (var k in more) layout.Deform.Add(new KeyValuePair<long, int>(k, prev.Deform[k].Length));
            }
            int count = 0;
            Walk(target.Clone(), layout, false, (int i, bool has, double v, ref double nv) =>
            {
                count++;
                return false;
            });
            layout.Count = count;
            return layout;
        }

        static double[] Flatten(PoseFrame frame, Layout layout)
        {
            var output = new double[layout.Count];
            Walk(frame.Clone(), layout, false, (int i, bool has, double v, ref double nv) =>
            {
                output[i] = has ? v : double.NaN;
                return false;
            });
            return output;
        }

        /// <summary>
        /// Visits each value of layout in frame. A value the frame lacks is visited with has = false. A
        /// missing deform entry is zeros; with create it is added.
        /// </summary>
        static void Walk(PoseFrame frame, Layout layout, bool create, Visit f)
        {
            int i = 0;
            double nv = 0;
            for (int b = 0; b < layout.Bones; b++)
            {
                if (b < frame.Local.Length)
                {
                    var t = frame.Local[b];
                    double[] v = { t.X, t.Y, t.Rotation, t.ScaleX, t.ScaleY, t.ShearX, t.ShearY };
                    for (int k = 0; k < 7; k++, i++)
                        if (f(i, true, v[k], ref nv)) v[k] = nv;
                    frame.Local[b] = new Transform2(v[0], v[1], v[2], v[3], v[4], v[5], v[6]);
                }
                else
                {
                    for (int k = 0; k < 7; k++, i++) f(i, false, 0.0, ref nv);
                }
            }
            for (int s = 0; s < layout.Slots; s++)
            {
                if (s < frame.Color.Length)
                {
                    for (int k = 0; k < 4; k++, i++)
                        if (f(i, true, frame.Color[s][k], ref nv)) frame.Color[s][k] = nv;
                }
                else
                {
                    for (int k = 0; k < 4; k++, i++) f(i, false, 0.0, ref nv);
                }
                if (!layout.Dark[s]) continue;
                if (s < frame.HasDark.Length && frame.HasDark[s])
                {
                    for (int k = 0; k < 3; k++, i++)
                        if (f(i, true, frame.Dark[s][k], ref nv)) frame.Dark[s][k] = nv;
                }
                else
                {
                    for (int k = 0; k < 3; k++, i++) f(i, false, 0.0, ref nv);
                }
            }
            foreach (var e in layout.Deform)
            {
                int length = e.Value;
                if (create && !frame.Deform.ContainsKey(e.Key)) frame.Deform[e.Key] = new double[length];
                if (frame.Deform.TryGetValue(e.Key, out var v))
                {
                    if (v.Length == length)
                    {
                        for (int k = 0; k < length; k++, i++)
                            if (f(i, true, v[k], ref nv)) v[k] = nv;
                    }
                    else
                    {
                        for (int k = 0; k < length; k++, i++) f(i, false, 0.0, ref nv);
                    }
                }
                else
                {
                    for (int k = 0; k < length; k++, i++) f(i, true, 0.0, ref nv);
                }
            }
            for (int k = 0; k < layout.Ik; k++, i += 2)
            {
                if (k < frame.Ik.Length)
                {
                    if (f(i, true, frame.Ik[k].Mix, ref nv)) frame.Ik[k].Mix = nv;
                    if (f(i + 1, true, frame.Ik[k].Softness, ref nv)) frame.Ik[k].Softness = nv;
                }
                else
                {
                    f(i, false, 0.0, ref nv);
                    f(i + 1, false, 0.0, ref nv);
                }
            }
            for (int k = 0; k < layout.Constraints; k++)
            {
                if (k >= frame.ConstraintState.Length) continue;
                var s = frame.ConstraintState[k];
                for (int j = 0; j < s.Length; j++)
                    if (f(i + j, true, s[j], ref nv)) s[j] = nv;
                i += s.Length;
            }
        }
    }

    // ---- compiled machines ------------------------------------------------------------------------

    public enum InputKind : byte { Bool, Number, Trigger, Enum, Vector2 }

    public sealed class InputData
    {
        public string Name;
        public InputKind Kind;
        /// <summary>The first value slot (a vector2 owns two: x, then y).</summary>
        public int Slot;
        public double Min = double.NegativeInfinity, Max = double.PositiveInfinity;
        public List<string> Values = new List<string>();
        public double[] Default = { 0.0 };
        /// <summary>Seconds a fired trigger waits for a transition (0: only the next update).</summary>
        public double Buffer;
    }

    public enum StateKind : byte { Animation, Blend1d, Blend2d, Direct, Empty }

    public enum SyncMode : byte { Normalized, Markers, None }

    public sealed class PointData
    {
        public int Animation;
        /// <summary>1D position.</summary>
        public double At;
        /// <summary>2D position.</summary>
        public double[] At2 = { 0.0, 0.0 };
        /// <summary>A direct blend's weight input.</summary>
        public int Input;
    }

    public enum ActionKind : byte { SetInput, Fire, Event }

    public sealed class MachineAction
    {
        public ActionKind Kind;
        public int Input;
        public double[] Value;
        public string Name;
        public long? Int;
        public double? Float;
        public string String;
    }

    public sealed class StateData
    {
        public string Name;
        public int Index;
        public StateKind Kind;
        public int Group = -1;
        /// <summary>The groups containing the state, outermost first.</summary>
        public List<int> Groups = new List<int>();
        public double Speed;
        public int SpeedInput = -1;
        public bool Looping;
        public int Animation = -1;
        public int Input = -1;
        public List<PointData> Points = new List<PointData>();
        public SyncMode Sync;
        public bool Directional;
        internal double[][] At = new double[0][];
        internal BlendTriangulation Triangulation;
        internal BlendDirections Directions;
        public List<MachineAction> Enter = new List<MachineAction>(), Exit = new List<MachineAction>();
        public List<int> Transitions = new List<int>();
    }

    public sealed class GroupData
    {
        public string Name;
        public int Parent = -1;
        public int Entry;
        public List<int> Transitions = new List<int>();
    }

    public enum InterruptMode : byte { None, Source, Target, SourceThenTarget, TargetThenSource }

    public enum TransitionFrom : byte { Any, Group, State }

    public struct MachineCondition
    {
        /// <summary>0: the value (or x), 1: y, 2: length.</summary>
        public int Component;
        public int Slot;
        public int Op;
        public double Value;
    }

    public sealed class TransitionData
    {
        /// <summary>Index in the layer's list (-1 for SetState).</summary>
        public int Index = -1;
        public TransitionFrom FromKind = TransitionFrom.Any;
        /// <summary>The group or state of FromKind.</summary>
        public int From = -1;
        public int To;
        public List<MachineCondition> Conditions = new List<MachineCondition>();
        public double? ExitTime;
        /// <summary>The part of the source, in normalized time, in which it may fire: start and end, or null.</summary>
        public double[] Window;
        /// <summary>Its share in a random pick among the weighted transitions that may fire (0: not random).</summary>
        public double Weight;
        /// <summary>Whether a random pick may take it twice in a row.</summary>
        public bool Repeat = true;
        public double Duration;
        public bool NormalizedDuration;
        public double Offset;
        public Curve Curve = Curve.Linear;
        public bool Smooth, Inertialize, SyncMarkers;
        public InterruptMode Interrupt = InterruptMode.None;
        public bool Ordered = true, Self = true;
        public List<MachineAction> Actions = new List<MachineAction>();
    }

    public sealed class LayerData
    {
        public string Name;
        public bool Additive;
        public double Weight;
        public int WeightInput = -1;
        /// <summary>Null when the layer has no mask.</summary>
        public MachineMask Mask;
        public int Entry;
        public List<StateData> States = new List<StateData>();
        public List<GroupData> Groups = new List<GroupData>();
        public List<TransitionData> Transitions = new List<TransitionData>();
        public List<int> Any = new List<int>();
    }

    /// <summary>A compiled machine (shared by every character that plays it).</summary>
    public sealed class MachineData
    {
        /// <summary>The newest state machine format version this runtime reads.</summary>
        public const double Version = 1.0;

        public string Name;
        public List<InputData> Inputs = new List<InputData>();
        public int Slots;
        public List<LayerData> Layers = new List<LayerData>();

        /// <summary>Names of the machines stored with the skeleton.</summary>
        public static List<string> Names(SkeletonData sk)
        {
            var output = new List<string>();
            if (sk.StateMachines == null) return output;
            foreach (var m in sk.StateMachines["machines"].AsArray)
                if (m["name"].AsString != null) output.Add(m["name"].AsString);
            return output;
        }

        static LoadException Fail(string what) => new LoadException("state machine: " + what);

        /// <summary>Compiles machine name (the first when null) of the skeleton. Throws LoadException.</summary>
        public static MachineData Compile(SkeletonData sk, string name)
        {
            var sm = sk.StateMachines ?? throw Fail("the skeleton has no state machines");
            double version = sm.Num("version", 1.0);
            if (version > Version) throw Fail($"the state machines use format version {version}; this runtime reads up to {Version}");
            Json m = null;
            var list = sm["machines"].AsArray;
            if (name == null) m = list.Count > 0 ? list[0] : null;
            else
                foreach (var x in list)
                    if (x["name"].AsString == name)
                    {
                        m = x;
                        break;
                    }
            if (m == null) throw Fail($"no state machine named '{name}'");
            return new Compiler(sk).Compile(m);
        }

        sealed class Compiler
        {
            readonly SkeletonData sk;
            readonly List<InputData> inputs = new List<InputData>();

            public Compiler(SkeletonData sk) => this.sk = sk;

            int AnimationOf(Json n)
            {
                string name = n.AsString ?? "";
                int a = sk.FindAnimation(name);
                if (a < 0) throw Fail($"unknown animation '{name}'");
                return a;
            }

            int InputOf(Json n)
            {
                string name = n.AsString;
                if (name == null) return -1;
                int i = inputs.FindIndex(x => x.Name == name);
                if (i < 0) throw Fail($"unknown input '{name}'");
                return i;
            }

            List<MachineAction> Actions(Json list, string on)
            {
                var output = new List<MachineAction>();
                foreach (var a in list.AsArray)
                {
                    if (on != null && a["on"].AsString != on) continue;
                    switch (a["type"].AsString)
                    {
                        case "event":
                            double? iv = a["int"].AsNumber;
                            output.Add(new MachineAction
                            {
                                Kind = ActionKind.Event,
                                Name = a.StrOr("name", ""),
                                Int = iv.HasValue ? Num.ToLong(iv.Value) : (long?)null,
                                Float = a["float"].AsNumber,
                                String = a["string"].AsString,
                            });
                            break;
                        case "fire":
                            int fi = InputOf(a["input"]);
                            output.Add(new MachineAction { Kind = ActionKind.Fire, Input = fi < 0 ? 0 : fi });
                            break;
                        default:
                            int si = InputOf(a["input"]);
                            if (si < 0) throw Fail("an action has no input");
                            output.Add(new MachineAction { Kind = ActionKind.SetInput, Input = si, Value = InputValueJson(inputs[si], a["value"]) });
                            break;
                    }
                }
                return output;
            }

            static bool JsonTruthy(Json v)
            {
                switch (v.Type)
                {
                    case JsonType.Null: return false;
                    case JsonType.Bool: return v.AsBool.Value;
                    case JsonType.Num: return v.AsNumber.Value != 0 && !double.IsNaN(v.AsNumber.Value);
                    case JsonType.Str: return v.AsString.Length > 0;
                    default: return true;
                }
            }

            static double[] InputValueJson(InputData input, Json v)
            {
                switch (input.Kind)
                {
                    case InputKind.Bool: return new[] { JsonTruthy(v) ? 1.0 : 0.0 };
                    case InputKind.Number: return new[] { StateMachine.Clamp(v.AsNumber ?? 0.0, input.Min, input.Max) };
                    case InputKind.Enum: return new[] { v.AsString != null ? (double)input.Values.IndexOf(v.AsString) : -1.0 };
                    case InputKind.Vector2:
                        var a = v.AsArray;
                        return new[] { a.Count > 0 ? a[0].AsNumber ?? 0.0 : 0.0, a.Count > 1 ? a[1].AsNumber ?? 0.0 : 0.0 };
                    default: return new[] { 1.0 };
                }
            }

            static int OpCode(string op)
            {
                switch (op)
                {
                    case "==": return 0;
                    case "!=": return 1;
                    case "<": return 2;
                    case "<=": return 3;
                    case ">": return 4;
                    default: return 5;
                }
            }

            public MachineData Compile(Json m)
            {
                int slots = 0;
                foreach (var def in m["inputs"].AsArray)
                {
                    string name = def.StrOr("name", "");
                    InputKind kind;
                    switch (def["type"].AsString)
                    {
                        case "bool": kind = InputKind.Bool; break;
                        case "number": kind = InputKind.Number; break;
                        case "trigger": kind = InputKind.Trigger; break;
                        case "enum": kind = InputKind.Enum; break;
                        case "vector2": kind = InputKind.Vector2; break;
                        default: throw Fail($"input '{name}' has an unknown type");
                    }
                    var input = new InputData { Name = name, Kind = kind, Slot = slots };
                    switch (kind)
                    {
                        case InputKind.Number:
                            input.Min = def["min"].AsNumber ?? double.NegativeInfinity;
                            input.Max = def["max"].AsNumber ?? double.PositiveInfinity;
                            input.Default = new[] { StateMachine.Clamp(def["default"].AsNumber ?? 0.0, input.Min, input.Max) };
                            break;
                        case InputKind.Bool:
                            input.Default = new[] { def["default"].AsBool == true ? 1.0 : 0.0 };
                            break;
                        case InputKind.Enum:
                            foreach (var v in def["values"].AsArray) input.Values.Add(v.AsString ?? "");
                            string d = def["default"].AsString;
                            input.Default = new[] { d == null ? 0.0 : input.Values.IndexOf(d) };
                            break;
                        case InputKind.Trigger:
                            input.Buffer = def["buffer"].AsNumber ?? 0.0;
                            break;
                        case InputKind.Vector2:
                            var dv = def["default"].AsArray;
                            input.Default = dv.Count == 2 ? new[] { dv[0].AsNumber ?? 0.0, dv[1].AsNumber ?? 0.0 } : new[] { 0.0, 0.0 };
                            break;
                    }
                    slots += kind == InputKind.Vector2 ? 2 : 1;
                    inputs.Add(input);
                }
                var output = new MachineData { Name = m.StrOr("name", ""), Inputs = inputs, Slots = slots };
                foreach (var l in m["layers"].AsArray) output.Layers.Add(Layer(l));
                return output;
            }

            LayerData Layer(Json l)
            {
                var groupsJson = l["groups"].AsArray;
                var statesJson = l["states"].AsArray;
                int GroupIndex(string n) => groupsJson.FindIndex(g => g["name"].AsString == n);
                int StateIndex(string n) => statesJson.FindIndex(s => s["name"].AsString == n);
                int Leaf(string n)
                {
                    for (int k = 0; k <= groupsJson.Count; k++)
                    {
                        int s = StateIndex(n);
                        if (s >= 0) return s;
                        int g = GroupIndex(n);
                        if (g < 0) break;
                        n = groupsJson[g].StrOr("entry", "");
                    }
                    throw Fail($"unknown state '{n}'");
                }
                var layer = new LayerData();
                foreach (var g in groupsJson)
                {
                    var group = new GroupData { Name = g.StrOr("name", "") };
                    string parent = g["parent"].AsString;
                    if (parent != null)
                    {
                        group.Parent = GroupIndex(parent);
                        if (group.Parent < 0) throw Fail($"unknown group '{parent}'");
                    }
                    group.Entry = Leaf(group.Name);
                    layer.Groups.Add(group);
                }
                for (int index = 0; index < statesJson.Count; index++)
                {
                    var s = statesJson[index];
                    StateKind kind;
                    switch (s["type"].AsString)
                    {
                        case "animation": kind = StateKind.Animation; break;
                        case "blend1d": kind = StateKind.Blend1d; break;
                        case "blend2d": kind = StateKind.Blend2d; break;
                        case "direct": kind = StateKind.Direct; break;
                        case "empty": kind = StateKind.Empty; break;
                        default: throw Fail("state has an unknown type");
                    }
                    var st = new StateData { Name = s.StrOr("name", ""), Index = index, Kind = kind };
                    string group = s["group"].AsString;
                    if (group != null)
                    {
                        st.Group = GroupIndex(group);
                        if (st.Group < 0) throw Fail($"unknown group '{group}'");
                    }
                    switch (s["sync"].AsString)
                    {
                        case "normalized": st.Sync = SyncMode.Normalized; break;
                        case "markers": st.Sync = SyncMode.Markers; break;
                        case "none": st.Sync = SyncMode.None; break;
                        default: st.Sync = kind == StateKind.Direct ? SyncMode.None : SyncMode.Normalized; break;
                    }
                    st.Speed = s["speed"].AsNumber ?? 1.0;
                    st.SpeedInput = InputOf(s["speedInput"]);
                    st.Looping = s["loop"].AsBool ?? true;
                    st.Directional = s["mode"].AsString == "directional";
                    st.Enter = Actions(s["actions"], "enter");
                    st.Exit = Actions(s["actions"], "exit");
                    switch (kind)
                    {
                        case StateKind.Animation:
                            st.Animation = AnimationOf(s["animation"]);
                            break;
                        case StateKind.Blend1d:
                            st.Input = InputOf(s["input"]);
                            foreach (var p in s["points"].AsArray) st.Points.Add(new PointData { Animation = AnimationOf(p["animation"]), At = p["at"].AsNumber ?? 0.0 });
                            // Sorted by position; equal positions keep file order (the sort is stable).
                            Blend2D.StableSort(st.Points, (a, b) => a.At < b.At ? -1 : b.At < a.At ? 1 : 0);
                            break;
                        case StateKind.Blend2d:
                            st.Input = InputOf(s["input"]);
                            foreach (var p in s["points"].AsArray)
                            {
                                var at = p["at"].AsArray;
                                st.Points.Add(new PointData { Animation = AnimationOf(p["animation"]), At2 = new[] { at.Count > 0 ? at[0].AsNumber ?? 0.0 : 0.0, at.Count > 1 ? at[1].AsNumber ?? 0.0 : 0.0 } });
                            }
                            st.At = st.Points.ConvertAll(p => p.At2).ToArray();
                            if (st.Directional) st.Directions = Blend2D.Directions(st.At);
                            else st.Triangulation = Blend2D.Triangulate(st.At);
                            break;
                        case StateKind.Direct:
                            foreach (var p in s["points"].AsArray)
                            {
                                int input = InputOf(p["input"]);
                                if (input < 0) throw Fail("a direct blend point has no input");
                                st.Points.Add(new PointData { Input = input, Animation = AnimationOf(p["animation"]) });
                            }
                            break;
                    }
                    if ((kind == StateKind.Blend1d || kind == StateKind.Blend2d) && (st.Input < 0 || st.Points.Count == 0)) throw Fail($"blend state '{st.Name}' needs an input and points");
                    layer.States.Add(st);
                }
                foreach (var st in layer.States)
                {
                    for (int g = st.Group; g >= 0; g = layer.Groups[g].Parent) st.Groups.Insert(0, g);
                }
                var trs = l["transitions"].AsArray;
                for (int i = 0; i < trs.Count; i++)
                {
                    var t = trs[i];
                    var tr = new TransitionData { Index = i };
                    string fromName = t.StrOr("from", "");
                    int g = GroupIndex(fromName), s = StateIndex(fromName);
                    if (fromName == "any")
                    {
                        layer.Any.Add(i);
                    }
                    else if (g >= 0)
                    {
                        layer.Groups[g].Transitions.Add(i);
                        tr.FromKind = TransitionFrom.Group;
                        tr.From = g;
                    }
                    else if (s >= 0)
                    {
                        layer.States[s].Transitions.Add(i);
                        tr.FromKind = TransitionFrom.State;
                        tr.From = s;
                    }
                    else
                    {
                        throw Fail($"unknown state '{fromName}'");
                    }
                    foreach (var c in t["conditions"].AsArray)
                    {
                        int ii = InputOf(c["input"]);
                        if (ii < 0) throw Fail("a condition has no input");
                        var input = inputs[ii];
                        var cond = new MachineCondition { Slot = input.Slot, Op = OpCode(c["op"].AsString) };
                        switch (input.Kind)
                        {
                            case InputKind.Bool:
                                cond.Op = 0;
                                cond.Value = c["value"].AsBool == false ? 0.0 : 1.0;
                                break;
                            case InputKind.Trigger:
                                cond.Op = 0;
                                cond.Value = 1.0;
                                break;
                            case InputKind.Number: cond.Value = c["value"].AsNumber ?? 0.0; break;
                            case InputKind.Enum: cond.Value = c["value"].AsString != null ? input.Values.IndexOf(c["value"].AsString) : -1.0; break;
                            case InputKind.Vector2:
                                string comp = c["component"].AsString;
                                cond.Component = comp == "y" ? 1 : comp == "length" ? 2 : 0;
                                cond.Value = c["value"].AsNumber ?? 0.0;
                                break;
                        }
                        tr.Conditions.Add(cond);
                    }
                    var curve = t["curve"];
                    var cp = curve.AsArray;
                    if (curve.IsArray && cp.Count == 4) tr.Curve = Curve.Bezier(cp[0].AsNumber ?? 0.0, cp[1].AsNumber ?? 0.0, cp[2].AsNumber ?? 1.0, cp[3].AsNumber ?? 1.0);
                    tr.To = Leaf(t.StrOr("to", ""));
                    tr.ExitTime = t["exitTime"].AsNumber;
                    var window = t["window"].AsArray;
                    if (t["window"].IsArray && window.Count == 2) tr.Window = new[] { window[0].AsNumber ?? 0.0, window[1].AsNumber ?? 1.0 };
                    tr.Weight = t["weight"].AsNumber ?? 0.0;
                    tr.Repeat = t["repeat"].AsBool ?? true;
                    tr.Duration = t["duration"].AsNumber ?? 0.0;
                    tr.NormalizedDuration = t["durationUnit"].AsString == "normalized";
                    tr.Offset = t["offset"].AsNumber ?? 0.0;
                    tr.Smooth = curve.AsString == "smooth";
                    tr.Inertialize = t["mode"].AsString == "inertialize";
                    tr.SyncMarkers = t["syncMarkers"].AsBool ?? false;
                    switch (t["interrupt"].AsString)
                    {
                        case "source": tr.Interrupt = InterruptMode.Source; break;
                        case "target": tr.Interrupt = InterruptMode.Target; break;
                        case "sourceThenTarget": tr.Interrupt = InterruptMode.SourceThenTarget; break;
                        case "targetThenSource": tr.Interrupt = InterruptMode.TargetThenSource; break;
                        default: tr.Interrupt = InterruptMode.None; break;
                    }
                    tr.Ordered = t["orderedInterruption"].AsBool ?? true;
                    tr.Self = t["self"].AsBool ?? false;
                    tr.Actions = Actions(t["actions"], null);
                    layer.Transitions.Add(tr);
                }
                var mj = l["mask"];
                if (mj.IsObject)
                {
                    double d = mj["default"].AsNumber ?? 1.0;
                    var mask = new MachineMask { Default = d, Bones = new double[sk.Bones.Count], Slots = new double[sk.Slots.Count] };
                    for (int i = 0; i < mask.Bones.Length; i++) mask.Bones[i] = d;
                    for (int i = 0; i < mask.Slots.Length; i++) mask.Slots[i] = d;
                    foreach (var e in mj["bones"].Entries)
                    {
                        int b = sk.FindBone(e.Key);
                        if (b >= 0) mask.Bones[b] = e.Value.AsNumber ?? d;
                    }
                    foreach (var e in mj["slots"].Entries)
                    {
                        int sl = sk.FindSlot(e.Key);
                        if (sl >= 0) mask.Slots[sl] = e.Value.AsNumber ?? d;
                    }
                    foreach (var e in mj["constraints"].Entries) mask.Constraints.Add(new KeyValuePair<string, double>(e.Key, e.Value.AsNumber ?? d));
                    layer.Mask = mask;
                }
                if (layer.States.Count == 0) throw Fail("a layer has no states");
                layer.Name = l.StrOr("name", "");
                layer.Additive = l["mode"].AsString == "additive";
                layer.Weight = l["weight"].AsNumber ?? 1.0;
                layer.WeightInput = InputOf(l["weightInput"]);
                layer.Entry = Leaf(l.StrOr("entry", ""));
                return layer;
            }
        }
    }

    // ---- playback ---------------------------------------------------------------------------------

    /// <summary>An input value as StateMachine.Set takes it and Get gives it.</summary>
    public struct MachineValue
    {
        public enum ValueKind : byte { Bool, Number, Enum, Vector }

        public ValueKind Kind;
        public bool BoolValue;
        public double NumberValue;
        public string EnumValue;
        public double X, Y;

        public static MachineValue Bool(bool v) => new MachineValue { Kind = ValueKind.Bool, BoolValue = v };
        public static MachineValue Number(double v) => new MachineValue { Kind = ValueKind.Number, NumberValue = v };
        public static MachineValue Enum(string v) => new MachineValue { Kind = ValueKind.Enum, EnumValue = v };
        public static MachineValue Vector(double x, double y) => new MachineValue { Kind = ValueKind.Vector, X = x, Y = y };
    }

    public enum MachineEventKind : byte { StateEnter, StateExit, TransitionStart, TransitionEnd, Event }

    /// <summary>What a state machine reports, in order. Layers and states are indices (MachineData has their names).</summary>
    public struct MachineEvent
    {
        public MachineEventKind Kind;
        public int Layer;
        /// <summary>StateEnter, StateExit, Event.</summary>
        public int State;
        /// <summary>TransitionStart, TransitionEnd.</summary>
        public int From, To;
        /// <summary>Event: an event key of the playing animation, or an event action.</summary>
        public SkeletonEvent Event;
    }

    /// <summary>One character's state machine.</summary>
    public sealed class StateMachine
    {
        sealed class Track
        {
            public int State;
            public double Time, LastTime, Phase, LastPhase, N0, N1;
            public double[] PointTimes = new double[0], LastPointTimes = new double[0], Weights;
            public bool Fresh = true;
        }

        sealed class Active
        {
            public TransitionData Tr;
            public Track Source;
            public int SourceState;
            public double Elapsed, Duration;
            public bool Frozen;
            public PoseFrame Frame;
            public Inertia Inertia;
        }

        sealed class Layer
        {
            public Track Current;
            public Active Transition;
            public PoseFrame Result, PrevResult;
            public double ResultDt;
            public List<int> Travel;
        }

        public readonly MachineData Data;
        /// <summary>Seconds since the last Apply, simulated by physics constraints then.</summary>
        public double PhysicsDelta;

        readonly double[] values, triggerStamp;
        /// <summary>Per slot: the seconds a fired trigger still waits for a transition (its buffer).</summary>
        readonly double[] triggerLeft;
        /// <summary>Per slot: whether a transition used the trigger (kept until it is fired again).</summary>
        readonly bool[] triggerUsed;
        /// <summary>The seed the next machine gets.</summary>
        static int nextSeed;
        uint seed;
        /// <summary>The random generator's state.</summary>
        uint random;
        /// <summary>Per layer and transition: true for the last one picked at random among those with its From.</summary>
        readonly bool[][] picked;
        readonly List<int> weighted = new List<int>();
        double updates;
        readonly PoseMix mix = new PoseMix();
        readonly bool inertial;
        readonly List<Marker>[] markers;
        readonly double[] durations;
        Layer[] layers;
        bool started;
        readonly List<MachineEvent> events = new List<MachineEvent>();

        /// <summary>The machine name (the first when null) of the skeleton. Throws LoadException.</summary>
        public StateMachine(SkeletonData sk, string name = null) : this(sk, MachineData.Compile(sk, name)) { }

        /// <summary>A machine from compiled data (shared by every character that plays it).</summary>
        public StateMachine(SkeletonData sk, MachineData data)
        {
            Data = data;
            markers = new List<Marker>[sk.Animations.Count];
            durations = new double[sk.Animations.Count];
            for (int a = 0; a < markers.Length; a++)
            {
                var list = new List<Marker>(sk.Animations[a].Markers);
                Blend2D.StableSort(list, (x, y) => x.Time < y.Time ? -1 : y.Time < x.Time ? 1 : 0);
                markers[a] = list;
                durations[a] = sk.Animations[a].Duration;
            }
            foreach (var l in data.Layers)
                foreach (var t in l.Transitions)
                    if (t.Inertialize) inertial = true;
            values = new double[data.Slots];
            triggerStamp = new double[data.Slots];
            triggerLeft = new double[data.Slots];
            triggerUsed = new bool[data.Slots];
            picked = new bool[data.Layers.Count][];
            for (int i = 0; i < picked.Length; i++) picked[i] = new bool[data.Layers[i].Transitions.Count];
            seed = unchecked((uint)System.Threading.Interlocked.Increment(ref nextSeed));
            Reset();
        }

        internal static double Clamp(double v, double lo, double hi) => v < lo ? lo : v > hi ? hi : v;

        /// <summary>Back to the start: default inputs, every layer at its entry (entered on the next update).</summary>
        public void Reset()
        {
            foreach (var input in Data.Inputs)
                for (int k = 0; k < input.Default.Length; k++) values[input.Slot + k] = input.Default[k];
            for (int i = 0; i < triggerStamp.Length; i++)
            {
                triggerStamp[i] = -1.0;
                triggerLeft[i] = 0.0;
                triggerUsed[i] = false;
            }
            random = seed;
            foreach (var p in picked) Array.Clear(p, 0, p.Length);
            layers = new Layer[Data.Layers.Count];
            for (int i = 0; i < layers.Length; i++) layers[i] = new Layer();
            started = false;
        }

        /// <summary>Starts the random picks from seed: the same seed, inputs and updates give the same picks in every runtime. Reset starts from it again. Without one, each machine made gets the next number.</summary>
        public void SetSeed(uint value)
        {
            seed = value;
            random = value;
        }

        /// <summary>The next random number, 0 up to 1 (mulberry32, as every runtime).</summary>
        double NextRandom()
        {
            unchecked
            {
                random += 0x6d2b79f5u;
                uint x = random;
                x = (x ^ (x >> 15)) * (x | 1u);
                x ^= x + (x ^ (x >> 7)) * (x | 61u);
                return (x ^ (x >> 14)) / 4294967296.0;
            }
        }

        static bool SameFrom(TransitionData a, TransitionData b) => a.FromKind == b.FromKind && a.From == b.From;

        /// <summary>Picks one of the weighted transitions (with a weight, that may fire now) by weight.</summary>
        int Pick(int li)
        {
            var transitions = Data.Layers[li].Transitions;
            var last = picked[li];
            var first = transitions[weighted[0]];
            // One that does not repeat sits out when it was the last one picked, if there is another.
            if (weighted.Count > 1)
                for (int k = weighted.Count - 1; k >= 0; k--)
                    if (!transitions[weighted[k]].Repeat && last[weighted[k]]) weighted.RemoveAt(k);
            int chosen = weighted[weighted.Count - 1];
            if (weighted.Count > 1)
            {
                double total = 0.0;
                foreach (int i in weighted) total += transitions[i].Weight;
                double r = NextRandom() * total;
                foreach (int i in weighted)
                {
                    r -= transitions[i].Weight;
                    if (r < 0.0)
                    {
                        chosen = i;
                        break;
                    }
                }
            }
            for (int i = 0; i < transitions.Count; i++)
                if (SameFrom(transitions[i], first)) last[i] = i == chosen;
            return chosen;
        }

        /// <summary>Takes the events reported since the last call.</summary>
        public List<MachineEvent> DrainEvents()
        {
            var output = new List<MachineEvent>(events);
            events.Clear();
            return output;
        }

        /// <summary>Moves the events reported since the last call into output (cleared first), without allocating.</summary>
        public void DrainEvents(List<MachineEvent> output)
        {
            output.Clear();
            output.AddRange(events);
            events.Clear();
        }

        int InputIndex(string name) => Data.Inputs.FindIndex(i => i.Name == name);

        /// <summary>Sets an input. False, changing nothing, for an unknown input or a value of the wrong kind. A trigger takes Bool(true) (the same as Fire).</summary>
        public bool Set(string name, MachineValue value)
        {
            int i = InputIndex(name);
            if (i < 0) return false;
            var input = Data.Inputs[i];
            double[] v;
            if (input.Kind == InputKind.Bool && value.Kind == MachineValue.ValueKind.Bool) v = new[] { value.BoolValue ? 1.0 : 0.0 };
            else if (input.Kind == InputKind.Number && value.Kind == MachineValue.ValueKind.Number && !double.IsNaN(value.NumberValue) && !double.IsInfinity(value.NumberValue))
                v = new[] { Clamp(value.NumberValue, input.Min, input.Max) };
            else if (input.Kind == InputKind.Trigger && value.Kind == MachineValue.ValueKind.Bool && value.BoolValue) return Fire(name);
            else if (input.Kind == InputKind.Enum && value.Kind == MachineValue.ValueKind.Enum)
            {
                int k = input.Values.IndexOf(value.EnumValue);
                if (k < 0) return false;
                v = new[] { (double)k };
            }
            else if (input.Kind == InputKind.Vector2 && value.Kind == MachineValue.ValueKind.Vector && IsFinite(value.X) && IsFinite(value.Y)) v = new[] { value.X, value.Y };
            else return false;
            for (int k = 0; k < v.Length; k++) values[input.Slot + k] = v[k];
            return true;
        }

        static bool IsFinite(double v) => !double.IsNaN(v) && !double.IsInfinity(v);

        /// <summary>An input's value (a trigger: whether it is set), or null if unknown.</summary>
        public MachineValue? Get(string name)
        {
            int i = InputIndex(name);
            if (i < 0) return null;
            var input = Data.Inputs[i];
            double v = values[input.Slot];
            switch (input.Kind)
            {
                case InputKind.Bool:
                case InputKind.Trigger: return MachineValue.Bool(v != 0);
                case InputKind.Enum: return MachineValue.Enum(v >= 0 && v < input.Values.Count ? input.Values[(int)v] : "");
                case InputKind.Vector2: return MachineValue.Vector(v, values[input.Slot + 1]);
                default: return MachineValue.Number(v);
            }
        }

        /// <summary>Fires a trigger: it stays set until the end of the next update or, with a buffer, until a transition uses it or the buffer's seconds have passed. False if not a trigger.</summary>
        public bool Fire(string name)
        {
            int i = InputIndex(name);
            if (i < 0) return false;
            var input = Data.Inputs[i];
            if (input.Kind != InputKind.Trigger) return false;
            SetTrigger(input, updates);
            return true;
        }

        /// <summary>Sets a trigger, for update stamp and as long after it as its buffer lasts.</summary>
        void SetTrigger(InputData input, double stamp)
        {
            values[input.Slot] = 1.0;
            triggerStamp[input.Slot] = stamp;
            triggerLeft[input.Slot] = input.Buffer;
            triggerUsed[input.Slot] = false;
        }

        /// <summary>Index of a layer by name, or -1.</summary>
        public int LayerIndex(string name) => Data.Layers.FindIndex(l => l.Name == name);

        /// <summary>Name of a layer's current state (the target while a transition blends).</summary>
        public string CurrentState(int layer)
        {
            if (layer < 0 || layer >= Data.Layers.Count) return null;
            var d = Data.Layers[layer];
            var l = layers[layer];
            return d.States[l.Current != null ? l.Current.State : d.Entry].Name;
        }

        /// <summary>The transition blending on a layer: from, to and progress 0..1. False when none.</summary>
        public bool TransitionOf(int layer, out string from, out string to, out double progress)
        {
            from = to = null;
            progress = 0;
            if (layer < 0 || layer >= Data.Layers.Count) return false;
            var d = Data.Layers[layer];
            var l = layers[layer];
            if (l.Transition == null || l.Current == null) return false;
            from = d.States[l.Transition.SourceState].Name;
            to = d.States[l.Current.State].Name;
            progress = Num.Min(l.Transition.Elapsed / l.Transition.Duration, 1.0);
            return true;
        }

        double LayerWeight(int layer)
        {
            var d = Data.Layers[layer];
            if (d.WeightInput < 0) return d.Weight;
            return d.Weight * Clamp(values[Data.Inputs[d.WeightInput].Slot], 0.0, 1.0);
        }

        void NotifyState(MachineEventKind kind, int layer, int state) => events.Add(new MachineEvent { Kind = kind, Layer = layer, State = state });

        void NotifyTransition(MachineEventKind kind, int layer, int from, int to) => events.Add(new MachineEvent { Kind = kind, Layer = layer, From = from, To = to });

        /// <summary>Advances by dt seconds: plays states, fires events and takes transitions.</summary>
        public void Update(SkeletonData sk, double dt)
        {
            PhysicsDelta += dt;
            if (!started)
            {
                started = true;
                for (int li = 0; li < layers.Length; li++) Enter(sk, li, Data.Layers[li].Entry, 0.0);
            }
            for (int li = 0; li < layers.Length; li++)
            {
                var l = layers[li];
                // 1. Advance.
                Advance(li, l.Current, dt);
                if (l.Transition != null)
                {
                    l.Transition.Elapsed += dt;
                    if (!l.Transition.Frozen) Advance(li, l.Transition.Source, dt);
                }
                // 2. Events: the source's, then the target's.
                if (LayerWeight(li) > 0)
                {
                    if (l.Transition != null && !l.Transition.Frozen) FireEvents(sk, li, l.Transition.Source);
                    FireEvents(sk, li, l.Current);
                }
                else
                {
                    if (l.Transition != null) l.Transition.Source.Fresh = false;
                    l.Current.Fresh = false;
                }
                // 3. Finish.
                if (l.Transition != null && l.Transition.Elapsed >= l.Transition.Duration)
                {
                    int source = l.Transition.SourceState;
                    l.Transition = null;
                    NotifyTransition(MachineEventKind.TransitionEnd, li, source, l.Current.State);
                    Exit(sk, li, source);
                }
                // 4. Choose (or take the next step of a travel).
                if (l.Travel != null)
                {
                    var step = Data.Layers[li].Transitions[l.Travel[0]];
                    if (l.Transition == null && ExitTimeMet(step, l.Current, Data.Layers[li]))
                    {
                        l.Travel.RemoveAt(0);
                        if (l.Travel.Count == 0) l.Travel = null;
                        Take(sk, li, step);
                    }
                }
                else
                {
                    int next = Choose(li);
                    if (next >= 0)
                    {
                        var tr = Data.Layers[li].Transitions[next];
                        // The triggers it waited for are spent (before its actions, which may fire them again).
                        foreach (var c in tr.Conditions) triggerUsed[c.Slot] = true;
                        Take(sk, li, tr);
                    }
                }
            }
            // Triggers set before this update reset now, unless their buffer keeps them waiting.
            foreach (var input in Data.Inputs)
            {
                if (input.Kind != InputKind.Trigger) continue;
                double stamp = triggerStamp[input.Slot];
                if (stamp >= 0 && stamp <= updates)
                {
                    triggerLeft[input.Slot] -= dt;
                    if (triggerLeft[input.Slot] > 0 && !triggerUsed[input.Slot]) continue;
                    values[input.Slot] = 0.0;
                    triggerStamp[input.Slot] = -1.0;
                }
            }
            updates += 1.0;
        }

        Track NewTrack(int layer, int state) => new Track { State = state, Weights = new double[Data.Layers[layer].States[state].Points.Count] };

        void Enter(SkeletonData sk, int layer, int state, double offset)
        {
            var track = NewTrack(layer, state);
            Weigh(layer, track);
            Seek(layer, track, offset);
            layers[layer].Current = track;
            NotifyState(MachineEventKind.StateEnter, layer, state);
            RunActions(sk, Data.Layers[layer].States[state].Enter, layer, state);
        }

        void Exit(SkeletonData sk, int layer, int state)
        {
            NotifyState(MachineEventKind.StateExit, layer, state);
            RunActions(sk, Data.Layers[layer].States[state].Exit, layer, state);
        }

        int Check(int li, List<int> list, Track track, int limit)
        {
            var d = Data.Layers[li];
            for (int k = 0; k < limit; k++)
            {
                if (!Able(li, d.Transitions[list[k]], track)) continue;
                if (!(d.Transitions[list[k]].Weight > 0.0)) return list[k];
                // A weight: one of the weighted transitions that may fire now is picked at random.
                weighted.Clear();
                for (; k < limit; k++)
                    if (d.Transitions[list[k]].Weight > 0.0 && Able(li, d.Transitions[list[k]], track)) weighted.Add(list[k]);
                return Pick(li);
            }
            return -1;
        }

        bool Able(int li, TransitionData tr, Track track)
        {
            var l = layers[li];
            if (l.Transition != null && l.Transition.Tr.Index >= 0)
            {
                var active = l.Transition.Tr;
                // While a picked transition blends, the others of its pick stay out.
                if (active.Index == tr.Index || (tr.Weight > 0.0 && active.Weight > 0.0 && SameFrom(tr, active))) return false;
            }
            return CanTake(tr, l.Current.State, track, Data.Layers[li]);
        }

        /// <summary>The first transition of the layer that may fire now, or -1.</summary>
        int Choose(int li)
        {
            var d = Data.Layers[li];
            var l = layers[li];
            var current = l.Current;
            var curState = d.States[current.State];
            int found = Check(li, d.Any, current, d.Any.Count);
            if (found >= 0) return found;
            var active = l.Transition;
            if (active == null)
            {
                foreach (int g in curState.Groups)
                {
                    var list = d.Groups[g].Transitions;
                    found = Check(li, list, current, list.Count);
                    if (found >= 0) return found;
                }
                return Check(li, curState.Transitions, current, curState.Transitions.Count);
            }
            int Source()
            {
                if (active.Frozen) return -1;
                var list = d.States[active.SourceState].Transitions;
                int at = list.IndexOf(active.Tr.Index);
                int limit = at >= 0 && active.Tr.Ordered ? at : list.Count;
                return Check(li, list, active.Source, limit);
            }
            int Target() => Check(li, curState.Transitions, current, curState.Transitions.Count);
            switch (active.Tr.Interrupt)
            {
                case InterruptMode.Source: return Source();
                case InterruptMode.Target: return Target();
                case InterruptMode.SourceThenTarget:
                    found = Source();
                    return found >= 0 ? found : Target();
                case InterruptMode.TargetThenSource:
                    found = Target();
                    return found >= 0 ? found : Source();
                default: return -1;
            }
        }

        bool CanTake(TransitionData tr, int current, Track track, LayerData d)
        {
            if (tr.FromKind != TransitionFrom.State && !tr.Self && tr.To == current) return false;
            foreach (var c in tr.Conditions)
                if (!ConditionHolds(c)) return false;
            return ExitTimeMet(tr, track, d) && WindowOpen(tr, track, d);
        }

        bool ConditionHolds(MachineCondition c)
        {
            double x = c.Component == 2 ? MathUtil.Hypot(values[c.Slot], values[c.Slot + 1]) : c.Component == 1 ? values[c.Slot + 1] : values[c.Slot];
            switch (c.Op)
            {
                case 0: return x == c.Value;
                case 1: return x != c.Value;
                case 2: return x < c.Value;
                case 3: return x <= c.Value;
                case 4: return x > c.Value;
                default: return x >= c.Value;
            }
        }

        static bool ExitTimeMet(TransitionData tr, Track track, LayerData d)
        {
            if (tr.ExitTime == null) return true;
            double e = tr.ExitTime.Value;
            if (d.States[track.State].Looping && e < 1.0) return Math.Floor(track.N0 - e) < Math.Floor(track.N1 - e);
            return track.N1 >= e;
        }

        /// <summary>Whether some of what track played in the last update is inside the transition's window.</summary>
        static bool WindowOpen(TransitionData tr, Track track, LayerData d)
        {
            if (tr.Window == null) return true;
            double lo = Math.Min(track.N0, track.N1), hi = Math.Max(track.N0, track.N1), end = tr.Window[1];
            if (d.States[track.State].Looping)
            {
                end += Math.Floor(hi - tr.Window[0]);
            }
            else
            {
                lo = Clamp(lo, 0.0, 1.0);
                hi = Clamp(hi, 0.0, 1.0);
                if (hi < tr.Window[0]) return false;
            }
            return end > lo || end >= hi;
        }

        static int Resolve(LayerData d, string name)
        {
            int s = d.States.FindIndex(x => x.Name == name);
            if (s >= 0) return s;
            int g = d.Groups.FindIndex(x => x.Name == name);
            return g >= 0 ? d.Groups[g].Entry : -1;
        }

        /// <summary>Walks a layer to state (a state or group name) along the fewest transitions, ignoring their conditions. False, changing nothing, when there is no path.</summary>
        public bool Travel(string layer, string state)
        {
            int li = LayerIndex(layer);
            if (li < 0) return false;
            var d = Data.Layers[li];
            int goal = Resolve(d, state);
            if (goal < 0) return false;
            var l = layers[li];
            int start = l.Current != null ? l.Current.State : d.Entry;
            if (start == goal)
            {
                l.Travel = null;
                return true;
            }
            var cameFrom = new int[d.States.Count];
            var cameBy = new int[d.States.Count];
            var seen = new bool[d.States.Count];
            seen[start] = true;
            cameFrom[start] = -1;
            var queue = new Queue<int>();
            queue.Enqueue(start);
            while (queue.Count > 0)
            {
                int s = queue.Dequeue();
                var st = d.States[s];
                var lists = new List<List<int>> { d.Any };
                foreach (int g in st.Groups) lists.Add(d.Groups[g].Transitions);
                lists.Add(st.Transitions);
                foreach (var list in lists)
                {
                    foreach (int i in list)
                    {
                        var tr = d.Transitions[i];
                        if (tr.FromKind != TransitionFrom.State && !tr.Self && tr.To == s) continue;
                        if (seen[tr.To]) continue;
                        seen[tr.To] = true;
                        cameFrom[tr.To] = s;
                        cameBy[tr.To] = i;
                        if (tr.To == goal)
                        {
                            var path = new List<int>();
                            for (int at = goal; at != start; at = cameFrom[at]) path.Insert(0, cameBy[at]);
                            l.Travel = path;
                            return true;
                        }
                        queue.Enqueue(tr.To);
                    }
                }
            }
            return false;
        }

        /// <summary>Switches a layer to state (a state or group name) now: a cut, or a crossfade over duration seconds. Cancels a travel. False for an unknown layer or state.</summary>
        public bool SetState(SkeletonData sk, string layer, string state, double duration = 0)
        {
            int li = LayerIndex(layer);
            if (li < 0) return false;
            int to = Resolve(Data.Layers[li], state);
            if (to < 0) return false;
            layers[li].Travel = null;
            if (!started)
            {
                started = true;
                for (int other = 0; other < layers.Length; other++) Enter(sk, other, other == li ? to : Data.Layers[other].Entry, 0.0);
                return true;
            }
            // The transition SetState makes up: no conditions, a linear crossfade, no actions.
            Take(sk, li, new TransitionData { To = to, Duration = Num.Max(duration, 0.0) });
            return true;
        }

        void Take(SkeletonData sk, int li, TransitionData tr)
        {
            var l = layers[li];
            var from = l.Current;
            l.Current = null;
            var old = l.Transition;
            l.Transition = null;
            if (old != null)
            {
                NotifyTransition(MachineEventKind.TransitionEnd, li, old.SourceState, from.State);
                Exit(sk, li, old.SourceState);
            }
            NotifyTransition(MachineEventKind.TransitionStart, li, from.State, tr.To);
            RunActions(sk, tr.Actions, li, from.State);
            double duration = tr.NormalizedDuration ? tr.Duration * TrackLength(li, from) : tr.Duration;
            Enter(sk, li, tr.To, tr.Offset);
            if (tr.SyncMarkers) SyncToMarkers(li, from, l.Current);
            if (duration > 0 && tr.Inertialize)
                l.Transition = new Active { Tr = tr, Source = from, SourceState = from.State, Duration = duration, Frozen = true };
            else if (duration > 0)
                l.Transition = new Active { Tr = tr, Source = from, SourceState = from.State, Duration = duration, Frozen = old != null, Frame = old != null ? l.Result?.Clone() : null };
            else
            {
                NotifyTransition(MachineEventKind.TransitionEnd, li, from.State, tr.To);
                Exit(sk, li, from.State);
            }
        }

        void RunActions(SkeletonData sk, List<MachineAction> actions, int layer, int state)
        {
            foreach (var a in actions)
            {
                switch (a.Kind)
                {
                    case ActionKind.Event:
                        var def = sk.Events.Find(x => x.Name == a.Name);
                        events.Add(new MachineEvent
                        {
                            Kind = MachineEventKind.Event,
                            Layer = layer,
                            State = state,
                            Event = new SkeletonEvent
                            {
                                Name = a.Name,
                                Int = a.Int ?? def?.Int ?? 0,
                                Float = a.Float ?? def?.Float ?? 0.0,
                                String = a.String ?? def?.String,
                                Audio = def?.Audio,
                                Volume = def != null ? def.Volume : 1.0,
                                Balance = def != null ? def.Balance : 0.0,
                            },
                        });
                        break;
                    case ActionKind.SetInput:
                        int slot = Data.Inputs[a.Input].Slot;
                        for (int k = 0; k < a.Value.Length; k++) values[slot + k] = a.Value[k];
                        break;
                    case ActionKind.Fire:
                        // Fired during this update: set until the end of the next one (and its buffer starts then).
                        SetTrigger(Data.Inputs[a.Input], updates + 1.0);
                        break;
                }
            }
        }

        /// <summary>Resets pose to the setup pose, applies every layer in order and updates world transforms (constraints and physics included). Call after Update.</summary>
        public void Apply(SkeletonData sk, SkeletonPose pose)
        {
            pose.Reset();
            double dt = PhysicsDelta;
            pose.PhysicsDelta = dt;
            PhysicsDelta = 0;
            for (int li = 0; li < layers.Length; li++)
            {
                var l = layers[li];
                var cur = l.Current;
                if (cur == null) continue;
                bool additive = Data.Layers[li].Additive;
                mix.Begin(pose);
                var t = l.Transition;
                if (t != null && t.Tr.Inertialize)
                {
                    Contribute(sk, li, pose, cur, 1.0, additive);
                    if (t.Inertia == null) t.Inertia = Inertia.Begin(mix.Result, l.Result, l.PrevResult, l.ResultDt, t.Duration);
                    t.Inertia.Apply(mix.Result, t.Elapsed);
                }
                else if (t != null)
                {
                    double w = TransitionCurve(t.Tr, t.Elapsed / t.Duration);
                    if (!t.Frozen) Contribute(sk, li, pose, t.Source, 1.0 - w, additive);
                    else if (t.Frame != null) mix.Add(t.Frame, 1.0 - w);
                    Contribute(sk, li, pose, cur, w, additive);
                }
                else
                {
                    Contribute(sk, li, pose, cur, 1.0, additive);
                }
                if (inertial)
                {
                    var swap = l.PrevResult;
                    l.PrevResult = l.Result;
                    l.Result = swap;
                    l.ResultDt = dt;
                    // Result now holds the frame from two applies ago: reused as storage.
                }
                if (l.Result == null) l.Result = new PoseFrame();
                l.Result.CopyFrame(mix.Result);
                mix.Write(pose, sk, LayerWeight(li), Data.Layers[li].Mask);
            }
            pose.UpdateWorld();
        }

        static double TransitionCurve(TransitionData tr, double t)
        {
            t = Clamp(t, 0.0, 1.0);
            if (tr.Smooth) return t * t * (3.0 - 2.0 * t);
            return tr.Curve.Kind == CurveKind.Bezier ? tr.Curve.Ease(t, 0) : t;
        }

        static double SampleTime(double d, double time, bool looping)
        {
            if (looping && d > 0) return ((time % d) + d) % d;
            return time < 0 ? 0.0 : time > d ? d : time;
        }

        static int Heaviest(double[] w)
        {
            int best = -1;
            for (int i = 0; i < w.Length; i++)
                if (w[i] > 0 && (best < 0 || w[i] > w[best])) best = i;
            return best;
        }

        void Contribute(SkeletonData sk, int li, SkeletonPose pose, Track track, double a, bool additive)
        {
            if (!(a > 0)) return;
            var st = Data.Layers[li].States[track.State];
            if (st.Kind == StateKind.Animation)
            {
                if (st.Animation < 0) return;
                mix.Base.Restore(pose);
                pose.ApplyMode(st.Animation, SampleTime(durations[st.Animation], track.Time, st.Looping), 1.0, additive);
                mix.Add(pose, a);
                return;
            }
            for (int i = 0; i < st.Points.Count; i++)
            {
                double w = track.Weights[i];
                if (!(w > 0)) continue;
                var p = st.Points[i];
                double d = durations[p.Animation];
                double time = st.Sync == SyncMode.Normalized ? track.Phase * d : track.PointTimes[i];
                mix.Base.Restore(pose);
                pose.ApplyMode(p.Animation, SampleTime(d, time, st.Looping), 1.0, additive);
                mix.Add(pose, a * w);
            }
        }

        /// <summary>1D blend weights for input x over points sorted by At.</summary>
        public static void Blend1dWeights(List<PointData> points, double x, double[] output)
        {
            Array.Clear(output, 0, output.Length);
            int n = points.Count;
            if (x <= points[0].At)
            {
                output[0] = 1.0;
                return;
            }
            if (x >= points[n - 1].At)
            {
                output[n - 1] = 1.0;
                return;
            }
            for (int i = 0; i + 1 < n; i++)
            {
                double a = points[i].At, b = points[i + 1].At;
                if (x == a)
                {
                    output[i] = 1.0;
                    return;
                }
                if (x < b)
                {
                    double t = (x - a) / (b - a);
                    output[i] = 1.0 - t;
                    output[i + 1] = t;
                    return;
                }
            }
            output[n - 1] = 1.0;
        }

        void Weigh(int li, Track track)
        {
            var st = Data.Layers[li].States[track.State];
            var w = track.Weights;
            switch (st.Kind)
            {
                case StateKind.Blend1d:
                    Blend1dWeights(st.Points, values[Data.Inputs[st.Input].Slot], w);
                    break;
                case StateKind.Blend2d:
                    int slot = Data.Inputs[st.Input].Slot;
                    double x = values[slot], y = values[slot + 1];
                    if (st.Directional) Blend2D.DirectionalWeights(st.Directions, x, y, w);
                    else Blend2D.FreeformWeights(st.At, st.Triangulation, x, y, w);
                    break;
                case StateKind.Direct:
                    double sum = 0;
                    for (int i = 0; i < st.Points.Count; i++)
                    {
                        double v = Clamp(values[Data.Inputs[st.Points[i].Input].Slot], 0.0, 1.0);
                        w[i] = v;
                        sum += v;
                    }
                    if (sum > 1.0)
                        for (int i = 0; i < w.Length; i++) w[i] /= sum;
                    break;
            }
        }

        void Seek(int li, Track track, double n)
        {
            var st = Data.Layers[li].States[track.State];
            double length = TrackLength(li, track);
            track.Phase = n;
            track.LastPhase = n;
            track.Time = n * length;
            track.LastTime = track.Time;
            if (st.Points.Count > 0 && st.Sync != SyncMode.Normalized)
            {
                track.PointTimes = new double[st.Points.Count];
                for (int i = 0; i < st.Points.Count; i++) track.PointTimes[i] = n * durations[st.Points[i].Animation];
                if (st.Sync == SyncMode.Markers) AlignPoints(li, track);
                track.LastPointTimes = (double[])track.PointTimes.Clone();
            }
            track.N0 = n;
            track.N1 = n;
        }

        double SpeedOf(StateData st) => st.SpeedInput < 0 ? st.Speed : st.Speed * values[Data.Inputs[st.SpeedInput].Slot];

        void Advance(int li, Track track, double dt)
        {
            Weigh(li, track);
            var st = Data.Layers[li].States[track.State];
            double step = dt * SpeedOf(st);
            track.N0 = track.N1;
            track.LastTime = track.Time;
            track.LastPhase = track.Phase;
            track.Time += step;
            double length = TrackLength(li, track);
            if (st.Points.Count > 0 && st.Sync == SyncMode.Normalized)
            {
                if (length > 0) track.Phase += step / length;
                track.N1 = length > 0 ? track.Phase : 1.0;
                return;
            }
            if (st.Points.Count > 0)
            {
                for (int i = 0; i < track.PointTimes.Length; i++)
                {
                    track.LastPointTimes[i] = track.PointTimes[i];
                    track.PointTimes[i] += step;
                }
                if (st.Sync == SyncMode.Markers) AlignPoints(li, track);
            }
            track.N1 = length > 0 ? track.Time / length : 1.0;
        }

        double TrackLength(int li, Track track)
        {
            var st = Data.Layers[li].States[track.State];
            if (st.Kind == StateKind.Animation) return st.Animation >= 0 ? durations[st.Animation] : 0.0;
            double sum = 0, wsum = 0;
            for (int i = 0; i < st.Points.Count; i++)
            {
                double w = track.Weights[i];
                if (w <= 0) continue;
                sum += w * durations[st.Points[i].Animation];
                wsum += w;
            }
            return wsum > 0 ? sum / wsum : 0.0;
        }

        /// <summary>The animation a track follows, its clock and its point (-1 for an animation state).</summary>
        bool LeaderOf(int li, Track track, out int animation, out double time, out int point)
        {
            var st = Data.Layers[li].States[track.State];
            animation = -1;
            time = 0;
            point = -1;
            if (st.Kind == StateKind.Animation)
            {
                if (st.Animation < 0) return false;
                animation = st.Animation;
                time = track.Time;
                return true;
            }
            int i = Heaviest(track.Weights);
            if (i < 0) return false;
            animation = st.Points[i].Animation;
            time = st.Sync == SyncMode.Normalized ? track.Phase * durations[animation] : track.PointTimes[i];
            point = i;
            return true;
        }

        bool MarkerPhase(int animation, double time, bool looping, out string name, out double f)
        {
            name = null;
            f = 0;
            var list = markers[animation];
            if (list.Count == 0) return false;
            double d = durations[animation];
            double t = SampleTime(d, time, looping);
            int k = -1;
            for (int i = 0; i < list.Count; i++)
                if (list[i].Time <= t) k = i;
            double from, to;
            if (k < 0)
            {
                if (!looping) return false;
                k = list.Count - 1;
                from = list[k].Time - d;
                to = list[0].Time;
            }
            else
            {
                from = list[k].Time;
                to = k + 1 < list.Count ? list[k + 1].Time : looping ? list[0].Time + d : d;
            }
            name = list[k].Name;
            f = to > from ? (t - from) / (to - from) : 0.0;
            return true;
        }

        bool MarkerTime(int animation, string name, double f, bool looping, out double time)
        {
            time = 0;
            var list = markers[animation];
            int q = list.FindIndex(m => m.Name == name);
            if (q < 0) return false;
            double d = durations[animation];
            double from = list[q].Time;
            double to = q + 1 < list.Count ? list[q + 1].Time : looping ? list[0].Time + d : d;
            time = from + f * (to - from);
            return true;
        }

        void SyncToMarkers(int li, Track from, Track track)
        {
            var states = Data.Layers[li].States;
            if (!LeaderOf(li, from, out int srcAnim, out double srcTime, out _) || !LeaderOf(li, track, out int dstAnim, out _, out _)) return;
            if (!MarkerPhase(srcAnim, srcTime, states[from.State].Looping, out string name, out double f)) return;
            if (!MarkerTime(dstAnim, name, f, states[track.State].Looping, out double time)) return;
            double d = durations[dstAnim];
            if (!(d > 0)) return;
            Seek(li, track, time / d);
        }

        void AlignPoints(int li, Track track)
        {
            if (!LeaderOf(li, track, out int animation, out double time, out int point)) return;
            var st = Data.Layers[li].States[track.State];
            double d = durations[animation];
            bool phase = MarkerPhase(animation, time, st.Looping, out string name, out double f);
            for (int i = 0; i < st.Points.Count; i++)
            {
                if (i == point) continue;
                if (phase && MarkerTime(st.Points[i].Animation, name, f, st.Looping, out double t)) track.PointTimes[i] = t;
                else track.PointTimes[i] = d > 0 ? (time / d) * durations[st.Points[i].Animation] : 0.0;
            }
        }

        void FireEvents(SkeletonData sk, int li, Track track)
        {
            var st = Data.Layers[li].States[track.State];
            bool fresh = track.Fresh;
            track.Fresh = false;
            int animation;
            double from, to;
            if (st.Kind == StateKind.Animation)
            {
                if (st.Animation < 0) return;
                animation = st.Animation;
                from = track.LastTime;
                to = track.Time;
            }
            else if (st.Points.Count > 0)
            {
                int i = Heaviest(track.Weights);
                if (i < 0) return;
                animation = st.Points[i].Animation;
                if (st.Sync != SyncMode.Normalized)
                {
                    from = track.LastPointTimes[i];
                    to = track.PointTimes[i];
                }
                else
                {
                    double dur = durations[animation];
                    from = track.LastPhase * dur;
                    to = track.Phase * dur;
                }
            }
            else
            {
                return;
            }
            if (animation >= sk.Animations.Count) return;
            var anim = sk.Animations[animation];
            if (anim.Events.Count == 0 || to < from) return;
            double d = anim.Duration;
            int state = track.State;
            void Fire(double t0, double t1, long loopIndex, bool inclusive)
            {
                foreach (var e in anim.Events)
                {
                    if (!((e.Time > t0 || (inclusive && e.Time == t0)) && e.Time <= t1)) continue;
                    var def = sk.Events.Find(x => x.Name == e.Name);
                    events.Add(new MachineEvent
                    {
                        Kind = MachineEventKind.Event,
                        Layer = li,
                        State = state,
                        Event = new SkeletonEvent
                        {
                            Name = e.Name,
                            Time = e.Time,
                            LoopIndex = loopIndex,
                            Int = e.Int ?? def?.Int ?? 0,
                            Float = e.Float ?? def?.Float ?? 0.0,
                            String = e.String ?? def?.String,
                            Audio = def?.Audio,
                            Volume = e.Volume ?? def?.Volume ?? 1.0,
                            Balance = e.Balance ?? def?.Balance ?? 0.0,
                        },
                    });
                }
            }
            if (!st.Looping || d <= 0)
            {
                Fire(from, Num.Min(to, d), 0, fresh);
                return;
            }
            long startLoop = (long)Math.Floor(Num.Max(from, 0.0) / d);
            long endLoop = (long)Math.Floor(to / d);
            for (long lp = startLoop; lp <= endLoop; lp++)
            {
                double t0 = lp == startLoop ? from - lp * d : 0.0;
                double t1 = lp == endLoop ? to - lp * d : d;
                Fire(t0, t1, lp, lp == startLoop ? fresh : true);
            }
        }
    }
}
