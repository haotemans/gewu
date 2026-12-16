# R3-02｜恢复 PDF 阅读页

基线 `ed994d32b92a189d3808a7b2edd471428d405698`。旧布局只校验页码数值上界，
小文档可能保存不存在的页，重启后分屏只剩笔记。现在仅在恢复模式探测
同一 PDF 的实际页数并限制页码；引擎在渲染前后检查笔记本与原件版本。
不改变设备本地布局格式。协议见 [PDF 引用](../../PDF-CITATIONS.md)。

- `cargo test --locked -p gewu-research page::`：页数必须有效且唯一。
- `python3 -B scripts/test_workbench_citations.py target/debug/gewu-workbench target/debug/gewu-engine`：
  合成两页 PDF 经真实 Poppler 与回环宿主，比较恢复页与正常末页的图像、几何及 token；
  普通越界翻页、错误归属、版本变化、缺失字段和越界引用均需拒绝。
- `cd clients/workbench && nsh build && tsc && nsh test`：
  单页、分屏、版本变更及异常降级，模拟网络，不是 Windows 真机验证。

此提交尚未保存页内偏移、任意倍率或 Markdown 光标选区。固定倍率的后续实现见 [G2-WS01](G2-WS01-pdf-zoom.md)。非首页恢复多一次受限
`pdfinfo` 调用；不影响普通翻页。不宣称完整阅读现场已验收。
