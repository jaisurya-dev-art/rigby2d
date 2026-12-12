// SPDX-License-Identifier: MIT OR Apache-2.0
// Evaluated skeleton state: local and world transforms of every bone, slot state, mesh deformation,
// draw order and constraints. Behaves exactly like the JavaScript runtime's Pose and the Rust port
// (runtimes/rust/rigby-runtime/src/pose.rs); the golden tests check it frame by frame.

using System;
using System.Collections.Generic;
using System.Linq;

namespace Rigby2D
{
    public struct IkState
    {
        public double Mix, Softness;
        public bool BendPositive, Compress, Stretch;
    }

    /// <summary>Persistent physics simulation of one constraint.</summary>
    internal sealed class PhysicsSim
    {
        public double Rest;
        public double Ox, Oy, Ovx, Ovy, Tx, Ty, Tvx, Tvy;
        public double LastOx, LastOy, LastTx, LastTy;
        // The damping factor of the last step, with the bits of the clamped damping and of the step it
        // was computed from (Math.Pow is deterministic: same inputs, same result).
        public double Keep;
        public long KeepDamping, KeepStep;
        public bool HasKeep;
    }

    /// <summary>A visible region or mesh in draw order (see Pose.Quads).</summary>
    public sealed class Quad
    {
        public int Slot;
        public int Image;
        /// <summary>World positions, flat: regions TL, TR, BR, BL; meshes one pair per vertex.</summary>
        public double[] Positions;
        public Color4 Color;
    }

    /// <summary>A mutable pose for one skeleton instance.</summary>
    public sealed partial class SkeletonPose
    {
        const double Epsilon = 1e-5;

        // Path state layout in ConstraintState.
        const int PPosition = 0, PSpacing = 1, PMixRotate = 2, PMixX = 3, PMixY = 4;

        /// <summary>Animated local transforms.</summary>
        public Transform2[] Local;
        /// <summary>Local transforms after constraints; world transforms are computed from these.</summary>
        public Transform2[] Applied;
        public Affine[] World;
        public Inherit[] Inherit;
        /// <summary>Attachment name id shown by each slot, or -1.</summary>
        public int[] Attachment;
        public Color4[] Color;
        public Color4[] Dark;
        public bool[] HasDark;
        public int[] DrawOrder;
        public long[] Sequence;
        /// <summary>Deform deltas by (slot, attachment name): see DeformKey.</summary>
        public readonly Dictionary<long, double[]> Deform = new Dictionary<long, double[]>();
        public IkState[] Ik;
        /// <summary>Animatable constraint state: transform 6 mixes; path position, spacing, mixRotate, mixX, mixY; physics 7 values; slider time, mix.</summary>
        public double[][] ConstraintState;
        PhysicsSim[] physics;
        /// <summary>Seconds of physics to simulate in the next UpdateWorld (0 = only apply offsets).</summary>
        public double PhysicsDelta;
        /// <summary>Active skin, or -1 for the default skin only.</summary>
        public int Skin = -1;
        /// <summary>Transform above the root bones (where a scene places this skeleton), null = identity. Physics simulates in the skeleton's own units, so a placed character swings like it does at full size.</summary>
        public Affine? Placement;

        readonly SkeletonData sk;
        readonly int[] steps; // >= 0: IK constraint; < 0: ~index of another constraint
        readonly byte[] dirty;
        /// <summary>
        /// Lazy world transforms. During UpdateWorld a bone whose world transform is out of date is only
        /// marked stale (stale[i] = 1) and recomputed the first time something reads it (W) or at the end
        /// (FlushWorld). Invariant: when a bone is stale, so are all its descendants.
        /// </summary>
        /// <remarks>
        /// The eager version recomputed a whole branch after every constraint that changed a bone, so with
        /// IK and transform constraints most bones were computed two or three times per frame. A world
        /// transform is a function of the bone's applied transform, its parent's world transform, the
        /// placement and the inherit mode, and the constraints never change an applied transform without
        /// marking it right after (before any read), so computing it later from the same inputs gives the
        /// same bits as computing it at once.
        /// </remarks>
        readonly byte[] stale;
        /// <summary>No bone below this index is stale (a lower bound, so FlushWorld can skip the start).</summary>
        int firstStale;
        /// <summary>The highest index among each bone and its descendants (children always follow their parent).</summary>
        readonly int[] lastDescendant;
        // Parent indices are public fields. Check their exact values before using
        // descendant intervals; callers need not notify the pose of reparenting.
        readonly int[] previousParents;
        /// <summary>While a slider applies its animation, keys go to Applied instead of Local.</summary>
        bool intoApplied;
        readonly List<double> scratch = new List<double>();

        readonly List<double> verts = new List<double>();
        readonly List<KeyValuePair<int, Affine>> desired = new List<KeyValuePair<int, Affine>>();
        readonly double[] targetValues = new double[Props.Count];
        readonly bool[] targeted = new bool[Props.Count];

        public SkeletonData Data => sk;

        public static long DeformKey(int slot, int attachment) => ((long)slot << 32) | (uint)attachment;

        public SkeletonPose(SkeletonData data)
        {
            sk = data ?? throw new ArgumentNullException(nameof(data));
            var order = new List<(double order, int step)>();
            for (int i = 0; i < sk.Ik.Count; i++) order.Add((sk.Ik[i].Order, i));
            for (int i = 0; i < sk.Constraints.Count; i++) order.Add((sk.Constraints[i].Order, ~i));
            // Stable, like Rust's sort_by; NaN orders compare equal.
            steps = order.Select((o, k) => (o, k)).OrderBy(x => x.o.order, OrderComparer.Instance).ThenBy(x => x.k).Select(x => x.o.step).ToArray();
            int nb = sk.Bones.Count, ns = sk.Slots.Count;
            Local = new Transform2[nb];
            Applied = new Transform2[nb];
            World = new Affine[nb];
            for (int i = 0; i < nb; i++) World[i] = Affine.Identity;
            Inherit = new Inherit[nb];
            Attachment = new int[ns];
            Color = new Color4[ns];
            Dark = new Color4[ns];
            HasDark = new bool[ns];
            DrawOrder = new int[ns];
            Sequence = new long[ns];
            Ik = new IkState[sk.Ik.Count];
            ConstraintState = new double[sk.Constraints.Count][];
            setupStates = new double[sk.Constraints.Count][];
            for (int i = 0; i < ConstraintState.Length; i++)
            {
                ConstraintState[i] = SetupState(sk.Constraints[i]);
                setupStates[i] = SetupState(sk.Constraints[i]);
            }
            physics = new PhysicsSim[sk.Constraints.Count];
            dirty = new byte[nb];
            stale = new byte[nb];
            firstStale = nb;
            lastDescendant = new int[nb];
            previousParents = new int[nb];
            RebuildDescendantIntervals();
            trig = new AxisTrig[nb];
            // Starting values: any real angle differs from NaN, so the first call computes its sine and
            // cosine; a NaN angle reuses NaN, which is also what Math.Cos and Math.Sin return for it.
            for (int i = 0; i < nb; i++) trig[i] = new AxisTrig { X = double.NaN, CosX = double.NaN, SinX = double.NaN, Y = double.NaN, CosY = double.NaN, SinY = double.NaN };
            SetToSetup();
        }

        sealed class OrderComparer : IComparer<double>
        {
            public static readonly OrderComparer Instance = new OrderComparer();
            public int Compare(double a, double b) => a < b ? -1 : a > b ? 1 : 0;
        }

        /// <summary>Each constraint's setup values: what its keys show before their first key.</summary>
        double[][] setupStates;

        static double[] SetupState(ConstraintData c)
        {
            switch (c.Kind)
            {
                case ConstraintKind.Transform: return (double[])c.Transform.Mix.Clone();
                case ConstraintKind.Path:
                    var s = c.Path.Setup;
                    return new[] { s.Position, s.Spacing, s.MixRotate, s.MixX, s.MixY };
                case ConstraintKind.Physics: return (double[])c.Physics.Setup.Clone();
                default: return (double[])c.Slider.Setup.Clone();
            }
        }

        /// <summary>
        /// Copies the first min(from.Length, to.Length) values of from into to, like Array.Copy (which the
        /// original called): a short loop is cheaper than its call for the few values of a constraint.
        /// </summary>
        /// <param name="from">Source values; null throws the same exception as before (Array.Copy).</param>
        /// <param name="to">Destination values; null throws the same exception as before.</param>
        static void CopyInto(double[] from, double[] to)
        {
            if (from == null || to == null || ReferenceEquals(from, to))
            {
                // Null arguments keep Array.Copy's exceptions; copying an array onto itself changes nothing.
                Array.Copy(from, to, Math.Min(from.Length, to.Length));
                return;
            }
            int n = from.Length < to.Length ? from.Length : to.Length;
            for (int k = 0; k < n; k++) to[k] = from[k];
        }

        /// <summary>Resets everything to the setup pose and recomputes world transforms.</summary>
        public void SetToSetup()
        {
            Reset();
            UpdateWorld();
        }

        /// <summary>Resets local state to the setup pose without computing world transforms.</summary>
        public void Reset()
        {
            if (compiledSetup != null && TryResetCompiled()) return;
            // The lists are public and may change between calls, so they are read here every time; within
            // one call, reading each element once gives the same values as reading it twice.
            var bones = sk.Bones;
            for (int i = 0; i < bones.Count; i++)
            {
                var b = bones[i];
                Local[i] = b.Setup;
                Inherit[i] = b.Inherit;
            }
            var slots = sk.Slots;
            for (int i = 0; i < slots.Count; i++)
            {
                var s = slots[i];
                Attachment[i] = s.Attachment;
                Color[i] = s.Color;
                Dark[i] = s.Dark;
                HasDark[i] = s.HasDark;
                DrawOrder[i] = i;
                Sequence[i] = -1;
            }
            // Deform arrays go back to a pool by length, so steady playback allocates none.
            // An empty dictionary has nothing to release or clear (the common case without deform keys).
            if (Deform.Count != 0)
            {
                foreach (var d in Deform.Values) Release(d);
                Deform.Clear();
            }
            for (int i = 0; i < sk.Ik.Count; i++)
            {
                var c = sk.Ik[i];
                Ik[i] = new IkState { Mix = c.Mix, Softness = c.Softness, BendPositive = c.BendPositive, Compress = c.Compress, Stretch = c.Stretch };
            }
            for (int i = 0; i < sk.Constraints.Count; i++)
            {
                var c = sk.Constraints[i];
                switch (c.Kind)
                {
                    case ConstraintKind.Transform: CopyInto(c.Transform.Mix, ConstraintState[i]); break;
                    case ConstraintKind.Path:
                        var s = c.Path.Setup;
                        var st = ConstraintState[i];
                        st[PPosition] = s.Position;
                        st[PSpacing] = s.Spacing;
                        st[PMixRotate] = s.MixRotate;
                        st[PMixX] = s.MixX;
                        st[PMixY] = s.MixY;
                        break;
                    case ConstraintKind.Physics: CopyInto(c.Physics.Setup, ConstraintState[i]); break;
                    default: CopyInto(c.Slider.Setup, ConstraintState[i]); break;
                }
            }
        }

        /// <summary>Clears physics so every simulated bone starts again from its animated pose.</summary>
        public void ResetPhysics() => Array.Clear(physics, 0, physics.Length);

        /// <summary>Applies animation anim at time on top of the current pose, blended by alpha.</summary>
        public void Apply(int anim, double time, double alpha)
        {
            if (anim < 0 || anim >= sk.Animations.Count) return;
            ApplyAnimation(sk.Animations[anim], time, alpha);
        }

        public void Apply(SkeletonAnimation anim, double time, double alpha)
        {
            if (anim != null) ApplyAnimation(anim, time, alpha);
        }

