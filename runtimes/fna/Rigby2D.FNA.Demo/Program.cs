// SPDX-License-Identifier: MIT OR Apache-2.0
// Rigby2D FNA demo: plays a skeleton export in a window.
//
//   Rigby2D.FNA.Demo [skeleton.skel|.json atlas.atlas] [options]
//     --demo action|gallery|scene  interactive examples (default: the viewer below)
//     --animation <name>     animation to start with (default: the first one)
//     --count <n>            characters on screen (default 1); Up and Down change it while running
//     --screenshot <file>    render --frames frames at 1/60 s, save a PNG and exit
//     --frames <n>           frames before the screenshot (default 60)
//     --bench <seconds>      run without vsync for that long and print timings
//     --size <w>x<h>         window size (default 1280x720)
//     --driver <name>        FNA3D driver: D3D11, Vulkan, OpenGL... (default: FNA's choice)
//     --cpu-transform-limit <n>   RigbyRenderer.CpuTransformLimit (default 256)
//
// Keys: Space next animation, Up / Down more or fewer characters, Esc quit.
// The window title shows frames per second, draw calls, vertices and the CPU time of the frame.

using System;
using System.Globalization;
using System.IO;

#if RIGBY_MONOGAME
namespace Rigby2D.MonoGame.Demo
#else
namespace Rigby2D.Fna.Demo
#endif
{
    sealed class Options
    {
        public string Skeleton, Atlas, Animation, Screenshot, Driver, Showcase;
        public int Count = 1, Frames = 60, Width = 1280, Height = 720;
        public double Bench;
        public int CpuTransformLimit = -1;

        public static Options Parse(string[] args)
        {
            var o = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                string Next() => i + 1 < args.Length ? args[++i] : throw new ArgumentException($"{a} needs a value.");
                switch (a)
                {
                    case "--demo": o.Showcase = Next(); break;
                    case "--animation": o.Animation = Next(); break;
                    case "--count": o.Count = Math.Max(1, int.Parse(Next(), CultureInfo.InvariantCulture)); break;
                    case "--screenshot": o.Screenshot = Next(); break;
                    case "--frames": o.Frames = Math.Max(1, int.Parse(Next(), CultureInfo.InvariantCulture)); break;
                    case "--bench": o.Bench = double.Parse(Next(), CultureInfo.InvariantCulture); break;
                    case "--driver": o.Driver = Next(); break;
                    case "--cpu-transform-limit": o.CpuTransformLimit = int.Parse(Next(), CultureInfo.InvariantCulture); break;
                    case "--size":
                        var wh = Next().Split('x');
                        o.Width = int.Parse(wh[0], CultureInfo.InvariantCulture);
                        o.Height = int.Parse(wh[1], CultureInfo.InvariantCulture);
                        break;
                    default:
                        if (a.StartsWith("--", StringComparison.Ordinal)) throw new ArgumentException($"Unknown option {a}.");
                        if (o.Skeleton == null) o.Skeleton = a;
                        else if (o.Atlas == null) o.Atlas = a;
                        else throw new ArgumentException($"Unexpected argument {a}.");
                        break;
                }
            }
            if (o.Width < 320 || o.Height < 180)
                throw new ArgumentException("Window size must be at least 320x180.");
            if (o.Showcase != null)
            {
                if (o.Showcase != "action" && o.Showcase != "gallery" && o.Showcase != "scene")
                    throw new ArgumentException("Use --demo action, --demo gallery or --demo scene.");
                if (o.Skeleton != null || o.Animation != null || o.Count != 1 || o.CpuTransformLimit >= 0)
                    throw new ArgumentException("The showcases use the official demo exports. Use the viewer for --animation and --count.");
                if (o.Bench != 0 && (o.Showcase != "scene" || !double.IsFinite(o.Bench) || o.Bench < 0 || o.Screenshot != null))
                    throw new ArgumentException("Use a positive --bench duration with --demo scene, without --screenshot.");
                return o;
            }
            if (o.Skeleton == null)
            {
                string folder = FindRigbytron();
                o.Skeleton = Path.Combine(folder, "rigbytron.skel");
                o.Atlas = Path.Combine(folder, "rigbytron.atlas");
            }
            else if (o.Atlas == null) o.Atlas = Path.ChangeExtension(o.Skeleton, ".atlas");
            return o;
        }

        // branding/rigbytron/export, searched upwards from the program's folder.
        static string FindRigbytron()
        {
            for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            {
                string candidate = Path.Combine(dir.FullName, "branding", "rigbytron", "export");
                if (File.Exists(Path.Combine(candidate, "rigbytron.skel"))) return candidate;
            }
            throw new FileNotFoundException("Rigbytron was not found (branding/rigbytron/export): pass a skeleton and an atlas.");
        }
    }

    static class Program
    {
#if RIGBY_MONOGAME
        internal const string BackendName = "MonoGame";
#else
        internal const string BackendName = "FNA";
#endif
        static int Main(string[] args)
        {
            Options options;
            try { options = Options.Parse(args); }
            catch (Exception e) when (e is ArgumentException || e is FormatException || e is FileNotFoundException)
            {
                Console.Error.WriteLine(e.Message);
                return 2;
            }
            // FNA reads the driver when it starts, so this goes before the game is created.
#if RIGBY_MONOGAME
            if (options.Driver != null)
            {
                Console.Error.WriteLine("Select the MonoGame backend at build time with MonoGameBackend=DesktopGL or WindowsDX.");
                return 2;
            }
#else
            if (options.Driver != null) Environment.SetEnvironmentVariable("FNA3D_FORCE_DRIVER", options.Driver);
#endif
            if (options.Showcase == "scene")
            {
                using (var scene = new SceneDemoGame(options))
                {
                    scene.Run();
                    return scene.ExitCode;
                }
            }
            if (options.Showcase != null)
            {
                using (var showcase = new ShowcaseGame(options))
                {
                    showcase.Run();
                    return showcase.ExitCode;
                }
            }
            using (var game = new DemoGame(options))
            {
                game.Run();
                return game.ExitCode;
            }
        }
    }
}
