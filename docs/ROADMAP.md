# 格物开发规划

2026-12-14 · 设计草案 · 项目自有代码采用 MIT。本文描述目标和验收，不表示功能已上线。

## 先解决什么

读论文时，不用在 PDF 阅读器和笔记软件之间来回切换。用一份本地论文完成第一条工作流：**选中原文 → 引用到 Markdown 笔记 → 点击引用回到原文 → 重开后仍能定位**。这条流程不用账户、API Key 或网络。

格物面向自学、备考与科研；之后内置 Agent 在这些可核对的资料和学习记录上工作。不要先做一个通用聊天框，也不以音视频概览、知识图谱或六端功能完全一致作为首版门槛。

## 工作台

- 桌面/Web 宽屏：左侧为可收起的资料列表，中间是 PDF，右侧是笔记。两个内容区可拖动分隔线、交换位置、独立滚动。窄屏用「原文 / 笔记」切换，记住各自的阅读位置和编辑光标。
- 参考 [NotebookLM 的可展开布局](https://blog.google/innovation-and-ai/models-and-research/google-labs/notebooklm-new-features-december-2024/)和[行内引用](https://support.google.com/gemininotebook/answer/16179559)。默认不显示 Agent 栏，点开才现身。浅灰底、白色内容区、细分隔和少量强调色；文件名只显示一次，文件路径移到详情。
- 默认显示排版后的 Markdown 标题、公式和链接；保留独立的源码编辑入口。第一版不强求富文本无损编辑；未验证无损往返之前，不用富文本序列化覆盖原有 Markdown。
- 选中正文才显示「引用到笔记」，生成句尾小编号，如「[2]」。桌面悬停预览摘录，点击打开原页并高亮；触屏点击跳转，不依赖悬停。正文没有来源或来源失效时明确提示，不生成看似有效的引用。
- 验收看同一份资料在宽约 1210 和 1440 的桌面窗口、125% 系统缩放及窄屏下的效果，重点看公式可读性、PDF 清晰度、两栏滚动和引用回跳，不凭空窗截图判定完成。

## 六端选型和进度

**一个 Rust 核心，平台能力各自适配。** [Longbridge Native Shell](https://nsh.dev/docs/platforms/) 是此处的 NSH，不是同名 Flutter 嵌入器，主方案不需要 Dart。先复用界面结构和交互，不追求六端用完全相同的文件系统、PDF 库或组件。下表均是规划，不是格物已支持的范围。

| 目标 | 首选 | 首次验收重点 |
| --- | --- | --- |
| Windows | NSH + Rust，提供云编译 x64 便携包 | 下载同一产物验证：125%/150% 缩放、微软拼音、PDF 清晰度、重启后引用回跳 |
| Web | [NSH Web](https://nsh.dev/docs/web/) + 可移植 Rust 核心编译为 WASM；[PDF.js](https://mozilla.github.io/pdf.js/getting_started/) | 本地文件选择、浏览器存储、刷新后恢复、导出；至少检查 Chromium 与 Safari。网站首次加载不是离线安装承诺 |
| macOS | NSH + Rust | 分屏、中文输入、快捷键和签名分发 |
| Android | NSH + Rust | 系统文件选择、触屏选区和退到后台后恢复 |
| iOS | NSH + Rust | Files 文件导入、触屏选区和重启恢复；单独验证签名及打包 |
| HarmonyOS NEXT | 优先验证 [社区 NSH ArkUI 后端](https://github.com/huacnlee/nsh-platform-harmonyos)，匹配 NSH 0.9 系列与 DevEco 工具链；失败再走 ArkUI/ArkTS 壳 + Rust 桥接 | 在华为真机安装签名 HAP，验证中文输入、选文件、PDF 高亮和持久化；模拟器与 Android APK 不算通过 |

鸿蒙社区后端不由 NSH 上游维护，不能据此承诺支持全部系统版本。原生端首选 PDFium 的是桌面；移动端未验证前不承诺同一个渲染器适用所有平台。

## 核心结构与数据

- **文档适配层**：导入 PDF/Markdown 后产生统一的结构化文本与原文位置。桌面 PDF 首选 [PDFium](https://pdfium.googlesource.com/pdfium/+/refs/heads/main/public/fpdf_text.h) + [pdfium-render](https://github.com/ajrcarey/pdfium-render)，按视窗和设备像素重绘，避免放大缩略图；限制同时缓存的页数，渲染不阻塞界面。Web 用 PDF.js 文本层及视图变换，复用引用规则，不复用桌面 DLL。扫描 PDF 无文字时仍可看页，但首版不承诺 OCR。
- **引用**：统一记录文件内容哈希、从零计数的物理页、原文及 PDF 页坐标矩形。可以有多个矩形，不把不同引擎的字符序号当永久引用。遇到同名文件内容变化，保留旧摘录，标为待重新定位，不自动跳到可能错误的同句。Markdown 中保存可移植的相对链接和页码，原句精确标记另存于项目元数据，不能只留浏览器状态。
- **存储 / 检索**：笔记是可导出的普通 UTF‑8 Markdown。项目保存引用和资料映射，索引是可重建缓存。原生端优先 SQLite + [FTS5](https://www.sqlite.org/fts5.html)；用中文短词样本验证检索，不能假定 trigram 能命中一、二字词。Web 先用浏览器持久化适配，实测配额、刷新与导出；无账户同步的默认承诺。
- **阅读与编辑**：[NSH TextView](https://nsh.dev/elements/text-view/) 先处理 Markdown、公式及静态 HTML 子集，忽略脚本；不把任意 HTML 当成可信页面执行。[RichEditor](https://nsh.dev/elements/rich-editor/) 作为富文本编辑候选，先验收公式、相对链接、引用节点、中文输入与撤销。语法和编辑器能力未覆盖时保留源码。
- **后续格式**：DOCX 按段落/标题、PPTX 按幻灯片、XLSX 按工作表和单元格建定位。先做内容读取、检索和基础预览，不承诺原排版、宏或公式重算。XLSX 可试 [Calamine](https://github.com/tafia/calamine)（MIT，只读）；Office 保真预览单独评估 [LibreOffice 转 PDF](https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html)，不默认塞进便携包。
- **Agent 与共享状态**：GUI 和未来 CLI/MCP 都经 Rust 工作区命令读写，而不是各写一份数据库。先做内置 Agent：读取用户选中的资料，给出处和下一步建议；编辑先显示改动预览，再确认、可撤销。学习计划用诊断记录和引用说明为什么调整，允许用户沿用原计划。模型 API 可选，默认不发送资料；外部 MCP 放在工作区命令稳定之后。

## 里程碑和交付

1. **先交付阅读与写作闭环（Windows + Web）**：用两页 PDF，同一句分别出现在两页，选第二页跨行内容，插入到笔记，重启后只高亮第二页选区；在不同缩放下对齐。换掉同路径 PDF 验证不会跳错，同项目目录搬家后相对链接仍可用；全程无需 API Key。
2. **同步做鸿蒙可行性验证**：用同一份样本，先装签名 HAP，成功读文件、保存笔记和重启回跳；系统输入法不能丢字。社区后端过不了时才考虑独立壳，不阻塞 Windows/Web。
3. **扩展文档与其他平台**：补 HTML 和中文全文检索，接 macOS、Android、iOS；再按业务优先级上 Word、PPT、Excel，每种先验收「导入 → 检索 → 回原文」。
4. **内置 Agent 与学习计划**：做带来源的资料问答、笔记修改预览、按学习证据排下一步；后续再加导图、音视频概览和 MCP。

Windows 用 GitHub Actions 编译便携 ZIP，并下载那一份产物做测试；编译通过不等于运行通过。发布记录区分「构建」「下载后验证」「原生实机验证」。性能比较使用同一篇多页论文，在相同硬件和缩放测首屏、内存峰值及连续翻页，暂不承诺未测量的占用。

分发时保留 NSH（Apache-2.0）、PDFium（[BSD 风格许可及随包依赖声明](https://pdfium.googlesource.com/pdfium/+/refs/heads/main/LICENSE)）、PDF.js 等相应的授权和第三方通知。项目 MIT 不等于把依赖重新授权为 MIT。
