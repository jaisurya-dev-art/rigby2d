// SPDX-License-Identifier: MIT OR Apache-2.0
// Typed C# access to the RigbySkeleton2D node. The node itself is the GDExtension class (Rust);
// this wrapper calls it through Godot's API, so C# code needs no strings or Call() for it.

using System;
using Godot;

namespace Rigby2D
{
    /// <summary>An event key fired by an animation or a state machine state.</summary>
    /// <param name="Track">The track, or the state machine layer's index.</param>
    /// <param name="Name">The event's name.</param>
    /// <param name="Int">Its int value.</param>
    /// <param name="Float">Its float value.</param>
    /// <param name="String">Its string value.</param>
    /// <param name="AudioPath">Its audio path, or empty.</param>
    public readonly record struct RigbyAnimationEvent(int Track, string Name, int Int, float Float, string String, string AudioPath);

    /// <summary>
    /// Typed C# access to a <c>RigbySkeleton2D</c> node: wrap an existing node with
    /// <see cref="From(Node)"/> (or <c>node.AsRigbySkeleton()</c>), or make one with <see cref="Create"/>.
    /// Every member calls the node, so the node and the wrapper always agree, and several wrappers
    /// of one node are fine.
    /// </summary>
    public sealed class RigbySkeleton2D
    {
        /// <summary>The Godot class name of the node.</summary>
        public static readonly StringName GodotClass = "RigbySkeleton2D";

        /// <summary>The node's property names, for <c>Get</c>, <c>Set</c> and tweens.</summary>
        public static class PropertyName
        {
            public static readonly StringName SkeletonFile = "skeleton_file";
            public static readonly StringName AtlasFile = "atlas_file";
            public static readonly StringName Animation = "animation";
            public static readonly StringName Looping = "looping";
            public static readonly StringName Playing = "playing";
            public static readonly StringName Speed = "speed";
            public static readonly StringName Skin = "skin";
            public static readonly StringName ShowBones = "show_bones";
            public static readonly StringName StateMachine = "state_machine";
        }

        /// <summary>The node's signal names, for <c>Connect</c> and <c>ToSignal</c>.</summary>
        public static class SignalName
        {
            public static readonly StringName AnimationEvent = "animation_event";
            public static readonly StringName AnimationStarted = "animation_started";
            public static readonly StringName AnimationCompleted = "animation_completed";
            public static readonly StringName AnimationEnded = "animation_ended";
            public static readonly StringName StateEntered = "state_entered";
            public static readonly StringName StateExited = "state_exited";
            public static readonly StringName TransitionStarted = "transition_started";
            public static readonly StringName TransitionEnded = "transition_ended";
        }

        static class MethodName
        {
            public static readonly StringName UseStateMachine = "use_state_machine";
            public static readonly StringName StopStateMachine = "stop_state_machine";
            public static readonly StringName HasStateMachine = "has_state_machine";
            public static readonly StringName GetStateMachineNames = "get_state_machine_names";
            public static readonly StringName SetInput = "set_input";
            public static readonly StringName GetInput = "get_input";
            public static readonly StringName Fire = "fire";
            public static readonly StringName SetMachineSeed = "set_machine_seed";
            public static readonly StringName Travel = "travel";
            public static readonly StringName SetState = "set_state";
            public static readonly StringName GetCurrentState = "get_current_state";
            public static readonly StringName GetTransitionProgress = "get_transition_progress";
            public static readonly StringName Play = "play";
            public static readonly StringName SetAnimationOn = "set_animation_on";
            public static readonly StringName Queue = "queue";
            public static readonly StringName ClearTrack = "clear_track";
            public static readonly StringName Stop = "stop";
            public static readonly StringName SetTrackAlpha = "set_track_alpha";
            public static readonly StringName SetTrackTimeScale = "set_track_time_scale";
            public static readonly StringName GetCurrentAnimation = "get_current_animation";
            public static readonly StringName GetCurrentTime = "get_current_time";
            public static readonly StringName Advance = "advance";
            public static readonly StringName GetAnimationNames = "get_animation_names";
            public static readonly StringName GetAnimationDuration = "get_animation_duration";
            public static readonly StringName GetSkinNames = "get_skin_names";
            public static readonly StringName GetBoneNames = "get_bone_names";
            public static readonly StringName GetEventNames = "get_event_names";
            public static readonly StringName GetBoneTransform = "get_bone_transform";
            public static readonly StringName GetBonePosition = "get_bone_position";
            public static readonly StringName ResetPhysics = "reset_physics";
            public static readonly StringName GetLoadError = "get_load_error";
            public static readonly StringName GetDrawBatchCount = "get_draw_batch_count";
        }

