// SPDX-License-Identifier: MIT OR Apache-2.0
// The demo window: loads one RigbySkeleton, animates a grid of RigbyCharacter over it and draws them
// all with one RigbyRenderer. The camera frames the first character's bounds, Y up like the editor.

using System;
using System.Diagnostics;
using System.Globalization;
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
    sealed class DemoGame : Game
    {
        static readonly int[] Counts = { 1, 10, 100, 250, 500, 1000, 2000 };

        readonly Options options;
        RigbyRenderer renderer;
        RigbySkeleton skeleton;
        RigbyCharacter[] characters = new RigbyCharacter[0];
        Matrix[] placements = new Matrix[0];
        Matrix viewProjection;
        int animation, frame;
        KeyboardState previousKeys;
        readonly Stopwatch clock = Stopwatch.StartNew();
        double titleTime, updateMs, drawMs, benchEnd;
        int titleFrames;
        long benchFrames;
        double benchUpdate, benchDraw;
        public int ExitCode { get; private set; }

        public DemoGame(Options options)
        {
            this.options = options;
            bool unlimited = options.Bench > 0;
            new GraphicsDeviceManager(this)
            {
                PreferredBackBufferWidth = options.Width,
                PreferredBackBufferHeight = options.Height,
                SynchronizeWithVerticalRetrace = !unlimited && options.Screenshot == null,
            };
            IsFixedTimeStep = false;
            IsMouseVisible = true;
            Window.Title = "Rigby2D " + Program.BackendName;
        }

        protected override void LoadContent()
        {
            renderer = new RigbyRenderer(GraphicsDevice);
            if (options.CpuTransformLimit >= 0) renderer.CpuTransformLimit = options.CpuTransformLimit;
            skeleton = RigbySkeleton.Load(GraphicsDevice, options.Skeleton, options.Atlas);
            foreach (string warning in skeleton.Data.Warnings) Console.WriteLine("Warning: " + warning);
            var missing = skeleton.MissingRegions();
            if (missing.Count > 0) Console.WriteLine("Not in the atlas: " + string.Join(", ", missing));
            var data = skeleton.Data;
            if (data.Animations.Count == 0) Console.WriteLine("The skeleton has no animations: showing the setup pose.");
            else if (options.Animation != null)
            {
                animation = data.FindAnimation(options.Animation);
                if (animation < 0)
                {
                    Console.Error.WriteLine($"No animation '{options.Animation}'. Animations: {AnimationNames()}");
                    ExitCode = 2;
                    Exit();
                    return;
                }
            }
            Console.WriteLine($"{Path.GetFileName(options.Skeleton)}: {data.Bones.Count} bones, {data.Slots.Count} slots, animations: {AnimationNames()}");
            Console.WriteLine($"Graphics: {GraphicsAdapter.DefaultAdapter.Description}, {GraphicsDevice.GraphicsProfile}");
            SetCount(options.Count);
            if (options.Bench > 0) benchEnd = clock.Elapsed.TotalSeconds + options.Bench + 1.0;
        }

        string AnimationNames()
        {
            var names = new string[skeleton.Data.Animations.Count];
            for (int i = 0; i < names.Length; i++) names[i] = skeleton.Data.Animations[i].Name;
            return names.Length == 0 ? "none" : string.Join(", ", names);
        }

        void SetCount(int count)
        {
            var data = skeleton.Data;
            characters = new RigbyCharacter[count];
            for (int i = 0; i < count; i++)
            {
                var c = new RigbyCharacter(skeleton);
                if (data.Animations.Count > 0) c.State.SetAnimation(data, 0, data.Animations[animation].Name, true, 0);
                c.Update(i * 0.137); // characters out of step, so they do not move as one
                characters[i] = c;
            }
            Layout();
        }

        // A square grid around the origin; the camera fits it.
        void Layout()
        {
            var m = characters[0].Mesh;
            float w = Math.Max(1f, m.MaxX - m.MinX), h = Math.Max(1f, m.MaxY - m.MinY);
            if (m.VertexCount == 0) w = h = 100f;
            int columns = (int)Math.Ceiling(Math.Sqrt(characters.Length));
            int rows = (characters.Length + columns - 1) / columns;
            float stepX = w * 1.1f, stepY = h * 1.1f;
            placements = new Matrix[characters.Length];
            for (int i = 0; i < characters.Length; i++)
                placements[i] = Matrix.CreateTranslation((i % columns - (columns - 1) / 2f) * stepX, ((rows - 1) / 2f - i / columns) * stepY, 0);
            // With no vertices the bounds are still +/- infinity: center on the origin instead of NaN.
            float cx = m.VertexCount == 0 ? 0f : (m.MinX + m.MaxX) / 2, cy = m.VertexCount == 0 ? 0f : (m.MinY + m.MaxY) / 2;
            float aspect = options.Width / (float)options.Height;
            float halfH = Math.Max(stepY * rows, stepX * columns / aspect) * 0.55f, halfW = halfH * aspect;
            viewProjection = Matrix.CreateOrthographicOffCenter(cx - halfW, cx + halfW, cy - halfH, cy + halfH, -1, 1);
        }

        protected override void Update(GameTime gameTime)
        {
            // MonoGame may update before the first draw. Count captured frames in Draw.
            if (options.Screenshot != null) return;
            var keys = Keyboard.GetState();
            if (keys.IsKeyDown(Keys.Escape)) Exit();
            if (Pressed(keys, Keys.Space) && skeleton.Data.Animations.Count > 0)
            {
                animation = (animation + 1) % skeleton.Data.Animations.Count;
                string name = skeleton.Data.Animations[animation].Name;
                foreach (var c in characters) c.State.SetAnimation(skeleton.Data, 0, name, true, 0.2);
                Console.WriteLine("Animation: " + name);
            }
            if (Pressed(keys, Keys.Up) || Pressed(keys, Keys.Down))
            {
                int k = Array.IndexOf(Counts, characters.Length);
                if (k < 0) k = 0;
                k = Math.Max(0, Math.Min(Counts.Length - 1, k + (Pressed(keys, Keys.Up) ? 1 : -1)));
                SetCount(Counts[k]);
            }
            previousKeys = keys;
            // Benchmarks step exactly 1/60 s per frame, so the picture and the work
            // per frame do not depend on timing.
            Step(options.Bench > 0 ? 1.0 / 60.0 : gameTime.ElapsedGameTime.TotalSeconds);
            base.Update(gameTime);
        }

        bool Pressed(KeyboardState keys, Keys key) => keys.IsKeyDown(key) && !previousKeys.IsKeyDown(key);

        void Step(double dt)
        {
            long t = Stopwatch.GetTimestamp();
            for (int i = 0; i < characters.Length; i++)
            {
                var c = characters[i];
                c.Update(dt);
                if (options.Bench <= 0 && characters.Length == 1)
                    foreach (var e in c.Events)
                        if (e.Kind == StateEventKind.Event) Console.WriteLine("Event: " + e.Event?.Name);
            }
            updateMs = Elapsed(t);
        }

        protected override void Draw(GameTime gameTime)
        {
            if (options.Screenshot != null) Step(1.0 / 60.0);
            bool capture = options.Screenshot != null && frame + 1 >= options.Frames;
            RenderTarget2D target = null;
            if (capture)
            {
                target = new RenderTarget2D(GraphicsDevice, options.Width, options.Height, false, SurfaceFormat.Color, DepthFormat.None);
                GraphicsDevice.SetRenderTarget(target);
            }
            GraphicsDevice.Clear(new Color(38, 42, 50));
            long t = Stopwatch.GetTimestamp();
            renderer.Begin(viewProjection);
            for (int i = 0; i < characters.Length; i++) renderer.Draw(characters[i], placements[i]);
            renderer.End();
            drawMs = Elapsed(t);
            frame++;

            if (capture)
            {
                GraphicsDevice.SetRenderTarget(null);
                string folder = Path.GetDirectoryName(Path.GetFullPath(options.Screenshot));
                Directory.CreateDirectory(folder);
                using (var file = File.Create(options.Screenshot)) target.SaveAsPng(file, target.Width, target.Height);
                target.Dispose();
                Console.WriteLine($"Screenshot: {options.Screenshot} ({characters.Length} character(s), {renderer.DrawCalls} draw call(s), {renderer.VertexCount} vertices)");
                Exit();
            }
            Statistics();
            base.Draw(gameTime);
        }

        void Statistics()
        {
            double now = clock.Elapsed.TotalSeconds;
            if (options.Bench > 0)
            {
                // The first second warms up (JIT, buffer growth); the rest is measured.
                if (now > benchEnd - options.Bench)
                {
                    benchFrames++;
                    benchUpdate += updateMs;
                    benchDraw += drawMs;
                }
                if (now >= benchEnd)
                {
                    Console.WriteLine(string.Format(CultureInfo.InvariantCulture,
                        "Bench: {0} characters, {1:0.0} fps, update {2:0.000} ms, draw {3:0.000} ms, {4} draw calls, {5} vertices per frame",
                        characters.Length, benchFrames / options.Bench, benchUpdate / benchFrames, benchDraw / benchFrames, renderer.DrawCalls, renderer.VertexCount));
                    Exit();
                }
            }
            titleFrames++;
            if (now - titleTime >= 0.5)
            {
                Window.Title = string.Format(CultureInfo.InvariantCulture,
                    "Rigby2D " + Program.BackendName + " - {0} character(s) - {1:0} fps - {2} draw call(s) - {3} vertices - update {4:0.00} ms, draw {5:0.00} ms",
                    characters.Length, titleFrames / (now - titleTime), renderer.DrawCalls, renderer.VertexCount, updateMs, drawMs);
                titleTime = now;
                titleFrames = 0;
            }
        }

        static double Elapsed(long start) => (Stopwatch.GetTimestamp() - start) * 1000.0 / Stopwatch.Frequency;

        protected override void UnloadContent()
        {
            renderer?.Dispose();
            skeleton?.Dispose();
        }
    }
}
