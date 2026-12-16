# A02 · 离线目标学习路径

基线 `113f680f`。状态：TESTED（单本 Studio 路径，不是完整学习引擎验收）。无新依赖、迁移或后台进程；保留原有 `schedule`、`plan` 和计分接口。

## 调用

先在同一本中通过 `create_activity` 建立练习，例如「极限」→「连续」→「导数」，用后者的 `requires` 引用前者的精确主题名。调用 `Engine::query(Query::LearningPath { book, goal })`，或从 CLI 查询：

```sh
printf '%s\n' '{"op":"learning_path","book":"00000000-0000-0000-0000-000000000001","goal":"导数"}' | gewu-engine study.db query
```

将示例 UUID 替换成活动笔记本 ID。返回 `goal`、`ready`、拓扑排序的 `steps` 和首个可执行的 `next`。使用 `next.activity` 查询 `activity`，通过原有 `submit` 作答；重试复用原请求 UUID。重新查询即得到新建议，不自动改课或写入学习记录。若 `next=null` 且 `ready=false`，检查 `check_source`。

## 判据与边界

- 在同一 SQLite 读快照取当前目标与先修主题，合并同一主题下有效练习的先修要求。按主题名稳定打破并列，缺少先修或发生环时失败。资料被移动到其他本、归档或更新时，不推荐旧题。
- `requires` 为直接前置，`blocked_by` 为尚未就绪的前置。题级最近一次仍答错就优先重练，不因同主题其他题答对而清除。无记录先诊断（diagnose），单次错误重试（retry），最近连续两次错误建议补救（remediate），答对后巩固（reinforce）。最近两次均正确、原有连续答对门槛满足且没有未解决错题时，已到期则 review，否则 ready。先修未就绪时即使本题 ready 也不会推进。
- `attempts`、`earned` 和最近两条 `evidence` 取自有效题目的 Studio 作答；`unresolved_event` 指向尚未纠正的错题事件。平滑成功率 `success_estimate=(earned+1)/(attempts+2)`，无记录为 null；它不是掌握度结论或完成率。返回不含题干、答案或资料正文。
- 沿用现有主题级 `skills.streak/due` 作为答题门槛及到期日（Unix 秒），修订后可能保留历史影响。仅有异地进度分数或题号而无 Studio 作答时不会虚构掌握度。未实现跨设备课程接续、目标长期存储、课程版本/回滚、FSRS、交互实验或专门 GUI 控件。

## 验证（Linux，默认功能）

```sh
cargo fmt --all -- --check
cargo test --locked -p gewu-engine --test learning_path --test studio_review
cargo clippy --locked -p gewu-studio -p gewu-engine --all-targets -- -D warnings
python3 scripts/check-boundaries.py
cargo build --locked -p gewu-cli
python3 -B scripts/test_learning_path.py target/debug/gewu-engine
```

新增 4 项集成测试及原有 2 项回归测试通过，A08 另用独立构建目录复跑。CLI 分进程验证诊断、重试、补救、巩固、开放下一主题和幂等。100 个隔离笔记本各 90 条按固定规则生成的作答，使用真实评分与回填日期，断言 100 个最终状态；不是连续 90 天运行、逐日计划调整或教学效果评测。