        /// <summary>The wrapped node. Add it to the scene tree, move it, hide it like any Node2D.</summary>
        public Node2D Node { get; }

        /// <summary>Wraps a <c>RigbySkeleton2D</c> node.</summary>
        /// <exception cref="ArgumentException">The node is null or another class.</exception>
        public RigbySkeleton2D(Node node)
        {
            if (node is not Node2D n || !n.IsClass(GodotClass))
                throw new ArgumentException($"Rigby2D: '{node?.Name}' is not a RigbySkeleton2D node. Is the Rigby2D addon in the project?", nameof(node));
            Node = n;
        }

        /// <summary>Wraps a <c>RigbySkeleton2D</c> node.</summary>
        public static RigbySkeleton2D From(Node node) => new(node);

        /// <summary>A new <c>RigbySkeleton2D</c> node (not yet in the scene tree).</summary>
        public static RigbySkeleton2D Create()
        {
            var obj = ClassDB.Instantiate(GodotClass).AsGodotObject();
            if (obj is not Node2D node)
                throw new InvalidOperationException("Rigby2D: RigbySkeleton2D isn't registered. Is the Rigby2D addon in the project?");
            return new RigbySkeleton2D(node);
        }

        /// <summary>A new node that loads a skeleton and its atlas.</summary>
        public static RigbySkeleton2D Create(string skeletonFile, string atlasFile)
        {
            var s = Create();
            s.AtlasFile = atlasFile;
            s.SkeletonFile = skeletonFile;
            return s;
        }

        public static implicit operator Node2D(RigbySkeleton2D skeleton) => skeleton.Node;

        // ---- properties ------------------------------------------------------------------------

        /// <summary>Skeleton export: binary <c>.skel</c> or skeleton <c>.json</c>. Loads it.</summary>
        public string SkeletonFile { get => Node.Get(PropertyName.SkeletonFile).AsString(); set => Node.Set(PropertyName.SkeletonFile, value); }

        /// <summary>Texture atlas of the skeleton (page images load from the same folder).</summary>
        public string AtlasFile { get => Node.Get(PropertyName.AtlasFile).AsString(); set => Node.Set(PropertyName.AtlasFile, value); }

        /// <summary>Animation played on track 0 when the node starts.</summary>
        public string Animation { get => Node.Get(PropertyName.Animation).AsString(); set => Node.Set(PropertyName.Animation, value); }

        /// <summary>Whether <see cref="Animation"/> loops.</summary>
        public bool Looping { get => Node.Get(PropertyName.Looping).AsBool(); set => Node.Set(PropertyName.Looping, value); }

        /// <summary>Advances animations every frame. Turn it off to drive time with <see cref="Advance"/>.</summary>
        public bool Playing { get => Node.Get(PropertyName.Playing).AsBool(); set => Node.Set(PropertyName.Playing, value); }

        /// <summary>Playback speed multiplier.</summary>
        public double Speed { get => Node.Get(PropertyName.Speed).AsDouble(); set => Node.Set(PropertyName.Speed, value); }

        /// <summary>Skin shown (empty: the default skin only).</summary>
        public string Skin { get => Node.Get(PropertyName.Skin).AsString(); set => Node.Set(PropertyName.Skin, value); }

