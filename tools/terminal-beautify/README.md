# Windows Terminal 美化包（当前用户安装，免管理员）

给 Windows Terminal 换一套「圆润等宽字体 + 图标化提示符 + Catppuccin 配色 + 亚克力透明」的完整方案。
全部安装到当前用户范围（`%LOCALAPPDATA%`、`HKCU`、用户 Profile），不动系统目录、不需要管理员权限。

## 装了什么

| 组件 | 作用 | 落地位置 |
| --- | --- | --- |
| Maple Mono NF CN | 中英等宽 + Nerd 图标 + 连字，中文不发虚 | `%LOCALAPPDATA%\Microsoft\Windows\Fonts` + `HKCU\...\Fonts` |
| oh-my-posh 33 | 提示符主题引擎（单文件 exe，无依赖） | `%LOCALAPPDATA%\Programs\oh-my-posh` |
| catppuccin-mocha.omp.json | 目录 / git 分支 / 退出码 / 耗时 / 时间 的提示符 | 同上 |
| Catppuccin Mocha / Latte、Tokyo Night Storm | Windows Terminal 配色方案 | `settings.json` 的 `schemes` |
| Profile 增强 | PSReadLine 历史列表补全、Tab 菜单补全、上下键历史搜索 | `Documents\PowerShell\Microsoft.PowerShell_profile.ps1` |

## 一键安装

```powershell
# 在当前目录执行（PowerShell 7）
pwsh -ExecutionPolicy Bypass -File .\tools\terminal-beautify\install.ps1
```

装完关闭所有 Windows Terminal 窗口再打开（字体在进程启动时枚举，不重启看不到）。

只想要配色、暂时不想换字体：

```powershell
pwsh -File .\install.ps1 -SkipTerminal   # 跳过改 settings.json
```

## 手动只改配色（不想装脚本）

把 `windows-terminal-settings.json` 里的内容合并进
`%LOCALAPPDATA%\Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\settings.json`，
或在 Terminal 里 `Ctrl + ,` 打开设置 → 左下角「打开 JSON 文件」直接粘贴。

## 回滚

1. `settings.json`：还原同目录下的 `settings.json.bak-<时间戳>`。
2. Profile：还原 `Microsoft.PowerShell_profile.ps1.bak-<时间戳>`，或直接删掉该文件。
3. 字体：删除 `%LOCALAPPDATA%\Microsoft\Windows\Fonts\MapleMono-NF-CN-*.ttf`，并删掉注册表
   `HKCU\Software\Microsoft\Windows NT\CurrentVersion\Fonts` 下以 `Maple Mono NF CN` 开头的四项。
4. oh-my-posh：删掉 `%LOCALAPPDATA%\Programs\oh-my-posh` 目录。

## 常见问题

- **提示符出现方块/问号**：文件里还是默认字体。`Ctrl + ,` → 默认值 → 外观 → 字体选 `Maple Mono NF CN`，或确认已重启 Terminal。
- **中文变成宋体/不等宽**：字体没装成功，检查 `HKCU` 字体注册表四项是否齐全后重启终端。
- **想换提示符风格**：改 `profile.template.ps1` 里 `--config` 指向的主题文件；oh-my-posh 官方主题库见 <https://ohmyposh.dev/docs/themes>，把下载的 `.omp.json` 丢进 `%LOCALAPPDATA%\Programs\oh-my-posh` 即可。
- **觉得透明糊**：把 `settings.json` 里 `"opacity": 90` 改成 `100`，或 `"useAcrylic": false`。
- **提示符启动变慢**：`oh-my-posh` 首次加载约 100ms；如果再装 `Terminal-Icons` 会多几十毫秒，嫌慢就把 Profile 里最后一段删掉。

## 目录内容

```
tools/terminal-beautify/
├─ install.ps1                  一键部署脚本
├─ profile.template.ps1         写入用户 Profile 的内容
├─ windows-terminal-settings.json  配色方案与外观参数（含完整可用示例）
├─ catppuccin-mocha.omp.json    oh-my-posh 提示符主题
├─ MapleMono-NF-CN.zip          字体包（159MB，安装用，未入库）
├─ fonts/                       已解压的 16 个字重（未入库）
├─ oh-my-posh.exe               主题引擎（15MB，未入库）
├─ dl.py                        备用下载器（字体/二进制拉取）
├─ fontname.py                  读取 TTF 内部字体族名，换字体时用来核对名称
└─ README.md
```

字体包与 exe 已在 `.gitignore` 里排除，仓库只保留脚本与配置。
