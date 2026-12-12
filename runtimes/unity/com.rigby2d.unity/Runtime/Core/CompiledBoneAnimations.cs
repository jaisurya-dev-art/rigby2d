// SPDX-License-Identifier: MIT OR Apache-2.0
// Explicitly captured bone-animation plan. Compile once per
// loaded SkeletonData and share the plan between poses. Only bone timelines
// (including discrete inherit keys) are frozen; slots, deform, events,
// constraints, animation duration and live setup transforms retain the
// existing runtime semantics. Replace or detach the plan after editing keys.
// Never silently cache public mutable lists.
//
//   var plan = new CompiledBoneAnimations(data);
//   pose.SetCompiledBones(plan); // share across poses for the same data
//   pose.SetCompiledBones(null); // return to live evaluation

using System;
using System.Collections.Generic;

namespace Rigby2D
{
    /// <summary>
    /// An immutable snapshot of the bone channels of the animations present
    /// at capture time. New animation objects take the original mutable path.
    /// The caller explicitly attaches this plan to each compatible pose.
    /// </summary>
    public sealed class CompiledBoneAnimations
    {
        internal readonly SkeletonData Data;
        internal readonly Dictionary<SkeletonAnimation, AnimationPlan> Plans;
        internal readonly int[] InitialHints;
        internal readonly int MaxSharedGrids;
        internal readonly int MaxBezierGroups;
        /// <summary>Number of captured groups sharing exact Bezier inversion.</summary>
        public int BezierGroupCount { get; }
        /// <summary>Number of captured time grids evaluated once per animation application.</summary>
        public int SharedGridCount { get; }
        /// <summary>Number of distinct animation objects captured by this plan.</summary>
        public int AnimationCount => Plans.Count;
        /// <summary>Number of non-empty bone channels; one cursor per pose and channel.</summary>
        public int ChannelCount => InitialHints.Length;
        /// <summary>Number of captured numeric bone keys (excluding discrete inheritance keys).</summary>
        public int KeyCount { get; }
        /// <summary>Approximate numeric payload bytes; excludes array/object overhead, references and cursors.</summary>
        public long NumericPayloadBytes { get; }

        /// <summary>
        /// Capture bone keys, their channel order, and discrete inheritance keys.
        /// The source must not be modified during capture. Subsequent changes to
        /// captured keys do not affect the plan; replace the plan to see those changes.
        /// Setup transforms, slots, constraints and other timelines remain live.
        /// Capture valid loaded animation data; malformed keys may be rejected here
        /// rather than on their first sample. The source lists must remain stable
        /// during capture and must not be mutated concurrently with evaluation.
        /// </summary>
        public CompiledBoneAnimations(SkeletonData data) : this(data, false) { }