        /// <summary>Draws bones over the skeleton.</summary>
        public bool ShowBones { get => Node.Get(PropertyName.ShowBones).AsBool(); set => Node.Set(PropertyName.ShowBones, value); }

        /// <summary>State machine that plays the skeleton instead of <see cref="Animation"/> (empty: none).</summary>
        public string StateMachine { get => Node.Get(PropertyName.StateMachine).AsString(); set => Node.Set(PropertyName.StateMachine, value); }

        /// <summary>Error from loading the files, or empty.</summary>
        public string LoadError => Node.Call(MethodName.GetLoadError).AsString();

        /// <summary>Number of draw batches in the last frame (for profiling).</summary>
        public int DrawBatchCount => (int)Node.Call(MethodName.GetDrawBatchCount).AsInt64();

        // ---- animation tracks --------------------------------------------------------------------

        /// <summary>Plays <paramref name="name"/> on track 0, crossfading over <paramref name="mix"/> seconds. False if not found.</summary>
        public bool Play(string name, bool loop = true, double mix = 0.2) => Node.Call(MethodName.Play, name, loop, mix).AsBool();

        /// <summary>Starts <paramref name="name"/> on <paramref name="track"/> now, dropping queued entries. False if not found.</summary>
        public bool SetAnimation(int track, string name, bool loop = true, double mix = 0.2) => Node.Call(MethodName.SetAnimationOn, track, name, loop, mix).AsBool();

        /// <summary>
        /// Queues <paramref name="name"/> on <paramref name="track"/> after the current entry. A negative
        /// <paramref name="delay"/> starts it when that one ends. False if not found.
        /// </summary>
        public bool Queue(int track, string name, bool loop = false, double mix = 0.2, double delay = -1) => Node.Call(MethodName.Queue, track, name, loop, mix, delay).AsBool();

        /// <summary>Stops a track.</summary>
        public void ClearTrack(int track) => Node.Call(MethodName.ClearTrack, track);

        /// <summary>Stops every track and returns to the setup pose.</summary>
        public void Stop() => Node.Call(MethodName.Stop);

        /// <summary>Influence of a layered track (1: full).</summary>
        public void SetTrackAlpha(int track, double alpha) => Node.Call(MethodName.SetTrackAlpha, track, alpha);

        /// <summary>Speed of one track (1: normal).</summary>
        public void SetTrackTimeScale(int track, double scale) => Node.Call(MethodName.SetTrackTimeScale, track, scale);

        /// <summary>Name of the animation playing on <paramref name="track"/> (empty when none).</summary>
        public string GetCurrentAnimation(int track = 0) => Node.Call(MethodName.GetCurrentAnimation, track).AsString();

        /// <summary>Seconds played on <paramref name="track"/> (-1 when nothing plays).</summary>
        public double GetCurrentTime(int track = 0) => Node.Call(MethodName.GetCurrentTime, track).AsDouble();

        /// <summary>Advances playback by <paramref name="seconds"/> and redraws.</summary>
        public void Advance(double seconds) => Node.Call(MethodName.Advance, seconds);

        /// <summary>Restarts physics simulation from the current pose.</summary>
        public void ResetPhysics() => Node.Call(MethodName.ResetPhysics);

        // ---- state machines ----------------------------------------------------------------------

        /// <summary>Lets state machine <paramref name="name"/> play the skeleton (the first one when empty). False if there's no such valid machine.</summary>
        public bool UseStateMachine(string name = "") => Node.Call(MethodName.UseStateMachine, name).AsBool();

        /// <summary>Back to animation tracks.</summary>
        public void StopStateMachine() => Node.Call(MethodName.StopStateMachine);

        /// <summary>Whether a state machine plays the skeleton.</summary>
        public bool HasStateMachine => Node.Call(MethodName.HasStateMachine).AsBool();

        /// <summary>Sets a bool input. False for an unknown input or one of another type.</summary>
        public bool SetInput(string name, bool value) => Node.Call(MethodName.SetInput, name, value).AsBool();

