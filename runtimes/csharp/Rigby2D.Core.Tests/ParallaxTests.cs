// SPDX-License-Identifier: MIT OR Apache-2.0
using System;
using System.Collections.Generic;
using Rigby2D;

static class ParallaxTests
{
    internal static void Run()
    {
        var d=new SkeletonData();
        d.Bones.Add(new BoneData { Name="root", Parent=-1 });
        d.Bones.Add(new BoneData { Name="camera", Parent=0, Setup=new Transform2(10,0,0,1,1,0,0) });
        d.Bones.Add(new BoneData { Name="layer", Parent=0, Setup=new Transform2(2,0,0,1,1,0,0) });
        d.Bones.Add(new BoneData { Name="child", Parent=2, Setup=new Transform2(3,0,0,1,1,0,0) });
        var scene=new SceneData();
        scene.Focal=1000;
        scene.Depth.Add(new KeyValuePair<string,double>("layer",100));
        scene.Depth.Add(new KeyValuePair<string,double>("layer",400));
        scene.Depth.Add(new KeyValuePair<string,double>("layer",0));
        scene.Depth.Add(new KeyValuePair<string,double>("missing",500));
        var pose=new SkeletonPose(d);
        void Step()
        {
            pose.Reset(); pose.UpdateWorld(); scene.ApplyParallax(d,pose,true,0,0);
        }
        Step();
        double x=2+10*(1-SceneData.DepthFactor(400,1000));
        if(pose.World[2].Tx!=x || pose.World[3].Tx!=x+3 || pose.World[1].Tx!=10)
            throw new Exception("Parallax order, duplicate depth or child transform");
        for(int i=0;i<100;i++) Step();
        long before=GC.GetAllocatedBytesForCurrentThread();
        for(int i=0;i<1000;i++) Step();
        long bytes=GC.GetAllocatedBytesForCurrentThread()-before;
        if(bytes!=0) throw new Exception("Parallax allocated "+bytes+" bytes");
        Console.WriteLine("PASS: parallax ordering, child transforms, 1000 zero-allocation frames");
    }
}