        /// <summary>As Apply; with add, bone keys and mesh deform add their change from the setup pose (state machine additive layers).</summary>
        public void ApplyMode(int anim, double time, double alpha, bool add)
        {
            if (anim < 0 || anim >= sk.Animations.Count) return;
            ApplyAnimation(sk.Animations[anim], time, alpha, add);
        }

        /// <summary>
        /// Applies <paramref name="anim"/> at <paramref name="time"/>, blended by <paramref name="alpha"/>.
        /// With <paramref name="add"/> (additive slider constraints), bone keys and mesh deform add their
        /// change from the setup pose, times alpha, instead of replacing it; other keys replace as usual.
        /// </summary>
        void ApplyAnimation(SkeletonAnimation anim, double time, double alpha, bool add = false)
        {
            bool hold = alpha >= 0.5;
            // The default path still reads the original mutable lists. Only an
            // explicitly attached snapshot can bypass bone evaluation.
            var compiledState = compiled;
            if (compiledState == null || !TryApplyCompiledBones(compiledState, anim, time, alpha, add, hold))
            {
                // Key times and channel lists remain publicly mutable. Use the original
                // binary-search probe order even for unordered times: a cached cursor can
                // select a different segment after an edit. Do not silently sort the keys.
                // Paired channels still share a search and any component-independent easing.
                foreach (var t in anim.Bones)
                {
                    if (t.Bone < 0 || t.Bone >= sk.Bones.Count) continue;
                    var setup = sk.Bones[t.Bone].Setup;
                    var target = intoApplied ? Applied : Local;
                    var l = target[t.Bone];
                    if (add)
                    {
                        AddBoneKeys(t.Channels, setup, ref l, time, alpha);
                        target[t.Bone] = l;
                        if (hold && t.Inherit.Count > 0) Inherit[t.Bone] = SampleDiscrete(t.Inherit, time, sk.Bones[t.Bone].Inherit);
                        continue;
                    }
                    double x = l.X, y = l.Y, rotation = l.Rotation, sx = l.ScaleX, sy = l.ScaleY, hx = l.ShearX, hy = l.ShearY;
                    var c = t.Channels;
                    if (c[Channel.Rotate].Count > 0) rotation = setup.Rotation + SampleComponent(c[Channel.Rotate], time, 0, 0.0);
                    if (c[Channel.Translate].Count > 0)
                    {
                        SamplePair(c[Channel.Translate], time, 0.0, out double tx, out double ty);
                        x = setup.X + tx;
                        y = setup.Y + ty;
                    }
                    if (c[Channel.TranslateX].Count > 0) x = setup.X + SampleComponent(c[Channel.TranslateX], time, 0, 0.0);
                    if (c[Channel.TranslateY].Count > 0) y = setup.Y + SampleComponent(c[Channel.TranslateY], time, 0, 0.0);
                    if (c[Channel.Scale].Count > 0)
                    {
                        SamplePair(c[Channel.Scale], time, 1.0, out double fx, out double fy);
                        sx = setup.ScaleX * fx;
                        sy = setup.ScaleY * fy;
                    }
                    if (c[Channel.ScaleX].Count > 0) sx = setup.ScaleX * SampleComponent(c[Channel.ScaleX], time, 0, 1.0);
                    if (c[Channel.ScaleY].Count > 0) sy = setup.ScaleY * SampleComponent(c[Channel.ScaleY], time, 0, 1.0);
                    if (c[Channel.Shear].Count > 0)
                    {
                        SamplePair(c[Channel.Shear], time, 0.0, out double gx, out double gy);
                        hx = setup.ShearX + gx;
                        hy = setup.ShearY + gy;
                    }
                    if (c[Channel.ShearX].Count > 0) hx = setup.ShearX + SampleComponent(c[Channel.ShearX], time, 0, 0.0);
                    if (c[Channel.ShearY].Count > 0) hy = setup.ShearY + SampleComponent(c[Channel.ShearY], time, 0, 0.0);
                    if (hold && t.Inherit.Count > 0) Inherit[t.Bone] = SampleDiscrete(t.Inherit, time, sk.Bones[t.Bone].Inherit);
                    if (alpha >= 1.0)
                    {
                        target[t.Bone] = new Transform2(x, y, rotation, sx, sy, hx, hy);
                    }
                    else
                    {
                        l.X = MathUtil.Lerp(l.X, x, alpha);
                        l.Y = MathUtil.Lerp(l.Y, y, alpha);
                        l.Rotation = MathUtil.Lerp(l.Rotation, rotation, alpha);
                        l.ScaleX = MathUtil.Lerp(l.ScaleX, sx, alpha);
                        l.ScaleY = MathUtil.Lerp(l.ScaleY, sy, alpha);
                        l.ShearX = MathUtil.Lerp(l.ShearX, hx, alpha);
                        l.ShearY = MathUtil.Lerp(l.ShearY, hy, alpha);
                        target[t.Bone] = l;
                    }
                }
            }
            foreach (var t in anim.Slots)
            {
                int i = t.Slot;
                if (i < 0 || i >= Attachment.Length) continue;
                if (hold && t.Attachment.Count > 0) Attachment[i] = SampleDiscrete(t.Attachment, time, sk.Slots[i].Attachment);
                var color = Color[i];
                var dark = Dark[i];
                bool hasDark = HasDark[i];
                bool newDark = false;
                // A timeline without color keys (attachments only) changes neither color nor dark here:
                // every BeforeFirst and SampleInto below would be false.
                if ((t.Color.Count | t.Rgb.Count | t.Rgba2.Count | t.Rgb2.Count) != 0)
                {
                    // Before a timeline's first key, the slot shows its setup colors.
                    var setupSlot = sk.Slots[i];
                    var setupColor = setupSlot.Color;
                    if (BeforeFirst(t.Color, time) || BeforeFirst(t.Rgba2, time))
                    {
                        color.R = setupColor.R;
                        color.G = setupColor.G;
                        color.B = setupColor.B;
                        color.A = setupColor.A;
                    }
                    if (BeforeFirst(t.Rgb, time) || BeforeFirst(t.Rgb2, time))
                    {
                        color.R = setupColor.R;
                        color.G = setupColor.G;
                        color.B = setupColor.B;
                    }
                    if (BeforeFirst(t.Alpha, time)) color.A = setupColor.A;
                    if ((BeforeFirst(t.Rgba2, time) || BeforeFirst(t.Rgb2, time)) && setupSlot.HasDark)
                    {
                        dark = setupSlot.Dark;
                        hasDark = true;
                    }
                    // n: number of sampled components, -1 when the timeline is empty or time is before it.
                    int n = SampleInto(t.Color, time, ref sampled);
                    if (n >= 0) CopyColor(sampled, Math.Min(4, n), ref color);
                    // An 8-digit color in an rgb key also sets alpha (as the JavaScript runtime does).
                    n = SampleInto(t.Rgb, time, ref sampled);
                    if (n >= 0) CopyColor(sampled, Math.Min(4, n), ref color);
                    n = SampleInto(t.Alpha, time, ref sampled);
                    if (n > 0) color.A = sampled[0];
                    n = SampleInto(t.Rgba2, time, ref sampled);
                    if (n >= 7)
                    {
                        CopyColor(sampled, 4, ref color);
                        dark = new Color4(sampled[4], sampled[5], sampled[6], 1);
                        hasDark = newDark = true;
                    }
                    n = SampleInto(t.Rgb2, time, ref sampled);
                    if (n >= 6)
                    {
                        CopyColor(sampled, 3, ref color);
                        dark = new Color4(sampled[3], sampled[4], sampled[5], 1);
                        hasDark = newDark = true;
                    }
                }
                else if (t.Alpha.Count != 0)
                {
                    // With no other color keys, only the alpha target may change.
                    // A key before the sampling time is not required: the original
                    // path restores setup alpha before the first key.
                    color.A = SampleAlphaOnly(t.Alpha, time, i, color.A);
                }
                ref var current = ref Color[i];
                current.R = MathUtil.Lerp(current.R, color.R, alpha);
                current.G = MathUtil.Lerp(current.G, color.G, alpha);
                current.B = MathUtil.Lerp(current.B, color.B, alpha);
                current.A = MathUtil.Lerp(current.A, color.A, alpha);
                if (hasDark)
                {
                    var from = HasDark[i] ? Dark[i] : dark;
                    Dark[i] = new Color4(MathUtil.Lerp(from.R, dark.R, alpha), MathUtil.Lerp(from.G, dark.G, alpha), MathUtil.Lerp(from.B, dark.B, alpha), 1);
                    HasDark[i] = true;
                }
                _ = newDark;
            }
            foreach (var t in anim.Deform)
            {
                if (t.Keys.Count == 0 || t.Slot < 0 || t.Slot >= sk.Slots.Count) continue;
                int skin = t.Skin != null ? sk.FindSkin(t.Skin) : Skin;
                // A named skin that does not exist resolves through the default skin only.
                var att = sk.Attachment(t.Slot, t.Attachment, skin);
                if (att == null) continue;
                var source = sk.MeshSource(t.Slot, att, Skin) ?? att;
                int n = source.Vertices?.DeformLength ?? 0;
                long key = DeformKey(t.Slot, t.Attachment);
                if (add)
                {
                    var deltas = Rent(n);
                    SampleDeform(t.Keys, time, n, deltas);
                    if (Deform.TryGetValue(key, out var sum))
                    {
                        for (int j = 0; j < sum.Length; j++) sum[j] += (j < deltas.Length ? deltas[j] : 0.0) * alpha;
                        Release(deltas);
                    }
                    else
                    {
                        for (int j = 0; j < deltas.Length; j++) deltas[j] *= alpha;
                        Deform[key] = deltas;
                    }
                    continue;
                }
                if (alpha < 1.0 && Deform.TryGetValue(key, out var prev))
                {
                    var deltas = Rent(n);
                    SampleDeform(t.Keys, time, n, deltas);
                    for (int j = 0; j < prev.Length; j++) prev[j] = MathUtil.Lerp(prev[j], j < deltas.Length ? deltas[j] : 0.0, alpha);
                    Release(deltas);
                }
                else
                {
                    var deltas = Rent(n);
                    SampleDeform(t.Keys, time, n, deltas);
                    if (Deform.TryGetValue(key, out var old)) Release(old);
                    Deform[key] = deltas;
                }
            }
            // Sequence keys: the frame of the image sequence a slot's attachment shows.
            if (hold)
            {
                foreach (var t in anim.Sequences)
                {
                    if (t.Slot < 0 || t.Slot >= Attachment.Length || Attachment[t.Slot] != t.Attachment) continue;
                    int skin = t.Skin != null ? sk.FindSkin(t.Skin) : -1;
                    var att = sk.Attachment(t.Slot, t.Attachment, skin) ?? sk.Attachment(t.Slot, t.Attachment, Skin);
                    var seq = att?.Sequence;
                    if (seq == null) continue;
                    if (SequenceIndexAt(t.Keys, time, seq.Count, out long index)) Sequence[t.Slot] = index;
                }
            }
            if (hold && anim.DrawOrder.Count > 0)
            {
                int i = PartitionDrawOrder(anim.DrawOrder, time) - 1;
                if (i >= 0) drawOrderWork.Apply(sk.Slots.Count, anim.DrawOrder[i].Offsets, DrawOrder);
                else
                    for (int k = 0; k < DrawOrder.Length; k++) DrawOrder[k] = k; // before the first key: the setup order
            }
            ApplyConstraintTimelines(anim, time, alpha);
            foreach (var t in anim.Ik)
            {
                if (t.Constraint < 0 || t.Constraint >= Ik.Length) continue;
                int i = PartitionIk(t.Keys, time) - 1;
                if (i < 0)
                {
                    // Before the first key: the constraint's setup values.
                    var c = sk.Ik[t.Constraint];
                    ref var st = ref Ik[t.Constraint];
                    st.Mix = MathUtil.Lerp(st.Mix, c.Mix, alpha);
                    st.Softness = MathUtil.Lerp(st.Softness, c.Softness, alpha);
                    if (hold)
                    {
                        st.BendPositive = c.BendPositive;
                        st.Compress = c.Compress;
                        st.Stretch = c.Stretch;
                    }
                    continue;
                }
                var a = t.Keys[i];
                var b = i + 1 < t.Keys.Count ? t.Keys[i + 1] : null;
                double frac = b != null && b.Time > a.Time ? (time - a.Time) / (b.Time - a.Time) : 0.0;
                double mix = MathUtil.Lerp(a.Mix, b?.Mix ?? a.Mix, frac);
                double softness = MathUtil.Lerp(a.Softness, b?.Softness ?? a.Softness, frac);
                ref var state = ref Ik[t.Constraint];
                state.Mix = MathUtil.Lerp(state.Mix, mix, alpha);
                state.Softness = MathUtil.Lerp(state.Softness, softness, alpha);
                if (hold)
                {
                    state.BendPositive = a.BendPositive;
                    state.Compress = a.Compress;
                    state.Stretch = a.Stretch;
                }
            }
        }

