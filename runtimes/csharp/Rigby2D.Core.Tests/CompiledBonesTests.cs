// SPDX-License-Identifier: MIT OR Apache-2.0
// Differential checks of an explicitly shared immutable bone plan. Compare
// with the normal mutable evaluator, not a separately implemented sampler.
// Preserve signed zero and normalize only NaN payloads, as in the main gate.
using System;
using System.Collections.Generic;
using Rigby2D;

static class CompiledBonesTests
{
    static long checks;
    static void Check(bool success, string label)
    {
        checks++;
        if (!success) throw new Exception(label);
    }
    static void Exact(double a, double b, string label)
    {
        Check((double.IsNaN(a) && double.IsNaN(b)) ||
            BitConverter.DoubleToInt64Bits(a) == BitConverter.DoubleToInt64Bits(b),
            label + ": " + a.ToString("R") + " != " + b.ToString("R"));
    }
    static void Compare(SkeletonPose a, SkeletonPose b, string label, bool world)
    {
        for (int i = 0; i < a.Local.Length; i++)
        {
            var x = a.Local[i]; var y = b.Local[i];
            Exact(x.X,y.X,label+" X"); Exact(x.Y,y.Y,label+" Y");
            Exact(x.Rotation,y.Rotation,label+" R");
            Exact(x.ScaleX,y.ScaleX,label+" SX"); Exact(x.ScaleY,y.ScaleY,label+" SY");
            Exact(x.ShearX,y.ShearX,label+" HX"); Exact(x.ShearY,y.ShearY,label+" HY");
            Check(a.Inherit[i]==b.Inherit[i],label+" inherit");
            if (world)
            {
                var p=a.World[i]; var q=b.World[i];
                Exact(p.A,q.A,label+" A"); Exact(p.B,q.B,label+" B");
                Exact(p.C,q.C,label+" C"); Exact(p.D,q.D,label+" D");
                Exact(p.Tx,q.Tx,label+" TX"); Exact(p.Ty,q.Ty,label+" TY");
            }
        }
        for(int i=0;i<a.Color.Length;i++)
            for(int c=0;c<4;c++) Exact(a.Color[i][c],b.Color[i][c],label+" color");
    }
    static SkeletonData Make(int seed, bool exceptional=false)
    {
        var random=new Random(seed);
        var data=new SkeletonData();
        for(int i=0;i<5;i++)
            data.Bones.Add(new BoneData{Parent=i==0?-1:(i-1)/2,
                Setup=new Transform2(i*1.3,-i*.7,15+i,1+i*.07,-.8+i*.03,i*.8,-i*.6)});
        data.Slots.Add(new SlotData{Bone=0,Color=new Color4(.3,.4,.7,.8)});
        for(int a=0;a<4;a++)
        {
            var anim=new SkeletonAnimation{Name="anim"+a,Duration=4};
            data.Animations.Add(anim);
            for(int i=0;i<7;i++)
            {
                // Duplicate bone timelines and empty/invalid bone entries must
                // keep the original ordered application, including partial Lerp.
                var bone=new BoneTimeline{Bone=i==5?1:i==6?-1:i};
                anim.Bones.Add(bone);
                if(i==4 || i==6) continue;
                for(int c=0;c<Channel.Count;c++)
                {
                    if(a!=0 && random.Next(3)==0)continue;
                    int count=1+random.Next(10);
                    for(int k=0;k<count;k++)
                    {
                        double t=(k/2)*.7-.25; // duplicates
                        if(a==1 && k==2)t=3.1; // out of order
                        if(exceptional && a==2 && k==3)t=double.NaN;
                        double[] values={random.NextDouble()*4-2,random.NextDouble()*4-2};
                        if(exceptional && k%4==0)values=new[]{-0.0};
                        if(exceptional && k%5==1)values=new[]{double.PositiveInfinity,double.NaN};
                        Curve curve=k%4==0?Curve.Linear:k%4==1?Curve.Stepped:k%4==2?
                            Curve.Bezier(.82,.1,.13,1.3):
                            Curve.Beziers(new List<double[]>{new[]{.2,.9,.7,-.3},new[]{.8,-.4,.15,1.5}});
                        bone.Channels[c].Add(new Key{Time=t,Values=values,Curve=curve});
                    }
                }
                bone.Inherit.Add(new KeyValuePair<double,Inherit>(.1,Inherit.NoScale));
                bone.Inherit.Add(new KeyValuePair<double,Inherit>(1.2,Inherit.OnlyTranslation));
            }
            var slot=new SlotTimeline{Slot=0};
            slot.Alpha.Add(new Key{Time=0,Values=new[]{.3},Curve=Curve.Linear});
            slot.Alpha.Add(new Key{Time=2,Values=new[]{.9},Curve=Curve.Linear});
            anim.Slots.Add(slot);
        }
        return data;
    }
    static void SampleCampaign(bool exceptional, bool both = false)
    {
        var d=Make(734,exceptional);
        var plan=new CompiledBoneAnimations(d,both);
        var setup=both ? new CompiledSetupPose(d) : null;
        if(both) Check(plan.BezierGroupCount>0, "campaign exercises exact Bezier sharing");
        var p=new SkeletonPose[3];var q=new SkeletonPose[3];
        for(int i=0;i<3;i++){p[i]=new SkeletonPose(d);q[i]=new SkeletonPose(d);q[i].SetCompiledBones(plan);q[i].SetCompiledSetup(setup);}
        var random=new Random(541);
        double[] alphas={0,.17,.499,.5,.75,1,1.5,-.3,double.NaN};
        for(int f=0;f<1200;f++)
        {
            for(int i=0;i<p.Length;i++)
            {
                // Cursors encounter forward playback, backward seeks,
                // duplicates and alternating animations on different poses.
                if(f%7==0){p[i].Reset();q[i].Reset();}
                int a=(f/12+i)%d.Animations.Count;
                double t=f%13==0?-.3:f%11==0?1.15:f%19==0?5:
                    (f%6==0?random.NextDouble()*3:(f%91)*.043+i*.09);
                double alpha=alphas[(f+i*3)%(exceptional?alphas.Length:alphas.Length-1)];
                bool add=(f+i)%3==0;
                p[i].ApplyMode(a,t,alpha,add);
                q[i].ApplyMode(a,t,alpha,add);
                if(!exceptional){p[i].UpdateWorld();q[i].UpdateWorld();}
                Compare(p[i],q[i],"campaign "+exceptional+" frame "+f+" pose "+i,!exceptional);
            }
        }
    }
    static void SnapshotContract()
    {
        var d=Make(19);var captured=Make(19);
        var plan=new CompiledBoneAnimations(d);
        var p=new SkeletonPose(captured);var q=new SkeletonPose(d);q.SetCompiledBones(plan);
        void Pair(int anim,double time,string label)
        {
            p.Reset();q.Reset();p.ApplyMode(anim,time,.75,false);q.ApplyMode(anim,time,.75,false);
            p.ApplyMode(anim,time,.33,true);q.ApplyMode(anim,time,.33,true);
            p.UpdateWorld();q.UpdateWorld();Compare(p,q,label,true);
        }
        Pair(0,.31,"before edits");
        // Mutate the original key arrays and curve points after compilation.
        // The compiled plan must remain independent of every captured object.
        foreach(var b in d.Animations[0].Bones)
        {
            foreach(var keys in b.Channels)
            {
                foreach(var k in keys)
                {
                    k.Time+=1.2;
                    if(k.Values.Length>0)k.Values[0]+=100;
                    if(k.Curve.Points!=null && k.Curve.Points.Length>0)k.Curve.Points[0]=.97;
                }
                keys.Clear();
            }
            b.Inherit.Clear();
        }
        d.Animations[0].Bones.Clear();
        Pair(0,.31,"snapshot retained after public edits");
        // Non-bone keys and setup transforms deliberately stay live. Mirror
        // those edits on the reference skeleton with the old bone timelines.
        d.Bones[0].Setup.X=captured.Bones[0].Setup.X=37;
        d.Animations[0].Slots[0].Alpha[0].Values[0]=captured.Animations[0].Slots[0].Alpha[0].Values[0]=.12;
        Pair(0,.31,"live setup and slot");
        var fresh=Make(123).Animations[0];
        d.Animations.Add(fresh);captured.Animations.Add(fresh);
        Pair(d.Animations.Count-1,.55,"new animation uses live fallback");
        // Attaching another skeleton's plan must fail without changing the
        // current plan. Detachment and recapture must observe public edits.
        bool rejected=false;
        try{q.SetCompiledBones(new CompiledBoneAnimations(captured));}catch(ArgumentException){rejected=true;}
        Check(rejected,"foreign plan rejected");
        Pair(0,.31,"previous plan intact");
        var mutable=new SkeletonPose(d);
        q.SetCompiledBones(null);
        q.Reset();mutable.Reset();q.ApplyMode(0,.31,1,false);mutable.ApplyMode(0,.31,1,false);
        Compare(mutable,q,"detach observes edits",false);
        q.SetCompiledBones(new CompiledBoneAnimations(d));
        q.Reset();mutable.Reset();q.ApplyMode(0,.31,1,false);mutable.ApplyMode(0,.31,1,false);
        Compare(mutable,q,"recapture observes edits",false);
    }

