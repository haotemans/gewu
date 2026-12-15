# Phase 0：基线验收报告

**判定：PASS（基线审计门槛），并非产品最终验收。** 八条审计均完成，已记录跨模块依赖和缺口。各功能状态见 [审计总表](00-audit.md) 与 [缺口](01-gap-analysis.md)。

- 被测起点：`7313314484efc389df1a4032cfa00948584532c7`，分支 `feat/workspace-engine`。
- 集成分支：`feat/backend-foundation-v2`；通过 Git 历史查看本报告所在提交及后续变更。
- 云端 Linux x86_64，Rust/Cargo 1.100.1，9 个可用逻辑 CPU，约 9.7 GiB RAM，Poppler 26.05.0。未使用用户数据库或真实供应商。
- 子代理模型均为 `gpt-6.3-astra` / `xhigh`，受并发限制两批执行，子代理报告为源码及静态覆盖证据。下表运行结果由主代理独立取得。

| 执行项 | 结果 |
| --- | --- |
| `cargo fmt --all -- --check` | PASS |
| `cargo check --workspace --locked` | PASS |
| `cargo test --workspace --locked` | 31 通过、0 失败、0 忽略 |
| `cargo test --workspace --all-features --locked` | 40 通过、0 失败、0 忽略；与默认套件有重叠，不相加 |
| `cargo clippy --workspace --all-targets --all-features --locked -- -D warnings` | PASS |
| `python3 scripts/check-boundaries.py` | PASS，19 个包与三条离线依赖树 |
| `sh scripts/check-backend.sh` | 退出码 0；真实合成 PDF 引用、回环服务器、MCP 授权、模拟网盘、备份、同步通过；媒体因缺 espeak-ng 跳过 |
| `python3 scripts/test_formats.py target/debug/gewu-engine` | DOCX、PPTX、XLSX、PNG 样本解析和原件逐字节导出通过；不是版式验收 |
| Windows GUI、桌面 NSH、真实云端模型/网盘、长时和大规模负载 | 本轮未验收；精确基线没有 Actions 运行 |

## 真实性能样本

原版 `python3 scripts/benchmark.py target/debug/gewu-engine 1000`，一次 Debug、
1000 个合成 Markdown、20 次独立 CLI 进程查询：首次建库和建本 82.57 ms，导入
2832.05 ms，查询 P50 35.26 ms / P95 71.06 ms，主库文件 10,309,632 bytes。
包含进程启动、机器同时承担其他构建负载，不能当作万篇/Release/原生 GUI 指标，也没有原始逐样本输出。

## 真实旧数据迁移

在单独工作树用旧提交 `12dfdb94117e5ac3d58d41a35f3bf05312761ac0` 构建
`cargo build --locked -p gewu-cli`，再由新构建执行：

```sh
python3 scripts/test_workspace_upgrade.py /path/to/old/gewu-engine /path/to/new/gewu-engine
```

PASS：旧二进制创建真实 v1 数据库；新版本升级为 v2 后保留中文正文、两个文档修订、
历史、事件与重放结果，仍可全文检索。该测试不会打开现有用户库，不宣称覆盖所有历史数据形态。

## 尚未完成

Phase 1 尚在推进，接口保护见 [架构契约](architecture.md)。未达到后续 P0 产品流程、
真机发布及最终性能验收条件，无最终质量分。