        void ApplyConstraintTimelines(SkeletonAnimation anim, double time, double alpha)
        {
            if (!anim.HasConstraintKeys) return;
            var v = scratch;
            foreach (var t in anim.Constraints)
            {
                if (t.Constraint < 0 || t.Constraint >= sk.Constraints.Count) continue;
                var c = sk.Constraints[t.Constraint];
                var s = ConstraintState[t.Constraint];
                var setup = setupStates[t.Constraint];
                switch (c.Kind)
                {
                    case ConstraintKind.Transform:
                        if (t.Transform.Count == 0) continue;
                        RawCurves.Sample(t.Transform, time, v, setup, 0, setup.Length);
                        for (int j = 0; j < Props.Count && j < v.Count; j++) s[j] += (v[j] - s[j]) * alpha;
                        break;
                    case ConstraintKind.Slider:
                        for (int k = 0; k < 2; k++)
                        {
                            var keys = k == 0 ? t.SliderTime : t.SliderMix;
                            if (keys.Count == 0) continue;
                            RawCurves.Sample(keys, time, v, setup, k, 1);
                            if (v.Count > 0) s[k] += (v[0] - s[k]) * alpha;
                        }
                        break;
                    case ConstraintKind.Physics:
                        for (int g = 0; g < 2; g++)
                        {
                            var lists = g == 0 ? t.Physics : t.PhysicsGlobal;
                            for (int k = 0; k < lists.Length; k++)
                            {
                                if (lists[k].Count == 0 || (g == 1 && !c.Physics.Globals[k])) continue;
                                RawCurves.Sample(lists[k], time, v, setup, k, 1);
                                if (v.Count > 0) s[k] += (v[0] - s[k]) * alpha;
                            }
                        }
                        break;
                    case ConstraintKind.Path:
                        if (t.Position.Count > 0)
                        {
                            RawCurves.Sample(t.Position, time, v, setup, PPosition, 1);
                            if (v.Count > 0) s[PPosition] += (v[0] - s[PPosition]) * alpha;
                        }
                        if (t.Spacing.Count > 0)
                        {
                            RawCurves.Sample(t.Spacing, time, v, setup, PSpacing, 1);
                            if (v.Count > 0) s[PSpacing] += (v[0] - s[PSpacing]) * alpha;
                        }
                        if (t.PathMix.Count > 0)
                        {
                            RawCurves.Sample(t.PathMix, time, v, setup, PMixRotate, 3);
                            if (v.Count >= 3)
                            {
                                s[PMixRotate] += (v[0] - s[PMixRotate]) * alpha;
                                s[PMixX] += (v[1] - s[PMixX]) * alpha;
                                s[PMixY] += (v[2] - s[PMixY]) * alpha;
                            }
                        }
                        break;
                }
            }
        }

        // The hierarchy is fixed in size for the lifetime of a pose, but its
        // parent indices can be edited. The supported ordering is unchanged:
        // a parent precedes its children. Rebuild only on an actual change.
        void RebuildDescendantIntervals()
        {
            for (int i = 0; i < previousParents.Length; i++)
            {
                previousParents[i] = sk.Bones[i].Parent;
                lastDescendant[i] = i;
            }
            // Parents precede children, so one reverse pass propagates each subtree
            // maximum to every ancestor. Intervals can include unrelated siblings;
            // UpdateBranch still checks each bone's actual parent before marking it.
            for (int i = previousParents.Length - 1; i >= 0; i--)
            {
                int p = previousParents[i];
                if (p >= 0 && lastDescendant[p] < lastDescendant[i])
                    lastDescendant[p] = lastDescendant[i];
            }
        }

        /// <summary>
        /// Checks the live parent indices at public world-update boundaries. The linear
        /// scan allocates nothing and a full interval rebuild is needed only after a
        /// change. Internal constraint passes reuse the validated intervals. Like the
        /// rest of pose evaluation, this assumes no concurrent mutation of its inputs.
        /// </summary>
        void ValidateDescendantIntervals()
        {
            for (int i = 0; i < previousParents.Length; i++)
                if (previousParents[i] != sk.Bones[i].Parent)
                {
                    RebuildDescendantIntervals();
                    return;
                }
        }

        /// <summary>Recomputes world transforms from local transforms, then applies constraints in order.</summary>
        public void UpdateWorld()
        {
            ValidateDescendantIntervals();
            Array.Copy(Local, Applied, Local.Length);
            MarkAllStale();
            double delta = PhysicsDelta;
            PhysicsDelta = 0.0;
            foreach (int step in steps)
            {
                if (step >= 0)
                {
                    var c = sk.Ik[step];
                    if (c.SkinRequired && !(Skin >= 0 && sk.Skins[Skin].Ik.Contains(step))) continue;
                    SolveIk(c, Ik[step]);
                    continue;
                }
                int i = ~step;
                var cd = sk.Constraints[i];
                if (!ConstraintActive(cd)) continue;
                switch (cd.Kind)
                {
                    case ConstraintKind.Transform:
                        SolveTransform(cd, cd.Transform, i);
                        break;
                    case ConstraintKind.Path:
                        if (SolvePath(cd, cd.Path, i)) SetWorldsLazy(desired);
                        break;
                    case ConstraintKind.Slider:
                        if (SolveSlider(cd.Slider, i)) MarkAllStale();
                        break;
                    case ConstraintKind.Physics:
                        if (SolvePhysics(cd.Physics, i, delta)) SetWorldsLazy(desired);
                        break;
                }
            }
            // Readers outside UpdateWorld (MeshBuilder, Scene, the renderers) use World directly.
            FlushWorld();
        }

        bool ConstraintActive(ConstraintData c)
        {
            if (!c.SkinRequired) return true;
            return Skin >= 0 && sk.Skins[Skin].Constraints.Contains(c.Name);
        }

        /// <summary>Marks every bone's world transform out of date (after the applied transforms were reset or a slider changed them).</summary>
        void MarkAllStale()
        {
            for (int i = 0; i < stale.Length; i++) stale[i] = 1;
            firstStale = 0;
        }

        /// <summary>Recomputes every stale world transform, parents before children.</summary>
        void FlushWorld()
        {
            int n = stale.Length;
            for (int i = firstStale; i < n; i++)
                if (stale[i] != 0)
                {
                    UpdateBone(i);
                    stale[i] = 0;
                }
            firstStale = n;
        }

        /// <summary>
        /// Bone i's world transform, brought up to date first if it is stale. Every read of World inside
        /// UpdateWorld goes through here.
        /// </summary>
        /// <param name="i">Bone index.</param>
        /// <returns>A reference to World[i], valid until the next change to the pose.</returns>
        ref Affine W(int i)
        {
            if (stale[i] != 0) Refresh(i);
            return ref World[i];
        }

        /// <summary>Recomputes a stale bone, after its stale ancestors (the chain up to the first fresh one).</summary>
        void Refresh(int i)
        {
            int p = sk.Bones[i].Parent;
            if (p >= 0 && stale[p] != 0) Refresh(p);
            UpdateBone(i);
            stale[i] = 0;
        }

        /// <summary>
        /// The sines and cosines of one bone's last axis angles. Most bones keep their angles from one
        /// call to the next (bones that are not animated, and the bones that IK and transform constraints
        /// update again after ComputeWorld), so UpdateBone computes them only when an angle changes.
        /// </summary>
        struct AxisTrig
        {
            public double X, CosX, SinX, Y, CosY, SinY;
        }

        AxisTrig[] trig;

        /// <summary>
        /// Applied[i] as a matrix: exactly Transform2.ToAffine (the same angles, the same products), with
        /// the four trigonometric calls reused while the angles stay the same bit for bit.
        /// </summary>
        Affine LocalMatrix(int i)
        {
            ref readonly var t = ref Applied[i];
            ref var c = ref trig[i];
            double rx = (t.Rotation + t.ShearX) * MathUtil.Deg;
            double ry = (t.Rotation + 90.0 + t.ShearY) * MathUtil.Deg;
            if (BitConverter.DoubleToInt64Bits(rx) != BitConverter.DoubleToInt64Bits(c.X))
            {
                c.X = rx;
                c.CosX = Math.Cos(rx);
                c.SinX = Math.Sin(rx);
            }
            if (BitConverter.DoubleToInt64Bits(ry) != BitConverter.DoubleToInt64Bits(c.Y))
            {
                c.Y = ry;
                c.CosY = Math.Cos(ry);
                c.SinY = Math.Sin(ry);
            }
            return new Affine(c.CosX * t.ScaleX, c.SinX * t.ScaleX, c.CosY * t.ScaleY, c.SinY * t.ScaleY, t.X, t.Y);
        }

        void UpdateBone(int i)
        {
            var local = LocalMatrix(i);
            int p = sk.Bones[i].Parent;
            if (p < 0) World[i] = Placement.HasValue ? Placement.Value.Mul(local) : local;
            else World[i] = InheritWorld(World[p], local, Inherit[i]);
        }

        /// <summary>
        /// Marks the world transform of root and its descendants out of date, after root's applied
        /// transform changed. They are recomputed when read (W) or at the end of UpdateWorld.
        /// </summary>
        void UpdateBranch(int root)
        {
            stale[root] = 1;
            if (root < firstStale) firstStale = root;
            // Descendants lie between root and lastDescendant[root]. A bone whose parent is stale is a
            // descendant of root or was already stale (see stale), so marking it is always right.
            int last = lastDescendant[root];
            for (int i = root + 1; i <= last; i++)
            {
                int p = sk.Bones[i].Parent;
                if (p >= 0 && stale[p] != 0) stale[i] = 1;
            }
        }

        /// <summary>Sets the world transforms of some bones, updating their applied local transforms to match and moving their descendants along.</summary>
        public void SetWorlds(List<KeyValuePair<int, Affine>> want)
        {
            ValidateDescendantIntervals();
            SetWorldsLazy(want);
            FlushWorld();
        }