        /// <summary>Capture immutable bone timelines and optionally share exact Bezier inversions.</summary>
        public CompiledBoneAnimations(SkeletonData data, bool compileBezier)
        {
            Data = data ?? throw new ArgumentNullException(nameof(data));
            Plans = new Dictionary<SkeletonAnimation, AnimationPlan>();
            var hints = new List<int>();
            long bytes = 0;
            int keys = 0, sharedCount = 0;
            foreach (var animation in data.Animations)
            {
                if (Plans.ContainsKey(animation)) continue;
                var bones = new BonePlan[animation.Bones.Count];
                // Compare exact time bits, not approximate times or just their hash.
                // Build-time allocations never occur in pose evaluation.
                var grids = new Dictionary<double[], List<Operation>>(TimeGridComparer.Instance);
                for (int i = 0; i < bones.Length; i++)
                {
                    var bone = animation.Bones[i];
                    var operations = new List<Operation>();
                    if (bone.Channels == null || bone.Channels.Length < Channel.Count)
                        throw new ArgumentException("Incomplete bone channel table.", nameof(data));
                    for (int c = 0; c < Channel.Count; c++)
                    {
                        var list = bone.Channels[c];
                        if (list.Count == 0) continue;
                        bool pair = c == Channel.Translate || c == Channel.Scale || c == Channel.Shear;
                        var op = new Operation(c, list, pair, hints.Count);
                        hints.Add(op.Sorted ? 0 : -1);
                        keys = checked(keys + list.Count);
                        bytes += op.NumericPayloadBytes;
                        operations.Add(op);
                        if (list.Count > 1)
                        {
                            if (!grids.TryGetValue(op.Times, out var group))
                                grids.Add(op.Times, group = new List<Operation>());
                            group.Add(op);
                        }
                    }
                    // Do not remove empty bone timelines: even a timeline
                    // without numeric keys performs the original seven Lerp
                    // operations in a partial blend (including NaN/zero rules).
                    bones[i] = new BonePlan(bone.Bone, operations.ToArray(), bone.Inherit.ToArray());
                    bytes += (long)bone.Inherit.Count * 8; // time payload only
                }
                var shared = new List<Operation>();
                foreach (var group in grids.Values)
                {
                    if (group.Count < 3) continue;
                    int index = shared.Count;
                    var representative = group[0];
                    shared.Add(representative);
                    foreach (var op in group)
                    {
                        op.SharedIndex = index;
                        // The immutable time table is identical, including signed
                        // zeros and NaN bits. Segment values/curves remain separate.
                        op.Times = representative.Times;
                    }
                    bytes -= (long)(group.Count - 1) * representative.Times.Length * 8;
                }
                sharedCount += shared.Count;
                MaxSharedGrids = Math.Max(MaxSharedGrids, shared.Count);
                int bezierGroups = compileBezier ? CompiledBezierCache.Capture(bones) : 0;
                MaxBezierGroups = Math.Max(MaxBezierGroups, bezierGroups);
                BezierGroupCount += bezierGroups;
                Plans.Add(animation, new AnimationPlan(bones, shared.ToArray(), bezierGroups));
            }
            InitialHints = hints.ToArray();
            KeyCount = keys;
            SharedGridCount = sharedCount;
            NumericPayloadBytes = bytes;
        }

        // Exact equality is necessary: equal lengths and endpoint times are
        // insufficient to share a binary search or the normalized progress.
        sealed class TimeGridComparer : IEqualityComparer<double[]>
        {
            internal static readonly TimeGridComparer Instance = new TimeGridComparer();
            public bool Equals(double[] a, double[] b)
            {
                if (ReferenceEquals(a, b)) return true;
                if (a == null || b == null || a.Length != b.Length) return false;
                for (int i = 0; i < a.Length; i++)
                    if (BitConverter.DoubleToInt64Bits(a[i]) != BitConverter.DoubleToInt64Bits(b[i])) return false;
                return true;
            }
            public int GetHashCode(double[] times)
            {
                unchecked
                {
                    int h = times.Length;
                    foreach (double time in times)
                    {
                        long bits = BitConverter.DoubleToInt64Bits(time);
                        h = h * 31 + (int)(bits ^ (bits >> 32));
                    }
                    return h;
                }
            }
        }

        // A per-application sample window. A negative next means before the
        // first key; zero retains the original out-of-range behavior on use.
        // Linear progress is clamped exactly as Curve.Ease would clamp it.
        internal struct Window
        {
            internal int Next;
            internal double T, LinearT;
        }

        internal sealed class AnimationPlan
        {
            internal readonly BonePlan[] Bones;
            readonly Operation[] sharedGrids;
            internal readonly int BezierGroups;
            internal AnimationPlan(BonePlan[] bones, Operation[] shared, int bezierGroups)
            { Bones = bones; sharedGrids = shared; BezierGroups = bezierGroups; }

            internal void PrepareWindows(double time, int[] hints, Window[] windows)
            {
                for (int i = 0; i < sharedGrids.Length; i++)
                {
                    var op = sharedGrids[i];
                    windows[i] = op.GetWindow(time, ref hints[op.HintIndex]);
                }
            }
        }

        internal sealed class BonePlan
        {
            internal readonly int Bone;
            internal readonly Operation[] Operations;
            internal readonly KeyValuePair<double, Inherit>[] InheritKeys;
            internal BonePlan(int bone, Operation[] operations, KeyValuePair<double, Inherit>[] inherit)
            { Bone = bone; Operations = operations; InheritKeys = inherit; }

