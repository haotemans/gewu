# G6 · Windows 便携包耗时与校验

改动基线 `5761177add6d4dc769b2e90596c4363995c207c5`，包装工具和 CI 改动 `a2cbe7f3672ff4c92fa535dc0277868d16ac887d`。不改变默认 Windows runner 生成方式，不加跨任务缓存，不改变 Rust、NSH、Web SDK 和 Actions 的现有固定版本/校验值。

## 哪一步慢

| 已成功的 Windows job | Rust 宿主/CLI | NSH Windows release runner | 解包后的宿主恢复测试 |
|---|---:|---:|---|
| [153109225976 · 4c7769b](https://github.com/haotemans/gewu/actions/runs/49704369043/job/153109225976) | 2m13s | 10m47s | 通过，产物 16958255643 |
| [153116746323 · 5761177](https://github.com/haotemans/gewu/actions/runs/49706628985/job/153116746323) | 2m47s | 13m47s | 通过，产物 16958831374 |

日志把长等待定位到 NSH 生成的 release runner，而不是 GEWU 宿主编译或上传。两次的解包恢复验证均不涉及 GUI。上表是改动前的真实历史运行，不等于包装候选已在 Windows 验收。

## 缓存与备选路径

核对的是 [NSH v0.9.0 tag](https://github.com/longbridge/nsh/tree/v0.9.0)（commit `24aaed6cad66d4456cbaae5145694dd9c1aafae0`），不是最新文档所示版本。

- [Windows 原生打包入口](https://github.com/longbridge/nsh/blob/24aaed6cad66d4456cbaae5145694dd9c1aafae0/crates/nsh-cli/src/package.rs#L1509-L1545) 在同平台且 Cargo 可用时生成按本应用功能裁剪的 Rust runner。[runner_only](https://github.com/longbridge/nsh/blob/24aaed6cad66d4456cbaae5145694dd9c1aafae0/crates/nsh-cli/src/rust_app.rs#L1628-L1666) 用 `<app>/.nsh/rust`；Cargo 输出默认是该目录下的 `target`，也支持 `CARGO_TARGET_DIR`。[`NSH_CACHE`](https://github.com/longbridge/nsh/blob/24aaed6cad66d4456cbaae5145694dd9c1aafae0/crates/nsh-cli/src/check.rs#L293-L312) 是工具缓存目录，不等于项目的生成 runner。
- 上游有生成 workspace 和重用记录的逻辑，但不能只按 NSH 版本、根锁文件或客户端目录缓存 EXE：当次 TSX 的原生调用、应用配置、生成的 Cargo 文件和锁、链接器与 SDK 都可能参与产物。未证明跨 Windows runner 镜像/工具链缓存的边界，因此暂不保存或恢复这些构建输出。
- [官方 `NSH_RUNTIME` override](https://github.com/longbridge/nsh/blob/24aaed6cad66d4456cbaae5145694dd9c1aafae0/website/docs/packaging.md#L1414-L1424) 可走 ZIP 内的 Windows link kit 并重新按当次 TSX 取用的组件链接，不必信任旧 EXE。实际已核实官方固定 SHA-256 的 `nsh-windows-x86_64.zip` 含 x64 预编译 runner 和 `link.rsp` 及其对象，不含单独的 linker。Linux 探针使用同 tag CLI、项目已固定的 `rust-lld`，成功重新链接并省略 21 个部分；NSH 同时明确告警未嵌入 Explorer 图标和版本。**因此没有把该探针设为 CI 默认，更没有以 Linux 速度推断 Windows 提速或 API 等价。** 如后续试行，先在 Windows 分别验收图标/版本、各原生模块、文件选择器、启动器与实机回归；不能用静默回退冒充链接成功。

## 本轮落地和证据

- 编译、合并资源、写 ZIP、校验分别记录在 `windows-build-evidence-<commit>/package.json`。每阶段开始时即写入，可在失败或被中断时识别卡住的位置。Windows 生成限 25 分钟、Web 限 5 分钟，外层 package step 35 分钟；解包与真实宿主恢复测试仍是单独的必过步骤。
- ZIP 采用确定排序和统一文件名、时间及权限元数据；先验证 CRC、关键内容、两个 x64 PE 文件和宿主 SHA-256，再替换输出。对相同 payload 与相同压缩器保证 ZIP 归档可复现，不承诺不同机器编出来的 NSH/PE payload 原本就一致。
- [本地探针原始计时](../benchmark-results/G6-linux-package-probe.json)：Windows link kit 包装 1.723s、Web 12.419s、资源合并 0.038s、ZIP 3.924s、校验 0.402s。在 Linux 解包实际交叉产物，改动每个文件的 mtime 与权限，再归档得相同 SHA-256。输入 Windows PE 宿主取自已验证的旧基线包，只用于验证交叉产物内容；没有运行其 EXE。
- `python3 -B scripts/test_windows_package.py`：四项通过，覆盖正常归档、相同输入重复归档、模拟超时保留旧包、x64 错架构拒绝，以及实际 POSIX 子进程超时。Windows 的超时清理未在 Linux 冒充实机结果。
- 工作流用 YAML BaseLoader 和 `bash -n` 检查全部 shell 块，并与基线核对下载 pin、编译命令、宿主恢复 smoke、发布归档参数。候选未推送，没有候选对应的 Windows 运行或原生 GUI 验收。

独立审查后补充参数保护：归档、输入宿主与计时文件不能指向同一个文件（包括解析后相同或同 inode 的现有文件）。在创建目录、运行 NSH 或写入计时前即拒绝；不依赖输入的扩展名。补充三个隔离用例后，共七项测试通过，包括符号链接别名、计时覆盖拒绝和超时保留旧包。不承诺抵御运行期间并发篡改目录。
