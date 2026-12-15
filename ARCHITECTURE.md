# 格物后端架构与验收状态

格物以本地工作空间为默认入口。资料可以留在电脑上，只有指定笔记本的分数同步到个人服务器。用户还可以单独启用模型 API。数据位置、计算位置和服务部署分别选择。

## 当前实现

[P0–P5 实施与验收](docs/BACKEND-P0-P5.md)列出命令入口、可选组件、外发范围及限制。

[Cargo 工作区](Cargo.toml)中的包可分别构建。[Engine 使用手册](crates/engine/README.md)包含离线示例、命令、协议与权限边界。

| 模块 | 已实现的后端能力 | 仍缺少或需要实测 |
| --- | --- | --- |
| [gewu-engine](crates/engine/src/lib.rs) | 统一命令、跨模块事务编排、笔记本、Markdown、附件原件、版本历史、笔记双链、归档、全文检索和事件时间线 | Native Shell 和 Web 界面、复杂 Office 版式和完整目录迁移 |
| [gewu-core](crates/citation/src/lib.rs) | PDF 精确引用、哈希校验、相对链接，Engine 管理正反向引用 | 真实阅读器选区、高亮、页面渲染 |
| [gewu-chat](crates/provider/src/lib.rs) | OpenAI 和 DeepSeek 流式文本，Windows 凭据接口，可选本机聊天服务 | 真实付费 API 和 Windows 实机验收 |
| [任务与复判](crates/engine/src/ai.rs) | 规划、并行研究与教学、受限工具、证据复核、出题、标题整理、冲突仲裁及教学后自动出题，持久队列与任务取消，按本授权和人工复判 | 跨轮长任务自动恢复与模型输出准确度评测 |
| [身份认证](crates/identity/src/lib.rs) | 个人账号、设备令牌、按服务分权和撤销 | 多用户隔离与设备配对界面 |
| [gewu-progress](crates/progress/README.md) | 全局与分本得分，提交一次只计一次，分组增量及定时同步 | 端到端加密同步 |
| [Studio](crates/studio/src/lib.rs) | 多题型练习、知识点掌握记录、前置条件、间隔复习、多项式实验和 AI 草稿审核 | 长周期学习效果评估与教师纠错界面 |
| [工作空间服务](apps/server/src/lib.rs) | 命令与查询、可续接的事件流、单篇 Markdown 三方合并、按本同步附件和问答、按篇交换精确引用 | 实时协同编辑，分叉历史自动合并 |
| [备份](docs/CLOUD-STORAGE.md) | 加密一致性快照、分块增量、离线整库合并、定时本地备份与恢复到新库、四家官方 CLI 回执解析与下载恢复校验 | 真实云盘往返、无人值守云端备份 |

## 目录与依赖方向

[research](crates/research/src/lib.rs) 只负责原件内容提取。[context](crates/context/src/lib.rs) 处理选择范围、长期记忆和向量排序。[编排器](crates/engine/src/orchestrator.rs) 调用限定的证据检索与数学工具。网络文献检索、目录监听、MCP 和媒体进程由宿主显式启动。

从根目录运行 `cargo build --locked` 只构建离线 CLI 及其依赖。安装命令已从旧的 backend 目录迁到根目录，二进制文件名、请求格式和数据库路径保持兼容。

| 目录 | 职责 |
| --- | --- |
| [apps/cli](apps/cli/src/main.rs)、[apps/server](apps/server/src/lib.rs) | 解析命令行、选择运行时、校验工作空间令牌和提供 HTTP 事件订阅 |
| [adapters/cloud](adapters/cloud/src/lib.rs) | 调用官方 CLI，核对密文回执与下载结果 |
| [engine](crates/engine/src/lib.rs) | 从宿主接收指令，检查文档版本和笔记本范围，协调审批、合并、引用和模型结果落库 |
| [document](crates/document/src/lib.rs)、[citation](crates/citation/src/lib.rs)、[knowledge](crates/knowledge/src/lib.rs) | 定义文档变更、验证 PDF 选区、解析 Markdown 双链，均可脱离数据库使用 |
| [storage](crates/storage/src/workspace.rs) | 建表与升级、幂等事务、版本、事件、全文及双链索引。进度客户端只启用基础连接和作答表 |
| [studio](crates/studio/src/lib.rs)、[progress](crates/progress/src/lib.rs) | Studio 评分并推荐下一步，Progress 负责独立的分数记录与同步 |
| [permission](crates/permission/src/lib.rs)、[agent](crates/agent/src/lib.rs)、[provider](crates/provider/src/lib.rs) | 分别决定自动放行范围、管理队列领取和取消、调用模型。队列不依赖模型 SDK |
| [identity](crates/identity/src/lib.rs)、[sync](crates/sync/src/lib.rs)、[backup](crates/backup/src/lib.rs) | 独立设备库与账号、工作空间同步 HTTP 客户端、加密快照和恢复 |

Engine 仍在同一 SQLite 事务内直接访问提案、冲突、附件和引用表。模型调用、同步传输和等待订阅消息均不持有写事务。进度和聊天服务继续保留各自的独立入口。新增模块时运行 [依赖检查](scripts/check-boundaries.py)，检查生产依赖方向、可选依赖和三个离线构建。

## Engine 的写入规则