        /// <summary>
        /// SetWorlds without the final recomputation: the wanted bones get their world transforms (and
        /// matching applied transforms) at once, their descendants are only marked stale.
        /// </summary>
        /// <remarks>
        /// Two passes. The first marks every wanted bone and every descendant of one as stale; the second
        /// sets the wanted bones in index order, so parents before children. The marking must come first:
        /// setting a wanted bone reads its parent through W, which recomputes the parent and clears its
        /// stale flag, so in a single pass a later sibling could no longer see that its parent had moved
        /// and would keep its old world transform (bones [-1, 0, 1, 1] with bones 0 and 2 wanted: bone 3).
        /// </remarks>
        /// <param name="want">Bone index and wanted world transform; the last entry wins for a repeated bone.</param>
        void SetWorldsLazy(List<KeyValuePair<int, Affine>> want)
        {
            if (want.Count == 0) return;
            if (want.Count == 1)
            {
                var d = want[0];
                int i = d.Key;
                // UpdateBranch marks the selected bone and propagates stale flags
                // through its descendant interval in parent-before-child order.
                // This must precede W(p): refreshing a stale parent must not hide
                // descendants that still depend on the old world transform.
                UpdateBranch(i);
                int p = sk.Bones[i].Parent;
                var w = d.Value;
                if (p < 0 && Placement.HasValue) Applied[i] = LocalFromWorld(Placement.Value, true, w, Rigby2D.Inherit.Normal);
                else Applied[i] = p < 0 ? LocalFromWorld(Affine.Identity, false, w, Inherit[i]) : LocalFromWorld(W(p), true, w, Inherit[i]);
                World[i] = w;
                stale[i] = 0;
                return;
            }
            // dirty marks the bones that this call sets.
            Array.Clear(dirty, 0, dirty.Length);
            int first = sk.Bones.Count, end = -1;
            foreach (var d in want)
            {
                dirty[d.Key] = 1;
                first = Math.Min(first, d.Key);
                end = Math.Max(end, lastDescendant[d.Key]);
            }
            if (end < 0) return;
            // Pass 1: descendants lie between first and end. A bone whose parent is stale descends from
            // a wanted bone or was stale already (see stale), so marking it is always right.
            for (int i = first; i <= end; i++)
            {
                int p = sk.Bones[i].Parent;
                if (dirty[i] != 0 || (p >= 0 && stale[p] != 0)) stale[i] = 1;
            }
            if (first < firstStale) firstStale = first;
            // Pass 2: W(p) recomputes the parent from its nearest up-to-date ancestor, which is either
            // untouched by this call or a wanted bone already set (lower index), exactly the values the
            // eager version had in World at this point.
            for (int i = first; i <= end; i++)
            {
                if (dirty[i] == 0) continue;
                int found = -1;
                for (int k = want.Count - 1; k >= 0; k--)
                    if (want[k].Key == i)
                    {
                        found = k;
                        break;
                    }
                int p = sk.Bones[i].Parent;
                var w = want[found].Value;
                if (p < 0 && Placement.HasValue) Applied[i] = LocalFromWorld(Placement.Value, true, w, Rigby2D.Inherit.Normal);
                else Applied[i] = p < 0 ? LocalFromWorld(Affine.Identity, false, w, Inherit[i]) : LocalFromWorld(W(p), true, w, Inherit[i]);
                World[i] = w;
                stale[i] = 0;
            }
        }

        // ---- IK ----------------------------------------------------------------------------------

        double ParentSign(int b)
        {
            int p = sk.Bones[b].Parent;
            return p >= 0 && W(p).Determinant < 0.0 ? -1.0 : 1.0;
        }

        void Aim(int b, double fx, double fy, double tx, double ty, double gx, double gy, double mix)
        {
            double delta = MathUtil.TurnDegrees(MathUtil.AngleOf(gx - fx, gy - fy) - MathUtil.AngleOf(tx - fx, ty - fy));
            Applied[b].Rotation += delta * mix * ParentSign(b);
        }

        /// <summary>Rotates (and optionally stretches) the constrained bones so the chain reaches the target.</summary>
        void SolveIk(IkData c, IkState state)
        {
            double mix = state.Mix;
            if (mix <= 0.0 || c.Bones.Length == 0) return;
            double gx = W(c.Target).Tx, gy = W(c.Target).Ty;
            if (c.Bones.Length == 1)
            {
                int b = c.Bones[0];
                var w = W(b);
                double ox = w.Tx, oy = w.Ty;
                w.Apply(1.0, 0.0, out double ax, out double ay);
                Aim(b, ox, oy, ax, ay, gx, gy, mix);
                double boneLen = sk.Bones[b].Length * MathUtil.Hypot(w.A, w.B);
                double dist = MathUtil.Hypot(gx - ox, gy - oy);
                if (boneLen > 1e-4 && ((state.Compress && dist < boneLen) || (state.Stretch && dist > boneLen)))
                {
                    double s = (dist / boneLen - 1.0) * mix + 1.0;
                    Applied[b].ScaleX *= s;
                    if (c.Uniform) Applied[b].ScaleY *= s;
                }
                UpdateBranch(b);
                return;
            }
            int p = c.Bones[0], ch = c.Bones[1];
            double ppx = W(p).Tx, ppy = W(p).Ty;
            double ccx = W(ch).Tx, ccy = W(ch).Ty;
            W(ch).Apply(sk.Bones[ch].Length, 0.0, out double tipx, out double tipy);
            double a = MathUtil.Hypot(ccx - ppx, ccy - ppy);
            double bLen = MathUtil.Hypot(tipx - ccx, tipy - ccy);
            if (a < 1e-4 || bLen < 1e-4)
            {
                double tox = ccx, toy = ccy;
                if (!(ccx != ppx || ccy != ppy)) W(p).Apply(1.0, 0.0, out tox, out toy);
                Aim(p, ppx, ppy, tox, toy, gx, gy, mix);
                UpdateBranch(p);
                return;
            }
            double d = MathUtil.Hypot(gx - ppx, gy - ppy);
            if (state.Stretch && d > a + bLen)
            {
                // Out of reach: straighten the chain toward the target (the parent aims, then the
                // child), then stretch the parent to the distance, so the child stretches in line.
                Aim(p, ppx, ppy, ccx, ccy, gx, gy, mix);
                UpdateBranch(p);
                FinishTwoBone(ch, gx, gy, mix);
                double s = (d / (a + bLen) - 1.0) * mix + 1.0;
                Applied[p].ScaleX *= s;
                if (c.Uniform) Applied[p].ScaleY *= s;
                UpdateBranch(p);
                return;
            }
            double soft = state.Softness;
            if (soft > 0.0 && d > a + bLen - soft) d = a + bLen - soft * Math.Exp(-(d - (a + bLen - soft)) / soft);
            d = Num.Min(Num.Max(d, Math.Abs(a - bLen) + 1e-6), a + bLen - 1e-6);
            double cosA = MathUtil.Clamp((a * a + d * d - bLen * bLen) / (2.0 * a * d), -1.0, 1.0);
            double angle = Math.Acos(cosA) / MathUtil.Deg;
            // A mirrored chain bends the other way on screen.
            double bend = (state.BendPositive ? 1.0 : -1.0) * (W(p).Determinant < 0.0 ? -1.0 : 1.0);
            double want = MathUtil.AngleOf(gx - ppx, gy - ppy) - bend * angle;
            double delta = MathUtil.TurnDegrees(want - MathUtil.AngleOf(ccx - ppx, ccy - ppy));
            Applied[p].Rotation += delta * mix * ParentSign(p);
            UpdateBranch(p);
            FinishTwoBone(ch, gx, gy, mix);
        }

        void FinishTwoBone(int ch, double gx, double gy, double mix)
        {
            double ccx = W(ch).Tx, ccy = W(ch).Ty;
            W(ch).Apply(Num.Max(sk.Bones[ch].Length, 1e-3), 0.0, out double tipx, out double tipy);
            double delta = MathUtil.TurnDegrees(MathUtil.AngleOf(gx - ccx, gy - ccy) - MathUtil.AngleOf(tipx - ccx, tipy - ccy));
            Applied[ch].Rotation += delta * mix * ParentSign(ch);
            UpdateBranch(ch);
        }

        // ---- transform constraints -----------------------------------------------------------------

        /// <summary>
        /// The source bone's properties that the constraint maps (Props order). In world mode only the
        /// properties some mapping reads (PropMap.From) are computed; the others keep stale values and
        /// are never read. The computed ones use exactly the same operations as before.
        /// </summary>
        void SourceValues(TransformData t, double[] o)
        {
            if (t.LocalSource)
            {
                var a = Applied[t.Source];
                o[0] = a.Rotation;
                o[1] = a.X;
                o[2] = a.Y;
                o[3] = a.ScaleX;
                o[4] = a.ScaleY;
                o[5] = a.ShearY;
                return;
            }
            // Which properties the mappings read: the list is public and may change, so it is read
            // every time (a few entries).
            int used = 0;
            foreach (var p in t.PropMaps)
                if (p.From >= 0 && p.From < Props.Count) used |= 1 << p.From;
            var s = W(t.Source);
            if ((used & (1 << Props.X | 1 << Props.Y)) != 0)
            {
                s.Apply(t.Offsets[Props.X], t.Offsets[Props.Y], out double x, out double y);
                o[1] = x;
                o[2] = y;
            }
            if ((used & (1 << Props.Rotate | 1 << Props.ShearY)) != 0)
            {
                double xAngle = MathUtil.AngleOf(s.A, s.B);
                o[0] = xAngle;
                if ((used & 1 << Props.ShearY) != 0) o[5] = MathUtil.WrapDegrees(MathUtil.AngleOf(s.C, s.D) - xAngle - 90.0);
            }
            if ((used & 1 << Props.ScaleX) != 0) o[3] = MathUtil.Hypot(s.A, s.B);
            if ((used & 1 << Props.ScaleY) != 0) o[4] = MathUtil.Hypot(s.C, s.D);
        }

        readonly double[] sourceValues = new double[Props.Count];

        /// <summary>Target property values after the mapping and offsets (targeted[p] false = property not targeted).</summary>
        void TargetValues(TransformData t)
        {
            SourceValues(t, sourceValues);
            bool reflected = !t.LocalSource && W(t.Source).Determinant < 0.0;
            for (int i = 0; i < Props.Count; i++)
            {
                targeted[i] = false;
                targetValues[i] = 0.0;
            }
            foreach (var p in t.PropMaps)
            {
                double from = sourceValues[p.From] - p.Offset;
                foreach (var to in p.To)
                {
                    double v = from * to.Scale + to.Offset;
                    if (t.Clamp) v = Num.Min(Num.Max(v, Num.Min(to.Offset, to.Max)), Num.Max(to.Offset, to.Max));
                    // World x/y offsets are already applied through the source bone.
                    bool pointOffset = !t.LocalSource && (to.Prop == Props.X || to.Prop == Props.Y) && (p.From == Props.X || p.From == Props.Y);
                    double off = pointOffset ? 0.0 : t.Offsets[to.Prop];
                    if (reflected && (to.Prop == Props.Rotate || to.Prop == Props.ShearY)) off = -off;
                    targetValues[to.Prop] += v + off;
                    targeted[to.Prop] = true;
                }
            }
        }

