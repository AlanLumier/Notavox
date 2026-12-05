<#
.SYNOPSIS
    在当前网络下推送分支到 origin。

.DESCRIPTION
    系统 DNS 可能把 github.com 解析到不可达节点，直连会超时或连接被重置。
    脚本先确保本地 CONNECT 隧道（tools/github-tunnel.js）在运行，再通过它推送。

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

Push-Location $repoRoot
try {
    if (-not (Test-TunnelPort -Port $Port)) {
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

    git -c "http.proxy=http://127.0.0.1:$Port" push origin $Branch
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