1. 宿主生成请求 UUID。命令在 SQLite IMMEDIATE 事务内比较请求摘要与预期版本，写入文档版本、当前状态、索引及事件。同一请求重放返回首次结果。相同 ID 携带不同命令会被拒绝。
2. 原件按 SHA-256 去重。笔记以 UTF-8 Markdown 导入导出，保留 LaTeX 和原有链接。引用关联原件、物理页、文字与矩形；撤销含标记的笔记修改时反向链接随当前版本改变。历史仍保留。转移至外部目录时需要同时导出引用的 PDF。
3. 读接口支持版本查询及时间线游标。后台修改与宿主操作使用同一个数据库。界面可按序列号拉取变更后刷新文档。启用工作空间服务后可通过 SSE 订阅相同的时间线。
4. 每次作答和进度事件在同一事务内提交。恢复单篇笔记不回滚独立作答。同步的分数只改变累计统计，设备上不会凭空产生未下载的练习题。
5. 搜索使用可重建的 FTS5 索引，一两个字符的查询走子串匹配。显式 extract 或 ocr 后将文档分段纳入搜索。AI 和全文检索相互独立。

## 部署选择

| 使用方式 | 客户端 | 服务端与凭据 |
| --- | --- | --- |
| 单机 | 默认 Engine 可嵌入 Rust 宿主，无 HTTP 依赖。ai 特性增加模型调用 | 无需注册或监听端口，调用模型时自行配置供应商凭据 |
| 轻量云 | 本地工作库及进度客户端 | 只部署 gewu-progress-server，progress 权限只能访问分数服务 |
| 混合 | 本地运行，可选单篇笔记同步、模型、备份 | 各模块独立授权。网盘使用厂商登录 |
| 远程工作空间 | 可信客户端调用统一 HTTP 命令 | 个人实例使用 workspace 权限，独立设备库管理签发和撤销 |

各模块通过 Cargo features 选择安装。单机用户无需安装个人服务。当前没有图形安装器或公共账号中心。每个个人实例对应一位所有者。启用个人账号时可向对应服务 POST /v1/session 换取设备令牌，密码存为 Argon2id 摘要。工作空间设备具有所有者权限，不能把这个令牌交给模型。撤销影响后续请求，不能删除设备已经下载的数据。服务只监听回环地址，对外部署需要 HTTPS 反向代理或受信任隧道。

| 入口 | 本地端口 | 授权 |
| --- | --- | --- |
| POST /api/chat | 8787 | GEWU_API_TOKEN，只用于现有聊天服务 |
| POST /v2/progress 与 /v2/progress/manifest | 8789 | GEWU_PROGRESS_TOKEN，建议启用独立设备库 |
| POST /v1/run、/v1/query、/v1/note、/v1/collection、/v1/links 和 GET /v1/events | 8790 | GEWU_WORKSPACE_TOKEN，服务端必须配置 GEWU_DEVICES |

## 同步和备份

进度 v2 依据事件 UUID 首位分组，双方比较 16 个 SHA-256 摘要，只传变化组，分页最多 128 条。旧版 v1 仍可使用。不同得分占用同一事件 ID 时拒绝当前批次。不会让模型更改客观得分。

笔记同步记录上次同步版本。非重叠修改自动合并。重叠修改保留两端和共同版本。可请求仲裁任务生成带理由的第三稿，由人类确定最终文本。复判仅适用于原服务、原文档、对应版本和远端文本摘要，后续远端改动仍需比较。不同步删除。不要把活动 WAL 数据库放进通用文件同步目录。

[精确引用](crates/engine/src/links.rs)独立于正文和附件传输。双方必须有同本、同文和同一原件。只有当前笔记仍保留原摘录及标记时才交换选区。文件校验结果只在单次数据库事务内复用。

[附件和问答](crates/engine/src/collection.rs)按笔记本与类型分别同步。双端交换记录清单，仅补齐缺少的内容。同一原始 ID 出现不同内容时双方保留两个版本。接收端校验完整内容后才发布。归档、移动与删除不会随之传播。

单文件备份使用 SQLite 一致性副本，移除搜索缓存并暂停队列任务。Zstandard 压缩，Argon2id 派生密钥，XChaCha20-Poly1305 认证加密。恢复使用新路径，校验数据库并重建索引。活跃库和临时文件依靠本机权限和磁盘加密保护。

## Agent 的边界

默认审核每项修改。适当放行可自动创建笔记和练习。完全自主只执行允许的文档动作，跨本自动移动需要两端授权。真实的同步冲突仍须复判。Agent 提案不能更改权限。模型任务须显式授权，选中的笔记全文会外发，仲裁还包含冲突各版。任务提交前再次验证来源和领取凭据，晚到结果不能覆盖新版本。环境变量与设备凭据不作为上下文。

## 后续验收

首轮产品目标依然是 Windows 和 Web 的[离线阅读与写作](docs/ROADMAP.md)。Windows 使用 Longbridge Native Shell、TS/TSX 和 Rust。下一步在客户端验收 PDF 和 Markdown 分屏、引用回跳、Office 阅读、资料库导入及 Studio 交互。

运行 `sh scripts/check-backend.sh` 验证默认及全功能测试、独立组件、离线依赖、两页 PDF、两个工作空间的同步复判、账号改密、设备撤销和模拟网盘。外部模型和网盘实测、Windows 安装包大小、首屏及内存峰值需单独记录。测试未测量的指标不作为性能承诺。
