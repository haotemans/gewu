# R3-10｜笔记本内 DOI 查重

基线 `ed994d32b92a189d3808a7b2edd471428d405698`。原来的 `literature` 仍返回原记录；
新增的 `literature_duplicates` 只列出候选，不更新文档、索引或事件，不联网。

## 用法

先导入 BibTeX，并用 `gewu-engine DB extract 文件UUID` 提取。向
`gewu-engine DB query` 传入以下 JSON（替换为活动笔记本 UUID）：

```json
{"op":"literature_duplicates","book":"e5ac76a8-d529-4bd2-852a-4d7415c69f29"}
```

- 同一笔记本内未归档的记录，按文档 UUID 和从零开始的分段号排序。
  每个 DOI 出现 N 次时给出 N−1 对：`doi` 为比较键，`first` 是排序首项而非权威版本，
  `candidate` 是另一项。两者都带 `id`、`rev`、`part`，可用 `parts` 的 `id`
  和 `offset=part` 读取条目；比较前请检查版本仍有效。
- 每页最多 50 对；下一页追加 `"after":["上页最后一项的 candidate.id",分段号]`。
  每页独立读取，资料变化时从第一页重查。为了跨页保留首项，每次都重扫游标前的记录，
  内存随已见的不同 DOI 数增加。未增加数据库迁移或持久化副本。
- 从已提取的 DOI 原值 `doi_raw` 比较，保留原有 `doi` 字段供展示和检索。
  忽略 ASCII 大小写、外侧空白、`doi:`
  和 HTTP(S) 的 `doi.org/`、`dx.doi.org/` 前缀。保守接受不超过 1024 字节、
  `10.` 后 4–9 位数字加 `/`，后缀由字母、数字和 `-._;()/:` 构成且包含字母或数字。
  不删除尾部标点、不猜 URL 编码、不按同名合并。无法匹配不代表不是同一文献。
  尚不包含注册机构校验、元数据相似度、RIS/CSL-JSON 或图形化审核入口。
- 当任一记录只剩旧版归一化元数据（没有 `doi_raw`）时，仍列为候选，但标记
  `legacy_metadata: true`。旧版剥过一次网址前缀并做过 Unicode 小写转换，可能
  误匹配重复网址前缀或非 ASCII 字符，不能据此认定原 DOI 一致。
  使用 `gewu-engine DB extract 文件UUID` 重新提取受影响的原件，再运行查询。
  `reindex` 只重建索引，不能补回原 DOI。未做自动迁移。

## 复现（Linux，离线）

```sh
cargo fmt --all -- --check
cargo test --locked -p gewu-storage
cargo test --locked -p gewu-cli --test literature_duplicates
cargo test --locked -p gewu-engine --test passage_hits
cargo clippy --locked -p gewu-cli -p gewu-storage --all-targets -- -D warnings
python3 scripts/check-boundaries.py
```

新增比较键边界、旧元数据标记和三个真实 CLI 子进程测试。合成 BibTeX 通过现有 Engine 导入、
解析、索引并校验导出字节：跨本隔离、同名异 DOI、无效 DOI、归档恢复、重建索引、
1000 条文献中 52 条同 DOI 跨页产生 50+1 对。重复网址前缀和 Kelvin 符号两条
误报在旧实现中可复现，改用原 DOI 后消失，标准形式的跨格式匹配保持正常。
不是 1000 份 PDF 渲染测试。

独立复核 R3-02 `beba8ab5c19df97baf6818bd0e86896267f062d4`：阅读差异并在另一次
检出执行 `cargo test --locked -p gewu-research page::`（2/2）和
`nsh build && tsc && nsh test`（17/17）。恢复页与普通引用请求分离，未发现阻断问题。
未在此复核中重跑回环宿主或实机界面。
