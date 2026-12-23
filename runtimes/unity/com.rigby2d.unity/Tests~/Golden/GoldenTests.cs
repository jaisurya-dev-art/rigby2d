// SPDX-License-Identifier: MIT OR Apache-2.0
// Golden tests: the C# runtime must reproduce the JavaScript runtime (src/core) frame by frame, like
// the Rust runtime does (runtimes/rust/rigby-runtime/tests/golden.rs, whose scenarios this mirrors).
// Golden files come from runtimes/rust/rigby-runtime/tests/golden/*.golden.json.
// Run: node runtimes/unity/com.rigby2d.unity/Tests~/run.mjs

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using Rigby2D;

static class GoldenTests
{
    const double Dt = 1.0 / 30.0;

    sealed class Worst
    {
        public double World, Positions, Color;
        public string At = "";
    }

    static double Close(double a, double b)
    {
        if (a == b || (double.IsNaN(a) && double.IsNaN(b))) return 0.0;
        return Math.Abs(a - b) / Math.Max(1.0, Math.Max(Math.Abs(a), Math.Abs(b)));
    }

    /// <summary>Formats a number like JavaScript's String(n) for the values events use.</summary>
    static string JsNumber(double v) => v == Math.Truncate(v) && Math.Abs(v) < 1e15 ? ((long)v).ToString(CultureInfo.InvariantCulture) : v.ToString("R", CultureInfo.InvariantCulture);

    static List<string> Replay(SkeletonData sk, Json scenario, Worst worst, string label)
    {
        var problems = new List<string>();
        string kind = scenario.StrOr("kind", "");
        string animation = scenario.StrOr("animation", "");
        var pose = new SkeletonPose(sk);
        string skinName = scenario["skin"].AsString;
        pose.Skin = skinName != null ? sk.FindSkin(skinName) : -1;
        var state = new PlaybackState();
        var frames = scenario["frames"].AsArray;
        int steps, every;
        switch (kind)
        {
            case "setup": steps = 1; every = 1; break;
            case "mix": steps = 45; every = 2; break;
            case "skin": steps = 20; every = 5; break;
            default: steps = frames.Count * 3; every = 3; break;
        }
        var names = animation.Split('>', '+');
        void Setup(int i)
        {
            if ((kind == "loop" || kind == "skin") && i == 0) state.SetAnimation(sk, 0, animation, true, 0.0);
            else if (kind == "mix")
            {
                if (i == 0) state.SetAnimation(sk, 0, names[0], true, 0.0);
                if (i == 12)
                {
                    state.SetAnimation(sk, 0, names[1], true, 0.25);
                    var e = state.SetAnimation(sk, 1, names[2], false, 0.0);
                    if (e != null) e.Alpha = 0.5;
                    state.AddAnimation(sk, 0, names[0], true, 0.2, 0.5);
                }
            }
        }
        Setup(0);
        var events = new List<string>();
        var drained = new List<StateEvent>();
        int f = 0;
        for (int i = 1; i <= steps; i++)
        {
            Setup(i);
            state.Update(sk, Dt);
            state.Apply(sk, pose);
            state.DrainEvents(drained);
            foreach (var e in drained)
            {
                string name = sk.Animations[e.Animation].Name;
                if (e.Kind == StateEventKind.Event) events.Add($"{e.Track}:{e.Event.Name}@{JsNumber(e.Event.Time)}");
                else if (e.Kind == StateEventKind.Complete) events.Add($"{e.Track}:complete:{name}");
            }
            if (i % every != 0) continue;
            if (f >= frames.Count) break;
            var expected = frames[f++];
            string at = $"{label} {kind} '{animation}' frame {f}";
            var world = expected["world"].AsArray;
            for (int b = 0; b < pose.World.Length; b++)
            {
                var m = pose.World[b];
                double[] vals = { m.A, m.B, m.C, m.D, m.Tx, m.Ty };
                for (int k = 0; k < 6; k++)
                {
                    double want = b * 6 + k < world.Count ? world[b * 6 + k].AsNumber ?? double.NaN : double.NaN;
                    double err = Close(vals[k], want);
                    if (err > worst.World)
                    {
                        worst.World = err;
                        worst.At = $"{at}, bone {sk.Bones[b].Name} value {k}: c# {vals[k]} js {want}";
                    }
                }
            }
            var order = expected["drawOrder"].AsArray.Select(v => (int)v.AsNumber.Value).ToArray();
            if (!order.SequenceEqual(pose.DrawOrder)) problems.Add($"{at}: draw order differs");
            var quads = pose.Quads();
            var eq = expected["quads"].AsArray;
            if (quads.Count != eq.Count)
            {
                problems.Add($"{at}: {quads.Count} drawables, expected {eq.Count}");
                continue;
            }
            for (int q = 0; q < quads.Count; q++)
            {
                var qd = quads[q];
                var e = eq[q];
                if (qd.Slot != (int)e.Num("slot", -1) || sk.Name(qd.Image) != e.StrOr("image", ""))
                {
                    problems.Add($"{at}: slot {sk.Slots[qd.Slot].Name} shows '{sk.Name(qd.Image)}', expected slot {e.Num("slot", -1)} '{e.StrOr("image", "")}'");
                    continue;
                }
                var pos = e["positions"].AsArray;
                if (pos.Count != qd.Positions.Length)
                {
                    problems.Add($"{at}: slot {sk.Slots[qd.Slot].Name} has {qd.Positions.Length} positions, expected {pos.Count}");
                    continue;
                }
                for (int k = 0; k < qd.Positions.Length; k++) worst.Positions = Math.Max(worst.Positions, Close(qd.Positions[k], pos[k].AsNumber ?? double.NaN));
                var col = e["color"].AsArray;
                for (int k = 0; k < 4; k++) worst.Color = Math.Max(worst.Color, Close(qd.Color[k], col[k].AsNumber ?? double.NaN));
            }
            var expectedEvents = expected["events"].AsArray.Select(v => v.AsString ?? "").ToList();
            if (!expectedEvents.SequenceEqual(events)) problems.Add($"{at}: events [{string.Join(", ", events)}], expected [{string.Join(", ", expectedEvents)}]");
            events.Clear();
        }
        return problems;
    }

