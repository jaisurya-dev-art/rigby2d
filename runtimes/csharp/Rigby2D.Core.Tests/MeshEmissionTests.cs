// SPDX-License-Identifier: MIT OR Apache-2.0
// MeshBuilder writes unclipped regions and larger weighted meshes straight to the interleaved buffer.
// The separate arrays still take the general path, so both outputs of one pose must agree exactly.
using System;
using Rigby2D;

static class MeshEmissionTests
{
    internal static void Run()
    {
        var data = new SkeletonData();
        data.Bones.Add(new BoneData { Parent = -1, Setup = new Transform2(4, -7, 12, 1.1, .9, 3, -2) });
        data.Bones.Add(new BoneData { Parent = 0, Setup = new Transform2(20, 5, -35, .8, 1.3, 0, 0) });
        // Two regions in a row share a batch; the additive slot and the other page start new ones.
        AddSlot(data, 1, Blend.Normal, Region(data, "plain"));
        AddSlot(data, 0, Blend.Normal, Region(data, "trimmed"));
        AddSlot(data, 1, Blend.Additive, Region(data, "trimmed"));
        // Below and above the size at which weighted meshes are written directly.
        AddSlot(data, 0, Blend.Normal, WeightedMesh(data, "small", 12));
        AddSlot(data, 0, Blend.Normal, WeightedMesh(data, "large", 90));
        var atlas = Atlas.Parse(
            "a.png\nsize:128,64\nplain\nbounds:2,2,30,20\ntrimmed\nbounds:40,2,18,12\noffsets:3,4,30,20\nrotate:90\n" +
            "small\nbounds:64,2,40,40\n\nb.png\nsize:64,64\nlarge\nbounds:0,0,50,50\n");
        var lookup = new RegionLookup(data, atlas);
        var pose = new SkeletonPose(data);
        var tint = new Color4(1, .9, .8, .7);

        int vertices = 0;
        for (int frame = 0; frame < 20; frame++)
        {
            pose.Local[0].Rotation = frame * 17;
            pose.Local[1].ScaleX = 1 - frame * .1; // goes through zero and mirrors
            pose.UpdateWorld();
            var general = new MeshBuilder();
            var direct = new MeshBuilder { Interleave = true, ScaleX = .5f, ScaleY = -.25f, FlipV = frame % 2 == 1 };
            general.Build(pose, lookup, tint);
            direct.Build(pose, lookup, tint);
            Compare(general, direct);
            vertices += direct.VertexCount;
        }
        if (vertices != 20 * (3 * 4 + 12 + 90)) throw new Exception("MeshBuilder skipped an attachment");
        Console.WriteLine($"PASS: {vertices} interleaved vertices match the separate arrays");
    }

    static void Compare(MeshBuilder general, MeshBuilder direct)
    {
        Check(general.VertexCount == direct.VertexCount && general.IndexCount == direct.IndexCount, "counts");
        Check(general.MinX == direct.MinX && general.MinY == direct.MinY && general.MaxX == direct.MaxX && general.MaxY == direct.MaxY, "bounds");
        Check(general.Batches.Count == 4 && direct.Batches.Count == 4, "batch count");
        for (int i = 0; i < general.Batches.Count; i++) Check(general.Batches[i].Equals(direct.Batches[i]), "batch " + i);
        for (int i = 0; i < general.IndexCount; i++) Check(general.Indices[i] == direct.Indices[i], "index " + i);
        for (int v = 0; v < general.VertexCount; v++)
        {
            int word = v * MeshBuilder.InterleavedStride;
            float tv = general.Uvs[2 * v + 1];
            Check(direct.Interleaved[word] == Bits(general.Positions[2 * v] * direct.ScaleX), "x of vertex " + v);
            Check(direct.Interleaved[word + 1] == Bits(general.Positions[2 * v + 1] * direct.ScaleY), "y of vertex " + v);
            Check(direct.Interleaved[word + 2] == 0, "z of vertex " + v);
            Check(direct.Interleaved[word + 3] == Pack(general.Colors, 4 * v), "light color of vertex " + v);
            Check(direct.Interleaved[word + 4] == Bits(general.Uvs[2 * v]), "u of vertex " + v);
            Check(direct.Interleaved[word + 5] == Bits(direct.FlipV ? 1f - tv : tv), "v of vertex " + v);
            Check(direct.Interleaved[word + 6] == Pack(general.Darks, 4 * v), "dark color of vertex " + v);
        }
    }

    static void AddSlot(SkeletonData data, int bone, Blend blend, Attachment attachment)
    {
        var slot = new SlotData { Bone = bone, Blend = blend, Attachment = attachment.Name };
        slot.Attachments.Add(attachment);
        data.Slots.Add(slot);
    }

    static Attachment Region(SkeletonData data, string name)
    {
        int id = data.Intern(name);
        return new Attachment { Name = id, Image = id, Kind = AttachmentKind.Region, Width = 30, Height = 20, Offset = new Transform2(2, 3, 15, 1, 1.2, 0, 4) };
    }

    // A fan around the first vertex, every vertex weighted to both bones.
    static Attachment WeightedMesh(SkeletonData data, string name, int count)
    {
        int id = data.Intern(name);
        var weights = new Weight[count][];
        var uvs = new double[2 * count];
        for (int i = 0; i < count; i++)
        {
            double angle = i * 2 * Math.PI / count, share = (i % 5) / 5.0;
            weights[i] = new[]
            {
                new Weight { Bone = 0, X = 40 * Math.Cos(angle), Y = 40 * Math.Sin(angle), W = 1 - share },
                new Weight { Bone = 1, X = 30 * Math.Cos(angle), Y = 30 * Math.Sin(angle), W = share }
            };
            uvs[2 * i] = .5 + .5 * Math.Cos(angle);
            uvs[2 * i + 1] = .5 + .5 * Math.Sin(angle);
        }
        var triangles = new int[3 * (count - 2)];
        for (int i = 0; i < count - 2; i++)
        {
            triangles[3 * i + 1] = i + 1;
            triangles[3 * i + 2] = i + 2;
        }
        return new Attachment { Name = id, Image = id, Kind = AttachmentKind.Mesh, Vertices = new Vertices { Weighted = weights }, Uvs = uvs, Triangles = triangles };
    }

    static int Bits(float value) => BitConverter.SingleToInt32Bits(value);

    static int Pack(float[] c, int i) => Byte(c[i]) | (Byte(c[i + 1]) << 8) | (Byte(c[i + 2]) << 16) | (Byte(c[i + 3]) << 24);

    static int Byte(float v) => v <= 0f ? 0 : v >= 1f ? 255 : (int)(v * 255f + .5f);

    static void Check(bool success, string label)
    {
        if (!success) throw new Exception("MeshBuilder: " + label);
    }
}
