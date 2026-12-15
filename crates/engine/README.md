# 格物工作空间 Engine

在仓库根目录执行 `cargo install --locked --path apps/cli` 安装本地命令。宿主可以直接调用 [Engine](src/lib.rs)。默认不连接模型、不监听端口，也不带云盘客户端。按需在安装命令后添加 `--features ai,sync,server,backup` 中需要的项。各项可以独立构建。

目录监听、批注、Office、上下文、Studio、增量备份与 MCP 的使用方式见 [P0–P5 手册](../../docs/BACKEND-P0-P5.md)。

## 建立一个离线工作空间

以下命令在同一个空目录依次执行。示例 UUID 用于重复演示，实际每次新操作都应分配独立 UUID。请求超时后使用原 ID 和原参数重试。

```sh
gewu-engine local.sqlite run <<'JSON'
{"request":"10000000-0000-4000-a000-000000000001","command":{"op":"apply","change":{"op":"create","id":"20000000-0000-4000-a000-000000000001","book":"20000000-0000-4000-a000-000000000001","title":"高等数学","content":{"kind":"book"}}}}
JSON
gewu-engine local.sqlite run <<'JSON'
{"request":"10000000-0000-4000-a000-000000000002","command":{"op":"apply","change":{"op":"create","id":"30000000-0000-4000-a000-000000000001","book":"20000000-0000-4000-a000-000000000001","title":"第一课","content":{"kind":"note","text":"# 导数\n研究瞬时变化率。"}}}}
JSON
echo '{"op":"search","text":"变化率"}' | gewu-engine local.sqlite query
echo '{"op":"timeline","after":0}' | gewu-engine local.sqlite query
gewu-engine local.sqlite export 30000000-0000-4000-a000-000000000001 第一课.md
```

## 写入、读取和回滚

- `run` 从标准输入读取 [Request 和 Command](src/lib.rs)。`apply.change` 可选 create、edit、rename、move、archive、restore、cite。除创建外提供 id 和当前 rev，过期会拒绝。恢复操作指定历史 version 并生成新版本，保留之后的作答。归档是可逆的。数据库用 SQLite WAL，同一事务提交文档、索引和事件。操作时间线按 seq 轮询，每页 100 项。
- `query` 使用 [Query](src/read.rs)。get 支持历史版本，search 可按 book、archived、after 筛选。FTS5 三元组索引搜索正文、标题和练习，短词使用子串查询。reindex 从当前文档重建索引。附件通过 extract 或 ocr 后支持正文检索。
- `import REQUEST ID BOOK TITLE PATH` 读取原件。标题以 .md 结尾时导入 UTF-8 Markdown，其他资料以 SHA-256 去重保存原字节。export 只新建文件。工作库内部保存 Markdown 文本，导入和导出与外部目录分离，不会自动改写已有 Obsidian 文件。
- cite 使用同本的 PDF 资料 ID 和 [PdfSelection](../citation/src/lib.rs)。正文保留引用标记和相对链接，导出 PDF 时使用源 UUID 加 .pdf。links 返回正向和反向引用，resolve 按 link 复核原件后返回矩形。渲染器负责从同一快照提取真实选区。
- quiz 保存选项、从零计的答案、解析及来源笔记版本。answer 指定 quiz 和 choice，作答事务同时写入进度；progress 可选 book，返回本地累计成绩和最近一次答错的题。跨设备轻量同步只传分数事件，错题详情保留在作答端。

## 分开部署

`gewu-progress` 以 server 特性构建后提供设备管理。每个实例对应一个个人工作空间，设备库与工作库必须独立。以下示例仅在可信终端执行，令牌由调用者保管。跨机使用 TLS 反向代理或 SSH 隧道。

```sh
export GEWU_DEVICES="$PWD/devices.sqlite"
export GEWU_WORKSPACE_TOKEN="$(gewu-progress "$GEWU_DEVICES" issue laptop workspace)"
gewu-engine remote.sqlite serve
```

服务监听 127.0.0.1:8790。POST /v1/run 和 /v1/query 使用与命令行相同的 JSON，Authorization 使用 Bearer 设备令牌。请求体上限 2 MiB。工作空间令牌代表库所有者，不能交给模型或不受信任的插件。HTTP 入口不开放本地路径、云盘命令和模型任务。用 `gewu-progress devices.sqlite revoke laptop` 撤销该设备的全部权限。单独的 progress 权限只用于[轻量进度服务](../progress/README.md)。

