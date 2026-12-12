// SPDX-License-Identifier: MIT OR Apache-2.0
// What every character of one export shares: the skeleton data, the atlas, the region lookup and
// the atlas pages as textures, with the alpha mode and sampler each page declares. Load it once and
// create as many RigbyCharacter as you need; dispose it when no character uses it any more.
//
//   var hero = RigbySkeleton.Load(GraphicsDevice, "hero.skel", "hero.atlas");
//   var a = new RigbyCharacter(hero);
//   var b = new RigbyCharacter(hero);

using System;
using System.Collections.Generic;
using System.IO;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;

namespace Rigby2D.Fna
{
    public sealed class RigbySkeleton : IDisposable
    {
        public readonly SkeletonData Data;
        public readonly Atlas Atlas;
        public readonly RegionLookup Lookup;
        /// <summary>One texture per atlas page, in the atlas's order (MeshBatch.Page indexes it).</summary>
        public readonly Texture2D[] Pages;
        /// <summary>
        /// True for the pages whose texture holds premultiplied color: those whose atlas entry says
        /// "pma: true", and the straight pages that Load premultiplied while loading them.
        /// </summary>
        public readonly bool[] PremultipliedAlpha;
        /// <summary>The sampler each page's filter and repeat settings ask for.</summary>
        public readonly SamplerState[] Samplers;
        readonly bool ownsPages;

        /// <summary>
        /// The optional shared bone plan attached to newly created characters. Null
        /// preserves ordinary live evaluation. Existing characters retain their own
        /// attached plan; changing this default does not invalidate their snapshots.
        /// </summary>
        public CompiledBoneAnimations CompiledBones { get; private set; }

        /// <summary>
        /// Capture bone timelines once, after loading or editing the skeleton. New
        /// characters automatically attach the returned plan and own their cursors.
        /// Setup, slots and other non-bone timelines remain live. Recompile explicitly
        /// after editing captured keys; use Pose.SetCompiledBones on existing instances
        /// if they should switch to the replacement. Call between updates, not while
        /// concurrently modifying the skeleton or constructing characters.
        /// </summary>
        public CompiledBoneAnimations CompileBoneAnimations()
        {
            // Publish only after a successful capture. Previously attached poses
            // remain valid even if compilation fails or a new plan replaces this one.
            return CompiledBones = new CompiledBoneAnimations(Data);
        }

        /// <summary>
        /// Return future characters to mutable evaluation. To detach an existing
        /// character, call its Pose.SetCompiledBones(null) between updates.
        /// </summary>
        public void ClearCompiledBoneAnimations() => CompiledBones = null;

        /// <summary>Capture bone timelines, optionally sharing exact Bezier inversions.
        /// Opt in only for assets that benefit; the parameterless overload remains unchanged.</summary>
        public CompiledBoneAnimations CompileBoneAnimations(bool compileBezier)
            => CompiledBones = new CompiledBoneAnimations(Data, compileBezier);

        /// <summary>Optional shared reset snapshot for future characters.</summary>
        public CompiledSetupPose CompiledSetup { get; private set; }

        /// <summary>Capture stable setup values independently of bone timelines.
        /// Existing characters retain their snapshots. Recapture after setup edits.</summary>
        public CompiledSetupPose CompileSetupPose() => CompiledSetup = new CompiledSetupPose(Data);

        /// <summary>Future characters use live setup values. Existing poses must detach explicitly.</summary>
        public void ClearCompiledSetupPose() => CompiledSetup = null;

        /// <summary>
        /// Wraps loaded data. pages must follow atlas.Pages; when ownsPages is true, Dispose disposes
        /// them too (pass false for textures that are shared with something else).
        /// </summary>
        public RigbySkeleton(SkeletonData data, Atlas atlas, Texture2D[] pages, bool ownsPages)
        {
            Data = data ?? throw new ArgumentNullException(nameof(data));
            Atlas = atlas ?? throw new ArgumentNullException(nameof(atlas));
            if (pages == null) throw new ArgumentNullException(nameof(pages));
            if (pages.Length != atlas.Pages.Count)
                throw new ArgumentException($"The atlas has {atlas.Pages.Count} page(s) but {pages.Length} texture(s) were given: pass one texture per page, in the atlas's order.", nameof(pages));
            Lookup = new RegionLookup(data, atlas);
            Pages = pages;
            this.ownsPages = ownsPages;
            PremultipliedAlpha = new bool[pages.Length];
            Samplers = new SamplerState[pages.Length];
            for (int i = 0; i < pages.Length; i++)
            {
                PremultipliedAlpha[i] = atlas.Pages[i].Pma;
                Samplers[i] = SamplerFor(atlas.Pages[i]);
            }
        }

