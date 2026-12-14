// SPDX-License-Identifier: MIT OR Apache-2.0
// Two small examples using only the ordinary FNA runtime API. No content pipeline or copied assets.
//   --demo action   : an interactive Rigbytron slash with a queued return to hold
//   --demo gallery  : three independent animated skeletons and atlases, with crossfades

using System;
using System.IO;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using Microsoft.Xna.Framework.Input;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame.Demo
#else
namespace Rigby2D.Fna.Demo
#endif
{
    sealed class ShowcaseGame : Game
    {
        const int W = 1280, H = 720;
        static readonly Matrix Projection = Matrix.CreateOrthographicOffCenter(0, W, 0, H, -1, 1);
        static readonly Color Ink = new Color(225, 235, 248);
        static readonly Color Muted = new Color(140, 159, 184);
        static readonly Color Cyan = new Color(81, 218, 223);
        static readonly Color Gold = new Color(241, 183, 99);
        static readonly Color Violet = new Color(178, 155, 247);

        readonly Options options;
        readonly bool gallery;
        readonly Actor[] actors;
        RigbyRenderer renderer;
        SpriteBatch sprites;
        Texture2D pixel, glow, font;
        KeyboardState previous;
        int selected, frame, events, completed;
        bool paused;
        float offset;
        string lastEvent = "READY";
        int calls, vertices;
        double elapsed;
        public int ExitCode { get; private set; }

        public ShowcaseGame(Options options)
        {
            this.options = options;
            gallery = options.Showcase == "gallery";
            actors = new Actor[gallery ? 3 : 1];
            new GraphicsDeviceManager(this)
            {
                PreferredBackBufferWidth = options.Width,
                PreferredBackBufferHeight = options.Height,
                SynchronizeWithVerticalRetrace = options.Screenshot == null
            };
            IsFixedTimeStep = false;
            IsMouseVisible = true;
            Window.AllowUserResizing = true;
        }

        protected override void LoadContent()
        {
            renderer = new RigbyRenderer(GraphicsDevice);
            sprites = new SpriteBatch(GraphicsDevice);
            pixel = new Texture2D(GraphicsDevice, 1, 1);
            pixel.SetData(new[] { Color.White });
            glow = MakeGlow(GraphicsDevice);
            font = MakeFont(GraphicsDevice);
            actors[0] = LoadActor("rigbytron", "hold", Cyan);
            if (gallery)
            {
                actors[1] = LoadActor("nila", "idle", Violet);
                actors[2] = LoadActor("mammoth", "walk_reference", Gold);
            }
            Console.WriteLine("Demo: " + options.Showcase + ". Demo content copyright Rigby2D; see branding/DEMO-LICENSE.md.");
            SetTitle();
        }

        Actor LoadActor(string name, string clip, Color accent)
        {
            string folder = FindExport(name);
            string skeletonPath = Path.Combine(folder, name + ".skel");
            if (!File.Exists(skeletonPath)) skeletonPath = Path.Combine(folder, name + ".json");
            var asset = RigbySkeleton.Load(GraphicsDevice, skeletonPath, Path.Combine(folder, name + ".atlas"));
            try
            {
                var actor = new Actor(name, asset, accent, clip);
                Console.WriteLine($"{name}: {asset.Data.Bones.Count} bones, {asset.Data.Animations.Count} animations");
                return actor;
            }
            catch { asset.Dispose(); throw; }
        }

        static string FindExport(string name)
        {
            for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            {
                string folder = Path.Combine(dir.FullName, "branding", name, "export");
                if (File.Exists(Path.Combine(folder, name + ".atlas"))) return folder;
            }
            // Also support an output folder placed outside the repository.
            for (var dir = new DirectoryInfo(Environment.CurrentDirectory); dir != null; dir = dir.Parent)
            {
                string folder = Path.Combine(dir.FullName, "branding", name, "export");
                if (File.Exists(Path.Combine(folder, name + ".atlas"))) return folder;
            }
            throw new FileNotFoundException("Demo export not found: branding/" + name + "/export. Run from the repository.");
        }

        sealed class Actor
        {
            public readonly string Name;
            public readonly RigbySkeleton Asset;
            public readonly RigbyCharacter Character;
            public readonly Color Accent;
            public readonly Vector2 Center, Extent;
            public bool Flipped;
            public int Clip;
            public Actor(string name, RigbySkeleton asset, Color accent, string initialClip)
            {
                Name = name;
                Asset = asset;
                Accent = accent;
                Character = new RigbyCharacter(asset);
                Clip = asset.Data.FindAnimation(initialClip);
                if (Clip < 0) throw new InvalidDataException(name + " is missing animation " + initialClip);

                // Use a separate pose to frame the sampled clips once, not a moving camera that
                // follows the mesh bounds every frame. This also keeps display scale stable during mixes.
                float minX = float.PositiveInfinity, minY = float.PositiveInfinity;
                float maxX = float.NegativeInfinity, maxY = float.NegativeInfinity;
                void Include(RigbyCharacter probe)
                {
                    var mesh = probe.Mesh;
                    if (mesh.VertexCount == 0) return;
                    minX = Math.Min(minX, mesh.MinX); minY = Math.Min(minY, mesh.MinY);
                    maxX = Math.Max(maxX, mesh.MaxX); maxY = Math.Max(maxY, mesh.MaxY);
                }
                foreach (var animation in asset.Data.Animations)
                {
                    var probe = new RigbyCharacter(asset);
                    probe.State.SetAnimation(asset.Data, 0, animation.Name, false, 0);
                    probe.Update(0); Include(probe);
                    int steps = (int)Math.Max(1, Math.Min(360, Math.Ceiling(animation.Duration * 30)));
                    for (int i = 0; i < steps; i++)
                    {
                        probe.Update(animation.Duration / steps);
                        Include(probe);
                    }
                }
                if (!float.IsFinite(minX) || !float.IsFinite(maxX))
                    throw new InvalidDataException(name + " has no visible mesh.");
                Center = new Vector2((minX + maxX) / 2, (minY + maxY) / 2);
                Extent = new Vector2(Math.Max(1, maxX - minX), Math.Max(1, maxY - minY));
                Play(0);
                Character.Update(0);
            }

            public string Animation => Asset.Data.Animations[Character.State.Current(0)?.Animation ?? Clip].Name;
            public void Play(double mix) => Character.State.SetAnimation(Asset.Data, 0, Asset.Data.Animations[Clip].Name, true, mix);
            public void Next() { Clip = (Clip + 1) % Asset.Data.Animations.Count; Play(0.25); }
            public void Reset() { Character.State.Stop(); Flipped = false; Play(0); Character.Update(0); }
            public Matrix Placement(Rectangle box, float dx)
            {
                float s = Math.Min(box.Width / Extent.X, box.Height / Extent.Y) * 0.94f;
                return Matrix.CreateTranslation(-Center.X, -Center.Y, 0)
                    * Matrix.CreateScale(Flipped ? -s : s, s, 1)
                    * Matrix.CreateTranslation(box.Center.X + dx, H - box.Center.Y, 0);
            }
        }

        void Attack()
        {
            var a = actors[0];
            if (a.Animation == "release") return;
            a.Character.State.SetAnimation(a.Asset.Data, 0, "release", false, 0.10);
            a.Character.State.AddAnimation(a.Asset.Data, 0, "hold", true, 0.30, null);
        }

        bool Pressed(KeyboardState keys, Keys key) => keys.IsKeyDown(key) && !previous.IsKeyDown(key);

        protected override void Update(GameTime gameTime)
        {
            if (options.Screenshot != null) return; // screenshots step exactly once per Draw
            var keys = Keyboard.GetState();
            if (keys.IsKeyDown(Keys.Escape)) Exit();
            if (Pressed(keys, Keys.P)) paused = !paused;
            if (gallery)
            {
                if (Pressed(keys, Keys.Tab)) selected = (selected + 1) % actors.Length;
                if (Pressed(keys, Keys.D1)) selected = 0;
                if (Pressed(keys, Keys.D2)) selected = 1;
                if (Pressed(keys, Keys.D3)) selected = 2;
            }
            if (Pressed(keys, Keys.F)) actors[selected].Flipped = !actors[selected].Flipped;
            if (Pressed(keys, Keys.R))
            {
                foreach (var a in actors) a.Reset();
                offset = 0; elapsed = 0; events = 0; completed = 0; lastEvent = "READY";
            }
            if (Pressed(keys, Keys.Space))
            {
                if (gallery) actors[selected].Next();
                else Attack();
            }
            double dt = Math.Min(0.1, gameTime.ElapsedGameTime.TotalSeconds);
            if (!gallery && !paused)
            {
                int direction = (keys.IsKeyDown(Keys.Right) ? 1 : 0) - (keys.IsKeyDown(Keys.Left) ? 1 : 0);
                if (direction != 0)
                {
                    offset = MathHelper.Clamp(offset + direction * (float)dt * 230, -185, 185);
                    actors[0].Flipped = direction < 0;
                }
            }
            previous = keys;
            if (!paused) Step(dt);
            SetTitle();
            base.Update(gameTime);
        }

        void Step(double dt)
        {
            elapsed += dt;
            foreach (var actor in actors)
            {
                actor.Character.Update(dt);
                foreach (var e in actor.Character.Events)
                {
                    if (e.Kind == StateEventKind.Event)
                    {
                        events++;
                        lastEvent = e.Event?.Name ?? "EVENT";
                        Console.WriteLine($"{actor.Name}: {lastEvent}");
                    }
                    else if (e.Kind == StateEventKind.Complete) completed++;
                }
            }
        }

        void SetTitle()
        {
            Window.Title = gallery ? "Rigby2D " + Program.BackendName + " - Gallery | 1-3 select, Space next clip, F mirror, P pause, R reset"
                : "Rigby2D " + Program.BackendName + " - Action | Space slash, arrows move, F mirror, P pause, R reset";
        }

        protected override void Draw(GameTime gameTime)
        {
            if (options.Screenshot != null)
            {
                if (!gallery && frame == 10) Attack();
                if (gallery && frame == 20) { selected = 1; actors[1].Next(); }
                if (gallery && frame == 40) { selected = 2; actors[2].Next(); }
                Step(1.0 / 60.0);
            }
            bool capture = options.Screenshot != null && frame + 1 >= options.Frames;
            RenderTarget2D target = null;
            try
            {
                if (capture)
                {
                    target = new RenderTarget2D(GraphicsDevice, options.Width, options.Height, false, SurfaceFormat.Color, DepthFormat.None);
                    GraphicsDevice.SetRenderTarget(target);
                }
                int width = target?.Width ?? GraphicsDevice.PresentationParameters.BackBufferWidth;
                int height = target?.Height ?? GraphicsDevice.PresentationParameters.BackBufferHeight;
                GraphicsDevice.Viewport = new Viewport(0, 0, width, height);
                GraphicsDevice.Clear(new Color(9, 14, 23));
                float scale = Math.Min(width / (float)W, height / (float)H);
                int vw = Math.Max(1, (int)(W * scale)), vh = Math.Max(1, (int)(H * scale));
                GraphicsDevice.Viewport = new Viewport((width - vw) / 2, (height - vh) / 2, vw, vh);
                Matrix ui = Matrix.CreateScale(vw / (float)W, vh / (float)H, 1);

                BeginUi(ui);
                Background();
                if (gallery)
                    for (int i = 0; i < actors.Length; i++) DrawGalleryPanel(i);
                else DrawActionPanel();
                sprites.End();

                renderer.Begin(Projection);
                if (gallery)
                {
                    for (int i = 0; i < actors.Length; i++)
                        renderer.Draw(actors[i].Character, actors[i].Placement(new Rectangle(66 + i * 400, 205, 348, 314), 0));
                }
                else renderer.Draw(actors[0].Character, actors[0].Placement(new Rectangle(365, 165, 550, 377), offset));
                renderer.End();
                calls = renderer.DrawCalls; vertices = renderer.VertexCount;

                BeginUi(ui);
                Overlay();
                sprites.End();
                frame++;
                GraphicsDevice.Viewport = new Viewport(0, 0, width, height);
                if (capture)
                {
                    GraphicsDevice.SetRenderTarget(null);
                    if (calls <= 0 || vertices <= 0) throw new InvalidOperationException("The showcase rendered no skeleton geometry.");
                    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(options.Screenshot)));
                    using (var file = File.Create(options.Screenshot)) target.SaveAsPng(file, width, height);
                    Console.WriteLine($"Showcase {options.Showcase}: {frame} frames, {calls} draw calls, {vertices} vertices, {events} animation events, {completed} completed clips.");
                    foreach (var actor in actors) Console.WriteLine($"{actor.Name}: {actor.Animation}");
                    Exit();
                }
            }
            finally
            {
                if (target != null) { GraphicsDevice.SetRenderTarget(null); target.Dispose(); }
            }
            base.Draw(gameTime);
        }

        void BeginUi(Matrix transform) => sprites.Begin(SpriteSortMode.Deferred, BlendState.AlphaBlend, SamplerState.PointClamp,
            DepthStencilState.None, RasterizerState.CullNone, null, transform);

        void Rect(int x, int y, int w, int h, Color c) => sprites.Draw(pixel, new Rectangle(x, y, w, h), c);
        void Glow(Rectangle box, Color c) => sprites.Draw(glow, box, c);
        void Text(string value, int x, int y, int scale, Color c)
        {
            // Snap the bitmap font to device pixels. Half-pixel origins can
            // skip entire rows with point sampling at half resolution.
            float sx = GraphicsDevice.Viewport.Width / (float)W;
            float sy = GraphicsDevice.Viewport.Height / (float)H;
            float left = MathF.Round(x * sx) / sx, top = MathF.Round(y * sy) / sy;
            if (scale == 1 && sy >= 0.5f && sy < 1f) scale = 2;
            foreach (char raw in value.ToUpperInvariant())
            {
                int index = Glyphs.IndexOf(raw);
                if (index >= 0)
                    sprites.Draw(font, new Vector2(left, top), new Rectangle(index * 5, 0, 5, 7), c,
                        0f, Vector2.Zero, scale, SpriteEffects.None, 0f);
                left += 6 * scale;
            }
        }

        void Background()
        {
            Rect(0, 0, W, H, new Color(13, 20, 33));
            Glow(new Rectangle(-120, -270, 950, 680), new Color(22, 68, 96, 255));
            Rect(48, 36, 4, 75, Cyan);
            Text("RIGBY2D / " + Program.BackendName.ToUpperInvariant(), 64, 39, 3, Ink);
            Text(gallery ? "02 / ANIMATION GALLERY" : "01 / INTERACTIVE ACTION", 64, 76, 2, Muted);
            Rect(1000, 43, 232, 34, new Color(21, 34, 52));
            Text("LIVE RUNTIME", 1016, 53, 2, Cyan);
            Rect(48, 120, 1184, 1, new Color(53, 70, 91));
        }

        void Panel(Rectangle box, Color accent, bool active)
        {
            Rect(box.X, box.Y, box.Width, box.Height, active ? accent : new Color(47, 62, 82));
            Rect(box.X + 1, box.Y + 1, box.Width - 2, box.Height - 2, new Color(20, 30, 45));
            Rect(box.X + 1, box.Y + 1, box.Width - 2, 3, accent);
        }

        void DrawActionPanel()
        {
            Panel(new Rectangle(48, 139, 1184, 453), Cyan, true);
            // Background grid and a subtle light pool: the only artwork here is the original demo rig.
            for (int x = 70; x < 1220; x += 44) Rect(x, 160, 1, 381, new Color(25, 39, 56));
            for (int y = 160; y < 550; y += 44) Rect(49, y, 1182, 1, new Color(25, 39, 56));
            Glow(new Rectangle(252, 144, 776, 430), new Color(32, 89, 116, 255));
            Glow(new Rectangle((int)(478 + offset), 510, 324, 58), new Color(25, 45, 59, 255));
            Rect(49, 552, 1182, 39, new Color(16, 24, 37));
            Text("RIGBYTRON", 72, 163, 3, Ink);
            Text("QUEUED ANIMATIONS", 72, 199, 2, Muted);
            Text("HOLD  >  RELEASE  >  HOLD", 72, 565, 2, Cyan);
            Text("SPACE  SLASH", 1008, 565, 2, Ink);
        }

        void DrawGalleryPanel(int i)
        {
            var actor = actors[i];
            int x = 48 + i * 400;
            Panel(new Rectangle(x, 139, 384, 453), actor.Accent, i == selected);
            Glow(new Rectangle(x + 16, 179, 352, 372), new Color(actor.Accent.R / 5, actor.Accent.G / 5, actor.Accent.B / 5, 255));
            Glow(new Rectangle(x + 62, 491, 260, 56), new Color(27, 38, 53, 255));
            Rect(x + 1, 541, 382, 50, new Color(16, 24, 37));
            Text((i + 1) + " / " + actor.Name, x + 17, 162, 2, actor.Accent);
            Text(actor.Animation, x + 17, 553, 2, Ink);
            Text(actor.Asset.Data.Bones.Count + " BONES", x + 17, 574, 1, Muted);
        }

        void Overlay()
        {
            Text("ANIMATION: " + actors[selected].Animation, 48, 613, 2, Ink);
            Text("EVENTS " + events + " / LOOPS " + completed, 48, 642, 2, Muted);
            Text("DRAWS " + calls + " / VERTICES " + vertices, 792, 613, 2, Cyan);
            Text(paused ? "PAUSED" : "PLAYING", 1064, 642, 2, paused ? Gold : Cyan);
            Text(gallery ? "1-3 SELECT   SPACE NEXT   F MIRROR   P PAUSE   R RESET" :
                "ARROWS MOVE   SPACE SLASH   F MIRROR   P PAUSE   R RESET", 48, 678, 2, Muted);
            if (!gallery)
            {
                Text("LAST EVENT", 73, 261, 2, Muted);
                string name = lastEvent.Length > 20 ? lastEvent.Substring(0, 20) : lastEvent;
                Text(name, 73, 286, 2, Cyan);
            }
            // Read the track clock rather than advance animation from the draw pass.
            var a = actors[selected];
            var track = a.Character.State.Current(0);
            if (track != null)
            {
                double duration = a.Asset.Data.Animations[track.Animation].Duration;
                double time = duration > 0 ? (track.Looping ? track.Time % duration : Math.Min(track.Time, duration)) : 0;
                Rect(48, 666, 1184, 2, new Color(47, 62, 82));
                Rect(48, 666, duration > 0 ? (int)(1184 * Math.Clamp(time / duration, 0, 1)) : 0, 2, a.Accent);
            }
        }

        static Texture2D MakeGlow(GraphicsDevice device)
        {
            const int size = 96;
            var t = new Texture2D(device, size, size);
            var data = new Color[size * size];
            for (int y = 0; y < size; y++)
                for (int x = 0; x < size; x++)
                {
                    float dx = (x + .5f) / size * 2 - 1, dy = (y + .5f) / size * 2 - 1;
                    float a = Math.Max(0, 1 - dx * dx - dy * dy);
                    byte v = (byte)(255 * a * a);
                    data[y * size + x] = new Color(v, v, v, v);
                }
            t.SetData(data);
            return t;
        }

        // Original tiny 5x7 lettering, generated at startup to avoid a font dependency or a content build.
        const string Glyphs = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/:.>";
        static readonly string[] Patterns = {
            "0E11111F111111","1E11111E11111E","0F10101010100F","1E11111111111E","1F10101E10101F",
            "1F10101E101010","0F10101711110F","1111111F111111","1F04040404041F","0702020212120C",
            "11121418141211","1010101010101F","111B1515111111","11191513111111","0E11111111110E",
            "1E11111E101010","0E11111115120D","1E11111E141211","0F10100E01011E","1F040404040404",
            "1111111111110E","11111111110A04","11111115151B11","11110A040A1111","11110A04040404",
            "1F01020408101F","0E11131519110E","040C040404040E","0E11010204081F","1E01010601111E",
            "02060A121F0202","1F10101E01011E","0E10101E11110E","1F010204080808","0E11110E11110E",
            "0E11110F01010E","0000001F000000","01020404081010","00040400040400","00000000000C0C","10080402040810"
        };

        static Texture2D MakeFont(GraphicsDevice device)
        {
            int width = Glyphs.Length * 5;
            var t = new Texture2D(device, width, 7);
            var data = new Color[width * 7];
            for (int i = 0; i < Patterns.Length; i++)
                for (int y = 0; y < 7; y++)
                {
                    int bits = Convert.ToInt32(Patterns[i].Substring(y * 2, 2), 16);
                    for (int x = 0; x < 5; x++)
                        if ((bits & (1 << (4 - x))) != 0) data[y * width + i * 5 + x] = Color.White;
                }
            t.SetData(data);
            return t;
        }

        protected override void UnloadContent()
        {
            renderer?.Dispose();
            foreach (var actor in actors) actor?.Asset.Dispose();
            sprites?.Dispose(); font?.Dispose(); glow?.Dispose(); pixel?.Dispose();
        }
    }
}
