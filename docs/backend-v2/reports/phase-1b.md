# Phase 1B · 验收记录

**状态：进行中。** 起点为集成分支 `113f680f95106fcf900df771df759d866d60d745`。Phase 0 结论保留；旧基线不是本轮代码验收证据。

- [所有权与交叉审查](../TASKS.md)
- [API 与修订契约](../api-contracts.md)
- [事件、同步与权限边界](../event-protocol.md)
- [迁移与备份的兼容性约束](../migrations.md)
- [模式与依赖矩阵](../feature-matrix.md)

关闭阶段之前必须有实际代码接入、可复现集成测试和独立复核。Windows 编译只说明构建成功，不算 Windows 原生界面、中文输入法或 Web 验收。后续记录列出精确提交、失败与跳过项。

## 第二轮首批切片证据

| 路 | 记录 | 代表性复核 |
|---|---|---|
| A01 | [布局](../agents/A01-workspace.md) | A05 与 A08 复测 NSH；A08 实际回环宿主恢复 |
| A02 | [离线学习](../agents/A02-learning.md) | A04、A08 独立复跑；主代理通过 CLI 验证 |
| A03 | [审阅运行时](../agents/A03-agent.md) | A06 交叉测试，主代理核对旧备份不能重放 |
| A04 | [进度同步](../agents/A04-sync.md) | A02 复核复制祖先保留，跨模块测试独立列出 |
| A05 | [精准证据](../agents/A05-research.md) | A01 和 A08 复跑，真实双页 PDF CLI |
| A06 | [外发确认](../agents/A06-provider.md) | A03 复测无授权零外发，A03/A06 联测 |
| A07 | [备份](../agents/A07-backup.md) | A04、A08 独立复测坏库拒绝 |
| A08 | [持续集成与测量](../agents/A08-quality.md) | 主代理核对首次 push 与 PR run |

以上各项是有边界的实现，不等于各领域验收全部通过。完整阶段和产品发布仍开放。
