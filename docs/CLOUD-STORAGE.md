# 格物网盘备份 · 官方命令行接入清单

仅收录服务方正式发布的命令行工具。官方 Skill 附带的独立命令可以入选，第三方客户端、通用转接工具和厂商明确声明非正式支持的项目均不入选。仅有开放 API 或桌面同步功能也不足以入选。

首批只评估下列四家。尚未用真实账号测试，格物暂未实现网盘备份。备份和多设备同步独立启用。现有进度服务通过 HTTP 接口交换数据，不调用网盘。

## 首批验证范围

| 网盘 | 官方来源与命令 | 接入时先验证 |
| --- | --- | --- |
| 夸克网盘 | [官方 Skill 随附 CLI](https://github.com/quark-clouddrive/quarkclouddrive_offical) · `quarkclouddrive` | 直接调用上传、下载功能，验证登录过期后的提示和重试。检查 Node.js 环境及 CLI 版本。 |
| 百度网盘 | [官方命令手册](https://github.com/baidu-netdisk/bdpan-storage/blob/HEAD/skills/baidu-drive/reference/bdpan-commands.md) · `bdpan upload` 和 `bdpan download` | [应用目录限制](https://github.com/baidu-netdisk/bdpan-storage)为 `/apps/bdpan/`。在其中建立格物子目录，界面显示实际位置。 |
| Google Drive | [Google Workspace CLI](https://developers.google.com/workspace/guides/workspace-cli) · `gwscli drive create_file` 和 `gwscli drive download_file_content` | 验证 OAuth 权限和大文件上传。记录文件 ID，避免同名文件混淆。 |
| 飞书云空间 / Lark Drive | [lark-cli](https://github.com/larksuite/cli) 的 Drive 文件上传和下载 | 分别验证用户身份、组织授权和目标文件夹写入权限。 |

## 从候选到可用

1. **用户主动启用**。单机模式默认只在本地保存。备份和模型 API 独立开关，不需要 AI 参与。桌面端由 Rust 调用已安装的官方工具，Web 端通过用户连接的后端执行，纯浏览器可导出本地备份包。
2. **验证身份和权限**。由官方工具完成登录。凭据、模型密钥、可重建索引和缓存不进入备份或日志。仅向用户选定的专用目录写入。登录失效时暂停任务并提示重新授权。
3. **生成可恢复快照**。保存 Markdown、原始资料、引用定位、笔记本结构、对话、Studio 成果和两级学习进度。对数据库做一致性导出。快照在本地加密，恢复密钥由用户独立保管。
4. **验证往返**。每次使用新快照 ID，先上传数据，最后写入完成清单。在空目录下载并校验 SHA-256，解密后检查引用与学习进度。默认保留本地原件和历史快照，不传播删除操作。
5. **单独验收自动备份**。测试中文和空格路径、大型 PDF、断网、配额不足、授权过期及重启后运行。记录系统、CLI 版本和账号类型。能手动恢复后才开放手动备份，能在无交互环境下重复完成并正确报告失败后才开放定时任务。
