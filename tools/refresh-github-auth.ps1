<#
.SYNOPSIS
    刷新本仓库的 GitHub 推送凭据。

.DESCRIPTION
    从 gh 已登录账户读取 token，生成 Basic 认证头并写入仓库本地配置
    http.https://github.com/.extraheader。

    不用 credential.helper 的原因：git 调用 helper 一律经过 sh.exe，
    受限环境（沙箱、精简容器）里 sh.exe 无法创建信号管道，提交与推送会被卡死。

.PARAMETER Clear
    删除已写入的认证头，恢复到需要交互输入凭据的状态。

.EXAMPLE
    pwsh -File tools/refresh-github-auth.ps1

.EXAMPLE
    pwsh -File tools/refresh-github-auth.ps1 -Clear
#>
[CmdletBinding()]
param(
    [switch]$Clear
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$headerKey = 'http.https://github.com/.extraheader'

Push-Location $repoRoot
try {
    if ($Clear) {
        git config --local --unset-all $headerKey
        Write-Host "已移除 $headerKey"
        return
    }

    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
        throw '未找到 gh（GitHub CLI）：请先安装并执行 gh auth login'
    }

    # PowerShell 直接捕获原生命令输出会占用管道，先落盘再读取对受限环境更稳
    $tokenFile = Join-Path $repoRoot '.git\gh-token.tmp'
    cmd /c "gh auth token > $tokenFile 2>nul"
    $token = if (Test-Path $tokenFile) { (Get-Content $tokenFile -Raw).Trim() } else { '' }
    Remove-Item $tokenFile -Force -ErrorAction SilentlyContinue

    if (-not $token) {
        throw 'gh 未返回 token：请执行 gh auth login 完成登录'
    }

    $basic = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("x-access-token:$token"))
    git config --local $headerKey "AUTHORIZATION: basic $basic"

    Write-Host "已写入 $headerKey（token 长度 $($token.Length)）"
    Write-Host '可用 git push origin main 验证是否生效'
}
finally {
    Pop-Location
}
