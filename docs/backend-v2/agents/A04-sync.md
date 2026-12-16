# A04 · 按题同步错题状态

**TESTED（本地集成，非整阶段 PASS）**。增量基线 `113f680`。入口和演示见 [gewu-progress](../../../crates/progress/README.md)。单机无联网要求，原来的 v1/v2 仍只同步分数。显式选择 v3 后，调用者可看到题目 UUID 和作答之间的关联；仍以单所有者服务器为信任边界。

- Studio 的新 `Submit` 与 `Answer` 使用请求 UUID 作为作答 ID，事务内记录题目及已观察到的前序作答。独立进度客户端也有 `History::record_question` / `review`。只追加 `progress_questions` 和 `progress_edges` 表及索引，不改旧表和 user_version，不反推旧分数所属题目。原有一次作答只能计一次。完整副本导入时也校验同 ID 的父集合，老快照没有两张表仍可导入。
- `POST /v3/progress` 只接收笔记本 UUID、游标、事件列表。事件含得分、满分、作答 UUID，新增可选的题目 UUID、逻辑代次和前序 UUID 集合；不包含题面、主题名、作答正文、文献或对话。所有字符串在发出与接收时校验规范 UUID。传输令牌仍仅在授权头。每次 16 条，按代次和 ID 传输，旧分数代次 0。按题作答的代次是 1 + 已观察到的最大父代次，初次为 1；UUID 只用于稳定分页，不用于判定先后。依赖缺失、跨题、重复、代次不匹配、改分或改父集合会回滚该批，先前批次可重放。
- 同一笔记本同一题的任一未被后续作答覆盖的错误都要求复习；较长的平行正确分支不能消除它。新作答最多合并 32 个可见分支，额外分支保留到下次。Studio `Progress.review` 保留本机旧排序，附加远端未解决的题目 ID。全局列表按稳定题目 UUID 合并，相同 UUID 表示同一道题；单本按 book 隔离。
- 如缺少资料，客户端只能显示题目 ID，不自动传输资料。只同步成绩和错题状态，不写伪造的 responses、skills_log；未同步的知识掌握度和排期不会由这些成绩推断。没有可持久化的每设备游标、服务端按本授权、快速增量摘要、可追溯设备标识或删除语义。中断或并发写入后需重新执行同步；v3 按页重放全部事件，不是增量大库性能验收。尚未覆盖 Knowledge/Full 统一协议、分块传输及人审。

## 可复测证据

```sh
cargo test --locked -p gewu-progress
cargo test --locked -p gewu-progress --all-features
cargo test --locked -p gewu-storage --lib progress_tests
cargo test --locked -p gewu-engine --test studio_review
cargo clippy --locked -p gewu-progress --all-features --all-targets -- -D warnings
```

Linux 回环 HTTP + 独立 SQLite 实例 A/B/C 与服务器，不是实际远程上传。覆盖错误令牌、v2→v3 补充题号、离线并发分叉、跨页重放、相反 UUID 顺序、私有本隔离、未知字段、错误依赖、旧库重开、Studio 实际提交和独立客户端复习。完整快照补充核查同事件异父冲突、旧库兼容。A02 交叉审查指出快照父集合不能简单并集，已增加冲突检查和回归测试。
