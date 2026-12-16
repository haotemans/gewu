# 格物后端 P0–P5 开发与验收

本页描述开发分支中的 Rust 库、命令行与可选服务。Windows 和本机 Web 已有[工作台预览版](WORKBENCH.md)。命令从仓库根目录构建。默认构建不联网运行，首次获取编译依赖需要 Cargo 缓存或网络连接。

```sh
cargo build --locked
cargo build --locked -p gewu-cli --all-features
```

上面两行分别构建离线版和全功能版，同名程序以后一次构建为准。用 [Engine 手册](../crates/engine/README.md) 建立示例库。下文的 DB、BOOK、ID、REV 分别替换为数据库路径、笔记本 UUID、文档 UUID、当前整数版本号。命令体通过 `gewu-engine DB run` 读取，外层必须包装为 `{"request":"新 UUID","command":{...}}`。查询通过 `gewu-engine DB query` 读取单个 JSON 对象。重试同一写入沿用原 request。工作空间服务的 POST /v1/run、/v1/query 使用相同格式。文件系统、程序启动、模型和外部网络操作仅开放给本地宿主。

## P0 · 文档和工作区

- `gewu-engine DB import REQUEST ID BOOK TITLE PATH` 导入原件，`export ID PATH` 拒绝覆盖已有目标。附件按 128 KiB 缓冲区读写并验证 SHA-256。Markdown 仍需以 UTF-8 整篇读取。SQLite 单个 BLOB 的大小上限仍适用。
- `vault BOOK DIRECTORY` 递归扫描 Markdown，`watch BOOK DIRECTORY` 按 autosave_ms 轮询。首次使用建议先对目录做独立备份。跳过隐藏路径和符号链接。相对路径与笔记本确定文档 ID，子目录名会保留在标题中。单边编辑会同步，导出前保留同目录隐藏副本 .gewu-original-*，请把它当作明文个人数据保护。两端都修改时报告 conflict，人工合并后让双方正文一致可恢复跟踪。不会传播文件删除、自动重命名或为库中新建的笔记推测文件路径。Obsidian 插件与完整目录语义尚未覆盖。
- `configure` 以整组替换设置，book 为空表示工作空间默认值，指定 book 的配置优先。查询 `{"op":"settings","book":"BOOK"}` 读取有效值。密钥继续使用供应商凭据接口或环境变量，不写入 settings。
- 版本 0 或 1 的数据库首次打开会升级到 SQLite user_version 2。关闭旧进程并备份后再升级。更高版本会被拒绝。
- 运行 `python3 scripts/benchmark.py target/debug/gewu-engine 1000` 创建一次性工作区，输出首次启动、导入、20 次查询的中位数和 P95、主库字节数。查询包含进程启动开销。请分别记录构建类型、机器与数据量。

```json
{"op":"configure","book":null,"config":{"context_chars":12000,"daily_reviews":20,"autosave_ms":1500}}
```

## P1 · 阅读、文献与检索

导入原件后执行 `gewu-engine DB extract ID`。解析在数据库写事务外进行，发布时复核版本。PDF 依赖 Poppler 的 pdfinfo 和 pdftotext。对扫描 PDF 或 PNG/JPEG/TIFF 执行 `ocr ID chi_sim+eng`，需安装 Tesseract 对应语言包，PDF 还需 pdftoppm。扫描 PDF 只在空文本页启用 OCR。安装工具应来自可信来源。解析器处理外部文档时请使用受限环境。

| 格式 | 返回内容 |
| --- | --- |
| PDF | 分页文字，第一页附 pdfinfo 信息。精确矩形引用继续使用 cite / resolve |
| DOCX、PPTX、XLSX | 段落、按文件编号的幻灯片、工作表单元格坐标及缓存值。不会运行宏、计算公式或加载外链 |
| BibTeX | 每条文献的 key、标题、作者、年份、规范化 DOI 及可导出的 BibTeX 文本 |
| TXT、CSV、TeX | UTF-8 源文 |

`parts` 按从 0 开始的 part 返回，每页最多 25 段。`literature` 按字段匹配，每页最多 50 条。`search` 同时检索标题、正文和已提取分段。`reindex` 重建搜索和双链索引。要更新提取的文本请重新 extract，这会清除该文档的旧向量。图谱边包括同本唯一可解析的 Markdown 双链及仍保留引用标记的 PDF 关系。Office 当前提供正文读取，复杂布局、图表和二进制旧格式尚未覆盖。

```json
{"op":"parts","id":"ID","offset":0}
{"op":"literature","book":"BOOK","text":"10.1234/","offset":0}
{"op":"graph","book":"BOOK"}
{"op":"annotations","id":"ID"}
```

