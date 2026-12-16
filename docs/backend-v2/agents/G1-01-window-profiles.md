# G1-01 · 本机多窗口阅读布局

基线 `ed994d32b92a189d3808a7b2edd471428d405698`。复用已有 `/ui/layout` 及设备本机 sidecar，不改工作库和数据库结构。此前 SDK 始终发送 `window:"main"`，共享同一本的多个工作台实例会竞争同一代布局。

## 使用

同一主机上打开两个工作台实例，保留第一个的默认布局。在第二个实例的 **工作空间设置 → 本机窗口** 输入 `study-A_2`，点 **切换窗口布局**。首次切换从全部笔记本开始；打开资料后，该名称下的最近笔记本、标签及配对 PDF 阅读位置独立记录。切回 **返回主窗口布局** 时不会把另一组标签带到主布局。下次启动默认仍为 `main`，重选同名可恢复。名称区分大小写，限 1–64 个 ASCII 字母、数字、短横线或下划线，不要填个人信息。

- 名称只在当前 App 实例内选用；不是权限边界，不复制资料，也不改变文档的编辑版本和草稿归属。
- 切换前拒绝未保存编辑和输入法组合状态，等待已排队的保存。读取目标失败不替换原布局。单纯关闭设置不清除阅读布局。
- 保存绑定原窗口、笔记本与已读代号；同名同本并发沿用冲突拒绝，不自动覆盖。
- SDK `api.readingLayout(book?, window?)`、`api.saveReadingLayout(book, expected, layout, window?)` 省略末参仍访问 `main`。无新增后台服务、依赖或外发。

## Linux 复测

```sh
cargo build --locked --offline -p gewu-cli -p gewu-workbench --all-features
python3 -B scripts/test_workbench_layout.py target/debug/gewu-workbench target/debug/gewu-engine --backup
(cd clients/workbench && nsh build && tsc && nsh test)
```

使用自定义 CARGO_TARGET_DIR 时替换 target 目录。回环测试单独占用 127.0.0.1:8792，使用临时库和隔离用户目录。实测不同名并发均成功；同名同代并发一条 200、一条 409，重启后仅保留成功者；非法名拒绝、事件流不变、备份不含本机布局。NSH 0.9.0 测试网络共 18/18，通过新增 3 项切换、首次打开及拒绝路径。未验收真实 Windows/Web 窗口；不含自动创建系统窗口、系统窗口位置恢复或嵌套分屏。
