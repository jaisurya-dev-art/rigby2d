// SPDX-License-Identifier: MIT OR Apache-2.0
// The vertex the FNA runtime draws: the same 28 bytes as one vertex of MeshBuilder's interleaved
// output, so the core's buffer is copied to the GPU as it is, with no per-field conversion.
//
//   var mesh = new MeshBuilder { Interleave = true };   // RigbyCharacter sets this for you
//   // mesh.Interleaved holds MeshBuilder.InterleavedStride words per RigbyVertex

using System.Runtime.InteropServices;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame
#else
namespace Rigby2D.Fna
#endif
{
    /// <summary>
    /// Position (x, y, z), light color (RGBA8, straight alpha), texture coordinate, dark color (RGBA8;
    /// alpha is 255 when the slot has a dark color, 0 otherwise). Matches MeshBuilder.Interleaved.
    /// </summary>
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct RigbyVertex : IVertexType
    {
        public Vector3 Position;
        public Color Light;
        public Vector2 TextureCoordinate;
        public Color Dark;

        /// <summary>Bytes per vertex: 7 words, the core's MeshBuilder.InterleavedStride.</summary>
        public const int SizeInBytes = 28;

        public static readonly VertexDeclaration Declaration = new VertexDeclaration(
            new VertexElement(0, VertexElementFormat.Vector3, VertexElementUsage.Position, 0),
            new VertexElement(12, VertexElementFormat.Color, VertexElementUsage.Color, 0),
            new VertexElement(16, VertexElementFormat.Vector2, VertexElementUsage.TextureCoordinate, 0),
            new VertexElement(24, VertexElementFormat.Color, VertexElementUsage.Color, 1));

        VertexDeclaration IVertexType.VertexDeclaration => Declaration;
    }
}