            internal Inherit SampleInherit(double time, Inherit setup)
            {
                int lo = 0, hi = InheritKeys.Length;
                while (lo < hi)
                {
                    int mid = (lo + hi) >> 1;
                    if (InheritKeys[mid].Key <= time) lo = mid + 1;
                    else hi = mid;
                }
                return lo == 0 ? setup : InheritKeys[lo - 1].Value;
            }
        }

        // Times are contiguous for search. Each segment holds exactly the
        // operands the old sampler would retrieve through two Key objects.
        // Precompute the subtraction, not its reciprocal or a new polynomial:
        // the division and interpolation expression remain bit-identical.
        internal struct Segment
        {
            internal double Span, A, B, DeltaA, DeltaB;
            internal Curve Curve;
        }

        internal sealed class Operation
        {
            internal readonly int Kind, HintIndex;
            internal readonly bool Pair, Sorted;
            internal readonly double Rest;
            // Assigned to a shared immutable table only during capture.
            internal double[] Times;
            internal int SharedIndex = -1;
            internal readonly Segment[] Segments;
            internal int[] BezierGroups;
            internal readonly double LastA, LastB;
            internal readonly long NumericPayloadBytes;

            static double Comp(Key key, int index) => index < key.Values.Length ? key.Values[index] : double.NaN;

            internal Operation(int kind, List<Key> keys, bool pair, int hintIndex)
            {
                Kind = kind; Pair = pair; HintIndex = hintIndex;
                Rest = kind >= Channel.Scale && kind <= Channel.ScaleY ? 1.0 : 0.0;
                int n = keys.Count;
                Times = new double[n];
                Segments = new Segment[n - 1];
                Sorted = true;
                long bytes = (long)n * 8 + (long)(n - 1) * 40 + 16;
                for (int i = 0; i < n; i++)
                {
                    Times[i] = keys[i].Time;
                    if (i > 0 && !(Times[i - 1] <= Times[i])) Sorted = false;
                    if (i == n - 1) break;
                    var a = keys[i]; var b = keys[i + 1];
                    double va = Comp(a, 0), vb = pair ? Comp(a, 1) : 0.0;
                    var curve = a.Curve;
                    if (curve == null) throw new ArgumentException("A bone segment has no curve.");
                    // Copy the mutable public Points array for curved segments.
                    // Linear and stepped ignore points and may share singletons.
                    var copied = curve.Kind == CurveKind.Linear ? Curve.Linear :
                        curve.Kind == CurveKind.Stepped ? Curve.Stepped :
                        new Curve(curve.Kind, curve.Points == null ? null : (double[])curve.Points.Clone());
                    bytes += (long)(copied.Points?.Length ?? 0) * 8;
                    Segments[i] = new Segment {
                        Span = b.Time - a.Time, A = va, B = vb,
                        DeltaA = Comp(b, 0) - va,
                        DeltaB = pair ? Comp(b, 1) - vb : 0.0,
                        Curve = copied
                    };
                }
                LastA = Comp(keys[n - 1], 0);
                LastB = pair ? Comp(keys[n - 1], 1) : 0.0;
                NumericPayloadBytes = bytes;
            }

            // Preserve the probe order for unordered/NaN key times. Cursors
            // are private to each pose, never stored in the shared plan.
            int Partition(double time, ref int hint)
            {
                var times = Times;
                int n = times.Length, h = hint;
                if (h > 0 && h <= n && times[h - 1] <= time)
                {
                    for (int end = Math.Min(n, h + 4); h < end; h++)
                        if (time < times[h]) { hint = h; return h; }
                    if (h == n) { hint = n; return n; }
                }
                int lo = 0, hi = n;
                while (lo < hi)
                {
                    int mid = (lo + hi) >> 1;
                    if (times[mid] <= time) lo = mid + 1;
                    else hi = mid;
                }
                if (hint >= 0) hint = lo;
                return lo;
            }

            internal Window GetWindow(double time, ref int hint)
            {
                if (time < Times[0]) return new Window { Next = -1 };
                int next = Partition(time, ref hint);
                if (next == 0 || next >= Times.Length) return new Window { Next = next };
                double span = Segments[next - 1].Span;
                double t = span > 0.0 ? (time - Times[next - 1]) / span : 1.0;
                return new Window { Next = next, T = t, LinearT = t < 0 ? 0 : t > 1 ? 1 : t };
            }

