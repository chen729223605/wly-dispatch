param(
    [ValidateSet('x64')] [string[]]$Architecture = @('x64'),
    [string]$OutputDirectory,
    [string]$TemporaryDirectory,
    [string]$CargoTargetDirectory,
    [switch]$SkipInstaller,
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$desktop = Join-Path $project 'desktop'
$appConfig = Get-Content -LiteralPath (Join-Path $desktop 'src-tauri/tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $appConfig.version
$instructionsPath = Join-Path $project 'docs/使用说明.txt'
$instructions = Get-Content -LiteralPath $instructionsPath -Raw -Encoding UTF8
if ($instructions -notmatch ('(?m)^卧龙吟日常助手 v' + [regex]::Escape($version) + '\r?$')) {
    throw ('使用说明版本与应用版本 v' + $version + ' 不一致，请先更新 docs/使用说明.txt。')
}
if (!$OutputDirectory) { $OutputDirectory = Join-Path $project "releases/v$version" }
if (!$CargoTargetDirectory) { $CargoTargetDirectory = Join-Path $project '.build/target' }
$runtimeRoot = Join-Path $project '.build/runtime/node-win-x64'
foreach ($arch in $Architecture) {
    foreach ($name in @('node.exe','LICENSE')) {
        $runtimeFile = Join-Path $runtimeRoot $name
        if (!(Test-Path -LiteralPath $runtimeFile -PathType Leaf)) { throw "Missing Node.js runtime file: $runtimeFile" }
    }
}
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
foreach ($arch in $Architecture) {
    $extensions = @('便携.zip')
    if (!$SkipInstaller) { $extensions += '安装.exe' }
    foreach ($extension in $extensions) {
        $artifact = Join-Path $OutputDirectory "卧龙吟日常助手-v$version-$arch-$extension"
        if (Test-Path -LiteralPath $artifact) { throw "发布物已存在：$artifact。请指定新的输出目录。" }
    }
}
$created = New-Item -ItemType Directory -Force -Path $OutputDirectory
$OutputDirectory = $created.FullName
if (!$TemporaryDirectory) {
    $workspace = Split-Path -Parent $project
    $runId = '{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss-fff'), ([guid]::NewGuid().ToString('N').Substring(0,8))
    $TemporaryDirectory = Join-Path $workspace "temp/wly-dispatch/package-$runId"
}
$stage = (New-Item -ItemType Directory -Force -Path $TemporaryDirectory).FullName
# Windows PowerShell 5.1 needs the assembly that defines ZipArchiveMode loaded explicitly.
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
Push-Location $desktop
try {
    foreach ($arch in $Architecture) {
        $target = 'x86_64-pc-windows-msvc'
        $dir = (New-Item -ItemType Directory -Force -Path (Join-Path $stage $arch)).FullName
        $engine = (New-Item -ItemType Directory -Force -Path (Join-Path $dir 'engine')).FullName
        $configPath = Join-Path $dir 'bundle.json'
        foreach ($name in @('node.exe','LICENSE')) {
            $source = Join-Path $runtimeRoot $name
            Copy-Item -LiteralPath $source -Destination (Join-Path $engine $name) -Force
        }
        $modules = @(
            Get-ChildItem -LiteralPath (Join-Path $project 'engine') -Recurse -File -Filter '*.mjs'
            Get-Item -LiteralPath (Join-Path $project 'desktop/worker/desktop-worker.mjs')
        )
        $files = @('node.exe','LICENSE')
        foreach ($module in $modules) {
            $relative = $module.FullName.Substring($project.Length + 1).Replace('\','/')
            $targetFile = Join-Path $engine $relative
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $targetFile) | Out-Null
            Copy-Item -LiteralPath $module.FullName -Destination $targetFile -Force
            $files += $relative
        }
        $resources = @{}
        foreach ($file in $files) {
            $resources[(Join-Path $engine $file).Replace('\','/')] = "engine/$file"
        }
        $configuration = @{ bundle = @{ resources = $resources } } | ConvertTo-Json -Depth 6
        [IO.File]::WriteAllText($configPath, $configuration, [Text.UTF8Encoding]::new($false))
        if (!$SkipBuild) {
            if (!$npm) { throw '构建需要 Node.js 24 和 npm。' }
            $env:CARGO_TARGET_DIR = $CargoTargetDirectory
            $flags = @('run','tauri','--','build','--target',$target,'--config',$configPath)
            if ($SkipInstaller) { $flags += '--no-bundle' }
            & $npm.Source @flags
            if ($LASTEXITCODE -ne 0) { throw "Tauri 构建失败 ($arch)" }
        }
        $release = Join-Path $CargoTargetDirectory "$target/release"
        $executable = Join-Path $release 'wly-dispatch.exe'
        if (!(Test-Path -LiteralPath $executable -PathType Leaf)) { throw "找不到桌面程序 $executable" }
        if (!$SkipInstaller) {
            $setupName = "{0}_{1}_{2}-setup.exe" -f $appConfig.productName, $version, $arch
            $setup = Get-Item -LiteralPath (Join-Path $release "bundle/nsis/$setupName") -ErrorAction SilentlyContinue
            if (!$setup) { throw "找不到 $arch NSIS 安装包" }
        }
        $targetExe = Join-Path $dir '卧龙吟日常助手.exe'
        Copy-Item -LiteralPath $executable -Destination $targetExe -Force
        $output = Join-Path $OutputDirectory "卧龙吟日常助手-v$version-$arch-便携.zip"
        $stagedZip = Join-Path $dir ("portable-{0}.zip" -f [guid]::NewGuid())
        $archive = [IO.Compression.ZipFile]::Open($stagedZip, [IO.Compression.ZipArchiveMode]::Create, [Text.Encoding]::UTF8)
        try {
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $targetExe, '卧龙吟日常助手.exe')
            foreach ($file in $files) {
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Join-Path $engine $file), "engine/$file")
            }
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $instructionsPath, '使用说明.txt')
        } finally { $archive.Dispose() }
        [IO.File]::Copy($stagedZip, $output, $false)
        Write-Host "已生成 $output"
        if (!$SkipInstaller) {
            $installer = Join-Path $OutputDirectory "卧龙吟日常助手-v$version-$arch-安装.exe"
            [IO.File]::Copy($setup.FullName, $installer, $false)
            Write-Host "已生成 $installer"
        }
    }
} finally {
    Pop-Location
}
