# G3-14 · 加密快照的笔记本恢复预览

这是**只读预览，不是整本恢复**。在启用 `gewu-cli/backup` 的环境中配置既有 `GEWU_BACKUP_PASSWORD`，不把密码写入命令：

```sh
gewu-engine ./archive.gewu restore-preview full "$BOOK_ID"
gewu-engine "$MANIFEST_PATH" restore-preview incremental "$BOOK_ID"
```

第一项是**已有**的加密快照或增量清单，第二种需要该仓库头和完整引用块。全量与增量都先执行整库 SQLite、文档修订与原件 SHA-256 验证，再从专用临时目录只读打开。不会写源库、改写加密文件、恢复任何数据、迁移格式、运行模型或启动作业。需要容纳整个解密快照的本地临时空间。正常退出会清理，强制杀进程或断电时不保证清理；预览建议用本机受保护的系统临时目录。全量格式的解密数据库上限为 512 MiB，增量格式可能超过该大小；十万条修订的清单上限并不限制解密和验证所需磁盘空间。

## JSON 范围

- `gewu-notebook-restore-preview-v1`：列出所选笔记本内的文档 UUID、类型、当前修订、归档状态、本范围内的修订号。归属按快照中的当前关系判断。已移出的文档不在清单；已移入文档不列出移入之前在其他笔记本的修订，只增加 `excluded_history_count`。容许预览已归档笔记本。不返回标题、正文、引用摘录、凭据或范围外 UUID。
- `unresolved` 只聚合当前未归档文档的引用：PDF 引用标记、普通测验的原笔记/修订、WikiLink。PDF 和测验分别记录目标不存在、存在于范围之外、范围内但归档或不满足类型/摘要要求。WikiLink 不跨笔记本匹配，仅分为本范围内缺失或重名歧义。
- 不检查历史版本的依赖、任意 Markdown 外链、PDF 页/几何与摘录渲染、不分析 Studio 交互活动、聊天证据及工作台配置。预览清单限制十万条子文档修订记录，超出直接报错。没有 GUI 入口、整本写入/合并或学习记录恢复；需提取单份原件/正文时使用 [单文档恢复](G1-14-recovery.md)。

## 可复现验证

```sh
cargo test --locked -p gewu-cli --features backup --test restore_preview --test restore_file
cargo test --locked -p gewu-cli --test restore_preview
cargo test --locked -p gewu-backup --test restore_integrity
```

通过真实 CLI 比较全量/增量结果、原始数据库及各加密文件摘要，检查归档、移入移出、句柄缺失、范围外依赖，确认没有明文留在正常退出后的临时目录。缺少密码/组件、密码错误、笔记本不存在或非法、损坏密文、缺失块及认证后语义校验失败均不输出清单。未做真实云盘和 Windows 实机验收。

清单边界验证：`cargo test --locked -p gewu-storage valid_notebook_at_revision_limit`。用通过完整工作空间校验的合成库验证 100,000 条完整返回，100,001 条整次报错，不给部分清单。

备份命令统一处理密码环境变量；未配置或非 UTF-8 时只显示固定提示，不打印原始字节。Unix 回归：`cargo test --locked -p gewu-cli --features backup --test backup_password`。

若需要实际恢复，请参见[受限笔记本恢复](G3-14-isolated-notebook-restore.md)。预览中的未解析计数只描述当前快照，不代表满足实际恢复的更严格范围、临时空间与数据闭包条件。
