// SPDX-License-Identifier: MIT OR Apache-2.0
// An optional shared snapshot of the setup values written by SkeletonPose.Reset.
// This does not freeze SkeletonData or change the animation sampling contract.
using System;

namespace Rigby2D
{
    /// <summary>
    /// Prepared setup values for an asset whose setup data remains unchanged during playback.
    /// Create once, then explicitly attach to independent poses with SetCompiledSetup.
    /// </summary>
    /// <remarks>
    /// Capture only valid data, between pose operations. This is a reset snapshot,
    /// not a frozen skeleton: animation sampling, hierarchy and constraints still
    /// read the live data. Detach and recapture before using edited setup values.
    /// Pose arrays, physics history, skin and placement are not shared.
    /// </remarks>
    public sealed class CompiledSetupPose
    {
        internal readonly SkeletonData Data;
        internal readonly Transform2[] Local;
        internal readonly Inherit[] Inherit;
        internal readonly int[] Attachment, DrawOrder;
        internal readonly Color4[] Color, Dark;
        internal readonly bool[] HasDark;
        internal readonly long[] Sequence;
        internal readonly IkState[] Ik;
        internal readonly double[][] Constraints;

        public CompiledSetupPose(SkeletonData data)
        {
            Data = data ?? throw new ArgumentNullException(nameof(data));
            int nb = data.Bones.Count, ns = data.Slots.Count;
            Local = new Transform2[nb]; Inherit = new Inherit[nb];
            for (int i = 0; i < nb; i++)
            {
                var b = data.Bones[i];
                Local[i] = b.Setup; Inherit[i] = b.Inherit;
            }
            Attachment = new int[ns]; DrawOrder = new int[ns];
            Color = new Color4[ns]; Dark = new Color4[ns];
            HasDark = new bool[ns]; Sequence = new long[ns];
            for (int i = 0; i < ns; i++)
            {
                var s = data.Slots[i];
                Attachment[i] = s.Attachment; Color[i] = s.Color;
                Dark[i] = s.Dark; HasDark[i] = s.HasDark;
                DrawOrder[i] = i; Sequence[i] = -1;
            }
            Ik = new IkState[data.Ik.Count];
            for (int i = 0; i < Ik.Length; i++)
            {
                var c = data.Ik[i];
                Ik[i] = new IkState { Mix = c.Mix, Softness = c.Softness,
                    BendPositive = c.BendPositive, Compress = c.Compress, Stretch = c.Stretch };
            }
            Constraints = new double[data.Constraints.Count][];
            for (int i = 0; i < Constraints.Length; i++)
            {
                var c = data.Constraints[i];
                switch (c.Kind)
                {
                    case ConstraintKind.Transform: Constraints[i] = (double[])c.Transform.Mix.Clone(); break;
                    case ConstraintKind.Path:
                        var s = c.Path.Setup;
                        Constraints[i] = new[] { s.Position, s.Spacing, s.MixRotate, s.MixX, s.MixY }; break;
                    case ConstraintKind.Physics: Constraints[i] = (double[])c.Physics.Setup.Clone(); break;
                    default: Constraints[i] = (double[])c.Slider.Setup.Clone(); break;
                }
            }
        }

        internal bool MatchesShape() => Data.Bones.Count == Local.Length &&
            Data.Slots.Count == Color.Length && Data.Ik.Count == Ik.Length &&
            Data.Constraints.Count == Constraints.Length;
    }

    public sealed partial class SkeletonPose
    {
        CompiledSetupPose compiledSetup;

        /// <summary>Explicitly attached reset snapshot, or null for live setup.</summary>
        public CompiledSetupPose CompiledSetup => compiledSetup;

        /// <summary>
        /// Attach a setup snapshot independently of CompiledBoneAnimations.
        /// Pass null to restore live reset. Does not reset or otherwise change
        /// current pose state. Source setup values must stay stable while attached.
        /// </summary>
        public void SetCompiledSetup(CompiledSetupPose plan)
        {
            if (plan != null && (!ReferenceEquals(plan.Data, sk) || !plan.MatchesShape()))
                throw new ArgumentException("Compiled setup belongs to different or resized skeleton data.", nameof(plan));
            compiledSetup = plan;
        }

        // Copy whole value arrays rather than chasing each BoneData/SlotData
        // object. Preserve the deformation pool and constraint reset ordering.
        // Never skip reset of an externally edited public pose field.
        bool TryResetCompiled()
        {
            var p = compiledSetup;
            if (p == null || !p.MatchesShape()) return false;
            Array.Copy(p.Local, Local, p.Local.Length);
            Array.Copy(p.Inherit, Inherit, p.Inherit.Length);
            Array.Copy(p.Attachment, Attachment, p.Attachment.Length);
            Array.Copy(p.Color, Color, p.Color.Length);
            Array.Copy(p.Dark, Dark, p.Dark.Length);
            Array.Copy(p.HasDark, HasDark, p.HasDark.Length);
            Array.Copy(p.DrawOrder, DrawOrder, p.DrawOrder.Length);
            Array.Copy(p.Sequence, Sequence, p.Sequence.Length);
            if (Deform.Count != 0)
            {
                foreach (var d in Deform.Values) Release(d);
                Deform.Clear();
            }
            Array.Copy(p.Ik, Ik, p.Ik.Length);
            for (int i = 0; i < p.Constraints.Length; i++)
                CopyInto(p.Constraints[i], ConstraintState[i]);
            return true;
        }
    }
}
