// SPDX-License-Identifier: MIT OR Apache-2.0
// Compare frozen geometry and commands to the mutable renderer, including
// source edits, live page tables, exact packed words and 16/32-bit indices.
// No graphics device is required by these regression tests.
using System;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using Rigby2D;
#if RIGBY_MONOGAME
using Rigby2D.MonoGame;
#else
using Rigby2D.Fna;
#endif
static class FrozenMeshTests
{
    static int checks;
    static void Check(bool b,string why)
    {
        checks++;
        if(!b)throw new Exception(why);
    }
    static void Expect<T>(Action a) where T:Exception
    {
        try{a();}catch(T){checks++;return;}
        throw new Exception("Expected "+typeof(T).Name);
    }
    static Texture2D Fake()
    {
        var t=(Texture2D)RuntimeHelpers.GetUninitializedObject(typeof(Texture2D));
        GC.SuppressFinalize(t);
        return t;
    }
    static RigbyCharacter Setup(RigbySkeleton s)
    {
        var c=new RigbyCharacter(s);c.Pose.Reset();c.Pose.UpdateWorld();c.Mesh.Build(c.Pose,s.Lookup,c.Tint);
        return c;
    }
    static void Add(RigbyBatcher b,MeshBuilder m,RigbySkeleton s,Matrix w,SamplerState sampler=null,BlendState blend=null)
        =>b.Add(m,s.Pages,s.PremultipliedAlpha,s.Samplers,sampler,blend,w,w==Matrix.Identity);
    static void Same<T>(T[] a,int na,T[] b,int nb,string why) where T:unmanaged
        =>Check(na==nb&&MemoryMarshal.AsBytes(a.AsSpan(0,na)).SequenceEqual(MemoryMarshal.AsBytes(b.AsSpan(0,nb))),why);
    static void Compare(RigbyBatcher a,RigbyBatcher b,string where)
    {
        Same(a.Vertices,a.VertexCount,b.Vertices,b.VertexCount,where+" vertex words");
        Same(a.Indices,a.IndexCount,b.Indices,b.IndexCount,where+" narrow indices");
        Same(a.WideIndices,a.WideIndexCount,b.WideIndices,b.WideIndexCount,where+" wide indices");
        Same(a.Worlds,a.WorldCount,b.Worlds,b.WorldCount,where+" worlds");
        Check(a.CommandCount==b.CommandCount,where+" command count");
        for(int i=0;i<a.CommandCount;i++)
        {
            var x=a.Commands[i];var y=b.Commands[i];
            Check(ReferenceEquals(x.Texture,y.Texture)&&ReferenceEquals(x.Sampler,y.Sampler)&&ReferenceEquals(x.Blend,y.Blend)&&
                x.Pma==y.Pma&&x.Wide==y.Wide&&x.BaseVertex==y.BaseVertex&&x.NumVertices==y.NumVertices&&
                x.StartIndex==y.StartIndex&&x.IndexCount==y.IndexCount&&x.World==y.World,where+" command "+i);
        }
    }
    static void Packet(RigbyFrozenMesh f,MeshBuilder original)
    {
        var p=f.PrepareGpu();
        Check(p.Vertices.Length==original.VertexCount,"GPU packet vertex count");
        Check(MemoryMarshal.AsBytes(p.Vertices.AsSpan()).SequenceEqual(MemoryMarshal.AsBytes(original.Interleaved.AsSpan(0,original.VertexCount*7))),"GPU packet exact words");
        var expected=new List<int>();var actual=new List<int>();int d=0;
        foreach(var b in original.Batches)
        {
            int n=b.IndexCount-b.IndexCount%3;if(n==0)continue;
            var draw=p.Draws[d++];
            Check(draw.Page==b.Page&&draw.Blend==b.Blend&&draw.Count==n,"GPU packet page/blend/order");
            for(int j=0;j<n;j++)
            {
                expected.Add(original.Indices[b.IndexStart+j]);
                actual.Add(draw.BaseVertex+(draw.Wide?p.Wide[draw.Start+j]:(ushort)p.Narrow[draw.Start+j]));
            }
        }
        Check(d==p.Draws.Length&&expected.SequenceEqual(actual),"GPU packet triangles unchanged");
    }
    static MeshBuilder Copy(MeshBuilder m)
    {
        var n=new MeshBuilder{Interleave=true,VertexCount=m.VertexCount,IndexCount=m.IndexCount,
            Interleaved=m.Interleaved.Take(m.VertexCount*7).ToArray(),Indices=m.Indices.Take(m.IndexCount).ToArray(),
            MinX=m.MinX,MinY=m.MinY,MaxX=m.MaxX,MaxY=m.MaxY};
        n.Batches.AddRange(m.Batches);return n;
    }
    static void AssetTest(RigbySkeleton s)
    {
        var c=Setup(s);var original=Copy(c.Mesh);
        var frozen=RigbyFrozenMesh.Capture(c);Packet(frozen,original);
        Check(frozen.VertexCount==original.VertexCount&&frozen.IndexCount==original.IndexCount,"capture counts");
        // Mutating and rebuilding the source cannot invalidate the frozen plan.
        if(c.Mesh.VertexCount>0)c.Mesh.Interleaved[0]=unchecked((int)0xdeadbeef);
        if(c.Mesh.IndexCount>0)c.Mesh.Indices[0]=-1;
        c.Mesh.Batches.Clear();
        if(s.Data.Animations.Count>0)c.State.SetAnimation(s.Data,0,s.Data.Animations[0].Name,true,0);
        c.Update(.37);
        Packet(frozen,original);
        var a=new RigbyBatcher();var b=new RigbyBatcher();
        var matrices=new[]{Matrix.Identity,Matrix.CreateTranslation(3,-7,.25f),Matrix.CreateScale(-.7f,1.3f,1f)*Matrix.CreateRotationZ(.4f)*Matrix.CreateTranslation(10,20,0)};
        foreach(int limit in new[]{0,256,int.MaxValue})
        {
            a.CpuTransformLimit=b.CpuTransformLimit=limit;
            foreach(bool change in new[]{false,true})
            {
                // Capture borrows page tables. Missing/replaced pages and
                // sampler/alpha changes must use live data, not cached state.
                var old=s.Pages[0];var oldPma=s.PremultipliedAlpha[0];var oldSampler=s.Samplers[0];
                if(change){s.Pages[0]=null;s.PremultipliedAlpha[0]=!oldPma;s.Samplers[0]=SamplerState.PointClamp;}
                try{
                    a.Clear();b.Clear();
                    for(int i=0;i<20;i++)
                    {
                        var w=matrices[i%3];var sampler=i%2==0?SamplerState.LinearClamp:null;
                        var blend=i%5==0?RigbyRenderer.BlendStateFor(Rigby2D.Blend.Additive):null;
                        Add(a,original,s,w,sampler,blend);frozen.Record(b,sampler,blend,w,w==Matrix.Identity);
                        // Interleave dynamic records so command boundaries and
                        // ordering across both paths are tested as well.
                        Add(a,c.Mesh,s,w);Add(b,c.Mesh,s,w);
                    }
                    Compare(a,b,"asset mix "+limit+" "+change);
                    if(change){s.Pages[0]=Fake();a.Clear();b.Clear();Add(a,original,s,Matrix.Identity);frozen.Record(b,null,null,Matrix.Identity,true);Compare(a,b,"replaced page");}
                }finally{s.Pages[0]=old;s.PremultipliedAlpha[0]=oldPma;s.Samplers[0]=oldSampler;}
            }
        }
    }
    static void Special(RigbySkeleton s)
    {
        // A wide batch uses local 32-bit indices; later narrow batches keep
        // their own independent base vertex and 16-bit index offset.
        var m=new MeshBuilder{Interleave=true,VertexCount=70000,IndexCount=9,
            Interleaved=new int[70000*7],Indices=new[]{0,69999,1,65536,65537,65538,8,9,10}};
        m.Interleaved[0]=unchecked((int)0x80000000);m.Interleaved[1]=unchecked((int)0x7fc01234);
        m.Interleaved[3]=unchecked((int)0xff11aaff);m.Interleaved[6]=unchecked((int)0xff332211);
        m.Batches.Add(new MeshBatch{Page=0,IndexStart=0,IndexCount=3});
        m.Batches.Add(new MeshBatch{Page=0,IndexStart=3,IndexCount=3,Blend=Rigby2D.Blend.Additive});
        m.Batches.Add(new MeshBatch{Page=0,IndexStart=6,IndexCount=3,Blend=Rigby2D.Blend.Screen});
        var f=RigbyFrozenMesh.Capture(s,m);Packet(f,m);
        var a=new RigbyBatcher();var b=new RigbyBatcher();
        Add(a,m,s,Matrix.Identity);f.Record(b,null,null,Matrix.Identity,true);Compare(a,b,"wide");
        var empty=new MeshBuilder{Interleave=true};
        var e=RigbyFrozenMesh.Capture(s,empty);Packet(e,empty);
        a.Clear();b.Clear();Add(a,empty,s,Matrix.Identity);e.Record(b,null,null,Matrix.Identity,true);Compare(a,b,"empty");
        m.Indices[0]=-1;Expect<ArgumentException>(()=>RigbyFrozenMesh.Capture(s,m));
        m.Indices[0]=0;m.VertexCount=70001;Expect<ArgumentException>(()=>RigbyFrozenMesh.Capture(s,m));
        m.VertexCount=70000;m.Interleave=false;Expect<ArgumentException>(()=>RigbyFrozenMesh.Capture(s,m));
        // A device-less renderer can record the CPU snapshot; lifecycle errors
        // must match its mutable mesh overload. End fails at the GPU boundary.
        var r=new RigbyRenderer();
        Expect<InvalidOperationException>(()=>r.DrawFrozen(f,Matrix.Identity));
        r.Begin(Matrix.Identity);r.DrawFrozen(e,Matrix.Identity);r.End();
        r.Dispose();Expect<ObjectDisposedException>(()=>r.DrawFrozen(f,Matrix.Identity));
    }
    static void CheckGroup(RigbyFrozenGroup g,RigbyBatcher expected,string why)
    {
        var actual=new RigbyBatcher{
            Vertices=g.Vertices,VertexCount=g.VertexCount,
            Indices=g.Narrow,IndexCount=g.Narrow.Length,
            WideIndices=g.Wide,WideIndexCount=g.Wide.Length,
            Commands=g.Commands,CommandCount=g.DrawCount
        };
        Compare(expected,actual,why);
    }