写入 `{"op":"annotate","id":"ID","rev":1,"part":0,"quote":"原文片段","comment":"待核对"}` 时检查当前版本和原文。版本变化后批注会标记 stale。精确页内位置仍用 PDF 选区接口。

可选 scholar 组件显式访问外部服务。Crossref 接收用户给出的 DOI 或检索词。OpenAI Embeddings 接收用户选定的单段全文或检索词，需要 OPENAI_API_KEY，可能产生费用。仅安装组件不会发起请求。

```sh
gewu-engine DB crossref '10.1038/nature14539'
gewu-engine DB vectorize BOOK ID REV 0 text-embedding-3-small
gewu-engine DB similar BOOK text-embedding-3-small '瞬时变化率'
```

自备向量可通过写入 `embed` 和查询 `rank` 离线使用。两者需指定 model 和非零数字数组 vector。embed 另需 item，格式为下文 sources 的单个元素，不能指定 quote。rank 另需 text 和可选 book。只比较当前版本、同模型同维度的已向量化分段，以余弦相似度和文字命中加分排序，最多返回 50 条。普通 search 不依赖向量。

## P2 · 记忆、对话和多智能体

写入 `{"op":"remember","book":"BOOK","name":"偏好","body":"先给反例"}`。body 为 null 删除当前记忆，历史备份和已产生的回答不受影响。新客户端建议先用 `memories` 列名称、`memory` 查看单条，再用 `forget_memory` 按版本删除，避免误删他人刚修改的内容（[示例与边界](backend-v2/agents/G1-13-memory.md)）。使用下列查询预览即将发送的上下文。parent 是上一条 dialogue 回答的 UUID，首次对话传 null。global 默认为 false，启用后仍需逐项指定跨本资料。

```json
{"op":"context","book":"BOOK","context":{"sources":[{"id":"ID","rev":1,"part":0,"quote":"可选的原文摘录"}],"memories":["偏好"],"parent":null,"global":false}}
```

将相同 context 和返回的 digest 放入任务。以下结构直接交给本机 `ai` 或 `enqueue`，无需 run 外层。提交前确认 evidence、提示词、供应商和费用。source 必须是当前笔记本中的有效 Markdown 笔记。dialogue 使用显式选择的资料，其他旧任务仍按 [模型外发说明](../crates/engine/README.md) 发送笔记。

```json
{"request":"新 UUID","source":"笔记 UUID","revision":1,"provider":"openai","model":"所选模型","prompt":"比较两种定义","allow_cloud":true,"task":{"role":"dialogue","context":{"sources":[],"memories":[],"parent":null,"global":false},"digest":"本次预览的摘要","review":true}}
```

- 证据超预算会拒绝，旧对话按完整轮次从近到远选择，最多 32 轮。使用字符预算，非供应商计费 Token 数。提交时重新核对摘要和版本。`{"op":"thread","id":"对话 UUID"}` 查看本轮和子分支。
- review 关闭时一次调用，开启时最多四次。规划器选择最多四个工具调用，范围限于本次证据内的 find 与有界多项式 plot。研究和教学并行，复核角色检查证据与草稿。模型输出仍需人类核查。失败后显式 reset 会重新执行整项任务，可能再次计费。
- 只授权单篇笔记的 lesson 继续使用可恢复的讲解、出题两步流程。工作空间写入受权限策略约束，外部模型无法直接运行 shell。

## P3 · Studio 与自适应学习

```json
{"op":"create_activity","activity":{"source":"ID","rev":1,"topic":"质数","requires":null,"prompt":"选出质数","explanation":"2 和 3 均只有两个正因数","exercise":{"kind":"multiple","choices":["2","3","4"],"answers":[0,1]}}}
```

- 活动 ID 为本次 request。查询 `{"op":"activity","id":"活动 UUID"}` 不包含标准答案。提交 `{"op":"submit","activity":"活动 UUID","reply":[0,1]}` 获得解答与进度。多选题从 0 编号。
- exercise 还可使用 `{"kind":"fill","accepted":["4"]}`，reply 为字符串；`{"kind":"flashcard","back":"答案"}`，查询增加 reveal=true 翻面，reply 为自评布尔值；`{"kind":"polynomial","coefficients":[0,0,1],"x":3,"tolerance":0.01}`，reply 为数字。用 `{"op":"plot","coefficients":[0,0,1],"min":-3,"max":3,"steps":60}` 生成曲线采样点。系数从常数项起升序排列。
- 查询 schedule、mastery、progress 均可指定 book 或省略。知识点连续答对两次解锁下游题目。答错后 10 分钟复习，成功间隔依次为 1、3、7、14、30 天。来源改变时提示核对。每天显示数量受 daily_reviews 配置限制。旧版单选题按来源 UUID 记录掌握情况。
- 在模型任务中使用 `{"role":"practice","topic":"质数","requires":null}`，模型接收选定笔记和对应知识点记录。手动权限下通过 `{"op":"drafts","book":"BOOK"}` 查看，写入 `{"op":"review_activity","draft":"草稿 UUID","approve":true}` 发布。其他两档权限允许自动发布通过结构校验的练习。正确性仍需验证。

