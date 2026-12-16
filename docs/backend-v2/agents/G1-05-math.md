# G1-05 · Studio 离线微积分实验

基线 `ed994d32b92a189d3808a7b2edd471428d405698`。沿用 `plot` 和多项式题目的升幂系数（常数项在前），只接受数据，不执行模型给出的代码。重发不同参数即可刷新图形数据，不写成绩、事件或模型请求。

## 入口

对已有库用 CLI `gewu-engine <库文件> query` 每次读一条 JSON；Workbench 已授权的 `POST /ui/query` 使用同一请求。以下均以 f(x) = x² 为例。

```jsonl
{"op":"math_experiment","coefficients":[0,0,1],"experiment":{"kind":"tangent","at":2,"min":0,"max":3,"steps":6}}
{"op":"math_experiment","coefficients":[0,0,1],"experiment":{"kind":"integral","min":0,"max":3,"steps":3}}
{"op":"math_experiment","coefficients":[0,0,1],"experiment":{"kind":"limit","at":2,"radius":1,"steps":3}}
```

- 切线：`point` 为切点、`slope` 为解析导数值，`line` 为左右端点。将 at 从 2 移到 1，曲线不变，斜率从 4 变成 2。
- 定积分：`integral` 为多项式逐项积分得到的有符号值，`trapezoids` 为梯形近似，`absolute_error` 比较两者。上述积分为 9，步数 3 → 6 时误差 0.5 → 0.125。采用幂差商避免直接相减两个相近的原函数值。
- 双侧极限：`point` 为多项式在目标处的值；`pairs` 为逐次将半径减半得到的左右样本对，每个点均为 [x,y]。仅用于连续多项式的观察，不是通用极限求解器。
- 1–16 个有限系数；切线和积分均返回 `curve`（与 `plot` 共用，2–1000 个区间，两端在内），切点须在区间内。双侧极限取 1–32 对，初始半径须为正。使用 f64，拒绝未知字段、溢出或不可区分的采样点，不声称任意精度。未新增桌面滑块、自动评分、Agent 工具授权或更改复习间隔。

## 复测

```sh
cargo fmt --all -- --check
cargo test --offline --locked -p gewu-engine --test math_experiments
cargo clippy --offline --locked -p gewu-studio -p gewu-engine --all-targets -- -D warnings
cargo build --offline --locked -p gewu-cli -p gewu-workbench
python3 -B scripts/test_math_experiments.py target/debug/gewu-engine target/debug/gewu-workbench
python3 scripts/check-boundaries.py
```

Linux 默认功能：4 项 Engine 测试通过，5 次 CLI 与真实 Workbench HTTP 回环查询结果一致（串行占用 8792），格式、Clippy、边界检查通过。初测 x²−1 在 [−1,2] 的零积分出现约 −1.67×10⁻¹⁶ 残差，改为先求幂差商再除阶数，原精确零断言通过；另修正测试的多余借用和首次只读查询前未建库的夹具。未验证 Windows 或图形界面。

交叉复核 G1-04 `ceac5da82ae792c8845aefa26155500d2b73154f`：独立检出，`cargo test --offline --locked -p gewu-engine --test learning_path` 6/6。核对 Engine::execute → storage::record 的 IMMEDIATE 事务与请求摘要，change_goal 在事务内核对旧版本、同步保存目标和偏好变更记录；清除也产生新版本，旧窗口不能凭空版本覆盖，快照分叉测试确实返回冲突。未复测该路 GUI。