        void SolveTransform(ConstraintData c, TransformData t, int index)
        {
            var mix = ConstraintState[index];
            bool any = false;
            for (int i = 0; i < Props.Count; i++)
                if (mix[i] != 0.0) any = true;
            if (!any) return;
            TargetValues(t);
            var v = targetValues;
            if (t.LocalTarget)
            {
                foreach (int b in c.Bones)
                {
                    ref var a = ref Applied[b];
                    double M(int p) => targeted[p] ? mix[p] : 0.0;
                    double Val(int p) => targeted[p] ? v[p] : double.NaN;
                    if (t.Additive)
                    {
                        if (M(Props.Rotate) != 0.0) a.Rotation += Val(Props.Rotate) * mix[Props.Rotate];
                        if (M(Props.X) != 0.0) a.X += Val(Props.X) * mix[Props.X];
                        if (M(Props.Y) != 0.0) a.Y += Val(Props.Y) * mix[Props.Y];
                        if (M(Props.ScaleX) != 0.0) a.ScaleX *= (Val(Props.ScaleX) - 1.0) * mix[Props.ScaleX] + 1.0;
                        if (M(Props.ScaleY) != 0.0) a.ScaleY *= (Val(Props.ScaleY) - 1.0) * mix[Props.ScaleY] + 1.0;
                        if (M(Props.ShearY) != 0.0) a.ShearY += Val(Props.ShearY) * mix[Props.ShearY];
                    }
                    else
                    {
                        if (M(Props.Rotate) != 0.0) a.Rotation += MathUtil.WrapDegrees(Val(Props.Rotate) - a.Rotation) * mix[Props.Rotate];
                        if (M(Props.X) != 0.0) a.X += (Val(Props.X) - a.X) * mix[Props.X];
                        if (M(Props.Y) != 0.0) a.Y += (Val(Props.Y) - a.Y) * mix[Props.Y];
                        if (M(Props.ScaleX) != 0.0) a.ScaleX += (Val(Props.ScaleX) - a.ScaleX) * mix[Props.ScaleX];
                        if (M(Props.ScaleY) != 0.0) a.ScaleY += (Val(Props.ScaleY) - a.ScaleY) * mix[Props.ScaleY];
                        if (M(Props.ShearY) != 0.0) a.ShearY += MathUtil.WrapDegrees(Val(Props.ShearY) - a.ShearY) * mix[Props.ShearY];
                    }
                }
                foreach (int b in c.Bones) UpdateBranch(b);
                return;
            }
            desired.Clear();
            foreach (int b in c.Bones)
            {
                var m = W(b);
                if (targeted[Props.Rotate] && mix[Props.Rotate] != 0.0)
                {
                    double r = t.Additive ? v[Props.Rotate] : MathUtil.WrapDegrees(v[Props.Rotate] - MathUtil.AngleOf(m.A, m.B));
                    RotateLinear(ref m, r * mix[Props.Rotate]);
                }
                if (targeted[Props.X] && mix[Props.X] != 0.0) m.Tx += t.Additive ? v[Props.X] * mix[Props.X] : (v[Props.X] - m.Tx) * mix[Props.X];
                if (targeted[Props.Y] && mix[Props.Y] != 0.0) m.Ty += t.Additive ? v[Props.Y] * mix[Props.Y] : (v[Props.Y] - m.Ty) * mix[Props.Y];
                if (targeted[Props.ScaleX] && mix[Props.ScaleX] != 0.0) Scale(ref m, t.Additive, v[Props.ScaleX], mix[Props.ScaleX], false);
                if (targeted[Props.ScaleY] && mix[Props.ScaleY] != 0.0) Scale(ref m, t.Additive, v[Props.ScaleY], mix[Props.ScaleY], true);
                if (targeted[Props.ShearY] && mix[Props.ShearY] != 0.0)
                {
                    double shear = v[Props.ShearY];
                    double xAngle = MathUtil.AngleOf(m.A, m.B);
                    double gap = MathUtil.WrapDegrees(MathUtil.AngleOf(m.C, m.D) - xAngle);
                    double want = t.Additive ? gap + shear * mix[Props.ShearY] : gap + MathUtil.WrapDegrees(90.0 + shear - gap) * mix[Props.ShearY];
                    double len = MathUtil.Hypot(m.C, m.D);
                    m.C = Math.Cos((xAngle + want) * MathUtil.Deg) * len;
                    m.D = Math.Sin((xAngle + want) * MathUtil.Deg) * len;
                }
                desired.Add(new KeyValuePair<int, Affine>(b, m));
            }
            // Lazy, like the path and physics constraints: UpdateWorld recomputes what is still stale.
            SetWorldsLazy(desired);
        }

        static void Scale(ref Affine m, bool additive, double value, double mixValue, bool yAxis)
        {
            double ax = yAxis ? m.C : m.A, ay = yAxis ? m.D : m.B;
            double s = MathUtil.Hypot(ax, ay);
            if (s < Epsilon) return;
            double f = additive ? (value - 1.0) * mixValue + 1.0 : (s + (value - s) * mixValue) / s;
            if (yAxis)
            {
                m.C *= f;
                m.D *= f;
            }
            else
            {
                m.A *= f;
                m.B *= f;
            }
        }

        // ---- path constraints ----------------------------------------------------------------------

        double[] spaces = new double[8], lens = new double[8];
        double[] pointsX = new double[8], pointsY = new double[8], pointsA = new double[8];
        readonly PathCurve pathCurve = new PathCurve();

        static void Grow(ref double[] a, int n)
        {
            if (a.Length < n) a = new double[Math.Max(n, a.Length * 2)];
        }

        bool SolvePath(ConstraintData c, PathData p, int index)
        {
            var state = ConstraintState[index];
            double mixRotate = state[PMixRotate], mixX = state[PMixX], mixY = state[PMixY], spacing = state[PSpacing];
            if (mixRotate == 0.0 && mixX == 0.0 && mixY == 0.0) return false;
            var att = SlotAttachment(p.Slot);
            if (att == null || att.Kind != AttachmentKind.Path) return false;
            // WorldVertices reads World directly, possibly for many bones (weighted paths).
            FlushWorld();
            WorldVertices(p.Slot, att, verts);
            if (!pathCurve.Build(verts, att.Closed, att.ConstantSpeed, att.Lengths)) return false;
            var path = pathCurve;

            int n = c.Bones.Length;
            bool tangents = p.RotateMode == RotateMode.Tangent;
            bool chainScale = p.RotateMode == RotateMode.ChainScale;
            int count = tangents ? n : n + 1;
            Grow(ref lens, n);
            Grow(ref spaces, count);
            Grow(ref pointsX, count);
            Grow(ref pointsY, count);
            Grow(ref pointsA, count);
            for (int i = 0; i < n; i++)
            {
                int b = c.Bones[i];
                lens[i] = sk.Bones[b].Length * MathUtil.Hypot(W(b).A, W(b).B);
            }
            Array.Clear(spaces, 0, count);
            bool percentSpacing = p.SpacingMode == SpacingMode.Percent;
            for (int i = 0; i < count - 1; i++)
            {
                double len = i < n ? lens[i] : double.NaN;
                switch (p.SpacingMode)
                {
                    case SpacingMode.Percent:
                    case SpacingMode.Fixed:
                        spaces[i + 1] = spacing;
                        break;
                    case SpacingMode.Proportional:
                        spaces[i + 1] = len;
                        break;
                    default:
                        spaces[i + 1] = len < Epsilon ? 0.0 : len + spacing;
                        break;
                }
            }
            if (p.SpacingMode == SpacingMode.Proportional)
            {
                double sum = 0.0;
                for (int i = 0; i < count; i++) sum += spaces[i];
                if (sum > Epsilon)
                    for (int i = 1; i < count; i++) spaces[i] *= (path.Length * (1.0 - Num.Min(spacing, 1.0))) / sum;
            }
            double position = state[PPosition];
            if (p.PositionMode == PositionMode.Percent) position *= path.Length;
            double at = position;
            for (int i = 0; i < count; i++)
            {
                at += percentSpacing ? spaces[i] * path.Length : spaces[i];
                path.At(at, out pointsX[i], out pointsY[i], out pointsA[i]);
            }
            desired.Clear();
            for (int i = 0; i < n; i++)
            {
                int b = c.Bones[i];
                var m = W(b);
                double x = pointsX[i], y = pointsY[i], angle = pointsA[i];
                m.Tx += (x - m.Tx) * mixX;
                m.Ty += (y - m.Ty) * mixY;
                if (mixRotate > 0.0)
                {
                    double r;
                    if (tangents) r = angle;
                    else
                    {
                        double dx = pointsX[i + 1] - m.Tx, dy = pointsY[i + 1] - m.Ty;
                        if (chainScale && lens[i] >= Epsilon)
                        {
                            double s = (MathUtil.Hypot(dx, dy) / lens[i] - 1.0) * mixRotate + 1.0;
                            m.A *= s;
                            m.B *= s;
                        }
                        r = MathUtil.Hypot(dx, dy) > Epsilon ? MathUtil.AngleOf(dx, dy) : angle;
                    }
                    double reflect = m.Determinant < 0.0 ? -1.0 : 1.0;
                    r = MathUtil.WrapDegrees(r - MathUtil.AngleOf(m.A, m.B) + p.OffsetRotation * reflect);
                    RotateLinear(ref m, r * mixRotate);
                }
                desired.Add(new KeyValuePair<int, Affine>(b, m));
            }
            return true;
        }

        // ---- physics -------------------------------------------------------------------------------

        bool SolvePhysics(PhysicsData p, int index, double delta)
        {
            // Wind and gravity are scaled by this to accelerations in skeleton units per second².
            const double ForceScale = 100.0;
            // Tip distance used for rotation, scale and shear of bones without a length.
            const double MinTip = 10.0;
            var st = ConstraintState[index];
            double inertia = st[0], strength = st[1], damping = st[2], mass = st[3], wind = st[4], gravity = st[5], mix = st[6];
            var m = W(p.Bone);
            double h = MathUtil.Hypot(m.A, m.B);
            double axis = h == 0.0 || double.IsNaN(h) ? 1.0 : h;
            // A placed skeleton simulates in its own units (see Placement): positions are divided by the
            // placement's scale going in and the result multiplied by it coming out.
            double ps = 1.0;
            if (Placement.HasValue)
            {
                double s = Math.Sqrt(Math.Abs(Placement.Value.Determinant));
                ps = s == 0.0 || double.IsNaN(s) ? 1.0 : s;
            }
            double len = Num.Max(MinTip, sk.Bones[p.Bone].Length * axis / ps);
            double ox = m.Tx / ps, oy = m.Ty / ps;
            double tx = ox + (m.A / axis) * len, ty = oy + (m.B / axis) * len;
            var sim = physics[index];
            if (sim == null) physics[index] = sim = new PhysicsSim { LastOx = ox, LastOy = oy, LastTx = tx, LastTy = ty };
            if (delta > 0.0)
            {
                double step = 1.0 / Num.Max(p.Fps, 1.0);
                sim.Rest += delta;
                double steps = Math.Floor(sim.Rest / step);
                sim.Rest -= steps * step;
                steps = Num.Min(steps, Num.Max(p.Fps, 1.0)); // at most one second of catching up
                if (steps > 0.0)
                {
                    // Inertia: part of the animated movement since the last update is left behind.
                    sim.Ox -= (ox - sim.LastOx) * inertia;
                    sim.Tx -= (tx - sim.LastTx) * inertia;
                    sim.Oy -= (oy - sim.LastOy) * inertia;
                    sim.Ty -= (ty - sim.LastTy) * inertia;
                    double massInv = mass > 0.0 ? 1.0 / mass : 1.0;
                    double clamped = MathUtil.Clamp(damping, 0.0, 1.0);
                    long dampingBits = BitConverter.DoubleToInt64Bits(clamped), stepBits = BitConverter.DoubleToInt64Bits(step);
                    if (!sim.HasKeep || sim.KeepDamping != dampingBits || sim.KeepStep != stepBits)
                    {
                        sim.Keep = Math.Pow(clamped, 60.0 * step);
                        sim.KeepDamping = dampingBits;
                        sim.KeepStep = stepBits;
                        sim.HasKeep = true;
                    }
                    double keep = sim.Keep;
                    double fx = wind * ForceScale, fy = -gravity * ForceScale;
                    long n = Num.ToLong(steps);
                    for (long k = 0; k < n; k++)
                    {
                        Integrate(ref sim.Ox, ref sim.Oy, ref sim.Ovx, ref sim.Ovy, fx, fy, strength, massInv, step, keep, p.Limit);
                        Integrate(ref sim.Tx, ref sim.Ty, ref sim.Tvx, ref sim.Tvy, fx, fy, strength, massInv, step, keep, p.Limit);
                    }
                    sim.LastOx = ox;
                    sim.LastOy = oy;
                    sim.LastTx = tx;
                    sim.LastTy = ty;
                }
            }
            if (mix == 0.0) return false;
            var output = m;
            output.Tx += sim.Ox * p.X * mix * ps;
            output.Ty += sim.Oy * p.Y * mix * ps;
            if (p.Rotate != 0.0 || p.ScaleX != 0.0 || p.ShearX != 0.0)
            {
                double fromX = tx - ox, fromY = ty - oy;
                double toX = fromX + sim.Tx, toY = fromY + sim.Ty;
                double angle = MathUtil.WrapDegrees(MathUtil.AngleOf(toX, toY) - MathUtil.AngleOf(fromX, fromY));
                RotateLinear(ref output, angle * p.Rotate * mix);
                if (p.ShearX != 0.0)
                {
                    // Tilt only the X axis.
                    double r = angle * p.ShearX * mix * MathUtil.Deg;
                    double a = output.A, b = output.B, cos = Math.Cos(r), sin = Math.Sin(r);
                    output.A = a * cos - b * sin;
                    output.B = a * sin + b * cos;
                }
                if (p.ScaleX != 0.0)
                {
                    double f = (MathUtil.Hypot(toX, toY) / len - 1.0) * p.ScaleX * mix + 1.0;
                    output.A *= f;
                    output.B *= f;
                }
            }
            desired.Clear();
            desired.Add(new KeyValuePair<int, Affine>(p.Bone, output));
            return true;
        }

