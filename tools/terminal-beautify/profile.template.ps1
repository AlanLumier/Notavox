# ---- 终端美化：oh-my-posh 提示符 ----
# 由 tools/terminal-beautify/install.ps1 部署；删除本文件即可恢复原样。
$ompDir = Join-Path $env:LOCALAPPDATA 'Programs\oh-my-posh'
$ompExe = Join-Path $ompDir 'oh-my-posh.exe'
$ompTheme = Join-Path $ompDir 'catppuccin-mocha.omp.json'
if ((Test-Path $ompExe) -and (Test-Path $ompTheme)) {
    # 启动失败不该污染提示符，静默跳过
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Stop'
    try { & $ompExe init pwsh --config $ompTheme | Invoke-Expression }
    catch { }
    finally { $ErrorActionPreference = $previousPreference }
}

# ---- PSReadLine：历史列表补全 + 菜单补全（仅交互式终端生效）----
if ([Environment]::UserInteractive -and -not [Console]::IsOutputRedirected -and (Get-Module -ListAvailable -Name PSReadLine)) {
    Set-PSReadLineOption -PredictionSource HistoryAndPlugin -PredictionViewStyle ListView -EditMode Windows -BellStyle None
    Set-PSReadLineOption -Colors @{ InlinePrediction = "`e[38;5;243m"; ListPrediction = "`e[38;5;245m" }
    Set-PSReadLineKeyHandler -Key Tab -Function MenuComplete
    Set-PSReadLineKeyHandler -Key UpArrow -Function HistorySearchBackward
    Set-PSReadLineKeyHandler -Key DownArrow -Function HistorySearchForward
}

# ---- 文件图标（装了 Terminal-Icons 才生效）----
if (Get-Module -ListAvailable -Name Terminal-Icons) {
    Import-Module Terminal-Icons
}
