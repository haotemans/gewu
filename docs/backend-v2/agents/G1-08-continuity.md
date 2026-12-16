# G1-08 · 跨设备错题接力

基线 `ed994d32`。保持 v1/v2/v3 与原有 `progress.review` 不变。用 v3 同步指定本后，可在同一个本地工作库执行：

```sh
echo '{"op":"review_continuation","book":"9cc6b698-c29a-41fb-8b22-8fd76aab791b"}' | gewu-engine local.sqlite query
```

`items` 只含本册未解决的题号 `question`、仍待覆盖的错误分支数 `failed_tips` 和下一步 `step`。每页最多 100 个，返回的 `after` 非空时作为下一页的同名入参；作答或同步后从第一页刷新。只在同一查询快照内判断当前状态，不修改进度或下载原文。

- `verify_material`：本机有同题号的候选，但未保留对应的可信原作答；先核对资料，不将另一台设备的成绩当成这份题面已经评分。
- `retry_activity`：用题号查询 `activity`，再通过 `submit` 本地评分。重试同一次提交须复用请求 UUID。
- `retry_quiz`：本机有可用旧式测验，沿用 `answer`。
- `need_material`：本机缺少同本题目，须另行授权导入资料，不会从其他本借题。
- `check_source`：来源已变更或缺失、归档、题目类型冲突，不直接推荐重做。
- `locked`：本地先修尚未达标。远端成绩不能替代本地掌握度。

稳定题号仅能提示本机候选；成绩同步不会提供自动验真的课件凭证。详情见 [G2-CL01](G2-CL01-material-check.md)。v3 不传标题、题面、作答、知识点、复习计划或到期时间。无题号的历史得分不会被推断为某个题目的作答。

## 复测

```sh
cargo test --locked -p gewu-engine --test studio_review
cargo build --locked -p gewu-cli -p gewu-progress --features gewu-cli/backup,gewu-progress/sync,gewu-progress/server
python3 -B scripts/test_review_continuation.py "${CARGO_TARGET_DIR:-target}/debug"
```

最后一项在临时目录启动真实回环服务（需要空闲的 127.0.0.1:8789），使用 A/B/C 三份独立 SQLite 和 CLI 进程。A 提交错答，B/C 的未核对练习不会消除 A 的错题；单独授权合入可信副本后，B 重放的正确提交只计一次。检查进度服务器和进度-only 的 C 没有接收合成私有内容。非三台实机或互联网验收。
