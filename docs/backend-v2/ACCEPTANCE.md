# 验收证据

| ID | 功能 | 优先级 | 实现位置 | 测试命令 | Commit | 审查 | 状态 |
|---|---|---|---|---|---|---|---|
| BASE-TABS | 多笔记恢复与旧布局 | P0 | Engine layout / Workbench | `scripts/test_workbench_layout.py … --backup`、`nsh test` | 113f680 | 上轮 | PASS |
| R2-CORE | 第二轮核心切片集成 | P0 | 见各路交付 | 见本轮报告 | 待集成 | 待复核 | IN_PROGRESS |

证据要标注配置、提交、测试命令和运行边界，模拟上游、真实上游、Linux、Windows、Web 各自列出。未复核的代码或测试不得计为 PASS。

A07 首批：`cargo test --locked --workspace --all-features` 46 项通过（Linux）；新用例覆盖真实加密快照恢复、坏库拒绝、目标不覆盖及运行检查点隔离。部分恢复、真实网盘和 Windows 尚未验收。

| ID | 功能 | 优先级 | 实现位置 | 测试证据 | 审查 | 状态 |
|---|---|---|---|---|---|---|
| R2-01 | 12 标签按本恢复、调序不丢草稿 | P0 | Engine layout / Workbench | 真实回环与 NSH | A05/A08 | REVIEWED |
| R2-02 | 基于离线题级证据的学习路径 | P0 | Studio / Engine | CLI + 9,000 次合成作答末态 | A04/A08 | REVIEWED |
| R2-03 | 四角色审阅、租约与检查点 | P0 | Agent / Engine | Rust 模拟、CLI、备份禁重放 | A06、主代理 | REVIEWED |
| R2-04 | 可选 v3 进度与因果重放 | P0 | Progress / Studio | 三设备回环、原文隔离 | A02、主代理 | TESTED |
| R2-05 | 段落命中与失效检查 | P1 | Storage / Engine | Rust + CLI / Poppler | A01/A08 | REVIEWED |
| R2-06 | 工作台一次性外发确认 | P0 | Workbench / Engine / Provider | Rust 模拟、NSH、回环拒绝 | A03、主代理 | REVIEWED |
| R2-07 | 加密备份恢复前深度验证 | P1 | Backup / Storage | 坏库回归、正常原件校验 | A04/A08 | REVIEWED |
| R2-08 | 按提交运行 CI 与混合检索 | P0 | Actions / scripts | push 与 PR 已触发，NSH 成功 | 主代理 | TESTED |

首批集成 Linux：Rust 全功能 65 项、Native Shell 14 项、TypeScript 和全功能 Clippy 通过。各条测试可能重叠，不相加。真实供应商与 Windows/Web GUI 不在这些证据范围。

第三轮 G0 按 [报告](reports/g0.md) 记录；G1–G6 未达完整验收。

第三轮 16 路首批合在一棵树的 Linux 复验：默认 Rust 77 项、全功能 101 项（彼此重叠），NSH 21 项、TypeScript、格式、Clippy、架构边界。完整接受条件仍按 [G1](reports/g1.md) 和 [G2](reports/g2.md) / 后续门槛执行。前一版 Windows 解包宿主通过，不代表第三轮实机。

