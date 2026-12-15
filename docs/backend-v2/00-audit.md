# Phase 0：格物后端实况审计

- 仓库：haotemans/gewu。
- 开发基线：`feat/workspace-engine` @ `7313314484efc389df1a4032cfa00948584532c7`。
- 基线包含 `8688db8` 的 P0–P5 实现、`fa3d0fe` 的草稿恢复与故障任务隔离及 `a9d301e` 的阅读/编辑配对。不是从空项目或旧 PDF PR 开始。
- 八条审计使用 GPT‑6.3 Astra xhigh 分两批启动；主代理独立核对源代码、运行测试并负责集成。源码审计不能代替实际运行。
- 保留 Longbridge Native Shell (nsh.dev)、Rust/SQLite、现有 MIT 许可证与可选服务。此审计未改应用代码、数据库、凭据或主分支。

| 路 | 已有可检查能力 | 还不能据此宣称实现 |
| --- | --- | --- |
| A01 工作空间 | 文档 UUID/修订/归档、可恢复编辑草稿、命令去重、事件游标、PDF 原文链接；Office 可提取内容并保留原件 | 多标签与任意分屏恢复、独立设备布局、Office 原版渲染。页面配对会强制进入预览；引用回跳会带动笔记预览。 |
| A02 学习 | Studio 支持离线确定性评分、基础复习间隔、主题连对和前置约束；模型出题可审批 | 完整学习者诊断、学习计划版本与回滚。新版题目结果进入 responses，但旧错题视图只看 answers。 |
| A03 Agent | 持久 FIFO 任务/租约/取消，固定四角色审查链，版本保护和人工审批；CLI/API/MCP 共享 Engine 部分入口 | 通用 DAG、步骤断点、跨调用费用门禁及完整步骤审计；MCP 仅开放有限读工具。 |
| A04 同步 | 独立进度同步和撤销设备、单篇 Markdown 三方合并、按本交换、可信加密快照 | 统一四模式增量同步与跨设备继续错题；旧题以本库 rowid 选最近结果，合并顺序不同可造成推荐不一致。 |
| A05 科研 | FTS5 trigram + 短词检索、双链及基础图谱、BibTeX、显式 Crossref、可选向量混排、Vault 冲突报告 | 命中原文定位、文献去重及 RIS/CSL-JSON、完整 Obsidian 目录/附件兼容；同一修订重新提取时须复核批注证据。 |
| A06 模型 | OpenAI/DeepSeek 固定 HTTPS 文本与 SSE；证据版本、摘要确认和显式云端授权；按本具名记忆 | 通用 Endpoint、完整能力声明、计费门禁、记忆列表/过期；现有预览没有覆盖部分任务最终追加的学习数据。 |
| A07 安全与备份 | 加密全量及增量、定时备份命令、模块安装和模拟云盘往返 | 恢复前 SQLite 检查不等于原件及业务版本完整性；部分恢复和保留策略未实现；未验证真实网盘。 |
| A08 质量 | 原分支已有 Cargo 边界和后端集成脚本，完成本轮独立覆盖审查 | 该提交没有 Actions 运行；无新版原生实机证据，现有基准不证明产品性能目标。 |

审计文件锚点：`crates/storage/src/{schema.sql,workspace.rs,replica.rs}`、
`crates/studio/src/{lib,adaptive}.rs`、`crates/engine/src/{ai,orchestrator,read,write,links,library}.rs`、
`crates/provider/src/lib.rs`、`apps/workbench/src/main.rs`、`clients/workbench/App.tsx`。