    static void GroupTest(RigbySkeleton s)
    {
        var c=Setup(s);var frozen=RigbyFrozenMesh.Capture(c);
        var other=new RigbySkeleton(s.Data,s.Atlas,s.Pages.Select(p=>Fake()).ToArray(),false);
        var different=RigbyFrozenMesh.Capture(other,c.Mesh);
        var entries=new List<RigbyFrozenInstance>();
        var expected=new RigbyBatcher{CpuTransformLimit=int.MaxValue};
        for(int i=0;i<100;i++)
        {
            // Different texture tables, PMA flags, blends and samplers create
            // real ordered command boundaries; do not globally sort by state.
            var source=i%7==3?other:s;
            var snapshot=i%7==3?different:frozen;
            source.PremultipliedAlpha[0]=i%4!=0;
            var w=i==0?Matrix.Identity:Matrix.CreateScale(i%2==0?-.8f:1.2f,.9f,1f)*Matrix.CreateRotationZ(i*.025f)*Matrix.CreateTranslation(i*3,i%9,-.05f*i);
            var sampler=i%5==1?SamplerState.PointClamp:null;
            var blend=i%5==2?RigbyRenderer.BlendStateFor(Rigby2D.Blend.Multiply):null;
            // Each snapshot borrows a live page table. Keep the final state
            // fixed for the reference and the bake below.
            entries.Add(new RigbyFrozenInstance(snapshot,w,sampler,blend));
        }
        foreach(var e in entries)Add(expected,c.Mesh,e.Mesh.Skeleton,e.Placement,e.SamplerOverride,e.BlendOverride);
        var group=RigbyFrozenGroup.Bake(entries);
        CheckGroup(group,expected,"mixed ordered group");
        Check(group.BufferBytes==(long)expected.VertexCount*28+(long)expected.IndexCount*2+(long)expected.WideIndexCount*4,"group byte count");
        Check(group.HasFiniteBounds&&group.Min.X<=group.Max.X&&group.Min.Y<=group.Max.Y&&group.Min.Z<=group.Max.Z,"group bounds");
        var old=other.Pages[0];other.Pages[0]=null;
        try{
            CheckGroup(group,expected,"baked material references unchanged");
            var missing=RigbyFrozenGroup.Bake(entries);
            var refMissing=new RigbyBatcher{CpuTransformLimit=int.MaxValue};
            foreach(var e in entries)Add(refMissing,c.Mesh,e.Mesh.Skeleton,e.Placement,e.SamplerOverride,e.BlendOverride);
            CheckGroup(missing,refMissing,"missing page at bake time");
        }finally{other.Pages[0]=old;}
        // One repeated material: force a narrow split at exactly the renderer's
        // existing reach limit, without converting all indices to 32-bit.
        var many=Enumerable.Range(0,100).Select(i=>new RigbyFrozenInstance(frozen,Matrix.CreateTranslation(i,0,0))).ToArray();
        expected.Clear();
        foreach(var e in many)Add(expected,c.Mesh,s,e.Placement);
        var repeated=RigbyFrozenGroup.Bake(many);
        CheckGroup(repeated,expected,"repeated narrow group");
        int triangles=0;
        foreach(var cmd in repeated.Commands){Check(!cmd.Wide,"ordinary batches stay narrow");triangles+=cmd.IndexCount/3;}
        Check(triangles==100*c.Mesh.IndexCount/3,"repeated group triangles");
        Console.WriteLine($"group vertices={repeated.VertexCount} bytes={repeated.BufferBytes} commands={repeated.DrawCount}");

        var wide=new MeshBuilder{Interleave=true,VertexCount=70000,IndexCount=9,
            Interleaved=new int[70000*7],Indices=new[]{0,69999,1,65536,65537,65538,8,9,10}};
        wide.Batches.Add(new MeshBatch{Page=0,IndexStart=0,IndexCount=3});
        wide.Batches.Add(new MeshBatch{Page=0,IndexStart=3,IndexCount=3,Blend=Rigby2D.Blend.Additive});
        wide.Batches.Add(new MeshBatch{Page=0,IndexStart=6,IndexCount=3});
        var wideGroup=RigbyFrozenGroup.Bake(new[]{new RigbyFrozenInstance(RigbyFrozenMesh.Capture(s,wide),Matrix.Identity)});
        expected.Clear();Add(expected,wide,s,Matrix.Identity);CheckGroup(wideGroup,expected,"mixed wide and narrow");
        Check(wideGroup.Wide.Length==3&&wideGroup.Narrow.Length==6,"wide/narrow split");
        var empty=RigbyFrozenGroup.Bake(Array.Empty<RigbyFrozenInstance>());
        Check(empty.VertexCount==0&&empty.DrawCount==0&&empty.BufferBytes==0&&!empty.HasFiniteBounds,"empty group");
        Expect<ArgumentException>(()=>RigbyFrozenGroup.Bake(new[]{default(RigbyFrozenInstance)}));
        Expect<ArgumentException>(()=>RigbyFrozenGroup.Bake(new[]{new RigbyFrozenInstance(frozen,Matrix.CreatePerspectiveFieldOfView(1,1,.1f,100))}));
        var oldSampler=s.Samplers[0];s.Samplers[0]=null;
        try{Expect<ArgumentException>(()=>RigbyFrozenGroup.Bake(many));}
        finally{s.Samplers[0]=oldSampler;}
        wide.Interleaved[0]=unchecked((int)0x7fc00000);
        var invalidBounds=RigbyFrozenGroup.Bake(new[]{new RigbyFrozenInstance(RigbyFrozenMesh.Capture(s,wide),Matrix.Identity)});
        Check(!invalidBounds.HasFiniteBounds,"nonfinite bounds must not be used for culling");
        // Negative control: alter one copied index after Bake. Our exact
        // comparison must catch corruption of the packet, not only its sizes.
        if(repeated.Narrow.Length>0){
            expected.Clear();foreach(var e in many)Add(expected,c.Mesh,s,e.Placement);
            repeated.Narrow[0]^=1;bool caught=false;
            try{CheckGroup(repeated,expected,"mutant");}catch(Exception){caught=true;}
            repeated.Narrow[0]^=1;Check(caught,"mutant detected");
        }
    }

    internal static void Run(RigbySkeleton skeleton)
    {
        checks = 0;
        AssetTest(skeleton);
        Special(skeleton);
        GroupTest(skeleton);
        Console.WriteLine($"        frozen mesh and group: {checks} exact checks");
    }
}
