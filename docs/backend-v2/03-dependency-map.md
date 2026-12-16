# Backend v2：依赖与协调

现有 Cargo Workspace 有 19 个包。目录与包名不一定一致：`crates/citation` 是
`gewu-core`，`crates/provider` 是 `gewu-chat`，`apps/server` 是 `gewu-server-host`。
边界以 `scripts/check-boundaries.py` 和实际 Cargo 依赖为准。

```text
NSH Workbench ── local Rust host ──┐
CLI / trusted API / scoped MCP ────┼─> Engine: commands, queries, event cursor
Optional cloud adapter ────────────┘    ├─> Storage ──> Document ──> Citation
                                        ├─> Studio ──> Storage, Document
                                        ├─> Context ──> Storage, Document
                                        ├─> Research (local extraction)
                                        ├─> Permission ──> Document
                                        └─> optional Agent / Provider / Sync / Backup
Progress ──> lightweight Storage; optional device Identity / service
```

- A01：布局与文档域。布局是设备偏好，不应写入领域事件、同步快照或用户笔记。
- A02/A04：A02 管评分和主题统计；A04 管复制与设备。先确定稳定答题事件身份和排序，再考虑同步错题或掌握度；不得用导入后的本地 rowid 判时间。
- A03/A06：A03 管任务和审批；A06 管模型调用和外发预览。审批应绑定具体负载、供应商、模型及证据版本；取消后不得发布结果，重试不能自动再计费。
- A05：检索与科研；任何证据定位沿用 A01 的文档 UUID、修订及引用。
- A07：备份与组件；备份不是同步，认证和设备路径隔离由适配层承担。共享迁移由主代理管理。
- A08：独立风险复核、渲染/核对测试、包与性能基线；不以自己的单元测试代替产品验收。
- 根 Cargo 文件、公共领域协议、迁移、CI 主配置和最终集成由主代理独占。各开发路使用独立 worktree；只读审计共用基线没有写冲突。

建议阶段顺序：验证现有基线 → 明确版本/权限/任务边界并加契约测试 →
用四条可执行流程驱动开发 → 可选服务、文献和备份扩展 → 实包、性能和可靠性。当前不引入新的数据库、运行框架或常驻服务。
