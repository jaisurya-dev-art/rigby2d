// SPDX-License-Identifier: MIT OR Apache-2.0
// The explicitly enabled bone evaluator lives apart from the mutable pose
// implementation. Both paths use the same non-bone timeline and constraint code.

using System;

namespace Rigby2D
{
    public sealed partial class SkeletonPose
    {
        // Optional state belongs to this pose, never to the shared plan. Normal
        // poses allocate neither cursors nor windows and retain one null field.
        CompiledState compiled;

        sealed class CompiledState
        {
            internal readonly CompiledBoneAnimations Plan;
            internal readonly int[] Hints;
            internal readonly CompiledBoneAnimations.Window[] Windows;
            internal readonly CompiledBezierCache Bezier;
            internal SkeletonAnimation LastAnimation;
            internal CompiledBoneAnimations.AnimationPlan LastPlan;

            internal CompiledState(CompiledBoneAnimations plan)
            {
                Plan = plan;
                Hints = (int[])plan.InitialHints.Clone();
                Windows = new CompiledBoneAnimations.Window[plan.MaxSharedGrids];
                if (plan.MaxBezierGroups > 0) Bezier = new CompiledBezierCache(plan.MaxBezierGroups);
            }
        }

        /// <summary>The explicitly attached bone plan, or null for live mutable evaluation.</summary>
        public CompiledBoneAnimations CompiledBones => compiled?.Plan;

        /// <summary>
        /// Attach a shared snapshot of bone timelines to this pose. Pass null to
        /// return to the ordinary mutable evaluator. Setup transforms, duration,
        /// non-bone timelines and constraints still read the current skeleton data.
        /// </summary>
        /// <remarks>
        /// Attach, detach or replace only between pose operations. Replacing a plan
        /// resets this pose's search cursors; independent poses can share the same
        /// immutable plan without sharing evaluation state. Recompile explicitly
        /// after editing captured keys. A plan for a different SkeletonData object
        /// is rejected before changing the current plan.
        /// </remarks>
        public void SetCompiledBones(CompiledBoneAnimations plan)
        {
            if (plan != null && !ReferenceEquals(plan.Data, sk))
                throw new ArgumentException("Compiled bones belong to different skeleton data.", nameof(plan));
            if (ReferenceEquals(plan, compiled?.Plan)) return;
            // Allocate everything before publishing the replacement to this pose.
            compiled = plan == null ? null : new CompiledState(plan);
        }

        bool TryApplyCompiledBones(CompiledState state, SkeletonAnimation animation, double time, double alpha, bool add, bool hold)
        {
            if (!ReferenceEquals(animation, state.LastAnimation))
            {
                state.LastAnimation = animation;
                state.Plan.Plans.TryGetValue(animation, out state.LastPlan);
            }
            var plan = state.LastPlan;
            if (plan == null) return false;
            var target = intoApplied ? Applied : Local;
            var hints = state.Hints;
            var windows = state.Windows;
            // Every application has its own sample time, including outgoing
            // tracks and additive slider constraints. Never reuse a previous
            // application's window; each pose owns this scratch array.
            plan.PrepareWindows(time, hints, windows);
            if (plan.BezierGroups > 0) state.Bezier.Begin();
            foreach (var bone in plan.Bones)
            {
                int i = bone.Bone;
                if (i < 0 || i >= sk.Bones.Count) continue;
                var setup = sk.Bones[i].Setup;
                var original = target[i];
                var l = original;
                // The sparse operation stream is in original channel order.
                // Pair channels may be followed by individual overrides;
                // do not coalesce them or skip earlier additive contributions.
                if (add)
                {
                    foreach (var op in bone.Operations)
                    {
                        double a, b;
                        if (op.BezierGroups != null) op.SampleBezier(time, ref hints[op.HintIndex], windows, state.Bezier, out a, out b);
                        else op.Sample(time, ref hints[op.HintIndex], windows, out a, out b);
                        switch (op.Kind)
                        {
                            case Channel.Rotate: l.Rotation += a * alpha; break;
                            case Channel.Translate: l.X += a * alpha; l.Y += b * alpha; break;
                            case Channel.TranslateX: l.X += a * alpha; break;
                            case Channel.TranslateY: l.Y += a * alpha; break;
                            case Channel.Scale:
                                l.ScaleX += setup.ScaleX * (a - 1.0) * alpha;
                                l.ScaleY += setup.ScaleY * (b - 1.0) * alpha; break;
                            case Channel.ScaleX: l.ScaleX += setup.ScaleX * (a - 1.0) * alpha; break;
                            case Channel.ScaleY: l.ScaleY += setup.ScaleY * (a - 1.0) * alpha; break;
                            case Channel.Shear: l.ShearX += a * alpha; l.ShearY += b * alpha; break;
                            case Channel.ShearX: l.ShearX += a * alpha; break;
                            case Channel.ShearY: l.ShearY += a * alpha; break;
                        }
                    }
                    target[i] = l;
                    if (hold && bone.InheritKeys.Length > 0)
                        Inherit[i] = bone.SampleInherit(time, sk.Bones[i].Inherit);
                    continue;
                }
                foreach (var op in bone.Operations)
                {
                    double a, b;
                        if (op.BezierGroups != null) op.SampleBezier(time, ref hints[op.HintIndex], windows, state.Bezier, out a, out b);
                        else op.Sample(time, ref hints[op.HintIndex], windows, out a, out b);
                    switch (op.Kind)
                    {
                        case Channel.Rotate: l.Rotation = setup.Rotation + a; break;
                        case Channel.Translate: l.X = setup.X + a; l.Y = setup.Y + b; break;
                        case Channel.TranslateX: l.X = setup.X + a; break;
                        case Channel.TranslateY: l.Y = setup.Y + a; break;
                        case Channel.Scale: l.ScaleX = setup.ScaleX * a; l.ScaleY = setup.ScaleY * b; break;
                        case Channel.ScaleX: l.ScaleX = setup.ScaleX * a; break;
                        case Channel.ScaleY: l.ScaleY = setup.ScaleY * a; break;
                        case Channel.Shear: l.ShearX = setup.ShearX + a; l.ShearY = setup.ShearY + b; break;
                        case Channel.ShearX: l.ShearX = setup.ShearX + a; break;
                        case Channel.ShearY: l.ShearY = setup.ShearY + a; break;
                    }
                }
                if (hold && bone.InheritKeys.Length > 0)
                    Inherit[i] = bone.SampleInherit(time, sk.Bones[i].Inherit);
                if (alpha >= 1.0) target[i] = l;
                else
                {
                    // Preserve the original seven Lerp calls, even for
                    // channels that did not have keys.
                    original.X = MathUtil.Lerp(original.X, l.X, alpha);
                    original.Y = MathUtil.Lerp(original.Y, l.Y, alpha);
                    original.Rotation = MathUtil.Lerp(original.Rotation, l.Rotation, alpha);
                    original.ScaleX = MathUtil.Lerp(original.ScaleX, l.ScaleX, alpha);
                    original.ScaleY = MathUtil.Lerp(original.ScaleY, l.ScaleY, alpha);
                    original.ShearX = MathUtil.Lerp(original.ShearX, l.ShearX, alpha);
                    original.ShearY = MathUtil.Lerp(original.ShearY, l.ShearY, alpha);
                    target[i] = original;
                }
            }
            return true;
        }

    }
}
