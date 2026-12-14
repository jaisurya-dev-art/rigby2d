// SPDX-License-Identifier: MIT OR Apache-2.0
#if RIGBY_MONOGAME
using System;
using System.Runtime.CompilerServices;
using Microsoft.Xna.Framework.Graphics;

namespace Rigby2D.MonoGame
{
    // MonoGame binds non-default states to one GraphicsDevice and disposes
    // them with that device. Never bind our shared CPU material descriptors.
    // The weak key lets the cache follow the device lifetime; bound resources
    // are owned by the device, not by an individual renderer or frozen group.
    internal sealed class RigbyDeviceStates
    {
        static readonly ConditionalWeakTable<GraphicsDevice, RigbyDeviceStates> cache =
            new ConditionalWeakTable<GraphicsDevice, RigbyDeviceStates>();
        readonly BlendState[] blends = new BlendState[4];
        readonly SamplerState[] samplers = new SamplerState[16];

        public static RigbyDeviceStates For(GraphicsDevice device)
            => cache.GetValue(device, _ => new RigbyDeviceStates());

        public BlendState Blend(BlendState descriptor)
        {
            int key;
            Rigby2D.Blend mode;
            if (ReferenceEquals(descriptor, RigbyBatcher.Normal)) { key = 0; mode = Rigby2D.Blend.Normal; }
            else if (ReferenceEquals(descriptor, RigbyBatcher.Additive)) { key = 1; mode = Rigby2D.Blend.Additive; }
            else if (ReferenceEquals(descriptor, RigbyBatcher.Multiply)) { key = 2; mode = Rigby2D.Blend.Multiply; }
            else if (ReferenceEquals(descriptor, RigbyBatcher.Screen)) { key = 3; mode = Rigby2D.Blend.Screen; }
            else return descriptor;
            var state = blends[key];
            if (state == null || state.IsDisposed)
                blends[key] = state = RigbyBatcher.CreateBlend(mode);
            return state;
        }

        public SamplerState Sampler(SamplerState descriptor)
        {
            int key = RigbySkeleton.SharedSamplerKey(descriptor);
            if (key < 0) return descriptor; // built-in or caller-owned override
            var state = samplers[key];
            if (state == null || state.IsDisposed)
                samplers[key] = state = RigbySkeleton.CreateSharedSampler(key);
            return state;
        }
    }
}
#endif
