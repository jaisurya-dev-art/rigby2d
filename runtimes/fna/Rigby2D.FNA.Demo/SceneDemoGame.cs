// SPDX-License-Identifier: MIT OR Apache-2.0
// Plays the original Godot demo export with FNA, using the same shared ScenePlayer.
// Space restarts the shot; P pauses; Escape exits. --bench reports CPU costs by phase.

using System;
using System.Diagnostics;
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
    sealed class SceneDemoGame : Game
    {
        const double StepSeconds = 1.0 / 60.0;
        const int Warmup = 180;
        const float FrameWidth = 1920f * 1.2f;
        readonly Options options;
        readonly Stopwatch clock = Stopwatch.StartNew();
        RigbyScene scene;
        RigbyRenderer renderer;
        KeyboardState previous;
        bool paused;
        int frame, measured, minDraws = int.MaxValue, maxDraws, maxVertices;
        long coreTicks, meshTicks, drawTicks, coreBytes, meshBytes, drawBytes;
        double benchStart;
        public int ExitCode { get; private set; }

        public SceneDemoGame(Options options)
        {
            this.options = options;
            new GraphicsDeviceManager(this)
            {
#if RIGBY_MONOGAME
                // The exported stage uses an 8192-wide atlas, beyond WindowsDX Reach.
                GraphicsProfile = GraphicsProfile.HiDef,
#endif
                PreferredBackBufferWidth = options.Width,
                PreferredBackBufferHeight = options.Height,
                SynchronizeWithVerticalRetrace = options.Bench <= 0 && options.Screenshot == null
            };
            IsFixedTimeStep = false;
            Window.AllowUserResizing = true;
        }

        static string FindManifest()
        {
            string relative = Path.Combine("runtimes", "godot", "demo", "scene", "scene.scene.json");
            foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
                for (var dir = new DirectoryInfo(start); dir != null; dir = dir.Parent)
                {
                    string path = Path.Combine(dir.FullName, relative);
                    if (File.Exists(path)) return path;
                }
            throw new FileNotFoundException("The official Godot scene export was not found. Run from the repository.");
        }

        protected override void LoadContent()
        {
            renderer = new RigbyRenderer(GraphicsDevice);
            scene = RigbyScene.Load(GraphicsDevice, FindManifest());
            scene.Play(scene.Player.Shot, true);
            Console.WriteLine($"Scene {scene.Player.Shot}: {scene.Player.Scene.Actors.Count} actors, {scene.Player.Duration():F2} seconds, {scene.Player.Stage.Bones.Count} stage bones.");
            Console.WriteLine("Official demo content: see branding/DEMO-LICENSE.md.");
            Window.Title = "Rigby2D " + Program.BackendName + " - Cinematic scene | Space restart, P pause, Esc quit";
        }

        protected override void Update(GameTime gameTime)
        {
            // Fixed, exactly one simulation step per Draw for repeatable capture and profiling.
            if (options.Screenshot != null || options.Bench > 0) return;
            var keys = Keyboard.GetState();
            if (keys.IsKeyDown(Keys.Escape)) Exit();
            if (keys.IsKeyDown(Keys.P) && !previous.IsKeyDown(Keys.P)) paused = !paused;
            if (keys.IsKeyDown(Keys.Space) && !previous.IsKeyDown(Keys.Space)) scene.Play(scene.Player.Shot, true);
            if (!paused) scene.Update(Math.Min(0.1, gameTime.ElapsedGameTime.TotalSeconds));
            previous = keys;
            base.Update(gameTime);
        }

        Matrix Camera()
        {
            var player = scene.Player;
            SceneData.CameraPosition(player.Stage, player.Pose, out double cx, out double cy);
            int camera = player.Stage.FindBone("camera");
            double zoom = 1;
            if (camera >= 0)
            {
                var m = player.Pose.World[camera];
                zoom = Math.Max(0.001, Math.Sqrt(m.A * m.A + m.B * m.B));
            }
            float w = FrameWidth / (float)zoom, h = w * 9f / 16f;
            return Matrix.CreateOrthographicOffCenter((float)cx - w / 2, (float)cx + w / 2,
                (float)cy - h / 2, (float)cy + h / 2, -1, 1);
        }

        protected override void Draw(GameTime gameTime)
        {
            bool benchmark = options.Bench > 0;
            bool deterministic = benchmark || options.Screenshot != null;
            bool measure = benchmark && frame >= Warmup;
            if (benchmark && frame == Warmup)
            {
                // Begin at shot time zero after JIT and buffer warm-up. Exclude reset from measurements.
                scene.Play(scene.Player.Shot, true);
                benchStart = clock.Elapsed.TotalSeconds;
            }
            if (deterministic)
            {
                long b = GC.GetAllocatedBytesForCurrentThread(), t = Stopwatch.GetTimestamp();
                scene.Player.Update(StepSeconds);
                long m = Stopwatch.GetTimestamp(), b1 = GC.GetAllocatedBytesForCurrentThread();
                scene.Build();
                if (measure)
                {
                    coreTicks += m - t;
                    meshTicks += Stopwatch.GetTimestamp() - m;
                    coreBytes += b1 - b;
                    meshBytes += GC.GetAllocatedBytesForCurrentThread() - b1;
                }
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
                int w = target?.Width ?? GraphicsDevice.PresentationParameters.BackBufferWidth;
                int h = target?.Height ?? GraphicsDevice.PresentationParameters.BackBufferHeight;
                GraphicsDevice.Viewport = new Viewport(0, 0, w, h);
                GraphicsDevice.Clear(new Color(13, 20, 33));
                int vw = Math.Max(1, Math.Min(w, (int)(h * 16f / 9f)));
                int vh = Math.Max(1, Math.Min(h, (int)(w * 9f / 16f)));
                GraphicsDevice.Viewport = new Viewport((w - vw) / 2, (h - vh) / 2, vw, vh);
                long drawBefore = GC.GetAllocatedBytesForCurrentThread(), drawStart = Stopwatch.GetTimestamp();
                renderer.Begin(Camera());
                renderer.DrawScene(scene, Matrix.Identity);
                renderer.End();
                if (measure)
                {
                    drawTicks += Stopwatch.GetTimestamp() - drawStart;
                    drawBytes += GC.GetAllocatedBytesForCurrentThread() - drawBefore;
                    measured++;
                    minDraws = Math.Min(minDraws, renderer.DrawCalls);
                    maxDraws = Math.Max(maxDraws, renderer.DrawCalls);
                    maxVertices = Math.Max(maxVertices, renderer.VertexCount);
                }
                GraphicsDevice.Viewport = new Viewport(0, 0, w, h);
                frame++;
                if (capture)
                {
                    GraphicsDevice.SetRenderTarget(null);
                    if (renderer.DrawCalls == 0) throw new InvalidOperationException("The scene rendered no geometry.");
                    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(options.Screenshot)));
                    using (var file = File.Create(options.Screenshot)) target.SaveAsPng(file, w, h);
                    Console.WriteLine($"Scene capture: {frame} frames, {renderer.DrawCalls} draws, {renderer.VertexCount} vertices, time {scene.Player.Time:F3}s.");
                    Exit();
                }
                if (measure && clock.Elapsed.TotalSeconds - benchStart >= options.Bench)
                {
                    double us = 1000000.0 / Stopwatch.Frequency / measured;
                    Console.WriteLine(FormattableString.Invariant($"SCENE BENCH frames={measured} core_us={coreTicks * us:F3} mesh_us={meshTicks * us:F3} submit_us={drawTicks * us:F3} core_B/frame={coreBytes / (double)measured:F3} mesh_B/frame={meshBytes / (double)measured:F3} submit_B/frame={drawBytes / (double)measured:F3} draws={minDraws}..{maxDraws} max_vertices={maxVertices}"));
                    Exit();
                }
            }
            finally
            {
                if (target != null) { GraphicsDevice.SetRenderTarget(null); target.Dispose(); }
            }
            base.Draw(gameTime);
        }

        protected override void UnloadContent()
        {
            renderer?.Dispose();
            scene?.Dispose();
        }
    }
}