        /// <summary>Sets a number input. False for an unknown input or one of another type.</summary>
        public bool SetInput(string name, double value) => Node.Call(MethodName.SetInput, name, value).AsBool();

        /// <summary>Sets an enum input to one of its values' names. False for an unknown input or value.</summary>
        public bool SetInput(string name, string value) => Node.Call(MethodName.SetInput, name, value).AsBool();

        /// <summary>Sets a 2D vector input. False for an unknown input or one of another type.</summary>
        public bool SetInput(string name, Vector2 value) => Node.Call(MethodName.SetInput, name, value).AsBool();

        /// <summary>An input's value (bool, double, string or Vector2; a trigger: whether it's set), or null if unknown.</summary>
        public Variant GetInput(string name) => Node.Call(MethodName.GetInput, name);

        /// <summary>Fires a trigger: it stays set until the end of the next update, or until its buffer (set in the editor) runs out or a transition uses it. False if unknown.</summary>
        public bool Fire(string name) => Node.Call(MethodName.Fire, name).AsBool();

        /// <summary>Starts the state machine's random picks from <paramref name="seed"/>: the same seed, inputs and updates give the same picks. Without one, every character picks differently.</summary>
        public void SetMachineSeed(uint seed) => Node.Call(MethodName.SetMachineSeed, (long)seed);

        /// <summary>Walks the shortest path of transitions on <paramref name="layer"/> to <paramref name="state"/>. False if no path leads there.</summary>
        public bool Travel(string layer, string state) => Node.Call(MethodName.Travel, layer, state).AsBool();

        /// <summary>Jumps to <paramref name="state"/> on <paramref name="layer"/>, crossfading over <paramref name="duration"/> seconds.</summary>
        public bool SetState(string layer, string state, double duration = 0) => Node.Call(MethodName.SetState, layer, state, duration).AsBool();

        /// <summary>The current state on a layer (the target while a transition blends), or empty.</summary>
        public string GetCurrentState(int layer = 0) => Node.Call(MethodName.GetCurrentState, layer).AsString();

        /// <summary>Progress (0 to 1) of the transition blending on a layer, or -1 without one.</summary>
        public double GetTransitionProgress(int layer = 0) => Node.Call(MethodName.GetTransitionProgress, layer).AsDouble();

        // ---- the skeleton ------------------------------------------------------------------------

        /// <summary>The skeleton's animations.</summary>
        public string[] GetAnimationNames() => Node.Call(MethodName.GetAnimationNames).AsStringArray();

        /// <summary>Duration of an animation in seconds (-1 if not found).</summary>
        public double GetAnimationDuration(string name) => Node.Call(MethodName.GetAnimationDuration, name).AsDouble();

        /// <summary>The skeleton's skins.</summary>
        public string[] GetSkinNames() => Node.Call(MethodName.GetSkinNames).AsStringArray();

        /// <summary>The skeleton's bones.</summary>
        public string[] GetBoneNames() => Node.Call(MethodName.GetBoneNames).AsStringArray();

        /// <summary>The skeleton's event names.</summary>
        public string[] GetEventNames() => Node.Call(MethodName.GetEventNames).AsStringArray();

        /// <summary>The skeleton's state machines.</summary>
        public string[] GetStateMachineNames() => Node.Call(MethodName.GetStateMachineNames).AsStringArray();

        /// <summary>A bone's current transform in the node's space (Godot axes, Y down), or identity if not found.</summary>
        public Transform2D GetBoneTransform(string bone) => Node.Call(MethodName.GetBoneTransform, bone).AsTransform2D();

        /// <summary>A bone's position in the node's space.</summary>
        public Vector2 GetBonePosition(string bone) => Node.Call(MethodName.GetBonePosition, bone).AsVector2();

        /// <summary>A bone's current transform in global (canvas) space, to attach other nodes to it.</summary>
        public Transform2D GetBoneGlobalTransform(string bone) => Node.GlobalTransform * GetBoneTransform(bone);

