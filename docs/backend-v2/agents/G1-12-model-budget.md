# G1-12 · 单次模型外发预算

基线：`ed994d32b92a189d3808a7b2edd471428d405698`。复用现有模型、工作台预览和任务机制；无依赖与数据库变更。

- [配置及协议](../../../crates/provider/README.md#单次外发大小限制)：`GEWU_MAX_REQUEST_BYTES` 为受信宿主设置的 JSON 正文字节上限。预览、引擎每次调用以及 Provider HTTP 发送前均验证，序列化越界立即停止。仅启用模型时才读取。
- 预览 v2 摘要绑定实际 JSON 字节的 SHA-256 与限制值；旧确认、跨进程预算变化均需重新预览。原 CLI 显式授权无预览路径同样不能超限；工作台初次预览即拦截原本待发送时才拒绝的对话字符超限。
- 非目标：不把字节换算为 Token 或美元，不覆盖输出计费、累计任务成本或每日额度。未调用真实上游，未做 Windows 实机或界面验收。

## Linux 本地复现

运行前不设置 `GEWU_MAX_REQUEST_BYTES`，宿主脚本会在各隔离测试进程自行设置。临时库、合成笔记、回环/模拟上游，无需密钥。

```sh
cargo fmt --all -- --check
cargo test --locked -p gewu-engine -p gewu-chat --all-features
cargo clippy --locked -p gewu-engine -p gewu-chat --all-features --all-targets -- -D warnings
cargo build --locked -p gewu-workbench --features ai
python3 -B scripts/test_workbench_outbound.py "${CARGO_TARGET_DIR:-target}/debug/gewu-workbench"
```

初测：新增上限用例使用纯换行消息，先触发既有空消息拒绝，未命中超限断言。已为测试消息添加非空前缀，保留原校验及超限断言。验证边界包含中文、转义、多余一个字节、非法配置、模型未配置前拒绝、拒绝后未发出回调和工作台零入队。

复测：Linux 上述两包全功能测试 47 项通过（0 失败、0 忽略），格式检查、上述 Clippy、含 AI 的工作台编译与宿主回环脚本通过。状态 TESTED；独立审查和整仓集成由主代理另记。
