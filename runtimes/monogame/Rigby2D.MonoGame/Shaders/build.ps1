# SPDX-License-Identifier: MIT OR Apache-2.0
# Compile the common HLSL source with the existing MonoGame 3.8.6.1 tool.
param([Parameter(Mandatory=$true)][string]$Mgfxc)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $Mgfxc -PathType Leaf)) { throw 'Pass the existing matching mgfxc.dll.' }
$compiler = (Resolve-Path -LiteralPath $Mgfxc).Path
# MGFX stores the source argument in the effect. Keep it independent of the checkout path.
Push-Location (Join-Path $PSScriptRoot '../../../fna/Rigby2D.FNA/Shaders')
try {
    foreach ($profile in @('OpenGL', 'DirectX_11')) {
        $out = Join-Path $PSScriptRoot "RigbySkeleton.$profile.mgfxo"
        & dotnet $compiler RigbySkeleton.fx $out "/Profile:$profile" '/Defines:RIGBY_MGFX=1'
        if ($LASTEXITCODE -ne 0) { throw "mgfxc failed for $profile" }
        Get-FileHash $out -Algorithm SHA256
    }
} finally {
    Pop-Location
}