    // Exercise shared read-only plans on multiple worker threads. Each worker
    // owns its pose and sampling scratch; the source skeleton stays unchanged.
    static void SharingAndAllocation(bool both = false)
    {
        var data = Make(441);
        var plan = new CompiledBoneAnimations(data,both);
        var setup = both ? new CompiledSetupPose(data) : null;
        Check(plan.SharedGridCount > 0, "the test rig exercises shared time grids");
        var poses = new SkeletonPose[8];
        var references = new SkeletonPose[poses.Length];
        for (int i = 0; i < poses.Length; i++)
        {
            references[i] = new SkeletonPose(data);
            poses[i] = new SkeletonPose(data);
            Check(poses[i].CompiledBones == null, "normal evaluation is the default");
            poses[i].SetCompiledBones(plan);
            poses[i].SetCompiledSetup(setup);
            Check(ReferenceEquals(poses[i].CompiledSetup,setup), "shared setup identity");
            Check(ReferenceEquals(poses[i].CompiledBones, plan), "shared plan identity");
        }

        void Replay(SkeletonPose pose, int offset)
        {
            for (int f = 0; f < 240; f++)
            {
                pose.Reset();
                int animation = (f / 30 + offset) % data.Animations.Count;
                double time = ((f + offset * 17) % 120) / 30.0;
                pose.ApplyMode(animation, time, .73, false);
                pose.ApplyMode((animation + 1) % data.Animations.Count, time * .8, .25, true);
                pose.UpdateWorld();
            }
        }

        System.Threading.Tasks.Parallel.For(0, poses.Length, i => Replay(poses[i], i));
        for (int i = 0; i < poses.Length; i++)
        {
            Replay(references[i], i);
            Compare(references[i], poses[i], "independent worker pose " + i, true);
        }

        // All cursors and scratch windows have already been allocated. Do not
        // include test assertion strings, thread scheduling or event queues in
        // the steady-state measurement of direct pose evaluation.
        Replay(poses[0], 0);
        long before = GC.GetAllocatedBytesForCurrentThread();
        for (int i = 0; i < 8; i++) Replay(poses[0], i);
        long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
        Check(allocated == 0, "compiled pose evaluation allocated " + allocated + " bytes");
    }

    internal static void Run()
    {
        checks = 0;
        SampleCampaign(false);
        SampleCampaign(true);
        SnapshotContract();
        SharingAndAllocation();
        long baselineChecks=checks;
        SampleCampaign(false,true);
        SampleCampaign(true,true);
        SharingAndAllocation(true);
        var d=Make(1);
        var pose=new SkeletonPose(d);
        var setup=new CompiledSetupPose(d);
        pose.SetCompiledSetup(setup);
        double previous=d.Bones[0].Setup.X;
        d.Bones[0].Setup.X=37;
        pose.Reset();
        Exact(previous,pose.Local[0].X,"captured setup stays immutable");
        pose.SetCompiledSetup(null);
        pose.Reset();
        Exact(37,pose.Local[0].X,"detaching observes edited setup");
        bool rejected=false;
        try { pose.SetCompiledSetup(new CompiledSetupPose(Make(2))); }
        catch(ArgumentException) { rejected=true; }
        Check(rejected && pose.CompiledSetup==null,"foreign setup rejected");
        Console.WriteLine("PASS: " + (checks-baselineChecks) + " additional combined-option checks");
        Console.WriteLine("PASS: " + checks + " compiled bone differential checks");
    }
}
