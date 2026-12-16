# A03 · 受限研究复核任务

基线 `113f680f`。只改复核式对话、Agent 状态与相关 CLI，不改变单机核心的依赖。本次交付不是全部运行时验收。

## 调度与存储

- `crates/agent/src/graph.rs`：宿主提交节点 ID、依赖和优先级。调度前拒绝环、重名、未知/重复依赖和超深图。上限 64 节点，同优先级按 ID 稳定排序，同批并发、批间等待。
- `crates/engine/src/orchestrator.rs`：`task.role = "dialogue", review = true` 通过同一张图执行 Planner → Researcher / Tutor → Reviewer，深度 3、并发 2。模型文本不是调度指令；仅可选择已批准证据中的 find 及受限 plot 工具，最多四个。已完成的分支不因另一分支失败而丢失。
- `crates/storage/src/schema.sql` 新增可重复创建的本机表 `agent_steps`，按任务 UUID、尝试号索引。无旧数据重写。未结束任务的检查点可能包含敏感模型输出；成功发布或取消时，同一事务清空输出。备份侧应剔除该表并禁止从快照重放未完成的复核；它不属于跨设备协议。
- `crates/agent/src/steps.rs`：租约有效才能预约调用、复用步骤或保存检查点。任务、角色、角色指令或输入变化会使 SHA-256 不匹配，拒绝复用。调用前先提交预约，调用期间不持数据库事务。单个本机复核任务最多 8 次预约，正常 4 次；缺密钥、授权失效、断线或未知结果也占用次数。**预约不等于已发请求，也不是金额预算。**

## CLI 操作（启用 ai 特性）

```text
gewu-engine <db> jobs
gewu-engine <db> job-steps <job-uuid>
gewu-engine <db> pause <job-uuid>
gewu-engine <db> resume <job-uuid>
gewu-engine <db> recover-jobs
gewu-engine <db> retry-review <job-uuid> --accept-possible-charge
gewu-engine <db> cancel <job-uuid>
```

`pause` 支持非一次性预览的排队任务及运行中的复核对话。旧租约立即作废，不撤回已经发出的 HTTP 请求。没有未决调用时，`resume` 只恢复排队；失败但无未决调用时可用原有 `reset`。过期的工作进程先由 `recover-jobs` 隔离。若有 `interrupted`，普通恢复会被拒绝；只有宿主明确接受**可能重复计费**才能使用 `retry-review` 重新排队，旧尝试记为 `uncertain`。重试继续要求原任务与证据有效。一次性预览的任务必须重新预览，不可通过上述命令重放。取消后不能恢复。

**旧库兼容**：旧快照只保留失败状态、没有本机复核步骤记录，无法确认旧调用结果和次数。这类复核任务既不能重置也不能确认重试，必须发起新的请求。单轮非预览任务保留旧行为。

## 离线回归

```sh
cargo test --locked -p gewu-agent -p gewu-engine --features ai --lib
cargo build --locked -p gewu-cli --features ai
python3 -B scripts/test_agent_review.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
```

单元测试用注入的模拟模型和真实 SQLite，包含中途丢弃 future、重开库、租约过期、双宿主暂停、取消、预算、拒绝旧输入、只重跑未完成步骤、旧库缺失步骤记录及清除输出。CLI 测试使用临时库和无 API 密钥环境；不调用真实模型。不代表操作系统断电、真实账单或 Windows 交互验收。

尚缺：动态角色拆分、工具注册表、全局/每日/月度费用预算、自动退避、外部服务撤销、真实云端端到端和完整科研提案审批。对话仍走原有对话记录提交，不等于新建研究笔记的用户审核流程。
