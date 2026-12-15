#requires -Version 5.1
# Run this optional downloader from the installed application directory.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$name = 'UVR-MDX-NET-Voc_FT.onnx'
# Prefer this project's release asset; the original UVR repository is the fallback.
$url = "https://github.com/lululu0515/Phonalyze/releases/download/v1.0.0/$name"
$fallback = "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/$name"
$expected = '534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111'
$directory = Join-Path $PSScriptRoot 'models'
$model = Join-Path $directory $name

if (Test-Path -LiteralPath $model) {
    if ((Get-FileHash -LiteralPath $model -Algorithm SHA256).Hash -eq $expected) {
        Write-Host "模型已安装，校验通过。$model"
        return
    }
    throw "已有同名文件，但校验值不符。原文件已保留，请将它移到其他位置后再重试。$model"
}

[void][IO.Directory]::CreateDirectory($directory)
$partial = Join-Path $directory "$name.$([guid]::NewGuid().ToString('N')).part"
$protocol = [Net.ServicePointManager]::SecurityProtocol
try {
    if ($PSVersionTable.PSVersion.Major -eq 5) {
        [Net.ServicePointManager]::SecurityProtocol = $protocol -bor [Net.SecurityProtocolType]::Tls12
    }
    Write-Host "正在从 GitHub 下载可选的人声分离模型 $name …"
    try {
        Invoke-WebRequest -Uri $url -OutFile $partial -UseBasicParsing -TimeoutSec 900
    } catch {
        Write-Host "本项目 Releases 下载失败，尝试从 UVR 原始仓库获取…"
        if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
        Invoke-WebRequest -Uri $fallback -OutFile $partial -UseBasicParsing -TimeoutSec 900
    }
    if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $expected) {
        throw '下载文件的 SHA-256 校验失败，未安装模型。请检查网络后重试。'
    }

    # Same-directory rename publishes a complete verified model. File.Move
    # also refuses to overwrite a file installed by a concurrent download.
    [IO.File]::Move($partial, $model)
    Write-Host "模型已安装。请重新启动 Phonalyze。$model"
} finally {
    [Net.ServicePointManager]::SecurityProtocol = $protocol
    if (Test-Path -LiteralPath $partial) {
        Remove-Item -LiteralPath $partial -Force
    }
}
