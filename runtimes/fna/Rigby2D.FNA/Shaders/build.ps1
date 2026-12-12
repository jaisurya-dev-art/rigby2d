# SPDX-License-Identifier: MIT OR Apache-2.0
# Compiles RigbySkeleton.fx into RigbySkeleton.fxb, the D3D9 effect binary FNA loads (fx_2_0).
# The .fxb is checked in, so only whoever changes the shader needs this: fxc.exe comes with the
# Windows SDK (on Linux and macOS, run it under Wine).
#
#   pwsh runtimes/fna/Rigby2D.FNA/Shaders/build.ps1 [-Fxc <path to fxc.exe>]
param([string]$Fxc)

$ErrorActionPreference = 'Stop'
if (-not $Fxc) {
    $kits = 'C:\Program Files (x86)\Windows Kits\10\bin'
    if (Test-Path $kits) {
        $Fxc = Get-ChildItem $kits -Directory | Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName 'x64\fxc.exe' } | Where-Object { Test-Path $_ } | Select-Object -First 1
    }
}
if (-not $Fxc -or -not (Test-Path $Fxc)) { throw 'fxc.exe was not found: install the Windows SDK or pass -Fxc <path>.' }

$source = Join-Path $PSScriptRoot 'RigbySkeleton.fx'
$output = Join-Path $PSScriptRoot 'RigbySkeleton.fxb'
& $Fxc /nologo /T fx_2_0 /O3 /Fo $output $source
if ($LASTEXITCODE -ne 0) { throw "fxc failed with exit code $LASTEXITCODE" }
Write-Host "fxc $((Get-Item $Fxc).VersionInfo.FileVersion): $output"
Write-Host "SHA-256 $((Get-FileHash $output -Algorithm SHA256).Hash)"
