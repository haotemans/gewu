# A07 · 恢复发布前的工作空间验证

基线 `113f680f`。本项只修改本地校验和快照流程；不变更文件格式、数据库版本和 CLI 参数。

- `gewu-engine NEW.sqlite restore FILE.gewu` 与 `gewu-engine NEW.sqlite restore-incremental ID.manifest` 都先在目标目录的临时库完成解密和验证。使用已有的 `GEWU_BACKUP_PASSWORD`，不把密码放进参数或日志。目标必须不存在。
- 复用 `gewu-engine DB check` 的只读逻辑。核验 SQLite、库版本、核心表、外键、文档头与最新修订的一致性、各修订的文件引用及原件 SHA-256。每个原件只读取一次，分块 128 KiB，不将整个附件读入内存。失败时不发布目标；这不意味着所有业务关系都已校验。
- 备份只在副本中清除本机编辑草稿、Agent 步骤及 vault 基线；排队、运行或暂停的作业转为失败，不携带租约。旧库可不含 Agent 步骤表。增量副本仅对本次清理启用 secure_delete，不承诺擦除源库在备份前已释放页面中的历史痕迹。快照创建成功不等于内容验证通过，恢复仍需要必要的磁盘空间。

## 复现

```sh
cargo test --locked -p gewu-backup --test restore_integrity
cargo test --locked -p gewu-engine --features backup recovery::tests
```

隔离临时目录，在加密前注入损坏，使密文认证仍有效。两种恢复均覆盖缺原件、哈希不符、历史版本缺原件、标题与修订不符、头版本落后、外键损坏。正常分支覆盖归档原件、保留源库、不覆盖既有目标，以及本机任务检查点不进入快照。

本次不声明单文档或笔记本级恢复、真实云盘、Windows 实机及大规模性能通过。新 Agent 状态以合并后的联合测试为准。
