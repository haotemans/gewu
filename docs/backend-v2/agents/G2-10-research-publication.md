# G2-AR01 · 人工批准后发布研究笔记

基线 `b2b9a35`（与远端 `87b42af` 同树）。复用四角色审阅、检查点、对话及证据摘要；
不增加数据库表、模型调用或额外权限。

1. 用现有显式授权流程生成 `Dialogue{review:true}`，选择当前笔记本的 1–16 处原文；
   不启用跨本、历史对话或长期记忆。预览要求任务与审阅者步骤均完成，聊天仍是
   任务落库时的原始版本。运行时完成后会清除中间回复，不额外储存第二份审阅原文。
2. 运行 `gewu-engine DB query`，输入：
   `{"op":"research_note_preview","book":"笔记本UUID","chat":"已完成的审阅对话UUID","title":"研究笔记"}`。
   输出 `note.markdown`（即将保存的完整文字）、`note.sources`（所用原文、修订和片段）、
   `note.evidence_digest` 和 `digest`。文末附所用证据位置，不保证模型结论有证据支持。
3. **用户核对标题、正文和资料后**，才运行 `gewu-engine DB run`，输入：
   `{"request":"新请求UUID","command":{"op":"publish_research_note","book":"同一笔记本UUID","chat":"同一对话UUID","title":"预览时标题","approval_digest":"预览返回的digest"}}`。
   此命令不再次联网，普通 Notebook 自动放行策略不能代替这一步。

发布事务内重查资料版本、归属、引用原文和摘要，原子写入笔记与批准收据。
相同请求 ID（及相同负载）重试返回原收据，不再次写入；同 ID 换负载或新 ID 再发布同一对话均拒绝。
已发布内容仍可普通编辑或归档，修改不更改原发布收据。收据持久化记录审阅会话、
证据摘要与来源版本位置；不把证据引文复制到事件流。

摘要绑定预览，**不是**鉴权令牌，也不证明屏幕前的人已阅读；可信本机 CLI 或
控制它的宿主必须在提交前征求明确批准。MCP 和自动 Agent 未增加发布入口，
Workbench 的通用读写接口和个人服务通用端点均拒绝这两个命令。
原生工作台只能通过下述专门流程提交。
有效 workspace token 收到 HTTP 403，无权或未认证凭据收到 HTTP 401。
限制的是专用发布流程，不会撤回已有笔记和资料读写权限。出版前的任务检查点留在
本机，不保证从同步/快照重建未发布任务。引用列表不是交互式证据矩阵或事实核查。

## Linux 离线验证

```sh
cargo build --locked --offline -p gewu-cli
python3 -B scripts/test_research_publication.py target/debug/gewu-engine
cargo test --locked --offline -p gewu-engine --features ai review_dag_hands_off
```

CLI 测试使用真实进程、数据库、文档导入和摘录，合成已完成的模型任务原始收据，
测试跨本和未完成任务拒绝、批准摘要、原文变更拒绝、跨进程重启/重放及并发去重。
Rust 测试注入模拟发送器跑真实四角色 DAG，重启后预览并明确批准；无真实付费调用。
尚未验证真实模型表现、工作台操作或证据矩阵；G2-AR01 保持部分完成。

可选服务与 Workbench 路由复测（使用隔离工作区和真实签发的测试设备令牌）：

```sh
cargo build --locked --offline -p gewu-cli --features server \
  -p gewu-progress --features gewu-progress/server -p gewu-workbench
python3 -B scripts/test_research_publication.py target/debug/gewu-engine \
  target/debug/gewu-progress target/debug/gewu-workbench
```

测试需要空闲的本机 8790/8792 端口。验证同一有效预览及确认请求不能通过 HTTP
触发、普通读取写入继续成功，且边界拒绝后仍可由本机 CLI 原样批准。

## 原生工作台：审阅稿 → 确认保存

使用桌面启动模式 `--desktop` 后，进入活动笔记本，点击「审阅稿」。每页检查同本
最近的 32 个任务位置，按创建时间倒序、UUID 正序继续；已发布或不符合条件的条目
不会显示。如果本页没有可保存项但还有下一页，仍可点「更多审阅稿」查看旧稿。
游标只在同本使用；每页是独立快照，最新内容可回到第一页查看。
点开一条先看纯文本 Markdown 和逐条证据
（标题、版本、片段、原文），再点「确认保存」。保存不切换当前阅读；可再点
「打开已保存笔记」，按本次回执的 UUID、笔记本和版本进入编辑器。同名笔记不会被误开，
笔记缺失、移动、归档、改版或宿主重启时不会自动重试或静默换文档；可回资料列表查看。
打开沿用未保存草稿／输入法编辑保护，保留仍在当前笔记本打开的 PDF 上下文。
取消预览会作废确认，保存冲突后应检查笔记本并重新预览。当前工作台不能启动新的
四角色科研审阅，可选择已有的本机审阅。引文列表仍不是逐段跳转入口。

- `--web`、与 `--desktop` 同用、以及默认宿主均不开放专用路由。专用回环路由要求
  当前宿主会话以及预期的 `Host` 和 `X-Gewu-Client` 值，并拒绝含 `Origin`、
  `Sec-Fetch-*` 或 `X-Forwarded-For` 的请求。这不是通用的代理识别。
- 宿主只为合格预览保留最多 16 个待确认请求；五分钟失效，取消与提交会移除，
  重启立即失效。第二次点击只回传单次随机令牌和确认标志；不能换标题、正文或摘要。
  即使同一稿有多个预览，Engine 事务仍只允许创建一次。响应标记为不可缓存。
- 输入、预览、确认均在本机，不加载预览中的 Markdown 图片、HTML 或链接。
  宿主限制不等同于 OS 身份边界；同一用户控制的本机程序可以模拟界面点击或自行运行 CLI。
  不应转发回环端口。

`nsh build && tsc && nsh test` 验证选择、完整纯文本预览、明确的第二次点击、
取消后更换令牌、失败不显示成功、Web 不显示入口，以及回执同名隔离、丢失与改版拒绝。
Linux HTTP 回归通过实际打包宿主
的 `--desktop`、`--web` 与组合参数，用无窗口测试子进程代替 Windows `GEWU.exe`，
验证会话、浏览器头、换参、取消、重启、源文改动和多请求/多令牌并发。
真实 Windows 窗口、NSH 原生网络请求头和完整科研证据矩阵仍待验收；无模型费用。
