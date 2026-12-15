# MonoGame validation

The Windows test run used MonoGame 3.8.6.1, .NET 8, an RTX 2060 and FNA
26.12 (D3D11) as the reference. The candidate uses the upstream core and
clipping from develop at 8cd9818. Counts below are assertions or individual
frame comparisons, not test methods.

| Windows check | Result |
| --- | --- |
| CPU suite | 121,859 assertions each on DesktopGL, WindowsDX and FNA |
| Synthetic GPU smoke | 25 per MonoGame backend and profile |
| Dynamic and resident geometry | 39 HiDef and 38 Reach per renderer |
| Synthetic RGBA8 readbacks | 48/48 identical to FNA |
| Official rig and scene readbacks | 76/76 identical to FNA |
| Device recreation | Two sequential devices per MonoGame backend |

Each 640 x 360 readback was compared byte for byte. The official set covers
20 captures per backend/profile except WindowsDX Reach (16). The four large
stage captures require HiDef on WindowsDX. Viewer frames 1, 60 and 180 and
the scene at frame 180 matched FNA. Action and gallery differed only in the
framework label. DesktopGL and WindowsDX screenshots matched each other.

Ubuntu under WSLg (Mesa D3D12, Intel UHD 630) passed the CPU suite and both
GPU smoke profiles and rendered all four demos. This was a functional test.
Pixel equality across drivers, native Linux, macOS and consoles remain unverified.

## Effect compatibility on Windows

With .NET SDK 8.0.428 and an RTX 2060, the checked-in 3.8.6.1 effects
passed all 25 GPU smoke checks per profile (Reach and HiDef) on DesktopGL
and WindowsDX with both 3.8.5.1 and 3.8.6.1. The 3.8.4.1 reader rejected
the effect header before drawing on both backends. Other versions within
the dependency range have not been tested.

## Reproduce the included tests

Run from the repository root. Set `$backend` to `WindowsDX` on Windows to
repeat the same checks with Direct3D.

```powershell
$backend = 'DesktopGL'
$target = if ($backend -eq 'WindowsDX') { 'net8.0-windows' } else { 'net8.0' }
$runtime = 'runtimes/monogame/Rigby2D.MonoGame'
dotnet run -c Release -f $target --project "$runtime.Tests" -p:MonoGameBackend=$backend
dotnet run -c Release -f $target --project "$runtime.GpuSmoke" -p:MonoGameBackend=$backend -- --reach
dotnet run -c Release -f $target --project "$runtime.GpuSmoke" -p:MonoGameBackend=$backend -- --hidef
dotnet run -c Release -f $target --project "$runtime.Demo" -p:MonoGameBackend=$backend -- --demo scene --size 640x360 --frames 180 --screenshot scene.png
dotnet pack -c Release $runtime -p:MonoGameBackend=$backend -o ./artifacts
```

The workflow runs CPU tests and builds the demo, GPU smoke executable and
package. GPU smoke needs a graphics context. Frame comparisons, device
recreation, VB consumers and benchmarks used separate local harnesses.
Demo artwork is excluded from the packages.
