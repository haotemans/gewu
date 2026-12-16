# G2-08 · 学习计划目标历史与恢复

基线 `7dd9a47995746db508bb15ee1982d9d3c3d06683`（PR #3）。无需模型或网络服务。

- Studio → 学习计划 → 目标历史。显式保存、清除、恢复各产生一条不可变版本；打开历史不写入。选择恢复会创建新版本，不删除中间版本。旧库的当前目标照常可读，升级前没有记录内容的历史不会猜测补写。
- 每个新版本记录前后目标、操作缘由、时间、恢复来源，以及保存时的下一推荐、前置步骤数和相关作答证据 ID。恢复的是目标选择，不是旧的作答、掌握度、课程活动、笔记或完整步骤树。按当前来源版本与进度重新计算推荐。无效来源、其他笔记本、未知历史和过期的当前版本均拒绝，不产生新版本。相同请求 UUID 的重试返回同一回执。
- 无数据库迁移。目标与历史用不同的内部设置命名空间，并与 ID-only 回执同事务提交。普通设置接口仍只按全局或笔记本 UUID 读取，变更流回执不包括目标名称、资料或答题证据。可信的完整备份及其私有合并沿已有 settings / preferences / events 语义保留版本；缺少内容或对应回执的版本不对外提供，分叉保留原有冲突规则。进度 v3 协议不变，不包含这两类设置、题面或答案。

CLI 请求正文示例（将 UUID 换成实际值）：

```json
{"op":"learning_plan_history","book":"9cc6b698-c29a-41fb-8b22-8fd76aab791b"}
```

传给 `gewu-engine DATABASE query`。结果每页 20 条，`before` 非空时可作为下一页参数。恢复使用 `gewu-engine DATABASE run`，`command` 的 `op` 为 `restore_learning_plan`、`book` 为笔记本 ID、`expected` 为当前目标版本、`revision` 为要恢复的历史版本。外层 `request` 使用一个新的 UUID。

## 已执行的验收

```sh
cargo test --locked -p gewu-engine --test learning_path
cargo build --locked -p gewu-cli -p gewu-workbench
python3 -B scripts/test_learning_path.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine" "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
(cd clients/workbench && nsh build && tsc && nsh test)
```

Rust 含 20 条分页、旧目标兼容、清除历史恢复、完整私有合并及分叉失败；真实本地 HTTP 在同一临时数据库上完成 CLI 启动、目标切换、跨本/过期拒绝、恢复、请求重放、关闭重开、保留五次作答和来源已编辑时拒绝恢复。走已有 `scripts/check-backend.sh` 的串行入口。NSH 用无窗口测试覆盖历史按钮和对旧版本冲突的提示。未做 Windows 实机点击或异地同步验收，未实现自动应用课程调整提议或恢复已删除的活动。
