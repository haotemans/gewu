# 格物个人学习进度

桌面宿主可以直接调用 `History::open`、`merge` 和 `summary`。默认在本地 SQLite 中记录每次完成的练习。单机版不需要账号、令牌、网络客户端或监听端口。模型 API 仍可通过独立的 gewu-chat 接入。

## 按需安装

在仓库根目录使用 Rust 工具链和 C 编译器，按设备选择一条命令。客户端两种构建共用同一个程序名，可用相同安装路径切换。数据单独保存在指定数据库。

| 设备 | 安装命令 |
| --- | --- |
| 单机 | `cargo install --locked --path crates/progress --bin gewu-progress` |
| 参与同步的个人设备 | `cargo install --locked --path crates/progress --features sync --bin gewu-progress` |
| 个人服务器 | `cargo install --locked --path crates/progress --features server --bin gewu-progress-server` |

当前提供命令行安装。图形安装器、多用户账号和 Web 界面尚未接入。服务端独立运行，无需安装文档引擎、聊天服务或桌面端。

## 离线记录

先用 `gewu-progress local.sqlite new-id` 生成一个笔记本 UUID。不同设备指向同一本笔记时要使用相同 UUID。下面用固定示例值演示。

```sh
gewu-progress local.sqlite record 9cc6b698-c29a-41fb-8b22-8fd76aab791b 8 10
gewu-progress local.sqlite show 9cc6b698-c29a-41fb-8b22-8fd76aab791b
gewu-progress local.sqlite show
```

每次 record 都表示一次新作答，产生新的练习事件 UUID。应用层重试同一次提交时应复用原始事件 ID 调用 merge。show 展示次数、累计得分和总分。省略笔记本 ID 时按本机全部记录汇总。分数统计不代表知识掌握度。

## 只同步一本笔记的进度

个人实例仅支持一个所有者。建议为每台设备签发独立令牌。服务端管理工具使用 `cargo install --locked --path crates/progress --features server --bin gewu-progress --bin gewu-progress-server` 安装。执行 `gewu-progress devices.sqlite issue laptop progress`，将唯一输出安全地交给该设备设置为 GEWU_PROGRESS_TOKEN。服务端设置 GEWU_DEVICES 为 devices.sqlite 的绝对路径。不要把设备库放进工作库。服务端每次请求都校验令牌摘要，重复签发会轮换令牌，`gewu-progress devices.sqlite revoke laptop` 撤销该设备所有权限。

未设置 GEWU_DEVICES 的旧实例仍可使用客户端和服务端共享的 GEWU_PROGRESS_TOKEN。启用设备库后不再接受旧共享令牌。进度令牌可访问实例内所有分数，切勿多人共用。数据库和 WAL 明文落盘。

服务端启动 `gewu-progress-server cloud.sqlite`，仅监听本机 127.0.0.1 的 8789 端口。跨机部署使用受信任的 HTTPS 反向代理或 SSH 本地端口转发。以下示例用于同机测试或已建立的隧道。

```sh
gewu-progress local.sqlite sync 9cc6b698-c29a-41fb-8b22-8fd76aab791b http://127.0.0.1:8789/v2/progress
gewu-progress second.sqlite sync 9cc6b698-c29a-41fb-8b22-8fd76aab791b http://127.0.0.1:8789/v2/progress
gewu-progress second.sqlite show
```

每次 sync 仅传指定笔记本 UUID、事件 UUID、得分、满分、分页游标及分组摘要和掩码。没有定时任务。原始资料、名称、笔记正文、对话和模型密钥均不进入协议。停止同步不会删除已上传的数据。

v2 按 UUID 首位分 16 组比较 SHA-256，只交换发生变化的组，每批至多 128 条。双方仍需扫描整本作答。旧接口 /v1/progress 继续重放全量记录。重复事件只计一次，同编号不同得分会回滚该批并报错，之前成功的批次保留。并发写入或中断后可再次同步。暂未提供修改、删除、AI 仲裁和增量游标持久化。

