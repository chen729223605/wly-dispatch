param(
    [string]$OutputDirectory,
    [string]$TemporaryDirectory,
    [switch]$SkipInstaller
)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$localTools = Join-Path $project '.build/toolchain'
if (!(Get-Command npm.cmd -ErrorAction SilentlyContinue)) { throw 'Install Node.js 24 and npm before building.' }

$rustDist = Join-Path $localTools 'rust-dist'
if (Test-Path -LiteralPath $rustDist) {
    $rust = Join-Path $rustDist 'rustc-1.100.1-x86_64-pc-windows-msvc/rustc/bin'
    $cargo = Join-Path $rustDist 'cargo-1.100.1-x86_64-pc-windows-msvc/cargo/bin'
    $env:Path = "$rust;$cargo;$env:Path"
}
if (!(Get-Command cargo -ErrorAction SilentlyContinue) -or !(Get-Command rustc -ErrorAction SilentlyContinue)) {
    throw 'Install Rust and the x86_64-pc-windows-msvc target. See docs/build.md.'
}
$cargoCache = Join-Path $project '.build/cache/cargo'
if (Test-Path -LiteralPath $cargoCache) { $env:CARGO_HOME = $cargoCache }

$nsis = Join-Path $localTools 'nsis-3.13'
if (Test-Path -LiteralPath (Join-Path $nsis 'makensis.exe')) { $env:NSIS_PATH = $nsis }

if ($env:VSCMD_ARG_TGT_ARCH -ne 'x64') {
    $vc = @(
        (Join-Path $localTools 'vs/VC/Auxiliary/Build/vcvars64.bat')
        (Join-Path $project '.build/vs/VC/Auxiliary/Build/vcvars64.bat')
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$vc) {
        $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
        if (Test-Path -LiteralPath $vswhere) {
            $install = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
            if ($install) { $vc = Join-Path $install 'VC/Auxiliary/Build/vcvars64.bat' }
        }
    }
    if (!$vc -or !(Test-Path -LiteralPath $vc)) { throw 'Install Visual Studio C++ Build Tools and a Windows SDK. See docs/build.md.' }
    $quote = [char]34
    $activation = "$quote$quote$vc$quote >nul && set$quote"
    $settings = cmd.exe /d /s /c $activation
    if ($LASTEXITCODE -ne 0) { throw 'Could not activate the x64 MSVC environment.' }
    foreach ($line in $settings) {
        if ($line -match '^(?<key>[^=]+)=(?<value>.*)$') {
            [Environment]::SetEnvironmentVariable($Matches.key, $Matches.value, 'Process')
        }
    }
}
if (!$env:WindowsSdkDir -or !(Get-Command link.exe -ErrorAction SilentlyContinue)) {
    throw 'The x64 MSVC linker or the Windows SDK is unavailable.'
}
$env:CARGO_PROFILE_RELEASE_LTO = 'false'
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '16'
& node (Join-Path $project 'scripts/check-repository.mjs') --sync-version
if ($LASTEXITCODE -ne 0) { throw 'Could not synchronize project versions.' }
& (Join-Path $PSScriptRoot 'package.ps1') @PSBoundParameters
