// SPDX-License-Identifier: MIT OR Apache-2.0
// SetWorlds recomputes descendants lazily. This compares it, bit for bit, with a direct
// implementation that recomputes each moved bone at once, written only with public functions.
using System;
using System.Collections.Generic;
using Rigby2D;

static class SetWorldsTests
{
    const int Bones = 24, Rounds = 60, CallsPerRound = 20;

    internal static void Run()
    {
        var random = new Random(12345);
        int calls = 0;
        for (int round = 0; round < Rounds; round++)
        {
            var data = new SkeletonData();
            for (int i = 0; i < Bones; i++)
                data.Bones.Add(new BoneData { Parent = i == 0 || random.Next(10) == 0 ? -1 : random.Next(i), Setup = RandomTransform(random) });
            var pose = new SkeletonPose(data);
            if (round % 2 == 1) pose.Placement = RandomAffine(random);
            for (int i = 0; i < Bones; i++) pose.Inherit[i] = (Inherit)random.Next(5);
            pose.UpdateWorld();

            var world = (Affine[])pose.World.Clone();
            var applied = (Transform2[])pose.Applied.Clone();
            for (int call = 0; call < CallsPerRound; call++)
            {
                // From none to several bones. Repeated bones are allowed (the last entry wins) and
                // indices past the last bone are ignored.
                var want = new List<KeyValuePair<int, Affine>>();
                for (int n = random.Next(7); n > 0; n--)
                    want.Add(new KeyValuePair<int, Affine>(random.Next(Bones + 2), RandomAffine(random)));
                Reference(data, pose, want, world, applied);
                pose.SetWorlds(want);
                for (int i = 0; i < Bones; i++) Compare(world[i], pose.World[i], applied[i], pose.Applied[i], i);
                calls++;
            }
        }
        Console.WriteLine($"PASS: {calls} SetWorlds calls match immediate recomputation");
    }

    static void Reference(SkeletonData data, SkeletonPose pose, List<KeyValuePair<int, Affine>> want, Affine[] world, Transform2[] applied)
    {
        var moved = new bool[Bones];
        for (int i = 0; i < Bones; i++)
        {
            int parent = data.Bones[i].Parent;
            int found = want.FindLastIndex(entry => entry.Key == i);
            if (found >= 0)
            {
                var target = want[found].Value;
                if (parent >= 0) applied[i] = SkeletonPose.LocalFromWorld(world[parent], true, target, pose.Inherit[i]);
                else if (pose.Placement.HasValue) applied[i] = SkeletonPose.LocalFromWorld(pose.Placement.Value, true, target, Inherit.Normal);
                else applied[i] = SkeletonPose.LocalFromWorld(Affine.Identity, false, target, pose.Inherit[i]);
                world[i] = target;
                moved[i] = true;
            }
            else if (parent >= 0 && moved[parent])
            {
                world[i] = SkeletonPose.InheritWorld(world[parent], applied[i].ToAffine(), pose.Inherit[i]);
                moved[i] = true;
            }
        }
    }

    static Transform2 RandomTransform(Random r) =>
        new Transform2(Range(r, 50), Range(r, 50), Range(r, 180), Range(r, 2), Range(r, 2), Range(r, 30), Range(r, 30));

    static Affine RandomAffine(Random r) =>
        new Affine(Range(r, 1), Range(r, 1), Range(r, 1), Range(r, 1), Range(r, 100), Range(r, 100));

    static double Range(Random r, double size) => (r.NextDouble() * 2 - 1) * size;

    static void Compare(Affine ew, Affine aw, Transform2 ea, Transform2 aa, int bone)
    {
        Exact(ew.A, aw.A, bone); Exact(ew.B, aw.B, bone); Exact(ew.C, aw.C, bone);
        Exact(ew.D, aw.D, bone); Exact(ew.Tx, aw.Tx, bone); Exact(ew.Ty, aw.Ty, bone);
        Exact(ea.X, aa.X, bone); Exact(ea.Y, aa.Y, bone); Exact(ea.Rotation, aa.Rotation, bone);
        Exact(ea.ScaleX, aa.ScaleX, bone); Exact(ea.ScaleY, aa.ScaleY, bone);
        Exact(ea.ShearX, aa.ShearX, bone); Exact(ea.ShearY, aa.ShearY, bone);
    }

    static void Exact(double expected, double actual, int bone)
    {
        if (BitConverter.DoubleToInt64Bits(expected) != BitConverter.DoubleToInt64Bits(actual))
            throw new Exception($"SetWorlds, bone {bone}: expected {expected:R}, got {actual:R}");
    }
}