        static void Integrate(ref double px, ref double py, ref double vx, ref double vy, double fx, double fy, double strength, double massInv, double step, double keep, double limit)
        {
            vx = (vx + (fx - strength * px) * massInv * step) * keep;
            vy = (vy + (fy - strength * py) * massInv * step) * keep;
            double speed = MathUtil.Hypot(vx, vy);
            if (speed > limit)
            {
                vx *= limit / speed;
                vy *= limit / speed;
            }
            px += vx * step;
            py += vy * step;
        }

        // ---- slider --------------------------------------------------------------------------------

        bool SolveSlider(SliderData s, int index)
        {
            var st = ConstraintState[index];
            double stateTime = st[0], stateMix = st[1];
            if (s.Animation < 0 || s.Animation >= sk.Animations.Count) return false;
            var anim = sk.Animations[s.Animation];
            if (stateMix <= 0.0) return false;
            double time = stateTime;
            if (s.Bone >= 0)
            {
                double value = s.Local ? LocalProperty(Applied[s.Bone], s.Property) : WorldProperty(W(s.Bone), s.Property);
                time = value * s.Scale + s.Offset;
            }
            double d = anim.Duration;
            if (d > 0.0) time = s.Looping ? ((time % d) + d) % d : MathUtil.Clamp(time, 0.0, d);
            // Apply onto the constrained (applied) transforms, then recompute world transforms.
            intoApplied = true;
            ApplyAnimation(anim, time, Num.Min(stateMix, 1.0), s.Additive);
            intoApplied = false;
            return true;
        }

        // ---- attachments ---------------------------------------------------------------------------

        /// <summary>
        /// Resolves the current attachment through the live skin and slot lists.
        /// Names and skin indices alone cannot invalidate a cached object when
        /// an attachment is replaced, removed or inserted under the same name.
        /// </summary>
        public Attachment SlotAttachment(int slot) => sk.Attachment(slot, Attachment[slot], Skin);

        /// <summary>Image an attachment shows in a slot: its image, or the current frame of its sequence.</summary>
        public int ImageOf(int slot, Attachment att)
        {
            var seq = att.Sequence;
            if (seq == null) return att.Image;
            long index = slot >= 0 && slot < Sequence.Length ? Sequence[slot] : -1;
            long i = index >= 0 ? index : seq.Setup;
            if (seq.Frames.Length == 0) return att.Image;
            i = Math.Max(0, Math.Min(i, seq.Frames.Length - 1));
            return seq.Frames[i];
        }

        /// <summary>World transform of a region or point attachment.</summary>
        public Affine AttachmentWorld(int slot, in Transform2 offset) => World[sk.Slots[slot].Bone].Mul(offset.ToAffine());

        /// <summary>
        /// World transform of a region or point attachment, reusing its cached local offset matrix.
        /// The bone world transform is always read from the current pose; only the attachment-local
        /// conversion is cached. OffsetMatrix checks the live offset bit for bit before reuse.
        /// </summary>
        /// <remarks>
        /// Keep this helper internal and distinctly named: adding a public Attachment overload to
        /// AttachmentWorld(int, in Transform2) changes overload resolution for existing calls such
        /// as AttachmentWorld(slot, default), which previously passed a zero-initialized Transform2.
        /// The renderer uses the cached path automatically; callers need no new API or invalidation.
        /// </remarks>
        internal Affine AttachmentWorldCached(int slot, Attachment att) => World[sk.Slots[slot].Bone].Mul(att.OffsetMatrix());

        /// <summary>World positions of a mesh-like attachment's vertices, flat [x, y, ...].</summary>
        public double[] WorldVertices(int slot, Attachment att)
        {
            var list = new List<double>();
            WorldVertices(slot, att, list);
            return list.ToArray();
        }

        static Vertices VerticesOf(Attachment att)
        {
            switch (att.Kind)
            {
                case AttachmentKind.Mesh:
                case AttachmentKind.BoundingBox:
                case AttachmentKind.Path:
                case AttachmentKind.Clipping:
                    return att.Vertices;
                default:
                    return null;
            }
        }

        public void WorldVertices(int slot, Attachment att, List<double> output)
        {
            output.Clear();
            int n = WorldVertices(slot, att, ref wvBuffer);
            for (int i = 0; i < n; i++) output.Add(wvBuffer[i]);
        }

        double[] wvBuffer = new double[64];

        /// <summary>World positions of a mesh-like attachment's vertices into buffer (grown as needed), flat [x, y, ...]. Returns the number of values written.</summary>
        public int WorldVertices(int slot, Attachment att, ref double[] buffer)
        {
            var source = sk.MeshSource(slot, att, Skin);
            if (source == null) return 0;
            int deformName = att.Kind == AttachmentKind.LinkedMesh && att.Deform ? att.Parent : att.Name;
            Deform.TryGetValue(DeformKey(slot, deformName), out var deform);
            var vertices = VerticesOf(source);
            if (vertices == null) return 0;
            int count = vertices.VertexCount * 2;
            if (buffer == null || buffer.Length < count) buffer = new double[Math.Max(count, (buffer?.Length ?? 0) * 2)];
            var o = buffer;
            var world = World;
            if (vertices.Weighted != null)
            {
                int k = 0, w = 0;
                bool hasDeform = deform != null;
                int dl = hasDeform ? deform.Length : 0;
                foreach (var v in vertices.Weighted)
                {
                    double x = 0.0, y = 0.0;
                    for (int q = 0; q < v.Length; q++)
                    {
                        ref var wt = ref v[q];
                        double bx = wt.X, by = wt.Y;
                        if (hasDeform)
                        {
                            if (k < dl) bx += deform[k];
                            if (k + 1 < dl) by += deform[k + 1];
                        }
                        k += 2;
                        if ((uint)wt.Bone >= (uint)world.Length) continue;
                        ref var m = ref world[wt.Bone];
                        x += (m.A * bx + m.C * by + m.Tx) * wt.W;
                        y += (m.B * bx + m.D * by + m.Ty) * wt.W;
                    }
                    o[w++] = x;
                    o[w++] = y;
                }
                return w;
            }
            var pv = vertices.Plain;
            ref var mm = ref world[sk.Slots[slot].Bone];
            int written = 0;
            for (int i = 0; i + 1 < pv.Length; i += 2)
            {
                double vx = pv[i] + D(deform, i), vy = pv[i + 1] + D(deform, i + 1);
                o[written++] = mm.A * vx + mm.C * vy + mm.Tx;
                o[written++] = mm.B * vx + mm.D * vy + mm.Ty;
            }
            return written;
        }

        static double D(double[] deform, int k) => deform != null && k < deform.Length ? deform[k] : 0.0;

        /// <summary>Visible regions and meshes in draw order, with world positions and tint (for tests and simple renderers; MeshBuilder makes textured, clipped geometry).</summary>
        public List<Quad> Quads()
        {
            var output = new List<Quad>();
            foreach (int i in DrawOrder)
            {
                var att = SlotAttachment(i);
                if (att == null) continue;
                var tint = Color[i];
                var color = new Color4(tint.R * att.Color.R, tint.G * att.Color.G, tint.B * att.Color.B, tint.A * att.Color.A);
                switch (att.Kind)
                {
                    case AttachmentKind.Region:
                    {
                        var m = AttachmentWorldCached(i, att);
                        double hw = att.Width * 0.5, hh = att.Height * 0.5;
                        var positions = new double[8];
                        m.Apply(-hw, hh, out positions[0], out positions[1]);
                        m.Apply(hw, hh, out positions[2], out positions[3]);
                        m.Apply(hw, -hh, out positions[4], out positions[5]);
                        m.Apply(-hw, -hh, out positions[6], out positions[7]);
                        output.Add(new Quad { Slot = i, Image = ImageOf(i, att), Positions = positions, Color = color });
                        break;
                    }
                    case AttachmentKind.Mesh:
                    case AttachmentKind.LinkedMesh:
                    {
                        var source = sk.MeshSource(i, att, Skin);
                        if (source == null) continue;
                        int image = ImageOf(i, att.Kind == AttachmentKind.LinkedMesh ? att : source);
                        output.Add(new Quad { Slot = i, Image = image, Positions = WorldVertices(i, att), Color = color });
                        break;
                    }
                }
            }
            return output;
        }

        // ---- sampling ------------------------------------------------------------------------------

