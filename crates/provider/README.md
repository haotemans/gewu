# 格物云端聊天 API

默认构建 Rust 库 `gewu-chat`，可选构建独立服务 `gewu-server`。支持 [Gemini](https://github.com/google-gemini/cookbook/blob/main/quickstarts/Get_started_OpenAI_Compatibility.ipynb)、[DeepSeek](https://api-docs.deepseek.com/)、[OpenAI](https://platform.openai.com/docs/api-reference/chat/create) 和[商汤日日新](https://platform.sensenova.cn/console)中国区 Token Plan 的 Chat Completions 文本流。无需本地模型。服务不读取笔记本、不保存聊天记录，也不会自动切换供应商。

## 进程内调用（默认）

在仓库根目录执行 `cargo build -p gewu-chat --locked --lib`。宿主在 Tokio 运行时内复用一个 ChatClient，调用 `chat(request).await`，消费 Delta、Done 和 Incomplete 事件。这里不启动格物服务，不需要 `GEWU_API_TOKEN`。示例从标准输入读取一次请求，需提前设置对应供应商密钥。发送请求可能产生费用。

```bash
echo '{"provider":"deepseek","model":"deepseek-v4-flash","messages":[{"role":"user","content":"请用一句话解释导数。"}]}' | cargo run -p gewu-chat --locked --example embedded
```

### 单机密钥与发送范围

Windows 示例默认使用系统凭据管理器。在「控制面板 → 凭据管理器 → Windows 凭据 → 添加普通凭据」中按需添加以下条目，密码栏填入对应的 API Key。

| 服务 | 网络地址 | 用户名 |
| --- | --- | --- |
| OpenAI | `GEWU/OpenAI` | `openai` |
| DeepSeek | `GEWU/DeepSeek` | `deepseek` |
| Gemini | `GEWU/Gemini` | `gemini` |
| 商汤日日新 | `GEWU/SenseNova` | `sensenova` |

Windows 宿主调用 `DesktopKeys::windows()` 创建凭据入口，使用异步 `save` 更新或 `remove` 删除指定供应商的密钥，再用 `ChatClient::from_desktop_keys(keys)` 构建客户端。每次请求仅读取选定供应商的凭据。删除后下一次请求返回 NotConfigured，进行中的请求不会被撤回。凭据管理器的漫游行为遵循 Windows 账户策略。

Windows 开发者可以显式运行 `cargo run -p gewu-chat --locked --example embedded -- --env` 改用环境变量。其他平台的示例与独立服务均使用 `ChatClient::from_env()`，按需设置 `OPENAI_API_KEY`、`DEEPSEEK_API_KEY`、`GEMINI_API_KEY` 或 `SENSENOVA_API_KEY`。两种来源互不回退。

`sensenova` 使用中国区 Token Plan 的独立密钥和固定地址 `https://token.sensenova.cn/v1/chat/completions`。模型名以控制台授权为准。自定义地址不能覆盖这个端点。

聊天请求只向选定的官方端点发送模型 ID、流式标记和 messages，密钥仅用于授权头。模块不会读取本地文档或拼接附件。调用方负责在构造 messages 前向用户说明并确认上下文，已经写入消息的文本会发送给供应商。单机运行仍需联网才能使用云端模型。

### 单次外发大小限制

默认每个模型请求最多发送 1 MiB 的 UTF-8 JSON 正文。可在启动宿主、CLI 或独立服务前设置 `GEWU_MAX_REQUEST_BYTES=65536` 收紧到 64 KiB。只接受 1 至 1048576 的十进制整数字符串。未设置时采用默认值；空值、0、格式错误或超出范围会拒绝模型请求，不会解除限制。调用方不能通过消息字段改写上限。

限制包含模型 ID、系统提示、消息、嵌套 JSON 转义及流式标记，不含 HTTP 头。独立服务超限返回 413，配置无效返回 503。工作台 `POST /ui/preview` 成功时额外返回 `request_bytes` 和 `max_request_bytes`，超限不签发确认。工作台预览应用新摘要版本，升级前的未执行单次确认需重新预览。对话还受原笔记本字符限制，两者须同时通过。**字节上限不是 Token 或费用预算**，不限制输出、每日累计或供应商计费。

## 独立服务（可选）

本版仅监听 `127.0.0.1:8787`。

在仓库根目录使用 Rust stable。下列 Bash 示例通过隐藏输入读取一个供应商的密钥。不要将密钥写入仓库、前端包或聊天记录。

```bash
export GEWU_API_TOKEN="$(openssl rand -hex 32)"
read -rsp 'DeepSeek API Key: ' DEEPSEEK_API_KEY
export DEEPSEEK_API_KEY
cargo build -p gewu-chat --locked --features server --bin gewu-server
./target/debug/gewu-server &
server_pid=$!
```

看到监听提示后在同一个终端发送请求。此步骤会将消息发给选定供应商，可能产生费用。

```bash
curl -N http://127.0.0.1:8787/api/chat \
  -H "Authorization: Bearer $GEWU_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"provider":"deepseek","model":"deepseek-v4-flash","messages":[{"role":"user","content":"请用一句话解释导数。"}]}'
```

使用 OpenAI 时，在启动前同样设置 `OPENAI_API_KEY`，请求中将 provider 改为 `openai`，model 填入账号可用且支持 Chat Completions 的模型 ID。可同时配置两家。修改环境变量后重启服务。结束时运行 `kill "$server_pid"`。

## 客户端协议

- `POST /api/chat` 要求独立的本机访问令牌。令牌至少 32 个可见 ASCII 字符。请求体上限 1 MiB。messages 按时间顺序提供 system、user、assistant 的文本消息。除用户明确选择的内容外，不附带其他资料。
- SSE 的 delta 事件携带 JSON 文本片段，形如 `{"text":"你好"}`。done 事件携带结束原因，只有 stop 表示正常结束。length 表示达到长度限制。上游出现非空 refusal 字段时，即使返回 stop 也标为 refusal，拒答文字可以显示，但不能作为 Agent 操作结果提交。收到结束原因后若出现新的选择内容，流按未完成处理。error 事件或缺少 done 表示未完成。中断客户端连接可停止本服务转发，供应商可能仍对已处理内容计费。
- HTTP 401 表示本机令牌错误，503 表示选中的供应商未配置，429 表示限流，502 表示上游错误。检查响应中的简短错误代码。服务不返回上游错误正文。
- 当前接口供可信本机客户端使用，无跨域开放、远程部署、模型管理页面或用户级费用控制。供应商密钥只留在后端。持有本机令牌即可调用已配置的付费模型，请妥善保管。

## 测试

`cargo test -p gewu-chat --locked` 验证进程内调用，`cargo test -p gewu-chat --locked --all-features` 同时验证 HTTP 接口。测试使用回环地址的模拟服务，不需要供应商密钥，不消耗额度。

## 独立学习进度组件

[按需安装本地记录、同步客户端或个人进度服务](../progress/README.md)。聊天与进度分别构建，使用独立密钥。

使用 Gemini 时，`provider` 填 `gemini`，`model` 使用账号可用的模型 ID。客户端固定使用 Google 官方 `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` 接口，不与其他供应商共享密钥。仅使用文本对话和流式输出。
