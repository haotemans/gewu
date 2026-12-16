# G1-13 · 按笔记本检查与遗忘记忆

基线 `ed994d32b92a189d3808a7b2edd471428d405698`。本次在现有具名记忆和偏好变更记录上补充操作，不改数据库、不启用 AI。

## 从 CLI 操作

各行单独传给 `gewu-engine <库文件> query` 的标准输入，替换 BOOK 为活动笔记本 UUID。

```json
{"op":"memories","book":"BOOK"}
{"op":"memory","book":"BOOK","name":"偏好"}
{"op":"context","book":"BOOK","context":{"memories":["偏好"]}}
```

- 清单仅返回本笔记本的名称，不发送正文。每页至多 32 项；非空的 `next` 作为下一页的 `after`。每次单独读取一个快照。
- 单条查看返回 `book/name/body/version`，不消耗问答上下文预算。查询不自动勾选记忆；只有第三行显式选择的内容进入该次上下文。即使开启 `global`，记忆也不会从其他笔记本补齐。
- 选择过的内容已被删除时，旧选择报错而非悄悄换成另一份内容。预览时，笔记本状态、上下文预算和实际证据使用同一 SQLite 读事务。

确认后将单条查看返回的版本填入以下请求，传给 `gewu-engine <库文件> run`：

```json
{"request":"新 UUID","command":{"op":"forget_memory","book":"BOOK","name":"偏好","version":"VERSION"}}
```

版本绑定笔记本、名称、正文和有序的偏好变更请求集合。即使另一窗口删除后写回同一正文，旧确认仍不能删除它。删除与写入偏好变更及命令收据同事务；重放相同请求只返回原收据，不会再次删除。版本是并发保护，不是访问凭证。旧客户端的 `remember` 仍为无条件写入（正文为 null 则删除）。删除不抹除既有回复、备份或已经发送的请求。

## 复验边界

- `cargo test --locked --offline -p gewu-engine -p gewu-cli --test memory --test memory_cli`：两项引擎测试（双连接、同值重建、重放、游标、归档），一项独立 CLI 多进程测试（显式选择、跨本隔离、删除后重启、事件不含正文）。
- `cargo test --locked --offline -p gewu-engine -p gewu-cli`：默认功能回归。另执行 `cargo fmt --all -- --check`、`python3 scripts/check-boundaries.py`、`cargo clippy --offline --locked -p gewu-engine -p gewu-cli --all-targets -- -D warnings`。
- 本次未扩展其他记忆层、过期调度或 GUI 管理入口；无真实供应商请求。