        /// <summary>First index whose key time is after time (keys sorted by time).</summary>
        static int PartitionPoint(List<Key> keys, double time)
        {
            int lo = 0, hi = keys.Count;
            while (lo < hi)
            {
                int mid = (lo + hi) >> 1;
                if (keys[mid].Time <= time) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        }

        static int PartitionDrawOrder(List<DrawOrderKey> keys, double time)
        {
            int lo = 0, hi = keys.Count;
            while (lo < hi)
            {
                int mid = (lo + hi) >> 1;
                if (keys[mid].Time <= time) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        }

        static int PartitionIk(List<IkKey> keys, double time)
        {
            int lo = 0, hi = keys.Count;
            while (lo < hi)
            {
                int mid = (lo + hi) >> 1;
                if (keys[mid].Time <= time) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        }

        static int PartitionDeform(List<DeformKey> keys, double time)
        {
            int lo = 0, hi = keys.Count;
            while (lo < hi)
            {
                int mid = (lo + hi) >> 1;
                if (keys[mid].Time <= time) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        }

        static double Comp(Key k, int c) => c < k.Values.Length ? k.Values[c] : double.NaN;

        /// <summary>Samples component c of numeric keys at time (keys must not be empty).</summary>
        /// <summary>
        /// Adds a bone timeline's change from the setup pose (times alpha) to local transform <paramref name="l"/>:
        /// offsets for rotation, translation and shear, a factor for scale (as Spine's additive blend).
        /// </summary>
        static void AddBoneKeys(List<Key>[] c, Transform2 setup, ref Transform2 l, double time, double alpha)
        {
            if (c[Channel.Rotate].Count > 0) l.Rotation += SampleComponent(c[Channel.Rotate], time, 0, 0.0) * alpha;
            if (c[Channel.Translate].Count > 0)
            {
                SamplePair(c[Channel.Translate], time, 0.0, out double tx, out double ty);
                l.X += tx * alpha;
                l.Y += ty * alpha;
            }
            if (c[Channel.TranslateX].Count > 0) l.X += SampleComponent(c[Channel.TranslateX], time, 0, 0.0) * alpha;
            if (c[Channel.TranslateY].Count > 0) l.Y += SampleComponent(c[Channel.TranslateY], time, 0, 0.0) * alpha;
            if (c[Channel.Scale].Count > 0)
            {
                SamplePair(c[Channel.Scale], time, 1.0, out double sx, out double sy);
                l.ScaleX += setup.ScaleX * (sx - 1.0) * alpha;
                l.ScaleY += setup.ScaleY * (sy - 1.0) * alpha;
            }
            if (c[Channel.ScaleX].Count > 0) l.ScaleX += setup.ScaleX * (SampleComponent(c[Channel.ScaleX], time, 0, 1.0) - 1.0) * alpha;
            if (c[Channel.ScaleY].Count > 0) l.ScaleY += setup.ScaleY * (SampleComponent(c[Channel.ScaleY], time, 0, 1.0) - 1.0) * alpha;
            if (c[Channel.Shear].Count > 0)
            {
                SamplePair(c[Channel.Shear], time, 0.0, out double hx, out double hy);
                l.ShearX += hx * alpha;
                l.ShearY += hy * alpha;
            }
            if (c[Channel.ShearX].Count > 0) l.ShearX += SampleComponent(c[Channel.ShearX], time, 0, 0.0) * alpha;
            if (c[Channel.ShearY].Count > 0) l.ShearY += SampleComponent(c[Channel.ShearY], time, 0, 0.0) * alpha;
        }

        /// <summary>Component c of numeric keys at time; before the first key, rest (the setup pose's
        /// value: 0 for offsets, 1 for scale factors), as in Spine.</summary>
        static double SampleComponent(List<Key> keys, double time, int c, double rest)
        {
            if (time < keys[0].Time) return rest;
            int next = PartitionPoint(keys, time);
            if (next >= keys.Count) return Comp(keys[keys.Count - 1], c);
            Key a = keys[next - 1], b = keys[next];
            double span = b.Time - a.Time;
            double va = Comp(a, c);
            return va + (Comp(b, c) - va) * a.Curve.Ease(span > 0.0 ? (time - a.Time) / span : 1.0, c);
        }

        /// <summary>
        /// Components 0 and 1 of numeric keys at time, as two SampleComponent calls would give them, with
        /// one search for the keys around time and, when both components share one curve (every kind but
        /// Beziers), one evaluation of the curve.
        /// </summary>
        static void SamplePair(List<Key> keys, double time, double rest, out double v0, out double v1)
        {
            if (time < keys[0].Time)
            {
                v0 = v1 = rest;
                return;
            }
            int next = PartitionPoint(keys, time);
            if (next >= keys.Count)
            {
                var last = keys[keys.Count - 1];
                v0 = Comp(last, 0);
                v1 = Comp(last, 1);
                return;
            }
            Key a = keys[next - 1], b = keys[next];
            double span = b.Time - a.Time;
            double t = span > 0.0 ? (time - a.Time) / span : 1.0;
            double e0 = a.Curve.Ease(t, 0);
            double e1 = a.Curve.Kind == CurveKind.Beziers ? a.Curve.Ease(t, 1) : e0;
            double a0 = Comp(a, 0), a1 = Comp(a, 1);
            v0 = a0 + (Comp(b, 0) - a0) * e0;
            v1 = a1 + (Comp(b, 1) - a1) * e1;
        }

        /// <summary>Work array of the slot color timelines (see SampleInto), grown as needed.</summary>
        double[] sampled = new double[8];

        /// <summary>
        /// Samples only alpha for an alpha-only slot timeline, without copying a key into
        /// the shared sampling array. Before the first key use setup alpha; an empty
        /// final key preserves the current alpha. Multi-component segments retain the
        /// general sampler so extra values and malformed curves are evaluated as before.
        /// </summary>
        double SampleAlphaOnly(List<Key> keys, double time, int slot, double current)
        {
            if (time < keys[0].Time) return sk.Slots[slot].Color.A;
            int next = PartitionPoint(keys, time);
            if (next >= keys.Count)
            {
                var last = keys[keys.Count - 1].Values;
                return last.Length > 0 ? last[0] : current;
            }
            Key a = keys[next - 1], b = keys[next];
            var av = a.Values;
            if (av.Length != 1)
            {
                int count = SampleInto(keys, time, ref sampled);
                return count > 0 ? sampled[0] : current;
            }
            double span = b.Time - a.Time;
            double t = span > 0.0 ? (time - a.Time) / span : 1.0;
            var bv = b.Values;
            // Keep the original expression and curve evaluation, including NaNs
            // for missing values and the original treatment of degenerate spans.
            return MathUtil.Lerp(av[0], bv.Length > 0 ? bv[0] : double.NaN, a.Curve.Ease(t, 0));
        }

        /// <summary>
        /// Samples every component of numeric keys into output[0 .. count) and returns count; -1 when
        /// there are no keys or time is before the first key (where the setup pose shows, see
        /// BeforeFirst). output is replaced by a larger array when it is too short.
        /// </summary>
        /// <remarks>
        /// After the last key, the last key's values; between two keys, each component interpolated
        /// along the first key's curve (a missing component in the second key gives NaN). Ease depends
        /// on the component only for Beziers curves, so for the others it is evaluated once: it is a
        /// pure function, the value is the same.
        /// </remarks>
        static int SampleInto(List<Key> keys, double time, ref double[] output)
        {
            if (keys.Count == 0 || time < keys[0].Time) return -1;
            int next = PartitionPoint(keys, time);
            if (next >= keys.Count)
            {
                var last = keys[keys.Count - 1].Values;
                if (output.Length < last.Length) output = new double[Math.Max(last.Length, 2 * output.Length)];
                Array.Copy(last, output, last.Length);
                return last.Length;
            }
            Key a = keys[next - 1], b = keys[next];
            double span = b.Time - a.Time;
            double t = span > 0.0 ? (time - a.Time) / span : 1.0;
            var av = a.Values;
            var bv = b.Values;
            int n = av.Length;
            if (output.Length < n) output = new double[Math.Max(n, 2 * output.Length)];
            var curve = a.Curve;
            if (curve.Kind == CurveKind.Beziers)
                for (int i = 0; i < n; i++)
                    output[i] = MathUtil.Lerp(av[i], i < bv.Length ? bv[i] : double.NaN, curve.Ease(t, i));
            else if (n > 0)
            {
                double e = curve.Ease(t, 0);
                for (int i = 0; i < n; i++)
                    output[i] = MathUtil.Lerp(av[i], i < bv.Length ? bv[i] : double.NaN, e);
            }
            return n;
        }

        /// <summary>Copies the first count (at most 4) sampled values into R, G, B, A.</summary>
        static void CopyColor(double[] v, int count, ref Color4 color)
        {
            if (count > 0) color.R = v[0];
            if (count > 1) color.G = v[1];
            if (count > 2) color.B = v[2];
            if (count > 3) color.A = v[3];
        }

        /// <summary>Discrete keys (names, modes): the value of the last key at or before time, or setup
        /// before the first key.</summary>
        static T SampleDiscrete<T>(List<KeyValuePair<double, T>> keys, double time, T setup)
        {
            int lo = 0, hi = keys.Count;
            while (lo < hi)
            {
                int mid = (lo + hi) >> 1;
                if (keys[mid].Key <= time) lo = mid + 1;
                else hi = mid;
            }
            return lo == 0 ? setup : keys[lo - 1].Value;
        }

        /// <summary>Whether time is before the first of keys (false when there are none).</summary>
        static bool BeforeFirst(List<Key> keys, double time) => keys.Count > 0 && time < keys[0].Time;

        readonly Dictionary<int, Stack<double[]>> pool = new Dictionary<int, Stack<double[]>>();
        double[] deformTo = new double[0];

        double[] Rent(int n)
        {
            if (pool.TryGetValue(n, out var s) && s.Count > 0) return s.Pop();
            return new double[n];
        }

        void Release(double[] a)
        {
            if (!pool.TryGetValue(a.Length, out var s)) pool[a.Length] = s = new Stack<double[]>();
            if (s.Count < 64) s.Push(a);
        }

        /// <summary>Deform deltas at time: each key's sparse values expanded, interpolated along its curve.</summary>
        void SampleDeform(List<DeformKey> keys, double time, int n, double[] from)
        {
            int i = PartitionDeform(keys, time) - 1;
            if (i < 0)
            {
                Array.Clear(from, 0, n); // before the first key: the setup mesh
                return;
            }
            var a = keys[i];
            Expand(a, n, from);
            if (i + 1 >= keys.Count) return;
            var b = keys[i + 1];
            if (time <= a.Time || a.Curve.Kind == CurveKind.Stepped) return;
            if (deformTo.Length < n) deformTo = new double[n];
            Expand(b, n, deformTo);
            double e = a.Curve.Ease((time - a.Time) / (b.Time - a.Time), 0);
            for (int j = 0; j < n; j++) from[j] += (deformTo[j] - from[j]) * e;
        }

        static void Expand(DeformKey k, int n, double[] d)
        {
            Array.Clear(d, 0, n);
            for (int j = 0; j < k.Vertices.Length; j++)
                if (k.Offset + j < n) d[k.Offset + j] = k.Vertices[j];
        }

        /// <summary>Frame for sequence keys at time; false before the first key.</summary>
        static bool SequenceIndexAt(List<SequenceKey> keys, double time, long count, out long result)
        {
            result = 0;
            int k = -1;
            double delay = 0.0;
            for (int i = 0; i < keys.Count; i++)
            {
                if (keys[i].Time > time) break;
                k = i;
                if (keys[i].Delay.HasValue) delay = keys[i].Delay.Value;
            }
            if (k < 0) return false;
            var key = keys[k];
            long index = key.Index;
            if (key.Mode == SequenceMode.Hold || count <= 1)
            {
                result = Math.Min(Math.Max(index, 0), count - 1);
                return true;
            }
            long steps = delay > 0.0 ? Num.ToLong(Math.Floor((time - key.Time) / delay + 1e-6)) : 0;
            SequenceMode mode = key.Mode;
            bool reverse = mode == SequenceMode.OnceReverse || mode == SequenceMode.LoopReverse || mode == SequenceMode.PingPongReverse;
            SequenceMode baseMode = mode == SequenceMode.OnceReverse ? SequenceMode.Once : mode == SequenceMode.LoopReverse ? SequenceMode.Loop : mode == SequenceMode.PingPongReverse ? SequenceMode.PingPong : mode;
            long f = index + steps;
            switch (baseMode)
            {
                case SequenceMode.Once:
                    f = Math.Min(f, count - 1);
                    break;
                case SequenceMode.Loop:
                    f %= count;
                    break;
                case SequenceMode.PingPong:
                {
                    long period = 2 * (count - 1);
                    f %= period;
                    if (f >= count) f = period - f;
                    break;
                }
            }
            result = reverse ? count - 1 - f : f;
            return true;
        }

        readonly DrawOrderWork drawOrderWork = new DrawOrderWork();

        /// <summary>Slot order for a draw order key: offsets move slots relative to their setup index.</summary>
        public static void ApplyDrawOrder(int count, List<KeyValuePair<int, long>> offsets, int[] output) => new DrawOrderWork().Apply(count, offsets, output);

        /// <summary>Reusable buffers for draw order keys.</summary>
        sealed class DrawOrderWork
        {
            int[] order = new int[0];
            readonly List<int> unchanged = new List<int>();
            readonly List<KeyValuePair<int, long>> sorted = new List<KeyValuePair<int, long>>();

            public void Apply(int count, List<KeyValuePair<int, long>> offsets, int[] output)
            {
            if (offsets == null || offsets.Count == 0)
            {
                for (int i = 0; i < count; i++) output[i] = i;
                return;
            }
            if (order.Length < count) order = new int[count];
            for (int i = 0; i < count; i++) order[i] = -1;
            unchanged.Clear();
            int original = 0;
            // Stable insertion sort by slot (keys hold a handful of moves).
            sorted.Clear();
            foreach (var o in offsets)
            {
                int at = sorted.Count;
                while (at > 0 && sorted[at - 1].Key > o.Key) at--;
                sorted.Insert(at, o);
            }
            foreach (var o in sorted)
            {
                int slot = o.Key;
                if (slot < 0 || slot >= count) continue;
                while (original < slot) unchanged.Add(original++);
                long at = original + o.Value;
                if (at >= 0 && at < count && order[at] == -1) order[at] = original;
                else unchanged.Add(original);
                original++;
            }
            while (original < count) unchanged.Add(original++);
            for (int i = count - 1; i >= 0; i--)
            {
                if (order[i] != -1) continue;
                if (unchanged.Count > 0)
                {
                    order[i] = unchanged[unchanged.Count - 1];
                    unchanged.RemoveAt(unchanged.Count - 1);
                }
            }
            for (int i = 0; i < count; i++) output[i] = Math.Max(order[i], 0);
            }
        }

        /// <summary>Child world transform for an inherit mode. Translation always goes through the full parent; the linear part through the part of the parent the mode keeps.</summary>
        public static Affine InheritWorld(in Affine parent, in Affine local, Inherit mode)
        {
            if (mode == Rigby2D.Inherit.Normal) return parent.Mul(local);
            double tx = parent.A * local.Tx + parent.C * local.Ty + parent.Tx;
            double ty = parent.B * local.Tx + parent.D * local.Ty + parent.Ty;
            double sx = MathUtil.Hypot(parent.A, parent.B);
            double det = parent.Determinant;
            double pa, pb, pc, pd;
            switch (mode)
            {
                case Rigby2D.Inherit.OnlyTranslation:
                    pa = 1;
                    pb = 0;
                    pc = 0;
                    pd = 1;
                    break;
                case Rigby2D.Inherit.NoRotationOrReflection:
                    pa = sx;
                    pb = 0;
                    pc = 0;
                    pd = sx > 1e-12 ? Math.Abs(det) / sx : 0.0;
                    break;
                default:
                {
                    double ux = sx > 1e-12 ? parent.A / sx : 1.0;
                    double uy = sx > 1e-12 ? parent.B / sx : 0.0;
                    double flip = mode == Rigby2D.Inherit.NoScale && det < 0.0 ? -1.0 : 1.0;
                    pa = ux;
                    pb = uy;
                    pc = -uy * flip;
                    pd = ux * flip;
                    break;
                }
            }
            return new Affine(pa * local.A + pc * local.B, pb * local.A + pd * local.B, pa * local.C + pc * local.D, pb * local.C + pd * local.D, tx, ty);
        }

        /// <summary>The local transform that gives world transform world under parent and inherit mode (hasParent false: no parent).</summary>
        public static Transform2 LocalFromWorld(in Affine parent, bool hasParent, in Affine world, Inherit mode)
        {
            if (!hasParent) return world.Decompose();
            parent.Inverse().Apply(world.Tx, world.Ty, out double x, out double y);
            var keep = InheritWorld(parent, Affine.Identity, mode);
            // Only the inverse's linear coefficients contribute to the output.
            // Match Affine.Inverse's singular fallback exactly; in particular
            // do not replace the identity product with a copy of world, since
            // zero products can affect signed zero, infinities and NaNs.
            double det = keep.Determinant;
            double a, b, c, d;
            if (Math.Abs(det) < 1e-12)
            {
                a = d = 1.0;
                b = c = 0.0;
            }
            else
            {
                double inv = 1.0 / det;
                a = keep.D * inv;
                b = -keep.B * inv;
                c = -keep.C * inv;
                d = keep.A * inv;
            }
            // These are exactly the four expressions in Affine.Mul. Translation
            // is supplied by the unchanged first inverse/Apply operation above.
            return new Affine(a * world.A + c * world.B,
                              b * world.A + d * world.B,
                              a * world.C + c * world.D,
                              b * world.C + d * world.D, x, y).Decompose();
        }

        /// <summary>Rotates the linear part of m by deg degrees.</summary>
        static void RotateLinear(ref Affine m, double deg)
        {
            if (deg == 0.0 || double.IsNaN(deg)) return;
            double cos = Math.Cos(deg * MathUtil.Deg), sin = Math.Sin(deg * MathUtil.Deg);
            double a = m.A, b = m.B, c = m.C, d = m.D;
            m.A = cos * a - sin * b;
            m.B = sin * a + cos * b;
            m.C = cos * c - sin * d;
            m.D = sin * c + cos * d;
        }

        static double LocalProperty(in Transform2 t, Property p)
        {
            switch (p)
            {
                case Property.X: return t.X;
                case Property.Y: return t.Y;
                case Property.ScaleX: return t.ScaleX;
                case Property.ScaleY: return t.ScaleY;
                case Property.ShearY: return t.ShearY;
                default: return t.Rotation;
            }
        }

        static double WorldProperty(in Affine m, Property p)
        {
            switch (p)
            {
                case Property.X: return m.Tx;
                case Property.Y: return m.Ty;
                case Property.ScaleX: return MathUtil.Hypot(m.A, m.B);
                case Property.ScaleY: return MathUtil.Hypot(m.C, m.D);
                case Property.ShearY: return MathUtil.WrapDegrees(MathUtil.AngleOf(m.C, m.D) - MathUtil.AngleOf(m.A, m.B) - 90.0);
                default: return MathUtil.AngleOf(m.A, m.B);
            }
        }

        // ---- paths ----------------------------------------------------------------------------------

        /// <summary>A path from world vertices laid out as [in-handle, point, out-handle] per path point.</summary>
        sealed class PathCurve
        {
            const int Segments = 16;
            double[] curves = new double[0]; // 8 per curve
            double[] tables = new double[0]; // Segments + 1 per curve
            double[] ends = new double[0];
            int curveCount;
            public double Length;
            bool closed, constant;

            public bool Build(List<double> v, bool isClosed, bool constantSpeed, double[] lengths)
            {
                int pointCount = v.Count / 6;
                if (pointCount < 2 && !(isClosed && pointCount >= 1)) return false;
                closed = isClosed;
                curveCount = isClosed ? pointCount : pointCount - 1;
                if (curves.Length < curveCount * 8) curves = new double[curveCount * 8];
                if (tables.Length < curveCount * (Segments + 1)) tables = new double[curveCount * (Segments + 1)];
                if (ends.Length < curveCount) ends = new double[curveCount];
                for (int i = 0; i < curveCount; i++)
                {
                    int o = 6 * i;
                    int next = isClosed && i == pointCount - 1 ? 0 : o + 6;
                    int c = 8 * i;
                    curves[c] = v[o + 2];
                    curves[c + 1] = v[o + 3];
                    curves[c + 2] = v[o + 4];
                    curves[c + 3] = v[o + 5];
                    curves[c + 4] = v[next];
                    curves[c + 5] = v[next + 1];
                    curves[c + 6] = v[next + 2];
                    curves[c + 7] = v[next + 3];
                    int t = (Segments + 1) * i;
                    tables[t] = 0.0;
                    double px = curves[c], py = curves[c + 1];
                    for (int s = 1; s <= Segments; s++)
                    {
                        double u = s / (double)Segments;
                        double x = RawCurves.Cubic4(curves[c], curves[c + 2], curves[c + 4], curves[c + 6], u);
                        double y = RawCurves.Cubic4(curves[c + 1], curves[c + 3], curves[c + 5], curves[c + 7], u);
                        tables[t + s] = tables[t + s - 1] + MathUtil.Hypot(x - px, y - py);
                        px = x;
                        py = y;
                    }
                }
                constant = constantSpeed || lengths == null || lengths.Length == 0;
                if (constant)
                {
                    double sum = 0.0;
                    for (int i = 0; i < curveCount; i++)
                    {
                        sum += tables[(Segments + 1) * i + Segments];
                        ends[i] = sum;
                    }
                }
                else
                {
                    for (int i = 0; i < curveCount; i++) ends[i] = i < lengths.Length ? lengths[i] : i > 0 ? ends[i - 1] : 0.0;
                }
                Length = curveCount > 0 ? ends[curveCount - 1] : 0.0;
                return !(Length < Epsilon);
            }

            void Evaluate(int i, double u, out double x, out double y, out double angle)
            {
                int c = 8 * i;
                x = RawCurves.Cubic4(curves[c], curves[c + 2], curves[c + 4], curves[c + 6], u);
                y = RawCurves.Cubic4(curves[c + 1], curves[c + 3], curves[c + 5], curves[c + 7], u);
                double dx = Deriv(curves[c], curves[c + 2], curves[c + 4], curves[c + 6], u);
                double dy = Deriv(curves[c + 1], curves[c + 3], curves[c + 5], curves[c + 7], u);
                if (MathUtil.Hypot(dx, dy) < Epsilon)
                {
                    dx = curves[c + 6] - curves[c];
                    dy = curves[c + 7] - curves[c + 1];
                }
                angle = MathUtil.AngleOf(dx, dy);
            }

            static double Deriv(double p0, double p1, double p2, double p3, double u) =>
                3.0 * (1.0 - u) * (1.0 - u) * (p1 - p0) + 6.0 * (1.0 - u) * u * (p2 - p1) + 3.0 * u * u * (p3 - p2);

            /// <summary>Point and tangent (degrees) at a distance along the path.</summary>
            public void At(double dist, out double x, out double y, out double angle)
            {
                if (closed)
                {
                    dist %= Length;
                    if (dist < 0.0) dist += Length;
                }
                else if (dist < 0.0)
                {
                    double ang = MathUtil.AngleOf(curves[2] - curves[0], curves[3] - curves[1]);
                    x = curves[0] + Math.Cos(ang * MathUtil.Deg) * dist;
                    y = curves[1] + Math.Sin(ang * MathUtil.Deg) * dist;
                    angle = ang;
                    return;
                }
                else if (dist > Length)
                {
                    int c = 8 * (curveCount - 1);
                    double ang = MathUtil.AngleOf(curves[c + 6] - curves[c + 4], curves[c + 7] - curves[c + 5]);
                    double over = dist - Length;
                    x = curves[c + 6] + Math.Cos(ang * MathUtil.Deg) * over;
                    y = curves[c + 7] + Math.Sin(ang * MathUtil.Deg) * over;
                    angle = ang;
                    return;
                }
                int i = 0;
                while (i < curveCount - 1 && dist > ends[i]) i++;
                double start = i > 0 ? ends[i - 1] : 0.0;
                double span = ends[i] - start;
                double f = span > Epsilon ? (dist - start) / span : 0.0;
                if (!constant)
                {
                    Evaluate(i, f, out x, out y, out angle);
                    return;
                }
                // Constant speed: invert the arc length table.
                int t = (Segments + 1) * i;
                double target = f * tables[t + Segments];
                int s = 1;
                while (s < Segments && tables[t + s] < target) s++;
                double seg = tables[t + s] - tables[t + s - 1];
                double u = (s - 1.0 + (seg > Epsilon ? (target - tables[t + s - 1]) / seg : 0.0)) / Segments;
                Evaluate(i, u, out x, out y, out angle);
            }
        }
    }
}