双方预先创建相同 UUID 的笔记本。启用 sync 后运行 `gewu-engine local.sqlite sync-note NOTE_UUID https://your-host.example` 双向同步指定笔记。第一次在缺失端创建笔记，已存在的两份正文不一致又没有共同版本时停止。后续只同步该篇正文，不自动复制附件、标题变更、删除或其他笔记。保留本地历史，三方合并重叠时返回 pending。重复同步同一冲突复用提案。服务器变化后重新比较。

## Agent 和人类复判

- 通过 policy 为每本设置 manual（默认逐项审核）、assisted（自动新增笔记或练习）或 autonomous（允许范围内自动执行）。propose 只接收限定的文档动作和理由。跨本自动移动要求两边都授权。Agent 无法通过提案修改策略、审批自己的结果或指定本地路径。
- 通过 proposals 查询指定 book 的提案。review 指定 proposal 和布尔值 approve。接受原始冲突代表采用传入全文。resolve 指定 proposal 和用户编辑过的完整 text。过期提案不能覆盖新版本。重叠的同步修改和 AI 仲裁稿总要用户复判。
- 开启 ai 并配置 [模型密钥](../provider/README.md)。下例仅展示输入。运行 ai 或 work 会发起付费模型请求。明确授权后发送所选笔记全文及 prompt。study 还包含累计得分和总分，arbitrate 另含共同版本和另一端修改。

```json
{"request":"40000000-0000-4000-a000-000000000001","provider":"openai","model":"替换为可用模型","source":"30000000-0000-4000-a000-000000000001","revision":1,"task":{"role":"study"},"prompt":"针对这节课生成一道选择题","allow_cloud":true}
```

ai 立即运行，enqueue 仅入队，work 领取一项，work JOB_UUID 仅领取指定任务，jobs 查看状态。tutor 保存问答，study 生成练习，organize 提议标题，arbitrate 需要额外的 proposal。模型不能返回任意系统命令。过期的任务领取凭据无法提交。运行中的有效租约禁止重置。中断后用 recover-jobs 标记过期任务，确认需要重新调用供应商时再用 reset JOB_UUID 排队。重复请求可能产生模型费用。练习格式校验不保证知识正确，须核对原文。

## 备份

启用 backup 后设置 GEWU_BACKUP_PASSWORD 为独立高强度口令。使用 `gewu-engine local.sqlite backup snapshot.gewu` 创建加密快照，`gewu-engine copy.sqlite restore snapshot.gewu` 仅恢复到不存在的新路径。用 push-verified 上传并回下载验证时，只有密文摘要一致且恢复成功才会返回 verified=true。详见[网盘及恢复说明](../../docs/CLOUD-STORAGE.md)。本地数据库、WAL 和临时快照为明文，应使用受保护的系统用户目录。口令遗失无法恢复。

## 可选登录、学习建议和定时备份

工作空间服务支持[个人账号登录](../progress/README.md)，不配置账号时仍可在主机单独签发设备令牌。令牌持续有效至撤销或轮换。进度服务令牌不能用于工作空间服务。

向 query 发送 `{"op":"plan"}` 查看本地前 100 条学习建议，指定 book 可限制到一本。按来源已变化、错题、待练习、已答对的顺序展示。每条都带来源笔记、版本号及最近一次作答结果。建议不修改原计划，不推断长期掌握度。已归档题目和已归档笔记本不会进入建议。

启用 backup 后可用 `gewu-engine local.sqlite backup-every EXISTING_DIRECTORY 3600` 定时创建本地完整快照，每次在临时目录恢复并校验一次。首次立即执行，最小间隔 60 秒。前台运行，出错退出，不自动清理旧文件。请关注磁盘空间。不会自动上传网盘。

## 按笔记本同步附件和问答

客户端需要 sync 特性，服务端需要 server 特性。沿用 GEWU_WORKSPACE_TOKEN，双方先建相同 UUID 的笔记本。每条命令只处理所选笔记本下指定类型的**全部未归档记录**。首次操作前请检查其中是否包含不希望传输的资料。

```sh
gewu-engine local.sqlite sync-collection BOOK_UUID files https://your-host.example
gewu-engine local.sqlite sync-collection BOOK_UUID chats https://your-host.example
```

- files 交换原件字节，chats 交换成对的提问与答复。两者互相独立，均不自动同步笔记正文、测验、精确引用、历史版本、任务或配置。
- 服务端 POST /v1/collection 以每页 100 条交换清单，文件按 512 KiB 分块。接收方在连接临时表中暂存数据，收到完整记录并验证 SHA-256 后，才把记录和时间线事件一起提交。单条上限和每连接临时总容量均为 256 MiB。最终校验要在内存中拼合单条记录。进程中断后重试会重新传输未完成记录。
- 同一原始 ID 存在不同内容时，本机保留原件并另存对端版本。在后续传输中按原始 ID 和摘要去重。双方独立新增的同名资料都保留。不会同步重命名、归档、移动或删除。若对端已归档或移走同一标识的原件，操作会中止，已提交的其他记录保留。

