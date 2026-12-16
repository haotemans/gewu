# G1-15 · 离线组件预检

基线 `ed994d32`。安装器与预检共用同一依赖解析路径，计划只读，不启动 Cargo、网盘命令或服务器，不创建安装目录。使用 Python 3.9+：

```sh
python3 scripts/components.py plan
python3 scripts/components.py plan --with backup progress-sync progress-server
python3 scripts/components.py plan --prefix ./gewu-bin --with backup
python3 -B scripts/test_components.py -v
```

- 输出 `gewu-component-plan-v1` JSON。`targets` 列出实际 Cargo 包、二进制名和特性；默认只构建无可选特性的本地引擎。选 `backup` 不会自动选服务器、登录网盘或安装外部 CLI。
- `--prefix` 指向已有目录时先核对清单、实际文件和 SHA-256。省略 `--with` 继承原选择，指定时全量替换，单独传 `--with` 清空可选组件。查看 `added`、`removed` 后可将命令中的 `plan` 换成 `upgrade` 并指定原安装目录。新目录用 `install`。
- `installed_bytes` 是现有清单内二进制大小之和，不是新版本或构建缓存预测。清单不是数字签名。损坏 JSON、未知或重复组件、与组件不符的程序列表、私自修改的二进制都会阻止升级或卸载。新构建也在替换前校验暂存目录。
- Linux 隔离临时目录、合成清单与文件，五项 CLI 测试覆盖默认选择、依赖、升级预览、损坏清单与修改文件。未实测 Windows 安装、真实网盘登录或上传下载；网盘工具状态见 [网盘接入清单](../../CLOUD-STORAGE.md)。
