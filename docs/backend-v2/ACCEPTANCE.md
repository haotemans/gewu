# 验收证据

| ID | 功能 | 优先级 | 实现位置 | 测试命令 | Commit | 审查 | 状态 |
|---|---|---|---|---|---|---|---|
| BASE-TABS | 多笔记恢复与旧布局 | P0 | Engine layout / Workbench | `scripts/test_workbench_layout.py … --backup`、`nsh test` | 113f680 | 上轮 | PASS |
| R2-CORE | 第二轮核心切片集成 | P0 | 见各路交付 | 见本轮报告 | 待集成 | 待复核 | IN_PROGRESS |

证据要标注配置、提交、测试命令和运行边界，模拟上游、真实上游、Linux、Windows、Web 各自列出。未复核的代码或测试不得计为 PASS。

A07 首批：`cargo test --locked --workspace --all-features` 46 项通过（Linux）；新用例覆盖真实加密快照恢复、坏库拒绝、目标不覆盖及运行检查点隔离。部分恢复、真实网盘和 Windows 尚未验收。