- G5-STUDIO-LINUX-MILLION：`TESTED`。一次 Linux Release 实际评分、重启、同请求重放和冲突拒绝，源 `dd354bf`，见 [结果](reports/g5.md#百万次正式-studio-评分--linux-release)。读取性能和完整 G5 仍未通过。

- G2-AD01-HISTORY：`REVIEWED`。独立提交 `9046237`，集成工作树构建后 CLI 与实际 Workbench HTTP 验证跨本、旧版本、资料修改、恢复与重放；NSH 无窗口 22 项，Rust 全功能 109 项、格式、Clippy 和边界检查通过。[范围](agents/G2-08-course-history.md)。不是完整课程树或 Windows GUI 通过。
- G5-STUDIO-PATH-10K：`REVIEWED`。独立提交 `e256dd2`，真实 Workbench HTTP 同库 10,004 次评分后完整响应相同；主代理用集成宿主对旧版 Release 又核对 3 条完整输出。此小规模复核为 Debug/Release 混合，仅比输出不比速度。[实测](agents/G5-learning-path-read.md)。

- G2-AR01-LOCAL-PUBLISH：`REVIEWED`。提交 `56b233b`、`933e525`；真实本地 CLI 核对后写入、跨本/失效证据拒绝、重启重放与并发去重，个人服务器和 Workbench 通用桥接都不能执行审批。四角色运行用合成模型响应，未验证真实上游与专用 GUI。
- G2-CL01-MATERIAL：`REVIEWED`。提交 `6997e20`；真实三库 HTTP 复现同 ID 不同判分规则，修复后未核对的作答保留远端错题、匹配私有备份后继续；旧版客户端行为、历史记录处理和 Windows GUI 不在验收范围。
- 上述合跑：Linux Rust 全功能 110 项、Clippy/格式/架构边界、NSH 无窗口 23 项和 TypeScript；两个 CLI/HTTP 场景经主代理复跑。G2 非整体 PASS。

- G5-STUDIO-PATH-MILLION：`TESTED`。Linux Release 同种子双样本，语料、分数、隔离及重放一致，推荐 14.79 → 5.24 秒；写入耗时、库大小和不可外推范围见 [G5](reports/g5.md#百万答题--读取优化复测)。

- G2-AR01-NATIVE-REVIEW：`REVIEWED`。`7d827bb` + `4a05915` + `119c4bd`，独立复核原生宿主权限与可见的两步流程。主代理依次复跑 112 项全特性 Rust、Clippy/格式/依赖边界、TS 和 27 项 NSH 无窗口，CLI、个人服务器和打包桌面宿主的回归。Windows 实际原生请求头与 GUI 未测试。
- Linux CI `cfac5bd4` 失败来自串行测试预检端口遇到 TIME_WAIT，不是审批业务断言。预检与 Linux Rust 监听器使用相同的地址重用方式，仍拒绝存活监听；已用合成 TCP 状态与实际 `test_engine.py` → `test_research_publication.py` 串行验证。等待远程重新验收。

- G2-WS01-PDF-ZOOM：`REVIEWED`。主代理在当前桌面审批基础上合入 `a454780` 和 `595b473` 的测试树，112 项全特性 Rust、格式/Clippy/边界、TS/31 项 NSH 无窗口均通过；真实宿主的重启、窗口/设备、备份隔离、原件修订和 Poppler 精确引用回归通过。400% 右侧引文横向偏移和变换顺序由测试替身核对，不是实际 Windows 绘制、手势或像素验收。页内滚动续接仍开放。

- G3-14-NOTEBOOK-PREVIEW：`REVIEWED`。提交 `316e9da` + `9c16f5b`；真实 CLI 区分缺权限、损坏、缺块与范围外依赖。独立复核真实认证全量输入在 100,000 条完整、100,001 条无半截输出地拒绝，原库/密文哈希不变；另逐一核对 13 类备份 CLI 参数路径的非 UTF-8 密码均不会进入错误输出。只读元数据预览，不是整本恢复，不是实际云盘或 Windows 实机。

- G3-14-NOTEBOOK-ISOLATED: `REVIEWED`（限定范围）。独立工作树 `f61680b` + `94f5c47`。首版发现 SQLite 同名旁文件可能使恢复成功但打不开；修复为新建目标目录、固定库名、无覆盖发布。独立真实 CLI 使用两种快照各启动两进程竞争同一目的地，均恰有一个成功，结果可重开；既有目录、文件、链接和加密源均不变。关系、学习记录、跨本历史与 Windows 实机不在验收范围。

- G2-WS02-PDF-SCROLL: `REVIEWED`。独立提交 `43f42c9` + `9fef898`；首版 NSH 实际滚动复现同页引文→手动滚动→缩放窗口后被拉回引文，修复后实际进度约 173006 ppm、预期约 173016 ppm。同版本 35 项仓库测试及 4 项独立 NSH 无窗口探针通过。真实宿主侧验证 175% 与页内位置同存、重启、旧布局、世代冲突、引用跳转及备份隔离。原生高倍率、窗口视觉与触控仍待实机核对。

- G2-AD01-REMEDIATION-ORDER：`REVIEWED`。独立提交 `83a66ea`，预览不调整顺序；批准绑定当前证据与计划版本，只提高满足先修条件的补救项；证据变化回到默认推荐。真实 CLI 双客户端仅一胜、跨册批准拒绝、同请求重放，撤销前后六张评分与因果记录表一致。普通路径在单题、百万合成历史的 Debug 对照中输出一致；两个用时样本不构成性能达标或回归结论。该轮尚无工作台预览/批准按钮，后续接入见 G4-AD01-DESKTOP-CONSENT。完整课程树或跨设备验收仍开放。

- G2-AR01-OPEN-RECEIPT：`REVIEWED`。精确开发提交 `cd3d4cf` + `8437bd4` + `349637b`。独立 47 项仓库 NSH 与 9 项追加探针覆盖同名、换本/改版、晚到引用请求、同面板并发导航、未保存草稿和阅读位置还原。真实回环桌面宿主返回已保存笔记本/ID/版本，读取同名的新稿而不是旧稿。100% 的滚动来自无窗口真实控件，高倍仅核对配置与坐标，Windows 实机与证据跳转另验。

- G6-WINDOWS-PACKAGE-QA：`REVIEWED`。源提交 `a2cbe7f` + `7b15389` + `60185b2`，打包分段、超时、验证后发布；错误路径/超时保留旧包。独立 7 项和 5 个实际命令行碰撞用例，根集成树 7 项及 11 段 CI Shell / 固定运行时和宿主测试检查。Linux 的同输入 ZIP 再现及实物宿主检查不代表新 SHA 的 Windows 构建与 GUI 通过。

- G4-AD01-DESKTOP-CONSENT：`REVIEWED`。独立提交 `f1d5014` 通过 NSH 52 项与 5 个额外探针、真实本机桥与独立 CLI、Rust 学习路径 9 项。两本同名目标各自确认，预览后切走不可复用，过期后只刷新读状态，旧宿主不显示入口，脏稿及组合输入不触发写入，撤销不改变已有评分。Windows 原生、跨设备课程与真实 IME 未验收。

- G3-14-CLOSED-WIKILINK：`REVIEWED`。独立 `0726f3b` + `76c9e06` + `f2a9ded`。真实本机全量和增量恢复保留同本唯一普通链接的源字节、别名、正反链；拒绝派生名把外本伪归入的情况。两表都缺的纯文本旧库保留兼容，含链接或单表缺一样拒绝、不发布目标。不是完整关系或历史引用恢复。
- G4-REC-WS02-ARCHIVED-TARGET：`REVIEWED`。实进程强制终止和重新启动，另一 CLI 移动/改版并归档旧本；不指定或已归档目标时拒绝且保留草稿，明确选择活跃本只创建一个副本。复跑并核对原件与事件。它是草稿恢复的一条负例，不另算独立流程。[G4 清单](reports/g4.md) 有证据的本机流程 20 条，阶段为 OPEN。
- G4-PDF-TOOLS-MISSING：`REVIEWED`。独立 `a0d1a1e`，隔离 Linux PATH 中缺三项或任一项真实宿主 HTTP 424（不泄露路径/本机字段）；会话和原件/页码/版本错误保持各自状态。无组件仍能写 Markdown、答离线题、保留原件及已有索引；恢复组件后按原页/倍率/位置继续。56 项 NSH 无窗口覆盖提示和回退；Windows 包未附 Poppler，Windows GUI 未实机。

- G4-AR01-UNLOCATED-EVIDENCE：`REVIEWED`。独立 `ccee70f` + `9889468`，仅原批准版本的桌面本机按需读摘录，不将片段编号冒充页。真实 CLI／桌面回环宿主验证发布、重开、假脚注、归档移出、旧会话；独立 NSH 65 项原组和 9 个额外探针（来源改版/移走、审阅对话归档、412、在途作废与阅读状态保持）。应用已观察到的变更会清屏，外部静默写入在下次显式打开时重验，不自动发请求。无新增通用读写路线、无真实 Windows GUI 验收。
- G6-WINDOWS-CLEAN-PDF-TOOLS：`REVIEWED`。独立 `bac0c60`，CI 新增解包宿主在隔离子进程 PATH 无 Poppler 时的实际验证步骤，原始 Windows 构建、资源固定值、宿主恢复维持。真实 Linux 以父 PATH 标记验证未继承工具、不改全局、424/409/412、重启和原件/索引/布局保留；同提交 Windows 执行证据仍待。
