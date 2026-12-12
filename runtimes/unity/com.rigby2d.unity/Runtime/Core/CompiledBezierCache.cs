// SPDX-License-Identifier: MIT OR Apache-2.0
// Experimental exact inversion reuse for immutable compiled bone segments.
// No approximation: same Newton/bisection decisions and operation order as Curve.
using System;
using System.Collections.Generic;

namespace Rigby2D
{
    internal sealed class CompiledBezierCache
    {
        readonly int[] stamps;
        readonly double[] parameters;
        int stamp;

        internal CompiledBezierCache(int count)
        {
            stamps = new int[count];
            parameters = new double[count];
        }

        internal void Begin()
        {
            // Different applications, including outgoing tracks and sliders,
            // may sample the same animation at different times.
            if (stamp == int.MaxValue) { Array.Clear(stamps, 0, stamps.Length); stamp = 0; }
            stamp++;
        }

        static double Clamp(double x) => x < 0 ? 0 : x > 1 ? 1 : x;
        static double Cubic(double p1, double p2, double t)
        {
            double u = 1.0 - t;
            return 3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t;
        }
        static double Derivative(double p1, double p2, double t)
        {
            double u = 1.0 - t;
            return 3.0 * u * u * p1 + 6.0 * u * t * (p2 - p1) + 3.0 * t * t * (1.0 - p2);
        }
        static double Parameter(double x1, double x2, double x)
        {
            x1 = Clamp(x1); x2 = Clamp(x2);
            double t = x;
            for (int i = 0; i < 8; i++)
            {
                double err = Cubic(x1, x2, t) - x;
                if (Math.Abs(err) < 1e-5) return t;
                double d = Derivative(x1, x2, t);
                if (Math.Abs(d) < 1e-6) break;
                t = Clamp(t - err / d);
            }
            double lo = 0.0, hi = 1.0;
            t = x;
            for (int i = 0; i < 30; i++)
            {
                double v = Cubic(x1, x2, t);
                if (Math.Abs(v - x) < 1e-5) break;
                if (v < x) lo = t;
                else hi = t;
                t = (lo + hi) * 0.5;
            }
            return t;
        }

        internal double Ease(Curve curve, double t, int component, int group)
        {
            if (group < 0) return curve.Ease(t, component);
            var p = curve.Points;
            int k = component < p.Length / 4 ? 4 * component : 0;
            double s;
            if (stamps[group] == stamp) s = parameters[group];
            else
            {
                s = Parameter(p[k], p[k + 2], Clamp(t));
                parameters[group] = s;
                stamps[group] = stamp;
            }
            // Only inversion of X is shared; Y may differ for each component.
            return Cubic(p[k + 1], p[k + 3], s);
        }

        // Match the exact operands for normalized progress and X. No hashing
        // or time comparisons in the hot path. Group IDs are local to an animation.
        internal static int Capture(CompiledBoneAnimations.BonePlan[] bones)
        {
            var groups = new Dictionary<(long,long,long,long), List<(CompiledBoneAnimations.Operation,int)>>();
            foreach (var bone in bones)
            foreach (var op in bone.Operations)
            for (int i = 0; i < op.Segments.Length; i++)
            {
                ref readonly var seg = ref op.Segments[i];
                var curve = seg.Curve;
                var p = curve.Points;
                if ((curve.Kind != CurveKind.Bezier && curve.Kind != CurveKind.Beziers) || p == null || p.Length < 4) continue;
                // Keep exceptional/malformed numerical domains on the old path.
                if (double.IsNaN(op.Times[i]) || double.IsInfinity(op.Times[i]) ||
                    double.IsNaN(seg.Span) || double.IsInfinity(seg.Span) || seg.Span <= 0) continue;
                int n = op.Pair && curve.Kind == CurveKind.Beziers ? 2 : 1;
                for (int c = 0; c < n; c++)
                {
                    int k = c < p.Length / 4 ? 4 * c : 0;
                    if (double.IsNaN(p[k]) || double.IsNaN(p[k + 2])) continue;
                    var signature = (BitConverter.DoubleToInt64Bits(op.Times[i]), BitConverter.DoubleToInt64Bits(seg.Span),
                        BitConverter.DoubleToInt64Bits(Clamp(p[k])), BitConverter.DoubleToInt64Bits(Clamp(p[k + 2])));
                    if (!groups.TryGetValue(signature, out var group))
                        groups.Add(signature, group = new List<(CompiledBoneAnimations.Operation,int)>());
                    group.Add((op, 2 * i + c));
                }
            }
            int id = 0;
            foreach (var group in groups.Values)
            {
                if (group.Count < 2) continue;
                foreach (var binding in group)
                {
                    var op = binding.Item1;
                    if (op.BezierGroups == null)
                    {
                        op.BezierGroups = new int[2 * op.Segments.Length];
                        for (int i = 0; i < op.BezierGroups.Length; i++) op.BezierGroups[i] = -1;
                    }
                    op.BezierGroups[binding.Item2] = id;
                }
                id++;
            }
            return id;
        }
    }
}