    static (double world, double pos, string at) WorldError(SkeletonPose pose, Json expected, Func<int, string> boneName, string here)
    {
        var w = expected.AsArray;
        double worst = 0;
        string at = "";
        for (int b = 0; b < pose.World.Length; b++)
        {
            var m = pose.World[b];
            double[] vals = { m.A, m.B, m.C, m.D, m.Tx, m.Ty };
            for (int k = 0; k < 6; k++)
            {
                double e = Close(vals[k], b * 6 + k < w.Count ? w[b * 6 + k].AsNumber ?? double.NaN : double.NaN);
                if (e > worst)
                {
                    worst = e;
                    at = $"{here}, bone {boneName(b)}";
                }
            }
        }
        return (worst, 0, at);
    }

    static void CheckWorldOverrides(List<string> failures)
    {
        var sk = new SkeletonData();
        sk.Bones.Add(new BoneData { Name = "root" });
        sk.Bones.Add(new BoneData { Name = "child", Parent = 0 });
        sk.Bones.Add(new BoneData { Name = "sibling", Parent = 0 });
        sk.Bones.Add(new BoneData { Name = "tip", Parent = 1 });
        var pose = new SkeletonPose(sk);
        pose.Local[3].X = 1;
        pose.UpdateWorld();

        // The parent is requested last. Resolve it first and use the final child override.
        var want = new List<KeyValuePair<int, Affine>>();
        void Move(int bone, double x) =>
            want.Add(new KeyValuePair<int, Affine>(bone, new Affine(1, 0, 0, 1, x, 0)));
        Move(1, 3);
        Move(1, 8);
        Move(0, 2);
        pose.SetWorlds(want);
        if (pose.Applied[1].X != 6 || pose.World[2].Tx != 2 || pose.World[3].Tx != 9)
            failures.Add("pose: unordered or repeated world overrides changed the result");

        want.Clear();
        Move(0, 4);
        pose.SetWorlds(want);
        if (pose.World[1].Tx != 10 || pose.World[2].Tx != 4 || pose.World[3].Tx != 11)
            failures.Add("pose: stale world override survived a new request");
    }

