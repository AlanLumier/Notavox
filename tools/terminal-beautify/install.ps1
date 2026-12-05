#Requires -Version 7.0
<#
    一键部署 Windows Terminal 美化（当前用户范围，不需要管理员权限）：
      1) 安装 Maple Mono NF CN 字体（图标 + 中文等宽）
      2) 安装 oh-my-posh 提示符 + Catppuccin Mocha 主题
      3) 生成用户 PowerShell Profile
      4) 合并 Windows Terminal 配色 / 字体 / 透明 / 光标设置
    每一步都先备份，可随时回滚（见 README.md）。
#>
[CmdletBinding()]
param(
    [string]$SourceDir = $PSScriptRoot,
    [switch]$SkipTerminal
)

$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

function Write-Step([string]$Message) { Write-Host "[*] $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "    OK  $Message" -ForegroundColor Green }
function Write-Warn2([string]$Message) { Write-Host "    !!  $Message" -ForegroundColor Yellow }

# ---------------- 1. 字体 ----------------
Write-Step '安装 Maple Mono NF CN 字体（当前用户）'
$fontSource = Join-Path $SourceDir 'fonts'
if (-not (Test-Path $fontSource)) {
    $zip = Join-Path $SourceDir 'MapleMono-NF-CN.zip'
    if (-not (Test-Path $zip)) { throw "缺少字体文件：$zip" }
    Expand-Archive -Path $zip -DestinationPath $fontSource -Force
}

$fontTarget = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Fonts'
New-Item -ItemType Directory -Force -Path $fontTarget | Out-Null
$regPath = 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Fonts'
if (-not (Test-Path $regPath)) { New-Item -Path $regPath -Force | Out-Null }

$wanted = [ordered]@{
    'MapleMono-NF-CN-Regular.ttf'    = 'Maple Mono NF CN (TrueType)'
    'MapleMono-NF-CN-Bold.ttf'       = 'Maple Mono NF CN Bold (TrueType)'
    'MapleMono-NF-CN-Italic.ttf'     = 'Maple Mono NF CN Italic (TrueType)'
    'MapleMono-NF-CN-BoldItalic.ttf' = 'Maple Mono NF CN Bold Italic (TrueType)'
}
$installedFonts = @()
foreach ($name in $wanted.Keys) {
    $src = Join-Path $fontSource $name
    if (-not (Test-Path $src)) { Write-Warn2 "跳过缺失字体 $name"; continue }
    $dst = Join-Path $fontTarget $name
    Copy-Item $src $dst -Force
    New-ItemProperty -Path $regPath -Name $wanted[$name] -Value $dst -PropertyType String -Force | Out-Null
    $installedFonts += $dst
    Write-Ok $name
}

try {
    if (-not ('Win32.Font' -as [type])) {
        Add-Type -Namespace Win32 -Name Font -MemberDefinition @'
[DllImport("gdi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern int AddFontResourceW(string lpFileName);
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);
'@
    }
    foreach ($f in $installedFonts) { [Win32.Font]::AddFontResourceW($f) | Out-Null }
    $result = [IntPtr]::Zero
    [Win32.Font]::SendMessageTimeout([IntPtr]0xffff, 0x001D, [IntPtr]::Zero, [IntPtr]::Zero, 0x0002, 1000, [ref]$result) | Out-Null
    Write-Ok '系统字体列表已刷新'
} catch {
    Write-Warn2 "字体即时刷新失败，重启终端后生效：$($_.Exception.Message)"
}

# ---------------- 2. oh-my-posh ----------------
Write-Step '安装 oh-my-posh 与配色主题'
$ompTarget = Join-Path $env:LOCALAPPDATA 'Programs\oh-my-posh'
New-Item -ItemType Directory -Force -Path $ompTarget | Out-Null
foreach ($file in 'oh-my-posh.exe', 'catppuccin-mocha.omp.json') {
    $src = Join-Path $SourceDir $file
    if (-not (Test-Path $src)) { throw "缺少文件：$src" }
    Copy-Item $src $ompTarget -Force
    Write-Ok (Join-Path $ompTarget $file)
}

# ---------------- 3. PowerShell Profile ----------------
Write-Step '写入用户 PowerShell Profile'
$profilePath = $PROFILE
$profileDir = Split-Path $profilePath -Parent
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
if (Test-Path $profilePath) {
    Copy-Item $profilePath "$profilePath.bak-$stamp" -Force
    Write-Ok "原 Profile 已备份到 $profilePath.bak-$stamp"
}
Copy-Item (Join-Path $SourceDir 'profile.template.ps1') $profilePath -Force
Write-Ok $profilePath

# ---------------- 4. Windows Terminal 设置 ----------------
if (-not $SkipTerminal) {
    Write-Step '合并 Windows Terminal 设置'
    $wtSettings = Join-Path $env:LOCALAPPDATA 'Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\settings.json'
    if (-not (Test-Path $wtSettings)) {
        Write-Warn2 "没找到 Windows Terminal 配置（$wtSettings），已跳过"
    }
    else {
        Copy-Item $wtSettings "$wtSettings.bak-$stamp" -Force
        Write-Ok "原配置已备份到 $wtSettings.bak-$stamp"

        $cfg = Get-Content $wtSettings -Raw -Encoding utf8 | ConvertFrom-Json
        $cfg.profiles.defaults = [pscustomobject][ordered]@{
            colorScheme        = 'Catppuccin Mocha'
            font               = [pscustomobject][ordered]@{
                face     = 'Maple Mono NF CN'
                size     = 11
                weight   = 'normal'
                features = [pscustomobject][ordered]@{ calt = $true; liga = $true }
            }
            opacity            = 90
            useAcrylic         = $true
            padding            = '12, 8, 12, 8'
            cursorShape        = 'filledBox'
            cursorHeight       = 25
            antialiasingMode   = 'grayscale'
            intenseTextStyle   = 'all'
            scrollbarState     = 'hidden'
            snapOnInput        = $true
            unfocusedAppearance = [pscustomobject][ordered]@{ opacity = 100 }
        }

        $schemeSource = Get-Content (Join-Path $SourceDir 'windows-terminal-settings.json') -Raw -Encoding utf8 | ConvertFrom-Json
        $known = @{}
        $merged = @()
        foreach ($s in @($cfg.schemes)) {
            if ($null -ne $s) { $merged += $s; if ($s.name) { $known[$s.name] = $true } }
        }
        foreach ($s in @($schemeSource.schemes)) {
            if (-not $known.ContainsKey($s.name)) { $merged += $s; $known[$s.name] = $true }
        }
        $cfg.schemes = $merged

        $cfg | ConvertTo-Json -Depth 32 | Set-Content -Path $wtSettings -Encoding utf8NoBOM
        Write-Ok '已应用 Catppuccin Mocha 配色 / Maple Mono NF CN / 90% 亚克力 / 方块光标'
    }
}

Write-Host ''
Write-Host '完成。关闭全部 Windows Terminal 窗口后重新打开即可看到效果。' -ForegroundColor Green
Write-Host "回滚：还原 settings.json.bak-$stamp 与 Profile 备份，删除 $ompTarget 即可。" -ForegroundColor DarkGray
