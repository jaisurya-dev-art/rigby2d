// SPDX-License-Identifier: MIT OR Apache-2.0
// The skeleton effect: two-color tint, pages with premultiplied or straight alpha, premultiplied
// output. Compiled from Shaders/RigbySkeleton.fx (fx_2_0) and embedded in the assembly, so games
// need no content pipeline. RigbyRenderer creates and owns one; create your own to draw
// RigbyVertex geometry by hand.
//
//   var effect = new RigbyEffect(GraphicsDevice);
//   effect.WorldViewProjection = world * view * projection;
//   effect.Texture = page; effect.PremultipliedAlpha = true;
//   effect.CurrentTechnique.Passes[0].Apply();

using System;
using System.IO;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;

namespace Rigby2D.Fna
{
    public sealed class RigbyEffect : Effect
    {
        const string ResourceName = "Rigby2D.Fna.RigbySkeleton.fxb";

        readonly EffectParameter worldViewProjection, texture, pma;

        public RigbyEffect(GraphicsDevice device) : base(device, LoadBytecode())
        {
            worldViewProjection = Parameters["WorldViewProjection"];
            texture = Parameters["Texture"];
            pma = Parameters["Pma"];
        }

        static byte[] LoadBytecode()
        {
            using (Stream stream = typeof(RigbyEffect).Assembly.GetManifestResourceStream(ResourceName))
            {
                if (stream == null) throw new InvalidOperationException($"The embedded effect '{ResourceName}' is missing: rebuild Rigby2D.FNA (Shaders/RigbySkeleton.fxb must exist).");
                var bytes = new byte[stream.Length];
                int read = 0;
                while (read < bytes.Length)
                {
                    int r = stream.Read(bytes, read, bytes.Length - read);
                    if (r <= 0) throw new EndOfStreamException("The embedded effect is truncated.");
                    read += r;
                }
                return bytes;
            }
        }

        /// <summary>World × view × projection, applied to every vertex.</summary>
        public Matrix WorldViewProjection
        {
            get => worldViewProjection.GetValueMatrix();
            set => worldViewProjection.SetValue(value);
        }

        /// <summary>The atlas page, sampled through sampler 0.</summary>
        public Texture2D Texture
        {
            get => texture.GetValueTexture2D();
            set => texture.SetValue(value);
        }

        /// <summary>True when the page stores premultiplied color (the atlas's "pma: true").</summary>
        public bool PremultipliedAlpha
        {
            get => pma.GetValueSingle() > 0.5f;
            set => pma.SetValue(value ? 1f : 0f);
        }
    }
}
