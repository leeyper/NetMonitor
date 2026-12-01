# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)，
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

### 计划中

- 悬停展开详情面板，替代当前只能看托盘 tooltip 的方式
- 出口 IP 归属地校验（与期望地区比对）
- macOS 实机验证与菜单栏模板图标
- 状态跃迁超过 5 分钟时才发系统通知
- 评估迁移 Tauri 2 / C# WPF，把 305 MB 压到 5–15 MB

## [0.1.0] - 2026-12-01

首个可用版本。

### 新增

- 五态判定：绿（正常）、红（可能直连 / 入口不通）、黄（代理不通）、蓝（换网 · 未开 TUN）、灰（未知）
- 路径捕获与出口连通分离验证，可识别"绿灯但实际直连"的静默失效
- 控制器端点自动发现：命名管道 → Unix socket → TCP 依次尝试
- `mixed-port` 从 `/configs` 实时读取，不假设默认端口
- 出口探测经本地 mixed-port 建立 CONNECT 隧道，验证程序实际体验到的链路
- 托盘常驻、窗口置顶、拖动记忆位置、仅显示圆点模式
- 开机自启（注册表 Run 键，无需管理员权限）与 `--toggle-autostart` 命令行开关
- 双击唤起 Clash Verge 面板，已运行则激活
- 诊断信息一键复制，含全部探测事实与最近状态跃迁
- 抖动抑制：单次失败降饱和，连续两次才改判
- 开机 90 秒宽限期，避免每次开机闪红灯
- 黄灯失败计数：`全部 12 个节点超时` / `5/12 节点超时`
- 换网提醒 3 分钟后自动消隐并重建基线
- 零子进程心跳：系统代理走 Chromium 解析器、TUN 走网卡枚举、进程走管道存在性
- `@electron/packager` 打包脚本，图标运行时合成，无二进制资源入库

### 变更

- 应用对外名称统一为 **NetMonitor**：可执行文件 `NetMonitor.exe`、数据目录 `%APPDATA%\NetMonitor`、托盘与日志标识同步更新
- npm 包名定为 `netmonitor`（npm 要求全小写），`productName` 为 `NetMonitor`
- 首次启动自动从旧目录 `%APPDATA%\netwatch` 迁移 `config.json`，窗口位置、自启勾选与网络基线不丢失
- 新增英文文档 `README.en.md`，中英文版本顶部互为切换入口
- `scripts/start.js` 统一清除 `ELECTRON_RUN_AS_NODE`，避免 Electron 退化为 Node 进程

### 验证

| 项 | 结果 |
| --- | --- |
| 状态机单元测试 | 15 / 15 通过 |
| 全链路探测 | 识别 mihomo v1.19.33，出口探测 0.8–2.3s，判定 HEALTHY |
| 打包产物 | `NetMonitor-win32-x64/NetMonitor.exe`，启动后正常迁移旧配置并判绿 |
| 仓库状态 | 27 个文件入库，`node_modules` / `dist` / `build` 均被忽略 |

### 已知限制

- Electron 运行时约 305 MB
- macOS、Linux 平台层已实现但未实机验证
- Selector 组的节点失败计数会回落为文字原因
- 多默认路由场景未提供出口选择
