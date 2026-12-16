# A06 · 本机工作台模型外发确认（第二轮）

基线：`113f680f95106fcf900df771df759d866d60d745`。本项覆盖启用 `ai` 的本机工作台普通问答和出题；不是所有网关功能的完工声明。不新增依赖或数据库表。

## 使用和边界

1. 设置 `GEWU_MODEL` 与 `GEWU_PROVIDER=openai` 或 `deepseek`。启动后在笔记本勾选资料（至少一篇笔记），输入问题，或在 Studio 选择出题。看清供应商、网址、模型、原文和实际涉及的练习进度后再点确认。预览不读取密钥或调用模型。
2. 同一宿主会话先 `POST /ui/preview`，参数为 `{book,context,prompt,topic?}`，返回 `{request,expires,provider,model,endpoint,payload}`。确认只允许 `POST /ui/ask` 携带 `{request,allow_cloud:true}`；两者都要求既有工作台会话头。旧前端提交的完整请求会被拒绝，需同时更新工作台。应用保留最近 16 项未确认请求，确认时原子取出；超时（5 分钟）、宿主重启或请求重放均需重新预览。失败不自动重试。
3. 引擎在实际发送前校验任务 UUID、来源/版本、上下文、供应商、目标、到期时间和供应商真实 JSON 请求体（含系统提示、用户问题、模型及出题进度）的 SHA-256。摘要是防意外变更的完整性检查，不是身份鉴别。用户批准的任务仍会按已有机制入本地任务库，普通预览只保存在本机会话内存。
4. 已有 CLI 明示 `allow_cloud` 的任务继续兼容，不等于工作台的单次授权。CLI 多角色审阅在每个实际发送前重验来源、证据和租约；已开始的网络请求不能撤回。跨本请求在工作台仍默认拒绝。当前模型费用未知，未启用金额预算、跨供应商降级、自定义端点、全套分层记忆或多资料联合出题。未验收真实供应商、付费请求或 Windows 实机。

## 本地验收

- `cargo test --locked --all-features -p gewu-engine -p gewu-workbench -p gewu-chat`：本分支 Linux 35 项通过，零失败/忽略。新增 `ai::outbound` 3 项使用模拟发送回调，覆盖目标、模型、请求、提示、到期和摘要改变时零调用，练习进度变化拒发，首个角色执行后资料变化不再外发。供应商契约测试走本地模拟服务。
- `cargo clippy --locked --all-targets --all-features -p gewu-engine -p gewu-chat -p gewu-workbench -- -D warnings`：通过。
- `cargo build --locked -p gewu-workbench --features ai` 后执行 `python3 -B scripts/test_workbench_outbound.py target/debug/gewu-workbench`（自定义 target 路径时替换二进制位置，串行独占 8792 端口）：通过。真实 Linux 宿主、临时库、无密钥，检验跨本、节选扩张、确认替换、旧版本与重启失效，未产生任务。
- `cd clients/workbench && nsh build && tsc && nsh test`：NSH 0.9.0 无头测试 12 项通过。新增出题预览测试验证更换选择不会发送，再次预览确认只传原请求号和授权标记。网络使用模拟响应。
