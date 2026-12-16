# G1-09 · 已选集合上传断点续传

基线 `ed994d32b92a189d3808a7b2edd471428d405698`。入口仍是
`gewu-engine <db> sync-collection <book-uuid> files|chats <server-origin>`，
令牌从 `GEWU_WORKSPACE_TOKEN` 读取。中断后重新执行同一命令即可，不需手工提供偏移量。

## 协议与边界

- 每次 `POST /v1/collection` 使用原有 workspace 鉴权。服务端在同一 SQLite 连接的临时表内按笔记本、集合、来源 ID、整件 SHA-256、字节数分组，闲置超过 900 秒的**整项**在后续写入时回收。保留 256 MiB 暂存上限，无新增持久表、无设备路径、无备份或进度协议变化。
- 客户端重发首块（512 KiB），如服务端已有至少两个连续块且首块吻合，响应保留旧字段 `next`，另附 `resume: {offset,sha256}`。只有偏移按块对齐、未达文件末尾、前缀摘要与本地内容一致才跳过后续已收块。旧服务端无此提示时顺序发送；旧客户端忽略提示也可逐块重放。命令返回的 `resumed_bytes` 是实际少发送的原始字节数，不含重发首块或已同步的整件。
- 相同分块重放不重复占用暂存空间；重传内容不一致时从首个不一致块开始重建后缀。整件摘要不匹配则事务回滚，不发布残件。上传完成需收到导入或未变化回执。
- **不等于**持久化队列。服务端重启、暂存过期后从头传输；未实现下载跨进程续传、自动退避、跨服务器断点共享或设备级独立授权。保留既有单所有者 workspace 信任边界；不是统一 Full 协议验收。

## Linux 离线复测

```sh
cargo test --locked -p gewu-engine --all-features --lib collection::tests
cargo build --locked -p gewu-cli -p gewu-progress --all-features
python3 -B scripts/test_engine.py "${CARGO_TARGET_DIR:-target}/debug"
```

三项 Rust 测试通过：错误块拒绝发布、偏移和摘要校验、过期清理及旧客户端修复错误前缀。真实 HTTP 回环测试在 127.0.0.1:8790 分两批上传合成文件，第一批停在第二块后、重放第二块并检查 progress 令牌返回 401；随后由独立 CLI 进程恢复，跳过 524288 字节，导出文件与原件逐字节一致。覆盖的是请求之间中断后重新连接，不是物理断网或服务器崩溃。网盘部分仅使用既有模拟 CLI。待独立复核。