        /// <summary>
        /// Loads a skeleton export (binary .skel or skeleton JSON) and its .atlas; the page images are
        /// read from the atlas's folder. Throws LoadException with the reason when a file is invalid.
        /// </summary>
        /// <remarks>
        /// Pages with straight alpha (no "pma: true") are premultiplied here, once, and drawn as
        /// premultiplied. FNA's image loader clears the color of fully transparent pixels, so filtering
        /// straight color would blend the edges of every image toward black (a dark halo). Filtering
        /// premultiplied color gives the right edge whatever the transparent pixels held.
        /// </remarks>
        public static RigbySkeleton Load(GraphicsDevice device, string skeletonPath, string atlasPath)
        {
            if (device == null) throw new ArgumentNullException(nameof(device));
            var data = Skeletons.Load(File.ReadAllBytes(skeletonPath));
            var atlas = Atlas.Parse(File.ReadAllText(atlasPath));
            string folder = Path.GetDirectoryName(Path.GetFullPath(atlasPath));
            var pages = new Texture2D[atlas.Pages.Count];
            try
            {
                for (int i = 0; i < pages.Length; i++)
                {
                    string file = Path.Combine(folder, atlas.Pages[i].Name);
                    if (!File.Exists(file)) throw new FileNotFoundException($"Atlas page '{atlas.Pages[i].Name}' was not found next to '{atlasPath}'.", file);
                    using (var stream = File.OpenRead(file))
                        pages[i] = Texture2D.FromStream(device, stream);
                    if (!atlas.Pages[i].Pma) Premultiply(pages[i]);
                }
                var skeleton = new RigbySkeleton(data, atlas, pages, true);
                for (int i = 0; i < pages.Length; i++) skeleton.PremultipliedAlpha[i] = true;
                return skeleton;
            }
            catch
            {
                foreach (var page in pages) page?.Dispose();
                throw;
            }
        }

        /// <summary>Attachments whose image is not in the atlas (they are not drawn). Empty when everything was found.</summary>
        public List<string> MissingRegions() => Lookup.Missing(Data);

        /// <summary>
        /// Multiplies the color of every pixel by its alpha, in place (8-bit, rounded to nearest). Works
        /// through the image in bands of rows, so a large page needs only a small temporary array.
        /// </summary>
        static void Premultiply(Texture2D texture)
        {
            int width = texture.Width, height = texture.Height;
            int rows = Math.Max(1, Math.Min(height, (1 << 20) / Math.Max(1, width)));
            var band = new Color[width * rows];
            for (int y = 0; y < height; y += rows)
            {
                int h = Math.Min(rows, height - y), count = width * h;
                var rect = new Rectangle(0, y, width, h);
                texture.GetData(0, rect, band, 0, count);
                for (int k = 0; k < count; k++)
                {
                    Color c = band[k];
                    int a = c.A;
                    if (a == 255) continue;
                    band[k] = new Color((byte)((c.R * a + 127) / 255), (byte)((c.G * a + 127) / 255), (byte)((c.B * a + 127) / 255), (byte)a);
                }
                texture.SetData(0, rect, band, 0, count);
            }
        }

        // The atlas's filter and repeat settings. The minification and magnification filters are kept
        // apart (an atlas may ask for smooth shrinking and crisp enlarging). Mipmaps are not generated,
        // so a mipmap filter samples the base level with its texel filter: MipMapNearest* is nearest;
        // MipMap and MipMapLinear* are linear.
        static SamplerState SamplerFor(AtlasPage page)
        {
            bool minPoint = IsNearest(page.MinFilter), magPoint = IsNearest(page.MagFilter);
            string repeat = page.Repeat ?? "none";
            bool wrapU = repeat == "x" || repeat == "xy", wrapV = repeat == "y" || repeat == "xy";
            if (minPoint == magPoint && wrapU == wrapV)
            {
                if (!wrapU) return minPoint ? SamplerState.PointClamp : SamplerState.LinearClamp;
                return minPoint ? SamplerState.PointWrap : SamplerState.LinearWrap;
            }
            return Shared(minPoint, magPoint, wrapU, wrapV);
        }

        /// <summary>Whether an atlas filter name samples the nearest texel of the base level.</summary>
        static bool IsNearest(string filter) => filter != null &&
            (filter.StartsWith("Nearest", StringComparison.Ordinal) || filter.StartsWith("MipMapNearest", StringComparison.Ordinal));

        // The other combinations of filters and repeat, made once and shared by every skeleton (like
        // the built-in states). Index: minPoint, magPoint, wrapU, wrapV as bits 3..0.
        static readonly SamplerState[] shared = new SamplerState[16];

        static SamplerState Shared(bool minPoint, bool magPoint, bool wrapU, bool wrapV)
        {
            int key = (minPoint ? 8 : 0) + (magPoint ? 4 : 0) + (wrapU ? 2 : 0) + (wrapV ? 1 : 0);
            lock (shared)
            {
                return shared[key] ?? (shared[key] = new SamplerState
                {
                    Name = "Rigby2D." + (minPoint ? "MinPoint" : "MinLinear") + (magPoint ? "MagPoint" : "MagLinear")
                        + (wrapU ? "WrapU" : "ClampU") + (wrapV ? "WrapV" : "ClampV"),
                    Filter = Filter(minPoint, magPoint),
                    AddressU = wrapU ? TextureAddressMode.Wrap : TextureAddressMode.Clamp,
                    AddressV = wrapV ? TextureAddressMode.Wrap : TextureAddressMode.Clamp,
                });
            }
        }

        /// <summary>The FNA filter for a minification and a magnification choice (no mipmaps).</summary>
        static TextureFilter Filter(bool minPoint, bool magPoint)
        {
            if (minPoint && magPoint) return TextureFilter.Point;
            if (!minPoint && !magPoint) return TextureFilter.Linear;
            return minPoint ? TextureFilter.MinPointMagLinearMipPoint : TextureFilter.MinLinearMagPointMipPoint;
        }

        /// <summary>Disposes the page textures when this skeleton loaded them (or was given ownership).</summary>
        public void Dispose()
        {
            if (!ownsPages) return;
            for (int i = 0; i < Pages.Length; i++)
            {
                Pages[i]?.Dispose();
                Pages[i] = null;
            }
        }
    }
}
