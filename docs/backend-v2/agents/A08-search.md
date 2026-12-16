# A08 · 检索改动的交替复测

结论只覆盖 Linux CLI 查询，不是整个阶段或线上产品验收。基线 `113f680f`，独立候选 `36c5d4bc`，脚本 `e44bc6cb`，均为 A08 工作副本中的代码标识；完整提交号和文件 SHA-256 见原始记录。

## 为什么改

[首测](../benchmark-results/113f680f-linux-cli-matrix.json)覆盖 100、1,000、10,000、100,000 篇。十万篇全部资料都含“变化率”时，过滤至无记录的笔记本仍需生成全库 UUID 候选，P95 达 922.24 ms，超过 500 ms 目标。另试过强制按本过滤，虽空本很快，已存在的本却要扫更多记录，未采用，也没有增加数据库索引。

`gewu_storage::views::search` 现在复用 FTS 触发器和重建函数维护的本地整数行号。文档标题/正文只读取 FTS 行号，提取段按文档 UUID 查回所属行号；`IN` 本身按成员关系判断，无须先对两个结果集做 UUID 去重排序。输出、游标和跨设备标识仍是 UUID。两字以内走原有字面检索路径。本次不修改表结构和权限。

## 同库逐条比较

[对照原始数据](../benchmark-results/36c5d4bc-linux-cli-crossover.json)包含交替对照以及先前单独运行的观察值，不能拼在一起算分位数。每轮打乱 8 个查询次序，奇偶轮交换新旧程序的运行先后。同一个查询的全部 JSON 字段和命中顺序必须相等，再核对取值范围、条数和去重。两种规模各 160 对，320 对全一致。下表是每类 20 次的最近秩 P95，单位 ms。

| 查询 | 万篇原版 | 万篇候选 | 十万篇原版 | 十万篇候选 |
|---|---:|---:|---:|---:|
| 高频 | 34.27 | 27.39 | 369.86 | 279.18 |
| 低频 | 3.98 | 6.10 | 7.69 | 4.63 |
| 未命中 | 5.55 | 3.39 | 3.68 | 5.66 |
| 中文单字 | 5.90 | 6.71 | 6.17 | 10.43 |
| 长词组 | 15.23 | 15.36 | 99.26 | 101.53 |
| 中英混合 | 12.88 | 42.56 | 106.93 | 52.64 |
| 混合词限定当前本 | 19.33 | 19.90 | 73.67 | 58.87 |
| 高频词限定无记录本 | 61.91 | 13.46 | 602.04 | 99.18 |

候选各类在此环境低于 150/500 ms，但不是每类都更快，万篇混合词的尾延迟尤其需要在独占机器上复测。计时含新 CLI 进程启动和输出，不含 Python JSON 解码；系统页缓存不受控，不能推断冷缓存、桌面端、专用 SSD 或并发写入下的表现。库中一个主笔记本，排除项使用没有记录的 UUID，不代表有大量其他笔记本的分布。十万篇复用同语料哈希的第二个合成库，直接调用 `search_matrix`，不把建库和导入计入交替测量。万篇运行完整脚本。额外的 Rust 回归在两个实际有内容的本里验证标题与提取段同时命中时只返回一份，涵盖归档、游标、跨本、短词和重建。

## 复现

由两个独立源码目录分别运行 `cargo build --release --locked --workspace --all-features`。在有新版脚本的目录中指向对应的构建产物；仅使用同一数据库版本、可读同一索引的可信 CLI。脚本不接受已有用户数据库。

```sh
for n in 10000 100000; do
  python3 -B scripts/benchmark.py "$NEW_ENGINE" "$n" --seed 20261215 \
    --matrix --against "$OLD_ENGINE" > "search-paired-$n.json"
done
cargo test --locked -p gewu-engine --test search_scope
python3 -B scripts/test_workspace_upgrade.py "$V1_ENGINE" "$NEW_ENGINE"
```

候选独立工作副本 Rust 默认 36 项、全功能 45 项通过（两组有重叠），格式、Clippy、边界检查和 v1（`12dfdb94`）→ v2 迁移通过。另对基线运行 `python3 -B scripts/test_large.py "$OLD_ENGINE"`：513 MiB 加 3 字节的稀疏附件生成 514 个块，恢复导出后 SHA-256 一致。这里未验证真实私有文件、云存储或新版完整集成分支。

## G1-16 · 第三轮增量验证

在 `ed994d32b92a189d3808a7b2edd471428d405698` 上移植上述检索补丁，保留原有 `passage_hits` 与 `check_passage`。新增反序写入 102 篇、编辑移出首项、重启、翻页、重建的回归，确保本地行号不能影响外部 UUID 顺序。Linux 离线验证：

- `cargo test --offline --locked -p gewu-engine --test search_scope --test passage_hits`：2 + 3 项通过，0 失败，0 跳过。
- `python3 -B scripts/test_passage_hits.py "$NEW_ENGINE"`：真实 Poppler 提取 PDF、跳至第二页同文、批注、归档失效均通过。
- 基线与本次检出分别用 `cargo build --offline --locked -p gewu-cli`，再运行 `python3 -B scripts/benchmark.py "$NEW_ENGINE" 100 --matrix --against "$OLD_ENGINE"`：新旧 160 对完整有序 JSON 一致。[原始样本](../benchmark-results/G1-16-linux-debug.json)为 Debug 默认功能、共享机器，不能作为 G5 Release 指标。旧版大规模数据只代表上文标明的历史版本。
- `cargo fmt --all -- --check`、`python3 scripts/check-boundaries.py` 通过。改动不涉及 schema、迁移和工作流。
- 本次改动前的 [基线 push](https://github.com/haotemans/gewu/actions/runs/49685456364) 与 [PR 合并预览](https://github.com/haotemans/gewu/actions/runs/49685463454) 已过 Linux 和 NSH，可选压力测试跳过。检查时 Windows 还在打包，未据此认定通过；须复核最终集成提交的工作流和实际产物。
