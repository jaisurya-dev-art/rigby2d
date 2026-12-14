// SPDX-License-Identifier: MIT OR Apache-2.0
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
#if RIGBY_MONOGAME
using Rigby2D.MonoGame;
#else
using Rigby2D.Fna;
#endif

static class NarrowTests
{
    public static void Run(Action<bool,string> check)
    {
        const int n = 70000;
        var vertices = new RigbyVertex[n];
        for (int i = 0; i < n; i++)
            vertices[i] = new RigbyVertex { Position = new Vector3(i, -i, i * .125f),
                Light = new Color { PackedValue = unchecked((uint)(i * 1234567)) },
                Dark = new Color { PackedValue = unchecked((uint)(i * 3456789)) },
                TextureCoordinate = new Vector2(i * .03125f, -i * .0625f) };
        var narrow = new short[] { 0,1,2,2,1,0 };
        var wide = new List<int>();
        // Non-monotonic permutation, duplicates, degenerate triangles and
        // repeated old vertices across the partition boundary.
        for (int i = 0; i < n - 2; i += 3)
        {
            wide.Add((i * 31) % n); wide.Add(((i+1) * 31) % n); wide.Add(((i+2) * 31) % n);
            if (i % 3000 == 0) { wide.Add(0);wide.Add(0);wide.Add((i*31)%n); }
        }
        wide.Add(69999);wide.Add(0);wide.Add(69999);
        var wideArray = wide.ToArray();
        var commands = new[] {
            new RigbyDrawCommand { BaseVertex=10,NumVertices=3,StartIndex=0,IndexCount=3,World=1,Sampler=SamplerState.PointClamp,Blend=BlendState.AlphaBlend,Pma=false },
            new RigbyDrawCommand { BaseVertex=0,NumVertices=n,StartIndex=0,IndexCount=wideArray.Length,Wide=true,World=2,Sampler=SamplerState.LinearClamp,Blend=BlendState.Additive,Pma=true },
            new RigbyDrawCommand { BaseVertex=500,NumVertices=3,StartIndex=3,IndexCount=3,World=3,Sampler=SamplerState.PointWrap,Blend=BlendState.Opaque,Pma=false },
        };
        var p = new RigbyNarrower<RigbyDrawCommand>();
        p.Convert(vertices,narrow,wideArray,commands,commands.Length);
        check(p.CommandCount>=4,"real multi-chunk partition");
        check(p.IndexCount==wideArray.Length+6,"every index retained");
        var expected = new List<int> { 10,11,12 };
        expected.AddRange(wideArray);expected.Add(502);expected.Add(501);expected.Add(500);
        int k=0;
        var sourceWords = MemoryMarshal.Cast<RigbyVertex,int>(vertices.AsSpan());
        var outputWords = MemoryMarshal.Cast<RigbyVertex,int>(p.Vertices.AsSpan());
        for(int i=0;i<p.CommandCount;i++)
        {
            var c=p.Commands[i];
            var old=commands[i==0?0:i==p.CommandCount-1?2:1];
            check(!c.Wide && c.NumVertices<=65535 && c.IndexCount%3==0,"valid narrow chunk");
            check(c.World==old.World&&c.Pma==old.Pma&&ReferenceEquals(c.Blend,old.Blend)&&ReferenceEquals(c.Sampler,old.Sampler),"material and world unchanged");
            bool equal=true;
            for(int j=0;j<c.IndexCount;j++,k++)
            {
                int mapped=unchecked((ushort)p.Indices[c.StartIndex+j]);
                if(mapped>=c.NumVertices||mapped==65535||k>=expected.Count){equal=false;continue;}
                int offset=(c.BaseVertex+mapped)*7,source=expected[k]*7;
                if(!outputWords.Slice(offset,7).SequenceEqual(sourceWords.Slice(source,7)))equal=false;
            }
            check(equal,"all triangle vertices exact and in order");
        }
        check(k==expected.Count,"triangle stream complete");
        // Warm both dictionary and arrays, then verify the reusable conversion.
        for(int i=0;i<5;i++)p.Convert(vertices,narrow,wideArray,commands,commands.Length);
        long before=GC.GetAllocatedBytesForCurrentThread();
        for(int i=0;i<10;i++)p.Convert(vertices,narrow,wideArray,commands,commands.Length);
        long bytes=GC.GetAllocatedBytesForCurrentThread()-before;
        check(bytes==0,"partition conversion steady-state allocation");
        Console.WriteLine($"        {n} source vertices, {p.VertexCount} packed vertices, {p.CommandCount} commands, {p.IndexCount} indices, {bytes} bytes/10 conversions");
    }
}
