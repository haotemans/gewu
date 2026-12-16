# G1-11 · Obsidian 笔记嵌入与反向引用定位

基线 `ed994d32`。沿用原有 Markdown 索引、`references`、`graph`，无新表、无网络依赖。旧版本未索引嵌入：已有库需运行一次 `gewu-engine DB reindex` 才能补全，或在下一次编辑相应笔记时更新。

例：同本有唯一笔记「导数」，另一篇的正文为 `见 ![[导数#^abc|例题]]`。将以下两条 JSON 分别送入 `gewu-engine DB query` 的标准输入：

```json
{"op":"references","id":"导数笔记的 UUID"}
{"op":"graph","book":"所属笔记本的 UUID"}
```

- 反向引用返回 `embed=true`、`alias="例题"`、`heading="^abc"` 和来源版本 `source_rev`。原始 UTF-8 字节范围 `[offset,end)=[4,27)` 包含感叹号。编辑器应先确认来源版本仍一致。别名按原始 Markdown 返回，未写别名为 null，显式空别名为 `""`；不可直接当 HTML 执行。
- 普通链接与嵌入在图谱中均归为 `wiki`，同一对文档只产生一条有向边；逐处位置查 `references`。目标仅从同本活动 Markdown 标题中唯一匹配。重名和缺失不建边。标题或块 ID 仅保留，不断言该锚点存在。
- 只识别链接，不展开嵌入、不访问磁盘路径或外部地址，不修改原文。不含整库文件监听、附件渲染、Front Matter 别名匹配或知识关系审核。
- 反查在同一个 SQLite 读快照中按来源顺序每篇解析一次。索引行与源文位置、目标或标题锚点不符时拒绝返回，提示重建。图谱查询仍直接使用索引，不是索引完整性检查器。大范围反查耗时尚未测量。

## Linux 本地验证

```sh
cargo fmt --all -- --check
python3 scripts/check-boundaries.py
cargo test --offline --locked -p gewu-knowledge
cargo test --offline --locked -p gewu-engine --test wiki_graph --test workspace
cargo clippy --offline --locked -p gewu-engine -p gewu-knowledge --all-targets -- -D warnings
cargo build --offline --locked -p gewu-cli
```

默认特性：解析 2/2、嵌入图谱 3/3、原工作空间 8/8；格式、边界、Clippy 与 CLI 构建通过。隔离临时库用 CLI 分进程写入上述例子并查验反向引用和图谱，返回区间、来源、目标、别名及唯一图边符合预期。测试含合成损坏索引后拒绝反查并重建、重启、跨本隔离、同名歧义、归档恢复唯一命中、原文字节不变。待独立复核；未做 Windows/GUI 验收。
