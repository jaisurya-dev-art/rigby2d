// SPDX-License-Identifier: MIT OR Apache-2.0
// Reach fallback: remap whole triangles into ordered 16-bit packets. The
// usual narrow-only and HiDef paths never enter this code.
using System;
using System.Collections.Generic;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame
#else
namespace Rigby2D.Fna
#endif
{
    internal struct RigbyIndexRange
    {
        public int Base, Vertices, Start, Count;
        public bool Wide;
    }

    internal interface IRigbyIndexCommand
    {
        RigbyIndexRange Range { get; set; }
    }

    // One scratch packet, reusable for dynamic submissions and also usable at
    // resident-buffer creation. Material and world fields are copied verbatim.
    internal sealed class RigbyNarrower<T> where T : struct, IRigbyIndexCommand
    {
        public RigbyVertex[] Vertices = Array.Empty<RigbyVertex>();
        public short[] Indices = Array.Empty<short>();
        public T[] Commands = Array.Empty<T>();
        public int VertexCount, IndexCount, CommandCount;
        readonly Dictionary<int, int> local = new Dictionary<int, int>();

        public void Clear()
        {
            Array.Clear(Commands, 0, CommandCount);
            VertexCount = IndexCount = CommandCount = 0;
            local.Clear();
        }

        public void Convert(RigbyVertex[] vertices, short[] narrow, int[] wide, T[] commands, int count)
        {
            Clear();
            for (int i = 0; i < count; i++)
            {
                T cmd = commands[i];
                var range = cmd.Range;
                if (!range.Wide)
                {
                    // Preserve narrow indices and their relative base, including
                    // overlapping ranges. Only their packed buffer offsets change.
                    int v = VertexCount, k = IndexCount;
                    Ensure(ref Vertices, checked(v + range.Vertices));
                    Ensure(ref Indices, checked(k + range.Count));
                    Array.Copy(vertices, range.Base, Vertices, v, range.Vertices);
                    Array.Copy(narrow, range.Start, Indices, k, range.Count);
                    VertexCount += range.Vertices;
                    IndexCount += range.Count;
                    Emit(cmd, v, k);
                    continue;
                }

                local.Clear();
                int vertexStart = VertexCount, indexStart = IndexCount;
                for (int j = range.Start, end = checked(range.Start + range.Count); j < end; j += 3)
                {
                    int a = wide[j], b = wide[j+1], c = wide[j+2];
                    int extra = (local.ContainsKey(a) ? 0 : 1)
                              + (b == a || local.ContainsKey(b) ? 0 : 1)
                              + (c == a || c == b || local.ContainsKey(c) ? 0 : 1);
                    if (local.Count + extra > RigbyBatcher.MaxNarrowRange)
                    {
                        Emit(cmd, vertexStart, indexStart);
                        local.Clear();
                        vertexStart = VertexCount;
                        indexStart = IndexCount;
                    }
                    Ensure(ref Indices, checked(IndexCount + 3));
                    Indices[IndexCount++] = Add(vertices, range.Base, a);
                    Indices[IndexCount++] = Add(vertices, range.Base, b);
                    Indices[IndexCount++] = Add(vertices, range.Base, c);
                }
                if (IndexCount != indexStart) Emit(cmd, vertexStart, indexStart);
            }
            local.Clear();
        }

        short Add(RigbyVertex[] source, int vertexBase, int index)
        {
            if (!local.TryGetValue(index, out int mapped))
            {
                mapped = local.Count;
                local.Add(index, mapped);
                Ensure(ref Vertices, checked(VertexCount + 1));
                Vertices[VertexCount++] = source[checked(vertexBase + index)];
            }
            return unchecked((short)mapped);
        }

        void Emit(T command, int vertexStart, int indexStart)
        {
            command.Range = new RigbyIndexRange { Base = vertexStart, Vertices = VertexCount - vertexStart,
                Start = indexStart, Count = IndexCount - indexStart, Wide = false };
            Ensure(ref Commands, checked(CommandCount + 1));
            Commands[CommandCount++] = command;
        }

        static void Ensure<U>(ref U[] array, int count)
        {
            if (array.Length >= count) return;
            int capacity = (int)Math.Min(int.MaxValue, Math.Max((long)count, Math.Max(16L, array.Length * 2L)));
            Array.Resize(ref array, capacity);
        }

        public static U[] Used<U>(U[] source, int count)
        {
            var result = new U[count];
            Array.Copy(source, result, count);
            return result;
        }
    }
}
