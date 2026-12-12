// SPDX-License-Identifier: MIT OR Apache-2.0
// Regression tests for mutable inputs. No caller notification or revision
// counter is required. The pose must observe public list and field edits
// between calls, including replacements that keep the same attachment name.
using System;
using System.Collections.Generic;
using Rigby2D;

static class Program
{
    static int checks;
    static void Check(bool success, string label)
    {
        checks++;
        if (!success) throw new Exception(label);
    }

    static void Exact(double expected, double actual, string label) =>
        Check(BitConverter.DoubleToInt64Bits(expected) == BitConverter.DoubleToInt64Bits(actual),
            $"{label}: expected {expected:R}, got {actual:R}");

    static SkeletonData MakeBones(params int[] parents)
    {
        var data = new SkeletonData();
        foreach (int p in parents) data.Bones.Add(new BoneData { Parent = p });
        return data;
    }

    static void AttachmentEdits()
    {
        var data = MakeBones(-1);
        int name = data.Intern("item");
        var slot = new SlotData { Bone = 0, Attachment = name };
        var first = new Attachment { Name = name, Width = 1 };
        var replacement = new Attachment { Name = name, Width = 9 };
        slot.Attachments.Add(first);
        data.Slots.Add(slot);
        var skin = new SkinData();
        var skinAttachments = new List<Attachment>();
        skin.Slots.Add(new KeyValuePair<int, List<Attachment>>(0, skinAttachments));
        data.Skins.Add(skin);
        var p = new SkeletonPose(data);
        Check(ReferenceEquals(p.SlotAttachment(0), first), "initial attachment");
        slot.Attachments[0] = replacement;
        Check(ReferenceEquals(p.SlotAttachment(0), replacement), "same-name replacement");
        slot.Attachments.Clear();
        Check(p.SlotAttachment(0) == null, "removed attachment");
        slot.Attachments.Add(first);
        Check(ReferenceEquals(p.SlotAttachment(0), first), "addition after a miss");
        p.Skin = 0;
        Check(ReferenceEquals(p.SlotAttachment(0), first), "default skin fallback");
        skinAttachments.Add(replacement);
        Check(ReferenceEquals(p.SlotAttachment(0), replacement), "skin addition without index change");
        skinAttachments[0] = new Attachment { Name = name, Width = 7 };
        Exact(7, p.SlotAttachment(0).Width, "active skin replacement");
        skinAttachments.Clear();
        Check(ReferenceEquals(p.SlotAttachment(0), first), "skin removal falls back");
    }

    static void AttachmentWorldCompatibility()
    {
        var data = MakeBones(-1);
        int name = data.Intern("region");
        var slot = new SlotData { Bone = 0, Attachment = name };
        var attachment = new Attachment
        {
            Name = name, Kind = AttachmentKind.Region, Width = 6, Height = 4,
            Offset = new Transform2(2, 3, 15, 1, 1, 0, 0)
        };
        slot.Attachments.Add(attachment);
        data.Slots.Add(slot);
        var poses = new[] { new SkeletonPose(data), new SkeletonPose(data) };

        void EqualAffine(Affine expected, Affine actual, string label)
        {
            Exact(expected.A, actual.A, label + " A");
            Exact(expected.B, actual.B, label + " B");
            Exact(expected.C, actual.C, label + " C");
            Exact(expected.D, actual.D, label + " D");
            Exact(expected.Tx, actual.Tx, label + " Tx");
            Exact(expected.Ty, actual.Ty, label + " Ty");
        }

        // This call must be compiled from source against the runtime under test.
        // Before the fix, overload resolution selected Attachment rather than
        // in Transform2 for the untyped default literal and dereferenced null.
        // A zero-initialized Transform2 is not Transform2.Identity.
        foreach (var p in poses)
        {
            EqualAffine(p.AttachmentWorld(0, default(Transform2)),
                p.AttachmentWorld(0, default), "untyped default retains the original API");
            EqualAffine(p.World[0].Mul(Transform2.Identity.ToAffine()),
                p.AttachmentWorld(0, Transform2.Identity), "explicit identity");
        }

        // Quads calls the internal cached path automatically. Compare it with
        // the original public transform overload after changing each offset
        // field separately, and with two independent world transforms sharing
        // the attachment. No caller-supplied cache invalidation is allowed.
        void CheckQuads(string label)
        {
            for (int i = 0; i < poses.Length; i++)
            {
                var p = poses[i];
                p.Local[0] = new Transform2(5 + i * 7, -3, 25 + i * 10, 1.2, .8, 2, -3);
                p.UpdateWorld();
                var m = p.AttachmentWorld(0, attachment.Offset);
                var quads = p.Quads();
                Check(quads.Count == 1, label + " visible region");
                double hw = attachment.Width * .5, hh = attachment.Height * .5;
                double[] expected = new double[8];
                m.Apply(-hw, hh, out expected[0], out expected[1]);
                m.Apply(hw, hh, out expected[2], out expected[3]);
                m.Apply(hw, -hh, out expected[4], out expected[5]);
                m.Apply(-hw, -hh, out expected[6], out expected[7]);
                for (int k = 0; k < expected.Length; k++)
                    Exact(expected[k], quads[0].Positions[k], label + " corner " + k);
            }
        }

        CheckQuads("initial");
        CheckQuads("unchanged offset");
        attachment.Offset.X = -6; CheckQuads("edited X");
        attachment.Offset.Y = 11; CheckQuads("edited Y");
        attachment.Offset.Rotation = -37; CheckQuads("edited rotation");
        attachment.Offset.ScaleX = -.6; CheckQuads("edited scale X");
        attachment.Offset.ScaleY = 1.7; CheckQuads("edited scale Y");
        attachment.Offset.ShearX = 12; CheckQuads("edited shear X");
        attachment.Offset.ShearY = -8; CheckQuads("edited shear Y");
        attachment.Offset = default; CheckQuads("zero initialized offset");
        attachment.Offset = Transform2.Identity; CheckQuads("restored identity");
    }

