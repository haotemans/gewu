# G6 · 缺少 PDF 组件时的便携包回归

**状态：Linux 宿主复测通过；Windows 作业待同提交运行。** 这不是 G6 发布验收或 G4 新增流程编号，也不代表 Windows 窗口、浏览器或中文输入法已实机测试。

`G6-WIN-PDF-CLEAN-HOST` 是原 Windows 解包、宿主 SHA 核对、崩溃恢复之后的独立步骤。它启动解包得到的 `gewu-workbench.exe`，由同提交构建的 CLI 在一次性目录预建笔记本、中文 Markdown、有效两页 PDF 和真实本地 TXT 索引。不安装或捆绑 Poppler，不修改系统或 runner 的 PATH，不启动 GUI。只为子进程提供空 PATH 目录和独立用户资料，保留 Windows 系统变量，并拒绝宿主及普通系统回退目录里发现的 PDF 工具。

- 读取 PDF 和恢复保存页都必须返回 **HTTP 424**（现有工作台 SDK 识别为 `PdfToolsUnavailable`）；过期修订仍为 409，旧会话仍为 412。
- 失败不能写入事件、改动 PDF 版本或丢失页码、缩放、页内偏移与分栏。重启后仍能从 CLI 导出逐字节相同的原件。新 PDF 未作文字提取，不把原件保存等同于 PDF 已索引。
- Markdown 照常读写，Studio 不配置模型也能评分并持久保存；既有 TXT 提取结果与全文段落命中保持一致。**已经索引过的 PDF**在组件丢失后仍能读文字，由现有 Linux Poppler 回归另行验证。
- Windows 步骤将结果写入同提交的 `windows-build-evidence-<SHA>/clean-pdf-host.log`，失败时仍收集日志，不发布该次失败作业的便携包。未更改构建、运行时版本、包内文件、遥测和原恢复测试。

## 本机复测

Rust 应用基线 `2f0f63a830489d9c88dded45ff099612620859f1`。Linux Debug CLI SHA-256 `0f11f87685eb3e9bd577d60e867b9fa4d0ce9ae2b1859da85cc891186cd549a7`，宿主 `3cf84ef39e9ba4ee359ff90f7b025ad33dc7a11daf6f7c8420b949f127104eed`。

```sh
cargo build --offline --locked -p gewu-cli -p gewu-workbench --features ai
BINS="${CARGO_TARGET_DIR:-target}/debug"
python3 -B scripts/test_workbench_pdf_missing.py "$BINS/gewu-workbench" "$BINS/gewu-engine"
python3 -B scripts/test_workbench_pdf_tools.py "$BINS/gewu-workbench" "$BINS/gewu-engine"
python3 -B scripts/test_workbench_recovery.py "$BINS/gewu-workbench" "$BINS/gewu-engine"
```

三条串行命令均通过。PDF 原件与重启后的导出哈希均为 `77640c8a591f02a6b554a6eb2c2da005e8b6af462a2da7389d99a8212d6953de`。工作流 YAML 和其中 Windows Bash 步骤通过语法检查；没有把 Linux 宿主、工作流语法或现有无窗口测试算作 Windows 执行。
