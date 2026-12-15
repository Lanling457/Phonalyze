# Build the per-user Windows installer from an already assembled release folder.
# Usage: powershell -File packaging/installer.ps1
[CmdletBinding()]
param(
    [string]$InputDirectory = "$PSScriptRoot\..\dist\Phonalyze",
    [string]$OutputFile = "$PSScriptRoot\..\dist\Phonalyze-Setup-x64.exe",
    [string]$MakeNSIS
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$inputPath = (Resolve-Path -LiteralPath $InputDirectory).ProviderPath
$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputFile)
$manifest = Get-Content -Raw -LiteralPath (Join-Path $root 'Cargo.toml')
$version = [regex]::Match($manifest, '(?m)^version\s*=\s*"(\d+\.\d+\.\d+)"').Groups[1].Value
if (!$version) { throw 'Expected a numeric major.minor.patch package version.' }

if (!$MakeNSIS) {
    # Portable, version-pinned compiler. A local build never needs admin rights.
    $tools = Join-Path $root '.tools'
    $compilerDir = Join-Path $tools 'NSIS'
    $MakeNSIS = Join-Path $compilerDir 'nsis-3.13\Bin\makensis.exe'
    if (!(Test-Path -LiteralPath $MakeNSIS -PathType Leaf)) {
        $zip = Join-Path $tools 'nsis-3.13.zip'
        $sha256 = 'BA63DFFC4410EE89193E1CB5A41989991BD77C61068DA17E3156D136B7B0B3D8'
        if (!(Test-Path -LiteralPath $zip -PathType Leaf)) {
            [void][IO.Directory]::CreateDirectory($tools)
            $url = 'https://downloads.sourceforge.net/project/nsis/NSIS%203/3.13/nsis-3.13.zip'
            Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
        }
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $sha256) {
            throw "Incorrect SHA256 for $zip"
        }
        Expand-Archive -LiteralPath $zip -DestinationPath $compilerDir -Force
    }
}

[void][IO.Directory]::CreateDirectory((Split-Path -Parent $outputPath))
$arguments = @(
    '/NOCONFIG', '/WX', '/V3', '/INPUTCHARSET', 'UTF8',
    "/DAPP_VERSION=$version", "/DAPP_DIR=$inputPath", "/DSETUP_FILE=$outputPath",
    (Join-Path $PSScriptRoot 'installer.nsi')
)
& $MakeNSIS @arguments
if ($LASTEXITCODE -ne 0) { throw "NSIS compilation failed with status $LASTEXITCODE." }
Get-Item -LiteralPath $outputPath
