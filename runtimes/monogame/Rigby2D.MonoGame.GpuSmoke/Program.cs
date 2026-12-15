// SPDX-License-Identifier: MIT OR Apache-2.0
using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using Rigby2D;
#if RIGBY_MONOGAME
using Rigby2D.MonoGame;
#else
using Rigby2D.Fna;
#endif
using XnaColor = Microsoft.Xna.Framework.Color;
using XnaBlend = Microsoft.Xna.Framework.Graphics.Blend;

static class Program
{
    static int Main(string[] args)
    {
        try
        {
            using var game = new Probe(args.Contains("--reach") ? GraphicsProfile.Reach : GraphicsProfile.HiDef);
            game.Run();
            return game.Passed ? 0 : 1;
        }
        catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
    }
}

sealed class Probe : Game
{
    readonly GraphicsDeviceManager manager;
    readonly Matrix projection = Matrix.CreateOrthographicOffCenter(-32, 32, -32, 32, -1, 1);
    int checks;
    public bool Passed { get; private set; }

    public Probe(GraphicsProfile profile)
    {
        manager = new GraphicsDeviceManager(this) {
            GraphicsProfile = profile, PreferredBackBufferWidth = 128,
            PreferredBackBufferHeight = 128, SynchronizeWithVerticalRetrace = false
        };
        IsFixedTimeStep = false;
        Window.Title = "Rigby2D MonoGame M2 - one-frame GPU smoke";
    }

    void Check(bool ok, string name)
    {
        if (!ok) throw new InvalidOperationException(name);
        checks++;
        Console.WriteLine("ok " + name);
    }

    static int Byte(double x) => (int)Math.Round(Math.Min(1, Math.Max(0, x)) * 255);
    static double[] Channels(XnaColor c) => new[] { c.R / 255.0, c.G / 255.0, c.B / 255.0, c.A / 255.0 };
    static XnaColor Reference(XnaColor tex, XnaColor light, XnaColor dark, bool pma, XnaColor bg, Rigby2D.Blend? blend)
    {
        var t = Channels(tex); var l = Channels(light); var d = Channels(dark); var b = Channels(bg);
        var s = new double[4];
        for (int i = 0; i < 3; i++)
        {
            double p = pma ? t[i] : t[i] * t[3];
            s[i] = (p * l[i] + (t[3] - p) * d[i] * d[3]) * l[3];
        }
        s[3] = t[3] * l[3];
        if (blend.HasValue)
        {
            for (int i = 0; i < 4; i++)
                s[i] = blend.Value switch
                {
                    Rigby2D.Blend.Normal => s[i] + b[i] * (1 - s[3]),
                    Rigby2D.Blend.Additive => s[i] + b[i],
                    Rigby2D.Blend.Multiply => s[i] * b[i] + b[i] * (1 - s[3]),
                    Rigby2D.Blend.Screen => s[i] + b[i] * (1 - s[i]),
                    _ => throw new ArgumentOutOfRangeException()
                };
        }
        return new XnaColor(Byte(s[0]), Byte(s[1]), Byte(s[2]), Byte(s[3]));
    }

    static bool Near(XnaColor a, XnaColor b) => Math.Abs(a.R - b.R) <= 2 && Math.Abs(a.G - b.G) <= 2 &&
        Math.Abs(a.B - b.B) <= 2 && Math.Abs(a.A - b.A) <= 2;

    XnaColor[] Read(RenderTarget2D target)
    {
        GraphicsDevice.SetRenderTarget(null);
        var pixels = new XnaColor[64 * 64];
        target.GetData(pixels);
        return pixels;
    }

