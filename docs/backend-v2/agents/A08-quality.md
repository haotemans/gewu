# A08 · 自动验收与故障注入

基线 `113f680f95106fcf900df771df759d866d60d745`，Linux x86_64、Rust 1.100.1。所有测试只处理临时合成数据，回环端口 8790、8792 不可由另一套测试同时占用。

## 本地复现

除 `sh scripts/check-backend.sh` 外，在仓库根目录运行：

```sh
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
cargo check --locked --workspace
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
cargo build --locked --workspace --all-features
python3 -B scripts/test_writer_contention.py "$CARGO_TARGET_DIR/debug/gewu-engine"
python3 -B scripts/test_formats.py "$CARGO_TARGET_DIR/debug/gewu-engine"
python3 -B scripts/benchmark.py "$CARGO_TARGET_DIR/debug/gewu-engine" 1000 --matrix
(cd clients/workbench && nsh build && tsc && nsh test)
```

- 写锁测试使用真实 SQLite `BEGIN IMMEDIATE` 让首个命令超时，验证正文和事件无变化。随后并发提交同一请求，再以不同请求竞争同一修订，逐次断言胜者、历史和事件数。失败写入不能因为重试而重复生效。
- 检索矩阵用种子 20261215 交错执行高频、低频、未命中、中文单字、长词组、中英混合、按本过滤和排除其他本共八类，各 20 次。每次校验命中 ID、数量上限、笔记本与重复项。保留原始耗时、语料哈希、P50、最近秩 P95；顶层查询指标仅指高频词。未加 `--matrix` 保留旧语料与单词基线。计时包括 CLI 启动和输出，不清空操作系统缓存，不作为冷缓存指标。
- 格式测试依赖 python-docx、openpyxl、python-pptx、Tesseract 英文识别及 FFmpeg。媒体另需 espeak-ng 与 ffprobe。格式提取通过不等于 Office 排版通过。

## 本轮独立验证范围

- 已在隔离的 Linux 构建执行 check、Clippy、check-backend、格式测试及写锁竞争。初次 check-backend 因缺 espeak-ng 跳过媒体；模拟网盘非真实账号。v1 提交 `12dfdb94117e5ac3d58d41a35f3bf05312761ac0` 单独构建，`scripts/test_workspace_upgrade.py` 验证旧库迁移、历史和重放。矩阵在 Debug 1、100、1,000 篇执行，空矩阵拒绝；旧模式空库仍可运行。
- Longbridge NSH 0.9.0 和 TypeScript 5.9.3：`nsh build`、`tsc`、`nsh test`（11/11）通过。无头测试使用合成响应；本机回环宿主由独立 Python 测试覆盖，非 Windows 实机、浏览器交互或完整桌面验收。
- 尚未验证 Windows 实机、真实网盘及付费模型、大型 PDF、百万学习事件、十万对话记录、断电和长时资源泄漏。未按性能目标或最终验收计分。

## CI 边界

`.github/workflows/gewu-ci.yml` 仅申请仓库内容读取，禁止保存检出凭据。集成分支、工作空间分支与 main 的推送使用推送 SHA；PR 使用 GitHub 的测试合并 SHA。三项工作相互独立：

1. Linux 跑锁定依赖、边界检查、默认与全特性测试、各个单组件、真实回环宿主、v1 迁移、写锁注入、Release 构建和 100/1,000 篇测量。证据包含被测 SHA、环境、二进制哈希和样本。工作流进入默认分支后才支持手动选择 large 执行 513 MiB 恢复及万篇、十万篇测量。
2. Linux 校验 NSH、TypeScript 下载哈希，生成类型后再运行类型检查和无头测试。
3. Windows x64 构建宿主，使用已校验的 Windows 和 Web 运行时打包、解包、比对宿主原件，再以解包的可执行文件做崩溃恢复测试。包不含 Poppler，亦不验证 GUI 或中文输入法。

本地 actionlint 1.7.12 与 Bash 语法检查通过。未据此推断远程触发、制品上传或 Windows 通过；以对应 SHA 的实际运行记录为准。工作流不发版、不部署、无定时任务。
