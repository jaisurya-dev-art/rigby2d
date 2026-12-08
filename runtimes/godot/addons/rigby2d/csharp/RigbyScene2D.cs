// SPDX-License-Identifier: MIT OR Apache-2.0
// Typed C# access to the RigbyScene2D node (a GDExtension class), like RigbySkeleton2D.cs.

using System;
using Godot;

namespace Rigby2D
{
    /// <summary>
    /// Typed C# access to a <c>RigbyScene2D</c> node, which plays a <c>.scene.json</c>: several
    /// characters on a stage, shots with crossfades and a camera. Wrap an existing node with
    /// <see cref="From(Node)"/> (or <c>node.AsRigbyScene()</c>), or make one with <see cref="Create"/>.
    /// </summary>
    public sealed class RigbyScene2D
    {
        /// <summary>The Godot class name of the node.</summary>
        public static readonly StringName GodotClass = "RigbyScene2D";

        /// <summary>The node's property names, for <c>Get</c>, <c>Set</c> and tweens.</summary>
        public static class PropertyName
        {
            public static readonly StringName SceneFile = "scene_file";
            public static readonly StringName Shot = "shot";
            public static readonly StringName Looping = "looping";
            public static readonly StringName Playing = "playing";
            public static readonly StringName Speed = "speed";
        }

        /// <summary>The node's signal names, for <c>Connect</c> and <c>ToSignal</c>.</summary>
        public static class SignalName
        {
            public static readonly StringName ShotFinished = "shot_finished";
        }

        static class MethodName
        {
            public static readonly StringName Play = "play";
            public static readonly StringName Advance = "advance";
            public static readonly StringName Seek = "seek";
            public static readonly StringName GetShotNames = "get_shot_names";
            public static readonly StringName GetCurrentShot = "get_current_shot";
            public static readonly StringName GetTime = "get_time";
            public static readonly StringName GetDuration = "get_duration";
            public static readonly StringName GetActorNames = "get_actor_names";
            public static readonly StringName GetCameraTransform = "get_camera_transform";
            public static readonly StringName GetStageBoneTransform = "get_stage_bone_transform";
            public static readonly StringName GetActorBoneTransform = "get_actor_bone_transform";
            public static readonly StringName GetLoadError = "get_load_error";
            public static readonly StringName GetDrawBatchCount = "get_draw_batch_count";
        }

        /// <summary>The wrapped node.</summary>
        public Node2D Node { get; }

        /// <summary>Wraps a <c>RigbyScene2D</c> node.</summary>
        /// <exception cref="ArgumentException">The node is null or another class.</exception>
        public RigbyScene2D(Node node)
        {
            if (node is not Node2D n || !n.IsClass(GodotClass))
                throw new ArgumentException($"Rigby2D: '{node?.Name}' is not a RigbyScene2D node. Is the Rigby2D addon in the project?", nameof(node));
            Node = n;
        }

        /// <summary>Wraps a <c>RigbyScene2D</c> node.</summary>
        public static RigbyScene2D From(Node node) => new(node);

        /// <summary>A new <c>RigbyScene2D</c> node (not yet in the scene tree).</summary>
        public static RigbyScene2D Create()
        {
            var obj = ClassDB.Instantiate(GodotClass).AsGodotObject();
            if (obj is not Node2D node)
                throw new InvalidOperationException("Rigby2D: RigbyScene2D isn't registered. Is the Rigby2D addon in the project?");
            return new RigbyScene2D(node);
        }

        /// <summary>A new node that loads a scene.</summary>
        public static RigbyScene2D Create(string sceneFile)
        {
            var s = Create();
            s.SceneFile = sceneFile;
            return s;
        }

        public static implicit operator Node2D(RigbyScene2D scene) => scene.Node;

        /// <summary>The scene manifest (<c>.scene.json</c>). Loads it.</summary>
        public string SceneFile { get => Node.Get(PropertyName.SceneFile).AsString(); set => Node.Set(PropertyName.SceneFile, value); }

        /// <summary>The shot played when the node starts.</summary>
        public string Shot { get => Node.Get(PropertyName.Shot).AsString(); set => Node.Set(PropertyName.Shot, value); }

        /// <summary>Whether the shot loops.</summary>
        public bool Looping { get => Node.Get(PropertyName.Looping).AsBool(); set => Node.Set(PropertyName.Looping, value); }

        /// <summary>Advances the scene every frame. Turn it off to drive time with <see cref="Advance"/> or <see cref="Seek"/>.</summary>
        public bool Playing { get => Node.Get(PropertyName.Playing).AsBool(); set => Node.Set(PropertyName.Playing, value); }

        /// <summary>Playback speed multiplier.</summary>
        public double Speed { get => Node.Get(PropertyName.Speed).AsDouble(); set => Node.Set(PropertyName.Speed, value); }

        /// <summary>Error from loading the files, or empty.</summary>
        public string LoadError => Node.Call(MethodName.GetLoadError).AsString();

        /// <summary>Number of draw batches in the last frame (for profiling).</summary>
        public int DrawBatchCount => (int)Node.Call(MethodName.GetDrawBatchCount).AsInt64();

        /// <summary>The shot playing.</summary>
        public string CurrentShot => Node.Call(MethodName.GetCurrentShot).AsString();

        /// <summary>Seconds into the shot.</summary>
        public double Time => Node.Call(MethodName.GetTime).AsDouble();

        /// <summary>Length of the current shot: its stage animation or its last clip, whichever ends later.</summary>
        public double Duration => Node.Call(MethodName.GetDuration).AsDouble();

        /// <summary>Plays a shot from its start. False if the stage has no such animation.</summary>
        public bool Play(string shot, bool loop = true) => Node.Call(MethodName.Play, shot, loop).AsBool();

        /// <summary>Advances the scene by <paramref name="seconds"/> and redraws.</summary>
        public void Advance(double seconds) => Node.Call(MethodName.Advance, seconds);

        /// <summary>Jumps to <paramref name="seconds"/> into the current shot (physics starts again from there).</summary>
        public void Seek(double seconds) => Node.Call(MethodName.Seek, seconds);

        /// <summary>The scene's shots.</summary>
        public string[] GetShotNames() => Node.Call(MethodName.GetShotNames).AsStringArray();

        /// <summary>The scene's actors.</summary>
        public string[] GetActorNames() => Node.Call(MethodName.GetActorNames).AsStringArray();

        /// <summary>The stage's <c>camera</c> bone in the node's space (follow it with a Camera2D), or identity.</summary>
        public Transform2D GetCameraTransform() => Node.Call(MethodName.GetCameraTransform).AsTransform2D();

        /// <summary>A stage bone's transform in the node's space, or identity if not found.</summary>
        public Transform2D GetStageBoneTransform(string bone) => Node.Call(MethodName.GetStageBoneTransform, bone).AsTransform2D();

        /// <summary>A bone of an actor in the node's space, or identity if not found. Attach props or effects with it.</summary>
        public Transform2D GetActorBoneTransform(string actor, string bone) => Node.Call(MethodName.GetActorBoneTransform, actor, bone).AsTransform2D();

        /// <summary>The shot reached its end (each time round when looping): (shot).</summary>
        public event Action<string> ShotFinished
        {
            add
            {
                if (!_connected)
                {
                    Node.Connect(SignalName.ShotFinished, Callable.From((string shot) => _finished?.Invoke(shot)));
                    _connected = true;
                }
                _finished += value;
            }
            remove { _finished -= value; }
        }
        Action<string> _finished;
        bool _connected;
    }
}