    void ShaderTests(RenderTarget2D target)
    {
        var device = GraphicsDevice;
        using var effect = new RigbyEffect(device);
        using var page = new Texture2D(device, 1, 1, false, SurfaceFormat.Color);
        var light = new XnaColor(160, 220, 128, 192);
        var dark = new XnaColor(32, 64, 96, 255);
        var straight = new XnaColor(200, 100, 50, 128);
        var premultiplied = new XnaColor(100, 50, 25, 128);
        var bg = new XnaColor(30, 60, 90, 173);
        var verts = new RigbyVertex[4];
        short[] indices = { 0, 1, 2, 0, 2, 3 };
        Vector3[] positions = { new Vector3(-16,-16,0), new Vector3(16,-16,0), new Vector3(16,16,0), new Vector3(-16,16,0) };
        void Case(string name, XnaColor tex, bool pma, XnaColor darkColor, Rigby2D.Blend? blend, XnaColor clear)
        {
            device.SetRenderTarget(null);
            device.Textures[0] = null;
            page.SetData(new[] { tex });
            for (int i = 0; i < 4; i++) verts[i] = new RigbyVertex { Position = positions[i], Light = light,
                Dark = darkColor, TextureCoordinate = new Vector2(.5f,.5f) };
            device.SetRenderTarget(target);
            device.Clear(clear);
            device.RasterizerState = RasterizerState.CullNone;
            device.DepthStencilState = DepthStencilState.None;
            device.BlendState = blend.HasValue ? RigbyRenderer.BlendStateFor(device, blend.Value) : BlendState.Opaque;
            effect.WorldViewProjection = projection;
            effect.Texture = page;
            effect.PremultipliedAlpha = pma;
            effect.CurrentTechnique.Passes[0].Apply();
            device.SamplerStates[0] = SamplerState.PointClamp;
            device.DrawUserIndexedPrimitives(PrimitiveType.TriangleList, verts, 0, 4, indices, 0, 2);
            var pixel = Read(target)[32 * 64 + 32];
            var expected = Reference(tex, light, darkColor, pma, clear, blend);
            Check(Near(pixel, expected), name + " actual=" + pixel + " expected=" + expected);
        }
        Case("straight two-color", straight, false, dark, null, XnaColor.Transparent);
        Case("PMA two-color", premultiplied, true, dark, null, XnaColor.Transparent);
        Case("absent dark tint", straight, false, new XnaColor(255,255,255,0), null, XnaColor.Transparent);
        Case("zero alpha", new XnaColor(255,127,63,0), false, dark, null, XnaColor.Transparent);
        foreach (var mode in new[] { Rigby2D.Blend.Normal, Rigby2D.Blend.Additive, Rigby2D.Blend.Multiply, Rigby2D.Blend.Screen })
            Case("blend " + mode, premultiplied, true, dark, mode, bg);
        device.Textures[0] = null;
    }

