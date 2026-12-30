# 格物 GEWU

**探究万物，知其所以然。**

格物是一个开源、本地优先的 AI 学习与科研工作台。名字取自《大学》中的「致知在格物」。

我们的目标是让阅读、思考、写作与研究发生在同一个空间。即使不配置模型，用户也能阅读文献、整理资料、撰写 Markdown 笔记，并从引用回到原文。

## 产品设计

- **全局与笔记本**共用一套工作台。首页管理笔记本，进入笔记本后切换到对应的资料、对话、Studio 和独立学习进度。
- **阅读与写作**支持将论文和笔记并排放置。选中原文生成引用，点击引用返回原页并高亮出处。
- **交互式学习**让 AI 根据对话和学习记录在 Studio 中生成练习。答题结果用于调整后续课程，全局视图汇总各笔记本的进度。

项目处于早期开发阶段，以上是设计目标。技术路线采用 [Longbridge Native Shell](https://nsh.dev/zh-CN/)、TypeScript（TS/TSX）与 Rust 混合前端，核心使用 Rust + Tokio。

## 后端开发进度

[工作空间 Engine](crates/engine/README.md) 已把笔记、引用、版本、审核和练习记录接入统一 Rust 命令。模型、备份、同步和个人服务可以分别启用。Windows 与本机 Web 预览版已共用 NSH 工作台和 Rust 引擎，支持资料管理、Markdown 编辑、检索和 Studio 练习。详见[启动与验证指南](docs/WORKBENCH.md)。

按 `Ctrl+K`（macOS 为 `⌘K`）查找资料、重开伴读或执行操作。左栏可按类型和标题筛选，拖动分栏可调整原文与笔记的宽度。外观默认跟随系统，也可在设置中选浅色或深色。[工作台导航与外观](docs/WORKBENCH.md#工作台导航与外观)

打开 Word、PowerPoint、Excel、PDF 或 Markdown 后，可以点段号、文本框或单元格选取原文。PDF 和 Office 打印预览可以切换到「文字版」，调节字号、选取词块并回看原页。用「写笔记」保留出处、插入公式和清单，用「交互伴读」生成可点击的图解和自测题。阅读和本地自测无需模型。[阅读器与笔记使用说明](docs/WORKBENCH.md#从阅读到笔记和自测)

勾选自己的资料，点「Studio → 根据资料生成」。Agent 能把原文整理成可展开的知识图、数据图表、行动清单和单选题，可以切换 Excel 指标并比较差值。图中最大值和最小值由本机核算。勾选「补充出处」下的原文，可把自己的判断和模型未引用的依据一起保存到笔记。保存前可以对照原文修订要点和清单，把一条任务关联到多个要点。从笔记点「打开学习包」可以对着笔记答题，查过原文后点「回看笔记」继续。也可以选「本地摘录」离线练习。[从多份资料生成交互学习包](docs/WORKBENCH.md#从多份资料生成交互学习包)

整理会议纪要时可选「工作待办」，让 Agent 从所选资料提取负责人、时间和动作。也可以直接写「对照会议记录列出两项待办，按工作表 C 列比较各项目进度，再出一道三选一题」。点清单右侧的出处可核实分工，勾选状态保持不变。

需要跨资料核对时，按 `Alt+A` 或点「Agent」，选择原文和问题，先预览，再确认调用。设置页为 DeepSeek、通义千问、Kimi、智谱 GLM、OpenAI、Claude、Gemini、Grok 预填可编辑的模型名称，也支持自定义接口。点回答下方的「生成讲解图」可预览并生成原理图、流程图或对比图，详见[配置模型与讲解图](docs/WORKBENCH.md#可选模型)。Agent 任务会依次规划、并行查证与讲解、复核。生成学习包时，支持严格 JSON Schema 的模型可在预览里勾选「约束输出格式」，例如让清单只有两项、每道题只有三个选项。可在「任务记录」中查看进度或停止。[配置模型与调用 Agent](docs/WORKBENCH.md#调用阅读器-agent)

- [P0–P5 后端功能、使用示例和验收范围](docs/BACKEND-P0-P5.md)
- [架构决策、实现状态与验收条件](ARCHITECTURE.md)
- [Windows 与 Web 开发规划](docs/ROADMAP.md) · [PDF 引用验证](docs/PDF-CITATIONS.md)
- [模型 API](crates/provider/README.md) · [学习进度与按需安装](crates/progress/README.md) · [四家官方网盘验证范围](docs/CLOUD-STORAGE.md)

在 Linux 安装 Rust、rustfmt、C 编译器、Python 3 和 poppler-utils 后，从仓库根目录运行 `sh scripts/check-backend.sh`。测试使用本机 8790 和 8792 端口，无需模型密钥或网盘账号。

[品牌与应用图标](assets/brand/README.md) · [MIT 许可证](LICENSE)
