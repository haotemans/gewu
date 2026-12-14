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
| quark | FID | 官方 1.0.26 工具使用 --fid 与 --output-dir。客户端检查帮助并兼容 --output。目录模式只接受单个普通文件。未识别的版本会停止。 |
| baidu | 应用目录下的备份文件名 | 只接受单个文件名，不接受分享链接或目录。 |
| google | Drive 文件 ID | 按二进制文件下载，不做在线文档转换。 |
| lark | 文件 token | 需确认团队空间的读写权限。 |

通过 SQLite 在线备份生成一致性副本，移除全文索引记录并暂停未完成的模型任务。Zstandard 压缩后使用 Argon2id 和 XChaCha20-Poly1305 认证加密。恢复先验证密文和数据库完整性，再重建索引并写入新路径。独立设备库、系统凭据和环境变量不在工作库中。正文及用户写入的敏感内容会随库备份。

当前为每次完整快照，压缩前上限 512 MiB，处理时需要临时磁盘和内存。未验证无人值守登录续期、大文件断点续传及定时上传，未提供云端删除和自动清理。

## 上传后验证

- `gewu-engine local.sqlite push PROVIDER` 检查退出码和上传回执，输出文件名、remote_id 和 verified=false。该结果只表示收到可识别的成功回执。
- `gewu-engine local.sqlite push-verified PROVIDER` 额外下载同一文件，在本机比较上传和下载密文的 SHA-256，随后在临时目录解密、验库并重建索引。只有全部通过才返回 verified=true。这个模式会消耗额外的下载流量和临时磁盘。它不检查学习内容本身是否正确。
- 夸克要求单个最终 upload/result 成功事件及唯一 FID，百度要求成功码及 remote 文件名，飞书读取 file_token，Google Drive 读取 id 或 fileId。未知回执、服务端错误、部分上传失败、下载文件被替换均不能标记为已验证。回执输出上限为 16 MiB。
- 失败时不要立即重复上传。先按标准错误中记录的快照名称或远端标识确认网盘是否留下文件。格物不会自动删除云端文件或覆盖已有工作库。真实账号首次验收应使用独立测试库和授权目录，并核对恢复后的内容。

离线回归测试在临时目录内模拟四个客户端，覆盖密文往返、虚假成功及篡改检测。未使用真实云账号，也未向网盘发送任何工作空间。
