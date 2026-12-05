# Notavox

本地优先的前端工作区，所有由 AI 产出或修改的代码遵循 [AGENTS.md](AGENTS.md)。

## 目录约定

- `AGENTS.md`：开发行为规范，改动前先读
- `.githooks/`：约定式提交校验钩子
- `.github/workflows/`：CI 校验（提交信息、密钥特征）
- `tools/`：命令行辅助脚本
- `noteblock-studio/`：MIDI 转音符盒 `.litematic` 的纯前端工具，打开其中的 `index.html` 即可使用
- 工具/页面各自独立目录，内含 `index.html` 与 `README.md`（功能、打开方式、本地存储说明）

## 打开方式

页面与工具均为纯静态资源，直接用浏览器打开对应 `index.html` 即可运行，无需构建，也无需启动本地服务。

## 本地存储

数据保存在浏览器 `localStorage` / `IndexedDB`，不依赖外部后端接口。清理站点数据或更换浏览器会丢失内容，需要长期保存时按具体工具的导出说明操作。

## 提交规范

提交信息遵循约定式提交 `type(scope): message`：

| type       | 用途                   |
| ---------- | ---------------------- |
| feat       | 新增功能               |
| fix        | bug 修复               |
| docs       | 文档修改               |
| style      | 格式调整，无逻辑变更   |
| refactor   | 代码重构               |
| test       | 新增/修改测试          |
| chore      | 构建、依赖、配置等杂项 |

一次提交只做一件事；重要变更在 commit body 补充改动说明与风险点。

## 远程仓库与推送

- 远程 `origin`：`https://github.com/AlanLumier/Notavox.git`，主分支 `main`。
- 每次改动完成并通过验证后立即上传，不积压本地提交：

```bash
git push origin main
```

- 提交身份固定为 `Alanlumier <1957784559@qq.com>`，已写入仓库本地配置，克隆到其他机器时需重新设置。
- 受限环境下 schannel 无法获取系统凭据，本仓库已单独设置 `http.sslBackend=openssl`；普通终端可自行改回。

## 工具与自动化

- `tools/refresh-github-auth.ps1`：从 `gh` 已登录账户取 token，写入仓库本地认证头，token 轮换或换机后执行一次即可恢复推送。

```powershell
pwsh -File tools/refresh-github-auth.ps1
pwsh -File tools/refresh-github-auth.ps1 -Clear   # 移除认证头
```

- `.github/workflows/verify.yml`：push 或 PR 到 `main` 时校验提交信息格式，并扫描疑似密钥（GitHub token、AWS key、私钥）。
- `tools/push.ps1`：网络受限、直连 `github.com` 失败时用它推送，会自动拉起本地隧道再执行 `git push`。

```powershell
pwsh -File tools/push.ps1
```

- `tools/github-tunnel.js`：本地 CONNECT 隧道，把 `github.com` 固定到可用边缘 IP，其余域名走指定 DNS 解析，供 `push.ps1` 使用。

## 提交校验钩子

仓库自带 `.githooks/commit-msg`，默认不写入本地配置，需要时手动启用：

```bash
git config core.hooksPath .githooks
```

启用后不合规的提交信息会被拒绝并提示允许的 type 列表。两个环境限制：

- 钩子由 Git 通过 `sh.exe` 执行，受限沙箱或容器中 `sh.exe` 可能无法启动（报 `couldn't create signal pipe`）。遇到时执行 `git config --unset core.hooksPath` 恢复提交，在普通终端里再启用。
- 钩子脚本必须以 LF 行尾检出，`.gitattributes` 已固定该规则，克隆后无需额外处理。
