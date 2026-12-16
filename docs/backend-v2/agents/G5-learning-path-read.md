# G5 · 大历史学习路径读取

基线 `7dd9a47995746db508bb15ee1982d9d3c3d06683`，候选 `e256dd29b3ea6dfd72872135dc5d67686ac21d96`。[原始样本、提交和二进制校验值](../benchmark-results/G5-linux-learning-path-read.json)。

旧查询对全部答题做课程、题目两个窗口排序及课程总计，最后仅保留课程最新两条及每道题的最近成绩。这些排序是百万答题后读取慢的候选原因。新查询保留全历史的精确总数/得分，通过覆盖索引逐题读数据，不读取答案正文。对每题只取前两条再排序课程候选：一题第三条以上已有至少两条更近，不能进入课程前两名；每题最新记录仍能决定未处理错题，相同时间按 UUID 排序。仍使用有效资料修订、原始同课时钟和缺失时钟的回退。不改作答、掌握度、授权、因果、版本或输出契约。

## 同一数据库的实际 Workbench HTTP 对照

用真实宿主生成 10,004 条答题，再克隆同一物理库，分别由两个版本的 `/ui/query` 读取。覆盖不同笔记本、未作答路线、同题同时间的三个 UUID（按倒序插入，与旧时序一致的 UUID 判定而非最后写入）、同主题另一题未解决的错题、资料改版失效、归档、其他课程隔离。两个版本各验证三种完整学习路径，另重复七次主路径读取；完整 JSON 及数组顺序相同。

| 指标 | 原版 | 候选 |
|---|---:|---:|
| 实际 Workbench HTTP 主路径，7 次中位 | 23.29 ms | 4.63 ms |
| 打开旧库到 Workbench 状态可读（含一次性创建索引） | 35.11 ms | 34.59 ms |
| 同一个库再次启动对应宿主 | 29.18 ms | 34.09 ms |
| 主库 checkpoint 后 | 15,536,128 B | 16,424,960 B |

首开计时包含启动进程、库初始化与会话响应，不是单独测量 DDL。首开前两库都没有新索引，打开后仅候选库存在。小样本不能说索引创建没有时间代价；磁盘增加 888,832 B。无 schema 版本升级，只新增可由 SQLite 自动维护的索引。

## 原 G5 单题夹具配对

用相同种子生成 1,000 条成绩及 10,000 条实答，交替运行顺序，三对输出的语料哈希、总数和分数一致。以下为每项三次中位数（非 P95）：

| 指标 | 原版 | 候选 |
|---|---:|---:|
| 作答持久化 | 2,434.98 ms | 2,302.85 ms |
| 作答后的下一条推荐 | 56.26 ms | 7.41 ms |
| 重开核对推荐、范围和总分 | 56.95 ms | 9.75 ms |
| 主库大小 | 15,646,720 B | 16,650,240 B |

共享主机的三对作答样本有升有降，不认定写入更快或没有成本。初跑观测 2.00→2.25 s，也符合样本波动；新索引存储成本是真实的。

```sh
cargo test --offline --locked -p gewu-engine --all-features --test learning_path --test studio_review
cargo clippy --offline --locked -p gewu-studio -p gewu-storage --all-features --all-targets -- -D warnings
cargo fmt --all -- --check
python3 -B scripts/test_learning_path_equivalence.py "$OLD_WORKBENCH" "$NEW_WORKBENCH"
python3 -B scripts/test_learning_path.py "$NEW_CLI" "$NEW_WORKBENCH"
```

Rust 11 项、CLI 与 Workbench HTTP smoke 通过。未重跑百万级、未验证 Windows 原生界面、真实物理盘和超大现有库首开；本报告不能把之前测到的 14.79 秒直接换算成百万级优化后的时间。