    static void Reparenting()
    {
        var data = MakeBones(-1, 0, 0, 2, 1, 0);
        var p = new SkeletonPose(data);
        List<KeyValuePair<int, Affine>> Want(int bone, double x) =>
            new List<KeyValuePair<int, Affine>> { new KeyValuePair<int, Affine>(bone, new Affine(1, 0, 0, 1, x, 0)) };
        // Reparent without a preliminary UpdateWorld, then exercise the
        // public single-wanted path and its transitive descendant interval.
        data.Bones[2].Parent = 1;
        p.SetWorlds(Want(1, 10));
        Exact(10, p.World[2].Tx, "direct SetWorlds after reparent");
        Exact(10, p.World[3].Tx, "grandchild follows");
        Exact(10, p.World[4].Tx, "other child follows");
        Exact(0, p.World[5].Tx, "unrelated sibling");
        data.Bones[2].Parent = 0;
        p.UpdateWorld();
        p.SetWorlds(Want(1, 20));
        Exact(0, p.World[2].Tx, "detached child");
        Exact(0, p.World[3].Tx, "detached grandchild");
        Exact(20, p.World[4].Tx, "remaining child");
        // Exercise the multiple-wanted path after another hierarchy edit.
        data.Bones[5].Parent = 4;
        var want = Want(1, 30);
        want.Add(Want(4, 40)[0]);
        p.SetWorlds(want);
        Exact(30, p.World[1].Tx, "wanted ancestor");
        Exact(40, p.World[4].Tx, "wanted descendant");
        Exact(40, p.World[5].Tx, "new descendant of wanted bone");
    }

    // The historical binary-search probe order also defines behavior for
    // unordered keys. Use it as the reference instead of sorting the inputs.
    static double Expected(List<Key> keys, double time)
    {
        if (time < keys[0].Time) return 0;
        int lo = 0, hi = keys.Count;
        while (lo < hi)
        {
            int mid = (lo + hi) >> 1;
            if (keys[mid].Time <= time) lo = mid + 1;
            else hi = mid;
        }
        if (lo == keys.Count) return keys[lo - 1].Values[0];
        Key a = keys[lo - 1], b = keys[lo];
        double span = b.Time - a.Time;
        return a.Values[0] + (b.Values[0] - a.Values[0]) * (span > 0 ? (time - a.Time) / span : 1);
    }

    static void KeyEdits()
    {
        var data = MakeBones(-1);
        var anim = new SkeletonAnimation { Name = "mutable", Duration = 10 };
        var bone = new BoneTimeline { Bone = 0 };
        anim.Bones.Add(bone);
        data.Animations.Add(anim);
        var keys = bone.Channels[Channel.Translate];
        Key Make(double t, double v) => new Key { Time = t, Values = new[] { v, -v }, Curve = Curve.Linear };
        for (int i = 0; i < 3; i++) keys.Add(Make(i, 10 * i));
        var poses = new[] { new SkeletonPose(data), new SkeletonPose(data) };
        void Sample(double time, string label)
        {
            foreach (var p in poses)
            {
                p.Reset();
                p.ApplyMode(0, time, 1, false);
                Exact(Expected(keys, time), p.Local[0].X, label + " normal");
                p.Reset();
                p.ApplyMode(0, time, .5, true);
                Exact(Expected(keys, time) * .5, p.Local[0].X, label + " additive");
            }
        }
        Sample(2.1, "initial");
        keys[1].Time = 5;
        Sample(3, "edited time, unordered");
        keys[1] = Make(1, 13);
        Sample(1.7, "replacement");
        keys.Insert(1, Make(.5, 6));
        Sample(.75, "inserted key");
        keys.RemoveAt(2);
        Sample(1.3, "removed key");
        keys[1].Time = 2;
        Sample(2, "duplicate times");
        keys[1].Time = double.NaN;
        Sample(1, "NaN time");
    }

    static int Main(string[] args)
    {
        try
        {
            string mode = args.Length == 0 ? "all" : args[0];
            if (mode == "all" || mode == "attachment") AttachmentEdits();
            if (mode == "all" || mode == "attachment-world") AttachmentWorldCompatibility();
            if (mode == "all" || mode == "hierarchy") Reparenting();
            if (mode == "all" || mode == "keys") KeyEdits();
            if (mode == "all" || mode == "compiled-bones") CompiledBonesTests.Run();
            if (mode == "all") ParallaxTests.Run();
            if (checks == 0 && mode != "compiled-bones") throw new ArgumentException("Unknown regression test group.");
            if (checks != 0) Console.WriteLine($"PASS: {checks} mutable-data regression checks");
            return 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e); return 1; }
    }
}