    const string RigJson = @"{
      ""skeleton"": { ""spine"": ""4.2.40"" },
      ""bones"": [ { ""name"": ""root"" } ],
      ""slots"": [ { ""name"": ""body"", ""bone"": ""root"", ""attachment"": ""body"" } ],
      ""skins"": [ { ""name"": ""default"", ""attachments"": { ""body"": { ""body"": { ""width"": 20, ""height"": 20 } } } } ],
      ""animations"": { ""move"": { ""bones"": { ""root"": { ""translate"": [ { ""time"": 0, ""x"": 0, ""y"": 0 }, { ""time"": 1, ""x"": 24, ""y"": 0 } ] } } } }
    }";
    const string RigAtlas = "page.png\nsize: 4, 4\nfilter: Nearest, Nearest\npma: true\nbody\nbounds: 0, 0, 4, 4\n";

    void RendererTests(RenderTarget2D target)
    {
        var device = GraphicsDevice;
        using var page = new Texture2D(device, 4, 4, false, SurfaceFormat.Color);
        page.SetData(Enumerable.Repeat(new XnaColor(200,100,50,255),16).ToArray());
        var data = Skeletons.Load(Encoding.UTF8.GetBytes(RigJson));
        using var skeleton = new RigbySkeleton(data, Atlas.Parse(RigAtlas), new[] { page }, false);
        var character = new RigbyCharacter(skeleton);
        character.State.SetAnimation(data, 0, "move", false, 0);
        using var renderer = new RigbyRenderer(device);
        XnaColor[] Render(Matrix world, int transformLimit)
        {
            renderer.CpuTransformLimit = transformLimit;
            device.SetRenderTarget(target);
            device.Clear(XnaColor.Transparent);
            renderer.Begin(projection);
            renderer.Draw(character, world);
            renderer.End();
            return Read(target);
        }
        character.Update(0);
        var a = Render(Matrix.Identity, int.MaxValue);
        Check(renderer.DrawCalls == 1 && renderer.TriangleCount == 2, "one dynamic draw and two triangles");
        Check(a[32*64+32].A == 255, "animated character visible at start");
        character.Update(.5);
        var b = Render(Matrix.Identity, int.MaxValue);
        Check(!a.SequenceEqual(b) && b.Any(p => p.A == 255), "animation changes rendered pixels");
        var cpu = Render(Matrix.CreateTranslation(-8,0,0), int.MaxValue);
        var gpu = Render(Matrix.CreateTranslation(-8,0,0), 0);
        Check(cpu.SequenceEqual(gpu), "CPU/GPU world transforms agree pixel-for-pixel");
        using (var debug = new RigbyDebugRenderer(device))
        {
            device.SetRenderTarget(target);
            device.Clear(XnaColor.Transparent);
            debug.Draw(character, Matrix.Identity, projection);
            Check(debug.LineCount == 2 && Read(target).Any(pixel => pixel.A != 0),
                "local axes render on a zero-length root");
            debug.ShowAxes = false;
            debug.Draw(character, Matrix.Identity, projection);
            Check(debug.LineCount == 0, "disabling axes removes the overlay");
        }
        // Repeat dynamic uploads; this small fixture does not establish a buffer wrap.
        for (int i = 0; i < 12; i++)
            Check(gpu.SequenceEqual(Render(Matrix.CreateTranslation(-8,0,0),0)), "dynamic ring frame " + i);
        device.Textures[0] = null;
    }

    void StreamTests()
    {
        using var skeleton = new MemoryStream(Encoding.UTF8.GetBytes(RigJson));
        using var atlas = new MemoryStream(Encoding.UTF8.GetBytes(RigAtlas));
        using var png = new MemoryStream();
        using var texture = new Texture2D(GraphicsDevice, 4, 4);
        texture.SetData(Enumerable.Repeat(XnaColor.White, 16).ToArray());
        texture.SaveAsPng(png, 4, 4);
        // A decompression stream exercises decoders that need a seekable input.
        using var compressed = new MemoryStream();
        using (var encoder = new GZipStream(compressed, CompressionLevel.Fastest, leaveOpen: true))
            png.WriteTo(encoder);
        compressed.Position = 0;
        using var page = new GZipStream(compressed, CompressionMode.Decompress);
        using var asset = RigbySkeleton.Load(GraphicsDevice, skeleton, atlas,
            name => name == "page.png" ? page : throw new InvalidDataException(name));
        Check(skeleton.CanRead && atlas.CanRead && !compressed.CanRead, "stream ownership after loading");
        Check(asset.Pages.Length == 1 && asset.Pages[0].Width == 4, "provider texture decoded");

        skeleton.Position = atlas.Position = 0;
        try
        {
            using var missing = RigbySkeleton.Load(GraphicsDevice, skeleton, atlas, name => null);
            throw new InvalidOperationException("Missing page accepted");
        }
        catch (FileNotFoundException ex)
        {
            Check(ex.FileName == "page.png" && skeleton.CanRead && atlas.CanRead,
                "missing page identifies the file and preserves input streams");
        }
    }

    protected override void Draw(GameTime gameTime)
    {
        Console.WriteLine("Graphics profile: " + GraphicsDevice.GraphicsProfile + "; adapter: " + GraphicsDevice.Adapter.Description);
        using var target = new RenderTarget2D(GraphicsDevice, 64, 64, false, SurfaceFormat.Color,
            DepthFormat.None, 0, RenderTargetUsage.PreserveContents);
        var resources = typeof(RigbyEffect).Assembly.GetManifestResourceNames();
        Check(resources.Contains("Rigby2D.MonoGame.RigbySkeleton.OpenGL.mgfxo") &&
              resources.Contains("Rigby2D.MonoGame.RigbySkeleton.DirectX_11.mgfxo"), "both MGFX resources embedded");
        ShaderTests(target);
        StreamTests();
        RendererTests(target);
        Passed = true;
        Console.WriteLine("PASS GPU: " + checks + " checks");
        Exit();
    }
}