        // ---- signals as C# events ----------------------------------------------------------------

        /// <summary>An event key fired.</summary>
        public event Action<RigbyAnimationEvent> AnimationEvent
        {
            add { Connect(SignalName.AnimationEvent, ref _event, value, () => Callable.From((long track, string name, long i, double f, string s, string audio) =>
                _event?.Invoke(new RigbyAnimationEvent((int)track, name, (int)i, (float)f, s, audio)))); }
            remove { _event -= value; }
        }
        Action<RigbyAnimationEvent> _event;

        /// <summary>An animation started on a track: (track, animation).</summary>
        public event Action<int, string> AnimationStarted
        {
            add { Connect(SignalName.AnimationStarted, ref _started, value, () => Callable.From((long t, string a) => _started?.Invoke((int)t, a))); }
            remove { _started -= value; }
        }
        Action<int, string> _started;

        /// <summary>An animation reached its end, every loop for looping ones: (track, animation).</summary>
        public event Action<int, string> AnimationCompleted
        {
            add { Connect(SignalName.AnimationCompleted, ref _completed, value, () => Callable.From((long t, string a) => _completed?.Invoke((int)t, a))); }
            remove { _completed -= value; }
        }
        Action<int, string> _completed;

        /// <summary>An animation stopped affecting the pose (replaced, faded out or cleared): (track, animation).</summary>
        public event Action<int, string> AnimationEnded
        {
            add { Connect(SignalName.AnimationEnded, ref _ended, value, () => Callable.From((long t, string a) => _ended?.Invoke((int)t, a))); }
            remove { _ended -= value; }
        }
        Action<int, string> _ended;

        /// <summary>The state machine entered a state: (layer, state).</summary>
        public event Action<string, string> StateEntered
        {
            add { Connect(SignalName.StateEntered, ref _entered, value, () => Callable.From((string l, string s) => _entered?.Invoke(l, s))); }
            remove { _entered -= value; }
        }
        Action<string, string> _entered;

        /// <summary>The state machine left a state: (layer, state).</summary>
        public event Action<string, string> StateExited
        {
            add { Connect(SignalName.StateExited, ref _exited, value, () => Callable.From((string l, string s) => _exited?.Invoke(l, s))); }
            remove { _exited -= value; }
        }
        Action<string, string> _exited;

        /// <summary>A transition began blending: (layer, from, to).</summary>
        public event Action<string, string, string> TransitionStarted
        {
            add { Connect(SignalName.TransitionStarted, ref _tStarted, value, () => Callable.From((string l, string a, string b) => _tStarted?.Invoke(l, a, b))); }
            remove { _tStarted -= value; }
        }
        Action<string, string, string> _tStarted;

        /// <summary>A transition finished or was interrupted: (layer, from, to).</summary>
        public event Action<string, string, string> TransitionEnded
        {
            add { Connect(SignalName.TransitionEnded, ref _tEnded, value, () => Callable.From((string l, string a, string b) => _tEnded?.Invoke(l, a, b))); }
            remove { _tEnded -= value; }
        }
        Action<string, string, string> _tEnded;

        // Connects a signal once per wrapper, the first time a handler subscribes.
        void Connect<T>(StringName signal, ref T field, T handler, Func<Callable> callable) where T : Delegate
        {
            if (_connected.Add(signal)) Node.Connect(signal, callable());
            field = (T)Delegate.Combine(field, handler);
        }
        readonly System.Collections.Generic.HashSet<StringName> _connected = new();
    }

    /// <summary>Wraps Rigby2D nodes found in the scene tree.</summary>
    public static class RigbyNodeExtensions
    {
        /// <summary>This node as a <see cref="RigbySkeleton2D"/>.</summary>
        public static RigbySkeleton2D AsRigbySkeleton(this Node node) => new(node);

        /// <summary>This node as a <see cref="RigbyScene2D"/>.</summary>
        public static RigbyScene2D AsRigbyScene(this Node node) => new(node);
    }
}
