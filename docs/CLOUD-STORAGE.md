# 格物网盘备份 · 官方命令行接入清单

仅收录服务方正式发布的命令行工具。官方 Skill 附带的独立命令可以入选，第三方客户端、通用转接工具和厂商明确声明非正式支持的项目均不入选。仅有开放 API 或桌面同步功能也不足以入选。

首批接入下列四家的命令行参数。已验证模拟程序的本地密文往返，未用真实云账号验证。备份和多设备同步独立启用。现有进度服务通过 HTTP 接口交换数据，不调用网盘。

## 首批验证范围

| 网盘 | 官方来源与命令 | 接入时先验证 |
| --- | --- | --- |
| 夸克网盘 | [官方 Skill 随附 CLI](https://github.com/quark-clouddrive/quarkclouddrive_offical) · `quarkclouddrive` | 直接调用上传、下载功能，验证登录过期后的提示和重试。检查 Node.js 环境及 CLI 版本。 |
| 百度网盘 | [官方命令手册](https://github.com/baidu-netdisk/bdpan-storage/blob/HEAD/skills/baidu-drive/reference/bdpan-commands.md) · `bdpan upload` 和 `bdpan download` | [应用目录限制](https://github.com/baidu-netdisk/bdpan-storage)为 `/apps/bdpan/`。在其中建立格物子目录，界面显示实际位置。 |
| Google Drive | [Google Workspace CLI](https://developers.google.com/workspace/guides/workspace-cli) · `gwscli drive create_file` 和 `gwscli drive download_file_content` | 验证 OAuth 权限和大文件上传。记录文件 ID，避免同名文件混淆。 |
| 飞书云空间 / Lark Drive | [lark-cli](https://github.com/larksuite/cli) 的 Drive 文件上传和下载 | 分别验证用户身份、组织授权和目标文件夹写入权限。 |

## 当前备份实现

[工作空间命令](../backend/engine/README.md)启用 backup 后可调用官方工具。仅在可信 PATH 中安装并登录官方客户端，格物不会安装客户端或接管登录流程。上传通过 `gewu-engine local.sqlite push PROVIDER` 显式发起，恢复使用 `gewu-engine new.sqlite pull PROVIDER REMOTE_ID`。上传默认使用官方工具的默认目录，首次操作请核对目录、配额及组织权限。

| PROVIDER | 恢复使用的标识 | 验证边界 |
| --- | --- | --- |
| quark | FID | 下载前检查官方工具帮助是否列出 --fid 与 --output。未确认版本会停止，需用官方客户端取回密文再 restore。 |
| baidu | 应用目录下的备份文件名 | 只接受单个文件名，不接受分享链接或目录。 |
| google | Drive 文件 ID | 按二进制文件下载，不做在线文档转换。 |
| lark | 文件 token | 需确认团队空间的读写权限。 |

通过 SQLite 在线备份生成一致性副本，移除全文索引记录并暂停未完成的模型任务。Zstandard 压缩后使用 Argon2id 和 XChaCha20-Poly1305 认证加密。恢复先验证密文和数据库完整性，再重建索引并写入新路径。独立设备库、系统凭据和环境变量不在工作库中。正文及用户写入的敏感内容会随库备份。

当前为每次完整快照，压缩前上限 512 MiB，处理时需要临时磁盘和内存。CLI 退出成功只代表命令结束。请保存返回的文件标识，独立下载、恢复后检查资料、引用、进度和时间线。未验证无人值守登录续期、大文件断点续传及定时上传，未提供云端删除和自动清理。
