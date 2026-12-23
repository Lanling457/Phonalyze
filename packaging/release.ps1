#requires -Version 5.1
# Build the Windows x64 portable archive and per-user installer.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if ($env:PHONALYZE_DEMO_DIR) {
    throw 'Unset PHONALYZE_DEMO_DIR before building public packages. Local demo audio must stay out of the public release.'
}
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $root '.tools'
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist 'Phonalyze'
$portable = Join-Path $dist 'Phonalyze-Windows-x64.zip'
$setup = Join-Path $dist 'Phonalyze-Setup-x64.exe'

function Get-PhonalyzeRuntime($package, $version, $expected) {
    $archive = Join-Path $tools "$package.$version.nupkg"
    if (Test-Path -LiteralPath $archive -PathType Leaf) {
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected) {
            throw "Incorrect SHA-256 for $archive. Move the stale archive aside and retry."
        }
        return $archive
    }

    [void][IO.Directory]::CreateDirectory($tools)
    $partial = "$archive.$([guid]::NewGuid().ToString('N')).part"
    $url = "https://api.nuget.org/v3-flatcontainer/$package/$version/$package.$version.nupkg"
    try {
        Invoke-WebRequest -Uri $url -OutFile $partial -UseBasicParsing -TimeoutSec 900
        if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $expected) {
            throw 'The downloaded ONNX Runtime archive failed SHA-256 verification.'
        }
        [IO.File]::Move($partial, $archive)
    } finally {
        if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
    }
    return $archive
}

$oldPath = $env:Path
$oldCargo = $env:CARGO_HOME
$oldRustup = $env:RUSTUP_HOME
$protocol = [Net.ServicePointManager]::SecurityProtocol
Push-Location -LiteralPath $root
try {
    if ($PSVersionTable.PSVersion.Major -eq 5) {
        [Net.ServicePointManager]::SecurityProtocol = $protocol -bor [Net.SecurityProtocolType]::Tls12
    }
    if (!(Get-Command cargo -CommandType Application -ErrorAction SilentlyContinue) -and
        (Test-Path -LiteralPath "$tools\cargo\bin\cargo.exe")) {
        $env:CARGO_HOME = Join-Path $tools 'cargo'
        $env:RUSTUP_HOME = Join-Path $tools 'rustup'
        $env:Path = "$env:CARGO_HOME\bin;$env:Path"
    }

    node build.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Web UI build failed.' }
    cargo build --release --locked --bin Phonalyze
    if ($LASTEXITCODE -ne 0) { throw 'Windows application build failed.' }
    node packaging/notices.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Dependency notice generation failed.' }

    # notices.cjs has written THIRD-PARTY.txt into the staging directory.
    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'target' }
    $files = [ordered]@{
        'Phonalyze.exe' = Join-Path $target 'release\Phonalyze.exe'
        'Install-Model.ps1' = Join-Path $PSScriptRoot 'Install-Model.ps1'
        'README.md' = Join-Path $root 'README.md'
        'LICENSE' = Join-Path $root 'LICENSE'
    }
    foreach ($name in $files.Keys) {
        Copy-Item -LiteralPath $files[$name] -Destination (Join-Path $stage $name) -Force
    }

    # Extract only Windows x64 redistributables and notices.
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $packages = @(
        @{
            Archive = Get-PhonalyzeRuntime 'microsoft.ml.onnxruntime.directml' '1.24.4' '57E9F11B73437BEF7A309496135D4C1F96B1A8E9DDBA60013FA27BFC1D788681'
            Files = [ordered]@{
                'onnxruntime.dll' = 'runtimes/win-x64/native/onnxruntime.dll'
                'onnxruntime_providers_shared.dll' = 'runtimes/win-x64/native/onnxruntime_providers_shared.dll'
                'ONNX-LICENSE.txt' = 'LICENSE'
                'ONNX-NOTICES.txt' = 'ThirdPartyNotices.txt'
            }
        }
        @{
            Archive = Get-PhonalyzeRuntime 'microsoft.ai.directml' '1.15.4' '4E7CB7DDCE8CF837A7A75DC029209B520CA0101470FCDF275C1F49736A3615B9'
            Files = [ordered]@{
                'DirectML.dll' = 'bin/x64-win/DirectML.dll'
                'DirectML-LICENSE.txt' = 'LICENSE.txt'
                'DirectML-NOTICES.txt' = 'ThirdPartyNotices.txt'
            }
        }
    )
    $runtimeFiles = foreach ($package in $packages) {
        $runtime = [IO.Compression.ZipFile]::OpenRead($package.Archive)
        try {
            foreach ($name in $package.Files.Keys) {
                $entry = $runtime.GetEntry($package.Files[$name])
                if (!$entry) { throw "Missing runtime entry for $name" }
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $stage $name), $true)
                $name
            }
        } finally {
            $runtime.Dispose()
        }
    }

    # Never recurse through a staging directory. It can also contain local
    # models, test media or settings that must stay out of both packages.
    $payload = @($files.Keys) + @($runtimeFiles) + @('THIRD-PARTY.txt')
    $temporaryZip = "$portable.$([guid]::NewGuid().ToString('N')).part"
    try {
        $zip = [IO.Compression.ZipFile]::Open($temporaryZip, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($name in $payload) {
                $path = Join-Path $stage $name
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $path, $name)
            }
        } finally {
            $zip.Dispose()
        }
        Move-Item -LiteralPath $temporaryZip -Destination $portable -Force
    } finally {
        if (Test-Path -LiteralPath $temporaryZip) { Remove-Item -LiteralPath $temporaryZip -Force }
    }

    & "$PSScriptRoot\installer.ps1" -InputDirectory $stage -OutputFile $setup
    $hashes = foreach ($file in @($portable, $setup)) {
        $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $([IO.Path]::GetFileName($file))"
    }
    [IO.File]::WriteAllLines((Join-Path $dist 'SHA256SUMS.txt'), [string[]]$hashes, [Text.Encoding]::ASCII)
    $hashes
} finally {
    Pop-Location
    $env:Path = $oldPath
    $env:CARGO_HOME = $oldCargo
    $env:RUSTUP_HOME = $oldRustup
    [Net.ServicePointManager]::SecurityProtocol = $protocol
}
