# R3-03 · DOCX 流式排版数据

基线 `ed994d32`。沿用本地 `gewu_research::extract` 与 Engine 写入路径，不改表、不增加依赖，不改写原件。旧索引仍可读，重新提取后才有布局数据。

```sh
gewu-engine DB extract DOC_UUID
echo '{"op":"parts","id":"DOC_UUID"}' | gewu-engine DB query
```

原 `part` 仍为文档顺序、从零计的段落号，包含表格内的空段。每个段落 `text` 现在保留制表符与手动换行，不把内嵌段落重复拼进外段；原有精确引文需要按正文重新校验。用原生文本组件消费，不解释为 HTML。布局保存在同一段的 `metadata`，例如：

```json
{"layout":"docx.flow.v1","align":"center","runs":[{"start":6,"end":12,"bold":true,"italic":false}],"cell":{"table":0,"row":0,"column":0,"span":2}}
```

- 对齐为 left、center、right、justify；直接设置的粗体和斜体区间为 UTF-8 字节左闭右开（不是 JS 下标），如“向量空间”的 [6,12) 是“空间”。
- 表格序号、行、起始列从零计；行首跳列和横跨单元格参与列偏移计算。同坐标的多个段落按 part 顺序落入同一格。表格外 cell 为 null。
- 保留原有 64 MiB 解压 XML 上限，主文档新增 50 万 XML 节点、64 级内联深度和每行 16384 列限制；非法跨度或 DTD 拒绝提取。无远程链接解析，不执行宏。`w:del` / `w:moveFrom` 内正文不进入提取与全文索引；整段被包住时标记 `hidden: true` 并保留空槽，界面应跳过。已有索引需重新提取。并未实现完整修订、样式继承、纵向合并、嵌套表格父子绑定、分页、图片或页眉页脚。不是 Word 原版复现；未接入 NSH 绘制或截图回归。XLSX、PPTX 仍是文本提取。

## 复测（Linux，离线）

```sh
cargo test --locked -p gewu-research
cargo clippy --locked -p gewu-research --all-targets -- -D warnings
cargo build --locked -p gewu-cli
python3 -B scripts/test_docx_flow.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
python3 -B scripts/test_formats.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
```

Rust 4/4（新增 3 项），Clippy 通过。新脚本使用 python-docx 独立生成压缩包，实际调用 CLI 验证 10 个段落位置（含两种修订占位）、中文粗体、对齐、多段合并格、空格位、制表与换行、已删除或移走原段不可检索、重复提取及导出 SHA-256 一致。既有格式回归 DOCX/XLSX/PPTX/PNG 通过。测试不调用外部账号、模型或付费服务。
