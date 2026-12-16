# PDF 引用内核

工作台已接入 Rust 引用内核。它把精确引用与 PDF 渲染器分开，供 Native Shell（nsh.dev）工作台和浏览器宿主复用。

1. PDF 适配器把所选文字、从零计数的物理页和页坐标矩形交给内核，文字与矩形必须来自当前打开的同一份源文件。矩形是未施加视图旋转的 PDF 页坐标，Y 轴向上，允许多行。引擎负责页边界、选区提取及坐标投影。
2. 内核校验选区，把 SHA-256 与几何一起存为版本化 JSON。Markdown 可插入普通摘录和相对 PDF 页链接，独立于精确高亮。样例仅支持笔记旁边的 PDF 文件，避免产生绝对本机路径。
3. 重开后从 JSON 恢复，传入这次实际打开的 PDF 字节；只有哈希相同才返回精确位置。位置失效时保留笔记原文，不按文字猜另一处。笔记内的 gewu 标记通过事件 UUID 关联引用记录。
4. 集成时必须由外层提供原文件快照、用户选择和遗失源文件提示。长文档可在导入时缓存已经校验的内容标识，工作台调用也应放在后台；目前原型直接对字节计算哈希。

## 验证

仓库中的测试用 Python 标准库产生一份两页 PDF，两页同一句话但位置不同。工作台和集成测试使用系统安装的 Poppler。底层 gewu-core 可独立运行。测试启动两个独立进程，确认重开与移动目录后可以恢复第二页的两个矩形；原路径换成文本完全相同的新文件后失败，不会跳错位置。

```sh
cargo test -p gewu-core --locked
cargo build -p gewu-core --locked
python3 scripts/test_pdf_citation.py target/debug/gewu-citation
```

尚未接入工作台选区、真实绘制高亮、自动保存、PDF.js/PDFium、Web 或 Windows 窗口。测试工具的 JSON 输入不是公开 API。


## 工作台接口和 CLI

本地宿主通过 POST /ui/page 以 id、index 按需获取一页，返回 PNG 数据地址、文字层、页数和 token。index 从零开始。坐标以 MediaBox 左上角为原点，单位为点。POST /ui/cite 接收 request、source、index、token、first、last、note、rev。first 和 last 是首尾词块的索引，包含两端。request 是本次操作的 UUID，重试时复用。rev 为目标笔记版本。

Rust 再次读取原件，根据文件标识、版本及文字层验证 token 并重建选区。保存时将矩形换算到 PDF 坐标，校验目标笔记版本，事务中同时写入引用和 Markdown。links 提供双向列表，resolve 验证原件哈希并返回选区。原始 cite 命令仍接受调用方提供的选区，适合可信的渲染器集成。

CLI 可使用 gewu-engine DB pdf-page SOURCE INDEX，或将同一份引用请求 JSON 传入 gewu-engine DB cite-range 的标准输入。测试命令如下。

```sh
cargo build -p gewu-cli --locked
python3 -B scripts/test_reader.py target/debug/gewu-engine
```

### 重开上次阅读现场

单页和分屏恢复时，工作台在 `POST /ui/page` 的 `{id, index}` 旁附加
`restore: {book, rev}`。仅在该笔记本、文件版本仍有效时，才允许将
超出实际页数的旧页码收敛到末页。返回的 `index` 和选区 `token` 均对应
实际显示页。恢复不改写布局、正文或历史；归档、移动、版本变化或
渲染失败均不跳到其他页面。普通翻页、引用跳转与保存引用不传
`restore`，越界仍失败。可用 `scripts/test_workbench_citations.py`
对本机宿主与 Poppler 执行回归。
