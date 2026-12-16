# A05 · 笔记本内原文定位

基线 `113f680f`。只增补 Engine 查询和只读投影，不改表、依赖或旧 `search` 返回结构。
复核：A01、A08 分别审查定位代码，并用独立目标目录复测 `passage_hits` 3/3。

## 查询

将以下 JSON 作为 `gewu-engine DB query` 的标准输入，替换为活动笔记本 UUID：

```json
{"op":"passage_hits","book":"e5ac76a8-d529-4bd2-852a-4d7415c69f29","text":"极限"}
```

- 仅查当前笔记本未归档 Markdown 正文和已提取的文件分段。文件需先用 `gewu-engine DB extract ID` 提取。标题、对话、习题和未发布草稿不是证据。
- 精确区分大小写，1–256 个 Unicode 标量，不接受纯空白和 NUL。三字符起用 FTS5 trigram 作候选，短词直接查正文。短词最坏仍需扫描本内正文，不保证固定延时。
- 每段只取**首次**匹配。按 UUID 和从零开始的 part 排序，每批最多 50 项；下批附加 `"after":[最后一项的文档UUID,最后一项的part]`。同一页查询为一个 SQLite 读快照，不承诺多批之间的快照不变。
- 每项 `source` 是现有 Selection（id、rev、part、quote），可直接作为上下文来源，四个字段也可填入 `annotate`。`label` 沿用提取器的段落、页或工作表标签；PDF 页索引从零开始，显示页码从一开始。
- `start`、`end` 是该段正文的 UTF-8 字节区间 [start,end)，**不是** JS UTF-16 下标。预览 `preview` 两侧各取约 96 字节并保留完整字符，段内起点为 `preview_start`。使用时先对 UTF-8 字节切片，再解码。
- 校验旧结果：将命中的 `source`、`start`、`part_sha256` 原样放进 `{"op":"check_passage","book":"…",…}`。返回 `{"stale":true}` 表示文档已移出该本、归档、修订改变，或分段内容、位置与引文不符。笔记本不可用时直接报错。校验是只读快照，不是授权或写入锁；既有批注写入仍按版本和分段包含原文校验，不持久化本次检索的偏移与摘要。

## Linux 离线复测

```sh
cargo fmt --all -- --check
cargo test --locked -p gewu-engine --test annotation_evidence --test passage_hits
cargo clippy --locked -p gewu-engine --test passage_hits -- -D warnings
cargo build --locked -p gewu-cli
python3 -B scripts/test_passage_hits.py "${CARGO_TARGET_DIR:-target}/debug/gewu-engine"
```

Rust 测试 5/5，覆盖中文短词、引号、跨本隔离、修订和同版本重新提取、重建索引、分页和输入边界。CLI 测试用合成双页 PDF 和真实 Poppler（pdfinfo、pdftotext），第二页重复引文经查询、定位、批注、归档、复验失效。未实现 GUI 跳转高亮、页内几何坐标或本轮其余文献与图谱能力。
