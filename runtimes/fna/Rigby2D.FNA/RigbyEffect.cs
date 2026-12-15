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

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame
#else
namespace Rigby2D.Fna
#endif
{
    public sealed class RigbyEffect : Effect
    {
        static string ResourceName()
        {
#if RIGBY_MONOGAME
            // Use the public platform API, not OS names or private reflection.
            var backend = global::MonoGame.Framework.Utilities.PlatformInfo.GraphicsBackend;
            switch (backend)
            {
                case global::MonoGame.Framework.Utilities.GraphicsBackend.OpenGL:
                    return "Rigby2D.MonoGame.RigbySkeleton.OpenGL.mgfxo";
                case global::MonoGame.Framework.Utilities.GraphicsBackend.DirectX:
                    return "Rigby2D.MonoGame.RigbySkeleton.DirectX_11.mgfxo";
                default:
                    throw new NotSupportedException($"No Rigby2D effect is available for MonoGame backend '{backend}'.");
            }
#else
            return "Rigby2D.Fna.RigbySkeleton.fxb";
#endif
        }

        readonly EffectParameter worldViewProjection, texture, pma;

        public RigbyEffect(GraphicsDevice device) : base(device, LoadBytecode())
        {
            worldViewProjection = Parameters["WorldViewProjection"];
            texture = Parameters["Texture"];
            pma = Parameters["Pma"];
        }

        static byte[] LoadBytecode()
        {
            string resourceName = ResourceName();
            using (Stream stream = typeof(RigbyEffect).Assembly.GetManifestResourceStream(resourceName))
            {
                if (stream == null) throw new InvalidOperationException($"The embedded effect '{resourceName}' is missing: rebuild the runtime with its compiled shader.");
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