## 连续教学和出题

把模型任务的 task 改为 `{"role":"lesson"}` 即可选择两步流程，**最多触发两次模型调用**。除原始笔记、提示和分数外，第一步还发送待复习题数；第二步使用讲解作为补充材料，要求对照原笔记出题。第一步的问答和后续任务 ID 在同一事务保存。

ai 会尝试继续执行出题。使用 enqueue 时每次 work 只运行一步。若进程在两步间重启，可用 jobs 检查 follow_up 对应任务，随后使用 work 继续。若任务已失败，先核对原因再决定是否 reset。第二步仍按笔记本权限生成提案，失败不会撤销已保存的讲解。模型不能自行无限追加任务。

## 跨设备精确引用

需要 sync 客户端和 server 服务端。双方先同步同一篇笔记，并确保同一笔记本中保存了相同 UUID、相同内容的 PDF。没有对应文件时可选用上面的 files 同步，注意 files 会发送该笔记本的全部未归档附件。

```sh
gewu-engine local.sqlite sync-links NOTE_UUID https://your-host.example
```

此命令只交换这篇笔记仍在使用的引用记录，包含原文、页码、矩形、文件标识与摘要。不会直接发送 PDF、其他笔记或已经删除的引用。双方先核对笔记本和正文摘要，再校验摘录、标记与 PDF 原件。原文被编辑、原件缺失、同一编号内容不一致或整批请求超过 2 MiB 时会停止，不能猜测位置。可先恢复正确版本再重试。单端同一批导入在一个事务内提交。若网络中断导致仅一侧成功，重试会跳过已有的相同记录。

用 query 的 links 查看正反向关联，再用 resolve 查询精确选区。撤回标记后旧链接无法直接跳转，恢复含标记的历史版本后可再次定位。PDF 页号从 0 开始，坐标转换仍由阅读器负责。

## 版本与笔记双链

在上面的离线示例目录中执行以下查询。

```sh
echo '{"op":"history","id":"30000000-0000-4000-a000-000000000001"}' | gewu-engine local.sqlite query
echo '{"op":"references","id":"30000000-0000-4000-a000-000000000001"}' | gewu-engine local.sqlite query
```

- history 按版本倒序列出最多 100 条元数据。下一页把末项 rev 作为 before 传入。用 get 的 version 读取正文。缺少对应事件时 actor 和 created 为空。
- 在同一本的另一篇笔记写入 `[[第一课#导数|例题]]` 后，第一课的 references 会包含反向引用。offset 是链接起点的 UTF-8 字节偏移。heading 保留标题文本，定位标题由编辑器完成。代码块和行内代码不参与解析。
- 解析只在同本、未归档的 Markdown 中匹配标题，忽略大小写和末尾 .md。唯一命中为 resolved，找不到为 missing，重名为 ambiguous。后两类只在来源端显示，target 为空。改名和移动不会改写原文。尚未支持完整 Obsidian 目录、插件或嵌入语法。
- 旧工作库首次打开时在事务内补建双链索引，SQLite user_version 从 0 或 1 升到 2。遇到更高版本会停止打开。升级前建议备份并关闭旧程序，避免新旧版本同时写入。运行 `gewu-engine local.sqlite reindex` 可重建全文与笔记双链索引。

## 订阅工作空间变化

开启 server 后，使用带 workspace 令牌的 GET /v1/events 接收 SSE。支持 Authorization 请求头的流式客户端可按以下方式连接。

```sh
curl -N -H "Authorization: Bearer $GEWU_WORKSPACE_TOKEN" -H "Last-Event-ID: 0" http://127.0.0.1:8790/v1/events
```

每条 data 是一个 timeline 事件，id 等于 seq。消费成功后保存 seq，重连时传入 Last-Event-ID，省略时从头开始。服务按每批 100 条读取已提交事件，空闲时每 500 毫秒检查一次，每批重新验证令牌，最多同时订阅 32 条连接。客户端按 seq 去重并按需重新查询文档。仅覆盖进入工作空间时间线的变更，独立分数同步及任务领取状态仍须单独查询。

## 取消模型任务

开启 ai 后使用 `gewu-engine local.sqlite cancel JOB_UUID`。排队中、运行中或失败的任务可取消。已取消任务不能 reset，运行中的旧结果无法提交，已经发出的云端请求仍可能计费。已完成的讲解和后续出题任务各有 ID，要停止后续出题请取消 follow_up 对应的任务。
