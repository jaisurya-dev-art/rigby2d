// SPDX-License-Identifier: MIT OR Apache-2.0
// An exported scene, played by the shared core and drawn with the FNA renderer.
//   using var scene = RigbyScene.Load(device, "intro.scene.json");
//   scene.Update(dt);
//   renderer.Begin(viewProjection);
//   renderer.DrawScene(scene, Matrix.Identity);
//   renderer.End();

using System;
using System.Collections.Generic;
using System.IO;
using Microsoft.Xna.Framework.Graphics;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame
#else
namespace Rigby2D.Fna
#endif
{
    /// <summary>
    /// A stage, its actors and their atlases. The core owns the timeline, placement, physics and
    /// parallax; FNA only builds and submits the ordered geometry. Dispose after the last End.
    /// </summary>
    public sealed class RigbyScene : IDisposable
    {
        public ScenePlayer Player { get; }
        readonly RigbySkeleton[] sources;
        readonly bool ownsSources;
        readonly int[] pageOffsets;
        readonly List<SceneLayer> layers = new List<SceneLayer>();
        readonly Dictionary<string, int> sourceById = new Dictionary<string, int>(StringComparer.Ordinal);
        readonly int[] stageRun;
        bool disposed;

        internal readonly MeshBuilder Mesh = new MeshBuilder { Interleave = true };
        internal readonly Texture2D[] Pages;
        internal readonly bool[] PremultipliedAlpha;
        internal readonly SamplerState[] Samplers;

        /// <summary>Loads a manifest, its stage and the actors, using an atlas beside each skeleton.</summary>
        public static RigbyScene Load(GraphicsDevice device, string manifestPath)
        {
            if (device == null) throw new ArgumentNullException(nameof(device));
            if (manifestPath == null) throw new ArgumentNullException(nameof(manifestPath));
            string folder = Path.GetDirectoryName(Path.GetFullPath(manifestPath));
            var scene = SceneData.ReadManifest(File.ReadAllBytes(manifestPath), out string stageFile);
            var assets = new List<RigbySkeleton>();
            var characters = new List<KeyValuePair<string, RigbySkeleton>>();
            var ids = new HashSet<string>(StringComparer.Ordinal);
            RigbySkeleton LoadSource(string file)
            {
                string path = Path.Combine(folder, file);
                var asset = RigbySkeleton.Load(device, path, Path.ChangeExtension(path, ".atlas"));
                assets.Add(asset);
                return asset;
            }

            try
            {
                var stage = LoadSource(stageFile);
                foreach (var actor in scene.Actors)
                {
                    if (actor.Skeleton != null && ids.Add(actor.Id))
                        characters.Add(new KeyValuePair<string, RigbySkeleton>(actor.Id, LoadSource(actor.Skeleton)));
                }
                return new RigbyScene(stage, scene, characters, true);
            }
            catch
            {
                foreach (var asset in assets) asset.Dispose();
                throw;
            }
        }

        // Separate asset injection from file loading so draw order can be tested without a device.
        internal RigbyScene(RigbySkeleton stage, SceneData scene,
            List<KeyValuePair<string, RigbySkeleton>> characters, bool ownsSources)
        {
            this.ownsSources = ownsSources;
            sources = new RigbySkeleton[characters.Count + 1];
            sources[0] = stage;
            var data = new List<KeyValuePair<string, SkeletonData>>(characters.Count);
            for (int i = 0; i < characters.Count; i++)
            {
                var pair = characters[i];
                sources[i + 1] = pair.Value;
                sourceById.Add(pair.Key, i + 1);
                data.Add(new KeyValuePair<string, SkeletonData>(pair.Key, pair.Value.Data));
            }
            Player = new ScenePlayer(stage.Data, scene, data);
            stageRun = new int[stage.Data.Slots.Count];
            pageOffsets = new int[sources.Length];
            int total = 0;
            for (int i = 0; i < sources.Length; i++)
            {
                pageOffsets[i] = total;
                total = checked(total + sources[i].Pages.Length);
            }
            Pages = new Texture2D[total];
            PremultipliedAlpha = new bool[total];
            Samplers = new SamplerState[total];
            for (int i = 0; i < sources.Length; i++)
            {
                var asset = sources[i];
                asset.Pages.CopyTo(Pages, pageOffsets[i]);
                asset.PremultipliedAlpha.CopyTo(PremultipliedAlpha, pageOffsets[i]);
                asset.Samplers.CopyTo(Samplers, pageOffsets[i]);
            }
            Player.Evaluate(0);
            Build();
        }

        /// <summary>Starts a named shot; false if the stage has no such animation.</summary>
        public bool Play(string shot, bool looping = true)
        {
            CheckAlive();
            if (Player.Stage.FindAnimation(shot) < 0) return false;
            Player.Play(shot, looping);
            Build();
            return true;
        }

        /// <summary>Advances the shared scene player once, then builds its draw list.</summary>
        public void Update(double seconds)
        {
            CheckAlive();
            if (double.IsNaN(seconds) || double.IsInfinity(seconds) || seconds < 0)
                throw new ArgumentOutOfRangeException(nameof(seconds));
            Player.Update(seconds);
            Build();
        }

        /// <summary>Rebuilds geometry after a caller changes the core player directly.</summary>
        public void Build()
        {
            CheckAlive();
            Mesh.Clear();
            Player.DrawList(layers);
            int count = 0;
            foreach (var layer in layers)
            {
                // A missing actor falls back to the original stage slot, just as in the other runtimes.
                int source = 0;
                if (layer.Actor >= 0)
                    sourceById.TryGetValue(Player.Scene.Actors[layer.Actor].Id, out source);
                if (source == 0)
                {
                    stageRun[count++] = layer.Slot;
                    continue;
                }

                AppendStage(count);
                count = 0;
                var pose = Player.Characters[source - 1].Pose;
                if (layer.Tint.A > 0)
                    Mesh.Append(pose, sources[source].Lookup, layer.Tint, pose.DrawOrder, pose.DrawOrder.Length, source);
            }
            AppendStage(count);

            // Page indices are local to each atlas. Flatten them once on this frame's batch
            // descriptors, not on the vertices: the existing batcher now sees a single page table.
            for (int i = 0; i < Mesh.Batches.Count; i++)
            {
                var batch = Mesh.Batches[i];
                if ((uint)batch.Source >= (uint)sources.Length ||
                    (uint)batch.Page >= (uint)sources[batch.Source].Pages.Length)
                    throw new InvalidOperationException("The scene mesh refers to an unknown atlas page.");
                batch.Page += pageOffsets[batch.Source];
                Mesh.Batches[i] = batch;
            }
        }

        void AppendStage(int count)
        {
            if (count != 0)
                Mesh.Append(Player.Pose, sources[0].Lookup, Color4.White, stageRun, count, 0);
        }

        internal void CheckAlive()
        {
            if (disposed) throw new ObjectDisposedException(nameof(RigbyScene));
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            if (ownsSources)
                foreach (var asset in sources) asset.Dispose();
            Array.Clear(Pages, 0, Pages.Length);
        }
    }
}
