# 格物云端聊天 API

独立 Rust 服务，只监听 `127.0.0.1:8787`。支持 [DeepSeek](https://api-docs.deepseek.com/) 和 [OpenAI](https://platform.openai.com/docs/api-reference/chat/create) 的 Chat Completions 文本流。无需本地模型。服务不读取笔记本、不保存聊天记录，也不会自动切换供应商。

## 本机试用

在 backend 目录使用 Rust stable。下列 Bash 示例通过隐藏输入读取一个供应商的密钥。不要将密钥写入仓库、前端包或聊天记录。

```bash
export GEWU_API_TOKEN="$(openssl rand -hex 32)"
read -rsp 'DeepSeek API Key: ' DEEPSEEK_API_KEY
export DEEPSEEK_API_KEY
cargo build --locked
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
- SSE 的 delta 事件携带 JSON 文本片段，形如 `{"text":"你好"}`。done 事件携带上游结束原因，只有 stop 表示正常结束。length 表示达到长度限制。error 事件或缺少 done 表示未完成。中断客户端连接可停止本服务转发，供应商可能仍对已处理内容计费。
- HTTP 401 表示本机令牌错误，503 表示选中的供应商未配置，429 表示限流，502 表示上游错误。检查响应中的简短错误代码。服务不返回上游错误正文。
- 当前接口供可信本机客户端使用，无跨域开放、远程部署、模型管理页面或用户级费用控制。供应商密钥只留在后端。持有本机令牌即可调用已配置的付费模型，请妥善保管。

## 测试

`cargo test --locked` 使用回环地址的模拟服务，不需要供应商密钥，不消耗额度。
