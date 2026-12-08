// SPDX-License-Identifier: MIT OR Apache-2.0
// Headless test of the C# wrappers (addons/rigby2d/csharp) on the real nodes: playback, signals as
// C# events, the scene node, and a state machine replaying machine.golden.json like
// test_runtime.gd does. Needs the Godot .NET build (4.3+) and the .NET 8 SDK. From this folder:
//
//   cp -r ../../addons .          (with the built library in addons/rigby2d/bin)
//   dotnet build
//   godot --headless --import     (once)
//   godot --headless
//
// Exits with code 0 when every check passes, 1 otherwise.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using Godot;
using Rigby2D;

public partial class Test : Node2D
{
    const string Skel = "res://../../demo/rigbytron/rigbytron.skel";
    const string Atlas = "res://../../demo/rigbytron/rigbytron.atlas";
    const string Scene = "res://../../demo/scene/scene.scene.json";
    const string Golden = "res://../../../rust/rigby-runtime/tests/golden/machine.golden.json";

    readonly List<string> _failures = new();
    int _checks;

    void Check(bool ok, string what)
    {
        _checks++;
        if (ok) return;
        _failures.Add(what);
        GD.PrintErr("FAIL: ", what);
    }

    static bool Near(double a, double b, double tolerance) => Math.Abs(a - b) <= tolerance * Math.Max(1, Math.Max(Math.Abs(a), Math.Abs(b)));

    public override void _Ready()
    {
        try
        {
            TestSkeleton();
            TestWrapping();
            TestScene();
            TestStateMachine();
        }
        catch (Exception e)
        {
            Check(false, "exception: " + e);
        }
        GD.Print($"{_checks - _failures.Count}/{_checks} checks passed");
        GetTree().Quit(_failures.Count == 0 ? 0 : 1);
    }

    void TestSkeleton()
    {
        var hero = RigbySkeleton2D.Create(Skel, Atlas);
        hero.Playing = false;
        AddChild(hero);
        Check(hero.LoadError == "", "rigbytron loads: " + hero.LoadError);
        var names = hero.GetAnimationNames();
        Check(names.Length > 0, "animation names");
        Check(hero.GetBoneNames().Length > 0, "bone names");

        hero.Speed = 1.5;
        Check(hero.Speed == 1.5, "Speed round-trips");
        hero.ShowBones = true;
        Check(hero.ShowBones, "ShowBones round-trips");
        hero.ShowBones = false;

        var started = new List<string>();
        var completed = new List<string>();
        hero.AnimationStarted += (track, anim) => started.Add($"{track}:{anim}");
        hero.AnimationCompleted += (track, anim) => completed.Add($"{track}:{anim}");

        var anim = names[0];
        var duration = hero.GetAnimationDuration(anim);
        Check(duration > 0, $"duration of {anim}");
        Check(hero.Play(anim, true, 0), "Play");
        Check(!hero.Play("no such animation"), "Play of an unknown animation is false");
        Check(hero.GetCurrentAnimation() == anim, "current animation");
        for (var t = 0.0; t < duration + 0.1; t += 1.0 / 30) hero.Advance(1.0 / 30);
        Check(started.Contains($"0:{anim}"), "AnimationStarted event: " + string.Join(", ", started));
        Check(completed.Contains($"0:{anim}"), "AnimationCompleted event: " + string.Join(", ", completed));
        Check(hero.GetCurrentTime() > 0, "current time");

        var bone = hero.GetBoneNames().Last();
        var local = hero.GetBoneTransform(bone);
        Check(local.Origin == hero.GetBonePosition(bone), "bone transform and position agree");
        hero.Node.Position = new Vector2(100, 50);
        Check((hero.GetBoneGlobalTransform(bone).Origin - (local.Origin + new Vector2(100, 50))).Length() < 1e-3, "bone global transform");

        Check(hero.Queue(0, anim, false, 0, -1), "Queue");
        hero.SetTrackAlpha(0, 0.5);
        hero.SetTrackTimeScale(0, 2);
        hero.ClearTrack(0);
        Check(hero.GetCurrentAnimation() == "", "ClearTrack empties the track");
        hero.Stop();
        hero.Node.QueueFree();
    }

    void TestWrapping()
    {
        var plain = new Node2D();
        AddChild(plain);
        var threw = false;
        try { plain.AsRigbySkeleton(); } catch (ArgumentException) { threw = true; }
        Check(threw, "wrapping a plain Node2D throws");
        plain.QueueFree();

        var hero = RigbySkeleton2D.Create(Skel, Atlas);
        hero.Node.Name = "Hero";
        AddChild(hero);
        var again = GetNode("Hero").AsRigbySkeleton();
        again.Skin = "";
        Check(again.Node == hero.Node, "AsRigbySkeleton finds the same node");
        Check(again.GetAnimationNames().SequenceEqual(hero.GetAnimationNames()), "two wrappers agree");
        Node2D asNode = again;
        Check(asNode == hero.Node, "implicit conversion to Node2D");
        hero.Node.QueueFree();
    }

