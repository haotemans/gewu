# G1-14 · 从已验证的快照恢复一份文件

基线 `ed994d32`。启用 `gewu-cli/backup`，沿用 `GEWU_BACKUP_PASSWORD`，无需服务器、云盘或模型凭据。不在命令行输入密码。参数第一位是**新文件**而非工作空间：

```sh
gewu-engine ./恢复.md restore-file full ./archive.gewu "$NOTE_ID" 1
gewu-engine ./恢复.pdf restore-file incremental "$MANIFEST_PATH" "$FILE_ID"
```

- 传入既有文档 UUID；末尾可选正整数修订号，不传则取该快照内最新版本，包含已归档项。增量模式需要对应仓库中的清单、仓库头与全部引用块。
- `gewu_engine::backup::Snapshot::{Full, Incremental}` 的 `restore_file` 和整库恢复共用验证路径。先在系统临时目录中还原并核验整个快照，包括历史版本、外键和所有原件的 SHA-256；只读打开，不迁移、重建索引或启动任务。临时明文库需足够磁盘空间，进程被强制终止时不保证临时文件自动清理。
- 与日常导出共享 `gewu_storage::files::export_document`。只导出 Markdown 正文或附件原始字节，不根据标题构造路径，不展开引用或携带其他文档。新文件是明文，请自行选择受保护目录。同步写入后以 `persist_noclobber` 发布，不覆盖已存在的文件。
- 不支持直接恢复整个笔记本、重建引用依赖、合入现有库或恢复学习记录；无 GUI 入口，未做 Windows 实机验收。

## 复测

```sh
cargo test --locked -p gewu-cli --features backup --test restore_file
cargo test --locked -p gewu-cli --test restore_file
cargo test --locked -p gewu-backup --test restore_integrity
cargo clippy --locked -p gewu-cli --features backup --all-targets -- -D warnings
python3 scripts/check-boundaries.py
```

真实子进程在临时目录创建全量和多块增量备份，移除合成源库后逐字节验证历史、最新 Markdown 和已归档附件。反例包括缺少组件、无密码、密码错误、目标已存在、无效修订、非文件类型、损坏密文、缺块和认证通过但外键已损坏的快照。失败时不能将输出路径初始化为空 SQLite 库。
