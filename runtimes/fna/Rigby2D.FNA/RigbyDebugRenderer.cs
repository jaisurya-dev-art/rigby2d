// SPDX-License-Identifier: MIT OR Apache-2.0
using System;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame
#else
namespace Rigby2D.Fna
#endif
{
    /// <summary>Optional skeleton overlay. Draw outside RigbyRenderer.Begin/End, or after Flush.
    /// Uses the evaluated pose, never advances animation. Owns only its BasicEffect.
    /// Changes graphics states like the normal renderer; the caller sets its next pass states.</summary>
    public sealed class RigbyDebugRenderer : IDisposable
    {
        readonly GraphicsDevice device;
        readonly BasicEffect effect;
        VertexPositionColor[] lines = new VertexPositionColor[128];
        int count;
        bool disposed;
        public Color BoneColor = new Color(255, 210, 80);
        public Color LinkColor = new Color(100, 180, 255);
        public Color XAxisColor = Color.Red;
        public Color YAxisColor = Color.Lime;
        public bool ShowLinks = true;
        public bool ShowAxes = true;
        public float AxisLength = 8f;
        public int LineCount { get; private set; }

        public RigbyDebugRenderer(GraphicsDevice device)
        {
            this.device = device ?? throw new ArgumentNullException(nameof(device));
            effect = new BasicEffect(device) { VertexColorEnabled = true, TextureEnabled = false };
        }

        public void Draw(RigbyCharacter character, Matrix world, Matrix viewProjection)
        {
            if (character == null) throw new ArgumentNullException(nameof(character));
            Draw(character.Skeleton.Data, character.Pose, world, viewProjection);
        }

        /// <summary>Draws bones, parent connections and local axes from an evaluated pose.
        /// AxisLength is in skeleton units. The supplied world can include Z for 2.5D.</summary>
        public void Draw(SkeletonData data, SkeletonPose pose, Matrix world, Matrix viewProjection)
        {
            if (disposed) throw new ObjectDisposedException(nameof(RigbyDebugRenderer));
            if (data == null) throw new ArgumentNullException(nameof(data));
            if (pose == null) throw new ArgumentNullException(nameof(pose));
            if (pose.World.Length != data.Bones.Count) throw new ArgumentException("Pose and skeleton bone counts differ.");
            count = 0;
            int needed = checked(data.Bones.Count * 8);
            if (lines.Length < needed) Array.Resize(ref lines, needed);
            for (int i = 0; i < data.Bones.Count; i++)
            {
                var b = data.Bones[i];
                var m = pose.World[i];
                var origin = new Vector3((float)m.Tx, (float)m.Ty, 0);
                if (b.Length != 0) Line(origin, new Vector3((float)(m.Tx + m.A*b.Length), (float)(m.Ty + m.B*b.Length),0), BoneColor);
                if (ShowLinks && b.Parent >= 0)
                {
                    var p = pose.World[b.Parent];
                    Line(new Vector3((float)p.Tx,(float)p.Ty,0),origin,LinkColor);
                }
                if (ShowAxes)
                {
                    Line(origin, new Vector3((float)(m.Tx+m.A*AxisLength),(float)(m.Ty+m.B*AxisLength),0), XAxisColor);
                    Line(origin, new Vector3((float)(m.Tx+m.C*AxisLength),(float)(m.Ty+m.D*AxisLength),0), YAxisColor);
                }
            }
            LineCount = count / 2;
            if (count == 0) return;
            device.BlendState = BlendState.AlphaBlend;
            device.DepthStencilState = DepthStencilState.None;
            device.RasterizerState = RasterizerState.CullNone;
            effect.World = world;
            effect.View = Matrix.Identity;
            effect.Projection = viewProjection;
            effect.CurrentTechnique.Passes[0].Apply();
            // Reach limits the size of one primitive submission; lines stay whole.
            for (int start = 0; start < count; start += 60000)
                device.DrawUserPrimitives(PrimitiveType.LineList, lines, start, Math.Min(60000, count-start)/2);
        }

        void Line(Vector3 a, Vector3 b, Color c)
        {
            lines[count++] = new VertexPositionColor(a,c);
            lines[count++] = new VertexPositionColor(b,c);
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            effect.Dispose();
        }
    }
}