    void TestScene()
    {
        var scene = RigbyScene2D.Create(Scene);
        scene.Playing = false;
        AddChild(scene);
        Check(scene.LoadError == "", "scene loads: " + scene.LoadError);
        var shots = scene.GetShotNames();
        Check(shots.Length > 0, "shot names");
        Check(scene.GetActorNames().Length > 0, "actor names");
        var finished = new List<string>();
        scene.ShotFinished += s => finished.Add(s);
        Check(scene.Play(shots[0], false), "scene Play");
        Check(scene.CurrentShot == shots[0], "current shot");
        var duration = scene.Duration;
        Check(duration > 0, "shot duration");
        for (var t = 0.0; t < duration + 0.1; t += 1.0 / 30) scene.Advance(1.0 / 30);
        Check(finished.Contains(shots[0]), "ShotFinished event");
        scene.Seek(0.5);
        Check(Near(scene.Time, 0.5, 1e-9), "Seek");
        scene.Node.QueueFree();
    }

    // Replays the golden state machine through the wrapper, as test_runtime.gd does through GDScript.
    void TestStateMachine()
    {
        using var golden = JsonDocument.Parse(FileAccess.GetFileAsString(Golden));
        var g = golden.RootElement;
        var machine = g.GetProperty("machine").GetString();
        using (var f = FileAccess.Open("user://machine.json", FileAccess.ModeFlags.Write)) f.StoreString(g.GetProperty("skeleton").GetRawText());
        using (var f = FileAccess.Open("user://machine.atlas", FileAccess.ModeFlags.Write)) f.StoreString("\n");

        var node = RigbySkeleton2D.Create("user://machine.json", "user://machine.atlas");
        node.Playing = false;
        AddChild(node);
        Check(node.LoadError == "", "machine skeleton loads: " + node.LoadError);
        Check(node.GetStateMachineNames().SequenceEqual(new[] { machine }), "state machine names");
        Check(node.UseStateMachine(machine), "UseStateMachine");
        Check(node.HasStateMachine, "HasStateMachine");

        var log = new List<string>();
        node.StateEntered += (l, s) => log.Add($"enter {l}/{s}");
        node.StateExited += (l, s) => log.Add($"exit {l}/{s}");
        node.TransitionStarted += (l, a, b) => log.Add($"start {l} {a}>{b}");
        node.TransitionEnded += (l, a, b) => log.Add($"end {l} {a}>{b}");
        node.AnimationEvent += e => log.Add("event " + e.Name);

        var bones = g.GetProperty("skeleton").GetProperty("bones").EnumerateArray().Select(b => b.GetProperty("name").GetString()).ToArray();
        var script = g.GetProperty("script").EnumerateArray().ToArray();
        var steps = g.GetProperty("steps");
        var dt = g.GetProperty("dt").GetDouble();
        var frames = g.GetProperty("frames").EnumerateArray().ToArray();
        var bad = 0;
        for (var f = 0; f < frames.Length; f++)
        {
            foreach (var op in script.Where(o => o[0].GetInt32() == f))
            {
                var kind = op[1].GetString();
                var name = op[2].GetString();
                var ok = kind switch
                {
                    "set" => op[3].ValueKind switch
                    {
                        JsonValueKind.True or JsonValueKind.False => node.SetInput(name, op[3].GetBoolean()),
                        JsonValueKind.Number => node.SetInput(name, op[3].GetDouble()),
                        JsonValueKind.String => node.SetInput(name, op[3].GetString()),
                        _ => node.SetInput(name, new Vector2((float)op[3][0].GetDouble(), (float)op[3][1].GetDouble())),
                    },
                    "fire" => node.Fire(name),
                    "travel" => node.Travel(name, op[3].GetString()),
                    "setState" => node.SetState(name, op[3].GetString(), op[4].GetDouble()),
                    _ => false,
                };
                Check(ok, $"machine frame {f}: {kind} {name}");
            }
            log.Clear();
            node.Advance(steps.TryGetProperty(f.ToString(), out var step) ? step.GetDouble() : dt);

            var want = frames[f];
            var wantLog = want.GetProperty("log").EnumerateArray().Select(l => l.GetString()).Select(l => l.StartsWith("event ") ? "event " + l.Split(' ')[2] : l).ToList();
            if (!log.SequenceEqual(wantLog) && bad < 10)
            {
                bad++;
                Check(false, $"machine frame {f} events [{string.Join(", ", log)}], expected [{string.Join(", ", wantLog)}]");
            }
            var states = want.GetProperty("states").EnumerateArray().ToArray();
            for (var li = 0; li < states.Length; li++)
            {
                var state = states[li].GetString().Split(' ')[0];
                if (node.GetCurrentState(li) != state && bad < 10)
                {
                    bad++;
                    Check(false, $"machine frame {f} layer {li} is {node.GetCurrentState(li)}, expected {state}");
                }
            }
            var world = want.GetProperty("world").EnumerateArray().Select(w => w.GetDouble()).ToArray();
            for (var b = 0; b < bones.Length; b++)
            {
                var got = node.GetBoneTransform(bones[b]).Origin;
                if (!(Near(got.X, world[b * 6 + 4], 1e-4) && Near(got.Y, -world[b * 6 + 5], 1e-4)) && bad < 10)
                {
                    bad++;
                    Check(false, $"machine frame {f} bone {bones[b]} at {got}, expected ({world[b * 6 + 4]}, {-world[b * 6 + 5]})");
                }
            }
        }
        _checks++;
        node.Play("idle", true, 0);
        Check(!node.HasStateMachine, "Play goes back to the tracks");
        node.Node.QueueFree();
    }
}
