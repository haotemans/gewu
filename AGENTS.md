# AGENTS.md

本文件面向在格物（GEWU）仓库中协作的编码 Agent 与开发者，约定**本地编写 → GitHub Actions 云端编译 → 下载 Windows 产物回 `dist/`** 的标准工作流及关键约束。

## 1. 核心工作流：本地编写、云端编译、拉回 `dist/`

本项目采用 **本地改代码 + GitHub Actions 编译打包 Windows 产物 + 下载 `.exe` 回本地 `dist/` 验证** 的模式，避免在本地维护完整的 Rust / Native Shell（NSH）Windows 打包环境。

### 第一步：本地编写与推送
1. 在本地修改代码、测试脚本或文档。
2. 如改动了 Rust 依赖，确保 `Cargo.lock` 保持同步（CI 全程使用 `--locked`）。
3. 严禁把 `dist/`、`target/`、`*.sqlite*`、`*.gewu` 等运行或编译产物提交进 Git。
4. 提交并推送到远端分支：
   - 推送到 `main` 或创建 Pull Request 时，会自动触发 [`.github/workflows/gewu-ci.yml`](.github/workflows/gewu-ci.yml)（工作流名称：`GEWU checks`）。
   - 推送到其他功能分支时，手动触发同一工作流：
     ```powershell
     gh workflow run gewu-ci.yml --ref <branch-name>
     ```

### 第二步：等待 GitHub Actions 编译完成
获取当前提交的完整 SHA，并跟踪对应 CI 运行（重点关注 `windows` job，运行环境为 `windows-2025`）：

```powershell
$sha = git rev-parse HEAD
gh run list --workflow gewu-ci.yml --limit 5
gh run watch <RUN_ID> --exit-status
```

- 如果编译或测试失败，先查看失败日志并在本地修复后重新推送：
  ```powershell
  gh run view <RUN_ID> --log-failed
  ```
- CI 覆盖三项检查：`backend`（Ubuntu 后端测试、clippy、依赖边界与迁移检查）、`native-shell`（NSH 0.10.1 与 TypeScript 5.9.3 构建/测试）、`windows`（构建 `gewu-workbench.exe` / `gewu-engine.exe`，并通过 `scripts/package-workbench.py` 打包 Windows 便携包并执行无 GUI 宿主冒烟测试）。

### 第三步：下载 Windows 产物（含 `.exe`）回 `dist/`
`windows` job 成功后，会上传与当前提交 SHA 绑定的便携包 Artifact：`GEWU-Windows-x64-<FULL_SHA>.zip`（保留 7 天，同时上传 `windows-build-evidence-<FULL_SHA>` 日志，保留 14 天）。

使用 `gh` 将对应本次提交的 Windows 产物拉回本地 `dist/`：

```powershell
$sha = git rev-parse HEAD
$runId = (gh run list --workflow gewu-ci.yml --commit $sha --json databaseId,status,conclusion --jq '.[0].databaseId')

if (Test-Path dist\GEWU) { Remove-Item -Recurse -Force dist\GEWU }
New-Item -ItemType Directory -Force dist | Out-Null

gh run download $runId -n "GEWU-Windows-x64-$sha.zip" -D dist

# 若下载结果保留为 zip 文件则自动解压
$zip = Get-ChildItem dist -Filter "GEWU-Windows-x64-*.zip" | Select-Object -First 1
if ($zip -and -not (Test-Path dist\GEWU\GEWU.exe)) {
    Expand-Archive -Path $zip.FullName -DestinationPath dist -Force
}

# 核对关键可执行文件已就位
Get-Item dist\GEWU\GEWU.exe, dist\GEWU\gewu-workbench.exe, dist\GEWU\Start.cmd, dist\GEWU\Demo.cmd
```

下载解压后的 `dist/GEWU/` 目录结构：
- `GEWU.exe`：Native Shell 桌面窗口外壳
- `gewu-workbench.exe`：Rust 本地后端宿主（默认带 `--features ai`）
- `Start.cmd` / `Demo.cmd`：桌面个人库 / 桌面示例库启动入口
- `StartWeb.cmd` / `DemoWeb.cmd`：本机浏览器个人库 / 示例库入口（`http://127.0.0.1:8792/`）
- `nsh/`、`web/`、`WORKBENCH.md` 及许可证文件

### 第四步：本地运行与验证
- **不要单独双击 `dist\GEWU\GEWU.exe`**（缺少后端宿主）。请保留完整 `dist\GEWU\` 目录并通过以下脚本启动：
  - `dist\GEWU\Demo.cmd`：使用示例库（`%LOCALAPPDATA%\GEWU\example.sqlite`）快速验证
  - `dist\GEWU\Start.cmd`：使用个人库（`%LOCALAPPDATA%\GEWU\workspace.sqlite`）
  - `dist\GEWU\DemoWeb.cmd` / `dist\GEWU\StartWeb.cmd`：本机 Web 预览
- 便携包不附带 Poppler；如需在本地测试 PDF 页面渲染与精确引用，需确保本机 `PATH` 可调用 `pdfinfo`、`pdftotext`、`pdftoppm`。
- 记录验证结论时，明确区分 **CI 构建通过**、**下载到 `dist/` 后冒烟验证**、**Windows 实机界面验证**，并核对产物对应的 `git rev-parse HEAD` SHA，避免拿旧产物充当新构建结果。

## 2. 仓库结构速览

- `crates/`：Rust 核心工作区（`engine`、`storage`、`citation`、`document`、`knowledge`、`studio`、`progress`、`agent`、`permission`、`provider`、`context`、`research`、`identity`、`sync`、`backup`）
- `apps/`：宿主与应用入口（`apps/workbench` 本地工作台宿主、`apps/cli` 命令行 `gewu-engine`、`apps/server` 同步服务）
- `adapters/`：外部适配器（`adapters/cloud` 官方网盘 CLI 适配）
- `clients/workbench/`：Native Shell（TypeScript / TSX）前端工作台源码
- `scripts/`：检查、测试与打包脚本（如 `package-workbench.py`、`check-backend.sh`、`check-boundaries.py`）
- `docs/`：设计文档、使用说明与验收报告（入口见 `README.md`、`ARCHITECTURE.md`、`docs/WORKBENCH.md`）
- `assets/brand/`：品牌主图与图标审阅件
- `dist/`：本地下载的 GitHub Actions 构建产物目录（已加入 `.gitignore`，禁止提交）

## 3. 代码修改与提交约束

- **遵守架构与依赖边界**：改动 `crates/` 模块依赖时遵循 [`ARCHITECTURE.md`](ARCHITECTURE.md) 规定的单向依赖，避免破坏 `scripts/check-boundaries.py` 检查。
- **CI 严格门禁**：后端强制通过 `cargo clippy --locked --workspace --all-targets --all-features -- -D warnings`，前端强制通过 `nsh build`、`tsc`、`nsh test`。
- **工作区清理**：不要在仓库内残留临时测试库、未跟踪日志或手动打包的 `.zip`/`.exe`（统一放进 `dist/` 或系统临时目录）。
- **版本与安全边界**：遵循单机本地优先原则；不向前端暴露模型 API Key；不在日志或提交中写入任何凭据。
