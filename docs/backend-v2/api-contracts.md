# 公共接口契约 · 1B

写入仍为 `{request: UUID, command}`，相同请求 ID 的相同负载可重放，不同负载拒绝。文档恢复带比较基准 rev，只新增修订，不静默改名或挪动资料。读取历史为不可变快照（文档 UUID + rev）。CLI、Workbench 和允许的外部入口使用同一 Engine。

`changes` 游标只在同一个工作库和服务会话内有意义。不要当设备间主键或因果顺序。设备复制事件须有唯一业务身份，不依赖时钟和 SQLite rowid。

模型授权绑定见 permission-model，恢复或重试不意味着重新取得付费/外发授权。
