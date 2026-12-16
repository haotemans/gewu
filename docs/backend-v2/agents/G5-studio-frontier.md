# G5 · Studio 长历史提交候选

基线 `59ec28046a9d8f3eeb95da09a68fe110886a9443`，候选 `dd354bf02bb8495b42fec49c5e2fcafc625ad7ff`（包含派生索引和独立审查补上的写前验证）。本次只优化提交时寻找未被后续事件覆盖的题级分支，不改变习题、分数、推荐算法或网络协议。

## 实际瓶颈

旧查询通过 `progress_timeline` 按题和逻辑钟遍历，逐条使用 `progress_children` 排除已拥有后继的记录。线性历史只有一个末端，而 `LIMIT 32` 位于排除之后，必须扫到末尾证明没有第二条。提前截断旧记录会漏掉时钟较低的并发分支，错误清除待复习题。 `skills_log` 的 `max(created)+1` 走 `skills_time`，不是瓶颈。

使用 Rust 实际链接的 SQLite 3.50.2，读完整个查询结果：

| 单题历史 | 旧分支查询 VM 步数 | 新分支查询及校验 VM 步数 | `max(created)+1` 步数 |
|---|---:|---:|---:|
| 1,000 | 14,014 | 47 | 14 |
| 10,000 | 140,014 | 47 | 14 |

旧计划是 `SEARCH q USING COVERING INDEX progress_timeline (book=? AND question=?)` + 相关子查询 `SEARCH e USING COVERING INDEX progress_children (book=? AND parent=?)`；新候选查询用 `progress_tips_by_question (book=? AND question=?)`；每个候选再以旧表复核：`SEARCH q USING PRIMARY KEY (book=? AND id=?)` + `progress_children`。候选最多 32 个，不随线性历史增长。

## 持久化与边界

- `progress_questions` / `progress_edges` 仍是事实来源； `progress_tips` 只存派生的题级末端。一次写事务维护事实与索引。原有逻辑钟降序、稳定 ID 次序及 32 父边上限保持不变；剩余分支不会消失。写失败及回滚不发布索引。
- 原 SQLite `user_version=2` 不变。缺少投影、索引或触发器时从原始事件重建，正常打开不扫历史。再次使用旧版本时，既有 SQL 触发器也会维护投影。写入前验证缓存候选同本、同题、逻辑钟与原始记录一致，而且没有后继；题已有记录但缓存全空也拒绝。部分末端缺失不能由固定开销的在线查询发现，显式完整性检查双向比对后报告错误，由 `reindex` 修复。便携备份完全没有投影是预期行为。
- 全量及增量备份剥离派生表及触发器，在目标打开时重建；合并只导入原始题级记录，由本地触发器更新。现有合并返回的 SQLite 写入变更计数可包括触发器内部写入，不应解释为新增事件数；重放仍返回零变更。
- 只优化父边查询，不声称大历史学习路径查询、Windows 图形界面或百万 Studio 提交已通过。

## Linux Release 对照与复测

[原始 JSON、精确提交和二进制 SHA-256](../benchmark-results/G5-linux-studio-frontier.json)。两种规模各包含 1,000 条额外的成绩事件；下表只列真正评分并持久化的 Studio 提交，不把成绩导入算进去。相同种子、输入摘要、两本计数与得分；两边都检查关闭后重放和同请求改答拒绝。

| 同一道题的正式答题数 | 原提交用时 | 候选用时 |
|---|---:|---:|
| 1,000 | 374.23 ms | 162.36 ms |
| 10,000 | 33.54 s | 2.47 s |

每档为共享 Linux 主机、tmpfs、单次测量，不作为 P95 或 SSD/Windows 验收。推荐查询和跨设备吞吐非优化目标。

```sh
cargo test --offline --locked -p gewu-storage -p gewu-progress --all-features -- --nocapture
cargo test --offline --locked -p gewu-engine --all-features --test learning_path --test studio_review
cargo test --offline --locked -p gewu-backup
cargo clippy --offline --locked -p gewu-storage -p gewu-progress -p gewu-backup --all-targets --all-features -- -D warnings
cargo fmt --all -- --check
cargo build --offline --locked --release -p gewu-engine --example learning_stress
target/release/examples/learning_stress --events 1000 --studio-events 10000
```

最终候选：Storage 8、Progress 4、Progress 回环服务 2、学习路径 6、Studio 复习 5、加密备份 2，共 27 项通过。测试证明坏时钟、错误题目、未知请求、已被覆盖的假末端或缓存全空均不会写入正式尝试或边；低时钟分支和 33 条并发末端保留；V3 及快照重放仍收敛。初版 VM 测试错误地只取第一行，未观察 SQL 耗尽；改成读取整页后重跑，才获得上述数字。初版派生索引独立复核发现坏值风险，加入了最终候选的有界守卫和全量一致性检查；旧 v2 程序降级继续写入以及全量/增量快照清理实测在初版 `e18d698` 通过，相关路径在最终候选用回归复测。
