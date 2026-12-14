# 格物个人学习进度

桌面宿主可以直接调用 `History::open`、`merge` 和 `summary`。默认在本地 SQLite 中记录每次完成的练习。单机版不需要账号、令牌、网络客户端或监听端口。模型 API 仍可通过独立的 gewu-chat 接入。

## 按需安装

在 backend 目录使用 Rust 工具链和 C 编译器，按设备选择一条命令。客户端两种构建共用同一个程序名，可用相同安装路径切换。数据单独保存在指定数据库。

| 设备 | 安装命令 |
| --- | --- |
| 单机 | `cargo install --locked --path progress --bin gewu-progress` |
| 参与同步的个人设备 | `cargo install --locked --path progress --features sync --bin gewu-progress` |
| 个人服务器 | `cargo install --locked --path progress --features server --bin gewu-progress-server` |

当前提供命令行安装。图形安装器、正式账号、设备撤销及 Web 界面尚未接入。服务端独立运行，无需安装文档引擎、聊天服务或桌面端。

## 离线记录

先用 `gewu-progress local.sqlite new-id` 生成一个笔记本 UUID。不同设备指向同一本笔记时要使用相同 UUID。下面用固定示例值演示。

```sh
gewu-progress local.sqlite record 9cc6b698-c29a-41fb-8b22-8fd76aab791b 8 10
gewu-progress local.sqlite show 9cc6b698-c29a-41fb-8b22-8fd76aab791b
gewu-progress local.sqlite show
```

每次 record 都表示一次新作答，产生新的练习事件 UUID。应用层重试同一次提交时应复用原始事件 ID 调用 merge。show 展示次数、累计得分和总分。省略笔记本 ID 时按本机全部记录汇总。分数统计不代表知识掌握度。

## 只同步一本笔记的进度

个人自托管原型只支持一位用户。服务端和授权设备通过环境变量 GEWU_PROGRESS_TOKEN 配置同一高强度随机令牌，可用 `openssl rand -hex 32` 生成一次。持有者能访问该实例的全部进度，切勿在多人之间共享。独立保管令牌和数据库，数据库及 WAL 文件未加密。

服务端启动 `gewu-progress-server cloud.sqlite`，仅监听本机 127.0.0.1 的 8789 端口。跨机部署使用受信任的 HTTPS 反向代理或 SSH 本地端口转发。以下示例用于同机测试或已建立的隧道。

```sh
gewu-progress local.sqlite sync 9cc6b698-c29a-41fb-8b22-8fd76aab791b http://127.0.0.1:8789/v1/progress
gewu-progress second.sqlite sync 9cc6b698-c29a-41fb-8b22-8fd76aab791b http://127.0.0.1:8789/v1/progress
gewu-progress second.sqlite show
```

每次 sync 仅传指定笔记本 UUID、事件 UUID、得分、满分及分页游标。没有定时任务。原始资料、名称、笔记正文、对话和模型密钥均不进入协议。停止同步不会删除已上传的数据。

首版按每批最多 128 条重放该笔记本全部事件，适合小规模个人记录。重复事件只计一次，同编号不同得分会回滚该批并报错，之前成功的批次保留。并发写入或中断后可再次同步。暂未提供修改、删除、AI 仲裁和增量游标持久化。

## 验证

在 backend 目录运行 `cargo test --locked -p gewu-progress --all-features`。本地回环测试覆盖两台设备、多页同步、重复提交、身份验证及私有笔记本隔离。用 `cargo tree -p gewu-progress -e normal` 核对单机构建的依赖。
