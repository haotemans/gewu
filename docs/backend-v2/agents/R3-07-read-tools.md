# G1 · 07 只读工具与授权审计

基线：`ed994d32b92a189d3808a7b2edd471428d405698`。主机确定库、笔记本 UUID 与工具白名单。工具清单及调用共用 `gewu_engine::read_tools::ReadTools`，无需 AI、账号、网络或额外数据表。

## 调用

```sh
cargo build --locked -p gewu-cli --features mcp
# 保留旧接口，只开放 search、read_note、schedule
gewu-engine "$DB" mcp "$BOOK"
# 最小权限的研究助手：不开放全文读取；使用 stdio JSON-RPC
gewu-engine "$DB" mcp "$BOOK" --tools search,passage_hits
# 相同参数和授权规则的单次调用
echo '{"name":"passage_hits","arguments":{"text":"导数"}}' | gewu-engine "$DB" tool "$BOOK" --tools passage_hits
```

- `search(text)` 返回该本内活动资料的匹配元数据；`read_note(id)` 仅返回该本内活动 Markdown；`schedule()` 只读当前学习步骤。
- `passage_hits(text)` 需要显式授权，使用引擎的原文检索。返回最多 50 个匹配分段，包含原文片段、版本、分段、UTF-8 字节偏移和段落哈希；不包含未保存草稿。该权限可反复查询正文，不能把它当作仅元数据授权。
- 空白名单、未知或重复工具会拒绝启动。参数按 JSON Schema 校验，拒绝多余字段；不采信消息自带的权限。工具调用在同一个 SQLite 读事务内核对活动笔记本并读取资料，移动或归档后下次调用即拒绝。失败不区分资料不存在、已归档、异常或越界。
- 每次分发将 `gewu.read_tool.v1` 事件写入 stderr，包含独立事件 UUID、笔记本 UUID、时间戳与耗时（毫秒）、授权目录中的工具名（未授予时为 null）和成功标志。不要合并 stderr 和 MCP stdout；前者须由宿主消费和按需保留，后者可能含正文。日志写入报错时不返回资料；不记录客户端请求 ID、任意名称、参数、正文或内部错误。不是防篡改持久日志。
- 受信宿主固定进程启动参数，授权变化时重启或断开连接。不得把数据库、任意命令行或宿主启动权限交给外部 Agent。此授权不授予外发、写入、模型调用，不替代系统隔离或内置 DAG 的模型审批。按文档限定、到期授权和持久任务审计仍待接入。

## 复测

```sh
cargo fmt --all -- --check
cargo test --locked -p gewu-cli --features mcp --test read_tools
cargo clippy --locked -p gewu-cli -p gewu-engine --features mcp --all-targets -- -D warnings
```

Linux 临时 SQLite，真实 CLI 进程和 stdio MCP。测试覆盖中文片段、CLI/MCP 一致性、默认授权和显式最小授权、跨本拒绝、错误白名单、非法参数、审计脱敏、同一读会话遇到另一窗口移动和归档、审计写入失败。未用外部账号、未测 Windows。

本路 Linux 离线运行：上述三项检查通过，自动化测试 3/3，无跳过。跨路复核 A06：在独立导出的 `9235c85dee70631012119a6616fde1ed96dfbe66` 源码上阅读租约检查、调用轮询与取消清理差异，执行 `cargo test --locked -p gewu-engine --features ai --lib revoked_lease_stops_both_in_flight_branches_without_waiting_for_provider`，1/1 通过，13 项未选。结论限于并发分支本地取消；暂停、撤销、替换及过期各场景不代表上游撤回请求或退款。
