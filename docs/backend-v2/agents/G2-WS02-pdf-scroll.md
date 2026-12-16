# G2-WS02 · PDF 页内位置恢复

基线 `6920cc0e7dceb7e4d1a602cf46330f284d8a742e`。打开同一本、同一窗口、同一 PDF 修订的已保存页，保留固定/自适应缩放并恢复**上次主动滚动的页内位置**。换窗口宽度时重算缩放后的位置，最远停在当前可滚动边缘。普通翻页、变更 PDF 修订或发现保存页已经不存在时不沿用旧偏移。

- `/ui/layout` 可选 `pdf.scroll_position = {x_ppm,y_ppm}`，0–1,000,000 的整数表示页面内容的横纵百万分比，不是像素或滚动条比例。与页码及倍率在同一世代写入本机侧库。旧客户端的布局 JSON 兼容；世代不一致的扩展被忽略。不会写入工作区、变更流、备份和同步。
- 只接受当前页面经过滚轮或滚动拖动且视口已经测量的事件；短暂手势缩放、程序重定位、窗体初始尺寸和未提交的旧异步导航不能覆盖当前位置。偏移短暂防抖，离开笔记本前使用原有的布局队列提交。
- 定位到引用优先。同页跳转不替换最后手动保存的位置；引文处继续滚动后，窗口重排也会保留新的手动位置，即使引文仍高亮。跨页引用按普通导航清除旧页偏移。再次点击同一引用仍会定位。高倍率先应用固定倍率，再按该倍率定位；裁剪/旋转页缺少引文定位时沿用跳转顶部的安全回退。

## 复测与边界

```sh
cargo build --locked -p gewu-cli -p gewu-workbench --features gewu-cli/backup
python3 -B scripts/test_workbench_layout.py target/debug/gewu-workbench target/debug/gewu-engine --backup
python3 -B scripts/test_workbench_citations.py target/debug/gewu-workbench target/debug/gewu-engine
(cd clients/workbench && nsh build && tsc && nsh test)
```

Linux 真实 CLI 与 8792 本地宿主验证侧库存储、175% 与位置同世代重启、越界归一、畸形及过期拒绝、不同本/设备配置/窗口隔离、修订变化、旧格式和旧世代模拟、备份不夹带位置。真实 Poppler 页与引用回归通过。

NSH 0.9 实际无窗口 Scroll 指令和滚动事件：适宽基准 100% 时，在两个不同视口宽度下使用实测页面布局高度比对恢复位置及主动滚动后的偏移；翻页清理、启动中导航防护、同页引用优先、失效修订均通过。NSH 无窗口线程的原生缩放探针在设置 200% 时仍报告 1×，因此高倍偏移只用确定性几何与调用记录验证，不能当作 Windows/DPI、触控手势或额外平台的真机验收。没有通过模拟事件冒充运行时缩放。
