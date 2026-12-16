# A01 · 阅读标签恢复与排序

基线 `113f680f`。状态：TESTED，等待独立复核。没有新增依赖、工作库迁移或同步字段。

- 入口：在同一本内依次打开 Markdown，或从 PDF 进入并排写作。可横向滚动标签，用右侧箭头左右移动当前项，关闭后优先选右邻，其次左邻。第 13 篇会收起最左侧标签，不删除正文。调整顺序时不重新加载编辑器或 PDF；有未保存内容时仍禁止关闭或切换。
- Host：`POST /ui/layout` 复用相同的窗口、笔记本和 generation，并在本机配置中保留有序 UUID，最多 12 项。允许旧单标签和六标签记录，拒绝跨本、重复、非笔记、遗漏焦点及超限写入。旧客户端继续写入时只能保留其支持的标签数。布局不包含正文、草稿或原件，不写入备份或文档事件。
- 本次不是任意类型工作空间：只支持多个 Markdown 与一份 PDF 分屏。尚未实现固定分组、最近关闭列表、任意分屏树、独立窗口入口、精确滚动与光标、Office 渲染；Windows 和浏览器实机未验收。

## 复测（Linux）
```sh
cargo fmt --all -- --check
cargo build --locked -p gewu-workbench -p gewu-cli --all-features
python3 -B scripts/test_workbench_layout.py target/debug/gewu-workbench target/debug/gewu-engine --backup
(cd clients/workbench && nsh test && tsc)
```
使用自定义 CARGO_TARGET_DIR 时将 target 替换为该目录。真实 Host 使用 127.0.0.1:8792，需串行执行。合成数据覆盖 6→12 标签、手动调序、重启、归档回退、越界拒绝、过期提交、备份隔离。NSH 仅为无头测试，使用模拟网络验证长标签栏焦点可见、编辑中排序不丢草稿、关闭相邻项和保存冲突。
