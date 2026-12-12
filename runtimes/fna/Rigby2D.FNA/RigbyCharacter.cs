// SPDX-License-Identifier: MIT OR Apache-2.0
// One animated character: its pose, its animation tracks (or a state machine) and its geometry,
// over a RigbySkeleton shared with other characters. Update advances it by a time step and builds
// the vertices; RigbyRenderer draws them.
//
//   var hero = new RigbyCharacter(skeleton);
//   hero.State.SetAnimation(skeleton.Data, 0, "walk", true, 0.2);
//   // every frame
//   hero.Update(gameTime.ElapsedGameTime.TotalSeconds);
//   foreach (var e in hero.Events) { /* starts, completes, event keys */ }

using System;
using System.Collections.Generic;

namespace Rigby2D.Fna
{
    public sealed class RigbyCharacter
    {
        public readonly RigbySkeleton Skeleton;
        public readonly SkeletonPose Pose;
        /// <summary>Animation tracks, crossfades and queues. Used when Machine is null.</summary>
        public readonly PlaybackState State = new PlaybackState();
        /// <summary>The geometry of the last Update, as RigbyRenderer draws it.</summary>
        public readonly MeshBuilder Mesh = new MeshBuilder { Interleave = true };
        /// <summary>What the tracks reported during the last Update (cleared at each Update).</summary>
        public readonly List<StateEvent> Events = new List<StateEvent>();
        /// <summary>What the state machine reported during the last Update (cleared at each Update).</summary>
        public readonly List<MachineEvent> MachineEvents = new List<MachineEvent>();
        /// <summary>When set, the state machine drives the pose instead of State.</summary>
        public StateMachine Machine;
        /// <summary>
        /// Multiplies the light color and the alpha of every slot (fades, flashes). The dark color of
        /// two-color tinted slots is kept, as in the core: with a black tint, the dark parts of such a
        /// slot still show its dark color. Fade with the alpha to hide a character completely.
        /// </summary>
        public Color4 Tint = Color4.White;

        public RigbyCharacter(RigbySkeleton skeleton)
        {
            Skeleton = skeleton ?? throw new ArgumentNullException(nameof(skeleton));
            Pose = new SkeletonPose(skeleton.Data);
            // No implicit compilation: the asset owner opts in once at load time.
            // The pose shares the plan but owns its independent evaluation state.
            var plan = skeleton.CompiledBones;
            if (plan != null) Pose.SetCompiledBones(plan);
            var setup = skeleton.CompiledSetup;
            if (setup != null) Pose.SetCompiledSetup(setup);
        }

        /// <summary>
        /// Advances the animation by dt seconds, poses the skeleton (constraints and physics run once)
        /// and builds its vertices. The renderer side allocates nothing once the buffers have grown to the
        /// character's size; the core can still allocate while reporting animation events (animations
        /// with event keys, such as footsteps), so frames without events are the allocation-free case.
        /// </summary>
        public void Update(double dt)
        {
            var data = Skeleton.Data;
            if (Machine != null)
            {
                Machine.Update(data, dt);
                Machine.Apply(data, Pose);
                Machine.DrainEvents(MachineEvents);
                Events.Clear();
            }
            else
            {
                State.Update(data, dt);
                State.Apply(data, Pose);
                State.DrainEvents(Events);
                MachineEvents.Clear();
            }
            Mesh.Build(Pose, Skeleton.Lookup, Tint);
        }
    }
}