    static void CheckMovingMask(List<string> failures)
    {
        // The mask has its own bone. Keep drawing the same 12x12 region as the mask moves.
        const string json = @"{
            'skeleton':{'spine':'4.3.0'},'bones':[{'name':'root'},{'name':'clip','parent':'root'}],
            'slots':[{'name':'mask','bone':'clip','attachment':'mask'},
                     {'name':'end','bone':'root','attachment':'box'}],
            'skins':[{'name':'default','attachments':{
                'mask':{'mask':{'type':'clipping','end':'end','vertexCount':5,
                    'vertices':[-1,-1, -1,1, 0,0, 1,1, 1,-1]}},
                'end':{'box':{'width':12,'height':12}}
            }}]}";
        var sk = Skeletons.Load(System.Text.Encoding.UTF8.GetBytes(json.Replace('\'', '"')));
        var pose = new SkeletonPose(sk);
        new PlaybackState().Apply(sk, pose);
        var lookup = new RegionLookup(sk, Atlas.Parse("test.png\nsize: 12,12\nbox\nbounds: 0,0,12,12\n"));
        var builder = new MeshBuilder();
        void Check(string label, double expected)
        {
            builder.Build(pose, lookup, Color4.White);
            var p = builder.Positions;
            double area = 0;
            for (int i = 0; i < builder.IndexCount; i += 3)
            {
                int a = 2 * builder.Indices[i], b = 2 * builder.Indices[i + 1], c = 2 * builder.Indices[i + 2];
                area += Math.Abs((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1])) * 0.5;
            }
            if (!(Math.Abs(area - expected) < 1e-5)) failures.Add($"mask {label}: area {area}, expected {expected}");
        }

        Check("original", 3);
        pose.World[1] = new Affine(1, 0, 0, 1, 0.25, 0.25);
        Check("translated", 3);
        pose.World[1] = new Affine(-1, 0, 0.5, 2, 0.75, 0.5);
        Check("mirrored and sheared", 6);
        pose.World[1] = new Affine(1, 0, 0, 1, 12, 0);
        Check("translated outside", 0);
        pose.World[1] = new Affine(1, 0, 0, 0, 0, 0);
        Check("collapsed", 0);
        pose.World[1] = Affine.Identity;
        var mask = pose.SlotAttachment(0);
        long key = SkeletonPose.DeformKey(0, mask.Name);
        pose.Deform[key] = new double[] { 0, 0, 0, 0, 0, 0.5 };
        Check("deformed", 3.5);
        pose.Deform.Remove(key);
        Check("restored", 3);
        mask.Vertices.Plain[5] = 1.5;
        Check("convex", 4.5);
        mask.Vertices.Plain[5] = -0.5;
        Check("edited in place", 2.5);

        var plain = mask.Vertices;
        mask.Vertices = new Vertices { Weighted = new[] {
            new[] { new Weight { Bone = 0, X = 0, Y = 0, W = 1 } },
            new[] { new Weight { Bone = 0, X = 2, Y = 0, W = 1 } },
            new[] { new Weight { Bone = 1, X = 0, Y = 1, W = 1 } }
        } };
        Check("weighted", 1);
        pose.World[1] = new Affine(1, 0, 0, 2, 0, 0);
        Check("weighted pose changed", 2);
        mask.Vertices = plain;
        Check("plain again", 5);
    }


    static List<string> ReplayScene(string root, Json golden, string label)
    {
        var failures = new List<string>();
        string manifest = Path.Combine(root, golden.StrOr("scene", ""));
        string dir = Path.GetDirectoryName(manifest);
        ScenePlayer player;
        try
        {
            player = SceneData.Load(File.ReadAllBytes(manifest), f => File.ReadAllBytes(Path.Combine(dir, f)));
        }
        catch (Exception e)
        {
            failures.Add($"{label}: load failed: {e.Message}");
            return failures;
        }
        double worstWorld = 0, worstPos = 0;
        string at = "";
        var layers = new List<SceneLayer>();
        foreach (var shot in golden["shots"].AsArray)
        {
            string name = shot.StrOr("shot", "");
            player.Play(name, true);
            var frames = shot["frames"].AsArray;
            int f = 0;
            for (int i = 1; ; i++)
            {
                player.Update(Dt);
                if (i % 3 != 0) continue;
                if (f >= frames.Count) break;
                var expected = frames[f++];
                string here = $"{label} '{name}' frame {f}";
                if (Close(player.Time, expected.Num("time", double.NaN)) > 1e-9) failures.Add($"{here}: time {player.Time} expected {expected.Num("time", double.NaN)}");
                var (e1, _, a1) = WorldError(player.Pose, expected["stage"], b => player.Stage.Bones[b].Name, here + " stage");
                if (e1 > worstWorld)
                {
                    worstWorld = e1;
                    at = a1;
                }
                player.DrawList(layers);
                var want = expected["layers"].AsArray.Select(l => (l.AsArray[0].AsNumber.Value, l.AsArray[1].AsNumber.Value)).ToList();
                var got = layers.Select(l => ((double)l.Slot, (double)l.Actor)).ToList();
                if (!want.SequenceEqual(got)) failures.Add($"{here}: draw list differs");
                foreach (var a in expected["actors"].AsArray)
                {
                    string id = a.StrOr("id", "");
                    var c = player.Characters.Find(x => x.Id == id);
                    if (c == null)
                    {
                        failures.Add($"{here}: no character '{id}'");
                        continue;
                    }
                    var (e2, _, a2) = WorldError(c.Pose, a["world"], b => c.Data.Bones[b].Name, $"{here} {id}");
                    if (e2 > worstWorld)
                    {
                        worstWorld = e2;
                        at = a2;
                    }
                    if (a["quads"].IsNull) continue;
                    var quads = c.Pose.Quads();
                    var wq = a["quads"].AsArray;
                    if (quads.Count != wq.Count)
                    {
                        failures.Add($"{here}: {id} has {quads.Count} drawables, expected {wq.Count}");
                        continue;
                    }
                    for (int q = 0; q < quads.Count; q++)
                    {
                        if (c.Data.Name(quads[q].Image) != wq[q].StrOr("image", ""))
                        {
                            failures.Add($"{here}: {id} slot {quads[q].Slot} shows '{c.Data.Name(quads[q].Image)}', expected '{wq[q].StrOr("image", "")}'");
                            continue;
                        }
                        var pos = wq[q]["positions"].AsArray;
                        for (int k = 0; k < quads[q].Positions.Length; k++) worstPos = Math.Max(worstPos, Close(quads[q].Positions[k], k < pos.Count ? pos[k].AsNumber ?? double.NaN : double.NaN));
                    }
                }
            }
            if (f != frames.Count) failures.Add($"{label} '{name}': {f} of {frames.Count} frames played");
        }
        Console.WriteLine($"{label}: max relative error world {worstWorld:0.00e+0} ({at}), positions {worstPos:0.00e+0}");
        if (worstWorld > 1e-6 || worstPos > 1e-6) failures.Add($"{label}: world error {worstWorld:0.00e+0} at {at}, positions {worstPos:0.00e+0}");
        return failures;
    }

    /// <summary>Replays machine.mjs's script, comparing every frame with frames.</summary>
    static List<string> ReplayMachine(SkeletonData sk, Json golden, List<Json> frames, string label)
    {
        var problems = new List<string>();
        StateMachine machine;
        try
        {
            machine = new StateMachine(sk, golden.StrOr("machine", null));
            if (golden.Has("seed")) machine.SetSeed((uint)golden["seed"].AsNumber.Value);
        }
        catch (LoadException e)
        {
            return new List<string> { $"{label}: {e.Message}" };
        }
        var data = machine.Data;
        var pose = new SkeletonPose(sk);
        double dt = golden.Num("dt", Dt);
        var worst = new Worst();
        for (int f = 0; f < frames.Count; f++)
        {
            var expected = frames[f];
            foreach (var op in golden["script"].AsArray)
            {
                var o = op.AsArray;
                if (o[0].AsNumber != f) continue;
                string name = o[2].AsString;
                bool ok;
                switch (o[1].AsString)
                {
                    case "set":
                        var v = o[3];
                        MachineValue value;
                        if (v.AsBool != null) value = MachineValue.Bool(v.AsBool.Value);
                        else if (v.AsNumber != null) value = MachineValue.Number(v.AsNumber.Value);
                        else if (v.AsString != null) value = MachineValue.Enum(v.AsString);
                        else value = MachineValue.Vector(v.AsArray[0].AsNumber.Value, v.AsArray[1].AsNumber.Value);
                        ok = machine.Set(name, value);
                        break;
                    case "fire": ok = machine.Fire(name); break;
                    case "travel": ok = machine.Travel(name, o[3].AsString); break;
                    default: ok = machine.SetState(sk, name, o[3].AsString, o.Count > 4 ? o[4].AsNumber ?? 0.0 : 0.0); break;
                }
                if (!ok) problems.Add($"{label}: script op failed at frame {f}");
            }
            machine.Update(sk, golden["steps"][f.ToString(CultureInfo.InvariantCulture)].AsNumber ?? dt);
            machine.Apply(sk, pose);
            string at = $"{label} frame {f}";
            var log = new List<string>();
            foreach (var e in machine.DrainEvents())
            {
                var l = data.Layers[e.Layer];
                switch (e.Kind)
                {
                    case MachineEventKind.StateEnter: log.Add($"enter {l.Name}/{l.States[e.State].Name}"); break;
                    case MachineEventKind.StateExit: log.Add($"exit {l.Name}/{l.States[e.State].Name}"); break;
                    case MachineEventKind.TransitionStart: log.Add($"start {l.Name} {l.States[e.From].Name}>{l.States[e.To].Name}"); break;
                    case MachineEventKind.TransitionEnd: log.Add($"end {l.Name} {l.States[e.From].Name}>{l.States[e.To].Name}"); break;
                    default:
                        var ev = e.Event;
                        log.Add($"event {l.Name}/{l.States[e.State].Name} {ev.Name} {ev.Int.ToString(CultureInfo.InvariantCulture)} {JsNumber(ev.Float)} {ev.String ?? ""} {ev.LoopIndex.ToString(CultureInfo.InvariantCulture)}");
                        break;
                }
            }
            var expectedLog = expected["log"].AsArray.Select(x => x.AsString ?? "").ToList();
            if (!expectedLog.SequenceEqual(log)) problems.Add($"{at}: callbacks [{string.Join(" | ", log)}], expected [{string.Join(" | ", expectedLog)}]");
            var states = expected["states"].AsArray;
            for (int l = 0; l < states.Count; l++)
            {
                string want = states[l].AsString ?? "";
                var parts = want.Split(' ');
                string state = machine.CurrentState(l) ?? "";
                bool ok;
                if (!machine.TransitionOf(l, out string from, out string to, out double progress)) ok = parts.Length == 1 && parts[0] == state;
                else ok = parts.Length == 3 && parts[0] == state && parts[1] == $"{from}>{to}" && Math.Abs(double.Parse(parts[2], CultureInfo.InvariantCulture) - progress) < 1e-9;
                if (!ok) problems.Add($"{at}: layer {l} is '{state}', expected '{want}'");
            }
            var world = expected["world"].AsArray;
            for (int b = 0; b < pose.World.Length; b++)
            {
                var m = pose.World[b];
                double[] vals = { m.A, m.B, m.C, m.D, m.Tx, m.Ty };
                for (int k = 0; k < 6; k++)
                {
                    double js = b * 6 + k < world.Count ? world[b * 6 + k].AsNumber ?? double.NaN : double.NaN;
                    double err = Close(vals[k], js);
                    if (err > worst.World)
                    {
                        worst.World = err;
                        worst.At = $"{at}, bone {sk.Bones[b].Name} value {k}: c# {vals[k]} js {js}";
                    }
                }
            }
            var order = expected["drawOrder"].AsArray.Select(x => (int)x.AsNumber.Value).ToArray();
            if (!order.SequenceEqual(pose.DrawOrder)) problems.Add($"{at}: draw order differs");
            var quads = pose.Quads();
            var eq = expected["quads"].AsArray;
            if (quads.Count != eq.Count)
            {
                problems.Add($"{at}: {quads.Count} drawables, expected {eq.Count}");
                continue;
            }
            for (int q = 0; q < quads.Count; q++)
            {
                var qd = quads[q];
                var e = eq[q];
                if (qd.Slot != (int)e.Num("slot", -1) || sk.Name(qd.Image) != e.StrOr("image", ""))
                {
                    problems.Add($"{at}: slot {sk.Slots[qd.Slot].Name} shows '{sk.Name(qd.Image)}', expected '{e.StrOr("image", "")}'");
                    continue;
                }
                var pos = e["positions"].AsArray;
                if (pos.Count != qd.Positions.Length)
                {
                    problems.Add($"{at}: slot {sk.Slots[qd.Slot].Name} has {qd.Positions.Length} positions, expected {pos.Count}");
                    continue;
                }
                for (int k = 0; k < pos.Count; k++) worst.Positions = Math.Max(worst.Positions, Close(qd.Positions[k], pos[k].AsNumber ?? double.NaN));
                var col = e["color"].AsArray;
                for (int k = 0; k < 4; k++) worst.Color = Math.Max(worst.Color, Close(qd.Color[k], col[k].AsNumber ?? double.NaN));
            }
        }
        Console.WriteLine($"{label}: max relative error world {worst.World:0.00e+0}, positions {worst.Positions:0.00e+0}, color {worst.Color:0.00e+0}");
        if (worst.World > 1e-9) problems.Add($"{label}: world error {worst.World:0.00e+0} at {worst.At}");
        if (worst.Positions > 1e-9 || worst.Color > 1e-9) problems.Add($"{label}: drawable error positions {worst.Positions:0.00e+0}, color {worst.Color:0.00e+0}");
        return problems;
    }

    static void CheckMaskPieces(List<string> failures)
    {
        var clipper = new Clipper();
        var xy = new List<double> { 0.25, 0.25, 0.75, 0.25, 0.5, 0.875 };
        var uv = new List<double> { 0, 0, 1, 0, 0.5, 1 };
        var tri = new[] { 0, 1, 2 };
        var positions = new List<double>();
        var uvs = new List<double>();
        var indices = new List<int>();
        void Draw() => clipper.Clip(xy, uv, tri, tri.Length, positions, uvs, indices);

        // A contained triangle crosses the triangulation diagonal in either winding.
        foreach (var square in new[] {
            new double[] { 0, 0, 1, 0, 1, 1, 0, 1 },
            new double[] { 0, 0, 0, 1, 1, 1, 1, 0 }
        })
        {
            clipper.SetPolygon(square);
            Draw();
            if (clipper.TriangleCount != 2 || !positions.SequenceEqual(xy) || !uvs.SequenceEqual(uv) || !indices.SequenceEqual(tri))
                failures.Add("clipping: an internal diagonal split a fully contained triangle");
            positions.Clear();
            uvs.Clear();
            indices.Clear();
        }

        // A mask can fold over itself during animation. Edges sharing only one vertex
        // must not be joined. Reuse the same clipper after the fold collapses to a point.
        clipper.SetPolygon(new double[] { 3, 1, 10, 11, 9, 0, 10, 19, 1, 8 });
        Draw();
        clipper.SetPolygon(new double[] { 0.5, 0.5, 0.5, 0.5, 0.5, 0.5 });
        Draw();
        if (positions.Count != 0 || uvs.Count != 0 || indices.Count != 0)
            failures.Add("clipping: folded or collapsed mask emitted unexpected geometry");
    }

    static void CheckRandomClipping(List<string> failures)
    {
        const int seed = 3813, samples = 10000;
        const double tolerance = 1e-8;
        var random = new Random(seed);
        var clipper = new Clipper();
        var triangle = new List<double>(6);
        var tri = new[] { 0, 1, 2 };
        var mask = new List<double>();
        var uv = new List<double>();
        var positions = new List<double>();
        var uvs = new List<double>();
        var indices = new List<int>();

        // An affine UV map must still hold at every interpolated vertex.
        double U(double x, double y) => 0.5 + 0.2 * x - 0.05 * y;
        double V(double x, double y) => 0.5 + 0.05 * x + 0.2 * y;

        (double area, double momentX, double momentY) Clip(List<double> polygon, List<double> mesh, int[] triangles, bool inverse = false)
        {
            uv.Clear();
            for (int i = 0; i < mesh.Count; i += 2)
            {
                uv.Add(U(mesh[i], mesh[i + 1]));
                uv.Add(V(mesh[i], mesh[i + 1]));
            }
            positions.Clear();
            uvs.Clear();
            indices.Clear();
            clipper.SetPolygon(polygon, inverse);
            clipper.Clip(mesh, uv, triangles, triangles.Length, positions, uvs, indices);
            if (positions.Count % 2 != 0 || uvs.Count != positions.Count || indices.Count % 3 != 0)
                throw new InvalidOperationException("incomplete clipping output");
            for (int i = 0; i < positions.Count; i += 2)
            {
                double x = positions[i], y = positions[i + 1];
                if (!(Math.Abs(uvs[i] - U(x, y)) <= tolerance && Math.Abs(uvs[i + 1] - V(x, y)) <= tolerance))
                    throw new InvalidOperationException($"incorrect UV at vertex {i / 2}");
            }

            // Merging changes the triangulation. Compare coverage and its first moments.
            double area = 0, momentX = 0, momentY = 0;
            for (int i = 0; i < indices.Count; i += 3)
            {
                int a = 2 * indices[i], b = 2 * indices[i + 1], c = 2 * indices[i + 2];
                double d = ((positions[b] - positions[a]) * (positions[c + 1] - positions[a + 1]) -
                            (positions[c] - positions[a]) * (positions[b + 1] - positions[a + 1])) * 0.5;
                if (d < -tolerance) throw new InvalidOperationException("reversed clipping triangle");
                area += d;
                momentX += d * (positions[a] + positions[b] + positions[c]) / 3;
                momentY += d * (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
            }
            return (area, momentX, momentY);
        }

        for (int sample = 0; sample < samples; sample++)
        {
            int n = random.Next(5, 17);
            double phase = random.NextDouble() * 2 * Math.PI;
            double step = (sample % 2 == 0 ? 1 : -1) * 2 * Math.PI / n;
            bool concave = sample % 4 >= 2;
            mask.Clear();
            var fan = new int[n * 3];
            for (int i = 0; i < n; i++)
            {
                // Pull one corner inside its neighbours' chord and vary the remaining radii.
                double radius = 1;
                if (concave && i == 1) radius = 0.1 + 0.15 * random.NextDouble();
                if (concave && i > 2) radius = 0.2 + 0.8 * random.NextDouble();
                double angle = phase + i * step;
                mask.Add(radius * Math.Cos(angle));
                mask.Add(radius * Math.Sin(angle));
                fan[3 * i] = n;
                fan[3 * i + 1] = i;
                fan[3 * i + 2] = (i + 1) % n;
            }
            triangle.Clear();
            for (int i = 0; i < 6; i++) triangle.Add(4 * random.NextDouble() - 2);

            try
            {
                var actual = Clip(mask, triangle, tri);
                // An inverse mask keeps exactly the rest of the triangle.
                var outside = Clip(mask, triangle, tri, true);
                double whole = Math.Abs((triangle[2] - triangle[0]) * (triangle[5] - triangle[1]) - (triangle[4] - triangle[0]) * (triangle[3] - triangle[1])) * 0.5;
                double wholeX = whole * (triangle[0] + triangle[2] + triangle[4]) / 3, wholeY = whole * (triangle[1] + triangle[3] + triangle[5]) / 3;
                if (!(Math.Abs(actual.area + outside.area - whole) <= tolerance &&
                      Math.Abs(actual.momentX + outside.momentX - wholeX) <= tolerance &&
                      Math.Abs(actual.momentY + outside.momentY - wholeY) <= tolerance))
                {
                    failures.Add($"inverse clipping seed {seed}, sample {sample}: {actual} + {outside} != {(whole, wholeX, wholeY)}");
                    return;
                }
                // Reverse the intersection. Radial masks form a fan about the origin,
                // and a single triangle as the clip polygon has no pieces to merge.
                mask.Add(0);
                mask.Add(0);
                var expected = Clip(triangle, mask, fan);
                if (Math.Abs(actual.area - expected.area) <= tolerance &&
                    Math.Abs(actual.momentX - expected.momentX) <= tolerance &&
                    Math.Abs(actual.momentY - expected.momentY) <= tolerance) continue;
                failures.Add($"clipping seed {seed}, sample {sample}: expected {expected}, got {actual}");
            }
            catch (Exception e)
            {
                failures.Add($"clipping seed {seed}, sample {sample}: {e}");
            }
            return;
        }
        Console.WriteLine($"clipping: {samples} randomized intersections and inverse masks passed (seed {seed})");
    }

    static int Main(string[] args)
    {
        if (args.Length >= 2 && args[0] == "--bench") return Bench.Run(args[1], args.Length > 2 ? args[2] : null);
        string root = Path.GetFullPath(args.Length > 0 ? args[0] : ".");
        string goldenDir = Path.Combine(root, "runtimes/rust/rigby-runtime/tests/golden");
        var files = Directory.GetFiles(goldenDir, "*.golden.json").OrderBy(f => f, StringComparer.Ordinal).ToList();
        string extra = Environment.GetEnvironmentVariable("RIGBY_GOLDEN_DIR");
        if (!string.IsNullOrEmpty(extra)) files.AddRange(Directory.GetFiles(extra, "*.golden.json"));
        var failures = new List<string>();
        CheckMaskPieces(failures);
        CheckRandomClipping(failures);
        int machines = 0;
        CheckMovingMask(failures);
        CheckWorldOverrides(failures);
        foreach (var file in files)
        {
            var golden = Json.Parse(File.ReadAllText(file));
            string label = golden.StrOr("label", "?");
            if (golden.Has("machine"))
            {
                machines++;
                label = Path.GetFileName(file);
                try
                {
                    failures.AddRange(ReplayMachine(SkeletonJson.Read(golden["skeleton"]), golden, golden["frames"].AsArray, label + " (json)").Take(12));
                }
                catch (LoadException e) { failures.Add($"{label}: load failed: {e.Message}"); }
                try
                {
                    var skel = Convert.FromBase64String(golden.StrOr("skel", ""));
                    failures.AddRange(ReplayMachine(Skeletons.Load(skel), golden, golden["skelFrames"].AsArray, label + " (skel)").Take(12));
                }
                catch (LoadException e) { failures.Add($"{label}: .skel load failed: {e.Message}"); }
                continue;
            }
            if (golden.Has("scene"))
            {
                failures.AddRange(ReplayScene(root, golden, label));
                continue;
            }
            string source = Path.Combine(root, golden.StrOr("file", ""));
            SkeletonData sk;
            try
            {
                sk = Skeletons.Load(File.ReadAllBytes(source));
            }
            catch (Exception e)
            {
                failures.Add($"{label}: load failed: {e.Message}");
                continue;
            }
            var worst = new Worst();
            var problems = new List<string>();
            foreach (var scenario in golden["scenarios"].AsArray) problems.AddRange(Replay(sk, scenario, worst, label));
            Console.WriteLine($"{label}: max relative error world {worst.World:0.00e+0}, positions {worst.Positions:0.00e+0}, color {worst.Color:0.00e+0}");
            // Tolerances: float operations happen in a slightly different order than in JavaScript.
            if (worst.World > 1e-6) failures.Add($"{label}: world error {worst.World:0.00e+0} at {worst.At}");
            if (worst.Positions > 1e-6 || worst.Color > 1e-9) failures.Add($"{label}: drawable error positions {worst.Positions:0.00e+0}, color {worst.Color:0.00e+0}");
            failures.AddRange(problems.Take(8));
            if (problems.Count > 8) failures.Add($"{label}: ... {problems.Count - 8} more problems");
        }
        // Rigby extension blocks (docs/state-machines-format.md) after the skeleton data load; other
        // trailing bytes are still an error.
        foreach (string file in new[] { "branding/rigbytron/export/rigbytron.skel", "test/fixtures/sample-4.2.skel" })
        {
            byte[] bytes = File.ReadAllBytes(Path.Combine(root, file));
            byte[] payload = System.Text.Encoding.UTF8.GetBytes("{\"version\":1,\"machines\":[]}");
            byte[] magic = { (byte)'R', (byte)'G', (byte)'B', (byte)'Y' };
            byte[] withBlock = bytes.Concat(magic).Concat(new byte[] { 1, (byte)payload.Length }).Concat(payload).Concat(magic).Concat(new byte[] { 99, 2, 0, 0 }).ToArray();
            byte[] junk = bytes.Concat(new byte[] { 1, 2, 3 }).ToArray();
            byte[] cut = bytes.Concat(magic).Concat(new byte[] { 1, 16, (byte)'{' }).ToArray();
            try
            {
                if (Skeletons.Load(withBlock).StateMachines?["machines"].IsArray != true) failures.Add($"{file}: the block was not read");
            }
            catch (Exception e) { failures.Add($"{file}: with a block: {e.Message}"); }
            foreach (var (bad, what) in new[] { (junk, "junk after the data"), (cut, "a cut block") })
            {
                bool loaded = true;
                try { Skeletons.Load(bad); }
                catch (Exception) { loaded = false; }
                if (loaded) failures.Add($"{file}: {what} loaded");
            }
        }
        if (machines == 0) failures.Add("no machine golden files");
        if (failures.Count == 0)
        {
            Console.WriteLine($"PASS: {files.Count} golden files match the JavaScript runtime");
            return 0;
        }
        Console.WriteLine("FAIL:");
        foreach (var f in failures.Take(20)) Console.WriteLine("  " + f);
        return 1;
    }
}
