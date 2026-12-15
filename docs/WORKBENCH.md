# 格物工作台预览版

## Windows x64

完整解压 ZIP，保留 nsh 和 web 子目录。启动时任选一个入口，同时只能运行一个实例。

| 双击文件 | 打开的内容 |
| --- | --- |
| Demo.cmd | 桌面示例库，直接进入高等数学 |
| Start.cmd | 桌面个人库，首次启动为空 |
| DemoWeb.cmd | 本机浏览器示例库 |
| StartWeb.cmd | 本机浏览器个人库 |

Web 入口启动后，保持终端打开，用浏览器访问 http://127.0.0.1:8792/ 。按 Ctrl+C 停止服务。桌面入口会启动 Rust 服务并打开 GEWU.exe，窗口退出后服务结束。单独打开 GEWU.exe 缺少后端。预览包未签名。

示例和个人数据分别保存在 %LOCALAPPDATA%\GEWU 下的 example.sqlite 和 workspace.sqlite。示例只在文件不存在时初始化。请先正常退出应用再备份整个目录。两个入口共享同一类库的内容。开发期间建议用独立库试用。

## 体验流程

1. 在示例库打开「导数与微分」，右侧选择「导数基础自测」，填写 4 并提交。核对解析和进度，点击左上角「格物」回到全局。
2. 在个人库新建笔记本，添加 Markdown，或点击「写笔记」。正文以 Markdown 源码编辑，点击「保存」写入新版本。旧版本保存冲突时保留当前编辑内容。所有数据由本地 SQLite 管理，尚未实现 Obsidian 目录双向同步。
3. 通过两侧标题栏按钮收起资料或 Studio，拖动栏间空隙调整宽度。窄窗在顶栏切换侧栏。左侧搜索按标题过滤，中间输入框检索勾选范围内的正文。选中笔记后可制作学习卡片。进度条显示已有练习记录的活动占比，同主题活动共享学习记录，累计得分另计。
4. 单次导入每个文件最多 32 MiB。非 Markdown 文件保留原件并尝试提取文本。PDF 提取依赖 PATH 中可用的 Poppler pdfinfo、pdftotext，包内未附带。这里只展示提取的文字。PDF 和 Office 原版式、选区跳转、任意多文档分屏仍待开发。

## 可选模型

不需要格物账号。默认不请求云端。使用含 ai 特性的启动器，在启动前为当前进程设置 GEWU_PROVIDER（openai 或 deepseek）、GEWU_MODEL 和对应的 OPENAI_API_KEY 或 DEEPSEEK_API_KEY。密钥由 Rust 读取，不放进前端文件。开启后，单本内的中间输入框切换到云端对话，全局仍可本地检索。

对话至少勾选一篇笔记，预览中包含引用材料及续聊历史。文件目前只取第一个文本块。Studio 的出题按钮选取第一篇勾选的笔记，使用输入框的问题或默认要求，发送全文、主题和该主题当前的进度数据。请检查预览后再确认，供应商可能计费。默认手动审核下，新练习先进入待审核列表，通过后方可作答。来源更改会使旧活动暂停，避免依据旧版本继续评估。云端路径需要自行配置有效模型，未进行真实付费调用验证。

## 源码构建

使用 Rust 2024、Python 3 和 Longbridge Native Shell 0.9.0，安装对应的 web、windows 目标组件。在仓库根目录执行以下命令可测试和运行本地 Web 版。

```sh
cargo test --locked -p gewu-workbench --all-features
cd clients/workbench
nsh build
nsh test
nsh package --target web --shared-runtime -o ../../target/site
cd ../..
cargo run --locked -p gewu-workbench -- target/demo.sqlite --demo --web target/site/GEWU
```

需要模型时，在 cargo run 的双横线前加 --features ai。去掉 --demo 并更换数据库路径即可使用空白库。Windows x64 在仓库根目录构建便携包。

```powershell
cargo build --locked -p gewu-workbench --release --features ai
python scripts/package-workbench.py target/release/gewu-workbench.exe target/GEWU-Windows-x64
```

## 实现边界

- clients/workbench/App.tsx 与 sdk.ts 由两端共享，使用 NSH 自身的信号、输入框、文件选择器与 Canvas。界面按品牌方向绘制了临时图标。运行器沿用 NSH 默认图标。
- apps/workbench 通过 Tokio 和 Axum 在固定回环地址提供 /ui/ 接口，复用 gewu-engine。列表查询返回文档类型，写操作携带请求编号，编辑校验版本。该宿主只适合可信单用户电脑，校验 Host、Origin 和客户端请求头，无法阻止本机其他进程。禁止转发端口或把工作库目录当静态站点。仅将自己构建的 NSH 产物传给 --web。
- 多设备的身份认证、同步服务和 CLI 继续独立部署。本地工作台不自动启用这些组件。
- 格物代码使用 MIT。包中另附 Native Shell 与 Lucide 的许可证。

## 本机窗口之间的更新

多个本机浏览器标签可以连接同一个工作台宿主。CLI、模型任务和其他窗口提交到同一工作库的事件会更新笔记本列表、资料、Studio 和进度。正在阅读且没有本地修改的笔记会加载新版本。若你已输入内容，工作台会保留编辑区，提示「另存副本」。原笔记本已归档时请先复制正文或恢复笔记本。未保存的编辑只在当前窗口内，关闭窗口前请保存。

- SDK 启动时读取 /ui/status，此后携带 x-gewu-session。若宿主重启，旧窗口收到 HTTP 412。请保留未保存内容后重新打开，以免将编辑写入另一个库。这个标识用于识别宿主实例，不能替代登录认证。
- POST /ui/snapshot 接收可选的 book、archived、opened，并在同一 SQLite 读事务内返回工作台状态和字符串 cursor。items 为 null 时展示 books。plan 遵守每日复习上限，kind 表示练习类型。
- POST /ui/changes 接收 {"after":"123"}，返回 {"cursor":"124"}。单次至多等待 12 秒，超时返回原位置。宿主最多接受 32 个并发等待，所有窗口共用一个日志读取器，有等待者时每 400 毫秒检查一次。断线后 SDK 使用上次成功应用的快照位置重试，延迟从 0.5 秒增加到最多 10 秒。
- 通知允许合并连续写入，只代表状态已改变。需要逐条审计时用 timeline 查询或独立服务的 /v1/events。直接改数据库、编辑未被监视的外部文件不会产生通知。此功能不负责跨设备同步、逐字协同或自动合并冲突。
