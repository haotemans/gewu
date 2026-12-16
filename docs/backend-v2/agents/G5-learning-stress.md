# G5 · 离线学习事件压力夹具

本轮增加可独立运行的压力夹具，不修改正式功能和 CI。它不接受数据库路径、配置、账号或资料文件；永远在新建临时库中合成 Markdown、同名课程和两本笔记本。运行期间无 HTTP 或模型调用。默认种子为 20261216，输出记录语料摘要，同种子与规模可核对生成分布和身份。

```sh
cargo run --release --locked -p gewu-engine --example learning_stress -- --events 1000
cargo run --release --locked -p gewu-engine --example learning_stress -- --events 1000000 --allow-large
cargo run --release --locked -p gewu-engine --example learning_stress -- --events 1000 --studio-events 1000
```

- `--events` 是通过 `History::merge` 保存的**成绩事件**（默认 1000），左右本按 3:1 分配，1024 条为一组生成。核对全量合计、逐本合计和再次导入时不重复计数。这部分没有题面、答案、因果或掌握度信息，不能当成同量的 Studio 作答或 V3 同步。
- `--studio-events` 是通过 `Engine::run(Command::Submit)` 真正评分的记录（默认 4）；前两次错误触发补救，最后连续答对解锁后续。固定在同一题以覆盖长历史，不代表日常分散到很多题的吞吐。重开两类句柄后重放全部作答，结果不变；同一请求更新答案被拒。第一次推荐不得把导入成绩当作题级证据，也不得混入另一本同名课程。
- 任一规模超过 10,000 必须显式加 `--allow-large`，且各自最多 1,000,000；可用 `--seed` 设置可复现 UUID 与结果分布。运行期间 SQLite WAL 额外占用空间；报告的数据库大小是在正常关闭之后的主文件大小。
- 测量是新临时数据库内、单次运行的进程内墙钟。每项读写的范围见 JSON 字段，不包含 Cargo 构建；提交计时包含两次答错后的补救校验。重开句柄不是操作系统冷启动或异常断电。计时不代表 P95、跨设备吞吐、Windows 实机、生产硬件或 100 万条因果题级事件的验收。

## 2026-12-16 · Linux Release 实测

代码 `2be93adfe7b21487877c95405e8b00931be21e49`，[原始 JSON、环境及二进制校验值](../benchmark-results/G5-linux-learning.json)。
两轮各 1,000 条成绩与 1,000 条实际答题：稳定语料摘要一致，最终计数均为 1,750 + 250；两次实际评分用时 352.06/338.80 ms，重开后全量重放 6.57/6.43 ms，仍无重复计分。下一条推荐分别耗时 5.25/4.90 ms；这是两条单次读数，不是 P95。

百万成绩 + 四次真实答题：导入 16.02 s、完整回放 6.19 s，重启后两本合计 1,000,004 条，没有重复计分；进程总耗时 23.33 s，峰值 RSS 9,728 KiB，主库 90,529,792 字节。使用 tmpfs，不外推物理磁盘 I/O。百万**题级答题**、V3 多设备吞吐及 100,000 篇笔记配对的第三轮数据不在这份报告中；G5 整体不标为通过。

`cargo test --offline --locked -p gewu-engine --test learning_path` 4/4，
`cargo test --offline --locked -p gewu-progress --lib` 3/3，
`cargo fmt --all -- --check` 与 `cargo clippy --offline --locked -p gewu-engine --example learning_stress -- -D warnings` 通过。
参数检查拒绝 0、越过上限、无明确许可的百万次和外部数据库路径。初次拟用的 `/usr/bin/time` 在本环境不存在，未启动压力程序；复测使用 Python 单独进程及 Linux `getrusage`，完整执行通过。
