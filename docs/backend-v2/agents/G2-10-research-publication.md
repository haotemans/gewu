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
Workbench 未开放专用预览和发布入口；个人服务的两个通用端点也拒绝它们。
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