            internal void Sample(double time, ref int hint, Window[] windows, out double a, out double b)
            {
                if (SharedIndex >= 0)
                {
                    // Reuse only the search and normalized progress. Curves
                    // and values may differ between channels on the same grid.
                    ref readonly var w = ref windows[SharedIndex];
                    int n = w.Next;
                    if (n < 0) { a = b = Rest; return; }
                    if (n >= Times.Length) { a = LastA; b = LastB; return; }
                    if (n == 0) throw new ArgumentOutOfRangeException(nameof(time));
                    ref readonly var seg = ref Segments[n - 1];
                    var curve = seg.Curve;
                    double e0 = curve.Kind == CurveKind.Linear ? w.LinearT : curve.Ease(w.T, 0);
                    double e1 = Pair && curve.Kind == CurveKind.Beziers ? curve.Ease(w.T, 1) : e0;
                    a = seg.A + seg.DeltaA * e0;
                    b = Pair ? seg.B + seg.DeltaB * e1 : 0.0;
                    return;
                }
                if (time < Times[0]) { a = b = Rest; return; }
                int next = Partition(time, ref hint);
                if (next >= Times.Length) { a = LastA; b = LastB; return; }
                // The original List<Key> path indexes next-1 here, even for
                // malformed times for which the binary search returns zero.
                if (next == 0) throw new ArgumentOutOfRangeException(nameof(time));
                ref readonly var segment = ref Segments[next - 1];
                double t = segment.Span > 0.0 ? (time - Times[next - 1]) / segment.Span : 1.0;
                double e = segment.Curve.Ease(t, 0);
                a = segment.A + segment.DeltaA * e;
                b = Pair ? segment.B + segment.DeltaB *
                    (segment.Curve.Kind == CurveKind.Beziers ? segment.Curve.Ease(t, 1) : e) : 0.0;
            }

            internal void SampleBezier(double time, ref int hint, Window[] windows, CompiledBezierCache cache, out double a, out double b)
            {
                if (SharedIndex >= 0)
                {
                    // Reuse only the search and normalized progress. Curves
                    // and values may differ between channels on the same grid.
                    ref readonly var w = ref windows[SharedIndex];
                    int n = w.Next;
                    if (n < 0) { a = b = Rest; return; }
                    if (n >= Times.Length) { a = LastA; b = LastB; return; }
                    if (n == 0) throw new ArgumentOutOfRangeException(nameof(time));
                    ref readonly var seg = ref Segments[n - 1];
                    var curve = seg.Curve;
                    double e0 = curve.Kind == CurveKind.Linear ? w.LinearT : cache.Ease(curve, w.T, 0, BezierGroups[2 * (n - 1)]);
                    double e1 = Pair && curve.Kind == CurveKind.Beziers ? cache.Ease(curve, w.T, 1, BezierGroups[2 * (n - 1) + 1]) : e0;
                    a = seg.A + seg.DeltaA * e0;
                    b = Pair ? seg.B + seg.DeltaB * e1 : 0.0;
                    return;
                }
                if (time < Times[0]) { a = b = Rest; return; }
                int next = Partition(time, ref hint);
                if (next >= Times.Length) { a = LastA; b = LastB; return; }
                // The original List<Key> path indexes next-1 here, even for
                // malformed times for which the binary search returns zero.
                if (next == 0) throw new ArgumentOutOfRangeException(nameof(time));
                ref readonly var segment = ref Segments[next - 1];
                double t = segment.Span > 0.0 ? (time - Times[next - 1]) / segment.Span : 1.0;
                double e = cache.Ease(segment.Curve, t, 0, BezierGroups[2 * (next - 1)]);
                a = segment.A + segment.DeltaA * e;
                b = Pair ? segment.B + segment.DeltaB *
                    (segment.Curve.Kind == CurveKind.Beziers ? cache.Ease(segment.Curve, t, 1, BezierGroups[2 * (next - 1) + 1]) : e) : 0.0;
            }
        }
    }
}