## 验证

在仓库根目录运行 `cargo test --locked -p gewu-progress --all-features`。本地回环测试覆盖两台设备、多页同步、重复提交、身份验证及私有笔记本隔离。用 `cargo tree -p gewu-progress -e normal` 核对单机构建的依赖。

## 可选的个人账号

仍然可以只使用独立设备令牌。希望用密码在其他设备登录时，在自托管主机通过受保护的标准输入向 `gewu-progress devices.sqlite account OWNER` 传入一行独立密码。至少 12 个字符，最多 1024 字节。避免在命令参数和 shell 历史中写入密码。使用同一 OWNER 再次设置会轮换密码并撤销该设备库的全部令牌。账号只可在主机初始化，每个设备库只有一个所有者。

启用 GEWU_DEVICES 后，可通过 HTTPS 向目标服务 POST /v1/session，提交 JSON 字段 account、password 和 device。成功以 text/plain 返回一次设备令牌，禁止写入日志。设备名应唯一。同名同权限再次登录会轮换原令牌。进度服务签发 progress 权限，工作空间服务签发 workspace 权限。令牌一直有效至撤销或轮换。仅向可信的个人服务器发送密码。连续失败五次后暂停验证一分钟。需要隔离所有者或登录密码时使用不同实例及设备库。

## 定时同步

运行 `gewu-progress local.sqlite sync-every BOOK_UUID https://your-host.example/v2/progress 600` 立即同步指定笔记本，完成后等待 600 秒再运行。最小间隔 60 秒。以前台进程运行，退出即停止。发生错误时返回非零状态，由宿主提示重新授权或安排重试。

## v3：按题接力复习（选择启用）

将上面的同步地址换成 `/v3/progress`。新版本的 Studio 提交和旧式 Quiz 答题在得分事务中一并记录题目 UUID 与前序作答关系；原有旧分数仍只传分数，不推断题目。v1/v2 不变。升级时两端都要支持 v3，不自动降级。

```sh
# 低层接口示例：先人工确认是同一份题目、已在本地正确评分。
book=9cc6b698-c29a-41fb-8b22-8fd76aab791b
question=472549b4-6e1e-49cb-8cb5-469aa13d9a25
url=http://127.0.0.1:8789/v3/progress
event=$(gewu-progress a.sqlite new-id)
gewu-progress a.sqlite record-question "$book" "$question" "$event" 0
gewu-progress a.sqlite sync "$book" "$url"
gewu-progress b.sqlite sync "$book" "$url"
gewu-progress b.sqlite review "$book"    # 打印该题 UUID，不下载题面
retry=$(gewu-progress b.sqlite new-id)
gewu-progress b.sqlite record-question "$book" "$question" "$retry" 1
gewu-progress b.sqlite sync "$book" "$url"
gewu-progress a.sqlite sync "$book" "$url"
gewu-progress a.sqlite review "$book"    # 已消除错题
```

同一次事件重试复用同一 UUID；新一次作答另取 UUID。0 代表错，1 代表对。同步使用已有设备授权，不上传题目文本、笔记、对话、答案、标签、路径或密钥。只在有题目的设备上继续作答，不存在时需要另行授权获取资料。此协议不会生成伪造的原始答案，也不替代完整的学习计划、掌握度或排期同步。详见 [A04](../../docs/backend-v2/agents/A04-sync.md)。

仅同步 v3 成绩后，即使另一台设备有同题号，Studio 也可能显示「核对资料」。没有同一工作库的真实作答证据时，本机练习仍可评分，但不会消除该外部错题分支。要继续这道错题，另行合入可信完整备份（同一题目及其原作答），再复习。已有合法因果边不变；`record-question` 按调用者已经核对的可信分数处理，旧客户端仍能产生未经过今日 Studio 检查的因果边。详见 [G2-CL01](../../docs/backend-v2/agents/G2-CL01-material-check.md)。
