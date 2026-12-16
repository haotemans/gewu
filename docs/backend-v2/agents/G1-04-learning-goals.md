# G1-04 · 保存单本学习目标

基线 `ed994d32b92a189d3808a7b2edd471428d405698`。补充 [A02 离线学习路径](A02-learning.md) 中未持久化的目标；不改变评分、推荐算法或旧查询。

## 用法

工作台：进入笔记本 → Studio → 学习计划 → 预览任一主题 → **设为学习目标**。重开计划会读取该本的目标，并根据最新作答重新计算建议；预览别的主题或做题不自动改目标。点击已保存的主题回到原计划，**清除目标**不删除练习或成绩。另一个窗口抢先修改时，刷新到已保存的值，不重试写入。

CLI 的 query、run 和 Workbench 的 /ui/query、/ui/run 使用相同的 Engine 请求。下列 UUID 为占位符；目标必须是该本有效的练习主题。

```jsonl
{"op":"learning_goal","book":"<book UUID>"}
{"request":"<new UUID>","command":{"op":"set_learning_goal","book":"<book UUID>","goal":"导数","expected":null}}
{"op":"learning_path","book":"<book UUID>","goal":"导数"}
{"request":"<another UUID>","command":{"op":"clear_learning_goal","book":"<book UUID>","expected":"<revision UUID>"}}
```

- 读操作返回 `{book, goal, revision}`。只有从未写入时 revision 才为 null。更新带上最新 revision；清除也产生新 revision，防止旧窗口重新写入已清除目标。相同请求重放只返回原收据；换意图使用新请求 ID。目标或先修没有有效题源时不能保存，已保存但之后失效的目标仍可清除。
- 写操作在 Engine 已有 IMMEDIATE 事务内校验并写入 `settings` 的 `learning-goal:<book UUID>` 键，同时写 `preference_changes` 和事件收据。通用 Configure 的 scope 只能是空串或 UUID，不能覆盖此键。事件收据仅记操作、书和版本，不存目标正文。没有新表或迁移。
- 属于用户资料，可随显式完整备份与工作空间快照合并；分叉按偏好冲突处理，保留双方。清除写带版本的空值而非删除行。未加入轻量进度上传、模型记忆或外发请求。此处不包含课程计划历史版本、建议审批回滚、全局目标或跨设备自动续学。

## 复测（Linux，默认功能）

```sh
cargo test --locked -p gewu-engine --test learning_path
cargo clippy --locked -p gewu-engine -p gewu-workbench --all-targets -- -D warnings
cargo build --locked -p gewu-cli -p gewu-workbench
python3 -B scripts/test_learning_path.py target/debug/gewu-engine target/debug/gewu-workbench
(cd clients/workbench && nsh build && tsc && nsh test)
```

Rust 6 项（含新增的跨窗口版本冲突/失效来源、快照清除和分叉测试），CLI 与真实 HTTP 回环、NSH 测试网络的恢复/预览/并发冲突用例。回环独占 8792。未验证 Windows、真实桌面渲染或云端服务。
