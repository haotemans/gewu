# G2-WS01 · PDF 固定缩放恢复

基线 `cfac5bd4bfb3f749e7afc1837e255dadd0dfa3fc`。保留适宽与整页两种自适应模式，单页和分屏 PDF 均可用工具条的「缩小 PDF / 放大 PDF」选择固定倍率。百分数是**适宽基准的倍数**，不是 PDF 原始像素或打印尺寸；例如「适宽 150%」是适宽结果的 1.5 倍。点击倍率返回自适宽，双击页面可快速在 100% / 200% 间切换。可保存整数 50–400%，工具条按 25 个百分点变化。临时触控捏合没有纳入保存；跳转引用（包括同页）时回到所选倍率，以该倍率在横、纵两轴定位。

- `/ui/layout` 的 PDF 对象新增可选整数 `zoom_percent`；缺省仍按原适宽 / 整页标志解释。宿主读写时限制范围，非整数输入拒绝且不写。换到不同 PDF 或修订不会沿用旧倍率。
- 倍率在现有设备侧 SQLite 层内单独存储，按工作库、窗口、笔记本和布局世代绑定；保存页码与倍率一起提交。旧宿主只看到原布局 JSON，后续用旧宿主保存会推进世代，旧倍率不会在新宿主中误生效。切回自适应删除倍率。不同本地用户目录、工作库路径或相同数据的恢复副本不会共享倍率。
- 不写工作区数据库、学习进度、事件、同步数据包或备份。引用仍以原始页面坐标定位，不把倍率误作 PDF 文字位置。
- 本切片只恢复页码、模式、固定倍率。页内滚动偏移需另行验证 NSH 的滚动事件、渲染完成后定位、窗口尺寸变化、引用临时跳转和缩放顺序，不把已有的 `onScroll` 和 `scrollTo` 能力等同于已完成持久化。

## 复测

```sh
cargo build --locked -p gewu-cli -p gewu-workbench --features gewu-cli/backup
python3 -B scripts/test_workbench_layout.py target/debug/gewu-workbench target/debug/gewu-engine --backup
python3 -B scripts/test_workbench_citations.py target/debug/gewu-workbench target/debug/gewu-engine
(cd clients/workbench && nsh build && tsc && nsh test)
```

Linux 回环宿主与真实 CLI：重启后恢复 175%；低/高界归一，坏输入及过期写入拒绝；切回适宽、其他窗口与笔记本隔离、PDF 修订后回退、旧宿主兼容（基准 JSON和旧世代写入模拟）、无事件变化、备份未夹带设备状态。真实 Poppler 页与引用测试通过。Native Shell 无窗口覆盖单页和分屏的恢复、固定倍率按钮及过期修订，不等于 Windows 实机缩放、手势与视觉验收。

补充回归：400% 的右侧引文和整页适配用 NSH 无窗口测试中的滚动调用记录验证，先回到所选倍率，再按可滚动范围限制横纵位置。没有用模拟参数冒充真正的 Windows DPI 与触控验收。
