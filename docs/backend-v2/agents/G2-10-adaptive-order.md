# G2-AD01｜确认后先补错题

基线 `4c7769bf136e9a84011b31b0c6474a9239663709`。保留原有离线先修、诊断和作答逻辑。
只在当前课程本来建议新主题诊断、同一目标下另有先修已满足且有未解决错题时，
建议先补错题；连续两次做错优先于单次错题。不更改先修关系、评级、作答或练习内容。

## 比较、接受和恢复

1. 先设置目标。调用 `gewu-engine DB query`，输入
   `{"op":"learning_adjustment_preview","book":"笔记本UUID"}`。若可调整，返回
   `revision`（现行目标版本）和 `adjustment`（前后推荐、原因、题级证据及摘要）。
   `adjustment:null` 表示没有不同的可执行建议。
2. 核对差异后运行 `gewu-engine DB run`：
   `{"request":"新请求UUID","command":{"op":"apply_learning_adjustment","book":"同一笔记本UUID","expected":"预览返回的revision","digest":"adjustment.digest"}}`。
   事务内重算当前建议和证据。材料、作答、先修可用性或目标版本导致原提议失效时，
   拒绝落库，请重新比较。摘要是内容与版本的一致性检查，不是授权凭据。
3. 写入同一课程的一个版本，历史标记 `adjustment`。普通 `learning_path` 只在
   当前证据仍等于获批快照时采用新推荐；若已变化，则返回现行算法的建议。
   保留原拓扑顺序的 `steps`，仅更改可实际执行的 `next`。
4. 用 `restore_learning_plan`，传入现行版 `expected` 和调整前版本
   `revision` 恢复原规则；不会恢复旧成绩或强行重放旧建议。工作台可从目标历史
   查看和恢复原顺序；比较、接受目前仅有 CLI 入口。

相同请求 ID 同负载只返回原收据；两个客户端各用新 ID 接受同一版本，只有一个成功。
写入沿用原课程设置与私有历史，不需迁移。同步可携带已有私有设置，不在此验证其端到端
效果；这不是任意课程树编辑、难度模型或全自动自适应教学。

## 复跑

```sh
cargo build --offline --locked -p gewu-cli
python3 -B scripts/test_learning_adjustment.py target/debug/gewu-engine
cargo test --offline --locked -p gewu-engine --test learning_path
```

CLI 多进程使用合成作答。Rust 回归覆盖双客户端并发、重开和复放、无错题或先修未满足、
材料或作答变化导致旧提议拒绝、已通过建议失效后仍给出可用的新推荐、
恢复旧版本后作答统计不变。无真实学习档案、模型调用或付费服务。
