# 格物个人学习进度

桌面宿主可以直接调用 `History::open`、`merge` 和 `summary`。默认在本地 SQLite 中记录每次完成的练习。单机版不需要账号、令牌、网络客户端或监听端口。模型 API 仍可通过独立的 gewu-chat 接入。

## 按需安装

在 backend 目录使用 Rust 工具链和 C 编译器，按设备选择一条命令。客户端两种构建共用同一个程序名，可用相同安装路径切换。数据单独保存在指定数据库。

| 设备 | 安装命令 |
| --- | --- |
| 单机 | `cargo install --locked --path progress --bin gewu-progress` |
| 参与同步的个人设备 | `cargo install --locked --path progress --features sync --bin gewu-progress` |
| 个人服务器 | `cargo install --locked --path progress --features server --bin gewu-progress-server` |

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

个人实例仅支持一个所有者。建议为每台设备签发独立令牌。服务端管理工具使用 `cargo install --locked --path progress --features server --bin gewu-progress --bin gewu-progress-server` 安装。执行 `gewu-progress devices.sqlite issue laptop progress`，将唯一输出安全地交给该设备设置为 GEWU_PROGRESS_TOKEN。服务端设置 GEWU_DEVICES 为 devices.sqlite 的绝对路径。不要把设备库放进工作库。服务端每次请求都校验令牌摘要，重复签发会轮换令牌，`gewu-progress devices.sqlite revoke laptop` 撤销该设备所有权限。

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

在 backend 目录运行 `cargo test --locked -p gewu-progress --all-features`。本地回环测试覆盖两台设备、多页同步、重复提交、身份验证及私有笔记本隔离。用 `cargo tree -p gewu-progress -e normal` 核对单机构建的依赖。
