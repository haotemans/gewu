# R3-06 · 复核任务撤销与租约失效

基线 `ed994d32b92a189d3808a7b2edd471428d405698`。沿用 [四角色复核 DAG](A03-agent.md) 和本机步骤表，不改变原任务输入、审批机制、备份格式或数据库版本。

## 解决的问题

此前另一个宿主暂停或取消复核时，旧 worker 虽不能发布结果，仍会等到两个上游返回或超时。现在 `gewu-engine <db> work <job>` 的每一批复核请求使用一个可撤销等待器。另一进程对同一库运行 `pause <job>` 或 `cancel <job>` 后，即使上游完全没有响应，本机也能停止等待。

- Agent 只读检查任务 ID、状态、租约和截止时间，不延长租约。Provider 沿用 Tokio 定时器，每批首次轮询前和等待期间每隔 250 毫秒检查一次，不产生常驻线程。间隔不是实时响应保证，受调度和数据库锁影响。
- 取消在一个事务内清除检查点输出、作废租约，并将仍在运行的尝试标为 `uncertain`，`ended` 记录本机停止时间。`jobs` 仍显示 `cancelled`，不可重排。已完成尝试保留完成时间；未派发的下游节点不虚构调用记录。
- 暂停或租约过期时未决尝试仍报告 `interrupted`，普通恢复不重发。明确接受可能重复计费后才可重新排队。旧 worker 失败时不会覆盖新租约。
- 本机放弃等待**不等于**上游撤销、未计费或退款。本轮不覆盖单轮聊天、通用动态角色调度或第三方实际计费验证。

## 离线复测

```sh
cargo test --locked -p gewu-engine --lib --features ai revoked_lease_stops_both
cargo test --locked -p gewu-agent -p gewu-engine -p gewu-chat --features ai --lib
cargo build --locked -p gewu-cli --features ai
python3 -B scripts/test_agent_review.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
cargo fmt --all -- --check
python3 scripts/check-boundaries.py
cargo clippy --locked -p gewu-agent -p gewu-engine -p gewu-cli -p gewu-chat --all-targets --features ai --no-deps -- -D warnings
```

Linux Debug：先在原实现只加入回归测试，第一次取消触发 3 秒超时（`Elapsed(())`）。实现后同一测试四种情况通过：取消、暂停、替换租约、超时；用真实临时 SQLite 库和两个独立连接，模拟两个永不返回的模型分支，断言两个请求均已释放、Reviewer 未启动、重开后状态正确。库测试 19/19，独立 CLI 进程无密钥测试通过，格式、Clippy、依赖边界与默认离线依赖树通过。没有调用付费模型。
