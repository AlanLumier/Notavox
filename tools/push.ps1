<#
.SYNOPSIS
    推送分支到 origin，直连失败时自动改走本地隧道。

.DESCRIPTION
    正常网络下直连 github.com 最快；一旦 DNS 被污染或链路被重置，直连会超时/断流，
    此时拉起 tools/github-tunnel.js，用 http.proxy 把流量导到可用边缘 IP 再推一次。

.PARAMETER Branch
    要推送的分支，默认 main。

.PARAMETER Port
    隧道监听端口，默认 8877。

.PARAMETER NodePath
    node 可执行文件路径，默认取 PATH 中的 node。

.EXAMPLE
    pwsh -File tools/push.ps1
#>
[CmdletBinding()]
param(
    [string]$Branch = 'main',
    [int]$Port = 8877,
    [string]$NodePath = 'node'
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$tunnelScript = Join-Path $repoRoot 'tools\github-tunnel.js'

function Test-TunnelPort {
    param([int]$Port)

    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $client.Connect('127.0.0.1', $Port)
        return $true
    }
    catch {
        return $false
    }
    finally {
        $client.Dispose()
    }
}

function Start-Tunnel {
    param([int]$Port, [string]$NodePath)

    $node = (Get-Command $NodePath -ErrorAction SilentlyContinue).Source
    if (-not $node) {
        throw "未找到 node（$NodePath）：请安装 Node.js 或通过 -NodePath 指定路径"
    }

    Start-Process -FilePath $node -ArgumentList $tunnelScript -WindowStyle Hidden

    for ($i = 0; $i -lt 20 -and -not (Test-TunnelPort -Port $Port); $i++) {
        Start-Sleep -Milliseconds 250
    }

    if (-not (Test-TunnelPort -Port $Port)) {
        throw "隧道未能在 127.0.0.1:$Port 启动"
    }

    Write-Host "已启动隧道 127.0.0.1:$Port"
}

Push-Location $repoRoot
try {
    Write-Host '尝试直连推送 …'
    git push origin $Branch
    if ($LASTEXITCODE -eq 0) {
        Write-Host '直连推送成功'
        exit 0
    }

    Write-Host '直连失败，改用本地隧道重试 …'
    if (-not (Test-TunnelPort -Port $Port)) {
        Start-Tunnel -Port $Port -NodePath $NodePath
    }

    git -c "http.proxy=http://127.0.0.1:$Port" push origin $Branch
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