## P4 · 同步、备份和组件

延续独立进度服务与按笔记本同步，另提供离线整库快照交换。先设置独立强口令 GEWU_BACKUP_PASSWORD，在可信设备间传递整个备份目录，包含 repository.v1、分块和清单。不要同步正在运行的 SQLite 文件。

```sh
gewu-engine DB incremental DIRECTORY
gewu-engine NEW_DB restore-incremental DIRECTORY/HASH.manifest
gewu-engine OTHER_DB merge-snapshot DIRECTORY/HASH.manifest
```

- incremental 为 1 MiB 数据块生成仓库内稳定标识，经 Zstandard 和 XChaCha20-Poly1305 处理，先验证分块再发布加密清单。第二次保存复用未变块，仍需遍历并验证全库。为一致性副本预留临时磁盘空间。目录中能观察到块的复用和大小，密钥遗失无法恢复。不要单独删除块，多个版本可能共用同一块。
- restore-incremental 仅写入新路径，恢复整个快照。未完成的模型任务转为失败，路径绑定基线清空。旧版单文件 backup/restore 保留 512 MiB 上限。官方 CLI 仍使用旧单文件格式，真实账号上传下载需另行验收。
- merge-snapshot 在接收设备上原子合入可信快照中的笔记本、文档版本、原件、批注、引用、练习、回答、分数、掌握记录、记忆、对话、索引内容和设置。按相反方向重复即可交换新增数据。它不复制设备账号、策略、审批队列、待执行任务与同步基线。记忆与设置按每个键的变更记录判断先后，单边删除的记忆会传播，较旧快照不能将其恢复。其他表的物理删除不会传播。
- 若同一修订内容不同，或双方独立修改同一键的设置和记忆并产生不同值，返回 conflict 并回滚整批。保留两份库，可恢复到第三个目录核对。现有 sync-note 支持单篇 Markdown 的共同版本合并、AI 建议和人工复判。快照模式不自动重写分叉历史。独立进度同步仍只交换得分。
- 新增的本地组件管理器需要 Rust、Python 3.9+ 和本仓库源码。在专用新目录安装。升级时未指定 --with 会沿用当前选项，指定时整体替换。程序会拒绝替换含未知文件或校验不符的目录。先关闭运行中的程序，库和个人资料放在安装目录之外。

```sh
python3 scripts/components.py install --prefix ./gewu-bin
python3 scripts/components.py upgrade --prefix ./gewu-bin --with ai backup server sync mcp media scholar
python3 scripts/components.py list --prefix ./gewu-bin
python3 scripts/components.py uninstall --prefix ./gewu-bin
```

可选 progress、progress-sync、progress-server、chat-server、citation 分别安装独立工具。server 同时带上管理设备所需的进度命令。外部系统依赖由用户按需安装，组件管理器不接管网盘登录或系统包管理器。

## P5 · 外部智能体与媒体

- `gewu-engine DB mcp BOOK` 启动标准输入输出 MCP 服务，使用换行分隔的 JSON-RPC 2.0 和 2025-06-18 协议。将可执行程序配置为 MCP 客户端的 command，参数按数据库绝对路径、mcp、笔记本 UUID 的顺序填写。当前工具为 search、read_note、schedule。仅给可信客户端授权，笔记正文与题目进度可能被客户端再发送给其模型。连接不接受命令执行、其他笔记本读取或凭据查询。
- `gewu-engine DB media ID cmn lesson.wav` 在本机通过 eSpeak NG 朗读笔记标题和前 12 个非空内容行，每行最多 180 字。用 .mp4 扩展名通过 FFmpeg 生成对应的标题与动态音频波形视频。需要安装对应语言和字体，FFmpeg 需支持 drawtext、showwaves、H.264、AAC。输出目标必须不存在。这是离线摘读，不自动概括全文或生成影视场景。

## 验收方式

```sh
sh scripts/check-backend.sh
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
python3 scripts/test_formats.py target/debug/gewu-engine
python3 scripts/test_large.py target/debug/gewu-engine
```

[产品集成测试](../scripts/test_product.py)使用临时目录。媒体检查需要 espeak-ng、ffmpeg 和 ffprobe。独立格式测试另用 python-docx、openpyxl、python-pptx 生成样本，OCR 需要英语语言包。大附件检查需要 Python 3.11 和约 4 GiB 临时磁盘。模型调用、网盘账号和网络检索均非自动验收的前提。测试采用固定模型响应和本地 CLI 样例，不产生真实模型费用或上传用户数据。
